/** Event-driven maintenance: one visible Persona worker, bounded evidence, existing CAS writes. */
import { buildAutoPrompt, consolidationRisks, parseAutoProposal, restatedPairs, selectAutoInputPage, type AutoInputPage, type AutoInputSkipReason, type AutoOptimizeTarget, type AutoReviewCursor, type AutoReviewSnapshot } from "../core/auto-optimize.ts";
import type { MemoryOptimizer } from "../core/optimize-service.ts";
import type { MindWorkerAdmission, MindWorkerResult } from "./mind-worker.ts";
import type { OptimizeFailure, OptimizeInspection, OptimizePlan } from "../core/optimize.ts";

export const AUTO_INPUT_TOKEN_THRESHOLD = 1_000_000;
export const AUTO_COOLDOWN_MS = 5 * 60_000;
export const AUTO_IDLE_MS = 2_000;
export const AUTO_ATTEMPT_ENTRY = "pi-persona-mind-auto-attempt";
/** Shutdown bound for awaiting a Persona worker's completion; local apply/persistence stays joined. */
export const SHUTDOWN_WORKER_WAIT_MS = 5_000;
/** Stands in for a worker whose completion shutdown stopped waiting for: an interruption, never completed work. */
export const WORKER_WAIT_RELEASED: MindWorkerResult = { status: "stopped", ok: false, output: "", error: "Mind stopped waiting for the worker at shutdown" };
/** Receipts a restart restores per owner; the in-memory mirror keeps the same window. */
const ATTEMPT_HISTORY = 64;
type Target = AutoOptimizeTarget;
type Optimizer = Pick<MemoryOptimizer, "inspectReviewPage" | "preview" | "apply" | "invalidate">;
export interface AutoAttempt { digest: string; at: number; state: "started" | "settled"; target?: Target; explicit?: true }
/** Parent-held single-flight lease spanning evidence, worker, preview and user apply. */
export interface ReviewReservation {
	current(): boolean;
	launched(digest: string): void;
	settled(): void;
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
	recordAttempt(attempt: AutoAttempt): void;
	attempts: AutoAttempt[];
}
interface Options { now?: () => number; schedule?: (work: () => void, delay: number) => () => void }

export class AutoOptimizeScheduler {
	private readonly now: () => number;
	private readonly schedule: NonNullable<Options["schedule"]>;
	private owner: AutoOptimizeOwner | undefined;
	private enabled = true;
	private pending = new Set<Target>();
	private retryTargets = new Set<Target>();
	/** The launch cursor is known only in memory; a restored retry has no verifiable position. */
	private retryAttempts = new Map<Target, { digest: string; at: number; cursor?: AutoReviewCursor }>();
	private cursors = new Map<Target, AutoReviewCursor>();
	private inputTokens = 0;
	private seen = new Set<string>();
	/** Receipts as a restart would load them: parking is derived from these, never from enabled or retry state. */
	private attempts: AutoAttempt[] = [];
	private workerReleases = new Set<() => void>();
	private lastAttempt = -Infinity;
	private generation = 0;
	private disabledGeneration = 0;
	private timer: (() => void) | undefined;
	private timerGeneration = 0;
	private running: { optimizer: Optimizer; generation: number; settledGeneration?: number; cancel?: () => void; retryTarget?: Target; explicit?: boolean; parkOnInterrupt?: string } | undefined;
	private review: { target: Target; attempt?: { digest: string; at: number }; settled: boolean } | undefined;
	private work: Promise<void> = Promise.resolve();
	private last = "waiting for new memory";

