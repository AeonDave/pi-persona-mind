/** The id a save returned still names its record after the automatic pass that follows it. Real MindService stores, no model. */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readMemory } from "../src/core/memory-read.ts";
import { resolveScope } from "../src/core/scope.ts";
import { MindService } from "../src/core/service.ts";
import { AutoOptimizeScheduler, type AutoOptimizeOwner } from "../src/extension/auto-optimize.ts";

async function afterPass(olderTags: string[], savedTags: string[], run: (ctx: { mind: MindService; savedId: string; olderId: string; status: string; clock: { now: number } }) => Promise<void>): Promise<void> {
	const root = await mkdtemp(join(tmpdir(), "mind-saved-id-"));
	try {
		const scope = resolveScope(join(root, "agent"), join(root, "repo"), { persona: null });
		const clock = { now: Date.parse("2026-11-01T00:00:00Z") };
		const mind = new MindService(scope, { now: () => clock.now });
		const older = await mind.remember({ term: "long", scope: "persona", kind: "convention", text: "Never deploy on Friday.", tags: olderTags });
		clock.now += 3_600_000;
		const saved = await mind.remember({ term: "long", scope: "persona", kind: "convention", text: "Never deploy on Friday. Tag every build.", tags: savedTags });
		assert.ok(older.ok && saved.ok);
		const timers: Array<() => void> = [];
		const owner: AutoOptimizeOwner = {
			key: "owner", persona: scope.persona, allowedTargets: ["persona"], current: () => true, idle: () => true,
			optimizer: () => mind.createOptimizer(), launch: () => { throw new Error("no worker"); }, report: () => {},
		};
		const scheduler = new AutoOptimizeScheduler({ schedule: (work) => { timers.push(work); return () => {}; } });
		scheduler.activate(owner);
		scheduler.memoryAdded("persona", saved.entry.id); scheduler.settled(); timers.shift()?.(); await scheduler.join();
		clock.now += 3_600_000;
		await run({ mind, savedId: saved.entry.id, olderId: older.entry.id, status: scheduler.status(), clock });
	} finally { await rm(root, { recursive: true, force: true }); }
}

const activeTexts = async (mind: MindService) => ((await mind.recall("deploy build", "long", 10)) as { hits: Array<{ id: string; text: string }> }).hits;
const stores = (mind: MindService) => (mind as never as { memoryStores(): never }).memoryStores();

for (const [name, olderTags, savedTags] of [["tags that are a subset", ["deploy"], ["deploy", "ci"]], ["no tags on either", [], []]] as const) {
	test(`after an automatic drop with ${name}, the id the save returned reads`, async () => afterPass([...olderTags], [...savedTags], async ({ mind, savedId, olderId, clock }) => {
		const hits = await activeTexts(mind);
		assert.deepEqual(hits.map((hit) => hit.id), [savedId], "the older record was dropped, the kept one keeps its id");
		assert.notEqual(savedId, olderId);
		const read = await readMemory(stores(mind), savedId, "long", clock.now);
		assert.equal((read as { ok: boolean }).ok, true);
	}));

	test(`after an automatic drop with ${name}, forgetting the returned id removes the record`, async () => afterPass([...olderTags], [...savedTags], async ({ mind, savedId }) => {
		assert.deepEqual(await mind.forget(savedId, "long"), { removed: 1 });
		assert.deepEqual(await activeTexts(mind), []);
	}));

	test(`after an automatic drop with ${name}, a save that supersedes the returned id retires it`, async () => afterPass([...olderTags], [...savedTags], async ({ mind, savedId }) => {
		const next = await mind.remember({ term: "long", scope: "persona", kind: "convention", text: "Deploy any weekday. Tag every build.", supersedes: savedId });
		assert.ok(next.ok && next.receiptId, "the supersedes id resolved and retired the record");
		assert.deepEqual((await activeTexts(mind)).map((hit) => hit.text), ["Deploy any weekday. Tag every build."]);
	}));
}

test("an older record that carries a tag the saved record lacks stays active, and the returned id still reads", async () => afterPass(["deploy"], [], async ({ mind, savedId, olderId, status, clock }) => {
	assert.deepEqual((await activeTexts(mind)).map((hit) => hit.id).sort(), [olderId, savedId].sort());
	assert.equal(((await readMemory(stores(mind), savedId, "long", clock.now)) as { ok: boolean }).ok, true);
	assert.match(status, /no older record dropped \(a record it quotes has a tag it lacks\)/);
}));
