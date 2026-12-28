import assert from "node:assert/strict";
import { test } from "node:test";

import { registerBacklogTool } from "../src/tools/backlog.ts";
import { registerMemoryTool } from "../src/tools/memory.ts";

/**
 * UTF-8 regression budgets for the registered declarations, not provider wire framing or billing.
 * Measure the callable definitions and the standing cost (including prompt copy) separately.
 */
const CALLABLE_CEILING = 7100;
const MEMORY_CEILING = 7200;
const BACKLOG_CEILING = 1675;

type Declaration = { name: string; description: unknown; parameters: unknown; promptSnippet?: unknown; promptGuidelines?: unknown };

function declarations(): Map<string, Declaration> {
	const tools = new Map<string, Declaration>();
	const pi = { registerTool: (definition: Declaration) => { tools.set(definition.name, definition); } };
	registerMemoryTool(pi as never, (() => ({})) as never);
	registerBacklogTool(pi as never, (() => ({})) as never);
	return tools;
}

function standing(tool: Declaration | undefined) {
	assert.ok(tool);
	const { name, description, parameters, promptSnippet, promptGuidelines } = tool;
	return { name, description, parameters, promptSnippet, promptGuidelines };
}

function bytes(value: unknown): number {
	return Buffer.byteLength(JSON.stringify(value), "utf8");
}

test("memory and backlog declarations stay within their UTF-8 budgets", () => {
	const tools = declarations();
	const memoryTool = standing(tools.get("memory"));
	const backlogTool = standing(tools.get("backlog"));
	const callable = bytes([memoryTool, backlogTool].map(({ name, description, parameters }) => ({ name, description, parameters })));
	const memory = bytes(memoryTool);
	const backlog = bytes(backlogTool);
	console.log(`mind tool cost (UTF-8 bytes): callable=${callable}, standing memory=${memory} backlog=${backlog} total=${memory + backlog}`);
	assert.ok(callable <= CALLABLE_CEILING, `callable declarations use ${callable} bytes; ceiling ${CALLABLE_CEILING}`);
	assert.ok(memory <= MEMORY_CEILING, `standing memory declaration uses ${memory} bytes; ceiling ${MEMORY_CEILING}`);
	assert.ok(backlog <= BACKLOG_CEILING, `standing backlog declaration uses ${backlog} bytes; ceiling ${BACKLOG_CEILING}`);
});

test("guidance distinguishes Persona off and gives the backlog's default lifetime and closure", () => {
	const tools = declarations();
	assert.match(JSON.stringify(standing(tools.get("memory"))), /Persona off: neutral store, not shared/);
	const queue = standing(tools.get("backlog"));
	assert.match(String(queue.description), /48h default/);
	assert.match(String(queue.promptGuidelines), /close .*done\/drop/i);
});

test("the declarations are byte-stable across registrations", () => {
	const first = declarations();
	const second = declarations();
	for (const name of ["memory", "backlog"]) assert.equal(JSON.stringify(first.get(name)), JSON.stringify(second.get(name)));
});
