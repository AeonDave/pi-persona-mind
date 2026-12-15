/** Actual Pi lifecycle/tool pipeline; only the worker transport is an offline protocol fixture. */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { ExtensionFactory, TurnEndEvent } from "@earendil-works/pi-coding-agent";
import { MindService } from "../src/core/service.ts";
import { resolveScope } from "../src/core/scope.ts";
import type { MindWorkerResult } from "../src/extension/mind-worker.ts";
import { runtimeHarness } from "./setup/pi-runtime.ts";

const entry = fileURLToPath(new URL("../src/index.ts", import.meta.url));
const notes = ["Use concise release notes.", "Use concise release notes. Release notes include verified test results."];
const replacement = "Use concise release notes. Release notes include verified test results.";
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
function usageMessage(input: number, output: number, cacheRead = 0) {
	const message = fauxAssistantMessage("Acknowledged.");
	message.usage = { ...message.usage, input, output, cacheRead, totalTokens: input + output + cacheRead };
	return message;
}
async function seed(h: Harness) {
	const scope = resolveScope(h.agentDir, h.cwd, { persona: null });
	const mind = new MindService(scope);
	for (const text of notes) await mind.remember({ term: "long", scope: "persona", kind: "convention", text });
	return scope;
}

test("native automatic optimization coalesces saves, preserves history and applies without another supervisor turn", { timeout: 20_000 }, async () => {
	const root = await mkdtemp(join(tmpdir(), "mind-auto-native-save-"));
	let h: Harness | undefined;
	const worker = workerFixture();
	try {
		h = await runtimeHarness(root, entry, [worker.factory]);
		await h.bind();
		// Lifecycle diagnostics share this UI channel but are not optimization toasts.
		// Inject one explicitly so the assertion remains deterministic on fast hosts too.
		h.ui.notify("[pi-persona-mind] memory injection exceeded 750ms and was skipped for this turn", "warning");
		h.session.setActiveToolsByName(["memory"]);
		h.faux.setResponses([
			fauxAssistantMessage(notes.map((text) => fauxToolCall("memory", { action: "remember", term: "long", scope: "persona", kind: "convention", text })), { stopReason: "toolUse" }),
			fauxAssistantMessage("Saved both verified facts."),
		]);
		await h.session.prompt("Save these verified release conventions.");
		assert.equal(worker.requests.length, 0, "a running turn never starts maintenance");
		await until(() => worker.requests.length === 1, "settled save triggers one worker");
		const scope = resolveScope(h.agentDir, h.cwd, { persona: null });
		const before = JSON.parse(await readFile(scope.paths.ltm, "utf8"));
		assert.equal(before.entries.length, 2, "the worker cannot mutate stores");
		const payload = JSON.parse(worker.requests[0]!.task.split("\n").at(-1)!);
		assert.equal(payload.entries.length, 2);
		assert.match(worker.requests[0]!.task, /Return exactly one JSON object/);
		worker.requests[0]!.finish({ status: "done", ok: true, output: JSON.stringify({ operations: [{ sourceIds: payload.entries.map((e: { id: string }) => e.id), kind: "convention", text: replacement }] }), resultRef: "result:offline" });
		await until(() => h!.notifications.includes("mind · persona · 1 replacement applied"), "automatic parent apply toast");
		const after = JSON.parse(await readFile(scope.paths.ltm, "utf8"));
		assert.equal(after.entries.length, 1);
		assert.equal(after.entries[0].text, replacement);
		assert.deepEqual(after.entries[0].derivedFrom, [before.entries.find((e: { text: string }) => e.text === notes[0]).id], "the kept wording keeps its id; the absorbed record is its lineage");
		const entries = h.session.sessionManager.getEntries();
		const audit = entries.filter((e) => e.type === "custom" && e.customType === "pi-persona-mind-auto-proposal");
		assert.equal(audit.length, 1, "the complete proposal remains in a separate durable audit entry");
		assert.equal(h.session.extensionRunner!.getEntryRenderer("pi-persona-mind-auto-proposal"), undefined, "Pi has no renderer for the audit entry");
		assert.equal(cards(h).length, 0, "automatic success adds no transcript result card");
		assert.ok(notes.every((text) => JSON.stringify(audit).includes(text)), "full source evidence survives replacement");
		assert.match(JSON.stringify(audit), /result:offline/, "the proposal preserves the worker result reference");
		const history = await new MindService(scope).createOptimizer().history("persona");
		assert.equal(history.ok, true);
		if (history.ok) assert.equal(history.receipts.filter((receipt) => receipt.state === "applied").length, 1, "one durable applied receipt remains available for history and undo");
		assert.deepEqual(h.notifications.filter((message) => message.startsWith("mind · ")), ["mind · persona · 1 replacement applied"], "automatic success has exactly one optimization toast, with no duplicate, attention or update toast");
		assert.equal(h.faux.state.callCount, 2, "maintenance never wakes the main model");
	} finally { await h?.dispose(); await rm(root, { recursive: true, force: true }); }
});

