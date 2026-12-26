import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import type { AgentToolCallOutcome } from "@earendil-works/pi-agent-core";
import { fauxAssistantMessage, fauxToolCall, type FauxResponseFactory } from "@earendil-works/pi-ai";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { createExtension } from "../src/index.ts";
import { MindService } from "../src/core/service.ts";
import { resolveScope } from "../src/core/scope.ts";
import { runtimeHarness } from "./setup/pi-runtime.ts";

type Harness = Awaited<ReturnType<typeof runtimeHarness>>;
const readyOwner = (sessionId: string, persona: string) => ({ version: 1, provider: "pi-persona", sessionId, ready: true, persona });
const ALPHA = "Alpha-private-needle";
const BETA = "Beta-private-needle";

function liveOwner() {
  let persona = "alpha";
  const companion: ExtensionFactory = (pi) => {
    pi.events.on("pi-persona:companion:v1", (raw) => {
      (raw as { respond(value: unknown): void }).respond({ version: 1, provider: "pi-persona", role: "supervisor", capabilities: { memory: 1, activity: 1 } });
    });
    pi.events.on("pi-persona:memory-owner:v1", (raw) => {
      const { sessionId, respond } = raw as { sessionId: string; respond(value: unknown): void };
      respond(readyOwner(sessionId, persona));
    });
  };
  return {
    companion,
    choose(name: string) { persona = name; },
    select(h: Harness, name: string) {
      persona = name;
      h.eventBus.emit("pi-persona:memory-owner-changed:v1", readyOwner(h.session.sessionManager.getSessionId(), name));
    },
  };
}

/** These tests check whose memory a request carries, not the 750 ms after which a busy machine goes without. */
const patientExtension: ExtensionFactory = (pi) => createExtension(pi, { injectionAwaitMs: 15_000 });

async function seed(h: Harness) {
  for (const [persona, text] of [["alpha", ALPHA], ["beta", BETA]] as const) {
    const service = new MindService(resolveScope(h.agentDir, h.cwd, { persona }));
    assert.ok((await service.remember({ term: "long", scope: "persona", kind: "note", text })).ok);
  }
}

test("a Persona switch rebuilds the reference before the same native trigger in a tool loop", { timeout: 20_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "mind-owner-request-"));
  const owner = liveOwner();
  const requests: string[] = [];
  let h!: Harness;
  const fixture: ExtensionFactory = (pi) => {
    pi.registerTool({
      name: "select_beta", label: "Select beta", description: "Change the offline memory owner.", parameters: Type.Object({}),
      execute: async () => { owner.select(h, "beta"); return { content: [{ type: "text", text: "Selected." }], details: {} }; },
    });
  };
  try {
    h = await runtimeHarness(root, patientExtension, [owner.companion, fixture], { companion: false });
    await h.bind();
    await seed(h);
    h.session.setActiveToolsByName(["select_beta", "memory"]);
    h.faux.setResponses([
      (ctx) => { requests.push(JSON.stringify(ctx.messages)); return fauxAssistantMessage(fauxToolCall("select_beta", {}), { stopReason: "toolUse" }); },
      (ctx) => { requests.push(JSON.stringify(ctx.messages)); return fauxAssistantMessage("Switched."); },
    ]);
    await h.session.prompt("Switch from alpha and continue the same task.");
    assert.equal(requests.length, 2);
    assert.match(requests[0]!, /Alpha-private-needle/);
    assert.doesNotMatch(requests[0]!, /Beta-private-needle/);
    assert.match(requests[1]!, /Beta-private-needle/);
    assert.doesNotMatch(requests[1]!, /Alpha-private-needle/);
    assert.equal(requests[1]!.split("[Mind reference data").length - 1, 1);
    assert.ok(requests[1]!.indexOf(BETA) < requests[1]!.indexOf("Switch from alpha"));
    assert.doesNotMatch(JSON.stringify(h.session.sessionManager.getBranch()), /Alpha-private-needle|Beta-private-needle/);
  } finally { await h?.dispose(); await rm(root, { recursive: true, force: true }); }
});

