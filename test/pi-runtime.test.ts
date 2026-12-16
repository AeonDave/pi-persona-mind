import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { createCodemodeExtension, type ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { runtimeHarness } from "./setup/pi-runtime.ts";

const entry = fileURLToPath(new URL("../src/index.ts", import.meta.url));

test("real Pi: native profile owns Mind settings and storage when PI_AGENT_DIR points elsewhere", { timeout: 30_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "mind-native-profile-"));
  const otherProfile = join(root, "other-profile");
  const previousAlias = process.env.PI_AGENT_DIR;
  let h: Awaited<ReturnType<typeof runtimeHarness>> | undefined;
  try {
    const savedSettings = (capture: string) => JSON.stringify({ version: 1, preferences: { mindCapture: capture }, personas: {} });
    const nativeProfile = join(root, "agent", "persona");
    await mkdir(join(otherProfile, "persona"), { recursive: true });
    await writeFile(join(otherProfile, "persona", "settings.json"), savedSettings("off"));
    await mkdir(nativeProfile, { recursive: true });
    await writeFile(join(nativeProfile, "settings.json"), savedSettings("prompt"));
    process.env.PI_AGENT_DIR = otherProfile;
    h = await runtimeHarness(root, entry);
    await h.bind();
    await h.session.prompt("/mind doctor");
    const doctor = JSON.stringify(h.session.sessionManager.getEntries());
    assert.match(doctor, /capture: prompt/);
    assert.doesNotMatch(doctor, /other-profile/);
    assert.equal(h.faux.state.callCount, 0);

    h.session.setActiveToolsByName(["memory"]);
    const memoryText = "The native profile owns this offline qualification fact.";
    h.faux.setResponses([
      fauxAssistantMessage(fauxToolCall("memory", { action: "remember", term: "long", scope: "shared", kind: "note", text: memoryText }), { stopReason: "toolUse" }),
      fauxAssistantMessage("Saved."),
    ]);
    await h.session.prompt("Save the profile marker.", { source: "interactive" });
    const outcome = h.session.messages.filter((message) => message.role === "toolResult").find((message) => message.toolName === "memory");
    assert.equal(outcome?.isError, false, JSON.stringify(outcome));
    const storagePath = join(h.agentDir, "persona-mind", "memory", "ltm", "_shared.json");
    assert.ok((await readFile(storagePath, "utf8")).includes(memoryText));
    await assert.rejects(access(join(otherProfile, "persona-mind")), { code: "ENOENT" });
  } finally {
    await h?.dispose();
    if (previousAlias === undefined) delete process.env.PI_AGENT_DIR;
    else process.env.PI_AGENT_DIR = previousAlias;
    await rm(root, { recursive: true, force: true });
  }
});

