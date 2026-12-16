// A failed or timed-out memory injection never ranked the request, so it must not end the carried request.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createExtension } from "../src/index.ts";
import { MindService } from "../src/core/service.ts";

const PRESENCE = { version: 1, provider: "pi-persona", role: "supervisor", capabilities: { memory: 1, activity: 1 } };
type Handler = (event: unknown, ctx: unknown) => unknown;

function mockPi() {
	const tools = new Map<string, { execute: (...args: unknown[]) => Promise<{ details: Record<string, unknown> }> }>();
	const handlers = new Map<string, Handler>();
	const listeners = new Map<string, Set<(data: unknown) => void>>();
	const events = {
		on: (channel: string, handler: (data: unknown) => void) => { const set = listeners.get(channel) ?? new Set(); set.add(handler); listeners.set(channel, set); return () => set.delete(handler); },
		emit: (channel: string, data: unknown) => { for (const handler of listeners.get(channel) ?? []) handler(data); },
		listenerCount: (channel: string) => listeners.get(channel)?.size ?? 0,
	};
	events.on("pi-persona:companion:v1", (request) => (request as { respond(value: unknown): void }).respond(PRESENCE));
	events.on("pi-persona:memory-owner:v1", (request) => {
		const query = request as { sessionId: string; respond(value: unknown): void };
		query.respond({ version: 1, provider: "pi-persona", sessionId: query.sessionId, persona: null, ready: true });
	});
	let active = ["read", "bash", "delegate", "intercom"];
	const pi = {
		registerTool: (tool: { name: string }) => { tools.set(tool.name, tool as never); active.push(tool.name); },
		getActiveTools: () => active.slice(), setActiveTools: (names: string[]) => { active = names.slice(); },
		registerCommand: () => {}, registerShortcut: () => {}, registerFlag: () => {}, registerEntryRenderer: () => {},
		getSettings: () => ({}), on: (event: string, handler: Handler) => handlers.set(event, handler), getFlag: () => undefined,
		sendUserMessage: () => {}, appendEntry: () => {}, events,
	};
	const reference = async (prompt: string, ctx: unknown): Promise<string> => {
		const event = { messageType: "user", systemPrompt: "BASE", prompt };
		await handlers.get("before_agent_start")!(event, ctx);
		const trigger = { role: "user", content: prompt, timestamp: 1 };
		await handlers.get("message_start")?.({ message: trigger }, ctx);
		const projected = await handlers.get("context_with_system")?.({ messages: [{ role: "system", content: "BASE", timestamp: 0 }, trigger] }, ctx) as { messages: { customType?: string; content: string }[] } | undefined;
		return projected?.messages.find((message) => message.customType === "pi-persona-mind-reference")?.content ?? "";
	};
	return { pi: pi as never, tools, handlers, reference };
}

function ctxFor(cwd: string) {
	return {
		cwd, mode: "tui", hasUI: true,
		sessionManager: { getSessionId: () => cwd, getSessionFile: () => undefined, getBranch: () => [], getEntries: () => [] },
		ui: { setStatus: () => {}, notify: () => {}, theme: { fg: (_c: string, s: string) => s } },
	};
}

let dir: string;
before(async () => { dir = await mkdtemp(join(tmpdir(), "ppm-scratch-")); });
after(async () => { await rm(dir, { recursive: true, force: true }); });

for (const failure of ["reject", "timeout"] as const) test(`a ${failure === "timeout" ? "timed-out" : "rejected"} injection keeps the carried request`, async (t) => {
	const start = Date.UTC(2026, 10, 24, 12);
	t.mock.timers.enable({ apis: ["Date"], now: start - 2 * 86_400_000 - 3_600_000 });
	const cwd = join(dir, failure, "project");
	const m = mockPi();
	const ctx = ctxFor(cwd);
	createExtension(m.pi, { agentDir: join(dir, failure, "agent") });
	await m.handlers.get("session_start")?.({}, ctx);
	t.after(async () => { await m.handlers.get("session_shutdown")?.({}, ctx); });
	const save = async (text: string) => assert.equal((await m.tools.get("memory")!.execute("save", { action: "remember", term: "long", scope: "persona", kind: "gotcha", text }, undefined, undefined, ctx)).details.ok, true);
	for (const text of ["Palette paintings use a limited gallery selection.", "Astronomy meteor observations retain timestamp metadata."]) await save(text);
	t.mock.timers.setTime(start - 2 * 86_400_000);
	for (let i = 0; i < 9; i++) await save(`Zephyr relay ${i} keeps its own fuse table.`);
	t.mock.timers.setTime(start);
	const unselected = await m.reference("ok", ctx);
	const palette = await m.reference("Review the palette paintings.", ctx);
	assert.notEqual(palette, unselected);
	assert.equal(await m.reference("ok", ctx), palette);
	const original = MindService.prototype.buildInjection;
	MindService.prototype.buildInjection = failure === "reject"
		? async () => { throw new Error("store unreadable"); }
		: () => new Promise<string>(() => {});
	try {
		await m.reference("Now the astronomy meteor observations.", ctx);
	} finally {
		MindService.prototype.buildInjection = original;
	}
	assert.equal(await m.reference("ok", ctx), palette, "an injection that never ranked the request leaves the carried request as it was");
});
