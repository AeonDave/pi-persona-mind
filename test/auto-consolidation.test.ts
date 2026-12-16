/** The automatic pass over real store files: the scheduler, the strict snapshot, the fingerprint check, the receipt and undo. No model. */
import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { makeMemory, validateLongMemory, validateShortMemory, type MemoryEntry } from "../src/core/memory.ts";
import { MemoryOptimizer } from "../src/core/optimize-service.ts";
import { JsonStore } from "../src/core/store.ts";
import type { AutoOptimizeTarget } from "../src/core/auto-optimize.ts";
import { AutoOptimizeScheduler, type AutoOptimizeOwner } from "../src/extension/auto-optimize.ts";

const HOUR = 3_600_000;
const T = Date.parse("2026-11-01T00:00:00Z");
const TIERS = ["project", "project-long", "persona"] as const;
type Tier = (typeof TIERS)[number];

async function harness(run: (h: Awaited<ReturnType<typeof build>>) => Promise<void>): Promise<void> {
	const dir = await mkdtemp(join(tmpdir(), "mind-auto-consolidation-"));
	try { await run(await build(dir)); }
	finally { await rm(dir, { recursive: true, force: true }); }
}

async function build(dir: string, shared?: Record<Tier | "shared", JsonStore<MemoryEntry>>) {
	const stores = shared ?? {
		project: new JsonStore<MemoryEntry>(join(dir, "project.json"), { version: 1, validateEntry: validateShortMemory, now: () => T }),
		"project-long": new JsonStore<MemoryEntry>(join(dir, "project-long.json"), { version: 1, validateEntry: validateLongMemory, now: () => T }),
		persona: new JsonStore<MemoryEntry>(join(dir, "persona.json"), { version: 1, validateEntry: validateLongMemory, now: () => T }),
		shared: new JsonStore<MemoryEntry>(join(dir, "shared.json"), { version: 1, validateEntry: validateLongMemory, now: () => T }),
	};
	const real = new MemoryOptimizer({ stores, persona: "dev", now: () => T + 2 * HOUR });
	const hooks: { afterInspect?: (target: AutoOptimizeTarget) => Promise<void>; afterPreview?: () => Promise<void> } = {};
	const once = <A extends unknown[]>(key: "afterInspect" | "afterPreview", ...args: A) => {
		const hook = hooks[key] as ((...a: A) => Promise<void>) | undefined;
		delete hooks[key];
		return hook?.(...args);
	};
	const optimizer = {
		inspectRestated: async (target: AutoOptimizeTarget, savedIds: readonly string[]) => { const pass = await real.inspectRestated(target, savedIds); await once("afterInspect", target); return pass; },
		inspectReviewPage: real.inspectReviewPage.bind(real),
		preview: async (input: Parameters<MemoryOptimizer["preview"]>[0]) => { const plan = await real.preview(input); await once("afterPreview"); return plan; },
		apply: real.apply.bind(real),
		invalidate: real.invalidate.bind(real),
	};
	const timers: Array<() => void> = [];
	const reports: Array<{ title: string; body: string; attention: boolean; summary: string; phase: string }> = [];
	let launches = 0;
	const owner: AutoOptimizeOwner = {
		key: "owner", persona: "dev", allowedTargets: [...TIERS], current: () => true, idle: () => true,
		optimizer: () => optimizer,
		launch: () => { launches++; return { ok: true, runId: "run", model: "provider/current", thinking: "high", completion: new Promise(() => {}), cancel: () => {} }; },
		report: (title, body, context) => { reports.push({ title, body, attention: context?.attention ?? false, summary: context?.summary ?? "", phase: context?.phase ?? "" }); },
	};
	const scheduler = new AutoOptimizeScheduler({ schedule: (work) => { timers.push(work); return () => { const at = timers.indexOf(work); if (at >= 0) timers.splice(at, 1); }; } });
	scheduler.activate(owner);
	return {
		dir, stores, optimizer: real, hooks, scheduler, reports, launches: () => launches, timers: () => timers.length, fireTimer: () => timers.shift()?.(),
		/** One save that created record `id` and one settled foreground turn, then the idle timer: one pass. */
		turn: async (target?: AutoOptimizeTarget, id?: string) => { if (target) scheduler.memoryAdded(target, id!); scheduler.settled(); timers.shift()?.(); await scheduler.join(); },
		write: (tier: Tier, entries: MemoryEntry[]) => stores[tier].update(() => entries),
		read: async (tier: Tier | "shared") => (await stores[tier].load()).entries,
	};
}

