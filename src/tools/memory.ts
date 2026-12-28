/**
 * The `memory` tool — the agent-facing surface for durable knowledge.
 *
 * Translate explicit lifetimes and scopes into MindService calls and format the model's results.
 * Content and ownership are checked at the storage boundary too.
 */

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { MindToolRegistrar } from "../extension/persona-dependency.ts";

import { renderExpandableResult, toolResultText } from "../ui/presentation.ts";

import {
	clampRecallMax,
	compactMemoryText,
	DURABLE_SCOPES,
	isDurableScope,
	memoryWriteTarget,
	isMemoryId,
	MEMORY_KINDS,
	MAX_MEMORY_DERIVED_IDS,
	MAX_MEMORY_ID_CHARS,
	MAX_MEMORY_SOURCE_CHARS,
	MAX_MEMORY_TAGS,
	MAX_MEMORY_TAG_CHARS,
	MAX_MEMORY_TEXT_CHARS,
	MAX_RECALL_QUERY_CHARS,
	memoryIdMatches,
} from "../core/memory.ts";
import { MEMORY_READ_SCOPES } from "../core/memory-read.ts";
import type { MindService, RememberInput } from "../core/service.ts";
import type { SessionMemory } from "../session-memory.ts";
import type { MemoryOptimizer } from "../core/optimize-service.ts";
import { inspectBranchSaves, isOptimizeOperation, MAX_OPTIMIZE_TOTAL_SOURCES, runOptimizeAction } from "./memory-optimize.ts";
import { type OptimizeTarget, isOptimizeTarget, OPTIMIZE_TARGETS, MAX_OPTIMIZE_OPERATIONS } from "../core/optimize.ts";
import { DEFAULT_STORE_MAX_ENTRIES } from "../core/store.ts";
import { runMindActivity } from "../extension/activity.ts";
import type { MindActivityRunner } from "../extension/activity.ts";
import type { HandoffInput } from "../core/handoff.ts";
import type { HandoffResult } from "../core/handoff-store.ts";
import { formatHandoffResult, validateHandoffInput } from "./memory-handoff.ts";
import { MAX_MEMORY_HISTORY_TEXT_CHARS, runMemoryHistory } from "./memory-history.ts";

export type GetMind = (ctx: ExtensionContext) => MindService;

const READ_SCOPES = [...MEMORY_READ_SCOPES, "session"] as const;
const OPTIMIZE_MODES = ["inspect", "stage", "apply", "history", "undo"] as const;

const MemoryParams = Type.Object({
	action: Type.Enum(["remember", "recall", "read", "forget", "promote", "optimize", "handoff", "history"], { type: "string",
		description: "read = full text · promote = short → durable · optimize = consolidate · history = change receipts",
	}),
	handoff: Type.Optional(Type.Union([
		Type.Object({ operation: Type.Literal("save"), goal: Type.String({ minLength: 1, maxLength: 4096 }), completed: Type.Array(Type.String({ minLength: 1, maxLength: 2048 }), { maxItems: 32 }), pending: Type.Array(Type.String({ minLength: 1, maxLength: 2048 }), { maxItems: 32 }), nextStep: Type.String({ minLength: 1, maxLength: 4096 }), references: Type.Array(Type.String({ minLength: 1, maxLength: 2048 }), { maxItems: 32 }) }, { additionalProperties: false }),
		Type.Object({ operation: Type.Literal("list") }, { additionalProperties: false }),
		Type.Object({ operation: Type.Literal("read"), id: Type.String({ pattern: "^[a-f0-9]{32}$" }) }, { additionalProperties: false }),
		Type.Object({ operation: Type.Literal("complete"), id: Type.String({ pattern: "^[a-f0-9]{32}$" }), revision: Type.Integer({ minimum: 1 }), resolution: Type.String({ minLength: 1, maxLength: 4096 }) }, { additionalProperties: false }),
		Type.Object({ operation: Type.Literal("forget"), id: Type.String({ pattern: "^[a-f0-9]{32}$" }), revision: Type.Integer({ minimum: 1 }) }, { additionalProperties: false }),
	])),
	term: Type.Optional(
		Type.Enum(["long", "short", "session"], { type: "string",
			description: "remember: session = this branch; short = expiring project fact; long = durable, needs scope",
		}),
	),
	kind: Type.Optional(
		Type.Enum(
			MEMORY_KINDS,
			{ type: "string", description: "remember (required): content category; never changes lifetime" },
		),
	),
	text: Type.Optional(
		Type.String({
			maxLength: MAX_MEMORY_TEXT_CHARS,
			description:
				"remember (required): declarative fact in English, quoted text, commands, names and paths verbatim ('the user prefers verbose recon', never 'always be verbose'). No secrets.",
		}),
	),
	tags: Type.Optional(Type.Array(Type.String({ maxLength: MAX_MEMORY_TAG_CHARS }), { maxItems: MAX_MEMORY_TAGS, description: "Short/long: stable aliases or paths absent from text; changing tags changes the id" })),
	ttlHours: Type.Optional(Type.Number({ exclusiveMinimum: 0, description: "remember short: hours until deletion (default 48)" })),
	supersedes: Type.Optional(Type.String({ maxLength: MAX_MEMORY_ID_CHARS, description: "remember: id replaced within the same scope and lifetime; other-tier ids are refused" })),
	source: Type.Optional(Type.String({ maxLength: MAX_MEMORY_SOURCE_CHARS, description: "remember: origin, e.g. 'the user said'" })),
	derivedFrom: Type.Optional(Type.Array(Type.String({ maxLength: MAX_MEMORY_ID_CHARS }), { maxItems: MAX_MEMORY_DERIVED_IDS, description: "remember: ids of memories distilled into this one" })),
	query: Type.Optional(Type.String({ maxLength: MAX_RECALL_QUERY_CHARS, description: "recall: keywords (empty = recent); optimize inspect: substring filter" })),
	scope: Type.Optional(
		Type.Enum(READ_SCOPES, { type: "string", description: "remember long: project = stable repo facts; persona = all projects of this persona; shared = across personas. Routing, not authenticated consent. Short: project only (default). Read/recall/forget: project = durable + working; long = all durable; both = long + short, no session" }),
	),
	max: Type.Optional(Type.Number({ description: "recall: clamped 1..50 (default 8); optimize inspect: page 1..100 (default 20)" })),
	offset: Type.Optional(Type.Number({ minimum: 0, maximum: MAX_MEMORY_HISTORY_TEXT_CHARS, multipleOf: 1, description: `optimize inspect: offset 0..${DEFAULT_STORE_MAX_ENTRIES}; history detail: character offset of the next page` })),
	id: Type.Optional(Type.String({ maxLength: MAX_MEMORY_ID_CHARS, description: "read/forget/promote: entry id; session:<UUID> = session note" })),
	mode: Type.Optional(Type.Enum(OPTIMIZE_MODES, { type: "string", description: "optimize (default inspect): stage = immutable proposal; apply = plan; history = before/after receipts; undo = restore a receipt's unchanged facts" })),
	target: Type.Optional(Type.Enum(OPTIMIZE_TARGETS, { type: "string", description: "optimize: project = working, project-long = durable repo, persona/shared = durable identity/common" })),
	fingerprint: Type.Optional(Type.String({ minLength: 1, maxLength: 256, description: "optimize stage or branch next page: inspection fingerprint" })),
	operations: Type.Optional(Type.Array(Type.Object({
		sourceIds: Type.Array(Type.String({ maxLength: MAX_MEMORY_ID_CHARS }), { minItems: 1, maxItems: 16 }),
		kind: Type.Enum(MEMORY_KINDS, { type: "string" }),
		text: Type.String({ minLength: 1, maxLength: MAX_MEMORY_TEXT_CHARS }),
		tags: Type.Optional(Type.Array(Type.String({ maxLength: MAX_MEMORY_TAG_CHARS }), { maxItems: MAX_MEMORY_TAGS, description: "stage: omitted = union of sources' tags; [] clears" })),
		source: Type.Optional(Type.String({ maxLength: MAX_MEMORY_SOURCE_CHARS })),
	}, { additionalProperties: false }), { maxItems: 8, description: "optimize stage: replacements; source ids disjoint, at most 64 total" })),
	planId: Type.Optional(Type.String({ minLength: 1, maxLength: 160, description: "optimize apply: unexpired staged plan id" })),
	receiptId: Type.Optional(Type.String({ minLength: 1, maxLength: 160, description: "history detail / optimize undo: receipt id; also supply target" })),
}, { additionalProperties: false });

