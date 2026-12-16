/** Event-driven maintenance: a model-free automatic pass, one visible Persona worker for explicit review, existing CAS writes. */
import { AUTO_PASS_MAX_SAVED, buildAutoPrompt, consolidationRisks, parseAutoProposal, selectAutoInputPage, type AutoInputPage, type AutoInputSkipReason, type AutoOptimizeTarget, type AutoReviewCursor, type AutoReviewSnapshot } from "../core/auto-optimize.ts";
import type { MemoryOptimizer } from "../core/optimize-service.ts";
import type { MindWorkerAdmission, MindWorkerResult } from "./mind-worker.ts";
import type { OptimizeFailure, OptimizeInspection, OptimizePlan } from "../core/optimize.ts";

export const AUTO_IDLE_MS = 2_000;
/** Shutdown bound for awaiting a Persona worker's completion; local apply/persistence stays joined. */
export const SHUTDOWN_WORKER_WAIT_MS = 5_000;
/** Stands in for a worker whose completion shutdown stopped waiting for: an interruption, never completed work. */
export const WORKER_WAIT_RELEASED: MindWorkerResult = { status: "stopped", ok: false, output: "", error: "Mind stopped waiting for the worker at shutdown" };
type Target = AutoOptimizeTarget;
type Optimizer = Pick<MemoryOptimizer, "inspectRestated" | "inspectReviewPage" | "preview" | "apply" | "invalidate">;
/** Parent-held single-flight lease spanning evidence, worker, preview and user apply. */
export interface ReviewReservation {
	current(): boolean;
	release(): void;
}
export interface AutoOptimizeReportContext {
	automatic: boolean;
	target: Target;
	phase: "proposal" | "result";
	summary: string;
	attention: boolean;
}
export interface AutoOptimizeOwner {
	key: string; persona: string;
	allowedTargets: readonly Target[];
	current(): boolean; idle(): boolean;
	optimizer(): Optimizer;
	launch(task: string): MindWorkerAdmission;
	/** Must persist the proposal successfully before application is allowed. */
	report(title: string, body: string, context?: AutoOptimizeReportContext): void;
}
interface Options { schedule?: (work: () => void, delay: number) => () => void }

export class AutoOptimizeScheduler {
	private readonly schedule: NonNullable<Options["schedule"]>;
	private owner: AutoOptimizeOwner | undefined;
	private enabled = true;
	/** Records saved since the automatic pass last decided them, oldest first; only the latest AUTO_PASS_MAX_SAVED are kept. */
	private armed: { target: Target; id: string }[] = [];
	/** The last committed (or possibly committed) automatic change and its receipt, kept until another commit or an owner change. */
	private lastChange: string | undefined;
	/** Explicit review rotation over windows and pages. */
	private cursors = new Map<Target, AutoReviewCursor>();
	private workerReleases = new Set<() => void>();
	private generation = 0;
	private timer: (() => void) | undefined;
	private timerGeneration = 0;
	private running: { optimizer: Optimizer; generation: number; settledGeneration?: number; cancel?: () => void; explicit: boolean } | undefined;
	private review: { target: Target } | undefined;
	private work: Promise<void> = Promise.resolve();
	private last = "waiting for new memory";