const texts = (entries: readonly MemoryEntry[]) => entries.map((entry) => entry.text).sort();
const byId = (entries: readonly MemoryEntry[]) => entries.slice().sort((a, b) => a.id.localeCompare(b.id));
const persona = (text: string, when: number, extra: Partial<Parameters<typeof makeMemory>[0]> = {}) => makeMemory({ term: "long", kind: "convention", text, persona: "dev", ...extra } as Parameters<typeof makeMemory>[0], when);
const receiptOf = (summary: string) => /undo: \/mind optimize undo (\S+) (\S+)$/.exec(summary);

test("a restated working fact is dropped with the kept record's exact bytes and undo restores both originals", async () => harness(async (h) => {
	const layout = "Release checklist:\n  - build the package\n  - tag the commit\n    npm run release -- --tag latest\nPublish only once the registry lists it.";
	const dropped = makeMemory({ term: "short", kind: "convention", text: "Release checklist:\n  - build the package\n  - tag the commit", tags: ["old", "release"], persona: "dev", ttlHours: 48 }, T);
	const kept = makeMemory({ term: "short", kind: "convention", text: layout, tags: ["new", "old", "release"], persona: "dev", ttlHours: 48 }, T + HOUR);
	const unrelated = makeMemory({ term: "short", kind: "note", text: "Amber falcon migrates south.", persona: "dev", ttlHours: 720 }, T + HOUR);
	await h.write("project", [dropped, kept, unrelated]);
	await h.turn("project", kept.id);
	assert.equal(h.launches(), 0, "no model worker");
	const after = await h.read("project");
	assert.equal(after.length, 2);
	const survivor = after.find((entry) => entry.kind === "convention")!;
	assert.equal(survivor.text, layout, "the kept record's layout survives byte for byte");
	assert.deepEqual([survivor.recordedAt, survivor.lastSeenAt, survivor.expiresAt], [kept.recordedAt, kept.lastSeenAt, kept.expiresAt], "the kept record's own dates and expiry");
	assert.deepEqual(survivor.tags, kept.tags, "the kept record's own tags");
	assert.equal(survivor.id, kept.id, "the id the save returned still names it");
	assert.deepEqual(h.reports.map((report) => [report.phase, report.attention]), [["proposal", false], ["result", false]]);
	const result = receiptOf(h.reports.at(-1)!.summary);
	assert.ok(result, h.reports.at(-1)!.summary);
	assert.match(h.reports.at(-1)!.summary, /^1 restated record dropped · undo:/);
	const undone = await h.optimizer.undo(result[1]!, "project");
	assert.ok(undone.ok, undone.ok ? "" : undone.reason);
	assert.deepEqual(byId(await h.read("project")), byId([dropped, kept, unrelated]), "both originals return with their own ids, tags, dates and expiry");
}));

test("a write to the same store file between inspection and apply marks nothing reviewed, and a later turn consolidates", async () => harness(async (h) => {
	const older = persona("Never deploy on Friday.", T);
	const newer = persona("Never deploy on Friday. Tag every build.", T + HOUR);
	await h.write("persona", [older, newer]);
	const racing = persona("Rotate keys monthly.", T + HOUR);
	h.hooks.afterInspect = async () => { await h.stores.persona.update((entries) => [...entries, racing]); };
	await h.turn("persona", newer.id);
	assert.deepEqual(byId(await h.read("persona")), byId([older, newer, racing]), "the stale snapshot applied nothing");
	assert.equal(h.reports.length, 0, "a lost race is not a report");
	assert.match(h.scheduler.status(), /1 saved record waiting for the automatic pass/);
	const history = await h.optimizer.history("persona"); assert.ok(history.ok); assert.equal(history.receipts.length, 0, "no receipt for work that did not happen");
	await h.turn();
	const consolidated = await h.read("persona");
	assert.deepEqual(texts(consolidated), texts([newer, racing]), "the next settled turn consolidates the same records");
	assert.deepEqual(consolidated.find((entry) => entry.text === newer.text)?.derivedFrom, [older.id], "the dropped record is the kept one's lineage");
	assert.doesNotMatch(h.scheduler.status(), /waiting for the automatic pass/);
	assert.equal(h.launches(), 0);

	const older2 = persona("Pin the toolchain.", T);
	const newer2 = persona("Pin the toolchain. Update it monthly.", T + HOUR);
	await h.write("persona", [older2, newer2]);
	const late = persona("Keep logs 30 days.", T + HOUR);
	h.hooks.afterPreview = async () => { await h.stores.persona.update((entries) => [...entries, late]); };
	await h.turn("persona", newer2.id);
	assert.deepEqual(byId(await h.read("persona")), byId([older2, newer2, late]), "a write between preview and apply is refused by the fingerprint check under the lock");
	assert.equal(h.reports.at(-1)?.attention, false, "an apply that lost the race is quiet: the save stays armed");
	assert.deepEqual(h.reports.map((report) => report.phase).slice(2), ["proposal"], "no result card for a lost race");
	await h.turn();
	assert.deepEqual(texts(await h.read("persona")), texts([newer2, late]));
}));