type MemoryToolParams = Type.Static<typeof MemoryParams>;

const SESSION_REMEMBER_EXAMPLE = '{ action: "remember", term: "session", kind: "note", text: "Keep this branch focused." }';
const SHORT_REMEMBER_EXAMPLE = '{ action: "remember", term: "short", kind: "note", text: "The staging environment is read-only today." }';
const LONG_REMEMBER_EXAMPLE = '{ action: "remember", term: "long", scope: "project", kind: "invariant", text: "This repository requires strict typechecks." }';

function recording(mind: MindService, target: OptimizeTarget) {
	const { persona, projectRoot } = mind.inspectionScope();
	return { version: 1, persona, projectRoot, target };
}

function locationLabel(target: OptimizeTarget): string {
	if (target === "project-long") return "project/long";
	return target === "project" ? "project/short" : target;
}

/** Who reads a saved fact, and how it reaches them. The home directory is not a project: its
 * project stores answer recall but are never added to context. */
function audienceOf(mind: MindService, destination: "project" | "persona" | "shared"): string {
	if (destination === "shared") return "across personas and projects";
	if (destination === "persona") return "this persona across projects";
	return mind.inspectionScope().homeWorkspace ? "the home directory, not a repository" : "this project";
}

function reachOf(mind: MindService, destination: "project" | "persona" | "shared"): string {
	return destination === "project" && mind.inspectionScope().homeWorkspace
		? "Available through memory recall/read only: outside a repository, project facts are not added to context."
		: "Available through memory recall/read and ranked for bounded context.";
}

function rememberCorrection(message: string, example: string): string {
	return `${message} Retry with a complete remember action, for example: ${example}`;
}

/** How many colliding facts an ambiguity refusal names before it summarizes the rest. */
const MAX_AMBIGUITY_CANDIDATES_SHOWN = 5;

interface ToolResult {
	content: { type: "text"; text: string }[];
	details: Record<string, unknown>;
}

function say(text: string, details: Record<string, unknown> = {}): ToolResult {
	return { content: [{ type: "text", text }], details };
}

export type GetOptimizer = (ctx: ExtensionContext) => MemoryOptimizer;
export type GetMindActivity = (ctx: ExtensionContext) => MindActivityRunner | undefined;
export type RunHandoff = (ctx: ExtensionContext, input: HandoffInput) => Promise<HandoffResult>;

