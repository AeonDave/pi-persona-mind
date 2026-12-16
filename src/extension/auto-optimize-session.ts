/** Pi lifecycle adapter. The scheduler never wakes the supervisor or owns its conversation. */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { MindService } from "../core/service.ts";
import type { Scope } from "../core/scope.ts";
import type { AutoOptimizeTarget } from "../core/auto-optimize.ts";
import { AutoOptimizeScheduler, SHUTDOWN_WORKER_WAIT_MS, type AutoOptimizeReportContext, type ReviewReservation } from "./auto-optimize.ts";
import { launchMindWorker } from "./mind-worker.ts";
import { MIND_RESULT_ENTRY_TYPE } from "../ui/mind-result-card.ts";

interface Dependencies {
	isDelegatedLeg: boolean;
	available(ctx: ExtensionContext): boolean;
	captureOwner(ctx: ExtensionContext): () => boolean;
	scope(ctx: ExtensionContext): Scope;
	persona(ctx: ExtensionContext): string | null;
	mind(ctx: ExtensionContext): MindService;
}

/** Maps successful memory writes to their owned optimizer tier; shared LTM is never automatic. */
export function autoOptimizeTarget(input: unknown): AutoOptimizeTarget | undefined {
	if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
	const value = input as Record<string, unknown>;
	const scope = value.scope;
	if (scope !== undefined && scope !== "project" && scope !== "persona" && scope !== "shared") return undefined;
	if (value.action === "remember") {
		if (value.term === "short") return scope === undefined || scope === "project" ? "project" : undefined;
		if (value.term !== "long" || scope === undefined || scope === "shared") return undefined;
		return scope === "project" ? "project-long" : "persona";
	}
	if (value.action === "promote") {
		if (scope === "shared") return undefined;
		return scope === "persona" ? "persona" : "project-long";
	}
	return undefined;
}

export interface AutoOptimizeSession {
	activate(ctx: ExtensionContext, resetPreference?: boolean): void;
	revoke(): void;
	status(): string;
	setEnabled(enabled: boolean): void;
	targets(): readonly AutoOptimizeTarget[];
	startExplicit(target?: AutoOptimizeTarget): boolean;
	reserveReview(target: AutoOptimizeTarget): ReviewReservation | undefined;
}

export function installAutoOptimize(pi: ExtensionAPI, deps: Dependencies): AutoOptimizeSession {
	const scheduler = new AutoOptimizeScheduler();
	let boundKey: string | undefined;
	let boundContext: ExtensionContext | undefined;
	const safeAvailable = (ctx: ExtensionContext): boolean => {
		try { return !deps.isDelegatedLeg && ctx.hasUI && ctx.mode !== "print" && deps.available(ctx); }
		catch { return false; }
	};
	const revoke = (): void => { boundKey = undefined; boundContext = undefined; scheduler.stop(); };
	const activate = (ctx: ExtensionContext, resetPreference = false): void => {
		if (!safeAvailable(ctx)) { revoke(); return; }
		const scope = deps.scope(ctx);
		// Automatic project maintenance never creates home-directory stores.
		const key = JSON.stringify([ctx.sessionManager.getSessionId(), ctx.sessionManager.getSessionFile(), scope.persona, scope.paths]);
		if (!resetPreference && boundKey === key && boundContext?.sessionManager === ctx.sessionManager) return;
		boundKey = key; boundContext = ctx;
		const captured = deps.captureOwner(ctx);
		const current = () => boundKey === key && boundContext?.sessionManager === ctx.sessionManager && safeAvailable(ctx) && captured();
		const owner = {
			key, persona: scope.persona, current,
			allowedTargets: scope.homeWorkspace ? ["persona"] as const : ["project", "project-long", "persona"] as const,
			idle: () => ctx.isIdle() && !ctx.hasPendingMessages(),
			optimizer: () => deps.mind(ctx).createOptimizer(),
			launch: (task: string) => launchMindWorker(pi, ctx.sessionManager.getSessionId(), deps.persona(ctx), task),
			report: (title: string, body: string, reportContext?: AutoOptimizeReportContext) => {
				if (!current()) throw new Error("automatic memory owner changed");
				if (reportContext?.automatic && reportContext.phase === "proposal") {
					pi.appendEntry("pi-persona-mind-auto-proposal", { title, content: body });
					return;
				}
				if (reportContext?.automatic && !reportContext.attention) {
					ctx.ui.notify(`mind · ${reportContext.target} · ${reportContext.summary}`, "info");
					return;
				}
				pi.appendEntry(MIND_RESULT_ENTRY_TYPE, { title, content: body, ...(reportContext?.automatic ? { reportContext } : {}) });
				if (reportContext?.automatic) {
					ctx.ui.notify(`mind · ${reportContext.target} consolidation needs attention`, "warning");
					return;
				}
				const target = / — (project(?:-long)?|persona)$/.exec(title)?.[1];
				const kind = title.includes("proposal") ? "proposal" : "review";
				ctx.ui.notify(`mind · ${target ? `${target} ` : ""}${kind} update`, "info");
			},
		};
		if (resetPreference) scheduler.activate(owner, process.env.PI_PERSONA_MIND_OPTIMIZE !== "off");
		else scheduler.activate(owner);
	};
	const memoryAdded = (ctx: ExtensionContext, target: AutoOptimizeTarget, id: string): void => {
		if (!safeAvailable(ctx)) return;
		activate(ctx);
		if ((target === "persona") || !deps.scope(ctx).homeWorkspace) scheduler.memoryAdded(target, id);
	};
	pi.on("input", () => { scheduler.interrupt(); });
	pi.on("agent_start", () => { scheduler.interrupt(); });
	pi.on("model_select", () => { scheduler.interrupt(); });
	// Native /tree preserves the session manager/id/file but revokes work accepted on its old branch.
	pi.on("session_tree", () => { scheduler.interrupt(); });
	pi.on("ui_prompt_start", () => { scheduler.interrupt(); });
	// Only a save that created a record arms the pass; renewing one that is already stored does not.
	pi.on("tool_result", (event, ctx) => {
		if (event.toolName !== "memory" || event.isError || !event.details || typeof event.details !== "object") return;
		const details = event.details as { ok?: unknown; created?: unknown; id?: unknown };
		if (details.ok !== true || details.created !== true || typeof details.id !== "string") return;
		const target = autoOptimizeTarget(event.input);
		if (target) memoryAdded(ctx, target, details.id);
	});
	pi.on("agent_settled", (event, ctx) => { if (!event.aborted && safeAvailable(ctx)) { activate(ctx); scheduler.settled(); } });
	// Bounded because Mind cannot rely on Persona's shutdown handler running first to force-settle the worker.
	pi.on("session_shutdown", async () => { revoke(); await scheduler.join(SHUTDOWN_WORKER_WAIT_MS); });
	return { activate, revoke,
		status: () => boundContext ? scheduler.status() : "inactive · automatic work requires an interactive Persona session",
		setEnabled: (enabled) => scheduler.setEnabled(enabled),
		targets: () => scheduler.targets(),
		startExplicit: (target) => scheduler.startExplicit(target),
		reserveReview: (target) => scheduler.reserveReview(target),
	};
}
