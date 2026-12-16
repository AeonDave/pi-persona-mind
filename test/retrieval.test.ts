import assert from "node:assert/strict";
import { test } from "node:test";

import { renderMind } from "../src/core/inject.ts";
import { makeMemory, recall } from "../src/core/memory.ts";
import { bareContinuation, rankMemoryEntries, rankRetrievalEntries } from "../src/core/retrieval.ts";

const NOW = Date.parse("2026-10-25T00:00:00.000Z");
const HOUR = 3_600_000;

test("known query terms outrank a newer irrelevant memory", () => {
	const irrelevant = makeMemory({ term: "long", kind: "note", text: "The release screenshot uses a dark theme" }, NOW);
	const relevant = makeMemory({ term: "long", kind: "note", text: "Retry provider errors only after a timeout" }, NOW - 30 * 24 * HOUR);
	const ranked = rankMemoryEntries([irrelevant, relevant], "retry provider timeout");
	assert.equal(ranked[0]?.entry.id, relevant.id);
	assert.deepEqual(ranked[0]?.textTerms, ["retry", "provider", "timeout"]);
});

test("explicit tags provide a controlled paraphrase bridge without a synonym dictionary", () => {
	const tagged = makeMemory({ term: "long", kind: "gotcha", text: "MCP adapter waits on interactive OAuth", tags: ["startup stall"] }, NOW);
	const unrelated = makeMemory({ term: "long", kind: "note", text: "Startup commands are documented here" }, NOW);
	const ranked = rankMemoryEntries([unrelated, tagged], "startup stall");
	assert.equal(ranked[0]?.entry.id, tagged.id);
	assert.deepEqual(ranked[0]?.tagTerms, ["startup", "stall"]);
});

test("repository paths receive an exact path boost and expose the matched path", () => {
	const neighbor = makeMemory({ term: "long", kind: "note", text: "src/core/service.ts builds the injection" }, NOW);
	const target = makeMemory({ term: "long", kind: "note", text: "src/core/inject.ts renders bounded memory" }, NOW - HOUR);
	const ranked = rankMemoryEntries([neighbor, target], "src/core/inject.ts");
	assert.equal(ranked[0]?.entry.id, target.id);
	assert.deepEqual(ranked[0]?.pathMatches, ["src/core/inject.ts"]);
});

test("a repository path in prose boosts the file, never a partial filename or directory component", () => {
	const target = { id: "z", text: "D:\\workspace\\src\\unità\\owner.ts:27" };
	const distractors = ["src/unità/owner.ts.bak", "oldsrc/unità/owner.ts", "src/unità/owner.tsx", "src/unità/owner.ts/notes"];
	for (const query of ["Modifica src/unità/owner.ts.", "Check ./src/unità/owner.ts", "src\\unità\\owner.ts"]) {
		const ranked = rankRetrievalEntries([target, ...distractors.map((text) => ({ id: text, text }))], query);
		assert.equal(ranked[0]?.entry, target);
		assert.deepEqual(ranked[0]?.pathMatches, ["src/unità/owner.ts"]);
		assert.ok(ranked.slice(1).every((match) => match.pathMatches.length === 0));
	}
});

test("a plus in a filename or build version does not truncate path comparisons", () => {
	for (const [file, neighbor] of [["releases/1.2.3+build.7", "releases/1.2.3+build.8"], ["src/foo+bar.ts", "src/foo+baz.ts"]] as const) {
		const matches = rankRetrievalEntries([{ text: neighbor }, { text: file }], file);
		assert.deepEqual(matches[0]?.pathMatches, [file]);
		assert.deepEqual(matches[1]?.pathMatches, []);
	}
});

