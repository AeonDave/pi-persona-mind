import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { fauxAssistantMessage, getCurrentTools } from "@earendil-works/pi-ai";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { createExtension } from "../src/index.ts";
import { runtimeHarness } from "./setup/pi-runtime.ts";

test("a pending owner hides declarations without taking ownership of Pi's tool selection", async () => {
  const root = await mkdtemp(join(tmpdir(), "mind-pending-owner-"));
  let ready = false;
  const owner = (sessionId: string) => ({ version: 1, provider: "pi-persona", sessionId, ready, persona: null });
  const companion: ExtensionFactory = pi => {
    pi.events.on("pi-persona:companion:v1", request => {
      (request as { respond(value: unknown): void }).respond({
        version: 1, provider: "pi-persona", role: "supervisor", capabilities: { memory: 1, activity: 1 },
      });
    });
    pi.events.on("pi-persona:memory-owner:v1", request => {
      const q = request as { sessionId: string; respond(value: unknown): void };
      q.respond(owner(q.sessionId));
    });
  };
  const h = await runtimeHarness(root, createExtension, [companion], { companion: false });
  try {
    await h.bind();
    const seen: string[][] = [];
    const ask = async () => {
      h.faux.setResponses([context => {
        seen.push(getCurrentTools(context.messages).map(t => t.name).sort());
        return fauxAssistantMessage("Checked.");
      }]);
      await h.session.prompt("Check the loadout.");
    };
    await ask();
    assert.deepEqual(seen, [[]]);
    const call = () => h.session.extensionRunner.createToolContext("pending", undefined).executeTool("memory", { action: "recall" });
    assert.equal((await call()).isError, true);
    assert.ok(!existsSync(join(h.agentDir, "persona-mind")), "no I/O while the owner is pending");
    h.session.setActiveToolsByName(["memory"]); // The host changed policy since the initial binding.
    await ask();
    assert.deepEqual(seen[1], [], "explicit selection cannot grant early access");
    ready = true;
    h.eventBus.emit("pi-persona:memory-owner-changed:v1", owner(h.session.sessionManager.getSessionId()));
    await ask();
    assert.deepEqual(seen[2], ["memory"], "a fresh host selection wins over the obsolete startup snapshot");
    assert.equal((await call()).isError, false);
  } finally { await h.dispose(); await rm(root, { recursive: true, force: true }); }
});

test("native Pi keeps Mind inactive without a loaded companion, including direct programmatic calls", async () => {
  const root = await mkdtemp(join(tmpdir(), "mind-missing-companion-"));
  let h: Awaited<ReturnType<typeof runtimeHarness>> | undefined;
  try {
    h = await runtimeHarness(root, fileURLToPath(new URL("../src/index.ts", import.meta.url)), [], { companion: false });
    await h.bind();
    let system = "";
    h.faux.setResponses([(context) => { system = JSON.stringify(context.messages); return fauxAssistantMessage("Acknowledged."); }]);
    await h.session.prompt("Remember that the missing companion must not save this fact.", { source: "interactive" });
    assert.doesNotMatch(system, /<persona-mind|<session-notes>/);
    assert.ok(!h.session.getActiveToolNames().includes("memory"));
    assert.ok(!h.session.getActiveToolNames().includes("backlog"));
    const context = h.session.extensionRunner!.createToolContext("missing-companion-probe", undefined);
    const outcome = await context.executeTool("memory", { action: "remember", term: "long", scope: "persona", kind: "note", text: "Programmatic writes also require the companion." });
    assert.ok(outcome.isError || (outcome.result?.details as { ok?: boolean } | undefined)?.ok === false, JSON.stringify(outcome));
    await h.session.prompt("/persona-mind reset workspace");
    assert.equal(existsSync(join(h.agentDir, "persona-mind")), false, "inactive extension created no memory/import/lock directories");
    assert.ok(h.notifications.some((message) => /pi-persona/i.test(message) && /inactive|requires|unavailable/i.test(message)));
  } finally {
    await h?.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
