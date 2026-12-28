import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall, type Message } from "@earendil-works/pi-ai";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { createExtension } from "../src/index.ts";
import { resolveScope } from "../src/core/scope.ts";
import { SESSION_NOTE_ENTRY_TYPE } from "../src/core/session-memory.ts";
import { MindService } from "../src/core/service.ts";
import { runtimeHarness } from "./setup/pi-runtime.ts";

const isReference = (message: Message) => message.role === "user" && Array.isArray(message.content)
  && message.content[0]?.type === "text" && message.content[0].text.startsWith("[Mind reference data");

test("unchanged Mind input keeps the prior request prefix, but replacement reanchors without replaying the old fact", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "mind-stable-reference-"));
  const build = t.mock.method(MindService.prototype, "buildInjection");
  const requests: Message[][] = [];
  let h: Awaited<ReturnType<typeof runtimeHarness>> | undefined;
  try {
    h = await runtimeHarness(root, createExtension);
    await h.bind();
    const mind = new MindService(resolveScope(h.agentDir, h.cwd, { persona: null }));
    const saved = await mind.remember({ term: "long", scope: "project", kind: "invariant", text: "Glacier origin is indigo." });
    assert.ok(saved.ok);
    for (const prompt of ["Glacier summary", "Glacier risks", "Glacier details", "Glacier correction"]) {
      if (prompt === "Glacier correction") {
        assert.ok((await mind.remember({ term: "long", scope: "project", kind: "invariant",
          text: "Glacier origin is ochre.", supersedes: saved.entry.id })).ok);
      }
      h.faux.setResponses([(ctx) => {
        requests.push(structuredClone(ctx.messages));
        return fauxAssistantMessage("Acknowledged.");
      }]);
      await h.session.prompt(prompt);
    }
    assert.equal(build.mock.callCount(), 4, "every prompt reranks current stores, even on a prefix hit");
    for (const request of requests) assert.equal(request.filter(isReference).length, 1);
    const [first, second, third, changed] = requests;
    assert.ok(first && second && third && changed);
    assert.match(JSON.stringify(first.filter(isReference)), /indigo/);
    assert.ok(JSON.stringify(second.slice(0, first.length)) === JSON.stringify(first), "first SDK request remains a prefix");
    assert.deepEqual(third.slice(0, second.length), second);
    assert.doesNotMatch(JSON.stringify(changed), /indigo/);
    assert.match(JSON.stringify(changed.filter(isReference)), /ochre/);
    assert.match(JSON.stringify(changed[changed.findIndex(isReference) + 1]), /Glacier correction/);
    assert.doesNotMatch(JSON.stringify(h.session.sessionManager.getBranch()), /indigo|ochre/);
  } finally { await h?.dispose(); await rm(root, { recursive: true, force: true }); }
});

test("an admitted extra round rereads the same request's sources without asking for a second user prompt", async () => {
  const root = await mkdtemp(join(tmpdir(), "mind-continued-reference-"));
  let starts = 0, rounds = 0;
  let replace: () => Promise<void>;
  const fixture: ExtensionFactory = pi => {
    pi.on("before_agent_start", () => { starts++; });
    pi.registerTool({
      name: "ask_again", label: "Recheck", description: "Request another round", parameters: Type.Object({}),
      execute: async () => ({ content: [{ type: "text", text: "Recheck." }], details: {}, terminate: true }),
    });
    pi.on("agent_before_settle", async event => {
      if (++rounds !== 1 || !event.context.canContinue) return;
      await replace();
      return { continue: true };
    });
  };
  const h = await runtimeHarness(root, createExtension, [fixture]);
  try {
    await h.bind();
    const store = new MindService(resolveScope(h.agentDir, h.cwd, { persona: null }));
    const destination = { term: "long", scope: "project", kind: "convention" } as const;
    const saved = await store.remember({ ...destination, text: "Initial count MARBLE-428." });
    assert.ok(saved.ok);
    replace = async () => {
      assert.ok((await store.remember({ ...destination, supersedes: saved.entry.id, text: "Revised count TOPAZ-965." })).ok);
    };
    const seen: string[] = [];
    h.faux.setResponses([
      ctx => { seen.push(JSON.stringify(ctx.messages.filter(isReference))); return fauxAssistantMessage(fauxToolCall("ask_again", {}), { stopReason: "toolUse" }); },
      ctx => { seen.push(JSON.stringify(ctx.messages.filter(isReference))); return fauxAssistantMessage("Checked."); },
    ]);
    await h.session.prompt("Review the count.");
    await h.session.waitForIdle();
    assert.equal(starts, 1);
    assert.equal(seen.length, 2);
    assert.match(seen[0]!, /MARBLE-428/);
    assert.match(seen[1]!, /TOPAZ-965/);
    assert.doesNotMatch(seen[1]!, /MARBLE-428/);
  } finally { await h.dispose(); await rm(root, { recursive: true, force: true }); }
});