test("Italian prose recalls and injects the old release fact among 80 recent unrelated notes", () => {
	const target = makeMemory({ term: "long", kind: "note", text: "Quasar 1.10.0 deve usare handshake asincrono." }, NOW - HOUR);
	const distractors = Array.from({ length: 80 }, (_, i) =>
		makeMemory({ term: "long", kind: "note", text: `La procedura per il colore della scheda ${i}.` }, NOW + i));
	const pool = [...distractors, target];
	const query = "Controlla la procedura per il problema della release Quasar 1.10.0";
	assert.deepEqual(recall(pool, query, NOW, { max: 1 }), [target]);
	assert.equal(recall(pool, "Qual è la data del solstizio?", NOW, { max: 3 }).length, 0);
	assert.match(renderMind({ persona: "dev", projectLtm: pool, ltm: [], stm: [], backlog: [], now: NOW, query }), /handshake asincrono/);
	assert.deepEqual(rankRetrievalEntries([{ text: "DI registration" }], "DI registration")[0]?.textTerms, ["di", "registration"]);
	assert.deepEqual(rankRetrievalEntries([{ text: "ai safety" }], "ai safety")[0]?.textTerms, ["ai", "safety"]);
	assert.deepEqual(rankRetrievalEntries([{ text: "non eseguire senza conferma" }], "non eseguire senza conferma")[0]?.textTerms, ["non", "eseguire", "senza", "conferma"]);
});

test("task text after a long preamble can select the memory, without accepting partial versions at the cuts", () => {
	const target = makeMemory({ term: "long", kind: "note", text: "Quasar 1.10.0 richiede handshake asincrono." }, NOW - HOUR);
	const newer = makeMemory({ term: "long", kind: "note", text: "Quasar 1.9.9 richiede sincronizzazione manuale." }, NOW);
	for (const length of [65, 650]) {
		const query = `${"Riepilogo ".repeat(length)}Quale handshake usa Quasar 1.10.0?`;
		const block = renderMind({ persona: "dev", projectLtm: [newer, target], ltm: [], stm: [], backlog: [], now: NOW, query,
			budget: { projectLtm: 1, ltm: 0, stm: 0, backlog: 0 } });
		assert.match(block, /handshake asincrono/);
		assert.doesNotMatch(block, /1\.9\.9/);
	}
	const cutVersion = `${" ".repeat(506)}1.10.0-rc.2 ${" ".repeat(1100)} 5.2.3-beta${" ".repeat(508)}`;
	for (const text of ["1.10.0", "beta"]) assert.equal(rankRetrievalEntries([{ text }], cutVersion)[0]?.score, 0);
});

test("explicit recall puts subject hits ahead of modifier-only matches without hiding either", () => {
	for (const [query, subject, modifier] of [
		["Never restart Corallo", "Corallo project.", "Never fly by night."],
		["Corallo phase 2", "Corallo project.", "There are 2 official rules."],
		["deploy senza riavvio", "Il deploy del motore usa un mutex.", "Pane senza sale."],
	] as const) {
		const wanted = makeMemory({ term: "long", kind: "note", text: subject }, NOW - HOUR);
		const others = Array.from({ length: 10 }, (_, i) => makeMemory({ term: "long", kind: "note", text: modifier + " item" + i }, NOW + i));
		const entries = [...others, wanted];
		assert.equal(rankMemoryEntries(entries, query)[0]?.entry, wanted, query);
		assert.equal(recall(entries, query, NOW, { max: 8 })[0], wanted, query);
		assert.equal(recall(entries, query, NOW, { max: 20 }).length, entries.length);
	}
});

test("negation and exception words remain searchable as explicit terms", () => {
	const broad = makeMemory({ term: "long", kind: "invariant", text: "Retry provider errors automatically after every failure" }, NOW);
	const constrained = makeMemory({ term: "long", kind: "invariant", text: "Do not retry provider errors except after explicit operator approval" }, NOW - HOUR);
	const ranked = rankMemoryEntries([broad, constrained], "do not retry provider errors except after explicit operator approval");
	assert.equal(ranked[0]?.entry.id, constrained.id);
	assert.ok(ranked[0]?.textTerms.includes("not"));
	assert.ok(ranked[0]?.textTerms.includes("except"));
});

test("an empty query keeps deterministic load-bearing kind and recency ordering", () => {
	const recentNote = makeMemory({ term: "long", kind: "note", text: "recent" }, NOW);
	const oldInvariant = makeMemory({ term: "long", kind: "invariant", text: "old" }, NOW - 30 * 24 * HOUR);
	const ranked = rankMemoryEntries([recentNote, oldInvariant], "");
	assert.deepEqual(ranked.map((item) => item.entry.id), [oldInvariant.id, recentNote.id]);
});