test("automatic worker failure produces one visible attention result and warning", { timeout: 20_000 }, async () => {
	const root = await mkdtemp(join(tmpdir(), "mind-auto-native-warning-"));
	let h: Harness | undefined;
	const worker = workerFixture();
	try {
		h = await runtimeHarness(root, entry, [worker.factory]); await h.bind();
		h.session.setActiveToolsByName(["memory"]);
		h.faux.setResponses([fauxAssistantMessage(notes.map((text) => fauxToolCall("memory", { action: "remember", term: "long", scope: "persona", kind: "convention", text })), { stopReason: "toolUse" }), fauxAssistantMessage("Saved.")]);
		await h.session.prompt("Save these verified conventions.");
		await until(() => worker.requests.length === 1, "automatic worker starts");
		worker.requests[0]!.finish({ status: "failed", ok: false, output: "", error: "offline failure" });
		await until(() => cards(h!).length === 1, "failure report");
		assert.match(JSON.stringify(cards(h)), /worker failed; memory unchanged/);
		assert.match(JSON.stringify(cards(h)), /"attention":true/);
		assert.ok(h.notifications.some((message) => message.includes("review needs attention")));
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

test("native optimizer requires one million main input tokens and a dirty store, then foreground input cancels its worker", { timeout: 20_000 }, async () => {
	const root = await mkdtemp(join(tmpdir(), "mind-auto-native-tokens-"));
	let h: Harness | undefined;
	const worker = workerFixture();
	const boundaries: TurnEndEvent[] = [];
	const observe: ExtensionFactory = (pi) => { pi.on("turn_end", (event) => { boundaries.push(event); }); };
	const realDateNow = Date.now;
	let clockOffset = 0;
	try {
		Date.now = () => realDateNow() + clockOffset;
		h = await runtimeHarness(root, entry, [worker.factory, observe]);
		await h.bind();
		h.session.setActiveToolsByName(["memory"]);
		h.faux.setResponses([
			fauxAssistantMessage([
				fauxToolCall("memory", { action: "remember", term: "long", scope: "persona", kind: "convention", text: "The first optimizer batch keeps verified release evidence." }),
				fauxToolCall("memory", { action: "remember", term: "long", scope: "persona", kind: "convention", text: "The first optimizer batch keeps verified release evidence. Release evidence remains scoped to this persona." }),
			], { stopReason: "toolUse" }),
			fauxAssistantMessage("Saved both verified facts."),
		]);
		await h.session.prompt("Save these verified release conventions.");
		// Foreground diagnostics can appear before the optimizer starts under load.
		h.ui.notify("[pi-persona-mind] memory injection exceeded 750ms and was skipped for this turn", "warning");
		const foregroundNotifications = [...h.notifications];
		await until(() => worker.requests.length === 1, "the first dirty batch bypasses the token floor");
		worker.requests[0]!.finish({ status: "done", ok: true, output: JSON.stringify({ operations: [] }), resultRef: "result:first" });
		await until(() => h!.session.sessionManager.getEntries().some((e) => e.type === "custom" && e.customType === "pi-persona-mind-auto-attempt" && (e.data as { state?: string }).state === "settled"), "first review receipt settles");
		assert.equal(cards(h).length, 0, "automatic no-op produces no visible entry");
		assert.deepEqual(h.notifications, foregroundNotifications, "automatic no-op adds no toast after the foreground turn");

		// Move beyond the safety cooldown without waiting five minutes in real time. The later
		// review still needs dirty memory and one million main input tokens.
		clockOffset = 5 * 60_000 + 1;
		const scope = resolveScope(h.agentDir, h.cwd, { persona: null });
		const start = boundaries.length;
		h.faux.setResponses([
			fauxAssistantMessage(fauxToolCall("memory", { action: "remember", term: "long", scope: "persona", kind: "convention", text: "A second fact waits for the main input budget." }), { stopReason: "toolUse" }),
			fauxAssistantMessage("Saved the additional fact."),
		]);
		await h.session.prompt("Save one more verified convention.");
		assert.equal(worker.requests.length, 1, "a new dirty record alone cannot start another review");
		const before = await readFile(scope.paths.ltm, "utf8");
		const countedInput = boundaries.slice(start).reduce((total, event) => event.message.role === "assistant" ? total + event.message.usage.input : total, 0);
		assert.ok(countedInput < 999_999, "the ordinary memory-save turn stays below the floor");
		const base = boundaries.at(-1)!;
		const to999999: TurnEndEvent = { ...base, messageEntryId: "accounting-fixture-999999", message: usageMessage(999_999 - countedInput, 500_000, 600_000) };
		await h.session.extensionRunner!.emitBoundary(to999999, () => to999999.context);
		await h.session.extensionRunner!.emitBoundary(to999999, () => to999999.context);
		await h.session.extensionRunner!.emit({ type: "agent_settled", aborted: false });
		assert.equal(worker.requests.length, 1, "output, cache reads and a duplicate event do not reach the input floor");
		const finalInput: TurnEndEvent = { ...to999999, messageEntryId: "accounting-fixture-1000000", message: usageMessage(1, 0, 600_000) };
		await h.session.extensionRunner!.emitBoundary(finalInput, () => finalInput.context);
		await h.session.extensionRunner!.emit({ type: "agent_settled", aborted: false });
		await until(() => worker.requests.length === 2, "one million main input tokens plus dirty memory and cooldown admit the review");
		h.faux.setResponses([usageMessage(0, 0)]);
		await h.session.prompt("Resume foreground work.");
		assert.equal(worker.cancellations(), 1, "new input cancels the active Mind worker");
		assert.equal(await readFile(scope.paths.ltm, "utf8"), before, "a cancelled proposal cannot replace memory");
		assert.doesNotMatch(JSON.stringify(cards(h)), /Mind automatic proposal/);
	} finally { Date.now = realDateNow; await h?.dispose(); await rm(root, { recursive: true, force: true }); }
});

test("native reactivation retains explicit launch accounting without restoring a cancelled manual retry", { timeout: 20_000 }, async () => {
	const root = await mkdtemp(join(tmpdir(), "mind-explicit-restore-"));
	let h: Harness | undefined;
	const worker = workerFixture();
	try {
		h = await runtimeHarness(root, entry, [worker.factory]); await h.bind(); await seed(h);
		await h.session.prompt("/mind optimize persona");
		await until(() => worker.requests.length === 1, "explicit worker starts");
		h.faux.setResponses([usageMessage(0, 0)]);
		await h.session.prompt("Continue foreground work.");
		assert.equal(worker.cancellations(), 1);
		await h.bind();
		await h.session.prompt("/mind optimize auto status");
		const status = JSON.stringify(cards(h).at(-1));
		assert.match(status, /no dirty memory; new memory is required/, "the persisted manual launch consumed the first-attempt allowance");
		assert.match(status, /0\/1,000,000 main input tokens since last attempt/);
		assert.doesNotMatch(status, /interrupted review pending|first review waits/);
		assert.equal(worker.requests.length, 1, "reactivation does not turn explicit cancellation into automatic work");
	} finally { await h?.dispose(); await rm(root, { recursive: true, force: true }); }
});