test("changes refresh the active reference once per batch; read-only continuations reuse it", async t => {
  const root = await mkdtemp(join(tmpdir(), "mind-refresh-reference-"));
  const build = t.mock.method(MindService.prototype, "buildInjection");
  const h = await runtimeHarness(root, createExtension);
  try {
    await h.bind();
    const store = new MindService(resolveScope(h.agentDir, h.cwd, { persona: null }));
    const saved = await store.remember({ term: "long", scope: "project", kind: "convention", text: "Old ledger code INDIGO-476." });
    assert.ok(saved.ok);
    const refs: string[] = [];
    const step = (...calls: ReturnType<typeof fauxToolCall>[]) => (context: { messages: Message[] }) => {
      const blocks = context.messages.filter(isReference);
      refs.push(JSON.stringify(blocks));
      assert.ok(blocks.length <= 1);
      return calls.length ? fauxAssistantMessage(calls, { stopReason: "toolUse" }) : fauxAssistantMessage("Checked.");
    };
    h.faux.setResponses([
      step(fauxToolCall("memory", { action: "remember", term: "long", scope: "project", kind: "convention", supersedes: saved.entry.id, text: "Current ledger code BRASS-824." }),
        fauxToolCall("backlog", { action: "add", text: "Review parcels VIOLET-344." })),
      step(fauxToolCall("memory", { action: "recall", scope: "project", query: "ledger" })),
      step(fauxToolCall("backlog", { action: "list" })),
      step(fauxToolCall("memory", { action: "remember", term: "session", kind: "note", text: "Test checklist GOLD-416." })),
      step(),
    ]);
    await h.session.prompt("Review ledger and parcels.");
    assert.equal(refs.length, 5);
    assert.match(refs[0]!, /INDIGO-476/);
    assert.doesNotMatch(refs[1]!, /INDIGO-476/);
    assert.match(refs[1]!, /BRASS-824/);
    assert.match(refs[1]!, /VIOLET-344/);
    assert.equal(refs[2], refs[1]);
    assert.equal(refs[3], refs[1]);
    assert.match(refs[4]!, /GOLD-416/);
    assert.equal(build.mock.callCount(), 3, "one initial build and one per changing batch");
    assert.doesNotMatch(JSON.stringify(h.session.sessionManager.getBranch()), /\[Mind reference data/);
  } finally { await h.dispose(); await rm(root, { recursive: true, force: true }); }
});

test("reference stays before the accepting trigger across tool calls and moves after prior history on the next prompt", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "mind-request-prefix-"));
  const requests: Message[][] = [];
  const build = t.mock.method(MindService.prototype, "buildInjection");
  const fixture: ExtensionFactory = (pi) => {
    pi.on("before_agent_start", () => ({ message: { customType: "fixture-annotation", content: "After the trigger", display: false } }));
    pi.registerTool({ name: "peek_fixture", label: "Peek", description: "Peek", parameters: Type.Object({}),
      execute: async () => ({ content: [{ type: "text", text: "Peek result" }], details: {} }) });
  };
  let h: Awaited<ReturnType<typeof runtimeHarness>> | undefined;
  try {
    h = await runtimeHarness(root, createExtension, [fixture]);
    await h.bind();
    h.session.setActiveToolsByName(["peek_fixture"]);
    const trigger = "Repeat the same prompt";
    const mind = new MindService(resolveScope(h.agentDir, h.cwd, { persona: null }));
    h.faux.setResponses([fauxAssistantMessage("Older history")]);
    await h.session.prompt(trigger);
    assert.ok((await mind.remember({ term: "long", scope: "persona", kind: "note", text: "First cache marker" })).ok);
    h.faux.setResponses([
      (ctx) => { requests.push(structuredClone(ctx.messages)); return fauxAssistantMessage(fauxToolCall("peek_fixture", {}), { stopReason: "toolUse" }); },
      (ctx) => { requests.push(structuredClone(ctx.messages)); return fauxAssistantMessage("Second answer"); },
    ]);
    await h.session.prompt(trigger);
    assert.equal(build.mock.callCount(), 2, "the tool continuation reused its prepared reference");
    assert.ok((await mind.remember({ term: "long", scope: "persona", kind: "note", text: "Changed cache marker" })).ok);
    h.faux.setResponses([(ctx) => { requests.push(structuredClone(ctx.messages)); return fauxAssistantMessage("Third answer"); }]);
    await h.session.prompt(trigger);
    const [first, tool, next] = requests;
    assert.ok(first && tool && next);
    const before = first.findIndex(isReference);
    assert.ok(before > 1, "older conversation remains before the reference");
    assert.match(JSON.stringify(first[before - 1]), /Older history/);
    assert.match(JSON.stringify(first[before + 1]), /Repeat the same prompt/);
    assert.match(JSON.stringify(first[before + 2]), /After the trigger/);
    assert.deepEqual(tool.slice(0, first.length), first);
    assert.equal(tool.at(-2)?.role, "assistant");
    assert.equal(tool.at(-1)?.role, "toolResult");
    assert.deepEqual(next.slice(0, before), first.slice(0, before), "the history prefix before the earlier trigger stays byte-identical");
    const last = next.findIndex(isReference);
    assert.ok(last > before);
    assert.match(JSON.stringify(next[last - 1]), /Second answer/);
    assert.match(JSON.stringify(next[last]), /Changed cache marker/);
    assert.match(JSON.stringify(next[last + 1]), /Repeat the same prompt/);
    assert.equal(next.filter(isReference).length, 1);
    assert.equal(build.mock.callCount(), 3);
    assert.doesNotMatch(JSON.stringify(h.session.sessionManager.getBranch()), /\[Mind reference data/);
  } finally { await h?.dispose(); await rm(root, { recursive: true, force: true }); }
});