test("contiguous CJK text can be queried with overlapping character bigrams", () => {
	const cjk = makeMemory({ term: "long", kind: "note", text: "修复登录流程" }, NOW);
	assert.equal(rankMemoryEntries([cjk], "修复")[0]?.entry.id, cjk.id);
	assert.ok((rankMemoryEntries([cjk], "修复")[0]?.score ?? 0) > 0);
	for (const text of ["로그인", "ログイン", "Καλημέρα", "привет"]) {
		const entry = makeMemory({ term: "long", kind: "note", text }, NOW);
		assert.ok((rankMemoryEntries([entry], text)[0]?.score ?? 0) > 0, text);
	}
});

test("long unspaced Chinese is a new task and keeps matches at both ends, not in the middle", () => {
	assert.equal(bareContinuation("修复登录流程。".repeat(200)), false);
	for (const separator of ["。", ""]) {
		const filler = `修复登录流程${separator}`.repeat(200);
		const query = `数据库${separator}${filler}缓存${filler}防火墙${separator}`;
		const ranked = rankRetrievalEntries(["数据库", "防火墙", "缓存"].map((text) => ({ text })), query);
		assert.deepEqual(ranked.map(({ entry, hasTopic }) => [entry.text, hasTopic]), [
			["数据库", true], ["防火墙", true], ["缓存", false],
		], separator || "no punctuation");
	}
	const supplementary = `𠮷${"野𠮷".repeat(400)}`;
	assert.deepEqual(rankRetrievalEntries([{ text: "𠮷野 野𠮷" }], supplementary)[0]?.textTerms, ["𠮷野", "野𠮷"]);
});

test("adjacent CJK and Latin preserve exact terms in text, tags and queries", () => {
	for (const [mixed, terms] of [["使用Docker部署服务", ["docker", "部署"]], ["Dockerを使う", ["docker", "使う"]]] as const) {
		const query = terms.join(" ");
		assert.deepEqual(rankRetrievalEntries([{ text: mixed }], query)[0]?.textTerms, terms, mixed);
		assert.deepEqual(rankRetrievalEntries([{ text: "", tags: [mixed] }], query)[0]?.tagTerms, terms, mixed);
		assert.deepEqual(rankRetrievalEntries([{ text: query }], mixed)[0]?.textTerms, terms, mixed);
	}
});

test("CJK at a window cut cannot turn a version, identifier or path into a partial hit", () => {
	const gap = " ".repeat(1100);
	const query = `${" ".repeat(504)}v1.0-日本語版${gap}v2.0-日本語版${" ".repeat(508)}`;
	const fragments = ["v1.0-日本語", "v2.0", "日本語", "語版"];
	assert.ok(rankRetrievalEntries(fragments.map((text) => ({ text })), query).every(({ score }) => score === 0));
	const longVersion = `${"日".repeat(1200)} v1.0-${"日".repeat(1200)}本語`;
	assert.equal(rankRetrievalEntries([{ text: "本語" }], longVersion)[0]?.score, 0);
	assert.equal(rankRetrievalEntries([{ text: "v1.0-Docker日本語" }], "v1.0-Docker")[0]?.score, 0);
	const cutPath = `${" ".repeat(504)}src/日本語版.ts${gap}prefix/src/日本語版.ts${" ".repeat(500)}`;
	assert.ok(rankRetrievalEntries([{ text: "src/日本語版.ts src/日本語版" }], cutPath)[0]?.pathMatches.length === 0);
	const cutIdentifier = `${" ".repeat(506)}Docker日本語${gap}日本語Docker${" ".repeat(506)}`;
	assert.equal(rankRetrievalEntries([{ text: "Docker" }], cutIdentifier)[0]?.score, 0);
});

test("word queries discover camelCase and acronym boundaries without replacing original tokens", () => {
	const entry = makeMemory({ term: "long", kind: "note", text: "resolveMemoryOwner and parseHTTPResponse" }, NOW);
	assert.ok((rankMemoryEntries([entry], "memory owner")[0]?.score ?? 0) > 0);
	assert.ok((rankMemoryEntries([entry], "http response")[0]?.score ?? 0) > 0);
	assert.ok((rankMemoryEntries([entry], "resolveMemoryOwner")[0]?.score ?? 0) > 0);
	const exact = makeMemory({ term: "long", kind: "note", text: "memory owner" }, NOW - HOUR);
	assert.equal(rankMemoryEntries([entry, exact], "memory owner")[0]?.entry.id, exact.id);
	assert.equal(rankMemoryEntries([exact, entry], "resolveMemoryOwner")[0]?.entry.id, entry.id);
});

