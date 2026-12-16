/** Actual Pi lifecycle/tool pipeline; only the worker transport is an offline protocol fixture. The automatic path must never reach it. */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { MindService } from "../src/core/service.ts";
import { resolveScope } from "../src/core/scope.ts";
import type { MindWorkerResult } from "../src/extension/mind-worker.ts";
import { runtimeHarness } from "./setup/pi-runtime.ts";

const entry = fileURLToPath(new URL("../src/index.ts", import.meta.url));
const notes = ["Use concise release notes.", "Use concise release notes. Release notes include verified test results."];
const replacement = "Use concise release notes. Release notes include verified test results.";
const layout = "Release checklist:\n  - build the package\n  - tag the commit\n    npm run release -- --tag latest\nPublish only once the registry lists it.";
const restatedLayout = "Release checklist:\n  - build the package\n  - tag the commit";
type Harness = Awaited<ReturnType<typeof runtimeHarness>>;
type Result = MindWorkerResult;

function workerFixture() {
	const requests: Array<{ task: string; finish: (result: Result) => void }> = [];
	let cancellations = 0;
	const factory: ExtensionFactory = (pi) => {
		pi.events.on("pi-persona:mind-worker:v1", (raw: unknown) => {
			const request = raw as { task: string; respond: (reply: unknown) => void };
			let finish!: (result: Result) => void;
			const completion = new Promise<Result>((resolve) => { finish = resolve; });
			requests.push({ task: request.task, finish });
			request.respond({ ok: true, runId: `mind-test-${requests.length}`, model: "offline/current", thinking: "high", completion,
				cancel: () => { cancellations++; finish({ status: "stopped", ok: false, output: "" }); } });
		});
	};
	return { factory, requests, cancellations: () => cancellations };
}

