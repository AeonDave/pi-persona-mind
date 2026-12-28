/** Checkout-only, synthetic comparison. Loads code from a trusted local baseline, never a user store. */
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { makeBacklog } from "../src/core/backlog.ts";
import { DEFAULT_MEMORY_CONTEXT_TOKENS, estimateTokens } from "../src/core/context-budget.ts";
import { renderMind, type RenderMindInput } from "../src/core/inject.ts";
import { makeMemory, type MemoryKind } from "../src/core/memory.ts";

const now = Date.parse("2026-12-27T00:00Z");
const fact = (text: string, days: number, kind: MemoryKind = "note") => makeMemory({ term: "long", kind, text }, now - days * 86_400_000);
const shared = fact("Keep regional dates in UTC.", 42, "invariant");
const correction = fact("Local HTTP port moved to 9090 after the proxy change.", 3);
const projectLtm = [
	fact("The dev server listens on port 8080.", 180), correction,
	fact("The dev server needs NODE_ENV=development.", 90, "gotcha"),
	fact("The dev server reloads on save.", 120), fact("The dev server proxies /api to staging.", 150),
];
const objective = fact("Preserve the application contract.", 310, "objective");
const ltm = [objective, fact("No schema changes without a review.", 55, "invariant"),
	shared, fact("Use the test harness.", 31, "preference")];
const taken = { ...makeBacklog({ text: "Complete the deployment report." }, now), state: "taken" as const };
const due = makeBacklog({ text: "Check release window.", dueInSeconds: 20 }, now);
const mixed: RenderMindInput = {
	persona: "dev", now, ltm, projectLtm, shared: new Set([shared]),
	stm: [makeMemory({ term: "short", kind: "note", text: "Staging is paused for the orchid migration.", ttlHours: 2 }, now)],
	backlog: [taken, due, ...Array.from({ length: 8 }, (_, i) => makeBacklog({ text: `Follow up on invoice ${i}` }, now))],
};
const profiles: Record<string, RenderMindInput> = {
	empty: { persona: "dev", now, ltm: [], projectLtm: [], stm: [], backlog: [] },
	small: { ...mixed, projectLtm: projectLtm.slice(0, 3), backlog: [taken, due] },
	mixed,
	crowded: { ...mixed, ltm: [...ltm, ...Array.from({ length: 24 }, (_, i) => fact(`Archive section ${i} ${"regional invoice. ".repeat(21)}`, 10 + i))] },
};
const question = "restart the dev server port";
const queries = [question, "restart the dev server", "ok", "what should I invoice", "quarzo", "1.2.3", "Local HTTP port", "server config", "票据明细", "не публикуй", ""];
const rows = (block: string) => block.split("\n").filter(line => line.startsWith("- "));

function compare(previous: typeof renderMind) {
	const workers = { cases: 0, annotated: 0, beforeTokens: 0, afterTokens: 0 };
	const report = { cases: 0, changed: 0, added: 0, beforeTokens: 0, afterTokens: 0, workers };
	function check(input: RenderMindInput) {
		const before = previous(input), after = renderMind(input);
		const old = rows(before), visible = rows(after);
		const cost = (block: string) => estimateTokens([...(input.fixedBlocks ?? []), block]);
		assert.ok(!after || cost(after) <= (input.budget?.tokens ?? DEFAULT_MEMORY_CONTEXT_TOKENS), "exceeded token estimate");
		assert.equal(new Set(visible).size, visible.length, "duplicate line");
		if (input.lean) {
			// Only the fixture's single objective gains a suffix. Compare every
			// other byte, including row order, omissions, dates and the fence.
			const line = `- ${objective.text}\n`;
			const annotated = `- ${objective.text} (recorded ${objective.recordedAt.slice(0, 10)}; not a current task assignment)\n`;
			assert.equal(after, before.replace(line, annotated), "unexpected worker projection change");
			workers.cases++;
			workers.annotated += Number(after !== before);
			workers.beforeTokens += cost(before);
			workers.afterTokens += cost(after);
			return after;
		}
		assert.deepEqual(visible.filter(line => old.includes(line)), old, `lost or reordered rows for ${input.query}`);
		for (const line of visible) if (!old.includes(line)) {
			assert.ok(line.includes(correction.text), `unexpected addition: ${line}`);
			report.added++;
		}
		report.cases++;
		report.changed += Number(after !== before);
		report.beforeTokens += cost(before);
		report.afterTokens += cost(after);
		return after;
	}
	for (const [name, profile] of Object.entries(profiles)) {
		const result = check({ ...profile, query: question });
		if (name !== "empty") for (const required of [shared.text, "8080", "9090", taken.text, due.text, "Staging is paused"]) {
			assert.ok(result.includes(required), `missing ${required} in ${name}`);
		}
		for (const query of queries) for (const fixed of [0, 280, 560]) for (const projectCap of [0, 1, 2, 3, 4, 5, 8]) {
			for (const tokens of [320, 480, 620, 730, 880, 1170, 1600, 2399, 2400]) {
				if (tokens < fixed + 80) continue;
				check({ ...profile, query, budget: { tokens, ltm: 8, stm: 5, projectLtm: projectCap, backlog: 6 },
					fixedBlocks: fixed ? ["X".repeat(fixed * 3)] : [], ...(query === "ok" ? { fallbackQuery: question } : {}) });
			}
		}
		for (const query of ["", "port", "ok", "UTC", question]) check({ ...profile, lean: true, query });
	}
	assert.equal(workers.annotated, 15, "the three nonempty profiles each expose an objective for five queries");
	assert.ok(report.added > 0, "the baseline must reproduce the missing correction");
	assert.equal(report.changed, report.added, "a block changed for a reason other than the correction");
	return report;
}

const baseline = process.argv[2];
assert.ok(baseline && process.argv.length === 3, "Pass the trusted Mind 2.0.1 source checkout");
const prior = await import(pathToFileURL(resolve(baseline, "src/core/inject.ts")).href);
console.log(JSON.stringify(compare(prior.renderMind)));