test("Latin accented case boundaries bridge words without crossing scripts or merging protected atoms", () => {
	for (const [text, query] of [["résuméOwner", "resume owner"], ["parseHTTPRéponse", "http reponse"]]) {
		const result = rankRetrievalEntries([{ text: text! }], query!)[0]!;
		assert.equal(result.score, 2, text);
		assert.deepEqual(result.normalizedTerms, query!.split(" "));
	}
	for (const [text, query] of [["alphaЖук", "alpha"], ["版本2.14.9", "2.14.8"], ["a17bc92f", "a17bc92e"]]) {
		assert.equal(rankRetrievalEntries([{ text: text! }], query!)[0]?.score, 0, text);
	}
});

test("repeated tokens preserve each unique term's score and attribution", () => {
	const once = { text: "résuméOwner cafe parser never", tags: ["startupStall"] };
	const repeated = { text: `${once.text} `.repeat(120), tags: Array(80).fill("startupStall") };
	const query = "resume owner cafe parser never startup stall";
	const a = rankRetrievalEntries([once], query)[0]!;
	const b = rankRetrievalEntries([repeated], query)[0]!;
	assert.deepEqual({ ...a, entry: undefined }, { ...b, entry: undefined });
});

test("vowel accent variants are weaker bridges, preserve NFC equivalence and do not conflate consonants", () => {
	const accented = makeMemory({ term: "long", kind: "note", text: "café naïve résumé año" }, NOW);
	assert.ok((rankMemoryEntries([accented], "cafe naive resume")[0]?.score ?? 0) > 0);
	assert.equal(rankMemoryEntries([accented], "cafe\u0301")[0]?.score, rankMemoryEntries([accented], "café")[0]?.score);
	assert.equal(rankMemoryEntries([accented], "ano")[0]?.score, 0);
	const exact = makeMemory({ term: "long", kind: "note", text: "cafe" }, NOW - HOUR);
	assert.equal(rankMemoryEntries([accented, exact], "cafe")[0]?.entry.id, exact.id);
});

test("near-misses, numeric versions and hashes do not collapse into normalized word matches", () => {
	const entry = makeMemory({ term: "long", kind: "note", text: "v2.14.9 3.15.2 a17bc92f deadBeef memoryOwnership" }, NOW);
	for (const query of ["v2.14.8", "3.15.3", "a17bc92e", "dead beef", "owner"]) {
		assert.equal(rankMemoryEntries([entry], query)[0]?.score, 0, query);
	}
	assert.ok((rankMemoryEntries([entry], "v2.14.9")[0]?.score ?? 0) > 0);
});

test("dotted prerelease and build versions match only their complete version atom", () => {
	const entry = { text: "Qualified v2.14.9-alpha.1+build.7. Next release is 3.2.1-rc.4." };
	for (const query of ["v2.14.9-alpha.2+build.7", "v2.14.9-alpha.1+build.8", "v2.14.9-alpha.1", "3.2.1-rc.5"]) {
		assert.equal(rankRetrievalEntries([entry], query)[0]?.score, 0, query);
	}
	for (const query of ["v2.14.9-alpha.1+build.7", "3.2.1-rc.4"]) {
		assert.equal(rankRetrievalEntries([entry], query)[0]?.score, 3, query);
	}
	assert.equal(rankRetrievalEntries([entry], "next release")[0]?.score, 6);
});

for (const [text, query] of [
	["Base image node:22.19-alpine", "alpine"],
	["Pinned to 3.12-slim", "slim"],
	["Use a 1.5-second timeout", "second"],
	["See v2.14.9-hotfix notes", "hotfix"],
	["Release 1.2.3+hotfix", "hotfix"],
] as const) {
	test(`version tail word ${query} is searchable in ${text}`, () => {
		const fact = makeMemory({ term: "long", kind: "note", text }, NOW);
		const result = rankMemoryEntries([fact], query)[0]!;
		assert.equal(result.score, 3);
		assert.equal(result.entry.id, fact.id);
		assert.deepEqual(result.textTerms, [query]);
		assert.deepEqual(result.normalizedTerms, []);
		assert.equal(rankRetrievalEntries([{ text: "", tags: [text] }], query)[0]?.score, 2);
	});
}