for (const backToAlpha of [false, true]) {
  test(`a held native memory read is withheld after ${backToAlpha ? "alpha → beta → alpha" : "alpha → beta"}`, { timeout: 20_000 }, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "mind-owner-tool-"));
    const owner = liveOwner();
    let h: Harness | undefined;
    let release!: () => void;
    let entered!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    const reading = new Promise<void>((resolve) => { entered = resolve; });
    let pending: Promise<AgentToolCallOutcome> | undefined;
    try {
      h = await runtimeHarness(root, patientExtension, [owner.companion], { companion: false });
      await h.bind();
      await seed(h);
      h.faux.setResponses([fauxAssistantMessage("Ready for nested recall.")]);
      await h.session.prompt("Set up the native tool pipeline.");
      const recall = MindService.prototype.recall;
      t.mock.method(MindService.prototype, "recall", async function (this: MindService, ...args: Parameters<MindService["recall"]>) {
        const result = await recall.apply(this, args);
        entered();
        await released;
        return result;
      });
      const ctx = h.session.extensionRunner!.createToolContext("held-recall", undefined);
      pending = ctx.executeTool("memory", { action: "recall", scope: "persona" });
      await Promise.race([reading, pending.then((outcome) => { throw new Error(`The held read never began: ${JSON.stringify(outcome)}`); })]);
      owner.select(h, "beta");
      if (backToAlpha) owner.select(h, "alpha");
      release();
      const old = await pending;
      assert.equal(old.isError, true);
      assert.match(JSON.stringify(old.result), /owner changed/);
      assert.doesNotMatch(JSON.stringify(old.result), /Alpha-private-needle|Beta-private-needle/);
      const next = await ctx.executeTool("memory", { action: "recall", scope: "persona" });
      assert.equal(next.isError, false);
      assert.match(JSON.stringify(next.result), new RegExp(backToAlpha ? ALPHA : BETA));
    } finally { release(); await pending?.catch(() => {}); await h?.dispose(); await rm(root, { recursive: true, force: true }); }
  });
}

for (const reload of [false, true]) test(`the native cache warmer drops a revoked owner replay after ${reload ? "reload" : "selection"} and resumes for the next current request`, { timeout: 20_000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "mind-owner-warming-"));
  const owner = liveOwner();
  const decisions: string[] = [];
  const requests: { text: string; warming: boolean }[] = [];
  const fixture: ExtensionFactory = (pi) => {
    pi.on("cache_warming_decision", ({ action }) => { decisions.push(action); });
  };
  let h: Harness | undefined;
  try {
    h = await runtimeHarness(root, patientExtension, [owner.companion, fixture], { companion: false, warmCache: true });
    await h.bind();
    await seed(h);
    assert.equal(h.session.settingsManager.getCacheWarmingMode(), "idle");
    const response: FauxResponseFactory = (ctx, options) => {
      requests.push({ text: JSON.stringify(ctx.messages), warming: options?.disableContinuation === true && options.maxTokens === 1 });
      return fauxAssistantMessage("Offline response.");
    };
    h.faux.setResponses([response, response, response, response]);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    await h.session.prompt("Prepare cache as alpha.");
    assert.equal(h.session.cacheWarmingStatus?.state, "scheduled");
    assert.equal(h.session.cacheWarmingStatus?.decision?.action, "warm");
    t.mock.timers.tick(1000);
    await setImmediate();
    assert.deepEqual(requests.map(({ warming }) => warming), [false, true]);
    assert.match(requests[1]!.text, new RegExp(ALPHA));

    const scheduledAt = h.session.cacheWarmingStatus?.nextWarmAt;
    if (reload) {
      await h.session.reload({ beforeSessionStart: () => { owner.choose("beta"); } });
      assert.equal(h.session.cacheWarmingStatus?.nextWarmAt, scheduledAt, "Pi kept the old pending replay across reload");
    } else owner.select(h, "beta");
    t.mock.timers.tick(1000);
    await setImmediate();
    assert.deepEqual(decisions, ["warm", "warm"]);
    assert.equal(h.session.cacheWarmingStatus?.reason, "stopped by extension");
    assert.equal(requests.length, 2, "the native warmer made no provider call for revoked alpha");

    await h.session.prompt("Prepare cache as beta.");
    assert.equal(h.session.cacheWarmingStatus?.state, "scheduled");
    t.mock.timers.tick(1000);
    await setImmediate();
    assert.deepEqual(requests.map(({ warming }) => warming), [false, true, false, true]);
    for (const request of requests.slice(2)) {
      assert.match(request.text, new RegExp(BETA));
      assert.doesNotMatch(request.text, new RegExp(ALPHA));
    }
    assert.equal(requests[2]!.text, requests[3]!.text, "Pi replayed exactly the current request context");
  } finally { t.mock.timers.reset(); await h?.dispose(); await rm(root, { recursive: true, force: true }); }
});