test("native threshold compaction refreshes branch and durable Mind facts inside a single tool loop", async () => {
  const root = await mkdtemp(join(tmpdir(), "mind-compact-loop-"));
  const requests: string[] = [];
  const summary = "Synthetic context summary";
  let starts = 0;
  let obsoleteId: string;
  const reasons: string[] = [];
  const fixture: ExtensionFactory = (pi) => {
    pi.on("before_agent_start", () => { starts++; return { systemPrompt: "Other extension's prompt." }; });
    pi.on("session_before_compact", ({ preparation }) => ({
      compaction: { summary, firstKeptEntryId: preparation.firstKeptEntryId, tokensBefore: preparation.tokensBefore },
    }));
    pi.on("session_compact", ({ reason }) => { reasons.push(reason); });
    pi.registerTool({
      name: "record_finding", label: "Record finding", description: "Record fixture evidence", parameters: Type.Object({}),
      execute: async (_id, _params, _signal, _update, ctx) => {
        const removed = await ctx.executeTool("memory", { action: "forget", id: obsoleteId, scope: "persona" });
        assert.equal(removed.isError, false, JSON.stringify(removed.result.content));
        for (const args of [
          { term: "session", text: "Native-session-sentinel" },
          { term: "long", scope: "project", text: "Durable-project-sentinel" },
        ]) {
          const saved = await ctx.executeTool("memory", { action: "remember", kind: "note", ...args });
          assert.equal(saved.isError, false, JSON.stringify(saved.result.content));
        }
        return { content: [{ type: "text", text: "synthetic output ".repeat(2000) }], details: {} };
      },
    });
  };
  let h: Awaited<ReturnType<typeof runtimeHarness>> | undefined;
  try {
    h = await runtimeHarness(root, createExtension, [fixture]);
    await h.bind();
    const mind = new MindService(resolveScope(h.agentDir, h.cwd, { persona: null }));
    const old = await mind.remember({ term: "long", scope: "persona", kind: "note", text: "Obsolete-knowledge-sentinel" });
    assert.ok(old.ok);
    obsoleteId = old.entry.id;
    h.session.settingsManager.applyOverrides({ compaction: { enabled: true, reserveTokens: 100, keepRecentTokens: 1 } });
    await h.session.setModel({ ...h.faux.getModel(), contextWindow: 2000 });
    h.session.setActiveToolsByName(["record_finding", "memory"]);
    h.faux.setResponses([
      (context) => { requests.push(JSON.stringify(context.messages)); return fauxAssistantMessage(fauxToolCall("record_finding", {}), { stopReason: "toolUse" }); },
      (context) => { requests.push(JSON.stringify(context.messages)); return fauxAssistantMessage("Done."); },
    ]);
    await h.session.prompt("Run record_finding and report.");
    assert.equal(starts, 1);
    assert.ok(reasons.includes("threshold"), JSON.stringify(reasons));
    assert.equal(requests.length, 2);
    assert.match(requests[1]!, /Synthetic context summary/);
    const injected = JSON.parse(requests[1]!) as Array<{ role: string; content: unknown }>;
    const recovered = JSON.stringify(injected.filter((message) => message.role === "system" || message.role === "user"));
    assert.match(requests[0]!, /Obsolete-knowledge-sentinel/);
    assert.doesNotMatch(recovered, /Obsolete-knowledge-sentinel/);
    for (const fact of ["Native-session-sentinel", "Durable-project-sentinel"]) {
      assert.equal(requests[0]!.includes(fact), false);
      assert.equal(recovered.split(fact).length - 1, 1, fact);
    }
    assert.equal(h.session.sessionManager.getBranch().filter((entry) => entry.type === "compaction").at(-1)?.summary, summary);
  } finally {
    await h?.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("three native compactions preserve a revised convention in Mind despite a stale summary", async () => {
  const root = await mkdtemp(join(tmpdir(), "mind-compact-supersedes-"));
  const obsolete = "Request routing code uses ROUTE_LEGACY_TAG.";
  const revised = "Request routing code uses ROUTE_CURRENT_TAG.";
  const staleSummary = "Historical routing summary still says ROUTE_LEGACY_TAG.";
  const summaryRequests: Message[][] = [];
  let h: Awaited<ReturnType<typeof runtimeHarness>> | undefined;
  try {
    h = await runtimeHarness(root, createExtension);
    await h.bind();
    const { faux, session } = h;
    session.settingsManager.applyOverrides({ compaction: { enabled: false, keepRecentTokens: 1 } });
    session.setActiveToolsByName(["memory"]);
    const mind = new MindService(resolveScope(h.agentDir, h.cwd, { persona: null }));
    const destination = { term: "long", scope: "project", kind: "convention" } as const;
    const old = await mind.remember({ ...destination, text: obsolete });
    assert.ok(old.ok);

    const summarize = (context: { messages: Message[] }) => {
      summaryRequests.push(structuredClone(context.messages));
      return fauxAssistantMessage(staleSummary);
    };
    const compact = async () => {
      // Pi may make distinct summarization requests for prior turns and a split turn.
      faux.setResponses([summarize, summarize]);
      await session.compact();
    };

    faux.setResponses([(context) => {
      const reference = context.messages.filter(isReference);
      assert.equal(reference.length, 1);
      assert.ok(JSON.stringify(reference).includes(obsolete));
      return fauxAssistantMessage(obsolete);
    }]);
    await session.prompt("Describe the request routing convention.");
    faux.setResponses([fauxAssistantMessage("The historical routing convention was reviewed.")]);
    await session.prompt("Finish reviewing the historical request route.");
    await compact();
    assert.ok(JSON.stringify(summaryRequests).includes(obsolete), "historical text reaches the real summarizer");

    const replacement = fauxToolCall("memory", {
      action: "remember", ...destination, supersedes: old.entry.id, text: revised,
    });
    faux.setResponses([
      fauxAssistantMessage(replacement, { stopReason: "toolUse" }),
      fauxAssistantMessage("The new convention was recorded."),
    ]);
    await session.prompt("Record the corrected request routing convention.");
    assert.deepEqual((await mind.recall("", "project", 8)).hits.map((entry) => entry.text), [revised]);
    await compact();

    faux.setResponses([fauxAssistantMessage("Routing fixture checked.")]);
    await session.prompt("Inspect the request routing fixture.");
    await compact();

    assert.equal(session.sessionManager.getBranch().filter((entry) => entry.type === "compaction").length, 3);
    assert.ok(summaryRequests.length >= 3);
    assert.doesNotMatch(JSON.stringify(summaryRequests), /\[Mind reference data/);

    const requests: Message[][] = [];
    faux.setResponses([(context) => {
      requests.push(structuredClone(context.messages));
      return fauxAssistantMessage("Done.");
    }]);
    await session.prompt("Implement the request routing code.");
    assert.equal(requests.length, 1);
    const last = requests[0]!;
    const references = last.filter(isReference);
    assert.equal(references.length, 1);
    const reference = JSON.stringify(references[0]);
    assert.equal(reference.split(revised).length - 1, 1);
    assert.doesNotMatch(reference, /ROUTE_LEGACY_TAG/);
    assert.ok(JSON.stringify(last.filter((message) => !isReference(message))).includes(staleSummary));
    assert.deepEqual((await mind.recall("", "project", 8)).hits.map((entry) => entry.text), [revised]);
  } finally {
    await h?.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("a revoked Persona owner cannot resurface the previous supervisor's prepared reference in the next request", async () => {
  const root = await mkdtemp(join(tmpdir(), "mind-revoked-loop-"));
  const requests: string[] = [];
  let ready = true;
  const fixture: ExtensionFactory = (pi) => {
    pi.events.on("pi-persona:companion:v1", (value) => {
      const query = value as { respond(value: unknown): void };
      query.respond({ version: 1, provider: "pi-persona", role: "supervisor", capabilities: { memory: 1, activity: 1 } });
    });
    pi.events.on("pi-persona:memory-owner:v1", (value) => {
      const query = value as { sessionId: string; respond(value: unknown): void };
      query.respond({ version: 1, provider: "pi-persona", sessionId: query.sessionId, ready, persona: ready ? "alpha" : null });
    });
    pi.registerTool({
      name: "revoke_owner", label: "Revoke", description: "Revoke the fixture owner", parameters: Type.Object({}),
      execute: async () => { ready = false; return { content: [{ type: "text", text: "Revoked." }], details: {} }; },
    });
  };
  let h: Awaited<ReturnType<typeof runtimeHarness>> | undefined;
  try {
    h = await runtimeHarness(root, createExtension, [fixture], { companion: false });
    await h.bind();
    h.session.setActiveToolsByName(["revoke_owner", "memory"]);
    const saved = await new MindService(resolveScope(h.agentDir, h.cwd, { persona: "alpha" })).remember({
      term: "long", scope: "persona", kind: "note", text: "Alpha-private-sentinel",
    });
    assert.equal(saved.ok, true);
    h.faux.setResponses([
      (context) => { requests.push(JSON.stringify(context.messages)); return fauxAssistantMessage(fauxToolCall("revoke_owner", {}), { stopReason: "toolUse" }); },
      (context) => { requests.push(JSON.stringify(context.messages)); return fauxAssistantMessage("Done."); },
    ]);
    await h.session.prompt("Run revoke_owner.");
    assert.equal(requests.length, 2);
    assert.match(requests[0]!, /Alpha-private-sentinel/);
    assert.doesNotMatch(requests[1]!, /Alpha-private-sentinel/);
    assert.doesNotMatch(JSON.stringify(h.session.sessionManager.getBranch()), /Alpha-private-sentinel/);
  } finally {
    await h?.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("overflow recovery projects one refreshed reference before Pi's retry summary", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "mind-overflow-"));
  const requests: Message[][] = [];
  const build = t.mock.method(MindService.prototype, "buildInjection");
  const reasons: string[] = [];
  const fixture: ExtensionFactory = (pi) => {
    pi.on("session_before_compact", ({ reason, preparation }) => {
      reasons.push(reason);
      return { compaction: { summary: "Overflow summary", firstKeptEntryId: preparation.firstKeptEntryId, tokensBefore: preparation.tokensBefore } };
    });
  };
  let h: Awaited<ReturnType<typeof runtimeHarness>> | undefined;
  try {
    h = await runtimeHarness(root, createExtension, [fixture]);
    await h.bind();
    h.session.settingsManager.applyOverrides({ compaction: { enabled: true, reserveTokens: 100, keepRecentTokens: 1 } });
    const mind = new MindService(resolveScope(h.agentDir, h.cwd, { persona: null }));
    assert.ok((await mind.remember({ term: "long", scope: "persona", kind: "invariant", text: "Overflow-memory-sentinel" })).ok);
    h.faux.setResponses([fauxAssistantMessage("Earlier answer")]);
    await h.session.prompt("Create prior history.");
    h.faux.setResponses([
      (ctx) => {
        requests.push(structuredClone(ctx.messages));
        const error = fauxAssistantMessage("", { stopReason: "error" });
        error.errorMessage = "Your input exceeds the context window of this model";
        return error;
      },
      (ctx) => { requests.push(structuredClone(ctx.messages)); return fauxAssistantMessage("Recovered."); },
    ]);
    await h.session.prompt("Continue after recovery.");
    assert.deepEqual(reasons, ["overflow"]);
    assert.equal(requests.length, 2);
    for (const request of requests) {
      assert.equal(request.filter(isReference).length, 1);
      assert.match(JSON.stringify(request.find(isReference)), /Overflow-memory-sentinel/);
    }
    const after = requests[1]!;
    assert.match(JSON.stringify(after[after.findIndex(isReference) + 1]), /Overflow summary/);
    assert.equal(build.mock.callCount(), 3, "two triggers plus one compaction");
  } finally { await h?.dispose(); await rm(root, { recursive: true, force: true }); }
});

test("identical custom triggers and queued annotations keep their order, and branch navigation drops discarded notes", { timeout: 30_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "mind-custom-branch-"));
  let h: Awaited<ReturnType<typeof runtimeHarness>> | undefined;
  try {
    h = await runtimeHarness(root, createExtension);
    await h.bind();
    const mind = new MindService(resolveScope(h.agentDir, h.cwd, { persona: null }));
    assert.ok((await mind.remember({ term: "long", scope: "persona", kind: "note", text: "Durable-branch-sentinel" })).ok);
    const custom = { customType: "fixture-owned", content: "Identical custom text", display: false };
    h.faux.setResponses([fauxAssistantMessage("Original branch point")]);
    await h.session.sendCustomMessage(custom, { triggerTurn: true });
    const previous = h.session.sessionManager.getLeafId();
    assert.ok(previous);
    h.faux.setResponses([fauxAssistantMessage("Acknowledged")]);
    await h.session.prompt("Remember that this branch uses a pearl sentinel.", { source: "interactive" });

    const requests: Message[][] = [];
    const respond = () => h!.faux.setResponses([(ctx) => {
      requests.push(structuredClone(ctx.messages));
      return fauxAssistantMessage("Completed.");
    }]);
    respond();
    await h.session.sendCustomMessage(custom, { deliverAs: "nextTurn" });
    await h.session.sendCustomMessage(custom, { triggerTurn: true });
    const latest = requests[0]!;
    const index = latest.findIndex(isReference);
    assert.ok(index >= 0, "the custom trigger gets one request-local reference");
    assert.match(JSON.stringify(latest[index]), /pearl sentinel/);
    assert.match(JSON.stringify(latest[index - 1]), /Acknowledged/);
    assert.match(JSON.stringify(latest[index + 1]), /Identical custom text/);
    assert.match(JSON.stringify(latest[index + 2]), /Identical custom text/);

    await h.session.navigateTree(previous, { summarize: false });
    respond();
    await h.session.prompt("Continue on this branch.");
    const onBranch = requests[1]!.filter(isReference);
    assert.equal(onBranch.length, 1);
    assert.match(JSON.stringify(onBranch), /Durable-branch-sentinel/);
    assert.doesNotMatch(JSON.stringify(onBranch), /pearl sentinel/);
  } finally { await h?.dispose(); await rm(root, { recursive: true, force: true }); }
});

test("removing history and a queued annotation during a tool loop preserves the custom trigger anchor", async () => {
  const root = await mkdtemp(join(tmpdir(), "mind-filtered-anchor-"));
  const requests: Message[][] = [];
  const fixture: ExtensionFactory = (pi) => {
    pi.on("context", ({ messages }) => {
      const completed = messages.filter((message) => message.role === "toolResult").length;
      if (completed === 0) return;
      return { messages: messages.filter((message) => message.role !== "custom"
        || (message.content !== "Old history" && (completed === 1 || message.content !== "Queued annotation"))) };
    });
    pi.registerTool({
      name: "inspect_fixture", label: "Inspect fixture", description: "Inspect the fixture.", parameters: Type.Object({}),
      execute: async () => ({ content: [{ type: "text", text: "Checked." }], details: {} }),
    });
  };
  let h: Awaited<ReturnType<typeof runtimeHarness>> | undefined;
  try {
    h = await runtimeHarness(root, createExtension, [fixture]);
    await h.bind();
    const mind = new MindService(resolveScope(h.agentDir, h.cwd, { persona: null }));
    assert.ok((await mind.remember({ term: "long", scope: "persona", kind: "note", text: "Moving-anchor-sentinel" })).ok);
    h.session.setActiveToolsByName(["inspect_fixture", "memory"]);
    await h.session.sendCustomMessage({ customType: "fixture-trigger", content: "Older notification", display: false });
    await h.session.sendCustomMessage({ customType: "fixture-trigger", content: "Old history", display: false });
    await h.session.sendCustomMessage({ customType: "fixture-trigger", content: "Queued annotation", display: false }, { deliverAs: "nextTurn" });
    h.faux.setResponses([
      (ctx) => { requests.push(structuredClone(ctx.messages)); return fauxAssistantMessage(fauxToolCall("inspect_fixture", {}), { stopReason: "toolUse" }); },
      (ctx) => { requests.push(structuredClone(ctx.messages)); return fauxAssistantMessage(fauxToolCall("inspect_fixture", {}), { stopReason: "toolUse" }); },
      (ctx) => { requests.push(structuredClone(ctx.messages)); return fauxAssistantMessage("Done."); },
    ]);
    await h.session.sendCustomMessage({ customType: "fixture-trigger", content: "Inspect the fixture", display: false }, { triggerTurn: true });
    assert.equal(requests.length, 3);
    assert.match(JSON.stringify(requests[0]), /Old history/);
    assert.doesNotMatch(JSON.stringify(requests[1]), /Old history/);
    assert.match(JSON.stringify(requests[1]), /Queued annotation/);
    assert.doesNotMatch(JSON.stringify(requests[2]), /Queued annotation/);
    for (const request of requests) {
      const index = request.findIndex(isReference);
      assert.equal(request.filter(isReference).length, 1);
      assert.match(JSON.stringify(request[index]), /Moving-anchor-sentinel/);
      assert.match(JSON.stringify(request[index + 1]), /Inspect the fixture/);
    }
  } finally { await h?.dispose(); await rm(root, { recursive: true, force: true }); }
});

const CUE_HINT = /possible preference candidate/i;
const referenceText = (request: Message[]): string => JSON.stringify(request.find(isReference));
const preamble = (request: Message[]): string => JSON.stringify(request.filter((message) => message.role !== "user" && message.role !== "assistant" && message.role !== "toolResult"));

/** A native session on a store that fits its caps; `ask` runs one prompt and returns that request's messages. */
async function cachedSession(prefix: string, facts: readonly string[], create: ExtensionFactory = createExtension) {
  const root = await mkdtemp(join(tmpdir(), prefix));
  const h = await runtimeHarness(root, create);
  try {
    await h.bind();
    const mind = new MindService(resolveScope(h.agentDir, h.cwd, { persona: null }));
    for (const text of facts) assert.ok((await mind.remember({ term: "long", scope: "project", kind: "note", text })).ok);
    const ask = async (prompt: string): Promise<Message[]> => {
      let request: Message[] = [];
      h.faux.setResponses([(context) => { request = structuredClone(context.messages); return fauxAssistantMessage("Acknowledged."); }]);
      await h.session.prompt(prompt);
      return request;
    };
    return { h, mind, ask, close: async () => { await h.dispose(); await rm(root, { recursive: true, force: true }); } };
  } catch (error) { await h.dispose(); await rm(root, { recursive: true, force: true }); throw error; }
}
const FACTS = ["Glacier origin is indigo.", "Staging deploys require a CDN purge.", "Use pnpm for every workspace script."];

test("on a store that fits its caps, matching, unmatched and foreign-language requests keep the system prompt, the reference and every earlier byte", async () => {
  const s = await cachedSession("mind-stable-cache-", FACTS);
  try {
    const requests: Message[][] = [];
    for (const prompt of ["Glacier summary", "What is the weather in Oslo?", "Riassumi la storia del ghiaccio glaciale", "Glacier risks", "ok", "Deploy staging with pnpm"]) {
      requests.push(await s.ask(prompt));
    }
    const [first] = requests;
    assert.ok(first);
    for (const [index, request] of requests.entries()) {
      assert.equal(request.filter(isReference).length, 1, `request ${index} carries exactly one reference`);
      assert.equal(preamble(request), preamble(first), `request ${index}: system prompt and tools are byte-identical`);
      assert.equal(referenceText(request), referenceText(first), `request ${index}: reference text is unchanged`);
      assert.equal(request.findIndex(isReference), first.findIndex(isReference), `request ${index}: reference position is unchanged`);
      const next = requests[index + 1];
      if (!next) continue;
      const newest = request.map((message, at) => (message.role === "user" && !isReference(message) ? at : -1)).reduce((a, b) => Math.max(a, b), -1);
      assert.deepEqual(next.slice(0, newest), request.slice(0, newest), `request ${index}: everything before its newest user message is the next request's prefix`);
    }
    for (const fact of FACTS) assert.match(referenceText(first), new RegExp(fact.split(" ")[0]!));
  } finally { await s.close(); }
});

test("a persistence cue's hint reaches the model for that turn only, outside the reference, the query, the notes and a delegated worker", async (t) => {
  const build = t.mock.method(MindService.prototype, "buildInjection");
  const s = await cachedSession("mind-cue-cache-", FACTS);
  try {
    const before = await s.ask("Glacier summary");
    const cue = await s.ask("I prefer tabs over spaces.");
    const after = await s.ask("Glacier risks");
    assert.match(JSON.stringify(cue), CUE_HINT, "the hint reaches the model on the cue turn");
    assert.doesNotMatch(JSON.stringify(cue.filter(isReference)), CUE_HINT, "the hint is not part of the reference");
    assert.equal(referenceText(cue), referenceText(before), "the cue turn keeps the previous reference text");
    assert.equal(cue.findIndex(isReference), before.findIndex(isReference), "and its position");
    assert.equal(referenceText(after), referenceText(before), "the turn after the cue keeps it too");
    assert.deepEqual(after.slice(0, cue.length - 1), cue.slice(0, cue.length - 1), "the prefix up to the cue turn's trigger is carried unchanged");
    assert.equal(s.h.session.sessionManager.getBranch().filter((entry) => entry.type === "custom" && entry.customType === SESSION_NOTE_ENTRY_TYPE).length, 0, "a soft cue writes no session note");
    assert.ok(build.mock.calls.length >= 3);
    for (const call of build.mock.calls) assert.doesNotMatch(JSON.stringify(call.arguments), CUE_HINT, "the hint is never a retrieval query");
  } finally { await s.close(); }

  const previous = process.env.PI_PERSONA_CHILD;
  process.env.PI_PERSONA_CHILD = "1";
  let worker: Awaited<ReturnType<typeof cachedSession>>;
  try { worker = await cachedSession("mind-cue-worker-", FACTS, (pi) => createExtension(pi)); }
  finally { if (previous === undefined) delete process.env.PI_PERSONA_CHILD; else process.env.PI_PERSONA_CHILD = previous; }
  try {
    const request = await worker.ask("I prefer tabs over spaces.");
    assert.doesNotMatch(JSON.stringify(request), CUE_HINT, "a delegated worker never sees the hint");
    assert.doesNotMatch(JSON.stringify(request), /⟢ pi-persona-mind/);
  } finally { await worker.close(); }
});

for (const change of ["durable memory save", "strong cue captured as a session note"] as const) {
  test(`a ${change} changes the reference text once and the following requests are stable again`, async () => {
    const s = await cachedSession("mind-save-cache-", FACTS);
    try {
      const steady = [await s.ask("Glacier summary"), await s.ask("Glacier risks")];
      assert.equal(referenceText(steady[1]!), referenceText(steady[0]!));
      let changed: Message[];
      if (change === "durable memory save") {
        assert.ok((await s.mind.remember({ term: "long", scope: "project", kind: "note", text: "Rollback drills happen on Thursdays." })).ok);
        changed = await s.ask("Glacier details");
        assert.match(referenceText(changed), /Rollback drills/);
      } else {
        changed = await s.ask("From now on, run the linter before every commit.");
        assert.match(referenceText(changed), /run the linter before every commit/);
        assert.match(JSON.stringify(changed), /retained as/, "the receipt reaches the model on the cue turn");
        assert.doesNotMatch(referenceText(changed), /retained as/, "outside the reference");
      }
      assert.notEqual(referenceText(changed), referenceText(steady[1]!), "the new row changes the reference once");
      assert.equal(changed.filter(isReference).length, 1);
      const settled = [await s.ask("Glacier correction"), await s.ask("ok"), await s.ask("Deploy staging")];
      for (const request of settled) {
        assert.equal(request.filter(isReference).length, 1);
        assert.equal(referenceText(request), referenceText(changed), "later requests keep the changed reference text");
        assert.equal(request.findIndex(isReference), changed.findIndex(isReference), "and its position");
        if (change !== "durable memory save") assert.equal(JSON.stringify(request).split("retained as").length - 1, 1, "the receipt stays once, as the cue turn's own input");
      }
      assert.deepEqual(settled[0]!.slice(0, changed.length - 1), changed.slice(0, changed.length - 1), "the changed request's prefix is carried");
    } finally { await s.close(); }
  });
}