for (const term of ["only", "except", "never", "no", "not", "unless", "without"]) {
	test(`version tail ${term} does not contribute a negation or exception match`, () => {
		const text = `Requires Python 3.12-${term} syntax`;
		// The same term outside the tail keeps its ordinary score and attribution.
		for (const ordinary of [term, `${text}; ${term}`]) {
			const result = rankRetrievalEntries([{ text: ordinary }], term)[0]!;
			assert.equal(result.score, 4);
			assert.deepEqual(result.textTerms, [term]);
			assert.deepEqual(result.normalizedTerms, []);
			assert.equal(rankRetrievalEntries([{ text: "", tags: [ordinary] }], term)[0]?.score, 3);
		}
		const ranked = rankRetrievalEntries([{ id: "tail", text }, { id: "retry", text: "Do not retry" }], `${term} retry`);
		assert.equal(ranked[0]?.entry.id, "retry");
		assert.equal(ranked[1]?.score, 0);
		assert.deepEqual(ranked[1]?.textTerms, []);
		for (const version of [`3.12-${term}`, `3.12+${term.toUpperCase()}`, `3.12-slim.${term}+build`]) {
			assert.equal(rankRetrievalEntries([{ text: version }], term)[0]?.score, 0, version);
			assert.equal(rankRetrievalEntries([{ text: "", tags: [version] }], term)[0]?.score, 0, version);
			assert.equal(rankRetrievalEntries([{ text: version }], version)[0]?.score, 3, version);
		}
	});
}

for (const query of ["日本", "日本語"]) {
	test(`CJK version tails use ordinary word segmentation for ${query}`, () => {
		const ordinary = rankRetrievalEntries([{ text: "日本語" }], query)[0]!;
		assert.equal(ordinary.score, query === "日本" ? 3 : 6);
		for (const text of ["1.0-日本語", "1.0+日本語"]) {
			const result = rankRetrievalEntries([{ text }], query)[0]!;
			assert.equal(result.score, ordinary.score, text);
			assert.deepEqual(result.textTerms, ordinary.textTerms);
			assert.deepEqual(result.normalizedTerms, []);
			const tagged = rankRetrievalEntries([{ text: "", tags: [text] }], query)[0]!;
			assert.equal(tagged.score, query === "日本" ? 2 : 4);
			assert.deepEqual(tagged.tagTerms, ordinary.textTerms);
			assert.equal(rankRetrievalEntries([{ text }], text)[0]?.score, 3);
		}
	});
}

test("version tail words preserve exact atoms and stable ordering behind a full match", () => {
	const entries = [
		{ id: "z-tail", text: "1.2.3+hotfix" },
		{ id: "a-tail", text: "v2.14.9-hotfix" },
		{ id: "full", text: "22.19-hotfix" },
	];
	const ranked = rankRetrievalEntries(entries, "22.19-hotfix hotfix");
	assert.deepEqual(ranked.map(({ entry, score }) => [entry.id, score]), [["full", 6], ["a-tail", 3], ["z-tail", 3]]);
	assert.deepEqual(rankRetrievalEntries([...entries].reverse(), "22.19-hotfix hotfix"), ranked);
	for (const [text, query] of [
		["22.19-alpine", "22.19"],
		["1.0-1.5", "1.5"],
		["v2.14.9-alpha.1+build.7", "v2.14.9-alpha.1"],
		["1.2.3-rc1+build7", "rc"],
		["1.2.3-rc1+build7", "rc1"],
		["1.2.3-rc1+build7", "build7"],
	] as const) {
		assert.equal(rankRetrievalEntries([{ text }], query)[0]?.score, 0, `${query} in ${text}`);
	}
});

test("normalized tags and reverse identifier queries share the ranker and expose weak matches", () => {
	const tagged = { text: "Transport settings", tags: ["parseHTTPResponse", "café"] };
	const ranked = rankRetrievalEntries([tagged], "http response cafe")[0];
	assert.deepEqual(ranked?.tagTerms, ["http", "response", "cafe"]);
	assert.deepEqual(ranked?.normalizedTerms, ["http", "response", "cafe"]);
	const prose = makeMemory({ term: "long", kind: "note", text: "resolve memory owner" }, NOW);
	assert.deepEqual(rankMemoryEntries([prose], "resolveMemoryOwner")[0]?.normalizedTerms, ["resolvememoryowner"]);
});