export function registerMemoryTool(pi: MindToolRegistrar, getMind: GetMind, sessionMemory?: SessionMemory, getOptimizer?: GetOptimizer, getActivity?: GetMindActivity, handoff?: RunHandoff): void {
	pi.registerTool({
		name: "memory",
		label: "Memory",
		promptSnippet: "memory — persist, recall and consolidate durable facts, project context and session notes",
		promptGuidelines: [
			"Cross-session task handoff: action=handoff, operation save/list/read/complete/forget. Explicit, bounded, possibly stale snapshots, never auto-injected; complete needs a resolution; pending items are historical.",
			"Incomplete reference? Recall distinctive words, tags or paths (scope=session for branch notes); read full IDs and recheck stale or conflicting facts.",
			"Save a fact only if useful later and wanted; skip secrets, declined saves and repo-derived facts. Choose lifetime and scope from meaning; users need not name them. Narrowest fit: session = uncertain or one task (models, strategies, constraints); short = temporary project facts; long = durable. Same repo across personas → project, not shared. Clarify ambiguous wider intent. AUTO saves only a session note, not a durable fact. Changed fact: recall it, save with supersedes=<old id>; session note: forget it, then save; otherwise both stay. Unfinished work → backlog.",
			"Local overrides win: session > working > project > persona > shared, then age. For a memory audit: optimize inspect scope=session lists branch saves. Read related facts across scopes. Judge by intent, keep local overrides, ask if unclear. Verify the destination before any authorized scoped removal. Consolidate: inspect, read full facts, check evidence, stage with exceptions and provenance, review before/after. Apply only as authorized.",
		],
		description: [
			"remember needs term, kind, text. Short project facts expire (default 48h); long needs scope=project|persona|shared. Promote moves an owned short fact to durable project memory by default. Recall searches long + short. Read = full text by id. Forget affects every matching copy unless scoped.",
			"Ranked context is bounded. History: receiptId + target for before/after, nextOffset pages; history is not active memory.",
		].join(" "),
		parameters: MemoryParams,
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			try {
				const invalid = validateMemoryParams(params);
				if (invalid) return say(invalid, { ok: false, reason: "invalid_parameters" });
				if (params.action === "handoff") {
					if (!handoff || !params.handoff) return say("Handoff unavailable in this session.", { ok: false });
					const result = await handoff(ctx, params.handoff);
					return say(formatHandoffResult(result), { ok: result.ok, action: "handoff" });
				}
				if (params.action === "history") {
					if (!getOptimizer || !sessionMemory) return say("Memory history is unavailable.", { ok: false });
					const ownerCurrent = sessionMemory.captureOwner(ctx);
					if (!ownerCurrent()) return say("Memory owner unavailable.", { ok: false });
					const optimizer = getOptimizer(ctx);
					const result = await runMemoryHistory(optimizer, { ...(params.target === undefined ? {} : { target: params.target }), ...(params.max === undefined ? {} : { max: params.max }), ...(params.receiptId === undefined ? {} : { receiptId: params.receiptId }), ...(params.offset === undefined ? {} : { offset: params.offset }) });
					if (!ownerCurrent() || getOptimizer(ctx) !== optimizer) return say("Memory owner changed; history was withheld.", { ok: false });
					return result;
				}
				return await runMemoryAction(getMind(ctx), params, ctx, sessionMemory, getOptimizer, getActivity);
			} catch (err) {
				// One loud surface for every action. `remember`/`promote` already convert a store failure into
				// a result, but `recall`/`forget` let it throw — so a store written by a different build
				// (StoreVersionError) escapes as a tool crash for two actions and reads as a tidy reason for
				// the other two. The model reads this boundary, so it reports the same way either way.
				const message = err instanceof Error ? err.message : String(err);
				return say(`Memory is unavailable: ${message || "unknown persistence failure"}`, { ok: false, reason: "storage_error" });
			}
		},
		renderResult(result, { expanded }, theme, context) {
			const body = toolResultText(result);
			const details = result.details && typeof result.details === "object" ? result.details as Record<string, unknown> : undefined;
			// Recognize old receipts too, so reopening a session does not restore the noisy card.
			const savedTerm = details?.ok === true ? /^(?:Remembered|Already stored under) \S+ — (long|short)-term /.exec(body)?.[1] : undefined;
			const savedSession = details?.ok === true && details.action === "remember" && (details.storage === "session" || details.storage === "memory");
			if (savedTerm || savedSession) {
				const summary = typeof details?.summary === "string"
					? details.summary
					: savedSession ? "Session note saved" : `${savedTerm === "long" ? "Long" : "Short"}-term saved`;
				return renderExpandableResult(body, expanded, theme, () => context.keyHint("app.tools.expand", "to expand"), summary);
			}
			return renderExpandableResult(body, expanded, theme, () => context.keyHint("app.tools.expand", "to expand"));
		},
	});
}

const KEYS: Record<string, ReadonlySet<string>> = {
	remember: new Set(["action", "term", "kind", "text", "tags", "ttlHours", "supersedes", "scope", "source", "derivedFrom"]),
	recall: new Set(["action", "query", "scope", "max"]),
	read: new Set(["action", "id", "scope"]),
	forget: new Set(["action", "id", "scope"]),
	promote: new Set(["action", "id", "scope"]),
	optimize: new Set(["action", "mode", "scope", "target", "query", "max", "offset", "fingerprint", "operations", "planId", "receiptId"]),
	handoff: new Set(["action", "handoff"]),
	history: new Set(["action", "target", "max", "receiptId", "offset"]),
};

