import assert from "node:assert/strict";
import { test } from "node:test";

import { registerBacklogTool } from "../src/tools/backlog.ts";
import { registerMemoryTool } from "../src/tools/memory.ts";

/**
 * Mind's standing context cost: everything these declarations add to EVERY supervisor request.
 * The ceilings are regression guards, not targets; the text must stay static between turns.
 */
const MEMORY_CEILING = 7505;
const BACKLOG_CEILING = 1850;

type Declaration = { name: string; description: unknown; parameters: unknown; promptSnippet?: unknown; promptGuidelines?: unknown };

function declarations(): Map<string, Declaration> {
	const tools = new Map<string, Declaration>();
	const pi = { registerTool: (definition: Declaration) => { tools.set(definition.name, definition); } };
	registerMemoryTool(pi as never, (() => ({})) as never);
	registerBacklogTool(pi as never, (() => ({})) as never);
	return tools;
}

function cost(tool: Declaration | undefined): number {
	assert.ok(tool);
	const { name, description, parameters, promptSnippet, promptGuidelines } = tool;
	return JSON.stringify({ name, description, parameters, promptSnippet, promptGuidelines }).length;
}

test("memory and backlog declarations stay within their fixed per-request character ceiling", () => {
	const tools = declarations();
	const memory = cost(tools.get("memory"));
	const backlog = cost(tools.get("backlog"));
	console.log(`mind tool cost: memory=${memory} backlog=${backlog} total=${memory + backlog}`);
	assert.ok(memory <= MEMORY_CEILING, `memory declaration is ${memory} characters; ceiling ${MEMORY_CEILING}`);
	assert.ok(backlog <= BACKLOG_CEILING, `backlog declaration is ${backlog} characters; ceiling ${BACKLOG_CEILING}`);
});

test("the declarations are byte-stable across registrations", () => {
	const first = declarations();
	const second = declarations();
	for (const name of ["memory", "backlog"]) assert.equal(JSON.stringify(first.get(name)), JSON.stringify(second.get(name)));
});