test("shared memory and mixed persona ownership are never consolidated automatically, and the explicit path still launches a worker", async () => harness(async (h) => {
	const sharedOld = makeMemory({ term: "long", kind: "convention", text: "Never deploy on Friday." }, T);
	const sharedNew = makeMemory({ term: "long", kind: "convention", text: "Never deploy on Friday. Tag every build." }, T + HOUR);
	await h.stores.shared.update(() => [sharedOld, sharedNew]);
	const unowned = makeMemory({ term: "long", kind: "convention", text: "Prefer small commits." }, T);
	const owned = persona("Prefer small commits. Explain the why.", T + HOUR);
	const foreign = persona("Keep logs 30 days.", T, { persona: "other" } as never);
	const foreignLater = makeMemory({ term: "long", kind: "convention", text: "Keep logs 30 days. Rotate them.", persona: "other" }, T + HOUR);
	await h.write("persona", [unowned, owned, foreign, foreignLater]);
	h.scheduler.memoryAdded("shared" as AutoOptimizeTarget, sharedNew.id);
	await h.turn("persona", owned.id);
	assert.deepEqual(byId(await h.read("shared")), byId([sharedOld, sharedNew]));
	assert.deepEqual(byId(await h.read("persona")), byId([unowned, owned, foreign, foreignLater]));
	assert.equal(h.reports.length, 0);
	assert.equal(h.launches(), 0);
	assert.equal(h.scheduler.startExplicit("persona"), true);
	for (let i = 0; i < 50 && h.launches() === 0; i++) await new Promise((resolve) => setTimeout(resolve, 5));
	assert.equal(h.launches(), 1, "the explicit review still starts its worker");
	h.scheduler.stop();
	const joined = h.scheduler.join(5_000); h.fireTimer(); await joined;
}));

test("a dropped working fact that outlives the kept one is left alone", async () => harness(async (h) => {
	const long720 = makeMemory({ term: "short", kind: "note", text: "Staging uses the blue database.", persona: "dev", ttlHours: 720 }, T);
	const short48 = makeMemory({ term: "short", kind: "note", text: "Staging uses the blue database. Refresh it on Mondays.", persona: "dev", ttlHours: 48 }, T + HOUR);
	await h.write("project", [long720, short48]);
	await h.turn("project", short48.id);
	assert.deepEqual(byId(await h.read("project")), byId([long720, short48]));
	assert.equal(h.reports.length, 0);
	assert.equal(h.timers(), 0);
}));

const ATTENTION = (h: { reports: Array<{ attention: boolean }> }) => h.reports.filter((report) => report.attention).length;

test("undo lasts: an unrelated save leaves the restored records alone, and a new save that restates them drops them again", async () => harness(async (h) => {
	const older = persona("Never deploy on Friday.", T);
	const newer = persona("Never deploy on Friday. Tag every build.", T + HOUR);
	await h.write("persona", [older, newer]);
	await h.turn("persona", newer.id);
	assert.deepEqual(texts(await h.read("persona")), [newer.text]);
	const receipt = receiptOf(h.reports.at(-1)!.summary)![1]!;
	const undone = await h.optimizer.undo(receipt, "persona"); assert.ok(undone.ok);
	assert.deepEqual(byId(await h.read("persona")), byId([older, newer]));
	const unrelated = persona("Quartz orchard blooms late.", T + 2 * HOUR);
	await h.stores.persona.update((entries) => [...entries, unrelated]);
	await h.turn("persona", unrelated.id);
	assert.deepEqual(byId(await h.read("persona")), byId([older, newer, unrelated]), "an unrelated save does not consolidate two older records, one restating the other");
	const restating = persona("Never deploy on Friday. Tag every build. Announce releases.", T + 3 * HOUR);
	await h.stores.persona.update((entries) => [...entries, restating]);
	await h.turn("persona", restating.id);
	assert.deepEqual(texts(await h.read("persona")), texts([unrelated, restating]), "a new save that restates both drops both");
}));