/** The host validates TypeBox schemas, but execute is also callable directly by SDK clients. */
function validateMemoryParams(value: unknown): string | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value)) return "memory expects one object of action parameters.";
	const prototype = Object.getPrototypeOf(value);
	if (prototype !== Object.prototype && prototype !== null) return "memory action parameters must be a plain object.";
	const params = value as Record<string, unknown>;
	if (typeof params.action !== "string" || !Object.hasOwn(KEYS, params.action)) return "Unknown memory action.";
	const has = (key: string) => Object.hasOwn(params, key);
	const unknownFields = Reflect.ownKeys(params).filter((key) => typeof key !== "string" || !KEYS[params.action as string]!.has(key)).map(String);
	if (unknownFields.length > 0) {
		if (params.action === "remember" && params.term === "session") return rememberCorrection(`memory remember term=session does not accept field(s): ${unknownFields.join(", ")}.`, SESSION_REMEMBER_EXAMPLE);
		const message = `memory ${params.action} received unsupported field(s): ${unknownFields.join(", ")}.`;
		if (params.action === "recall" && has("term")) return `${message} Remove term (remember only). Filter with scope, e.g. { action: "recall", scope: "session", query: "build" } for active-branch notes.`;
		return message;
	}
	const str = (key: string, min: number, max: number) => typeof params[key] === "string" && (params[key] as string).length >= min && (params[key] as string).length <= max;
	if (params.action === "handoff") return validateHandoffInput(params.handoff) ? undefined : "memory handoff requires a valid, bounded handoff payload.";
	if (params.action === "history") {
		if (params.target !== undefined && !isOptimizeTarget(params.target)) return "unknown history target.";
		if (params.receiptId !== undefined && (!str("receiptId", 1, 160) || params.target === undefined)) return "history detail requires receiptId and target.";
		if (params.max !== undefined && (!Number.isSafeInteger(params.max) || (params.max as number) < 1 || (params.max as number) > 32 || params.receiptId !== undefined)) return "history max must be 1..32 and is only valid for list.";
		if (params.offset !== undefined && (!Number.isSafeInteger(params.offset) || (params.offset as number) < 0 || (params.offset as number) > MAX_MEMORY_HISTORY_TEXT_CHARS || params.receiptId === undefined)) return `history offset requires a receiptId and must be between 0 and ${MAX_MEMORY_HISTORY_TEXT_CHARS}.`;
		return;
	}
	if (params.action === "remember") {
		if (params.term !== "long" && params.term !== "short" && params.term !== "session") return rememberCorrection("memory remember is missing a valid term; choose long, short, or session.", SESSION_REMEMBER_EXAMPLE);
		const example = params.term === "long" ? LONG_REMEMBER_EXAMPLE : params.term === "short" ? SHORT_REMEMBER_EXAMPLE : SESSION_REMEMBER_EXAMPLE;
		if (typeof params.kind !== "string" || !(MEMORY_KINDS as readonly string[]).includes(params.kind)) return rememberCorrection("memory remember needs a valid kind.", example);
		if (!str("text", 1, MAX_MEMORY_TEXT_CHARS)) return rememberCorrection(`memory remember text must contain 1..${MAX_MEMORY_TEXT_CHARS} characters.`, example);
		if (params.term === "session") {
			const unsupported = ["tags", "ttlHours", "supersedes", "derivedFrom"].filter(has);
			const incompatibleScope = params.scope !== undefined && params.scope !== "session";
			const fields = [...unsupported, ...(incompatibleScope ? ["scope"] : [])];
			// A session note cannot be superseded; saving the new one alone would leave both on the branch.
			const correction = has("supersedes") ? " To correct a session note, first forget the old note by its id ({ action: \"forget\", id: \"session:…\" }), then save the new one." : "";
			if (fields.length > 0) return rememberCorrection(`memory remember term=session does not support field(s): ${fields.join(", ")}; only kind, text, optional source, and optional scope=session are valid.${correction}`, SESSION_REMEMBER_EXAMPLE);
			if (params.source !== undefined && (typeof params.source !== "string" || params.source.length > MAX_MEMORY_SOURCE_CHARS)) return rememberCorrection(`memory source must be at most ${MAX_MEMORY_SOURCE_CHARS} characters.`, example);
			return;
		}
		// A lifetime and a durable destination contradict each other; an invalid scope is reported as such below.
		if (params.ttlHours !== undefined && (params.term === "long" || params.scope === "persona" || params.scope === "shared")) {
			const ttl = params.ttlHours;
			// Echo only a lifetime the retried call can accept.
			const example = typeof ttl === "number" && ttl > 0 && ttl <= 87_600
				? `{ action: "remember", term: "short", ttlHours: ${ttl}, kind: "note", text: "Temporary project fact." }`
				: SHORT_REMEMBER_EXAMPLE;
			const conflict = params.term === "long" ? "ttlHours requires term=short in project scope" : "ttlHours expires a project fact; persona and shared memory is durable";
			return rememberCorrection(`${conflict}. Confirm the intended lifetime and audience before retrying.`, example);
		}
		if (params.term === "long" && params.scope === undefined) return rememberCorrection("memory remember term=long requires an explicit scope=project|persona|shared; there is no implicit long-term destination. Choose the scope that matches the user's actual intent (scope is an API destination, not authenticated consent).", LONG_REMEMBER_EXAMPLE);
		if (params.scope !== undefined && !isDurableScope(params.scope)) {
			const required = params.term === "long" ? "long-term scope must be project, persona, or shared" : "short-term scope must be project";
			return rememberCorrection(`memory remember field scope is invalid: ${required}.`, example);
		}
		if (params.term === "short" && params.scope !== undefined && params.scope !== "project") return rememberCorrection("short-term notes belong to project scope.", SHORT_REMEMBER_EXAMPLE);
		if (params.tags !== undefined && (!Array.isArray(params.tags) || params.tags.length > MAX_MEMORY_TAGS || !Array.from(params.tags).every((tag) => typeof tag === "string" && tag.length <= MAX_MEMORY_TAG_CHARS))) return "memory tags exceed their bounds.";
		if (params.derivedFrom !== undefined && (!Array.isArray(params.derivedFrom) || params.derivedFrom.length > MAX_MEMORY_DERIVED_IDS || !Array.from(params.derivedFrom).every((id) => isMemoryId(id)))) return "memory derivedFrom ids are invalid or exceed their bound.";
		if (params.source !== undefined && (typeof params.source !== "string" || params.source.length > MAX_MEMORY_SOURCE_CHARS)) return "memory source exceeds its bound.";
		if (params.supersedes !== undefined && !isMemoryId(params.supersedes)) return "memory supersedes must be a safe entry id.";
		if (params.ttlHours !== undefined && (typeof params.ttlHours !== "number" || !Number.isFinite(params.ttlHours) || params.ttlHours <= 0)) return "memory ttlHours must be a positive finite number.";
		return;
	}
	if (params.action === "recall") {
		if (params.query !== undefined && !str("query", 0, MAX_RECALL_QUERY_CHARS)) return `memory recall query exceeds ${MAX_RECALL_QUERY_CHARS} characters.`;
		if (params.scope !== undefined && !READ_SCOPES.some((scope) => scope === params.scope)) return "unknown recall scope.";
		if (params.max !== undefined && (typeof params.max !== "number" || !Number.isFinite(params.max))) return "memory max must be a finite number.";
		return;
	}
	if (params.action === "read" || params.action === "forget" || params.action === "promote") {
		if (!isMemoryId(params.id)) return `memory ${params.action} needs a safe exact id.`;
		const scopes = params.action === "promote" ? DURABLE_SCOPES : READ_SCOPES;
		if (params.scope !== undefined && !scopes.some((scope) => scope === params.scope)) return "invalid scope for memory action.";
		return;
	}
	const mode = params.mode === undefined ? "inspect" : params.mode;
	if (!OPTIMIZE_MODES.some((value) => value === mode)) return "memory optimize mode must be inspect, stage, apply, history, or undo.";
	if (params.target !== undefined && !isOptimizeTarget(params.target)) return "memory optimize target must be project, project-long, persona, or shared.";
	if (params.query !== undefined && !str("query", 0, MAX_RECALL_QUERY_CHARS)) return `memory optimize query exceeds ${MAX_RECALL_QUERY_CHARS} characters.`;
	if (params.max !== undefined && (typeof params.max !== "number" || !Number.isSafeInteger(params.max) || params.max < 1 || params.max > 100)) return "memory optimize max must be an integer from 1 to 100.";
	if (params.offset !== undefined && (typeof params.offset !== "number" || !Number.isSafeInteger(params.offset) || params.offset < 0 || params.offset > DEFAULT_STORE_MAX_ENTRIES)) return `memory optimize offset must be an integer from 0 to ${DEFAULT_STORE_MAX_ENTRIES}.`;
	if (has("scope")) {
		if (mode !== "inspect" || params.scope !== "session" || ["target", "query", "operations", "planId", "receiptId"].some(has)) {
			return "memory optimize scope=session is a read-only branch inspection. Use only mode=inspect, max, offset and the page fingerprint; for a single store use target without scope.";
		}
		if (params.offset ? !str("fingerprint", 1, 256) : has("fingerprint")) return "Branch inspection needs the first page's fingerprint only with a positive offset. Restart at offset 0.";
		return;
	}
	if (mode === "history") {
		if (["query", "offset", "fingerprint", "operations", "planId", "receiptId"].some(has)) return "memory optimize history only accepts target and max.";
		return;
	}
	if (mode === "undo") {
		if (["query", "max", "offset", "fingerprint", "operations", "planId"].some(has)) return "memory optimize undo only accepts receiptId and target.";
		if (!str("receiptId", 1, 160) || params.target === undefined) return "memory optimize undo needs receiptId and an explicit target.";
		return;
	}
	if (mode === "inspect") {
		if (["fingerprint", "operations", "planId", "receiptId"].some(has)) return "memory optimize inspect only accepts target, query, max, and offset.";
		return;
	}
	if (mode === "stage") {
		if (["query", "max", "offset", "planId", "receiptId"].some(has)) return "memory optimize stage only accepts target, fingerprint, and operations.";
		if (!str("fingerprint", 1, 256) || !Array.isArray(params.operations) || params.operations.length < 1 || params.operations.length > MAX_OPTIMIZE_OPERATIONS || !Array.from(params.operations).every(isOptimizeOperation)) return `memory optimize stage needs a fingerprint and 1..${MAX_OPTIMIZE_OPERATIONS} bounded operations.`;
		const sourceCount = params.operations.reduce((sum: number, operation: { sourceIds: string[] }) => sum + operation.sourceIds.length, 0);
		if (sourceCount > MAX_OPTIMIZE_TOTAL_SOURCES || params.operations.length > MAX_OPTIMIZE_OPERATIONS) return `memory optimize stage allows at most ${MAX_OPTIMIZE_OPERATIONS} operations and ${MAX_OPTIMIZE_TOTAL_SOURCES} total source IDs.`;
		return;
	}
	if (["target", "query", "max", "offset", "fingerprint", "operations", "receiptId"].some(has)) return "memory optimize apply only accepts planId.";
	if (!str("planId", 1, 160)) return "memory optimize apply needs the id of a staged plan.";
}