async function until(predicate: () => boolean, label: string): Promise<void> {
	const end = Date.now() + 8_000;
	while (!predicate()) {
		assert.ok(Date.now() < end, `Timed out: ${label}`);
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}
function cards(h: Harness) {
	return h.session.sessionManager.getEntries().filter((e) => e.type === "custom" && e.customType === "pi-persona-mind-result");
}
async function seed(h: Harness) {
	const scope = resolveScope(h.agentDir, h.cwd, { persona: null });
	const mind = new MindService(scope);
	for (const text of notes) await mind.remember({ term: "long", scope: "persona", kind: "convention", text });
	return scope;
}

test("native automatic consolidation drops a restated record with no worker, stores the kept bytes, and undo restores both", { timeout: 20_000 }, async () => {
	const root = await mkdtemp(join(tmpdir(), "mind-auto-native-save-"));
	let h: Harness | undefined;
	const worker = workerFixture();
	try {
		h = await runtimeHarness(root, entry, [worker.factory]);
		await h.bind();
		// Lifecycle diagnostics share this UI channel but are not consolidation toasts.
		h.ui.notify("[pi-persona-mind] memory injection exceeded 750ms and was skipped for this turn", "warning");
		h.session.setActiveToolsByName(["memory"]);
		const saves = [restatedLayout, layout];
		h.faux.setResponses([
			fauxAssistantMessage(saves.map((text) => fauxToolCall("memory", { action: "remember", term: "long", scope: "persona", kind: "convention", text })), { stopReason: "toolUse" }),
			fauxAssistantMessage("Saved both verified facts."),
		]);
		await h.session.prompt("Save these verified release conventions.");
		const scope = resolveScope(h.agentDir, h.cwd, { persona: null });
		const before = JSON.parse(await readFile(scope.paths.ltm, "utf8"));
		assert.equal(before.entries.length, 2, "a running turn never starts maintenance");
		await until(() => h!.notifications.some((message) => /^mind · persona · 1 restated record dropped · undo: \/mind optimize undo \S+ persona$/.test(message)), "automatic pass toast");
		const after = JSON.parse(await readFile(scope.paths.ltm, "utf8"));
		assert.equal(after.entries.length, 1);
		assert.equal(after.entries[0].text, layout, "the kept record's layout survives byte for byte");
		const droppedId = before.entries.find((e: { text: string }) => e.text === restatedLayout).id;
		assert.deepEqual(after.entries[0].derivedFrom, [droppedId], "the dropped record is the kept one's lineage");
		assert.equal(worker.requests.length, 0, "no Mind worker is launched on the automatic path");
		const entries = h.session.sessionManager.getEntries();
		const audit = entries.filter((e) => e.type === "custom" && e.customType === "pi-persona-mind-auto-proposal");
		assert.equal(audit.length, 1, "the plan's ids and counts stay in a separate durable audit entry");
		assert.equal(h.session.extensionRunner!.getEntryRenderer("pi-persona-mind-auto-proposal"), undefined, "Pi has no renderer for the audit entry");
		const auditText = JSON.stringify(audit);
		assert.match(auditText, /keep [a-f0-9]+[^;]*; drop [a-f0-9]+/, "the audit names the kept and the dropped id");
		assert.match(auditText, /No model/);
		assert.ok(auditText.length < 2_048, "the audit entry is small");
		assert.doesNotMatch(auditText, /build the package|Publish only once/, "the audit holds no record text; the receipt keeps the before-images");
		assert.equal(cards(h).length, 0, "automatic success adds no transcript result card");
		const history = await new MindService(scope).createOptimizer().history("persona");
		assert.ok(history.ok);
		const applied = history.receipts.filter((receipt) => receipt.state === "applied");
		assert.equal(applied.length, 1, "one durable applied receipt remains available for history and undo");
		assert.equal(h.notifications.filter((message) => message.startsWith("mind · ")).length, 1, "exactly one toast: no duplicate, no attention");
		assert.equal(h.faux.state.callCount, 2, "maintenance never wakes the main model");
		await h.session.prompt(`/mind optimize undo ${applied[0]!.receiptId} persona`);
		const restored = JSON.parse(await readFile(scope.paths.ltm, "utf8"));
		assert.deepEqual(restored.entries.slice().sort((a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id)), before.entries.slice().sort((a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id)), "undo restores both originals exactly");
		assert.equal(h.faux.state.callCount, 2);
	} finally { await h?.dispose(); await rm(root, { recursive: true, force: true }); }
});

test("native automatic consolidation reports an apply failure as one attention card and a warning, with no worker", { timeout: 20_000 }, async () => {
	const root = await mkdtemp(join(tmpdir(), "mind-auto-native-warning-"));
	let h: Harness | undefined;
	const worker = workerFixture();
	try {
		h = await runtimeHarness(root, entry, [worker.factory]); await h.bind();
		const scope = resolveScope(h.agentDir, h.cwd, { persona: null });
		// Startup may return while migration is still running. The fixture,
		// not an unrelated background writer, owns this corrupt history.
		const history = `${scope.paths.ltm}.optimize-history.json`;
		await mkdir(dirname(history), { recursive: true });
		await writeFile(history, "{ not json");
		h.session.setActiveToolsByName(["memory"]);
		h.faux.setResponses([fauxAssistantMessage(notes.map((text) => fauxToolCall("memory", { action: "remember", term: "long", scope: "persona", kind: "convention", text })), { stopReason: "toolUse" }), fauxAssistantMessage("Saved.")]);
		await h.session.prompt("Save these verified conventions.");
		await until(() => cards(h!).length === 1, "failure report");
		assert.match(JSON.stringify(cards(h)), /"attention":true/);
		assert.ok(h.notifications.some((message) => message === "mind · persona consolidation needs attention"));
		assert.equal(JSON.parse(await readFile(scope.paths.ltm, "utf8")).entries.length, 2, "nothing was dropped");
		assert.equal(await readFile(history, "utf8"), "{ not json", "corrupt history was not overwritten");
		assert.equal(worker.requests.length, 0);
	} finally { await h?.dispose(); await rm(root, { recursive: true, force: true }); }
});

test("/mind optimize persona runs through Pi, applies and retains a receipt without activity or main-model wake", { timeout: 20_000 }, async () => {
	const root = await mkdtemp(join(tmpdir(), "mind-explicit-runtime-"));
	let h: Harness | undefined;
	const worker = workerFixture();
	const activity: unknown[] = [];
	const observe: ExtensionFactory = (pi) => {
		pi.events.on("pi-persona:activity:v1", (event: unknown) => activity.push(event));
	};
	try {
		h = await runtimeHarness(root, entry, [worker.factory, observe]);
		await h.bind();
		const scope = await seed(h);
		await h.session.prompt("/mind optimize inspect persona");
		assert.equal(worker.requests.length, 0, "inspection is read-only and never starts a worker");
		const beforeInspect = await readFile(scope.paths.ltm, "utf8");
		await h.session.prompt("/mind optimize inspect shared");
		assert.equal(await readFile(scope.paths.ltm, "utf8"), beforeInspect);
		await h.session.prompt("/mind optimize shared");
		assert.match(h.notifications.join("\n"), /excluded from LLM optimization.*inspect shared/i);
		assert.equal(worker.requests.length, 0, "shared LLM optimization is refused");
		await h.session.prompt("/mind optimize auto off");
		assert.match(JSON.stringify(cards(h)), /Automatic memory optimization/);
		assert.equal(worker.requests.length, 0);
		const activityBeforeExplicit = activity.length;
		await h.session.prompt("/mind optimize persona");
		assert.match(h.notifications.join("\n"), /persona review (?:started|requested|preparing)/i);
		await until(() => worker.requests.length === 1, "explicit command reaches worker bridge despite auto off");
		assert.match(worker.requests[0]!.task, /read-only memory-consolidation reviewer/);
		const payload = JSON.parse(worker.requests[0]!.task.split("\n").at(-1)!);
		assert.equal(payload.entries.length, 2);
		const beforeProposal = await readFile(scope.paths.ltm, "utf8");
		worker.requests[0]!.finish({ status: "done", ok: true, output: JSON.stringify({ operations: [{ sourceIds: payload.entries.map((e: { id: string }) => e.id), kind: "convention", text: replacement }] }), resultRef: "result:explicit-offline" });
		await until(() => JSON.stringify(cards(h!)).includes("Mind optimization result"), "command-launched worker applies and reports");
		const after = JSON.parse(await readFile(scope.paths.ltm, "utf8"));
		assert.equal(after.entries.length, 1);
		assert.equal(after.entries[0].text, replacement);
		const history = JSON.stringify(cards(h));
		assert.match(history, /Mind optimization proposal/);
		assert.match(history, /result:explicit-offline/);
		assert.match(history, /Undo: \/mind optimize undo .* persona/);
		assert.notEqual(await readFile(scope.paths.ltm, "utf8"), beforeProposal);
		assert.deepEqual(activity.slice(activityBeforeExplicit), [], "full explicit optimization has no sticky Persona activity lifecycle");
		await h.session.prompt("/mind optimize history persona");
		assert.match(JSON.stringify(cards(h)), /explicit-offline|receipt/i);
		assert.equal(h.faux.state.callCount, 0, "slash commands and worker completion never wake the main model");
	} finally { await h?.dispose(); await rm(root, { recursive: true, force: true }); }
});

test("native bare optimize skips empty project tiers, reviews seeded persona memory, and keeps undo without activity or wake", { timeout: 20_000 }, async () => {
	const root = await mkdtemp(join(tmpdir(), "mind-explicit-all-native-"));
	const previousOptimize = process.env.PI_PERSONA_MIND_OPTIMIZE;
	process.env.PI_PERSONA_MIND_OPTIMIZE = "off";
	let h: Harness | undefined;
	const worker = workerFixture();
	const activity: unknown[] = [];
	const owner: ExtensionFactory = (pi) => {
		pi.events.on("pi-persona:companion:v1", (raw: unknown) => {
			const request = raw as { respond: (value: unknown) => void };
			request.respond({ version: 1, provider: "pi-persona", role: "supervisor", capabilities: { memory: 1, activity: 1 } });
		});
		pi.events.on("pi-persona:memory-owner:v1", (raw: unknown) => {
			const request = raw as { sessionId: string; respond: (value: unknown) => void };
			request.respond({ version: 1, provider: "pi-persona", sessionId: request.sessionId, ready: true, persona: "dev" });
		});
	};
	const observe: ExtensionFactory = (pi) => { pi.events.on("pi-persona:activity:v1", (event: unknown) => activity.push(event)); };
	try {
		h = await runtimeHarness(root, entry, [worker.factory, owner, observe], { companion: false });
		await h.bind();
		const scope = resolveScope(h.agentDir, h.cwd, { persona: "dev" });
		const mind = new MindService(scope);
		for (const text of notes) await mind.remember({ term: "long", scope: "persona", kind: "convention", text });
		assert.equal(existsSync(scope.paths.stm), false, "the empty project short-term store remains absent");
		assert.equal(existsSync(scope.paths.projectLtm), false, "the empty project-long store remains absent");

		await h.session.prompt("/mind optimize");
		assert.match(h.notifications.join("\n"), /project, project-long, persona.*bounded.*sequentially/i);
		await until(() => worker.requests.length === 1, "bare command reaches persona worker after empty project tiers");
		assert.ok(h.notifications.some((message) => message === "mind · project review update"), "the project report has one concise neutral toast");
		assert.ok(h.notifications.some((message) => message === "mind · project-long review update"), "every skipped tier retains one target-qualified toast");
		const payload = JSON.parse(worker.requests[0]!.task.split("\n").at(-1)!);
		assert.equal(payload.target, "persona");
		assert.equal(payload.entries.length, 2);
		worker.requests[0]!.finish({ status: "done", ok: true, output: JSON.stringify({ operations: [{ sourceIds: payload.entries.map((entry: { id: string }) => entry.id), kind: "convention", text: replacement }] }), resultRef: "result:bare-persona" });
		await until(() => JSON.stringify(cards(h!)).includes("Undo: /mind optimize undo"), "persona apply and receipt");
		assert.ok(h.notifications.some((message) => message === "mind · persona proposal update"), "proposal toast is short and does not duplicate report prose");
		assert.ok(h.notifications.some((message) => message === "mind · persona review update"), "result toast is target-qualified and outcome-neutral");
		assert.ok(h.notifications.every((message) => !message.includes("Bounded coverage:")), "the informational toast does not repeat the durable card's coverage line");
		const optimized = JSON.parse(await readFile(scope.paths.ltm, "utf8"));
		assert.equal(optimized.entries.length, 1);
		assert.equal(optimized.entries[0].text, replacement);
		const historyPath = `${scope.paths.ltm}.optimize-history.json`;
		const history = JSON.parse(await readFile(historyPath, "utf8"));
		const receiptId = history.entries[0].receiptId as string;
		assert.match(JSON.stringify(cards(h)), /Undo: \/mind optimize undo .* persona/);
		assert.equal(worker.requests.length, 1, "there is at most one worker for each tier and empty project tiers start none");
		assert.deepEqual(activity, [], "the explicit full pass creates no activity lifecycle rows");
		assert.equal(h.faux.state.callCount, 0, "the slash command and worker result never wake the main model");

		await h.session.prompt(`/mind optimize undo ${receiptId} persona`);
		const restored = JSON.parse(await readFile(scope.paths.ltm, "utf8"));
		assert.deepEqual(new Set(restored.entries.map((entry: { text: string }) => entry.text)), new Set(notes));
		assert.equal(h.faux.state.callCount, 0);
	} finally {
		await h?.dispose();
		if (previousOptimize === undefined) delete process.env.PI_PERSONA_MIND_OPTIMIZE;
		else process.env.PI_PERSONA_MIND_OPTIMIZE = previousOptimize;
		await rm(root, { recursive: true, force: true });
	}
});

test("native saves arm the pass only when they create a record: an exact re-record arms nothing, a new restating record is consolidated", { timeout: 20_000 }, async () => {
	const root = await mkdtemp(join(tmpdir(), "mind-auto-native-created-"));
	let h: Harness | undefined;
	const worker = workerFixture();
	try {
		h = await runtimeHarness(root, entry, [worker.factory]);
		await h.bind();
		const scope = await seed(h);
		h.session.setActiveToolsByName(["memory"]);
		const save = (text: string) => fauxToolCall("memory", { action: "remember", term: "long", scope: "persona", kind: "convention", text });
		h.faux.setResponses([fauxAssistantMessage([save(notes[1]!)], { stopReason: "toolUse" }), fauxAssistantMessage("Saved again.")]);
		await h.session.prompt("Save this verified convention once more.");
		await h.session.prompt("/mind optimize auto status");
		const status = JSON.stringify(cards(h));
		assert.match(status, /automatic pass: no model/, "the card carries the scheduler status");
		assert.doesNotMatch(status, /waiting for the automatic pass/, "a renewal arms nothing");
		assert.equal(JSON.parse(await readFile(scope.paths.ltm, "utf8")).entries.length, 2, "the older pair is left alone: no new record was created");
		const newer = `${notes[1]!} Reviews are by two people.`;
		h.faux.setResponses([fauxAssistantMessage([save(newer)], { stopReason: "toolUse" }), fauxAssistantMessage("Saved.")]);
		await h.session.prompt("Save this new convention.");
		await until(() => h!.notifications.some((message) => /^mind · persona · 2 restated records dropped · undo: \/mind optimize undo \S+ persona$/.test(message)), "the created record is consolidated");
		const after = JSON.parse(await readFile(scope.paths.ltm, "utf8"));
		assert.deepEqual(after.entries.map((e: { text: string }) => e.text), [newer]);
		assert.equal(worker.requests.length, 0);
	} finally { await h?.dispose(); await rm(root, { recursive: true, force: true }); }
});