test("an assistant error before provider dispatch cannot confirm a replacement cache request", { timeout: 20_000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "mind-warming-failed-preparation-"));
  const owner = liveOwner();
  const requests: string[] = [];
  let release!: () => void;
  let entered!: () => void;
  const released = new Promise<void>((resolve) => { release = resolve; });
  const failedPreparation = new Promise<void>((resolve) => { entered = resolve; });
  let h!: Harness;
  let run: Promise<void> | undefined;
  let invalidateContext = false;
  const fixture: ExtensionFactory = (pi) => {
    createExtension(pi);
    pi.registerTool({
      name: "select_beta", label: "Select beta", description: "Change the offline memory owner.", parameters: Type.Object({}),
      execute: async () => {
        owner.select(h, "beta");
        invalidateContext = true;
        return { content: [{ type: "text", text: "Selected." }], details: {} };
      },
    });
    pi.on("context_with_system", ({ messages }) => {
      // Simulate a later extension producing malformed context that native Pi cannot convert.
      if (invalidateContext) return { messages: [...messages, null as never] };
    });
    pi.on("message_start", async ({ message }) => {
      if (message.role === "assistant" && message.stopReason === "error") {
        entered();
        // The last provider response still carries usage until Pi persists this failure.
        await released;
      }
    });
  };
  try {
    h = await runtimeHarness(root, fixture, [owner.companion], { companion: false, warmCache: true });
    await h.bind();
    await seed(h);
    h.session.setActiveToolsByName(["select_beta", "memory"]);
    h.faux.setResponses([
      (ctx) => { requests.push(JSON.stringify(ctx.messages)); return fauxAssistantMessage(fauxToolCall("select_beta", {}), { stopReason: "toolUse" }); },
      (ctx) => { requests.push(JSON.stringify(ctx.messages)); return fauxAssistantMessage("Cache warmed."); },
    ]);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    run = h.session.prompt("Start as alpha and switch to beta.");
    await Promise.race([failedPreparation, run.then(() => assert.fail("native context conversion did not fail"))]);
    assert.equal(requests.length, 1, "beta's request failed before reaching the provider");
    assert.match(requests[0]!, new RegExp(ALPHA));
    assert.equal(h.session.cacheWarmingStatus?.decision?.action, "warm");
    t.mock.timers.tick(1000);
    await setImmediate();
    assert.equal(requests.length, 1, "the previously scheduled alpha replay was stopped");
    assert.equal(h.session.cacheWarmingStatus?.reason, "stopped by extension");

    release();
    await run;
    invalidateContext = false;
    const respond: FauxResponseFactory = (ctx) => {
      requests.push(JSON.stringify(ctx.messages));
      return fauxAssistantMessage("Recovered as beta.");
    };
    h.faux.setResponses([respond, respond]);
    await h.session.prompt("Retry as beta.");
    t.mock.timers.tick(1000);
    await setImmediate();
    assert.equal(requests.length, 3, "a successful beta request restores ordinary warming");
    assert.match(requests[2]!, new RegExp(BETA));
    assert.doesNotMatch(requests[2]!, new RegExp(ALPHA));
    assert.equal(requests[2], requests[1]);
  } finally {
    release();
    await run?.catch(() => {});
    t.mock.timers.reset();
    await h?.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
