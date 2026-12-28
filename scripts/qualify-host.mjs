#!/usr/bin/env node
/**
 * Offline qualification against an explicitly installed current Pi host.
 * All profiles, sessions, fixtures, and writes are isolated under a fresh OS-temp root.
 *
 * Usage:
 *   node --import tsx scripts/qualify-host.mjs <installed-pi-root> <pi-persona-extension> [<packed-mind-extension>]
 */

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MIN_PI_VERSION } from "../src/core/host-compat.ts";
import { qualifyMemory } from "./qualify-memory.mjs";

const PACKAGE_NAMES = ["pi-coding-agent", "pi-ai", "pi-agent-core", "pi-tui", "pi-codemode", "pi-mcp"];
const hostArg = process.argv[2];
if (!hostArg || !isAbsolute(hostArg)) {
	throw new Error("Pass the absolute installed @earendil-works/pi-coding-agent package root as argument 1.");
}
const hostRoot = resolve(hostArg);
const hostPackage = JSON.parse(await readFile(join(hostRoot, "package.json"), "utf8"));
assert.equal(hostPackage.name, "@earendil-works/pi-coding-agent");
assert.equal(hostPackage.version, MIN_PI_VERSION, `Expected Pi ${MIN_PI_VERSION}, found ${hostPackage.version}`);
assert.equal(typeof hostPackage.main, "string", "The selected host must declare its SDK entry");
const hostEntryURL = pathToFileURL(join(hostRoot, hostPackage.main)).href;

const mindEntry = process.argv[4] ? resolve(process.argv[4]) : resolve(fileURLToPath(new URL("../src/index.ts", import.meta.url)));
if (process.argv[4] && !isAbsolute(process.argv[4])) throw new Error("Optional Mind extension path must be absolute.");
if (!existsSync(mindEntry)) throw new Error(`Mind extension path does not exist: ${mindEntry}`);
const parentEntry = process.argv[3] ? resolve(process.argv[3]) : undefined;
if (!parentEntry) throw new Error("Mind requires a compatible loaded pi-persona; pass its absolute extension entry as argument 2.");
if (parentEntry) {
	if (!isAbsolute(process.argv[3])) throw new Error("Optional parent extension path must be absolute.");
	if (!existsSync(parentEntry)) throw new Error(`Parent extension path does not exist: ${parentEntry}`);
}

// Scrub every Pi/provider/auth variable before loading extensions; retain only ordinary process
// plumbing. Pi receives an in-memory credential store below and a private agent directory.
const savedEnv = { ...process.env };
// Windows names are case-insensitive (Git Bash exports SYSTEMROOT); without it a spawned Node cannot start.
const envWhitelist = new Set(["PATH", "SystemRoot", "WINDIR", "TEMP", "TMP", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "COMSPEC"].map((key) => key.toUpperCase()));
for (const key of Object.keys(process.env)) if (!envWhitelist.has(key.toUpperCase())) delete process.env[key];
process.env.PI_OFFLINE = "1";

const tempRoot = await mkdtemp(join(tmpdir(), "pi-persona-mind-host-qualification-"));
const workspace = join(tempRoot, "workspace");
const agentDir = join(tempRoot, "agent");
const unusedAliasDir = join(tempRoot, "unused-agent-alias");
const personaDir = join(agentDir, "persona", "agents");
const projectDir = join(workspace, ".pi");
const projectAgentsDir = join(projectDir, "agents");
const workerSkillName = "mind-qualification";
const workerSkillBody = "Use the indigo gauge when reviewing a qualification fixture.";
const workerSkillDir = join(agentDir, "skills", workerSkillName);
const workerSkillPath = join(workerSkillDir, "SKILL.md");
const workerSkill = `---\nname: ${workerSkillName}\ndescription: Offline qualification fixture skill\n---\n\n${workerSkillBody}\n`;
const extensionPaths = [mindEntry, ...(parentEntry ? [parentEntry] : [])];
const hostProbeEntry = join(tempRoot, "pi-host-identity-probe.ts");
const childProviderEntry = join(tempRoot, "child-worker-provider.ts");
const childReceipts = join(tempRoot, "child-worker-receipts.jsonl");
// Spawned workers are real Pi processes: keep home-relative discovery out of the operator's profile.
process.env.HOME = process.env.USERPROFILE = join(tempRoot, "home");
const savedArgv1 = process.argv[1];
const loaderExtensionPaths = [...extensionPaths, hostProbeEntry];
let session;
let fetchBefore;
let fetchRequests = 0;
let teardownError;

function restoreEnvironment() {
	for (const key of Object.keys(process.env)) delete process.env[key];
	for (const [key, value] of Object.entries(savedEnv)) process.env[key] = value;
}

function assertOwnTempRoot() {
	const target = resolve(tempRoot);
	assert.equal(dirname(target), resolve(tmpdir()), `Refusing to remove non-temp path: ${target}`);
	assert.ok(target.split(/[\\/]/).at(-1)?.startsWith("pi-persona-mind-host-qualification-"));
}

function systems(context) {
	return (context.messages ?? []).filter((message) => message.role === "system");
}

function contextText(context) {
	return JSON.stringify(context.messages.filter((message) => message.role === "system" ||
		(message.role === "user" && textOf(message.content).startsWith("[Mind reference data"))));
}