test("synthetic lexical retrieval fixtures score 4/4 top-one without claiming semantic quality", () => {
	const cases = [
		{
			query: "retry provider timeout",
			irrelevant: makeMemory({ term: "long", kind: "note", text: "Recent release screenshot uses a dark theme" }, NOW),
			target: makeMemory({ term: "long", kind: "note", text: "Retry provider errors only after a timeout" }, NOW - 30 * 24 * HOUR),
		},
		{
			query: "startup stall",
			irrelevant: makeMemory({ term: "long", kind: "note", text: "Startup commands are documented here" }, NOW),
			target: makeMemory({ term: "long", kind: "gotcha", text: "MCP adapter waits on interactive OAuth", tags: ["startup stall"] }, NOW - HOUR),
		},
		{
			query: "src/core/inject.ts",
			irrelevant: makeMemory({ term: "long", kind: "note", text: "src/core/service.ts builds the injection" }, NOW),
			target: makeMemory({ term: "long", kind: "note", text: "src/core/inject.ts renders bounded memory" }, NOW - HOUR),
		},
		{
			query: "do not retry provider errors except after explicit operator approval",
			irrelevant: makeMemory({ term: "long", kind: "invariant", text: "Retry provider errors automatically after every failure" }, NOW),
			target: makeMemory({ term: "long", kind: "invariant", text: "Do not retry provider errors except after explicit operator approval" }, NOW - HOUR),
		},
	];
	const hits = cases.filter(({ query, irrelevant, target }) => rankMemoryEntries([irrelevant, target], query)[0]?.entry.id === target.id).length;
	const topOneRate = hits / cases.length;
	assert.equal(hits, 4);
	assert.equal(topOneRate, 1);
});

test("a word ending refines the order of a recall and never selects a fact for automatic context", () => {
	const topic = (query: string, text: string, tags: string[] = []) => rankRetrievalEntries([{ text, tags }], query)[0]!;
	// Inflected forms in any single alphabetic script are found by recall, below an exact match.
	for (const [query, text] of [
		["why does the deployment fail", "Deploy is blocked by DNS."],
		["миграции", "Миграция выполняется ночью."],
		["controlla le migrazioni", "La migrazione gira di notte."],
		["überprüfe alle Migrationen", "Die Migration läuft nachts."],
		["έλεγξε τις υπηρεσίες", "Η υπηρεσία τρέχει τη νύχτα."],
	] as const) {
		const row = topic(query, text);
		assert.ok(row.score > 0 && row.score < 3, query);
		assert.equal(row.hasTopic, false, query);
	}
	assert.deepEqual([topic("tests", "Nightly run.", ["test"]).score, topic("tests", "Nightly run.", ["test"]).hasTopic], [0.4, false]);
	// No length rule tells an inflection from another word, so none of these may bring a fact into context.
	for (const [query, text] of [
		["which model is best here?", "Prompt mode stays nudge-only."],
		["fix the import order", "Important: never push to main."],
		["update the contract", "Keep the contrast ratio above 4.5."],
		["context window size", "Store content is UTF-8."],
		["event bus", "Builds run even on Fridays."],
		["read the docs", "The service is ready after warmup."],
		["personal access token", "The persona owns its memory."],
	] as const) assert.equal(topic(query, text).hasTopic, false, query);
	// A second word that matches exactly is the subject; the ending only adds to the score.
	const both = topic("запусти миграции базы", "Миграция базы данных выполняется ночью.");
	assert.deepEqual([both.hasTopic, both.score], [true, 3.5]);
	// Near-miss stems, versions, digits and mixed scripts are not bridged at all.
	for (const [query, text] of [
		["open the portal", "The dev server listens on port 8080."],
		["the internal queue", "Polling interval is five seconds."],
		["тест", "Тестирование отключено."],
		["release 1.10", "Version 1.100 is unsupported."],
		// An inflection that moves the stress changes the stem's letters.
		["τις μεταναστεύσεις", "Η μετανάστευση τρέχει τη νύχτα."],
		["alphaЖук", "alpha"],
		["node", "noderesolve is broken"],
	] as const) assert.equal(topic(query, text).score, 0, query);
	const [exact, inflected] = rankRetrievalEntries([{ text: "Миграции выполняются ночью." }, { text: "Миграция выполняется ночью." }], "миграции");
	assert.deepEqual([exact!.entry.text, exact!.hasTopic, inflected!.hasTopic], ["Миграции выполняются ночью.", true, false], "the written form outranks its inflection");
});