async function runMemoryAction(mind: MindService, params: MemoryToolParams, ctx: ExtensionContext, sessionMemory?: SessionMemory, getOptimizer?: GetOptimizer, getActivity?: GetMindActivity): Promise<ToolResult> {
	if (params.action === "remember") {
		if (!params.term || !params.kind || !params.text) {
			return say("memory remember needs { term: long|short|session, kind, text }.", { ok: false, reason: "missing required fields" });
		}
		if (params.term === "session") {
			if (!sessionMemory) return say("Active-session memory is unavailable.", { ok: false, reason: "session_memory_unavailable" });
			// An identical note on this branch is reused, as automatic capture does, rather than stacked.
			const result = sessionMemory.remember(ctx, { kind: params.kind, text: params.text, ...(params.source === undefined ? {} : { source: params.source }) }, { reuseIdentical: true });
			if (!result.ok) return say(`Not stored: ${result.reason}`, { ok: false, reason: result.reason });
			const { entry, storage, created } = result;
			const lead = created ? `Remembered session note ${entry.id}.` : `Already noted as session note ${entry.id}; nothing new was saved.`;
			const label = !created ? "Already noted" : storage === "memory" ? "In-memory session note" : "Session note saved";
			return say(`${lead} It belongs to this active session only.${storage === "memory" ? " In-memory only, lost on restart." : ""}`, { ok: true, action: "remember", storage, id: entry.id, created, summary: `${label} — ${compactMemoryText(entry.text, 80)}` });
		}
		const fact = { kind: params.kind, text: params.text };
		let input: RememberInput;
		if (params.term === "long") {
			if (!isDurableScope(params.scope)) return say("Long-term memory needs an explicit destination.", { ok: false, reason: "invalid_parameters" });
			input = { ...fact, term: "long", scope: params.scope };
		} else {
			input = { ...fact, term: "short" };
			if (params.scope === "project") input.scope = params.scope;
			if (params.ttlHours !== undefined) input.ttlHours = params.ttlHours;
		}
		if (params.tags) input.tags = params.tags;
		if (params.supersedes) input.supersedes = params.supersedes;
		if (params.source) input.source = params.source;
		if (params.derivedFrom) input.derivedFrom = params.derivedFrom;
		const r = await mind.remember(input);
		if (!r.ok) return say(`Not stored: ${r.reason}`, { ok: false, reason: r.reason });
		const destination = input.scope ?? "project";
		const lifetime = r.entry.expiresAt ? `expires ${r.entry.expiresAt}` : "no automatic expiry";
		// A receipt exists exactly when something was retired, so its absence is the only signal of an unmatched id.
		const unmatched = input.supersedes === undefined || r.receiptId ? ""
			: memoryIdMatches(r.entry, input.supersedes) ? ` Nothing was replaced: supersedes id ${input.supersedes} is this fact's own record.`
			: ` Nothing was replaced: supersedes id ${input.supersedes} matched no other stored memory in this scope and lifetime. Recall the old fact and retry with its exact id.`;
		const lead = r.created ? `Remembered ${r.entry.id}` : `Already stored under ${r.entry.id}`;
		return say(`${lead} — ${r.entry.expiresAt ? "short" : "long"}-term ${params.kind} in ${destination} scope (${audienceOf(mind, destination)}; ${lifetime}).${r.created ? "" : " Renewed; nothing new was saved."} ${reachOf(mind, destination)}${r.receiptId ? ` Replacement receipt: ${r.receiptId}.` : ""}${unmatched}${r.warning ? ` Warning: ${r.warning}` : ""}`, {
			id: r.entry.id,
			ok: true,
			created: r.created,
			...(r.receiptId ? { receiptId: r.receiptId } : {}),
			...(unmatched ? { replaced: false } : {}),
			...(r.warning ? { warning: r.warning } : {}),
			scope: destination,
			// Native receipt metadata, not model-supplied source authority or a new archive.
			recording: recording(mind, memoryWriteTarget(input)),
			summary: `${destination} · ${r.entry.expiresAt ? "working" : "durable"} ${r.created ? "saved" : "renewed"}${r.warning ? " · history warning; expand for details" : ` — ${compactMemoryText(r.entry.text, 80)}`}`,
		});
	}

	if (params.action === "recall") {
		const query = params.query ?? "";
		if (query.length > MAX_RECALL_QUERY_CHARS) {
			return say(`memory recall query exceeds the ${MAX_RECALL_QUERY_CHARS}-character limit.`, {
				ok: false,
				reason: "query_too_long",
			});
		}
		const max = clampRecallMax(params.max);
		if (params.scope === "session") {
			if (!sessionMemory) return say("Active-session memory is unavailable.", { ok: false, reason: "session_memory_unavailable" });
			const result = sessionMemory.recall(ctx, { query, max });
			if (!result.ok) return say(`Session memory unavailable: ${result.reason ?? "read failed"}`, { ok: false, reason: result.reason ?? "session_read_failed" });
			if (result.hits.length === 0) return say(query ? "No active-session notes match the supplied query." : "There are no active-session notes.", { ok: true, storage: result.storage, count: 0, total: result.total, withheld: result.withheld, max: result.max, ids: [] });
			const lines = result.hits.map((note) => `- [${note.id}] (${note.kind}) ${compactMemoryText(note.text, 120)}`);
			return say(`${result.hits.length} session note(s)${result.withheld ? ` of ${result.total}` : ""}:\n${lines.join("\n")}${result.withheld ? `\n… +${result.withheld} more; narrow the query or raise max.` : ""}`, { ok: true, storage: result.storage, count: result.hits.length, total: result.total, withheld: result.withheld, max: result.max, ids: result.hits.map((note) => note.id) });
		}
		const nativeScope = params.scope ?? "both";
		const { hits, locations, total, withheldUnsafe, incompleteTargets } = await mind.recall(query, nativeScope, max);
		const targets = locations.map((location) => location.targets);
		// Only disclose trusted scope labels. Store diagnostics can contain paths or invalid data.
		const warning = incompleteTargets.length
			? `Incomplete recall (${incompleteTargets.map(locationLabel).join(", ")}): only readable records were searched. Missing results do not prove absence.\n`
			: "";
		if (hits.length === 0 && !warning) {
			const hint = nativeScope === "both" ? " Search active-branch notes separately with scope=session." : "";
			return say(`No ${query ? "matches" : "facts"} in scope=${nativeScope}.${hint}`, { ok: true, count: 0, total, max, withheld: 0, withheldUnsafe, ids: [], targets });
		}
		const withheld = total - hits.length;
		const more = [
			withheld > 0 ? `… +${withheld} more match(es) — narrow the query or raise max.` : "",
			withheldUnsafe > 0 ? `⚠ ${withheldUnsafe} stored entr${withheldUnsafe === 1 ? "y was" : "ies were"} withheld as unsafe.` : "",
		]
			.filter(Boolean)
			.join("\n");
		const lines = hits.map((entry, i) => {
			const { targets, workingExpiresAt, age } = locations[i]!;
			const labels = targets.map((target) => target === "project" && workingExpiresAt
				? `${locationLabel(target)} expires ${workingExpiresAt}`
				: locationLabel(target));
			return `- [${entry.id}] (${labels.join(", ")} · ${entry.kind} · ${age}) ${compactMemoryText(entry.text, 80)}`;
		});
		const count = `${hits.length} recalled${withheld > 0 ? ` of ${total}` : ""}`;
		return say(`${warning}${count}${lines.length ? `:\n${lines.join("\n")}` : "."}${more ? `\n${more}` : ""}`, {
			ok: true,
			...(warning ? { incompleteTargets } : {}),
			targets,
			count: hits.length,
			total,
			max,
			withheld,
			withheldUnsafe,
			ids: hits.map((e) => e.id),
		});
	}

	if (params.action === "read") {
		if (!params.id) return say("memory read needs { id } (see recall).", { ok: false, reason: "missing id" });
		if (params.id.startsWith("session:")) {
			if (params.scope !== undefined && params.scope !== "session") return say("A session note id can only be read with scope=session.", { ok: false, reason: "scope_mismatch" });
			if (!sessionMemory) return say("Active-session memory is unavailable.", { ok: false, reason: "session_memory_unavailable" });
			const result = sessionMemory.read(ctx, params.id);
			if (!result.ok) return say(`Session note not found: ${result.reason}`, { ok: false, reason: result.reason });
			return say(`${result.entry.id} (${result.entry.kind}) · active session\nrecorded: ${result.entry.recordedAt}\norigin session: ${result.entry.originSessionId} (provenance only; not auto-resolved or imported)${result.entry.source ? `\nsource: ${result.entry.source}` : ""}\n\n${result.entry.text}`, { ok: true, storage: result.storage, entry: result.entry });
		}
		if (params.scope === "session") return say("scope=session requires a session:<UUID> note id.", { ok: false, reason: "scope_mismatch" });
		const nativeScope = params.scope ?? "both";
		const result = await mind.readMemory(params.id, nativeScope);
		if (!result.ok) return say(`Memory read refused: ${result.reason}`, { ok: false, reason: result.reason });
		const lines = result.entries.map(({ entry, target }) => `${entry.id} (${locationLabel(target)} · ${entry.kind})\nrecorded: ${entry.recordedAt} · last seen: ${entry.lastSeenAt}${entry.expiresAt ? ` · expires: ${entry.expiresAt}` : ""}${entry.source ? `\nsource: ${entry.source}` : ""}${entry.derivedFrom?.length ? `\nderived from: ${entry.derivedFrom.join(", ")}` : ""}${entry.tags.length ? `\ntags: ${entry.tags.join(", ")}` : ""}\n\n${entry.text}`);
		const suffix = result.withheld ? `\n\n${result.withheld} identical-scope copy/copies omitted.` : "";
		return say(`${lines.join("\n\n---\n\n")}${suffix}`, { ok: true, total: result.total, withheld: result.withheld, entries: result.entries });
	}

	if (params.action === "optimize") {
		if (!getOptimizer) return say("Memory optimization is unavailable.", { ok: false, reason: "optimizer_unavailable" });
		const ownerCurrent = sessionMemory?.captureOwner(ctx);
		if (ownerCurrent && !ownerCurrent()) return say("The active session owner is unavailable; no optimization ran.", { ok: false, reason: "owner_unavailable" });
		const optimizer = getOptimizer(ctx);
		const input = {
			mode: params.mode ?? "inspect",
			...(params.target === undefined ? {} : { target: params.target }),
			...(params.query === undefined ? {} : { query: params.query }),
			...(params.max === undefined ? {} : { max: params.max }),
			...(params.offset === undefined ? {} : { offset: params.offset }),
			...(params.fingerprint === undefined ? {} : { fingerprint: params.fingerprint }),
			...(params.operations === undefined ? {} : { operations: params.operations }),
			...(params.planId === undefined ? {} : { planId: params.planId }),
			...(params.receiptId === undefined ? {} : { receiptId: params.receiptId }),
		} as const;
		const phase = input.mode === "history" ? "inspect" : input.mode === "undo" ? "apply" : input.mode;
		let target = input.target ?? "project";
		let hasTarget = true;
		if (input.mode === "apply") {
			const plan = input.planId ? optimizer.getPlan(input.planId) : undefined;
			if (plan?.ok) target = plan.target;
			else hasTarget = false;
		}
		const operation = () => runOptimizeAction(optimizer, input);
		let result: ToolResult;
		if (params.scope === "session") {
			if (!sessionMemory) return say("Session memory unavailable.", { ok: false });
			result = await inspectBranchSaves(ctx, mind, sessionMemory, input.offset, input.max, input.fingerprint);
		} else {
			result = hasTarget
				? await runMindActivity(getActivity?.(ctx), phase, target, operation, (outcome) => outcome.details.ok === true)
				: await operation();
		}
		let current = false;
		try { current = (!ownerCurrent || ownerCurrent()) && (!sessionMemory || sessionMemory.isCurrent(ctx)) && getOptimizer(ctx) === optimizer; }
		catch { current = false; }
		if (!current) {
			if (params.mode === "undo" && result.details.ok === true) return say("Memory undo completed before the active owner changed. Inspect the target memory before further edits.", { ok: true, outcome: "undone_before_owner_change", receiptId: result.details.receiptId });
			if (params.mode === "undo") return say("The active owner changed while undo was running. Inspect the target memory before retrying; the mutation outcome may be unknown.", { ok: false, outcome: "unknown", reason: "owner_changed" });
			if (params.mode === "apply" && result.details.ok === true) return say("The staged memory plan was applied before the active owner changed. Inspect the target memory before any further edits.", { ok: true, outcome: "applied_before_owner_change", planId: result.details.planId });
			if (params.mode === "apply") return say("The active owner changed while apply was running. Inspect the target memory before retrying; the mutation outcome may be unknown.", { ok: false, outcome: "unknown", reason: "owner_changed" });
			return say("The active memory owner changed while this read-only or staging operation was running; no stale result or plan was returned.", { ok: false, reason: "owner_changed" });
		}
		return result;
	}

	if (params.action === "promote") {
		if (!params.id) return say("memory promote needs { id } (a short-term memory to make durable).", { ok: false, reason: "missing id" });
		const target = params.scope === "persona" || params.scope === "shared" ? params.scope : "project";
		const r = await mind.promote(params.id, target);
		if (!r.ok) return say(r.reason ? `Not promoted: ${r.reason}` : `No live short-term memory with id "${params.id}".`, { ok: false, ...(r.reason ? { reason: r.reason } : {}) });
		// The graduation stands, but the lineage handle it carried over may be one of the shared v1 ids the
		// store refuses to act on — say so, or a bare "Promoted" reads as "and the old fact is retired".
		const skipped = r.ambiguousSupersedes
			? ` Its supersedes id ${r.ambiguousSupersedes} is shared by several stored memories, so nothing was retired — recall them and retire the one you meant by its own id.`
			: "";
		const lead = r.created ? `Promoted ${params.id} to durable ${target} memory` : `Already stored in durable ${target} memory under ${r.entry.id} and renewed; the short-term copy was removed`;
		return say(`${lead} (${audienceOf(mind, target)}; no automatic expiry). ${reachOf(mind, target)}${skipped}`, {
			ok: true,
			id: r.entry.id,
			created: r.created,
			recording: recording(mind, memoryWriteTarget({ term: "long", scope: target })),
			...(r.ambiguousSupersedes ? { ambiguousSupersedes: r.ambiguousSupersedes } : {}),
		});
	}

	// forget
	if (!params.id) return say("memory forget needs { id } (see recall).", { ok: false, reason: "missing id" });
	if (params.id.startsWith("session:")) {
		if (params.scope !== undefined && params.scope !== "session") return say("A session note id can only be forgotten with scope=session.", { ok: false, reason: "scope_mismatch" });
		if (!sessionMemory) return say("Active-session memory is unavailable.", { ok: false, reason: "session_memory_unavailable" });
		const result = sessionMemory.forget(ctx, params.id);
		return result.ok
			? say(`Forgot active-session note ${params.id}. The transcript history remains; the note is tombstoned on this branch.`, { ok: true, storage: result.storage, removed: result.removed })
			: say(`Session note not forgotten: ${result.reason}`, { ok: false, reason: result.reason });
	}
	if (params.scope === "session") return say("scope=session requires a session note id.", { ok: false });
	const { removed, reason, candidates } = await mind.forget(params.id, params.scope ?? "both");
	if (removed > 0) return say(`Forgot ${params.id}.`, { ok: true, removed });
	if (reason !== "ambiguous_id") return say(`No memory with id "${params.id}".`, { ok: false, removed: 0, reason: "not_found" });
	// A refusal the caller cannot act on leaves a store nobody can ever repair, so name each colliding
	// fact by an id of its own. The one still holding the shared handle becomes addressable once the
	// others are gone — the collision shrinks by one with every delete.
	const shown = (candidates ?? []).slice(0, MAX_AMBIGUITY_CANDIDATES_SHOWN);
	const rest = (candidates?.length ?? 0) - shown.length;
	const lines = shown.map((c) => `- [${c.id}] (${c.kind}) ${compactMemoryText(c.text, 120)}${c.resolves ? "" : " — still the shared handle; forget the others first"}`);
	return say(
		[
			`Memory id "${params.id}" is a legacy handle shared by ${candidates?.length ?? 0} distinct memories, so nothing was deleted.`,
			"Forget the one you meant by its own current id:",
			...lines,
			rest > 0 ? `… +${rest} more share that handle.` : "",
		]
			.filter(Boolean)
			.join("\n"),
		{ ok: false, removed: 0, reason, candidates: shown.map((c) => ({ id: c.id, kind: c.kind, resolves: c.resolves })) },
	);
}
