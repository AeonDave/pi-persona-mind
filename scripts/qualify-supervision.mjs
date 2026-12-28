/** Exercise both real extensions through isolated Pi RPC sessions. No live provider or operator profile.
 * node --import tsx --import ./test/setup/hermetic-env.ts scripts/qualify-supervision.mjs <absolute-persona-entry> [absolute-mind-entry]
 */
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { contentText, fauxAssistantMessage, fauxProvider, fauxToolCall, getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, VERSION } from "@earendil-works/pi-coding-agent";
import { MIN_PI_VERSION } from "../src/core/host-compat.ts";

const parent = process.argv[2], mind = process.argv[3] ?? fileURLToPath(new URL("../src/index.ts", import.meta.url));
assert.ok(parent && isAbsolute(parent) && isAbsolute(mind), "Pass the absolute paths of the trusted extensions.");
assert.equal(VERSION, MIN_PI_VERSION);
const tool = (name, args) => fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
const done = fauxAssistantMessage("Checked.");
const memoryNames = ["backlog", "memory"];
let fetches = 0;
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => { fetches++; throw new Error("Offline qualification"); };

async function check(mindFirst, policy) {
	const root = await mkdtemp(join(tmpdir(), "mind-supervision-"));
	const agentDir = join(root, "profile"), cwd = join(root, "workspace"), definitions = join(agentDir, "persona", "agents");
	const previous = { ...process.env };
	let runtime, session;
	const worker = Promise.withResolvers();
	try {
		for (const key of Object.keys(process.env)) if (/^PI_PERSONA_/i.test(key)) delete process.env[key];
		process.env.HOME = process.env.USERPROFILE = root;
		process.env.PI_CODING_AGENT_DIR = process.env.PI_AGENT_DIR = agentDir;
		process.env.PI_PERSONA_DEFAULT = "restricted";
		process.env.PI_PERSONA_PERSIST = "off";
		process.env.PI_OFFLINE = "1";
		await mkdir(definitions, { recursive: true });
		await mkdir(join(cwd, ".git"), { recursive: true });
		await writeFile(join(cwd, "record.txt"), "A verified local record.");
		const grants = policy === "allow" ? "allow: [read]" : "deny: [memory, backlog]";
		await writeFile(join(definitions, "restricted.md"), `---\nname: restricted\npersona: true\ntools:\n  ${grants}\n---\nUse the record only.`);
		await writeFile(join(definitions, "observer.md"), "---\nname: observer\nmodel: mind-child/local\n---\nCheck the fixture.");
		await writeFile(join(definitions, "desk.md"), "---\nname: desk\npersona: true\n---\nReconcile bookings.");
		const settingsManager = SettingsManager.inMemory({ cacheWarming: "off", retry: { enabled: false }, compaction: { enabled: false } });
		const paths = mindFirst ? [mind, parent] : [parent, mind];
		const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager, noSkills: true, noThemes: true,
			noContextFiles: true, noPromptTemplates: true, additionalExtensionPaths: paths });
		await loader.reload();
		assert.deepEqual(loader.getExtensions().errors, []);
		runtime = await ModelRuntime.create({ authPath: join(agentDir, "offline.json"), modelsPath: null,
			modelsStorePath: join(agentDir, "models.json"), refreshOnCreate: false, allowModelNetwork: false });
		const scripted = fauxProvider({ provider: "mind-supervision", models: [{ id: "local" }] });
		const child = fauxProvider({ provider: "mind-child", models: [{ id: "local" }] });
		runtime.registerNativeProvider(child.provider);
		await runtime.setRuntimeApiKey(child.provider.id, "offline");
		runtime.registerNativeProvider(scripted.provider);
		await runtime.setRuntimeApiKey(scripted.provider.id, "offline");
		({ session } = await createAgentSession({ cwd, agentDir, settingsManager, resourceLoader: loader,
			modelRuntime: runtime, model: scripted.getModel(), sessionManager: SessionManager.create(cwd, join(root, "sessions")),
			tools: ["read", "memory", "backlog", "target_continue", "delegate"] }));
		const events = new EventEmitter(), requests = [], errors = [], notices = [], failures = [];
		session.subscribe(e => { if (e.type === "agent_settled") events.emit("idle"); });
		await session.bindExtensions({ mode: "rpc", uiContext: {
			notify: text => notices.push(text), setStatus() {}, setWidget() {}, theme: { fg: (_, text) => text },
		}, onError: e => errors.push(e.error) });
		const dispatch = async (prompt, responses, onFirstIdle) => {
			requests.length = 0;
			scripted.setResponses(responses.map(response => ctx => {
				const text = ctx.messages.filter(m => m.role === "user").map(m => contentText(m.content));
				const refs = text.filter(line => line.startsWith("[Mind reference data"));
				requests.push({ refs, text, system: getCurrentSystemPrompt(ctx.messages),
					tools: getCurrentTools(ctx.messages).map(t => t.name).sort() });
				return response;
			}));
			const idle = () => once(events, "idle", { signal: AbortSignal.timeout(15_000) });
			await Promise.all([idle(), session.prompt(prompt, { source: "interactive" })]);
			if (onFirstIdle) {
				const completion = idle();
				onFirstIdle();
				await completion;
			}
			await session.waitForIdle();
			assert.deepEqual(errors, []);
			assert.equal(requests.length, responses.length, "unexpected model dispatch count");
		};
		const run = (prompt, ...responses) => dispatch(prompt, responses);
		const checkRestricted = async label => {
			await run("Check the record.", tool("memory", { action: "recall" }), tool("backlog", { action: "list" }), done);
			for (const req of requests) {
				assert.match(req.system, /Use the record only/);
				assert.ok(req.tools.includes("read"));
				assert.ok(!req.tools.includes("target_continue"));
			}
			const recent = session.messages.filter(m => m.role === "toolResult").slice(-2);
			assert.deepEqual(recent.map(m => [m.toolName, m.isError]), [["memory", true], ["backlog", true]]);
			if (requests.some(r => r.tools.some(n => memoryNames.includes(n)))) failures.push(label + ": forbidden tool declared");
			if (requests.some(r => r.system.includes("AUTO saves") || r.text.some(t => t.includes("memory and backlog were empty")))) failures.push(label + ": forbidden tool instructions");
		};
		await checkRestricted("startup");
		await session.reload();
		await checkRestricted("reload");
		await run("Remember that the saffron ledger uses amber labels.", done);
		const restricted = requests[0].text.join("\n");
		assert.match(restricted, /<session-notes>[\s\S]*saffron ledger/i, "AUTO capture is separate from permission to call tools");
		assert.match(restricted, /No durable save/);
		assert.doesNotMatch(restricted, /use memory read|use memory remember|use memory recall|use backlog list/);
		await session.prompt("/persona off");
		await run("Check settings.", done);
		assert.deepEqual(requests[0].tools, [...memoryNames, "delegate", "read"].sort());
		assert.doesNotMatch(requests[0].system, /<persona>/);
		const call = async args => {
			const ctx = session.extensionRunner.createToolContext("scope-check", undefined);
			const outcome = await ctx.executeTool("memory", args);
			assert.equal(outcome.isError, false);
			return outcome.result.details;
		};
		const remember = (text, scope = "persona") => call({ action: "remember", term: "long", scope, kind: "convention", text });
		const branchNotes = () => call({ action: "recall", scope: "session" });
		const originalNotes = await branchNotes();
		assert.equal(originalNotes.count, 1, "only the direct human request was captured");
		await remember("Neutral profile: OBSIDIAN-315.");
		const saved = await remember("Current project marker: MULBERRY-870.", "project");
		await session.prompt("/persona desk");
		await remember("Desk profile: QUARTZ-508.");
		const objective = "Remember that TARGET-583 is a fixture. Reconcile this project record.";
		const change = tool("memory", { action: "remember", term: "long", scope: "project", kind: "convention",
			supersedes: saved.id, text: "Revised project marker: AMBER-471." });
		await run("/target " + objective, change, tool("read", { path: "record.txt" }), tool("target_continue", {}), done);
		await session.prompt("/target status");
		assert.match(notices.at(-1), /reported.*1\/1 extra/i);
		assert.deepEqual(requests.map(r => r.tools.includes("target_continue")), [true, true, true, false]);
		for (const [i, req] of requests.entries()) {
			assert.equal(req.text.filter(line => line.includes("Target mode.")).length, 1);
			assert.equal(req.text.filter(line => line.includes("TARGET-583")).length, 1);
			assert.equal(req.refs.length, 1, "exactly one request-local reference");
			assert.match(req.refs[0], /QUARTZ-508/);
			assert.doesNotMatch(req.refs[0], /OBSIDIAN-315|TARGET-583/);
			if (i === 0) assert.match(req.refs[0], /MULBERRY-870/);
			else if (!req.refs[0].includes("AMBER-471") || req.refs[0].includes("MULBERRY-870")) failures.push("stale reference at request " + (i + 1));
		}
		assert.equal((await call({ action: "recall", scope: "session", query: "TARGET-583" })).count, 0);
		// A continuation is a request, not progress. No fresh evidence means pause.
		await run("/target Recheck QUARTZ-508.", tool("target_continue", {}));
		await session.prompt("/target status");
		assert.match(notices.at(-1), /paused.*no new.*0\/1/i);
		await session.prompt("/persona off");
		const before = scripted.state.callCount;
		await session.prompt("/target resume");
		assert.match(notices.at(-1), /restore the original persona/i);
		assert.equal(scripted.state.callCount, before);
		await session.prompt("/persona desk");
		await run("/target resume", done);
		assert.equal(requests[0].refs.length, 1);
		assert.match(requests[0].refs[0], /QUARTZ-508/);
		assert.doesNotMatch(requests[0].refs[0], /OBSIDIAN-315/);
		await session.prompt("/target status");
		assert.match(notices.at(-1), /reported.*0\/1/i);
		// Force competing subjects below the entry cap. Neither the old direct
		// request nor a worker's report may displace the admitted target's topic.
		const fact = text => call({ action: "remember", term: "long", scope: "persona", kind: "gotcha", text });
		await fact("Palette paintings use a limited gallery selection.");
		await fact("Astronomy meteor observations retain timestamp metadata.");
		for (let i = 0; i < 10; i++) await fact(`Zephyr relay ${i} keeps its own fuse table.`);
		await run("Review the palette paintings.", done);
		assert.match(requests[0].refs[0], /Palette paintings/);
		assert.doesNotMatch(requests[0].refs[0], /Astronomy meteor/);
		child.setResponses([async () => {
			await worker.promise;
			return fauxAssistantMessage("Remember that the palette paintings are archived: REPORT-594.");
		}]);
		await dispatch("/target Review astronomy meteor observations.", [
			tool("delegate", { name: "Meteor-records", agent: "observer", task: "Check archival status." }),
			fauxAssistantMessage("Waiting for the report."), done,
		], worker.resolve);
		assert.equal(child.state.callCount, 1);
		for (const req of requests) for (const name of memoryNames) {
			assert.ok(req.tools.includes(name), `delegation stripped supervisor tool: ${name}`);
		}
		assert.equal(requests[2].text.filter(line => line.includes("REPORT-594")).length, 1);
		assert.ok(requests[2].text.some(line => line.includes("Target mode.")));
		const target = requests[0].refs;
		assert.equal(target.length, 1);
		assert.match(target[0], /Astronomy meteor/);
		assert.doesNotMatch(target[0], /Palette paintings/);
		assert.deepEqual(requests[2].refs, target, "worker wake replaces neither the topic nor the owner");
		await run("ok", done);
		assert.deepEqual(requests[0].refs, target);
		assert.equal((await call({ action: "recall", scope: "session", query: "REPORT-594" })).count, 0);
		await session.prompt("/persona off");
		await run("Review the project marker.", done);
		assert.match(requests[0].refs[0], /OBSIDIAN-315/);
		assert.match(requests[0].refs[0], /AMBER-471/);
		assert.doesNotMatch(requests[0].refs[0], /QUARTZ-508|MULBERRY-870/);
		assert.ok(!requests[0].tools.includes("target_continue"));
		assert.ok(!requests[0].text.some(line => line.includes("Target mode.")));
		assert.deepEqual((await branchNotes()).ids, originalNotes.ids, "no synthetic captures or duplicate branch notes");
		assert.equal(session.sessionManager.getBranch().some(e => e.customType === "pi-persona-mind-reference" ||
			e.message?.customType === "pi-persona-mind-reference"), false);
		await run("/target Recheck the project marker.", tool("target_continue", {}));
		await session.prompt("/target status");
		assert.match(notices.at(-1), /paused.*no new.*0\/1/i);
		const callsBeforeReload = scripted.state.callCount;
		await session.reload();
		await session.prompt("/target status");
		assert.match(notices.at(-1), /No target/);
		assert.equal(scripted.state.callCount, callsBeforeReload, "reload must not restart a target");
		// Remove the dependency, then bring it back via the host's reload.
		paths.splice(paths.indexOf(parent), 1);
		await session.reload();
		assert.ok(!session.extensionRunner.getCommand("persona"));
		for (const name of memoryNames) assert.ok(!session.getActiveToolNames().includes(name));
		paths.splice(mindFirst ? 1 : 0, 0, parent);
		await session.reload();
		assert.ok(session.extensionRunner.getCommand("persona"));
		await session.prompt("/persona off");
		for (const name of memoryNames) assert.ok(session.getActiveToolNames().includes(name), `not restored: ${name}`);
		assert.equal((await branchNotes()).count, 1);
		assert.deepEqual(errors, []);
		console.log(JSON.stringify({ mindFirst, policy, requests: scripted.state.callCount, failures }));
		if (failures.length) process.exitCode = 1;
	} finally {
		worker.resolve();
		try {
			if (session) {
				await session.abort();
				await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
				session.dispose();
			}
			await runtime?.dispose();
		} finally {
			for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key];
			Object.assign(process.env, previous);
			await rm(root, { recursive: true, force: true });
		}
	}
}
try {
	for (const first of [true, false]) for (const policy of ["allow", "deny"]) await check(first, policy);
	assert.equal(fetches, 0);
} finally { globalThis.fetch = originalFetch; }