/** The words the public ranker finds in a text: a one-record store queried with that text. */
const wordsOf = (text: string): string[] | undefined => rankRetrievalEntries([{ text }], text)[0]?.textTerms;

test("a word written with combining marks is one token, not consonant fragments that match unrelated facts", () => {
	assert.deepEqual(wordsOf("डेटाबेस माइग्रेशन सर्वर"), ["डेटाबेस", "माइग्रेशन", "सर्वर"]);
	assert.deepEqual(wordsOf("الملف مُحدَّث"), ["الملف", "مُحدَّث"]);
	assert.deepEqual(wordsOf("קוֹבֶץ חדש"), ["קוֹבֶץ", "חדש"]);
	const rank = (query: string, text: string) => rankRetrievalEntries([{ text }], query)[0]!;
	assert.deepEqual([rank("डेटाबेस माइग्रेशन", "सर्वर रात में चलता है।").score, rank("डेटाबेस माइग्रेशन", "सर्वर रात में चलता है।").hasTopic], [0, false]);
	assert.equal(rank("डेटाबेस माइग्रेशन", "डेटाबेस रात में चलता है।").hasTopic, true);
	assert.equal(rank("مُحدَّث", "الملف مُحدَّث").hasTopic, true);
	assert.equal(rank("الملف", "السجل قديم").score, 0);
});

test("a word most of the store repeats ranks below a rarer one and still selects, in any language", () => {
	const store = (word: string, rest: (i: number) => string) => Array.from({ length: 10 }, (_, i) => ({ text: `${word} ${rest(i)}`, tags: i === 9 ? ["billing"] : [] }));
	const topical = <T extends { text: string; tags: string[] }>(entries: T[], query: string) => rankRetrievalEntries(entries, query).filter((row) => row.hasTopic).map((row) => row.entry);
	for (const [word, rare, filler] of [["gateway", "kafka", "node"], ["шлюз", "кафка", "узел"], ["网关服务", "卡夫卡", "节点"]] as const) {
		const entries = store(word, (i) => i === 3 ? `uses ${rare}` : `${filler} ${i}${i}${i}`);
		const ranked = rankRetrievalEntries(entries, `${word} ${rare}`);
		assert.equal(ranked[0]!.entry, entries[3], "the distinctive word ranks its fact first");
		assert.ok(ranked[0]!.score > ranked[1]!.score);
		// The shared word is sometimes the subject: it orders, and never hides a row about it.
		assert.equal(topical(entries, `${word} ${rare}`).length, 10, word);
		assert.equal(topical(entries, word).length, 10, word);
		assert.equal(topical(entries, `${word} zzzunmatched`).length, 10, word);
		assert.ok(rankRetrievalEntries(entries, word).every((row) => row.score > 0), "explicit recall still returns every match");
	}
	// A shared word counts half in a store of eight or more, and in full in a smaller one.
	const half = store("gateway", (i) => `node ${i}${i}${i}`);
	assert.equal(rankRetrievalEntries(half, "gateway")[0]!.score, 1.5);
	assert.equal(rankRetrievalEntries(half.slice(0, 7), "gateway")[0]!.score, 3, "a small store has no reliable frequency");
	assert.deepEqual(rankRetrievalEntries(half, "billing gateway")[0]!.entry.tags, ["billing"], "a tag is deliberate and keeps its weight");
	// A filler word of the request matches one unrelated row: the rows about the subject stay selected.
	const deploy = [
		"Deploy uses fly.io with the staging app.", "Deploy needs the API token from the vault.", "Deploy is blocked on Fridays.", "Deploy logs go to the audit bucket.",
		"Deploy rollbacks keep two releases.", "Deploy previews expire after a day.", "Deploy hooks run the smoke test.",
		"Do not commit generated snapshots.", "Windows paths need forward slashes.", "Fixtures use UTC dates.", "Reviews need two approvals.", "Changelog entries are one line.",
	].map((text) => ({ text, tags: [] as string[] }));
	for (const query of ["how do I deploy?", "do we deploy today", "deploy"]) assert.deepEqual(topical(deploy, query).filter((entry) => entry.text.startsWith("Deploy")).length, 7, query);
	// A focused store: most records are about the subject the request names.
	const billing = [
		"The billing service retries webhooks three times.", "Billing webhooks arrive out of order under load.", "Billing uses idempotency keys because webhooks repeat.",
		"The billing dashboard lags webhooks by a minute.", "Billing webhook secrets rotate monthly.", "Billing webhook tests need the stripe mock.",
		"Never publish secrets.", "The user prefers concise replies.", "The user prefers tabs over spaces.", "Use UTC for dates everywhere.", "Commit messages use the imperative mood.",
	].map((text) => ({ text, tags: [] as string[] }));
	assert.equal(topical(billing, "why does billing fail?").length, 6, "every billing fact stays selectable");
	assert.equal(topical(billing, "why do billing webhooks fail?").length, 6, "the rarer word orders the shared one and hides nothing");
	assert.deepEqual(rankRetrievalEntries(billing, "why do billing webhooks fail?").slice(0, 4).map((row) => row.entry.text).sort(), billing.slice(0, 4).map((entry) => entry.text).sort());
	// Scripts written without spaces keep the split at combining marks, so part of a clause can match.
	const thai = [{ text: "ฐานข้อมูลใช้พอร์ต 5432 บนเครื่องพัฒนา", tags: [] as string[] }, { text: "The release script publishes from dist.", tags: [] as string[] }];
	assert.deepEqual(topical(thai, "ฐานข้อมูล"), [thai[0]]);
	assert.deepEqual(wordsOf("ฐานข้อมูลใช้พอร์ต 5432"), ["ฐานข", "อม", "ลใช", "พอร", "ต", "5432"]);
	assert.deepEqual(wordsOf("माइग्रेशन चलाने से पहले"), ["माइग्रेशन", "चलाने", "से", "पहले"], "a spaced script keeps its marks inside the word");
	// A function-word list never hides a subject: "su" and "ai" are also commands and acronyms.
	const unix = [{ text: "su is disabled in the sandbox image; use sudo -u instead.", tags: [] as string[] }, { text: "Local models are off by default.", tags: ["ai", "llm"] }, { text: "Reviews need two approvals.", tags: [] as string[] }];
	assert.deepEqual(topical(unix, "why does su fail here?"), [unix[0]]);
	assert.deepEqual(topical(unix, "is ai enabled?"), [unix[1]]);
});

