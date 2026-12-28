/**
 * The `backlog` tool — the agent-facing surface for deferred intent.
 *
 * A backlog item is a lead or task the supervisor means to act on later. Like short-term memory it
 * auto-deletes after ~48h (a later wake extends that life). Durable identity belongs in long-term
 * memory via `promote` / `remember long`. Open items are re-injected each turn until they expire.
 * Thin glue over MindService.
 */

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { Value } from "typebox/value";
import type { MindToolRegistrar } from "../extension/persona-dependency.ts";

import { renderExpandableResult, toolResultText } from "../ui/presentation.ts";

import type { BacklogAddInput, BacklogListOptions, MindService } from "../core/service.ts";
import { BACKLOG_STATES, clampBacklogMax, MAX_BACKLOG_ID_CHARS, MAX_BACKLOG_NOTE_CHARS, MAX_BACKLOG_TAGS, MAX_BACKLOG_TAG_CHARS, MAX_BACKLOG_TEXT_CHARS } from "../core/backlog.ts";
import { compactMemoryText } from "../core/memory.ts";

export type GetMind = (ctx: ExtensionContext) => MindService;

const BacklogParams = Type.Object({
	action: Type.Enum(["add", "list", "take", "done", "drop"], { type: "string",
		description: "add queues; take claims; done/drop close",
	}),
	text: Type.Optional(Type.String({ maxLength: MAX_BACKLOG_TEXT_CHARS, description: "add: required task or lead" })),
	tags: Type.Optional(Type.Array(Type.String({ maxLength: MAX_BACKLOG_TAG_CHARS }), { maxItems: MAX_BACKLOG_TAGS, description: "add: tags" })),
	dueInSeconds: Type.Optional(Type.Number({ exclusiveMinimum: 0, description: "add: persistent UI-only reminder in N seconds, no model turn; extends TTL if needed" })),
	ttlHours: Type.Optional(Type.Number({ exclusiveMinimum: 0, description: "add: hours until deletion (default 48)" })),
	id: Type.Optional(Type.String({ maxLength: MAX_BACKLOG_ID_CHARS, description: "take/done/drop: ID from list" })),
	note: Type.Optional(Type.String({ maxLength: MAX_BACKLOG_NOTE_CHARS, description: "done/drop: reason" })),
	state: Type.Optional(
		Type.Enum(BACKLOG_STATES, { type: "string",
			description: "list: defaults to open/taken",
		}),
	),
	all: Type.Optional(Type.Boolean({ description: "list: all project personas (default: current owner)" })),
	max: Type.Optional(Type.Number({ description: "list: clamped 1..50 (default 20)" })),
}, { additionalProperties: false });

interface ToolResult {
	content: { type: "text"; text: string }[];
	details: Record<string, unknown>;
}

function say(text: string, details: Record<string, unknown> = {}): ToolResult {
	return { content: [{ type: "text", text }], details };
}

function durationLabel(milliseconds: number): string {
	const seconds = Math.max(1, Math.ceil(milliseconds / 1_000));
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.ceil(seconds / 60);
	if (minutes < 60) return `${minutes}m`;
	const hours = Math.ceil(minutes / 60);
	if (hours < 24) return `${hours}h`;
	const days = Math.ceil(hours / 24);
	return `${days}d`;
}

/** Render both sides of a due date correctly; ageLabel is intentionally past-only. */
export function formatDueTime(epochMs: number, now = Date.now()): string {
	if (!Number.isFinite(epochMs)) return "unknown";
	const delta = epochMs - now;
	if (Math.abs(delta) < 1_000) return "now";
	return delta > 0 ? `in ${durationLabel(delta)}` : `${durationLabel(-delta)} overdue`;
}

export function registerBacklogTool(pi: MindToolRegistrar, getMind: GetMind): void {
	pi.registerTool({
		name: "backlog",
		label: "Backlog",
		promptSnippet: "backlog — defer unfinished project work",
		promptGuidelines: [
			"Queue actionable deferred or blocked work, not this turn's steps. Close items with done/drop. Keep durable facts in memory.",
		],
		description: "Project tasks survive compaction and restart until expiry (48h default).",
		parameters: BacklogParams,
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			// Direct SDK callers can bypass Pi's argument validation.
			if (!Value.Check(BacklogParams, params)) {
				return say("Invalid backlog parameters. Check the action and field types against the tool schema.", { ok: false, reason: "invalid_parameters" });
			}
			const mind = getMind(ctx);

			if (params.action === "add") {
				if (!params.text) return say("backlog add needs { text }.", { ok: false, reason: "missing text" });
				const input: BacklogAddInput = { text: params.text };
				if (params.tags) input.tags = params.tags;
				if (params.dueInSeconds !== undefined) input.dueInSeconds = params.dueInSeconds;
				if (params.ttlHours !== undefined) input.ttlHours = params.ttlHours;
				const r = await mind.backlogAdd(input);
				return r.ok ? say(`Queued ${r.entry.id}: ${compactMemoryText(r.entry.text)}`, { id: r.entry.id, ok: true }) : say(`Not queued: ${r.reason}`, { ok: false, reason: r.reason });
			}

			if (params.action === "list") {
				const opts: BacklogListOptions = {};
				if (params.all === true) opts.all = true;
				if (params.state) opts.state = params.state;
				const max = clampBacklogMax(params.max);
				const page = await mind.backlogListPage({ ...opts, max });
				if (page.items.length === 0) return say(page.total > 0 ? "No backlog items match this filter." : "Backlog is empty.", { count: 0, total: page.total, withheld: page.withheld, max });
				const now = Date.now();
				const lines = page.items.map((e) => {
					const due = e.dueAtEpochMs !== undefined ? ` · due ${formatDueTime(e.dueAtEpochMs, now)}` : "";
					const note = e.note ? ` · note: ${compactMemoryText(e.note)}` : "";
					return `- [${e.id}] (${e.state}) ${compactMemoryText(e.text)}${due}${note}`;
				});
				const more = page.withheld > 0 ? `\n… +${page.withheld} more item(s) — raise max or narrow the filter.` : "";
				return say(`${page.items.length}${page.withheld > 0 ? ` of ${page.total}` : ""} item(s):\n${lines.join("\n")}${more}`, { count: page.items.length, total: page.total, withheld: page.withheld, max });
			}

			// take / done / drop
			if (!params.id) return say(`backlog ${params.action} needs { id } (see list).`, { ok: false, reason: "missing id" });
			const state = ({ take: "taken", done: "done", drop: "dropped" } as const)[params.action];
			const r = await mind.backlogSet(params.id, state, params.note);
			return r.ok
				? say(`${params.id} → ${state}.`, { id: params.id, state, ok: true })
				: say(`Not updated: ${r.reason ?? `backlog item "${params.id}" does not exist or cannot transition to ${state}`}.`, { ok: false, reason: r.reason ?? "invalid state transition" });
		},
		renderResult(result, { expanded }, theme, context) {
			return renderExpandableResult(toolResultText(result), expanded, theme, () => context.keyHint("app.tools.expand", "to expand"));
		},
	});
}
