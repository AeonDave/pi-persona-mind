import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";

import { mindPaths } from "../src/core/scope.ts";
import { MindService } from "../src/core/service.ts";
import { registerBacklogTool } from "../src/tools/backlog.ts";

async function setup(t: TestContext) {
	const dir = await mkdtemp(join(tmpdir(), "ppm-backlog-tool-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const service = (persona: string) => new MindService({ persona, projectRoot: dir, slug: "project", paths: mindPaths(dir, persona, "project") });
	const mind = service("audit");
	let tool!: Pick<ToolDefinition<TSchema, Record<string, unknown>>, "execute" | "parameters">;
	registerBacklogTool({ registerTool(definition) { tool = definition; } }, () => mind);
	const execute = (params: unknown) => tool.execute("direct", params, undefined, undefined, {} as never);
	return { execute, mind, service, parameters: tool.parameters };
}

test("direct backlog calls cannot close an item with an unknown or missing action", async (t) => {
	const { execute, mind } = await setup(t);
	const queued = await execute({ action: "add", text: "Verify the order totals" });
	assert.equal(queued.details.ok, true);
	const id = queued.details.id;
	for (const params of [{ action: "delete", id }, { id }, { action: null, id }, { action: "drop", id, unexpected: true }]) {
		const result = await execute(params);
		assert.deepEqual((await mind.backlogList({ state: "open" })).map((item) => item.id), [id]);
		assert.equal(result.details.reason, "invalid_parameters");
	}
	assert.equal((await execute({ action: "drop", id })).details.state, "dropped");
	assert.equal((await execute({ action: "list", state: "dropped" })).details.count, 1);
});

test("direct backlog list requires a boolean to include other personas and a valid state filter", async (t) => {
	const { execute, service } = await setup(t);
	assert.ok((await service("dev").backlogAdd({ text: "Other persona's pending task" })).ok);
	for (const filter of [{ all: "false" }, { all: 1 }, { all: null }, { state: "unknown" }, { state: "" }]) {
		const result = await execute({ action: "list", ...filter });
		assert.doesNotMatch(JSON.stringify(result), /Other persona's pending task/);
		assert.equal(result.details.reason, "invalid_parameters");
	}
	assert.equal((await execute({ action: "list", all: false })).details.count, 0);
	assert.equal((await execute({ action: "list", all: true, state: "open" })).details.count, 1);
});

test("backlog publishes string enums for Pi action and state selection", async (t) => {
	const { parameters } = await setup(t);
	const { action, state } = JSON.parse(JSON.stringify(parameters)).properties;
	assert.equal(action.type, "string");
	assert.deepEqual(action.enum, ["add", "list", "take", "done", "drop"]);
	assert.equal(state.type, "string");
	assert.deepEqual(state.enum, ["open", "taken", "done", "dropped"]);
});