test("a negation, a lone digit or a function word selects nothing through a tag either", () => {
	const row = (query: string, text: string, tags: string[]) => rankRetrievalEntries([{ text, tags }], query)[0]!;
	assert.deepEqual([row("no, use pnpm instead", "Force pushes are refused on main.", ["no-force-push"]).hasTopic, row("no, use pnpm instead", "Force pushes are refused on main.", ["no-force-push"]).score > 0], [false, true]);
	assert.equal(row("fix item 2 in the list", "Release checklist.", ["phase-2"]).hasTopic, false);
	assert.equal(row("la regola del repo", "Usa sempre pnpm.", ["regola-del-repo"]).hasTopic, true, "the tag's own subject word still counts");
	assert.equal(row("force push rules", "Force pushes are refused on main.", ["no-force-push"]).hasTopic, true);
});

test("only a request of fewer than three significant words is a bare continuation, measured on the text the ranker scores", () => {
	for (const query of ["ok", "procedi", "давай дальше", "fix typo", "grazie mille", "write a haiku", "", "go on, do it", "继续", "ok ok ok ok"]) assert.equal(bareContinuation(query), true, query);
	for (const query of ["What should I do next?", "which is the best model here?", "fix the gateway cache", "Почему страница входа ломается?", "alpha beta gamma"]) assert.equal(bareContinuation(query), false, query);
	// Words beyond the ranker's head and tail windows are not read, by the ranker or by this test.
	const gap = " ".repeat(4_000);
	assert.equal(bareContinuation(`ok${gap}alpha beta gamma delta${gap}ok`), true);
	assert.equal(bareContinuation(`alpha beta gamma${gap}ok`), false);
	assert.equal(bareContinuation(`ok${gap}alpha beta gamma`), false);
});