test("a pass of the largest records writes a receipt within its byte budget, applies, and its audit entry is small", async () => harness(async (h) => {
	const entries: MemoryEntry[] = [];
	const heads: string[] = [];
	for (let g = 0; g < 8; g++) {
		const sentences = Array.from({ length: 600 }, (_, i) => `第${g}组规则${i}保持发布流程确定并经过审计。`);
		const longest = sentences.findIndex((_, n) => sentences.slice(0, n + 1).join("\n").length > 8192);
		for (let k = 0; k < 16; k++) entries.push(persona(sentences.slice(0, longest - 16 + k).join("\n"), T + k * HOUR, { tags: [`g${g}`] }));
		heads.push(entries.at(-1)!.id);
	}
	assert.ok(Buffer.byteLength(JSON.stringify(entries)) > 2_500_000, "the store holds megabytes of near-limit multi-byte records");
	await h.write("persona", entries);
	for (const id of heads) h.scheduler.memoryAdded("persona", id);
	await h.turn();
	assert.equal(ATTENTION(h), 0, h.reports.map((report) => report.body).join("\n"));
	assert.deepEqual(h.reports.map((report) => report.phase), ["proposal", "result"], "apply succeeded");
	assert.ok(h.reports[0]!.body.length < 4_096, "the audit entry holds ids and counts, not records");
	const after = await h.read("persona");
	assert.ok(after.length < entries.length, "some restated records were dropped");
	assert.ok(after.length > entries.length - 8 * 15, "the byte budget left further restated records in place");
	const history = await h.optimizer.history("persona"); assert.ok(history.ok); assert.equal(history.receipts.length, 1);
	assert.ok((await stat(`${join(h.dir, "persona.json")}.optimize-history.json`)).size <= 128 * 1024 + 8 * 1024, "the receipt images stay within the pass budget");
	assert.doesNotMatch(h.scheduler.status(), /waiting for the automatic pass/, "the pass decided its saves once");
	await h.turn(); assert.equal((await h.read("persona")).length, after.length, "nothing more without a save");
}));

test("two sessions settling together: the loser is quiet, keeps its save armed, and on retry finds the work done", async () => {
	const dir = await mkdtemp(join(tmpdir(), "mind-auto-two-sessions-"));
	try {
		const first = await build(dir);
		const second = await build(dir, first.stores);
		const older = persona("Never deploy on Friday.", T);
		const newer = persona("Never deploy on Friday. Tag every build.", T + HOUR);
		await first.write("persona", [older, newer]);
		second.hooks.afterInspect = async () => { await first.turn("persona", newer.id); };
		await second.turn("persona", newer.id);
		assert.deepEqual(texts(await second.read("persona")), [newer.text], "the winner dropped the older record once");
		assert.equal(second.reports.filter((report) => report.phase === "result").length, 0, "no result card for the loser");
		assert.equal(ATTENTION(second), 0, "no attention card for the loser");
		assert.match(second.scheduler.status(), /1 saved record waiting for the automatic pass/);
		await second.turn();
		assert.equal(ATTENTION(second), 0);
		assert.doesNotMatch(second.scheduler.status(), /waiting for the automatic pass/);
		assert.deepEqual(texts(await second.read("persona")), [newer.text]);
		const history = await first.optimizer.history("persona"); assert.ok(history.ok); assert.equal(history.receipts.length, 1, "one receipt in all");
	} finally { await rm(dir, { recursive: true, force: true }); }
});