function systemToolNames(context) {
	const names = [];
	for (const message of systems(context)) {
		for (const tool of message.toolsAdded ?? []) {
			if (typeof tool === "string") names.push(tool);
			else if (tool && typeof tool.name === "string") names.push(tool.name);
		}
	}
	return [...new Set(names)];
}

/** Requests and fetch attempts recorded by spawned workers' offline provider. */
async function childEvents(event) {
	if (!existsSync(childReceipts)) return [];
	const rows = (await readFile(childReceipts, "utf8")).split("\n").filter(Boolean).map((line) => JSON.parse(line));
	return rows.filter((row) => row.event === event);
}

function textOf(content) {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.map((part) => (part && typeof part.text === "string" ? part.text : "")).join("");
}

function mustContain(haystack, needle, label) {
	assert.ok(haystack.includes(needle), `${label} did not contain ${JSON.stringify(needle)}`);
}

function mustOmit(haystack, needle, label) {
	assert.ok(!haystack.includes(needle), `${label} unexpectedly contained ${JSON.stringify(needle)}`);
}

function rpcUi(selectCalls, notifications, statuses) {
	const theme = new Proxy({}, { get: () => (...args) => args.at(-1) ?? "" });
	return {
		select: async (title, options) => {
			selectCalls.push({ title, options: [...options] });
			return options.includes(mainRef) ? mainRef : undefined;
		},
		confirm: async () => false,
		input: async () => undefined,
		notify: (message, level) => notifications.push({ message: String(message), level }),
		onTerminalInput: () => () => {},
		setStatus: (key, value) => statuses.push({ key, value: value ?? "" }),
		setWidget: () => {}, setWorkingMessage: () => {}, setWorkingVisible: () => {}, setWorkingIndicator: () => {},
		setHiddenThinkingLabel: () => {}, setFooter: () => {}, setHeader: () => {}, setTitle: () => {},
		custom: async () => undefined, pasteToEditor: () => {}, setEditorText: () => {}, getEditorText: () => "",
		editor: async () => undefined, addAutocompleteProvider: () => {}, setEditorComponent: () => {}, getEditorComponent: () => undefined,
		theme, getAllThemes: () => [], getTheme: () => undefined, setTheme: () => ({ success: true }),
		getToolsExpanded: () => false, setToolsExpanded: () => {},
	};
}

async function scaffold() {
	await mkdir(workspace, { recursive: true });
	await mkdir(personaDir, { recursive: true });
	await mkdir(projectAgentsDir, { recursive: true });
	await mkdir(workerSkillDir, { recursive: true });
	await writeFile(workerSkillPath, workerSkill, "utf8");
	for (const persona of ["alpha", "beta", "magi"]) {
		const extra = persona === "magi"
			? "council:\n  strategy: magi\n  roster: magi\n  params:\n    reflect: false\n"
			: "";
		await writeFile(join(personaDir, `${persona}.md`), `---\nname: ${persona}\nlabel: ${persona}\npersona: true\n${extra}---\nA hermetic ${persona} qualification persona.\n`, "utf8");
	}
	for (const agent of ["melchior", "balthasar", "casper", "mind-worker"]) {
		const toolAllowlist = agent === "mind-worker" ? "" : "tools: read\n";
		await writeFile(join(projectAgentsDir, `${agent}.md`), `---\nname: ${agent}\ndescription: Offline qualification fixture agent\n${toolAllowlist}---\nReturn a concise observation from the supplied task.\n`, "utf8");
	}
	await writeFile(join(projectDir, "teams.yaml"), "magi: [melchior, balthasar, casper]\n", "utf8");
	// The supervisor loader receives additionalExtensionPaths directly. Pi-persona's real in-process
	// child creates its own DefaultResourceLoader, so mirror those paths in this private profile.
	await writeFile(join(agentDir, "settings.json"), JSON.stringify({ extensions: extensionPaths }, null, 2), "utf8");
	// Selection persistence is deliberately disabled: Mind must follow the live controller,
	// including worker inheritance, rather than reading the last globally remembered persona.
	await writeFile(join(agentDir, "persona", "settings.json"), JSON.stringify({ version: 1,
		preferences: { persist: false }, personas: {}, lastPersona: null, selectionRevision: 0 }), "utf8");
	// This probe is loaded by the exact same installed host loader. Its package import must resolve
	// through Pi's own extension loader alias, not this script's Node resolver hook.
	await writeFile(hostProbeEntry, `import { VERSION, getAgentDir } from "@earendil-works/pi-coding-agent";\nexport default function (pi) {\n  globalThis.__piEvents = pi.events;\n  pi.on("session_start", () => {\n    pi.appendEntry("mind-host-identity-probe", { version: VERSION, agentDir: getAgentDir() });\n  });\n}\n`, "utf8");
}

const providerId = "mind-host-qualification";
const modelId = "local";
const mainRef = `${providerId}/${modelId}`;

/** Only the model is scripted: the child engine still spawns the installed Pi CLI with both extensions. */
const childProvider = `import { appendFileSync } from "node:fs";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
const record = (row) => appendFileSync(${JSON.stringify(childReceipts)}, JSON.stringify({ pid: process.pid, child: process.env.PI_PERSONA_CHILD, ...row }) + "\\n");
export default function (pi) {
  globalThis.fetch = async () => { record({ event: "fetch" }); throw new Error("Offline qualification tripwire"); };
  const faux = fauxProvider({ provider: ${JSON.stringify(providerId)}, models: [{ id: ${JSON.stringify(modelId)} }] });
  const stream = (model, context, options) => {
    record({ event: "request", context: { messages: context.messages } });
    faux.appendResponses([fauxAssistantMessage(process.env.MIND_QUALIFICATION_REPLY)]);
    return faux.provider.streamSimple(model, context, options);
  };
  pi.registerProvider({ ...faux.provider, stream, streamSimple: stream });
}
`;