	constructor(options: Options = {}) {
		this.schedule = options.schedule ?? ((work, delay) => { const timer = setTimeout(work, delay); timer.unref(); return () => clearTimeout(timer); });
	}
	activate(owner: AutoOptimizeOwner, enabled = this.enabled): void {
		this.stop(); this.owner = owner; this.enabled = enabled;
		this.cursors = new Map(owner.allowedTargets.map((target) => [target, { offset: 0, withinPage: 0 }]));
		this.last = enabled ? "waiting for new memory" : "automatic consolidation disabled";
	}
	stop(): void { this.review = undefined; this.interrupt(); this.owner = undefined; this.armed = []; this.lastChange = undefined; this.cursors.clear(); }
	interrupt(): void {
		this.timer?.(); this.timer = undefined; this.timerGeneration++; this.generation++;
		this.running?.optimizer.invalidate(); this.running?.cancel?.();
	}
	setEnabled(enabled: boolean): void {
		const wasEnabled = this.enabled;
		this.enabled = enabled;
		if (!enabled) {
			this.interrupt();
			this.armed = [];
			this.last = "automatic consolidation disabled";
		}
		else {
			if (!wasEnabled) this.last = "waiting for new memory";
			this.settled();
		}
	}
	status(): string {
		const activity = this.review ? `knowledge review in progress — ${this.review.target}` : this.running ? this.running.explicit ? "explicit review: Mind worker active" : "automatic pass running" : this.last;
		const waiting = this.armed.length ? ` · ${this.armed.length} saved record${this.armed.length === 1 ? "" : "s"} waiting for the automatic pass` : "";
		const change = this.lastChange && this.lastChange !== activity ? ` · last automatic change: ${this.lastChange}` : "";
		return `${this.enabled ? "on" : "off"} · ${activity}${waiting}${change} · automatic pass: no model; once the foreground settles after a save, it drops older records of the same kind and owner that a newly saved record restates in full. Restated records already in the store are left to explicit /mind optimize.`;
	}
	/** A save that created record `id` in `target`; renewing an existing record does not arm it. */
	memoryAdded(target: Target, id: string): void {
		if (!this.enabled || !this.owner || !this.allows(this.owner, target)) return;
		this.armed = [...this.armed.filter((saved) => saved.target !== target || saved.id !== id), { target, id }].slice(-AUTO_PASS_MAX_SAVED);
	}
	settled(): void {
		const owner = this.owner;
		if (!this.enabled || !owner || !this.safeCurrent(owner) || !this.safeIdle(owner)) return;
		if (this.running) {
			// The foreground can settle before a cancelled worker or pass releases its slot.
			// Retain that edge only while it belongs to the latest generation.
			if (this.running.generation !== this.generation) this.running.settledGeneration = this.generation;
			return;
		}
		if (this.review || this.timer || !this.armed.length) return;
		const generation = this.generation;
		const timerGeneration = ++this.timerGeneration;
		this.timer = this.schedule(() => {
			if (timerGeneration !== this.timerGeneration) return;
			this.timer = undefined;
			if (generation !== this.generation || this.running || this.review) return;
			this.work = this.consolidate().catch(() => { this.last = "automatic consolidation could not start; see /mind doctor"; });
		}, AUTO_IDLE_MS);
	}
	/** Reserve explicit review without cancelling a real worker. Lease identity, not scheduler generation, survives the review's own UI prompts. */
	reserveReview(target: Target): ReviewReservation | undefined {
		const owner = this.owner;
		if (!owner || !this.safeCurrent(owner) || !this.safeIdle(owner) || !this.allows(owner, target) || this.running || this.review) return undefined;
		this.timer?.(); this.timer = undefined; this.timerGeneration++;
		const lease: NonNullable<AutoOptimizeScheduler["review"]> = { target };
		this.review = lease;
		return {
			current: () => this.review === lease && this.safeCurrent(owner) && this.safeIdle(owner) && this.allows(owner, target),
			release: () => {
				if (this.review !== lease) return;
				this.review = undefined;
				this.last = "knowledge review released";
			},
		};
	}
	/** Current writable tiers, in the order a bare explicit request will review. */
	targets(): readonly Target[] { return this.owner ? [...new Set(this.owner.allowedTargets)].slice(0, 3) : []; }
	/** Start one named pass, or one bounded sequential pass over every allowed nonshared tier. */
	startExplicit(target?: Target): boolean {
		const owner = this.owner;
		if (!owner || !this.safeCurrent(owner) || !this.safeIdle(owner) || this.running || this.review || (target !== undefined && !this.allows(owner, target))) return false;
		const targets = target === undefined ? [...this.targets()] : [target];
		if (targets.length === 0) return false;
		this.timer?.(); this.timer = undefined; this.timerGeneration++;
		const generation = this.generation;
		const qualifyTargets = target === undefined;
		this.work = this.run(targets, qualifyTargets).catch(() => {
			if (generation !== this.generation || !this.safeCurrent(owner) || !this.safeIdle(owner)) return;
			this.last = "explicit review failed; inspect current memory before retrying because apply may have completed";
			const label = targets.join(", ");
			try { owner.report(qualifyTargets ? `Mind optimization result — ${targets[0]}` : "Mind optimization result", qualifyTargets ? `Targets ${label} — failed unexpectedly; inspect current memory before retrying because apply may have completed.\n${this.last}.` : `Bounded review failed unexpectedly; ${this.last}.`); } catch { /* owner reporting is best-effort */ }
		}).finally(() => {
			if (generation === this.generation && this.safeCurrent(owner) && this.safeIdle(owner) && this.armed.length) this.settled();
		});
		return true;
	}
	/** Joins admitted work; a bound releases only the wait for the remote worker's completion. */
	join(workerWaitMs?: number): Promise<void> {
		const work = this.work;
		if (workerWaitMs === undefined) return work;
		const cancel = this.schedule(() => { for (const release of this.workerReleases) release(); }, workerWaitMs);
		return work.finally(cancel);
	}
	private safeCurrent(owner: AutoOptimizeOwner): boolean { try { return this.owner === owner && owner.current(); } catch { return false; } }
	private safeIdle(owner: AutoOptimizeOwner): boolean { try { return owner.idle(); } catch { return false; } }
	private allows(owner: AutoOptimizeOwner, target: Target): boolean { return owner.allowedTargets.includes(target); }
	/**
	 * The automatic pass: no model. For each tier, the records saved since the last pass are kept and
	 * drop the older records they restate, decided on one fresh snapshot and applied at once through
	 * preview/apply, whose fingerprint check refuses it if anything changed in between. The pass decides
	 * each saved record once: a store conflict or an interruption leaves it armed for the next settled
	 * turn; a refusal or failure does not retry it. Nothing is ever marked reviewed.
	 */
	private async consolidate(): Promise<void> {
		const owner = this.owner;
		if (!owner || !this.enabled || !this.safeCurrent(owner) || !this.safeIdle(owner) || this.running || this.review) return;
		const generation = this.generation;
		const current = () => generation === this.generation && this.enabled && this.safeIdle(owner) && this.safeCurrent(owner);
		const optimizer = owner.optimizer();
		const running: NonNullable<AutoOptimizeScheduler["running"]> = { optimizer, generation, explicit: false };
		const report = (target: Target, title: string, body: string, phase: AutoOptimizeReportContext["phase"], summary: string, attention: boolean): boolean => {
			if (!current()) return false;
			owner.report(title, body, { automatic: true, target, phase, summary, attention });
			return true;
		};
		const batch = this.armed;
		// Saves armed during the pass are new objects, so they stay armed.
		const decided = (target: Target): void => { this.armed = this.armed.filter((saved) => saved.target !== target || !batch.includes(saved)); };
		const retry = (target: Target): void => { this.last = `${target}: memory changed during the pass; the next settled turn retries`; };
		let activeTarget: Target | undefined;
		this.running = running;
		try {
			for (const target of new Set(batch.map((saved) => saved.target))) {
				activeTarget = target;
				if (!current()) return;
				if (!this.allows(owner, target)) { decided(target); continue; }
				const pass = await optimizer.inspectRestated(target, batch.filter((saved) => saved.target === target).map((saved) => saved.id));
				if (!current()) return;
				if (!pass.ok) {
					decided(target);
					this.last = `${target}: store inspection failed; see /mind doctor`;
					continue;
				}
				if (!pass.operations.length) {
					decided(target);
					this.last = pass.withheld.length
						? `${target}: no older record dropped (${pass.withheld.join("; ")})`
						: `${target}: the records just saved restate no older record`;
					continue;
				}
				const plan = await optimizer.preview({ target, fingerprint: pass.fingerprint, operations: pass.operations });
				if (!current()) return;
				if (!plan.ok) {
					if (plan.conflict) { retry(target); continue; }
					decided(target);
					this.last = `${target}: not staged: ${plan.reason}`;
					continue;
				}
				const dropped = plan.changes.reduce((sum, change) => sum + change.before.length - 1, 0);
				if (!report(target, "Mind automatic consolidation", formatAutoAudit(plan), "proposal", "restated records staged", false)) return;
				if (!current()) return;
				const applied = await optimizer.apply(plan.planId);
				const receiptId = applied.ok ? applied.receiptId : applied.uncertain?.receiptId;
				const undo = receiptId ? `undo: ${undoCommand(receiptId, target)}` : "no durable undo receipt was returned";
				// The status line outlives the moment and the receipt may be undone since: it names the receipt, whose state history shows.
				const receipt = receiptId ? `receipt ${receiptId}, see /mind optimize history ${target}` : "no durable undo receipt was returned";
				// A committed or possibly committed change stays in the status line even when the foreground interrupts its toast or a later pass runs.
				if (applied.ok || applied.uncertain) {
					decided(target);
					if (this.owner === owner) this.lastChange = this.last = applied.ok
						? `${target}: ${applied.beforeCount} → ${applied.afterCount} memories; ${dropped} restated record${dropped === 1 ? "" : "s"} dropped; ${receipt}`
						: `${target}: outcome uncertain, memory may have changed; ${receipt}`;
				}
				// An interruption invalidates the plan, so its failure is not a decision: the saves stay armed.
				if (!current()) return;
				if (!applied.ok) {
					if (applied.conflict) { retry(target); continue; }
					if (applied.uncertain) {
						report(target, "Mind automatic result", `Dropping restated records has an uncertain outcome: ${applied.reason}\nThe store may have changed. The receipt stays prepared; ${undo}. These saves are not retried.`, "result", `outcome uncertain; memory may have changed · ${undo}`, true);
						continue;
					}
					decided(target);
					this.last = `${target}: not applied: ${applied.reason}`;
					report(target, "Mind automatic result", `Dropping restated records was not applied: ${applied.reason}\nMemory is unchanged. These saves are not retried.`, "result", "restated records not dropped", true);
					continue;
				}
				const warning = applied.warning ? `\nWarning: ${applied.warning}` : "";
				report(target, "Mind automatic result", `${this.last}${receiptId ? `; ${undo}` : ""}.${warning}`, "result", `${dropped} restated record${dropped === 1 ? "" : "s"} dropped · ${undo}`, Boolean(applied.warning) || !applied.receiptId);
			}
		} catch (error) {
			if (activeTarget) decided(activeTarget);
			this.last = "automatic consolidation failed unexpectedly; inspect current memory, an apply may have completed";
			if (activeTarget && current()) {
				try { report(activeTarget, "Mind automatic result", `${this.last}: ${error instanceof Error ? error.message : "unknown error"}`, "result", "consolidation failed; inspect memory", true); } catch { /* reporting can itself fail */ }
			}
		} finally {
			try { optimizer.invalidate(); } catch { /* Run-local plan cleanup cannot change a completed apply. */ }
			if (this.running === running) this.running = undefined;
			if (running.settledGeneration === this.generation) this.settled();
		}
	}
	private async run(targets: readonly Target[], qualifyTargets: boolean): Promise<void> {
		const owner = this.owner;
		if (!owner || !this.safeCurrent(owner) || !this.safeIdle(owner) || this.running || this.review) return;
		const generation = this.generation;
		const current = () => generation === this.generation && this.safeIdle(owner) && this.safeCurrent(owner);
		let optimizer: Optimizer;
		try { optimizer = owner.optimizer(); } catch {
			if (!current()) return;
			this.last = "optimizer setup failed; no worker started, no memory changed";
			const body = `${qualifyTargets ? "Batch stopped; not reviewed" : "Target not reviewed"}: ${targets.join(", ")}.\nBounded review could not start: ${this.last}. See /mind doctor.`;
			try { owner.report(qualifyTargets ? `Mind optimization result — ${targets[0]}` : "Mind optimization result", body); } catch { /* owner reporting is best-effort */ }
			return;
		}
		const running: NonNullable<AutoOptimizeScheduler["running"]> = { optimizer, generation, explicit: true };
		// Latched, so a second wait in the same run (cancel-then-join) also returns once released.
		let releaseWorkerWait!: () => void;
		const workerWaitReleased = new Promise<MindWorkerResult>((resolve) => { releaseWorkerWait = () => resolve(WORKER_WAIT_RELEASED); });
		this.workerReleases.add(releaseWorkerWait);
		let activeTarget: Target | undefined;
		const report = (target: Target, title: string, body: string, summary?: string, stopped = false, attention = stopped): boolean => {
			if (!current()) return false;
			const remaining = stopped && qualifyTargets ? targets.slice(targets.indexOf(target) + 1) : [];
			const stoppedLine = remaining.length ? `Batch stopped; not reviewed: ${remaining.join(", ")}.\n` : "";
			const outcome = `${summary ?? body.split("\n", 1)[0] ?? "review result"}${remaining.length ? ` · not reviewed: ${remaining.join(", ")}` : ""}`;
			const qualifiedBody = qualifyTargets && !body.startsWith("Target:")
				? `Target: ${target} — ${outcome}\n${stoppedLine}${body}`
				: body;
			owner.report(qualifyTargets ? `${title} — ${target}` : title, qualifiedBody, {
				automatic: false, target, phase: title.endsWith("proposal") ? "proposal" : "result", summary: outcome, attention,
			});
			return true;
		};
		this.running = running;
		try {
			for (const target of targets) {
				activeTarget = target;
				if (!current()) return;
				if (!this.allows(owner, target)) continue;
				const cursor = this.cursors.get(target) ?? { offset: 0, withinPage: 0 };
				let snapshot: AutoReviewSnapshot | OptimizeFailure;
				try {
					snapshot = await optimizer.inspectReviewPage(target, cursor);
				} catch {
					if (!current()) return;
					this.last = "store inspection failed; see /mind doctor";
					report(target, "Mind optimization result", `Bounded review could not inspect this record window: ${this.last}.`, "inspection failed; no worker started", true);
					return;
				}
				if (!current()) return;
				if ("ok" in snapshot) {
					this.last = "store inspection refused; see /mind doctor";
					report(target, "Mind optimization result", `Bounded review stopped before worker admission: ${this.last}.`, "inspection refused; no worker started", true);
					return;
				}
				const { inspection, newest, nextBefore } = snapshot;
				if (inspection.target !== target) {
					this.last = "store inspection returned a different tier; no worker started";
					report(target, "Mind optimization result", `Bounded review stopped before worker admission: ${this.last}.`, "inspection returned the wrong target; no worker started", true);
					return;
				}
				const page = selectAutoInputPage(inspection, owner.persona, cursor.withinPage, { ...(newest ? { newest } : {}), ...(cursor.order ? { order: cursor.order } : {}) });
				const nextCursor: AutoReviewCursor = page.pageComplete
					? { offset: inspection.nextOffset ?? 0, withinPage: 0, ...(nextBefore ? { before: nextBefore } : {}) }
					: { offset: cursor.offset, withinPage: page.nextRotation, order: page.order, ...(nextBefore ? { nextBefore } : {}) };
				const input = page.input;
				if (!input) {
					this.cursors.set(target, nextCursor);
					this.last = "no eligible records in this bounded page";
					if (!report(target, "Mind optimization result", formatAutoInputSkip(target, inspection, page))) return;
					continue;
				}
				if (!current()) return;
				const worker = owner.launch(buildAutoPrompt(input));
				if (!worker.ok) {
					this.last = worker.reason;
					report(target, "Mind optimization result", `Bounded review was not admitted: ${worker.reason}. No memory changed.`, "worker admission refused; no memory changed", true);
					return;
				}
				running.cancel = worker.cancel;
				this.last = "Mind is reviewing memory";
				const result = await Promise.race([worker.completion, workerWaitReleased]);
				if (!current()) return;
				if (result.status === "stopped") {
					this.last = "explicit review stopped; memory unchanged";
					report(target, "Mind optimization result", this.last, "worker stopped; memory unchanged", true);
					return;
				}
				// A worker that completed covered this window, whatever it proposed; interrupted work does not.
				const covered = (): void => { this.cursors.set(target, nextCursor); };
				const provenance = `Worker ${worker.runId} · ${worker.model} · ${worker.thinking}${result.resultRef ? `\nTerminal report: ${result.resultRef}` : ""}`;
				if (!result.ok) {
					covered(); this.last = "worker failed; memory unchanged";
					report(target, "Mind optimization result", `Bounded review · ${this.last}${result.error ? `: ${result.error}` : ""}\n${provenance}`, "worker failed; memory unchanged", true, true);
					return;
				}
				const parsed = parseAutoProposal(result.output, input);
				if (!parsed.ok) {
					covered(); this.last = "proposal refused; memory unchanged";
					report(target, "Mind optimization result", `Bounded review · ${this.last}: ${parsed.reason}\n${provenance}`, "proposal refused; memory unchanged", true, true);
					return;
				}
				if (!parsed.operations.length) {
					covered(); this.last = "bounded review found no safe consolidation in this record set";
					report(target, "Mind optimization result", `Bounded coverage: one selected record window; ${this.last}.\n${provenance}`, "reviewed no-op; no safe consolidation in this window");
					continue;
				}
				// Only dropping a record another one restates in full is applied here; any other operation
				// leaves its records unchanged and is shown as a suggestion.
				const risks = consolidationRisks(input, parsed.operations);
				const operations = parsed.operations.filter((_, index) => !risks.some((risk) => risk.index === index));
				const withheld = risks.length
					? `\nSuggested, not applied (${risks.length} of ${parsed.operations.length}); these records are unchanged:\n${risks.map((risk) => `- ${risk.sourceIds.join(" + ")} → ${JSON.stringify(parsed.operations[risk.index]!.text)} (${risk.reason})`).join("\n")}\nThis review applies only the removal of a sentence its sources repeat word for word. To accept a suggestion, ask the assistant to consolidate those records: memory optimize stages the exact replacement before applying. To correct or retire a fact, select it in F10 or run /mind review ${target}.`
					: "";
				if (!operations.length) {
					covered(); this.last = "no proposed operation only dropped a restated record; memory unchanged";
					report(target, "Mind optimization result", `Bounded coverage: one selected record window; ${this.last}.${withheld}\n${provenance}`, "suggestions only; memory unchanged");
					continue;
				}
				if (!current()) return;
				const plan = await optimizer.preview({ target: input.target, fingerprint: input.fingerprint, operations });
				if (!current()) return;
				if (!plan.ok) {
					covered(); this.last = "store or proposal changed; nothing applied";
					report(target, "Mind optimization result", `Bounded coverage: one selected record window; ${this.last}: ${plan.reason}\n${provenance}`, "proposal refused or stale; nothing applied", true, true);
					return;
				}
				if (!report(target, "Mind optimization proposal", `${provenance}\n${formatAutoPlan(plan)}${withheld}\nValidated apply pending; it proceeds only while this owner and snapshot remain current.`, "proposal staged; validated apply pending")) return;
				if (!current()) return;
				const applied = await optimizer.apply(plan.planId);
				if (!current()) return;
				covered();
				this.last = applied.ok ? `${applied.beforeCount} → ${applied.afterCount} memories; ${applied.changed} replacement(s)`
					: applied.uncertain ? `outcome uncertain, memory may have changed: ${applied.reason}` : `not applied: ${applied.reason}`;
				const receipt = applied.ok
					? applied.receiptId ? `\nUndo: ${undoCommand(applied.receiptId, target)}.` : "\nNo durable undo receipt was returned."
					: applied.uncertain ? `\nThe receipt stays prepared. Undo: ${undoCommand(applied.uncertain.receiptId, target)}.` : "";
				const warning = applied.ok && applied.warning ? `\nWarning: ${applied.warning}` : "";
				const needsAttention = !applied.ok || Boolean(applied.warning) || (applied.ok && !applied.receiptId);
				const resultSummary = applied.ok
					? `${applied.changed} replacement${applied.changed === 1 ? "" : "s"} applied${applied.warning ? "; receipt finalization warning" : ""}`
					: applied.uncertain ? "outcome uncertain; memory may have changed" : `not applied: ${applied.reason}`;
				if (!report(target, "Mind optimization result", `Bounded coverage: one selected record window; ${this.last}${withheld}\n${provenance}${receipt}${warning}`, resultSummary, !applied.ok || Boolean(applied.warning), needsAttention)) return;
				if (!applied.ok || applied.warning) return;
			}
		} catch {
			this.last = "explicit review failed unexpectedly; inspect current memory before retrying because apply may have completed";
			if (activeTarget && current()) report(activeTarget, "Mind optimization result", `Bounded review failed unexpectedly; ${this.last}.`, "review failed unexpectedly; inspect current memory before retrying", true);
		} finally {
			try { optimizer.invalidate(); } catch { /* Run-local plan cleanup cannot change completed review/apply results. */ }
			this.workerReleases.delete(releaseWorkerWait);
			if (this.running === running) this.running = undefined;
			if (running.settledGeneration === this.generation) this.settled();
		}
	}
}