test("the review's adversarial store completes one pass of eight saves within a generous bound and drops nothing", { timeout: 60_000 }, async () => harness(async (h) => {
	const lines = (n: number) => Array.from({ length: n }, () => "a").join("\n");
	const saved: MemoryEntry[] = Array.from({ length: 64 }, (_, j) => persona(`${lines(2000)}\nm${j}\n${lines(2000)}`, T + 50 * HOUR, { tags: [`k${j}`] }));
	const rows = Array.from({ length: 540 }, (_, i) => persona(lines(2001), T + HOUR, { tags: [`r${i}`] }));
	await h.write("persona", [...saved, ...rows]);
	const started = performance.now();
	const pass = await h.optimizer.inspectRestated("persona", saved.slice(0, 8).map((entry) => entry.id));
	const elapsed = performance.now() - started;
	assert.ok(pass.ok && pass.operations.length === 0);
	assert.ok(elapsed < 15_000, `one pass took ${Math.round(elapsed)} ms; it took two minutes before it was bounded`);
}));

/** A store whose write lands and then throws, as when the process loses the rename's acknowledgement. */
function writeThenThrow(store: JsonStore<MemoryEntry>): () => void {
	const real = store.compareAndUpdate.bind(store);
	(store as { compareAndUpdate: unknown }).compareAndUpdate = async (...args: Parameters<typeof real>) => { await real(...args); throw new Error("acknowledgement lost after the write"); };
	return () => { (store as { compareAndUpdate: unknown }).compareAndUpdate = real; };
}

async function stagedPair(h: Awaited<ReturnType<typeof build>>) {
	const older = persona("Never deploy on Friday.", T);
	const newer = persona("Never deploy on Friday. Tag every build.", T + HOUR);
	await h.write("persona", [older, newer]);
	const pass = await h.optimizer.inspectRestated("persona", [newer.id]);
	assert.ok(pass.ok);
	const plan = await h.optimizer.preview({ target: "persona", fingerprint: pass.fingerprint, operations: pass.operations });
	assert.ok(plan.ok);
	return { older, newer, plan };
}

test("an apply whose write landed and then threw reports an uncertain outcome with its prepared receipt, and undo with it restores both records", async () => harness(async (h) => {
	const { older, newer, plan } = await stagedPair(h);
	const restore = writeThenThrow(h.stores.persona);
	const applied = await h.optimizer.apply(plan.planId);
	restore();
	assert.ok(!applied.ok);
	assert.ok(applied.uncertain, "the failure names the receipt left prepared");
	assert.deepEqual(texts(await h.read("persona")), [newer.text], "the write did land");
	const history = await h.optimizer.history("persona"); assert.ok(history.ok);
	assert.deepEqual(history.receipts.map((receipt) => [receipt.receiptId, receipt.state]), [[applied.uncertain.receiptId, "prepared"]]);
	const undone = await h.optimizer.undo(applied.uncertain.receiptId, "persona");
	assert.ok(undone.ok, undone.ok ? "" : undone.reason);
	assert.deepEqual(byId(await h.read("persona")), byId([older, newer]));
}));

test("an apply that failed before its write is a plain failure, not an uncertain outcome", async () => harness(async (h) => {
	const { older, newer, plan } = await stagedPair(h);
	(h.stores.persona as { compareAndUpdate: unknown }).compareAndUpdate = async () => { throw new Error("crash before the rename"); };
	const applied = await h.optimizer.apply(plan.planId);
	assert.ok(!applied.ok);
	assert.equal(applied.uncertain, undefined);
	delete (h.stores.persona as { compareAndUpdate?: unknown }).compareAndUpdate;
	assert.deepEqual(byId(await h.read("persona")), byId([older, newer]), "memory is unchanged");
}));

test("an automatic pass whose write may have landed reports an uncertain outcome with the receipt's undo command, and its saves are not retried", async () => harness(async (h) => {
	const older = persona("Never deploy on Friday.", T);
	const newer = persona("Never deploy on Friday. Tag every build.", T + HOUR);
	await h.write("persona", [older, newer]);
	writeThenThrow(h.stores.persona);
	await h.turn("persona", newer.id);
	const result = h.reports.at(-1)!;
	assert.equal(result.attention, true);
	const receipt = /^outcome uncertain; memory may have changed · undo: \/mind optimize undo (\S+) persona$/.exec(result.summary);
	assert.ok(receipt, result.summary);
	assert.doesNotMatch(result.body, /not applied|Memory is unchanged/i);
	assert.match(h.scheduler.status(), new RegExp(`persona: outcome uncertain, memory may have changed; receipt ${receipt[1]}, see /mind optimize history persona`));
	h.scheduler.settled(); assert.equal(h.timers(), 0, "decided, not armed again");
	const history = await h.optimizer.history("persona"); assert.ok(history.ok);
	assert.equal(history.receipts.find((entry) => entry.receiptId === receipt[1])?.state, "prepared");
}));