registerHooks({
	resolve(specifier, context, nextResolve) {
		for (const name of PACKAGE_NAMES) {
			const bare = `@earendil-works/${name}`;
			if (specifier !== bare && !specifier.startsWith(`${bare}/`)) continue;
			// Resolve the current host's real ESM exports, including hoisted dependencies.
			// A nested node_modules layout is not part of Pi's installation contract.
			return nextResolve(specifier, { ...context, parentURL: hostEntryURL });
		}
		return nextResolve(specifier, context);
	},
});

const report = {
	status: "FAIL",
	host: hostPackage.name,
	version: hostPackage.version,
	parentExtension: parentEntry ?? null,
};

try {
	await scaffold();
	process.env.PI_AGENT_DIR = unusedAliasDir;
	process.env.PI_CODING_AGENT_DIR = agentDir;

	fetchBefore = globalThis.fetch;
	globalThis.fetch = async () => {
		fetchRequests++;
		throw new Error("Offline qualification tripwire: outbound fetch is disabled.");
	};

	const host = await import(hostEntryURL);
	const faux = await import("@earendil-works/pi-ai/providers/faux");
	assert.equal(host.VERSION, MIN_PI_VERSION);

	const settingsManager = host.SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } });
	const resourceLoader = new host.DefaultResourceLoader({
		cwd: workspace,
		agentDir,
		settingsManager,
		additionalExtensionPaths: loaderExtensionPaths,
		noContextFiles: true,
		noSkills: true,
		noPromptTemplates: true,
		noThemes: true,
	});
	await resourceLoader.reload();
	const extensionState = resourceLoader.getExtensions();
	assert.deepEqual(extensionState.errors, [], "Installed Pi's real loader must load Mind and optional parent extension cleanly");
	assert.equal(extensionState.extensions.length, loaderExtensionPaths.length, "Unexpected duplicate/missing extension load");

	const credentials = new Map();
	const credentialStore = {
		async read(id) { return credentials.get(id); },
		async list() { return [...credentials].map(([providerId, value]) => ({ providerId, type: value.type })); },
		async modify(id, update) {
			const next = await update(credentials.get(id));
			if (next !== undefined) credentials.set(id, next);
			return next;
		},
		async delete(id) { credentials.delete(id); },
	};
	const runtime = await host.ModelRuntime.create({
		credentials: credentialStore,
		modelsPath: null,
		refreshOnCreate: false,
		allowModelNetwork: false,
	});
	const fauxModel = faux.fauxProvider({ provider: providerId, models: [{ id: modelId, name: "Mind qualification local faux" }] });
	runtime.registerNativeProvider(fauxModel.provider);
	await runtime.setRuntimeApiKey(providerId, "synthetic-qualification-key-never-transmitted");
	assert.ok(runtime.getModel(providerId, modelId), "Faux model failed to register with the real Pi runtime");

	const selectCalls = [];
	const notifications = [];
	const statuses = [];
	const sessionManager = host.SessionManager.inMemory(workspace);
	const { session: createdSession } = await host.createAgentSession({
		cwd: workspace,
		agentDir,
		resourceLoader,
		settingsManager,
		modelRuntime: runtime,
		model: runtime.getModel(providerId, modelId),
		sessionManager,
	});
	session = createdSession;
	await session.bindExtensions({ mode: "rpc", uiContext: rpcUi(selectCalls, notifications, statuses) });
	const identityProbe = sessionManager.getEntries().find((entry) => entry.type === "custom" && entry.customType === "mind-host-identity-probe");
	assert.ok(identityProbe, "The installed host loader did not execute the identity probe extension");
	const identityProbeJson = JSON.stringify(identityProbe).replaceAll("\\\\", "/");
	mustContain(identityProbeJson, `"version":${JSON.stringify(MIN_PI_VERSION)}`, "installed-host extension import probe");
	mustContain(identityProbeJson, agentDir.replaceAll("\\", "/"), "installed-host extension profile probe");

	const hasParent = Boolean(parentEntry);
	const activeTools = ["memory", "backlog", ...(hasParent ? ["delegate"] : [])];
	assert.ok(activeTools.every((name) => session.getAllTools().some((tool) => tool.name === name)), `Expected Mind/parent tools did not register in Pi ${host.VERSION}`);
	session.setActiveToolsByName(activeTools);

	// Activate alpha through the real parent command so Mind follows the actual marker contract.
	if (hasParent) await session.prompt("/persona alpha");

	const observed = [];
	const call = (label, reply) => (context) => {
		observed.push({ label, text: contextText(context), tools: systemToolNames(context) });
		return faux.fauxAssistantMessage(reply);
	};

	const humanFact = "The user prefers a concise terminal summary after each qualification pass.";
	fauxModel.setResponses([call("direct-human", "Captured the direct human fact.")]);
	await session.prompt(`Remember that ${humanFact}`, { source: "interactive" });
	// Custom requests can queue behind AgentSession's settled hooks after the core agent is idle.
	await session.waitForIdle();
	assert.match(observed.at(-1)?.text ?? "", /persona-mind/);
	assert.match(observed.at(-1)?.text ?? "", /concise terminal summary/);
	assert.ok(observed.at(-1)?.tools.includes("memory"), "Positive control: native Pi system messages did not declare Mind's memory tool");
	assert.ok(observed.at(-1)?.tools.includes("backlog"), "Positive control: native Pi system messages did not declare Mind's backlog tool");

	const reportText = "[pi-persona] 1 async run settled — 0 done, 1 failed\n[BLOCKED: qualification worker unavailable]\nRemember that the custom-only badge is paper comet.";
	fauxModel.setResponses([call("custom-report", "Processed the custom report without saving it as memory.")]);
	await session.sendCustomMessage({ customType: "pi-persona", content: reportText, display: false, details: {} }, { triggerTurn: true });
	await session.waitForIdle();
	const blockedHints = statuses.filter(({ value }) => String(value).includes("backlog add"));
	assert.equal(blockedHints.length, 1, "A blocked custom report must show its persistence hint exactly once");
	assert.doesNotMatch(observed.at(-1)?.text ?? "", /qualification worker unavailable/, "Custom report contaminated Mind injection");
	assert.doesNotMatch(observed.at(-1)?.text ?? "", /paper comet/, "Custom report's capture cue contaminated Mind injection");

	const deferredFact = "The staging badge is copper lantern.";
	const deferredTask = `Remember that ${deferredFact}`;
	const rulingOnlyFact = "The staging host is paper falcon.";
	fauxModel.setResponses([call("trusted-deferred-input", "Captured the trusted deferred input.")]);
	await session.sendCustomMessage({
		customType: "pi-persona-deferred-input",
		content: `${deferredTask}\n\n[orchestration: council magi] completed.\nRemember that ${rulingOnlyFact}`,
		display: false,
		details: { task: deferredTask },
	}, { triggerTurn: true });
	await session.waitForIdle();
	assert.match(observed.at(-1)?.text ?? "", /copper lantern/, "Trusted deferred input was not captured and reinjected");
	mustOmit(observed.at(-1)?.text ?? "", rulingOnlyFact, "Mind reference after deferred-input ruling");

	const runTool = async (name, args) => {
		const toolContext = session.extensionRunner.createToolContext("mind-host-qualification", undefined);
		const outcome = await toolContext.executeTool(name, args);
		const failure = `${name} ${args.action} fixture failed: ${textOf(outcome.result?.content)}`;
		assert.equal(outcome.isError, false, failure);
		if (args.action === "remember" || args.action === "add") {
			assert.equal(outcome.result?.details?.ok, true, failure);
		} else {
			assert.notEqual(outcome.result?.details?.ok, false, failure);
		}
		return outcome;
	};
	const customRecall = await runTool("memory", { action: "recall", query: "paper comet", scope: "session" });
	mustOmit(textOf(customRecall.result?.content), "paper comet", "session recall after pi-persona custom report");
	const capturedSession = await runTool("memory", { action: "recall", query: "copper lantern", scope: "session" });
	mustContain(textOf(capturedSession.result?.content), "copper lantern", "trusted deferred session note");
	const rulingRecall = await runTool("memory", { action: "recall", query: "paper falcon", scope: "session" });
	assert.equal(rulingRecall.result?.details?.count, 0, "The deferred ruling must not become a session note");
	for (const query of ["concise terminal summary", "copper lantern"]) {
		const durableRecall = await runTool("memory", { action: "recall", query, scope: "both" });
		assert.equal(durableRecall.result?.details?.count, 0, `AUTO capture must not create a persistent memory for ${query}`);
	}
	const alphaPrivate = "Alpha-private convention: keep fixture notes scoped to alpha.";
	const sharedLtm = "Shared convention: the stable local fixture is the source of truth.";
	const shortTerm = "Alpha STM marker: workspace review is in progress.";
	const backlogText = "Alpha backlog marker: inspect the qualification fixture once.";
	await runTool("memory", { action: "remember", term: "long", scope: "persona", kind: "convention", text: alphaPrivate });
	let sharedId = (await runTool("memory", { action: "remember", term: "long", kind: "convention", text: sharedLtm, scope: "shared" })).result.details.id;
	await runTool("memory", { action: "remember", term: "short", kind: "note", text: shortTerm });
	await runTool("backlog", { action: "add", text: backlogText, dueInSeconds: 0.01 });

	const callsBeforeWake = fauxModel.state.callCount;
	const wakeDeadline = Date.now() + 4_000;
	let wakeEntries = [];
	while (Date.now() < wakeDeadline) {
		wakeEntries = sessionManager.getEntries().filter((entry) => entry.type === "custom" && entry.customType === "pi-persona-mind-wake");
		if (wakeEntries.length) break;
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
	assert.equal(wakeEntries.length, 1, "An overdue backlog item should produce one display-only wake entry");
	assert.match(JSON.stringify(wakeEntries[0]), /qualification fixture once/);
	await new Promise((resolve) => setTimeout(resolve, 150));
	wakeEntries = sessionManager.getEntries().filter((entry) => entry.type === "custom" && entry.customType === "pi-persona-mind-wake");
	assert.equal(wakeEntries.length, 1, "The overdue backlog card must be displayed once, not duplicated");
	assert.equal(fauxModel.state.callCount, callsBeforeWake, "A backlog display card must not trigger another model request");
	const memoryChecks = await qualifyMemory(session);
	assert.equal(fauxModel.state.callCount, callsBeforeWake, "Session notes and optimization add no model requests");

	if (hasParent) {
		const personaSettingsPath = join(agentDir, "persona", "settings.json");
		const settingsBeforePicker = JSON.parse(await readFile(personaSettingsPath, "utf8"));
		const selectionBeforePicker = {
			lastPersona: settingsBeforePicker.lastPersona,
			selectionRevision: settingsBeforePicker.selectionRevision ?? 0,
		};
		const requestsBeforePicker = fauxModel.state.callCount;
		await session.prompt("/persona models magi");
		assert.equal(fauxModel.state.callCount, requestsBeforePicker, "The real model picker must not issue a model request");
		assert.equal(selectCalls.length, 3, `Expected 3 RPC selections for the MAGI cores; got ${selectCalls.length}`);
		assert.ok(selectCalls.every(({ options }) => options.includes(mainRef)), "The local faux model was not offered in every picker");
		const settingsAfterPicker = JSON.parse(await readFile(personaSettingsPath, "utf8"));
		assert.equal(settingsAfterPicker.lastPersona, null, "Memory scope must not require persisting a live selection");
		assert.deepEqual({
			lastPersona: settingsAfterPicker.lastPersona,
			selectionRevision: settingsAfterPicker.selectionRevision ?? 0,
		}, selectionBeforePicker, "Model assignment changed the active persona/Mind selection revision");
		const assignments = settingsAfterPicker.personas;
		assert.deepEqual(assignments.alpha?.models, { melchior: mainRef, balthasar: mainRef, casper: mainRef }, "MAGI model assignments were not stored under the active caller");
		assert.equal(assignments.magi, undefined, "The borrowed MAGI profile was modified instead of the active caller");
		const afterPickerRecall = await runTool("memory", { action: "recall", query: "Alpha-private convention", scope: "long" });
		mustContain(textOf(afterPickerRecall.result?.content), alphaPrivate, "active memory scope after MAGI model refresh");
		const callsBeforeSettingsReport = fauxModel.state.callCount;
		const notificationOffset = notifications.length;
		await session.prompt("/persona-settings show");
		assert.equal(fauxModel.state.callCount, callsBeforeSettingsReport, "The unified settings report must not issue a model request");
		const settingsReport = notifications.slice(notificationOffset).map(({ message }) => message).join("\n");
		mustContain(settingsReport, "mindCapture: active=auto", "unified settings report Mind capture contribution");
		mustContain(settingsReport, "mindNudge: active=On", "unified settings report Mind nudge contribution");
	}

	if (hasParent) {
		await session.prompt("/persona beta");
		fauxModel.setResponses([call("beta-isolation", "Shared long-term memory remains available.")]);
		await session.prompt("Check the current persona conventions.", { source: "interactive" });
		await session.waitForIdle();
		assert.equal(observed.at(-1)?.label, "beta-isolation", "The provider did not receive the beta request");
		const betaPrompt = observed.at(-1)?.text ?? "";
		mustContain(betaPrompt, "persona-mind", "beta native prompt");
		mustContain(betaPrompt, "Shared convention: the stable local fixture", "beta native prompt");
		mustOmit(betaPrompt, "Alpha-private convention", "beta native prompt");
		mustContain(betaPrompt, "copper lantern", "the newest active branch note survives the persona switch");

		// Visibility is not relevance: ask for the two controls without supplying their values.
		fauxModel.setResponses([call("beta-relevant", "Checked the workspace and session references.")]);
		await session.prompt("What is the workspace review status and staging badge?", { source: "interactive" });
		await session.waitForIdle();
		assert.equal(observed.at(-1)?.label, "beta-relevant");
		const relevant = observed.at(-1)?.text ?? "";
		mustContain(relevant, "Alpha STM marker", "beta native prompt (project-scoped STM positive control)");
		mustContain(relevant, "copper lantern", "beta native prompt (native active-branch session note survives persona switch)");
		mustOmit(relevant, "Alpha-private convention", "beta cannot retrieve the previous owner's private memory");

		// Switch back to alpha for the in-process child. The actual child loader reads the same
		// isolated settings.json, and the dedicated leg marker should make Mind inject only LTM.
		await session.prompt("/persona alpha");
		// Interactive delegation is always background in current pi-persona. Qualify the joined
		// headless contract in a fresh native session, rather than passing a removed sync flag or
		// pretending an RPC session loses its UI when rebound to print mode.
		const openHeadless = async () => {
			await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
			await session.abort();
			await session.agent.waitForIdle();
			session.dispose();
			session = undefined;
			const headlessLoader = new host.DefaultResourceLoader({
				cwd: workspace, agentDir, settingsManager, additionalExtensionPaths: loaderExtensionPaths,
				noContextFiles: true, noSkills: true, noPromptTemplates: true, noThemes: true,
			});
			await headlessLoader.reload();
			assert.deepEqual(headlessLoader.getExtensions().errors, []);
			const headless = await host.createAgentSession({ cwd: workspace, agentDir, resourceLoader: headlessLoader,
				settingsManager, modelRuntime: runtime, model: runtime.getModel(providerId, modelId),
				sessionManager: host.SessionManager.create(workspace, join(tempRoot, "sessions")) });
			session = headless.session;
			await session.bindExtensions({ mode: "print" });
			await session.prompt("/persona alpha");
			session.setActiveToolsByName(activeTools);
		};
		await openHeadless();
		let engine = "inproc";
		const sessionFact = "The headless supervisor alone sees the sandstone badge.";
		fauxModel.setResponses([faux.fauxAssistantMessage("Recorded the session note.")]);
		await session.prompt(`Remember that ${sessionFact}`, { source: "interactive" });
		const delegateTurn = async (label, args, workerReply) => {
			const toolCallId = `mind-host-delegate-${label}`;
			const before = fauxModel.state.callCount;
			const childBefore = (await childEvents("request")).length;
			const spawned = engine === "child";
			if (spawned) process.env.MIND_QUALIFICATION_REPLY = workerReply ?? "A refused worker must not reach its model.";
			let supervisorContext;
			let workerContext;
			fauxModel.setResponses([
				(context) => {
					supervisorContext = contextText(context);
					return faux.fauxAssistantMessage(faux.fauxToolCall("delegate", args, { id: toolCallId }), { stopReason: "toolUse" });
				},
				...(workerReply && !spawned ? [(context) => {
					workerContext = context;
					return faux.fauxAssistantMessage(workerReply);
				}] : []),
				faux.fauxAssistantMessage("Acknowledged."),
			]);
			await session.prompt(`Run the ${label} fixture check.`, { source: "interactive" });
			const result = session.sessionManager.getBranch()
				.map((entry) => entry.type === "message" ? entry.message : undefined)
				.find((message) => message?.role === "toolResult" && message.toolCallId === toolCallId);
			assert.ok(result, `Missing native delegate result for ${label}`);
			const output = textOf(result.content);
			assert.equal(result.isError, !workerReply, `${label} delegate result: ${output}`);
			assert.equal(fauxModel.state.callCount, before + (workerReply && !spawned ? 3 : 2), `${label} provider request count`);
			const childRequests = (await childEvents("request")).slice(childBefore);
			assert.equal(childRequests.length, workerReply && spawned ? 1 : 0, `${label} spawned worker request count`);
			if (childRequests.length) {
				assert.equal(childRequests[0].child, "1");
				assert.notEqual(childRequests[0].pid, process.pid, `${label} must run in a separate Pi process`);
				workerContext = childRequests[0].context;
			}
			return { result, output, supervisorContext, workerContext };
		};
		const assertWorkerPrompt = (context, label) => {
			assert.ok(context, `Missing native worker provider context for ${label}`);
			const text = contextText(context);
			const skillSection = systems(context).map((message) => message.sections?.skills ?? "").join("\n");
			mustContain(skillSection, workerSkillBody, `${label} native skill section`);
			assert.equal(text.split(workerSkillBody).length - 1, 1, `${label} selected skill body count`);
			for (const expected of ["<persona-mind", alphaPrivate, sharedLtm]) mustContain(text, expected, `${label} lean prompt`);
			for (const omitted of [shortTerm, backlogText, sessionFact]) mustOmit(text, omitted, `${label} lean prompt`);
			// The child engine's cross-process broker adds its own supervisor channel to the grant.
			assert.deepEqual(systemToolNames(context).sort(), engine === "child" ? ["contact_supervisor", "read"] : ["read"], `${label} worker tool grant`);
		};
		// A refusal names the changed group only: no other group, private path or stored text.
		const assertRefused = ({ result, output }, group, privateTexts, label) => {
			assert.equal(output.match(/Worker session contract changed: ([^\n]*)/)?.[1]?.trim(), group, `${label} refusal reason: ${output}`);
			const everything = `${output}\n${JSON.stringify(result)}`.replaceAll("\\", "/").replace(/\/+/g, "/").toLowerCase();
			for (const text of [tempRoot.replaceAll("\\", "/"), "persona-mind", ...privateTexts]) mustOmit(everything, text.toLowerCase(), `${label} refusal`);
		};
		const runIdOf = ({ result }) => result.details?.settledRuns?.[0]?.id;
		const qualifyWorkerMemory = async () => {
			const opening = "Finish the cobalt manifest migration before the winter audit.";
			const hiddenTail = "Tail marker: walnut lattice.";
			const objective = `${opening} ${"Compare every archived ledger page with its source. ".repeat(16)}${hiddenTail}`;
			const objectiveId = (await runTool("memory", { action: "remember", term: "long", scope: "persona", kind: "objective", text: objective })).result.details.id;
			const start = await delegateTurn(`${engine}-memory-start`, {
				agent: "mind-worker", task: "Report how the Alpha-private convention applies.", skills: [workerSkillName], tools: ["read"], thinking: "low",
			}, "Memory baseline observed.");
			assertWorkerPrompt(start.workerContext, `${engine} memory start`);
			const memoryBlock = (context) => contextText(context).match(/<persona-mind persona=.*?<\/persona-mind>/)?.[0] ?? "";
			const block = memoryBlock(start.workerContext);
			const row = block.split("\\n").find((line) => line.startsWith(`- ${opening}`)) ?? "";
			assert.match(row, /… \[excerpt\] \(recorded \d{4}-\d{2}-\d{2}; not a current task assignment\)$/, `${engine} worker objective row`);
			mustOmit(contextText(start.workerContext), hiddenTail, `${engine} worker objective excerpt`);
			assert.doesNotMatch(block, /memory recall|recall\/read|backlog list/, `${engine} worker must not be pointed at a tool it lacks`);
			// Positive control: the supervisor reads the same cut row with its tool hint.
			assert.match(start.supervisorContext, /… \[excerpt; use memory recall\/read\] \(recorded \d{4}-\d{2}-\d{2}; not a current task assignment\)/);

			const unchanged = await delegateTurn(`${engine}-memory-unchanged`, { resume: runIdOf(start), task: "Name the gauge again." }, "Unchanged memory observed.");
			assertWorkerPrompt(unchanged.workerContext, `${engine} unchanged resume`);
			assert.equal(memoryBlock(unchanged.workerContext), block, `${engine} unchanged resume must keep the memory bytes`);

			const changedShared = "Shared convention: the rotating remote fixture is the source of truth.";
			const replaceShared = async (text) => {
				sharedId = (await runTool("memory", { action: "remember", term: "long", scope: "shared", kind: "convention", text, supersedes: sharedId })).result.details.id;
			};
			await replaceShared(changedShared);
			const refusedTask = "Confirm the shared source of truth.";
			const refused = await delegateTurn(`${engine}-shared-changed`, { resume: runIdOf(unchanged), task: refusedTask });
			mustContain(refused.supervisorContext, changedShared, `${engine} supervisor after the shared change`);
			assertRefused(refused, "prompt configuration", [opening, "archived ledger page", hiddenTail, changedShared, sharedLtm, alphaPrivate], `${engine} shared change`);

			await replaceShared(sharedLtm);
			const recovered = await delegateTurn(`${engine}-shared-restored`, { resume: runIdOf(unchanged), task: "Check the restored convention." }, "Restored memory observed.");
			assertWorkerPrompt(recovered.workerContext, `${engine} restored resume`);
			assert.equal(memoryBlock(recovered.workerContext), block, `${engine} restoration must return the saved memory bytes`);
			const transcript = JSON.stringify(recovered.workerContext.messages);
			for (const kept of ["Memory baseline observed.", "Unchanged memory observed."]) mustContain(transcript, kept, `${engine} restored conversation`);
			for (const absent of [changedShared, refusedTask]) mustOmit(transcript, absent, `${engine} restored conversation`);
			await runTool("memory", { action: "forget", scope: "persona", id: objectiveId });
		};
		const firstTask = "Report how the Alpha-private convention applies to these fixture notes.";
		const firstReply = "The first worker observation is verified.";
		const first = await delegateTurn("initial", {
			agent: "mind-worker", task: firstTask, skills: [workerSkillName], tools: ["read"], thinking: "low",
		}, firstReply);
		mustContain(first.supervisorContext, sessionFact, "headless supervisor session notes");
		assertWorkerPrompt(first.workerContext, "initial");
		mustContain(first.output, firstReply, "initial delegate result");
		const initialRunId = first.result.details?.settledRuns?.[0]?.id;
		assert.ok(initialRunId, "Initial delegate result did not identify its saved worker");

		await writeFile(workerSkillPath, workerSkill.replace(workerSkillBody, "Use the scarlet gauge when reviewing a qualification fixture."), "utf8");
		const changedSkill = await delegateTurn("changed-skill", { resume: initialRunId, task: "Check the updated fixture instructions." });
		assertRefused(changedSkill, "selected skill instructions", ["scarlet gauge", alphaPrivate, sharedLtm], "changed skill");
		await writeFile(workerSkillPath, workerSkill, "utf8");

		const resumedTask = "Check the shared convention about the stable local fixture.";
		const resumedReply = "The follow-up worker observation is verified.";
		const resumed = await delegateTurn("resumed", { resume: initialRunId, task: resumedTask }, resumedReply);
		assertWorkerPrompt(resumed.workerContext, "resumed");
		mustContain(resumed.output, resumedReply, "resumed delegate result");
		const workerHistory = resumed.workerContext.messages.filter((message) => message.role !== "system");
		for (const expected of [firstTask, firstReply, resumedTask]) mustContain(JSON.stringify(workerHistory), expected, "resumed worker conversation");
		const resumedRunId = resumed.result.details?.settledRuns?.[0]?.id;
		assert.ok(resumedRunId && resumedRunId !== initialRunId, "The follow-up did not settle as a new worker run");

		const changedObjective = "Review the copper gauge before closing qualification.";
		const savedObjective = await runTool("memory", { action: "remember", term: "long", scope: "persona", kind: "objective", text: changedObjective });
		assert.equal(savedObjective.result?.details?.ok, true, "The updated objective must be stored before the resume attempt");
		const changedMemory = await delegateTurn("changed-memory", { resume: resumedRunId, task: "Confirm the status of the original fixture." });
		mustContain(changedMemory.supervisorContext, changedObjective, "supervisor prompt after objective update");
		assertRefused(changedMemory, "prompt configuration", [changedObjective, alphaPrivate, sharedLtm], "changed memory");

		// The refused attempt did not earn a new turn. Restore only our own fixture
		// memory and prove the prior successful run ID is still usable end to end.
		const removed = await runTool("memory", { action: "forget", scope: "persona", id: savedObjective.result.details.id });
		assert.equal(removed.result?.details?.ok, true);
		const restored = await delegateTurn("memory-restored", { resume: resumedRunId, task: "Verify the original convention again." }, "Original convention restored.");
		assertWorkerPrompt(restored.workerContext, "memory-restored");
		mustOmit(restored.supervisorContext, changedObjective, "supervisor reference after removal");
		const history = JSON.stringify(restored.workerContext.messages);
		for (const expected of [firstTask, firstReply, resumedTask, resumedReply]) mustContain(history, expected, "recovered worker conversation");
		for (const absent of [changedObjective, "Check the updated fixture instructions.", "Confirm the status of the original fixture."]) {
			mustOmit(history, absent, "a rejected first start must not remain in the worker transcript");
		}

		await qualifyWorkerMemory();

		// The Mind review worker is built without a memory owner: a loaded Mind stays inactive inside it.
		let reviewContext;
		fauxModel.setResponses([(context) => {
			reviewContext = context;
			return faux.fauxAssistantMessage('{"operations":[]}');
		}]);
		let admission;
		globalThis.__piEvents.emit("pi-persona:mind-worker:v1", {
			version: 1, sessionId: session.sessionManager.getSessionId(), persona: "alpha",
			task: 'Review these records and return JSON {"operations":[]}: [{"id":"x1","text":"zebra note"}]',
			respond: (value) => { admission = value; },
		});
		assert.equal(admission?.ok, true, `Mind review worker was not admitted: ${admission?.reason}`);
		const reviewResult = await admission.completion;
		assert.equal(reviewResult.status, "done", `Mind review worker did not settle: ${reviewResult.error}`);
		assert.ok(reviewContext, "Missing Mind review worker provider context");
		assert.ok(systems(reviewContext).length > 0, "Mind review worker request carried no system prompt");
		mustOmit(JSON.stringify(systems(reviewContext)), "<persona-mind", "Mind review worker system prompt");

		// Same checks through spawned workers. Persona re-invokes argv[1], which in a real session is
		// the Pi CLI; this script embeds the SDK, so name the installed CLI there explicitly.
		await writeFile(childProviderEntry, childProvider, "utf8");
		await writeFile(join(agentDir, "settings.json"), JSON.stringify({ extensions: [...extensionPaths, childProviderEntry] }, null, 2), "utf8");
		process.argv[1] = join(hostRoot, hostPackage.bin.pi);
		process.env.PI_PERSONA_ENGINE = engine = "child";
		await openHeadless();
		// Pi runs a tool outside a request only after an assistant message exists to own the call.
		fauxModel.setResponses([faux.fauxAssistantMessage("Ready.")]);
		await session.prompt("Prepare the spawned worker checks.", { source: "interactive" });
		await qualifyWorkerMemory();
		assert.equal((await childEvents("request")).length, 3, "Only the three accepted spawned turns reach a model");
		assert.equal((await childEvents("fetch")).length, 0, "Spawned worker fetch tripwire fired");
	}

	assert.equal(existsSync(unusedAliasDir), false, "Persona and Mind must keep writes in the selected Pi profile");
	assert.equal(fetchRequests, 0, "Outbound fetch tripwire fired");
	report.status = "PASS";
	report.checks = {
		installedPiLoader: true,
		installedExtensionApiVersion: host.VERSION,
		nativeProfileWithConflictingAlias: true,
		directHumanMemoryInjected: true,
		customReportNoContamination: true,
		blockedHintOccurrences: blockedHints.length,
		trustedDeferredInputInjected: true,
		deferredRulingNotCaptured: true,
		mainNativeMemoryAndBacklogTools: true,
		dueBacklogEntries: wakeEntries.length,
		backlogWakeExtraRequests: 0,
		...memoryChecks,
		...(hasParent ? {
			magiPickerSelections: selectCalls.length,
			magiScopeUnchanged: true,
			mindSettingsContributor: true,
			alphaBetaIsolationAndSharedLtm: true,
			selectiveWorkingAndBranchContext: true,
			liveOwnerWithPersistenceOff: true,
			delegatedLeanMind: true,
			reviewWorkerHasNoMemoryBlock: true,
			delegatedSelectedSkillBody: true,
			delegatedSavedWorkerContinuation: true,
			changedSkillAndMemoryRefusedBeforeWorkerRequest: true,
			resumedAfterMemoryRestored: true,
			workerMemoryContractEngines: ["inproc", "child"],
			workerMindWriteTools: false,
		} : {}),
	};
	report.requests = { faux: fauxModel.state.callCount, spawnedWorkers: (await childEvents("request")).length, fetch: fetchRequests };
	process.stdout.write(`${JSON.stringify(report)}\n`);
} catch (error) {
	process.stderr.write(`${JSON.stringify({ ...report, status: "FAIL", error: error instanceof Error ? error.message : String(error) })}\n`);
	if (error instanceof Error && error.stack) process.stderr.write(`${error.stack}\n`);
	process.exitCode = 1;
} finally {
	if (session) {
		try { await session.extensionRunner?.emit({ type: "session_shutdown", reason: "quit" }); }
		catch (error) { teardownError ??= error; }
		try { await session.abort(); await session.agent.waitForIdle(); }
		catch (error) { teardownError ??= error; }
		try { session.dispose(); }
		catch (error) { teardownError ??= error; }
	}
	if (fetchBefore) globalThis.fetch = fetchBefore;
	process.argv[1] = savedArgv1;
	try {
		assertOwnTempRoot();
		await rm(tempRoot, { recursive: true, force: true });
	} catch (error) { teardownError ??= error; }
	restoreEnvironment();
	if (teardownError) {
		process.stderr.write(`Qualification teardown warning: ${teardownError instanceof Error ? teardownError.message : String(teardownError)}\n`);
		process.exitCode = 1;
	}
}