export function formatAutoInputSkip(target: Target, inspection: OptimizeInspection, page: Pick<Extract<AutoInputPage, { reason: AutoInputSkipReason }>, "reason" | "eligibleCount" | "nextRotation" | "pageComplete">): string {
	const offset = Number.isSafeInteger(inspection.offset) && inspection.offset >= 0 ? inspection.offset : 0;
	const returned = Array.isArray(inspection.entries) ? inspection.entries.length : 0;
	const matched = Number.isSafeInteger(inspection.matched) && inspection.matched >= 0 ? inspection.matched : 0;
	const total = Number.isSafeInteger(inspection.total) && inspection.total >= 0 ? inspection.total : 0;
	const eligible = Number.isSafeInteger(page.eligibleCount) && page.eligibleCount >= 0 ? page.eligibleCount : 0;
	const coverage = page.pageComplete ? "end of candidate page reached" : `within-page rotation continues at ${page.nextRotation}`;
	const morePages = inspection.nextOffset === undefined ? "" : `; next rotation page position ${inspection.nextOffset}`;
	const reasons = {
		"invalid-input": "the bounded input or owner identity was invalid",
		"empty-page": "the selected page is empty or exhausted; this does not establish that the whole target is empty",
		"no-safe-owned-facts": "this page contains no safe, owned eligible facts",
		"single-short-record": "the only admitted safe, owned fact in this selected window is shorter than the 1,200-character single-record minimum",
		"input-budget": "the 24,000-character input budget cannot admit enough full records in this window; records are not split or truncated",
	} satisfies Record<AutoInputSkipReason, string>;
	const headlines: Record<AutoInputSkipReason, string> = {
		"invalid-input": "invalid input",
		"empty-page": "empty/exhausted page",
		"no-safe-owned-facts": "no safe/owned facts",
		"single-short-record": "single fact under 1,200 characters",
		"input-budget": "full-record input budget too small",
	};
	return `Target: ${target} — skipped: ${headlines[page.reason]}; no worker started, no memory changed.\nSelected page position ${offset}: ${returned} record(s) returned of ${matched} inspection matches; ${eligible} safe/owned eligible record(s); ${total} active record(s) in this target; ${coverage}${morePages}.\nReason: ${reasons[page.reason]}.`;
}

function undoCommand(receiptId: string, target: Target): string {
	return `/mind optimize undo ${receiptId} ${target}`;
}

/** The automatic pass's audit entry: ids and counts, bounded whatever the records hold; the receipt keeps their full before-images. */
function formatAutoAudit(plan: OptimizePlan): string {
	const changes = plan.changes.map((change) => {
		const [kept, ...dropped] = change.before;
		return `- keep ${kept!.id}; drop ${dropped.map((entry) => entry.id).join(", ")}`;
	});
	return `No model: each kept record was just saved and restates, word for word, the older records dropped beside it.\nStaged · ${plan.beforeCount} entries → ${plan.afterCount}; the receipt holds the full before-images.\n${changes.join("\n")}\nAutomatic apply pending; it proceeds only while this owner and snapshot remain current.`;
}

function formatAutoPlan(plan: OptimizePlan): string {
	return `Staged proposed change · ${plan.beforeCount} entries → ${plan.afterCount}\n${JSON.stringify(plan.changes, null, 2)}`;
}