test("a save armed while a pass runs, with the store unchanged, stays armed for the next pass", async () => harness(async (h) => {
	const olderA = persona("Never deploy on Friday.", T);
	const keptA = persona("Never deploy on Friday. Tag every build.", T + HOUR);
	const olderB = persona("Rotate keys monthly.", T);
	const keptB = persona("Rotate keys monthly. Audit access.", T + HOUR);
	await h.write("persona", [olderA, keptA, olderB, keptB]);
	h.hooks.afterInspect = async () => { h.scheduler.memoryAdded("persona", keptB.id); };
	await h.turn("persona", keptA.id);
	assert.deepEqual(texts(await h.read("persona")), texts([keptA, olderB, keptB]), "only the first save was consolidated");
	assert.match(h.scheduler.status(), /1 saved record waiting for the automatic pass/);
	h.scheduler.settled();
	h.timers() && h.fireTimer(); await h.scheduler.join();
	assert.deepEqual(texts(await h.read("persona")), texts([keptA, keptB]), "the next settled turn consolidated the second save");
	assert.doesNotMatch(h.scheduler.status(), /waiting for the automatic pass/);
}));

test("the status after a committed pass and after its undo never offers an undo command; history shows the receipt's state", async () => harness(async (h) => {
	const older = persona("Never deploy on Friday.", T);
	const newer = persona("Never deploy on Friday. Tag every build.", T + HOUR);
	await h.write("persona", [older, newer]);
	await h.turn("persona", newer.id);
	const receipt = receiptOf(h.reports.at(-1)!.summary)![1]!;
	assert.match(h.scheduler.status(), new RegExp(`receipt ${receipt}, see /mind optimize history persona`));
	assert.doesNotMatch(h.scheduler.status(), /optimize undo/);
	assert.ok((await h.optimizer.undo(receipt, "persona")).ok);
	assert.doesNotMatch(h.scheduler.status(), /optimize undo/, "an undone receipt is not offered again");
	const history = await h.optimizer.history("persona"); assert.ok(history.ok);
	assert.equal(history.receipts.find((entry) => entry.receiptId === receipt)?.state, "undone");
}));

test("an older record whose tags the saved record lacks stays in place, and the status says the restatement was withheld", async () => harness(async (h) => {
	const older = persona("Never deploy on Friday.", T, { tags: ["release"] });
	const newer = persona("Never deploy on Friday. Tag every build.", T + HOUR);
	await h.write("persona", [older, newer]);
	await h.turn("persona", newer.id);
	assert.deepEqual(byId(await h.read("persona")), byId([older, newer]));
	assert.match(h.scheduler.status(), /persona: no older record dropped \(a record it quotes has a tag it lacks\)/);
	assert.equal(h.reports.length, 0);
}));

const SPACING_DROPS: Array<[string, string, string]> = [
	["a double space", "Never deploy  on Friday.", "Never deploy on Friday. Tag every build."],
	["a non-breaking space", "Never deploy on\u00a0Friday.", "Never deploy on Friday. Tag every build."],
	["an ideographic space", "Never deploy on\u3000Friday.", "Never deploy on Friday. Tag every build."],
	["a tab", "Never deploy\ton Friday.", "Never deploy on Friday. Tag every build."],
	["a line separator", "Never deploy on\u2028Friday.", "Never deploy on Friday. Tag every build."],
	["a lone carriage return", "Never deploy on\rFriday.", "Never deploy on Friday. Tag every build."],
	["two spaces after a period", "Tag every build.  Never deploy on Friday.", "Tag every build. Never deploy on Friday."],
	["CRLF against LF", "Step one\r\nStep two", "Step one\nStep two\nStep three"],
	["indentation lost in the kept record", "Steps:\n  - build\n  - tag", "Steps:\n- build\n- tag\nDone."],
];
for (const [name, dropped, kept] of SPACING_DROPS) {
	test(`through the store, ${name} between the dropped and the kept record blocks the drop`, async () => harness(async (h) => {
		const older = persona(dropped, T);
		const newer = persona(kept, T + HOUR);
		await h.write("persona", [older, newer]);
		await h.turn("persona", newer.id);
		assert.deepEqual(byId(await h.read("persona")), byId([older, newer]), "nothing was dropped");
		assert.equal(h.reports.length, 0);
	}));
}
