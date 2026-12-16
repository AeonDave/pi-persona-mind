import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SessionManager, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { MindService } from "../src/core/service.ts";
import { resolveScope } from "../src/core/scope.ts";
import { createSessionMemory } from "../src/session-memory.ts";
import { registerMemoryTool } from "../src/tools/memory.ts";

test("branch inspection pages active saves without mutation", async () => {
	const root = await mkdtemp(join(tmpdir(), "mind-branch-inspect-"));
	try {
		const cwd = join(root, "project"), agentDir = join(root, "agent");
		const manager = SessionManager.inMemory(cwd);
		const ctx = { cwd, sessionManager: manager } as unknown as ExtensionContext;
		let clock = Date.now();
		const mind = new MindService(resolveScope(agentDir, cwd, { persona: "dev" }), { now: () => clock });
		const optimizer = mind.createOptimizer();
		const session = createSessionMemory({ appendEntry: (type, data) => { manager.appendCustomEntry(type, data); } });
		session.activate(ctx);
		let execute: (...args: unknown[]) => Promise<{ content: unknown[]; details: unknown }> = async () => { throw new Error("tool not registered"); };
		registerMemoryTool({ registerTool: (tool: { execute: typeof execute }) => { execute = tool.execute; } } as never, () => mind, session, () => optimizer);
		let serial = 0;
		const call = (args: object) => execute(`inspect-${serial++}`, args, undefined, undefined, ctx);
		const save = async (args: object) => {
			const id = `save-${serial++}`;
			manager.appendMessage({ role: "assistant", content: [{ type: "toolCall", id, name: "memory", arguments: args }], timestamp: Date.now() } as never);
			const result = await execute(id, args, undefined, undefined, ctx);
			assert.equal((result.details as { ok: boolean }).ok, true);
			const message = { role: "toolResult", toolCallId: id, toolName: "memory", content: result.content, details: result.details, isError: false, timestamp: Date.now() };
			manager.appendMessage(message as never);
			return { id: (result.details as { id: string }).id, message };
		};
		const cases = [
			{ term: "short", scope: "project", target: "project", text: "Working branch sentinel" },
			{ term: "long", scope: "project", target: "project-long", text: "Durable project sentinel" },
			{ term: "long", scope: "persona", target: "persona", text: "Persona branch sentinel" },
			{ term: "long", scope: "shared", target: "shared", text: "Shared branch sentinel" },
			{ term: "session", scope: "session", target: "session", text: "Session branch sentinel" },
		] as const;
		const saved = [];
		for (const { target: _target, ...fact } of cases) saved.push(await save({ action: "remember", kind: "note", ...fact }));
		manager.appendMessage(saved[0]!.message as never);
		assert.equal((await mind.remember({ term: "long", scope: "persona", kind: "note", text: "Outside branch sentinel" })).ok, true);
		const bytes = async () => {
			const files = (await readdir(agentDir, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name)).sort();
			return Promise.all(files.map(async (path) => [path, (await readFile(path)).toString("base64")]));
		};
		const inspectAll = async (total: number) => {
			const before = await bytes(), entries = manager.getEntries().length;
			let offset = 0, text = "", count = 0, fingerprint: string | undefined;
			for (let page = 0; page < 10; page++) {
				const result = await call({ action: "optimize", mode: "inspect", scope: "session", max: 2, offset, ...(fingerprint ? { fingerprint } : {}) });
				const details = result.details as { ok: boolean; scope: string; total: number; count: number; nextOffset?: number };
				assert.equal(details.ok, true, JSON.stringify(result));
				assert.equal(details.scope, "session"); assert.equal(details.total, total);
				fingerprint = (details as { fingerprint?: string }).fingerprint;
				assert.ok(details.count > 0 && details.count <= 2);
				count += details.count; text += JSON.stringify(result.content);
				if (details.nextOffset === undefined) break;
				assert.ok(details.nextOffset > offset); offset = details.nextOffset;
			}
			assert.equal(count, total); assert.deepEqual(await bytes(), before); assert.equal(manager.getEntries().length, entries);
			return text;
		};
		const text = await inspectAll(5);
		for (let i = 0; i < cases.length; i++) {
			assert.equal(text.split(saved[i]!.id).length - 1, 1);
			assert.ok(text.includes(cases[i]!.target)); assert.ok(text.includes(cases[i]!.text));
		}
		assert.ok(!text.includes("Outside branch sentinel"));
		assert.equal(((await call({ action: "forget", id: saved[1]!.id, scope: "project" })).details as { ok: boolean }).ok, true);
		assert.equal(((await call({ action: "forget", id: saved[4]!.id, scope: "session" })).details as { ok: boolean }).ok, true);
		const after = await inspectAll(3);
		assert.ok(!after.includes(saved[1]!.id)); assert.ok(!after.includes(saved[4]!.id));
		const inspect = { action: "optimize", scope: "session", max: 1 };
		const page = (await call(inspect)).details as { nextOffset: number; fingerprint?: string };
		clock += 49 * 3600_000;
		const stale = await call({ ...inspect, offset: page.nextOffset, ...(page.fingerprint ? { fingerprint: page.fingerprint } : {}) });
		assert.equal((stale.details as {ok: boolean}).ok, false, "expired working row must not shift another record past the cursor");
		assert.match(JSON.stringify(stale.content), /restart/i);
		assert.ok(page.fingerprint);
		const fresh = await inspectAll(2);
		assert.ok(fresh.includes(saved[2]!.id) && fresh.includes(saved[3]!.id));
		for (const extra of [{ target: "project" }, { query: "sentinel" }, { scope: "persona" }, { mode: "stage" }]) {
			const result = await call({ action: "optimize", mode: "inspect", scope: "session", ...extra });
			assert.equal((result.details as { ok: boolean }).ok, false, JSON.stringify(extra));
		}
	} finally { await rm(root, { recursive: true, force: true }); }
});