test("real Pi: a newly overdue backlog alarm is displayed once without another model turn", { timeout: 30_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "mind-native-live-wake-"));
  let h: Awaited<ReturnType<typeof runtimeHarness>> | undefined;
  try {
    h = await runtimeHarness(root, entry);
    await h.bind();
    h.session.setActiveToolsByName(["backlog"]);
    h.faux.setResponses([
      fauxAssistantMessage(fauxToolCall("backlog", { action: "add", text: "Review the finished CI run.", dueInSeconds: 0.0001 }), { stopReason: "toolUse" }),
      fauxAssistantMessage("Queued."),
    ]);
    await h.session.prompt("Queue the verified reminder.", { source: "interactive" });
    const results = h.session.messages.filter((message) => message.role === "toolResult");
    assert.equal(results.length, 1);
    assert.equal(results[0]!.isError, false);
    const wakes = h.session.sessionManager.getEntries().filter((item) => item.type === "custom" && item.customType === "pi-persona-mind-wake");
    assert.equal(wakes.length, 1, "the native tool-result pipeline emits exactly one durable display card");
    assert.match(JSON.stringify(wakes[0]), /Review the finished CI run/);
    assert.equal(h.faux.state.callCount, 2, "the display-only reminder does not wake the model");
    h.faux.setResponses([
      fauxAssistantMessage(fauxToolCall("backlog", { action: "list" }), { stopReason: "toolUse" }),
      fauxAssistantMessage("Reviewed."),
    ]);
    await h.session.prompt("List the queued work.");
    assert.equal(h.session.sessionManager.getEntries().filter((item) => item.type === "custom" && item.customType === "pi-persona-mind-wake").length, 1, "maintenance does not repeat an acknowledged reminder");
  } finally {
    await h?.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("real Pi codemode: only relayed blocked output nudges the supervisor", { timeout: 30_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "mind-native-codemode-"));
  let h: Awaited<ReturnType<typeof runtimeHarness>> | undefined;
  const nested: string[] = [];
  const reporter: ExtensionFactory = (pi) => {
    pi.registerTool({ name: "delegate", label: "Offline report", description: "Return a deterministic test report",
      parameters: Type.Object({}), execute: async () => ({ content: [{ type: "text", text: "[BLOCKED: offline fixture]" }], details: {} }) });
    pi.on("tool_result", (event) => { if (event.parentToolCallId) nested.push(event.parentToolCallId); });
  };
  try {
    h = await runtimeHarness(root, entry, [createCodemodeExtension(), reporter]);
    await h.bind();
    h.session.setActiveToolsByName(["codemode", "delegate"]);
    h.faux.setResponses([
      fauxAssistantMessage(fauxToolCall("codemode", { code: 'await tools.delegate({}); text("No report relayed.");' }), { stopReason: "toolUse" }),
      fauxAssistantMessage("Discarded."),
    ]);
    await h.session.prompt("Run the discard script.");
    assert.equal(nested.length, 1, "the real host emitted a nested parent ID");
    assert.ok(!h.statuses.some((text) => text.includes("backlog add")), "discarded nested output stays quiet");
    const results = h.session.messages.filter((message) => message.role === "toolResult");
    assert.match(JSON.stringify(results), /No report relayed/);
    assert.doesNotMatch(JSON.stringify(results), /\[BLOCKED/);
    h.faux.setResponses([
      fauxAssistantMessage(fauxToolCall("codemode", { code: 'text(await tools.delegate({}));' }), { stopReason: "toolUse" }),
      fauxAssistantMessage("Relayed."),
    ]);
    await h.session.prompt("Run the relay script.");
    assert.equal(nested.length, 2);
    assert.ok(h.statuses.some((text) => text.includes("backlog add")), "the visible relay nudges through the same host pipeline");
  } finally {
    await h?.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("real Pi: AUTO capture is a session note and does not cross into a new session", { timeout: 30_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "mind-pi-runtime-"));
  let h: Awaited<ReturnType<typeof runtimeHarness>> | undefined;
  try {
    h = await runtimeHarness(root, entry);
    await h.bind();
    assert.ok(h.session.getAllTools().some((tool) => tool.name === "memory"));
    assert.ok(h.session.getAllTools().some((tool) => tool.name === "backlog"));
    let injected = "";
    let request = "";
    h.faux.setResponses([(context) => {
      injected = JSON.stringify(context.messages.filter((message) => message.role === "user" && JSON.stringify(message.content).includes("[Mind reference data")));
      request = JSON.stringify(context.messages);
      return fauxAssistantMessage("Captured.");
    }]);
    await h.session.prompt("Remember that I prefer small, reviewable changes.", { source: "interactive" });
    assert.match(injected, /small, reviewable changes/);
    assert.doesNotMatch(injected, /persona-mind/, "the receipt is not part of the reference");
    assert.match(request, /pi-persona-mind \u2014 .*session/, "the receipt reaches the model in the notice message");
    const session = h.session;
    const recall = await session.extensionRunner!.createToolContext("native-recall", undefined)
      .executeTool("memory", { action: "recall", query: "reviewable", scope: "session" });
    assert.match(JSON.stringify(recall.result.content), /small, reviewable changes/);
    await h.dispose();
    h = await runtimeHarness(root, entry);
    await h.bind();
    h.faux.setResponses([(context) => {
      assert.doesNotMatch(JSON.stringify(context.messages.filter((message) => message.role === "user" && JSON.stringify(message.content).includes("[Mind reference data"))), /small, reviewable changes/);
      return fauxAssistantMessage("The new session has no inherited session note.");
    }]);
    await h.session.prompt("What conventions apply?", { source: "interactive" });
    assert.equal(h.faux.state.callCount, 1, "resurfacing itself adds no model call");
  } finally {
    await h?.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("real Pi: memory tools execute through the agent loop and workers remain read-only", { timeout: 30_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "mind-pi-worker-"));
  const previousLeg = process.env.PI_PERSONA_LEG;
  let h: Awaited<ReturnType<typeof runtimeHarness>> | undefined;
  try {
    h = await runtimeHarness(root, entry);
    await h.bind();
    h.session.setActiveToolsByName(["memory"]);
    h.faux.setResponses([
      fauxAssistantMessage(fauxToolCall("memory", { action: "remember", term: "long", scope: "persona", kind: "preference", text: "The user prefers blue widgets." }), { stopReason: "toolUse" }),
      fauxAssistantMessage("Saved."),
    ]);
    await h.session.prompt("Save the verified preference.", { source: "interactive" });
    const results = h.session.messages.filter((message) => message.role === "toolResult");
    assert.equal(results.length, 1);
    assert.match(JSON.stringify(results[0]), /blue widgets/);
    await h.dispose();
    process.env.PI_PERSONA_LEG = "1";
    h = await runtimeHarness(root, entry);
    await h.bind();
    assert.ok(!h.session.getAllTools().some((tool) => tool.name === "memory" || tool.name === "backlog"));
    h.faux.setResponses([(context) => {
      assert.match(JSON.stringify(context.messages.filter((message) => message.role === "system")), /blue widgets/);
      return fauxAssistantMessage("Lean read-only mind.");
    }]);
    await h.session.prompt("Check the inherited preference.");
  } finally {
    await h?.dispose();
    if (previousLeg === undefined) delete process.env.PI_PERSONA_LEG;
    else process.env.PI_PERSONA_LEG = previousLeg;
    await rm(root, { recursive: true, force: true });
  }
});
