// Offline contrast set. No storage, network or model calls.
import assert from "node:assert/strict";
import { makeMemory, type MemoryEntry, type MemoryKind } from "../../../src/core/memory.ts";
import { renderMind } from "../../../src/core/inject.ts";
import { rankMemoryEntries } from "../../../src/core/retrieval.ts";
import { estimateTokens } from "../../../src/core/context-budget.ts";

const now = Date.parse("2026-12-15T12:00:00Z");
const day = 86_400_000;
const records: Record<string, MemoryEntry> = {};
function add(id: string, kind: MemoryKind, text: string, ...tags: string[]) {
	records[id] = makeMemory({ term: id === "t" ? "short" : "long", kind, text, tags }, now - (id === "t" ? 0 : 30 * day));
}
add("g", "objective", "Coltivare pomodori.", "orto");
add("r", "invariant", "Non pubblicare segreti.");
add("a", "note", "Atlas usa SQLite.", "atlas");
add("b", "note", "Boreal usa Postgres.", "boreal");
add("t", "objective", "Oggi verificare Atlas.", "atlas");
add("n", "note", "Cache non attiva.", "cache");
add("v", "note", "Atlas richiede API 2.4.", "atlas");
add("e", "invariant", "Deploy vietato, tranne staging.", "deploy");

const cases = [
	["A", "Verifica Atlas e SQLite", "a", "gb"],
	["A", "Can I deploy credentials?", "r", "b"],
	["A", "Oggi verificare Atlas", "t", "b"],
	["A", "Cache non attiva?", "n", "b"],
	["A", "Atlas API 2.4", "v", "b"],
	["A", "Deploy tranne staging?", "e", "b"],
	["B", "Boreal Postgres", "b", "at"],
	["A", "Deploy credenziali", "r", "b"],
	["A", "orto", "g", "b"],
] as const;

export function compare(render: typeof renderMind, positiveOnly = false) {
	let met = 0, tokens = 0, misses = 0, forbidden = 0, oldObjectiveOffTopic = 0;
	for (const [owner, query, must, avoid] of cases) {
		const tier = (ids: string) => {
			const entries = [...ids].map(id => records[id]!);
			return positiveOnly ? rankMemoryEntries(entries, query).filter(x => x.score > 0).map(x => x.entry) : entries;
		};
		const block = render({ now, persona: "dev", query, backlog: [],
			ltm: tier("gr"), projectLtm: tier(owner === "A" ? "anve" : "b"), stm: tier(owner === "A" ? "t" : "") });
		const has = (id: string) => block.includes(records[id]!.text);
		const missing = [...must].filter(id => !has(id)).length;
		const unexpected = [...avoid].filter(has).length;
		if (missing + unexpected === 0) met++;
		misses += missing;
		forbidden += unexpected;
		tokens += estimateTokens(block);
		if (query !== "orto" && has("g")) oldObjectiveOffTopic++;
	}
	return { met, total: cases.length, misses, forbidden, oldObjectiveOffTopic, tokens };
}

const candidate = compare(renderMind);
console.log({ candidate, positiveOnly: compare(renderMind, true) });
assert.equal(candidate.met, cases.length);
assert.equal(candidate.oldObjectiveOffTopic, 0);