	constructor(options: Options = {}) {
		this.now = options.now ?? Date.now;
		this.schedule = options.schedule ?? ((work, delay) => { const timer = setTimeout(work, delay); timer.unref(); return () => clearTimeout(timer); });
	}
	activate(owner: AutoOptimizeOwner, enabled = this.enabled): void {
		this.stop(); this.owner = owner; this.enabled = enabled;
		this.attempts = owner.attempts.slice(-ATTEMPT_HISTORY);
		this.cursors = new Map(owner.allowedTargets.map((target) => [target, { offset: 0, withinPage: 0 }]));
		const settledDigests = new Set(owner.attempts.filter((attempt) => attempt.state === "settled").map((attempt) => attempt.digest));
		this.seen = new Set([...settledDigests].slice(-64));
		this.lastAttempt = Math.max(-Infinity, ...owner.attempts.filter((a) => a.at <= this.now()).map((a) => a.at));
		// A later attempt supersedes the interrupted trigger for that tier, even when new
		// records changed its digest. Never resurrect an older launch after the retry settled.
		const latestByTarget = new Map<Target, AutoAttempt>();
		for (const attempt of this.attempts) if (attempt.target) latestByTarget.set(attempt.target, attempt);
		let parked = false;
		for (const attempt of latestByTarget.values()) {
			if (attempt.state !== "started" || attempt.explicit || settledDigests.has(attempt.digest) || !attempt.target || !owner.allowedTargets.includes(attempt.target)) continue;
			// Two consecutive interrupted launches of one input already spent its single retry; a
			// restore must not grant another background run (e.g. a review that keeps hitting a deadline).
			if (interruptedTwice(this.attempts, attempt.target, attempt.digest)) { parked = true; continue; }
			if (!this.enabled) continue;
			this.pending.add(attempt.target);
			this.retryTargets.add(attempt.target);
			this.retryAttempts.set(attempt.target, { digest: attempt.digest, at: attempt.at });
		}
		this.last = this.retryTargets.size ? "interrupted review pending" : parked ? "interrupted review parked until its records change" : "waiting for new memory";
	}
	stop(): void { this.review = undefined; this.interrupt(); this.owner = undefined; this.pending.clear(); this.retryTargets.clear(); this.retryAttempts.clear(); this.cursors.clear(); this.inputTokens = 0; this.seen.clear(); this.attempts = []; this.lastAttempt = -Infinity; }
	interrupt(): void {
		this.timer?.(); this.timer = undefined; this.timerGeneration++; this.generation++;
		if (this.enabled && !this.running?.explicit && this.running?.retryTarget && !this.running.parkOnInterrupt) {
			this.pending.add(this.running.retryTarget);
			this.retryTargets.add(this.running.retryTarget);
		}
		this.running?.optimizer.invalidate(); this.running?.cancel?.();
	}
	setEnabled(enabled: boolean): void {
		const wasEnabled = this.enabled;
		this.enabled = enabled;
		if (!enabled) {
			this.disabledGeneration++;
			this.interrupt();
			this.pending.clear();
			this.retryTargets.clear();
			this.retryAttempts.clear();
			this.last = "automatic review disabled";
		}
		else {
			if (!wasEnabled) this.last = "waiting for new memory";
			this.settled();
		}
	}
	status(): string {
		const remaining = Math.max(0, AUTO_INPUT_TOKEN_THRESHOLD - this.inputTokens);
		const retryPending = [...this.pending].some((target) => this.retryTargets.has(target));
		const gate = retryPending ? "interrupted review pending; retry follows cooldown without another token wait"
			: this.pending.size === 0 ? this.lastAttempt === -Infinity ? "first review waits for new memory" : "no dirty memory; new memory is required"
				: this.lastAttempt === -Infinity ? "first dirty review is ready after idle"
					: `dirty review pending; ${remaining.toLocaleString("en-US")} main input tokens remain`;
		const activity = this.review ? `knowledge review ${this.review.attempt ? "active" : "reserved"} — ${this.review.target}` : this.running ? "Mind worker active" : this.last;
		return `${this.enabled ? "on" : "off"} · ${activity} · ${gate} · ${this.inputTokens.toLocaleString("en-US")}/${AUTO_INPUT_TOKEN_THRESHOLD.toLocaleString("en-US")} main input tokens since last attempt`;
	}
	memoryAdded(target: Target): void { if (this.enabled && this.owner && this.allows(this.owner, target)) this.pending.add(target); }
	tokensUsed(mainInputTokens: number): void { if (this.owner && Number.isSafeInteger(mainInputTokens) && mainInputTokens > 0) this.inputTokens = Math.min(AUTO_INPUT_TOKEN_THRESHOLD, this.inputTokens + mainInputTokens); }
	settled(): void {
		const owner = this.owner;
		if (!this.enabled || !owner || !this.safeCurrent(owner) || !this.safeIdle(owner)) return;
		if (this.running) {
			// The foreground can settle before a cancelled worker or inspection releases its slot.
			// Retain that edge only while it belongs to the latest generation.
			if (this.running.generation !== this.generation) this.running.settledGeneration = this.generation;
			return;
		}
		if (this.review || this.timer || !this.pending.size) return;
		const tokenReady = this.lastAttempt === -Infinity || this.inputTokens >= AUTO_INPUT_TOKEN_THRESHOLD;
		const eligiblePending = [...this.pending].some((target) => this.allows(owner, target) && (this.retryTargets.has(target) || tokenReady));
		if (!eligiblePending) return;
		const generation = this.generation;
		const timerGeneration = ++this.timerGeneration;
		this.timer = this.schedule(() => {
			if (timerGeneration !== this.timerGeneration) return;
			this.timer = undefined;
			if (generation !== this.generation || this.running || this.review) return;
			this.work = this.run().catch(() => { this.last = "inspection failed; no automatic retry"; });
		}, Math.max(AUTO_IDLE_MS, this.lastAttempt + AUTO_COOLDOWN_MS - this.now()));
	}
	/** Reserve explicit review without spending an attempt or cancelling a real worker.
	 * Lease identity, not scheduler generation, survives the review's own UI prompts.
	 */
	reserveReview(target: Target): ReviewReservation | undefined {
		const owner = this.owner;
		if (!owner || !this.safeCurrent(owner) || !this.safeIdle(owner) || !this.allows(owner, target) || this.running || this.review) return undefined;
		this.timer?.(); this.timer = undefined; this.timerGeneration++;
		const lease: NonNullable<AutoOptimizeScheduler["review"]> = { target, settled: false };
		this.review = lease;
		const current = () => this.review === lease && this.safeCurrent(owner) && this.safeIdle(owner) && this.allows(owner, target);
		return {
			current,
			launched: (digest) => {
				if (!current()) throw new Error("knowledge review reservation is no longer current or was released");
				if (lease.attempt) throw new Error("knowledge review launch already recorded");
				if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error("knowledge review digest must be a SHA-256 lowercase hex string");
				const at = this.now();
				// Called only after actual Persona admission: reset even if recording fails.
				lease.attempt = { digest, at };
				this.lastAttempt = at; this.inputTokens = 0;
				this.retryTargets.delete(target); this.retryAttempts.delete(target);
				this.remember(owner, target, digest, "started", at, true);
			},
			settled: () => {
				if (!current() || !lease.attempt || lease.settled) return;
				this.remember(owner, target, lease.attempt.digest, "settled", lease.attempt.at, true);
				lease.settled = true;
			},
			release: () => {
				if (this.review !== lease) return;
				this.review = undefined;
				this.last = lease.settled ? "knowledge review settled" : "knowledge review released; no automatic retry";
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
		this.work = this.run(targets, true, qualifyTargets).catch(() => {
			if (generation !== this.generation || !this.safeCurrent(owner) || !this.safeIdle(owner)) return;
			this.last = "explicit review failed; inspect current memory before retrying because apply may have completed";
			const label = targets.join(", ");
			try { owner.report(qualifyTargets ? `Mind optimization result — ${targets[0]}` : "Mind optimization result", qualifyTargets ? `Targets ${label} — failed unexpectedly; inspect current memory before retrying because apply may have completed.\n${this.last}.` : `Bounded review failed unexpectedly; ${this.last}.`); } catch { /* owner reporting is best-effort */ }
		}).finally(() => {
			if (generation === this.generation && this.safeCurrent(owner) && this.safeIdle(owner) && this.pending.size) this.settled();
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
	private remember(owner: AutoOptimizeOwner, target: Target, digest: string, state: AutoAttempt["state"], at: number, explicit = false): void {
		const attempt: AutoAttempt = { digest, target, at, state, ...(explicit ? { explicit: true } : {}) };
		owner.recordAttempt(attempt);
		this.attempts.push(attempt); if (this.attempts.length > ATTEMPT_HISTORY) this.attempts.shift();
		if (state === "settled") {
			this.seen.add(digest); while (this.seen.size > 64) this.seen.delete(this.seen.values().next().value!);
		}
	}
	/**
	 * A skipped window never settles a pending retry; only a completed review does. The retry is
	 * dropped without a receipt when its own launch cursor no longer yields its input. Elsewhere
	 * (rotation moved, or a restore that cannot know the position) it stays owed, not pending:
	 * the next dirty trigger for the tier may use it, and any launch on the tier consumes it.
	 */
	private skipRetryWindow(target: Target, cursor: AutoReviewCursor): void {
		const launchedAt = this.retryAttempts.get(target)?.cursor;
		const ownWindow = launchedAt === cursor;
		if (this.retryTargets.has(target) && !ownWindow) return;
		this.retryAttempts.delete(target);
		this.retryTargets.delete(target);
	}
	private async run(explicitTargets?: readonly Target[], explicit = false, qualifyTargets = false): Promise<void> {
		const owner = this.owner;
		if (!owner || (!explicit && !this.enabled) || !this.safeCurrent(owner) || !this.safeIdle(owner) || this.running || this.review) return;
		const generation = this.generation;
		const disabledGeneration = this.disabledGeneration;
		const current = () => generation === this.generation && (explicit || this.enabled) && this.safeIdle(owner) && this.safeCurrent(owner);
		const mayRetry = () => !explicit && this.enabled && this.disabledGeneration === disabledGeneration && this.safeCurrent(owner);
		const targets = explicit ? explicitTargets ?? [] : [...this.pending];
		let optimizer: Optimizer;
		try { optimizer = owner.optimizer(); } catch (error) {
			if (!explicit) throw error;
			if (!current()) return;
			this.last = "optimizer setup failed; no worker started, no memory changed";
			const body = `${qualifyTargets ? "Batch stopped; not reviewed" : "Target not reviewed"}: ${targets.join(", ")}.\nBounded review could not start: ${this.last}. See /mind doctor.`;
			try { owner.report(qualifyTargets ? `Mind optimization result — ${targets[0]}` : "Mind optimization result", body); } catch { /* owner reporting is best-effort */ }
			return;
		}
		const running: NonNullable<AutoOptimizeScheduler["running"]> = { optimizer, generation, explicit };
		// Latched, so a second wait in the same run (cancel-then-join) also returns once released.
		let releaseWorkerWait!: () => void;
		const workerWaitReleased = new Promise<MindWorkerResult>((resolve) => { releaseWorkerWait = () => resolve(WORKER_WAIT_RELEASED); });
		this.workerReleases.add(releaseWorkerWait);
		let attemptRecorded = false;
		let unsettledTarget: Target | undefined;
		let nextCursor: AutoReviewCursor | undefined;
		let retryRequiresSettled = false;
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
				automatic: !explicit, target, phase: title.endsWith("proposal") ? "proposal" : "result", summary: outcome, attention,
			});
			return true;
		};
		this.running = running;
		try {
			for (const target of targets) {
				activeTarget = target;
				if (!current()) return;
				if (!this.allows(owner, target)) { this.pending.delete(target); this.retryTargets.delete(target); continue; }
				const retry = this.retryTargets.has(target);
				const tokenReady = this.lastAttempt === -Infinity || this.inputTokens >= AUTO_INPUT_TOKEN_THRESHOLD;
				if (!explicit && !retry && !tokenReady) continue;
				if (!explicit) this.pending.delete(target);
				const cursor = this.cursors.get(target) ?? { offset: 0, withinPage: 0 };
				let snapshot: AutoReviewSnapshot | OptimizeFailure;
				try {
					snapshot = await optimizer.inspectReviewPage(target, cursor);
				} catch {
					if (!current()) {
						if (mayRetry()) this.pending.add(target);
						return;
					}
					this.last = "store inspection failed; see /mind doctor";
					if (explicit) report(target, "Mind optimization result", `Bounded review could not inspect this record window: ${this.last}.`, "inspection failed; no worker started", true);
					if (explicit) return;
					continue;
				}
				if (!current()) {
					// An interruption can invalidate the in-flight read without revoking the owner.
					// Keep its trigger so a later settled event can retry the inspection.
					if (mayRetry()) this.pending.add(target);
					return;
				}
				if ("ok" in snapshot) {
					this.last = "store inspection refused; see /mind doctor";
					if (explicit) report(target, "Mind optimization result", `Bounded review stopped before worker admission: ${this.last}.`, "inspection refused; no worker started", true);
					if (explicit) return;
					continue;
				}
				const { inspection, newest, nextBefore, olderPair } = snapshot;
				if (inspection.target !== target) {
					this.last = "store inspection returned a different tier; no worker started";
					if (explicit) report(target, "Mind optimization result", `Bounded review stopped before worker admission: ${this.last}.`, "inspection returned the wrong target; no worker started", true);
					if (explicit) return;
					continue;
				}
				const page = selectAutoInputPage(inspection, owner.persona, cursor.withinPage, { ...(newest ? { newest } : {}), ...(cursor.order ? { order: cursor.order } : {}), ...(!explicit && olderPair ? { olderPair } : {}) });
				nextCursor = page.pageComplete
					? { offset: inspection.nextOffset ?? 0, withinPage: 0, ...(nextBefore ? { before: nextBefore } : {}) }
					: { offset: cursor.offset, withinPage: page.nextRotation, order: page.order, ...(nextBefore ? { nextBefore } : {}) };
				const input = page.input;
				if (!input) {
					if (explicit) this.retryTargets.delete(target);
					else this.skipRetryWindow(target, cursor);
					this.cursors.set(target, nextCursor);
					this.last = "no eligible records in this bounded page";
					if (explicit && !report(target, "Mind optimization result", formatAutoInputSkip(target, inspection, page))) return;
					continue;
				}
				if (!explicit && interruptedTwice(this.attempts, target, input.digest)) {
					// Rotation passes a parked window without a settled receipt or seen entry, so it is
					// bypassed again whenever the cursor returns while unchanged and is reviewed once it changes.
					this.skipRetryWindow(target, cursor);
					this.cursors.set(target, nextCursor);
					this.last = "this bounded record set is parked until its records change";
					continue;
				}
				if (!explicit && this.seen.has(input.digest)) {
					this.skipRetryWindow(target, cursor);
					this.cursors.set(target, nextCursor);
					this.last = "this bounded record set was already reviewed";
					continue;
				}
				// A paid review needs something the wording check can accept: two records repeating a sentence.
				if (!explicit && !restatedPairs(input.entries).length) {
					this.skipRetryWindow(target, cursor);
					this.seen.add(input.digest);
					while (this.seen.size > 64) this.seen.delete(this.seen.values().next().value!);
					this.cursors.set(target, nextCursor);
					this.last = "no record restates another same-kind record in this bounded page";
					continue;
				}
				if (!current()) return;
				const worker = owner.launch(buildAutoPrompt(input, explicit ? "explicit" : "automatic"));
				if (!worker.ok) {
					if (!explicit) this.pending.add(target);
					this.last = worker.reason;
					if (explicit) report(target, "Mind optimization result", `Bounded review was not admitted: ${worker.reason}. No memory changed.`, "worker admission refused; no memory changed", true);
					return;
				}
				const attemptAt = this.now();
				running.cancel = worker.cancel;
				running.retryTarget = target;
				this.retryTargets.delete(target);
				// Explicit requests bypass admission gates, but every actual worker resets the
				// automatic baseline so a queued dirty tier cannot run again seconds later.
				this.lastAttempt = attemptAt; this.inputTokens = 0;
				this.last = "Mind is reviewing memory";
				unsettledTarget = target;
				const settle = (): void => {
					this.remember(owner, target, input.digest, "settled", attemptAt, explicit);
					if (nextCursor) this.cursors.set(target, nextCursor);
					this.retryAttempts.delete(target);
					unsettledTarget = undefined;
				};
				try {
					this.remember(owner, target, input.digest, "started", attemptAt, explicit);
					if (!explicit) {
						this.retryAttempts.set(target, { digest: input.digest, at: attemptAt, cursor });
						attemptRecorded = true;
						// The receipts already hold this input's earlier interruption, however that
						// launch ended or was retried: interrupting this one parks it, as after a restart.
						if (interruptedTwice(this.attempts, target, input.digest)) running.parkOnInterrupt = input.digest;
					}
				} catch {
					try { running.cancel?.(); } catch { /* best-effort stop before apply */ }
					this.last = "attempt could not be saved; worker cancelled before apply";
					// Keep the one-worker slot until cancellation has actually joined its worker.
					try { await Promise.race([worker.completion, workerWaitReleased]); } catch { /* failed cancellation is still terminal */ }
					report(target, explicit ? "Mind optimization result" : "Mind automatic result",
						`Bounded review stopped: ${this.last}; memory unchanged.\nWorker ${worker.runId} · ${worker.model} · ${worker.thinking}`,
						"attempt could not be saved; memory unchanged", explicit, true);
					return;
				}
				const result = await Promise.race([worker.completion, workerWaitReleased]);
				if (!current()) return;
				if (workerWasStopped(result)) {
					if (!explicit && running.parkOnInterrupt) {
						unsettledTarget = undefined;
						this.retryAttempts.delete(target);
						this.last = "review interrupted twice on unchanged records; parked until its records change";
						report(target, "Mind automatic result", `Bounded review interrupted twice on the same records; memory unchanged. It is not retried until those records change.\nWorker ${worker.runId} · ${worker.model} · ${worker.thinking}`, "interrupted twice; parked until its records change");
						return;
					}
					if (!explicit) {
						retryRequiresSettled = true;
						this.pending.add(target);
						this.retryTargets.add(target);
					}
					unsettledTarget = undefined;
					this.last = explicit ? "explicit review stopped; memory unchanged" : "review interrupted; waiting for the next settled event";
					if (explicit) report(target, "Mind optimization result", this.last, "worker stopped; memory unchanged", true);
					return;
				}
				const provenance = `Worker ${worker.runId} · ${worker.model} · ${worker.thinking}${result.resultRef ? `\nTerminal report: ${result.resultRef}` : ""}`;
				if (!result.ok) {
					settle(); this.last = "worker failed; memory unchanged";
					report(target, explicit ? "Mind optimization result" : "Mind automatic optimization", `Bounded review · ${this.last}${result.error ? `: ${result.error}` : ""}\n${provenance}`, "worker failed; memory unchanged", explicit, true);
					return;
				}
				const parsed = parseAutoProposal(result.output, input);
				if (!parsed.ok) {
					settle(); this.last = "proposal refused; memory unchanged";
					report(target, explicit ? "Mind optimization result" : "Mind automatic optimization", `Bounded review · ${this.last}: ${parsed.reason}\n${provenance}`, "proposal refused; memory unchanged", explicit, true);
					return;
				}
				if (!parsed.operations.length) {
					settle(); this.last = "bounded review found no safe consolidation in this record set";
					if (explicit) report(target, "Mind optimization result", `Bounded coverage: one selected record window; ${this.last}.\n${provenance}`, "reviewed no-op; no safe consolidation in this window");
					if (!explicit) return;
					continue;
				}
				if (!explicit && parsed.operations.some((operation) => operation.sourceIds.length < 2)) {
					settle(); this.last = "proposal ineligible for automatic consolidation; memory unchanged";
					return;
				}
				// Only dropping a record another one restates in full is applied here; any other operation leaves its records
				// unchanged. An explicit run shows those as suggestions, an automatic one stays quiet.
				const risks = consolidationRisks(input, parsed.operations);
				const operations = parsed.operations.filter((_, index) => !risks.some((risk) => risk.index === index));
				const withheld = risks.length && explicit
					? `\nSuggested, not applied (${risks.length} of ${parsed.operations.length}); these records are unchanged:\n${risks.map((risk) => `- ${risk.sourceIds.join(" + ")} → ${JSON.stringify(parsed.operations[risk.index]!.text)} (${risk.reason})`).join("\n")}\nThis review applies only the removal of a sentence its sources repeat word for word. To accept a suggestion, ask the assistant to consolidate those records: memory optimize stages the exact replacement before applying. To correct or retire a fact, select it in F10 or run /mind review ${target}.`
					: "";
				if (!operations.length) {
					// Like a reviewed no-op: nothing to act on.
					settle(); this.last = "no proposed operation only dropped a restated record; memory unchanged";
					if (explicit) report(target, "Mind optimization result", `Bounded coverage: one selected record window; ${this.last}.${withheld}\n${provenance}`, "suggestions only; memory unchanged");
					if (!explicit) return;
					continue;
				}
				if (!current()) return;
				const plan = await optimizer.preview({ target: input.target, fingerprint: input.fingerprint, operations });
				if (!current()) return;
				if (!plan.ok) {
					settle(); this.last = "store or proposal changed; nothing applied";
					report(target, explicit ? "Mind optimization result" : "Mind automatic optimization", `Bounded coverage: one selected record window; ${this.last}: ${plan.reason}\n${provenance}`, "proposal refused or stale; nothing applied", explicit, true);
					return;
				}
				if (!report(target, explicit ? "Mind optimization proposal" : "Mind automatic proposal", `${provenance}\n${formatAutoPlan(plan)}${withheld}\n${explicit ? "Validated apply pending" : "Automatic apply pending"}; it proceeds only while this owner and snapshot remain current.`, "proposal staged; validated apply pending")) return;
				if (!current()) return;
				const applied = await optimizer.apply(plan.planId);
				if (!current()) return;
				settle();
				this.last = applied.ok ? `${applied.beforeCount} → ${applied.afterCount} memories; ${applied.changed} replacement(s)` : `not applied: ${applied.reason}`;
				const receipt = applied.ok
					? applied.receiptId ? `\nUndo: /mind optimize undo ${applied.receiptId} ${applied.target}.` : "\nNo durable undo receipt was returned."
					: "";
				const warning = applied.ok && applied.warning ? `\nWarning: ${applied.warning}` : "";
				const needsAttention = !applied.ok || Boolean(applied.warning) || (applied.ok && !applied.receiptId);
				const resultSummary = applied.ok
					? `${applied.changed} replacement${applied.changed === 1 ? "" : "s"} applied${applied.warning ? "; receipt finalization warning" : !applied.receiptId && !explicit ? "; receipt warning" : ""}`
					: `not applied: ${applied.reason}`;
				if (!report(target, explicit ? "Mind optimization result" : "Mind automatic result", `Bounded coverage: one selected record window; ${this.last}${withheld}\n${provenance}${receipt}${warning}`, resultSummary, explicit && (!applied.ok || Boolean(applied.warning)), needsAttention)) return;
				if (!applied.ok || applied.warning || !explicit) return;
			}
		} catch (error) {
			if (!explicit) {
				this.last = "automatic review failed unexpectedly; inspect current memory before retrying because apply may have completed";
				if (unsettledTarget && current()) {
					const attempt = this.retryAttempts.get(unsettledTarget);
					if (attempt) {
						try {
							// Terminal failure is not completed coverage. Persist suppression without
							// advancing the cursor, so reload cannot retry a possibly committed apply.
							this.remember(owner, unsettledTarget, attempt.digest, "settled", attempt.at);
							this.retryAttempts.delete(unsettledTarget);
							this.retryTargets.delete(unsettledTarget);
							unsettledTarget = undefined;
						} catch { /* Keep the warning even when terminal accounting cannot be saved. */ }
					}
				}
				if (activeTarget && current()) {
					try { report(activeTarget, "Mind automatic result", this.last, "review failed; inspect memory before retrying", false, true); } catch { /* reporting can itself fail */ }
				}
				return;
			}
			this.last = "explicit review failed unexpectedly; inspect current memory before retrying because apply may have completed";
			if (activeTarget && current()) report(activeTarget, "Mind optimization result", `Bounded review failed unexpectedly; ${this.last}.`, "review failed unexpectedly; inspect current memory before retrying", true);
		} finally {
			try { optimizer.invalidate(); } catch { /* Run-local plan cleanup cannot change completed review/apply results. */ }
			this.workerReleases.delete(releaseWorkerWait);
			if (this.running === running) this.running = undefined;
			if (unsettledTarget !== undefined && !current()) {
				// The receipts already park this input; disabling withdraws retry permission, not that fact.
				if (running.parkOnInterrupt) {
					this.retryAttempts.delete(unsettledTarget);
					if (mayRetry()) this.last = "review interrupted twice on unchanged records; parked until its records change";
				} else if (mayRetry()) {
					this.pending.add(unsettledTarget);
					this.retryTargets.add(unsettledTarget);
					this.last = "review interrupted; waiting for the next settled event";
				}
			}
			// One actual attempt may leave other dirty tiers pending; they need the input floor
			// and cooldown. Only the same interrupted tier bypasses the token floor.
			if (running.settledGeneration === this.generation || (!explicit && attemptRecorded && current() && !retryRequiresSettled)) this.settled();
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

/**
 * True when the tier's receipts hold two consecutive automatic started receipts for this input with
 * no later settlement of it. In-memory scheduling and restart restoration share this one derivation.
 */
function interruptedTwice(attempts: readonly AutoAttempt[], target: Target, digest: string): boolean {
	let run = 0;
	let parked = false;
	for (const attempt of attempts) {
		if (attempt.target !== target) continue;
		if (attempt.digest === digest && attempt.state === "settled") { run = 0; parked = false; }
		else if (attempt.digest === digest && attempt.state === "started" && !attempt.explicit) { run++; if (run >= 2) parked = true; }
		else run = 0;
	}
	return parked;
}

function workerWasStopped(result: MindWorkerResult): boolean {
	return result.status === "stopped";
}

function formatAutoPlan(plan: OptimizePlan): string {
	return `Staged proposed change · ${plan.beforeCount} entries → ${plan.afterCount}\n${JSON.stringify(plan.changes, null, 2)}`;
}
