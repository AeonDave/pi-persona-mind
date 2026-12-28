/** Deterministic lexical and repository-path ranking; tags are the only explicit semantic bridge. */

import type { MemoryEntry, MemoryKind } from "./memory.ts";

// Explicit recall queries already fit in one window. A full turn can put its question after context.
const QUERY_WINDOW_CHARS = 512;
const STOP_WORDS = new Set([
	"a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "how", "in", "into", "is", "it", "of", "on", "or", "the", "this", "to", "use", "what", "when", "where", "which", "with",
]);
const ITALIAN_FUNCTION_WORDS = new Set([
	"al", "alla", "alle", "allo", "agli", "ai", "che", "con", "da", "dal", "dalla", "dalle", "dei", "del", "della", "delle", "dello", "degli",
	"di", "e", "è", "gli", "il", "la", "le", "lo", "nel", "nella", "nelle", "nello", "per", "su", "sul", "sulla", "un", "una", "uno",
]);
const NEGATION_AND_EXCEPTION = new Set(["except", "never", "no", "not", "only", "unless", "without", "eccetto", "mai", "non", "senza", "solo", "soltanto", "tranne"]);
const KIND_PRIORITY: Record<MemoryKind, number> = { objective: -1, invariant: 0, preference: 1, convention: 2, rationale: 3, gotcha: 4, note: 5 };

export interface RetrievalSource {
	text: string;
	tags?: readonly string[];
	id?: string;
}

export interface RetrievalRank<T> {
	entry: T;
	score: number;
	/** A subject match for automatic context; never a filter on explicit recall. */
	hasTopic: boolean;
	textTerms: string[];
	tagTerms: string[];
	pathMatches: string[];
	/** Matched query terms that used a weaker identifier, vowel-accent or word-ending bridge. */
	normalizedTerms: string[];
}

/** Do not widen a path or a numbered subject to a different file or release,
 * even when none of the selected facts matched that part of the query. */
export function hasSpecificIdentifier(query: string): boolean {
	const bounded = boundedQuery(query);
	return /\p{N}/u.test(bounded) || repositoryPaths(bounded).length > 0;
}

/** Exact subject evidence already found by the ranker. Modifiers alone cannot link two facts. */
export function exactSubjects(row: RetrievalRank<unknown>): string[] {
	return [...row.textTerms, ...row.tagTerms].filter(term =>
		!row.normalizedTerms.includes(term) && !NEGATION_AND_EXCEPTION.has(term) && !/^\d$/.test(term));
}

/** A subject term matching more than half of a store this large tells its entries apart less well. */
const COMMON_TERM_MIN_ENTRIES = 8;

function compareStrings(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}

const EAST_ASIAN = String.raw`\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}`;
const TOKEN_SEGMENTS = new RegExp([
	`[${EAST_ASIAN}]+`,
	String.raw`[vV]?\d+(?:\.\d+)+(?:-[\p{L}\p{N}\-]+(?:\.[\p{L}\p{N}\-]+)*)?(?:\+[\p{L}\p{N}\-]+(?:\.[\p{L}\p{N}\-]+)*)?`,
	String.raw`[\p{L}\p{N}][[\p{L}\p{N}\p{M}]--[${EAST_ASIAN}]]*`,
].join("|"), "gv");
const EAST_ASIAN_START = new RegExp(`^[${EAST_ASIAN}]`, "u");
// Non-ASCII punctuation cannot occur inside the version, identifier or path atoms.
const CJK_PUNCTUATION = String.raw`[\p{P}--\p{ASCII}]`;
const CJK_PROSE = `[${EAST_ASIAN}${CJK_PUNCTUATION}]`;
const CJK_HEAD = new RegExp(`^${CJK_PROSE}*[${EAST_ASIAN}]${CJK_PUNCTUATION}`, "v");
const CJK_TAIL = new RegExp(`${CJK_PUNCTUATION}[${EAST_ASIAN}]${CJK_PROSE}*$`, "v");
const CJK_RUN = new RegExp(`^[${EAST_ASIAN}]+$`, "u");
const LATIN = /^\p{Script=Latin}+$/u;
// Written without spaces between words: a run of letters and marks is a clause there, not a word.
// These scripts split at combining marks, so a query can still match part of a clause.
const UNSPACED = /[\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\p{Script=Tai_Le}\p{Script=New_Tai_Lue}\p{Script=Tai_Tham}\p{Script=Tai_Viet}\p{Script=Javanese}\p{Script=Balinese}]/u;

/** Unicode word, version and East Asian bigram tokens; shared by every lexical comparison in Mind. */
function lexicalWords(value: string): string[] {
	const segments = value.normalize("NFC").match(TOKEN_SEGMENTS) ?? [];
	const result: string[] = [];
	for (const segment of segments) {
		if (!EAST_ASIAN_START.test(segment)) {
			if (UNSPACED.test(segment)) result.push(...(segment.match(/[\p{L}\p{N}]+/gu) ?? []));
			else result.push(segment);
			continue;
		}
		const chars = [...segment];
		if (chars.length < 2) { result.push(segment); continue; }
		for (let index = 0; index < chars.length - 1; index++) result.push(`${chars[index]}${chars[index + 1]}`);
	}
	return result;
}

/** Fold vowel diacritics only: consonants such as ñ stay distinct (año must not match ano). */
function foldVowels(value: string): string {
	if (/^[\x00-\x7f]*$/.test(value)) return value;
	return value.normalize("NFD").replace(/([aeiouy])[\u0300-\u036f]+/g, "$1").normalize("NFC");
}

function components(word: string): string[] {
	// Numeric identifiers/hashes/versions are exact atoms, never word-expansion sources.
	if (/\p{N}/u.test(word) || /^[a-f\d]{8,}$/i.test(word)) return [word.toLowerCase()];
	if (/^[\x00-\x7f]*$/.test(word)) {
		return word.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/([A-Z])([A-Z][a-z])/g, "$1 $2").toLowerCase().split(" ");
	}
	return word.replace(/(\p{Ll})(\p{Lu})/gu, (match, a: string, b: string) => LATIN.test(match) ? `${a} ${b}` : match)
		.replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, (match, a: string, b: string) => LATIN.test(match) ? `${a} ${b}` : match)
		.split(" ").map((part) => foldVowels(part.toLowerCase()));
}

/** stem: the first four letters when the term can take the word-ending bridge. */
interface QueryTerm { original: string; components: readonly string[]; topic: boolean; stem?: string }

// One alphabetic script per word: a bridge never crosses scripts, and unlisted scripts stay exact-only.
const STEM_SCRIPTS = ["Latin", "Cyrillic", "Greek", "Armenian", "Georgian"].map((script) => new RegExp(`^\\p{Script=${script}}+$`, "u"));

/**
 * Word-ending bridge for inflected languages, with no word list: one form extends the other by a
 * short ending (deploy/deployment, port/ports), or both differ only in a one- or two-letter ending
 * after a shared stem of five letters (миграция/миграцию). Versions, identifiers with digits,
 * mixed-script words and East Asian bigrams are never bridged. No length rule can tell test/tests
 * from model/mode, so a bridged word is never a topic match: in automatic context it ranks after
 * every topic match and before the unmatched rows, and an explicit recall lists it last.
 */
function sharesStem(a: string, b: string): boolean {
	const script = STEM_SCRIPTS.find((pattern) => pattern.test(a));
	if (!script?.test(b)) return false;
	const left = [...a];
	const right = [...b];
	const shorter = Math.min(left.length, right.length);
	if (shorter < 4) return false;
	let shared = 0;
	while (shared < shorter && left[shared] === right[shared]) shared++;
	const longerRest = Math.max(left.length, right.length) - shared;
	if (shared === shorter) return shared >= 5 ? longerRest <= 4 : longerRest <= 1;
	return shared >= 5 && longerRest <= 2;
}

function stemMatch(term: QueryTerm, vocabulary: ReadonlySet<string>): boolean {
	if (term.stem === undefined) return false;
	for (const word of vocabulary) if (word.startsWith(term.stem) && sharesStem(term.original, word)) return true;
	return false;
}

function boundedQuery(query: string): string {
	if (query.length <= 2 * QUERY_WINDOW_CHARS) return query;
	// Drop partial tokens at the cuts so part of a version, path or identifier cannot become a hit.
	const head = query.slice(0, QUERY_WINDOW_CHARS);
	const tail = query.slice(-QUERY_WINDOW_CHARS);
	const completeHead = /\s/u.test(query[QUERY_WINDOW_CHARS]!) ? head : head.replace(/\S+$/u, (cut) => cut.match(CJK_HEAD)?.[0] ?? "");
	const completeTail = /\s/u.test(query[query.length - QUERY_WINDOW_CHARS - 1]!) ? tail : tail.replace(/^\S+/u, (cut) => cut.match(CJK_TAIL)?.[0] ?? "");
	// Without even a punctuation boundary, keep complete bigrams only if the entire run is CJK.
	// Looking just at the two visible slices could mistake a long version suffix for prose.
	if (!completeHead && !completeTail && EAST_ASIAN_START.test(query) && CJK_RUN.test(query)) return `${head} ${tail}`;
	return `${completeHead} ${completeTail}`;
}

function queryTerms(query: string): QueryTerm[] {
	const seen = new Map<string, QueryTerm>();
	const tokens = lexicalWords(query);
	// Require more than one distinct prose cue: lowercase "ai" or "di" is also a technical keyword.
	const italianCues = new Set(tokens.filter((word) => word !== word.toUpperCase() && ITALIAN_FUNCTION_WORDS.has(word.toLowerCase())).map((word) => word.toLowerCase()));
	for (const word of tokens) {
		const term = word.toLowerCase();
		if (STOP_WORDS.has(term) && !NEGATION_AND_EXCEPTION.has(term)) continue;
		// In prose, articles and prepositions swamp technical terms. A lone term or acronym (e.g. DI) remains searchable.
		if (italianCues.size >= 2 && italianCues.has(term) && word !== word.toUpperCase()) continue;
		// A negation or an incidental digit can refine the ranking, but does not select a fact by
		// itself. A function-word list never decides that: "su" and "ai" are also subjects.
		const topic = !NEGATION_AND_EXCEPTION.has(term) && (tokens.length === 1 || !/^\d$/.test(term));
		const prior = seen.get(term);
		if (prior) prior.topic ||= topic;
		else {
			const letters = [...term];
			const stem = letters.length >= 4 && !NEGATION_AND_EXCEPTION.has(term) && STEM_SCRIPTS.some((script) => script.test(term)) ? letters.slice(0, 4).join("") : undefined;
			seen.set(term, { original: term, components: components(word), topic, ...(stem === undefined ? {} : { stem }) });
		}
	}
	return [...seen.values()];
}

function repositoryPaths(value: string): string[] {
	const segments = value.normalize("NFC").match(/[\p{L}\p{M}\p{N}+_@./\\-]+/gu) ?? [];
	const paths: string[] = [];
	for (const segment of segments) {
		if (!/[\\/]/.test(segment)) continue;
		const path = segment.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").replace(/\.+$/, "");
		if (path.includes("/")) paths.push(path.replace(/^\.\//, "").toLowerCase());
	}
	return paths;
}

function entryPathMatches(entry: RetrievalSource, paths: readonly string[]): string[] {
	if (paths.length === 0) return [];
	const words = entryWords(entry);
	const stored = words.paths ??= repositoryPaths(`${words.text} ${words.tagText}`);
	return paths.filter((path) => stored.some((candidate) => candidate === path || candidate.endsWith(`/${path}`)));
}

function vocabulary(value: string): { exact: ReadonlySet<string>; normalized: ReadonlySet<string> } {
	const exact = new Set<string>();
	const normalized = new Set<string>();
	for (const word of new Set(lexicalWords(value))) {
		// A plain lowercase ASCII word has no version tail and is its own component.
		if (/^[a-z]+$/.test(word)) {
			exact.add(word);
			normalized.add(word);
			continue;
		}
		// Expand only stored tail words: expanding queries would make partial versions match.
		const tail = word.match(/^[vV]?\d+(?:\.\d+)+[-+](.*)$/u)?.[1];
		// Tail qualifiers do not express negation; ordinary occurrences remain searchable.
		const tailWords = tail?.split(/[-+.]/).filter((part) => /^\p{L}+$/u.test(part))
			.flatMap(lexicalWords).filter((part) => !NEGATION_AND_EXCEPTION.has(part.toLowerCase())) ?? [];
		for (const token of [word, ...tailWords]) {
			exact.add(token.toLowerCase());
			for (const part of components(token)) normalized.add(part);
		}
	}
	return { exact, normalized };
}

type Vocabulary = ReturnType<typeof vocabulary>;
interface EntryWords { text: string; tagText: string; textWords: Vocabulary; tagWords: Vocabulary; paths?: string[] }

// Tokenizing a record costs more than matching it, and one prepared block ranks the same records
// several times. The cached words are checked against the record's current text and tags.
const ENTRY_WORDS = new WeakMap<RetrievalSource, EntryWords>();

function entryWords(entry: RetrievalSource): EntryWords {
	const tagText = (entry.tags ?? []).join(" ");
	const cached = ENTRY_WORDS.get(entry);
	if (cached && cached.text === entry.text && cached.tagText === tagText) return cached;
	const fresh: EntryWords = { text: entry.text, tagText, textWords: vocabulary(entry.text), tagWords: vocabulary(tagText) };
	ENTRY_WORDS.set(entry, fresh);
	return fresh;
}

/** textWeights: what each subject term matched in the text added to the score, so the caller can
 * discount the terms common to most of the store. A tag or path match is deliberate and keeps its weight. */
function rankItem<T extends RetrievalSource>(entry: T, terms: readonly QueryTerm[], paths: readonly string[]): RetrievalRank<T> & { textWeights: Map<string, number> } {
	if (terms.length === 0) {
		const pathMatches = entryPathMatches(entry, paths);
		return { entry, score: pathMatches.length * 12, hasTopic: pathMatches.length > 0, textTerms: [], tagTerms: [], pathMatches, normalizedTerms: [], textWeights: new Map() };
	}
	const { textWords, tagWords } = entryWords(entry);
	const textTerms: string[] = [];
	const tagTerms: string[] = [];
	const normalizedTerms: string[] = [];
	let lexicalScore = 0;
	let subject = false;
	const textWeights = new Map<string, number>();
	for (const term of terms) {
		const { original, components: parts, topic } = term;
		const negation = NEGATION_AND_EXCEPTION.has(original);
		let weight = 0;
		if (textWords.exact.has(original)) { textTerms.push(original); weight = negation ? 4 : 3; }
		else if (tagWords.exact.has(original)) { tagTerms.push(original); lexicalScore += negation ? 3 : 2; }
		else if (parts.every((part) => textWords.normalized.has(part))) {
			textTerms.push(original); normalizedTerms.push(original); weight = 1;
		} else if (parts.every((part) => tagWords.normalized.has(part))) {
			tagTerms.push(original); normalizedTerms.push(original); lexicalScore += 0.75;
		} else {
			// A word-ending match is too weak to be a topic match.
			if (stemMatch(term, textWords.exact)) { textTerms.push(original); normalizedTerms.push(original); lexicalScore += 0.5; }
			else if (stemMatch(term, tagWords.exact)) { tagTerms.push(original); normalizedTerms.push(original); lexicalScore += 0.4; }
			continue;
		}
		lexicalScore += weight;
		// A negation or a lone digit selects nothing, in the text or in a tag.
		if (!topic) continue;
		subject = true;
		if (weight > 0) textWeights.set(original, weight);
	}
	const pathMatches = entryPathMatches(entry, paths);
	const score = lexicalScore + pathMatches.length * 12;
	return { entry, score, hasTopic: subject || pathMatches.length > 0, textTerms, tagTerms, pathMatches, normalizedTerms, textWeights };
}

/**
 * A bare continuation ("ok", "procedi", "fix typo"): fewer than three significant words (ASCII words
 * of one or two letters aside) in the same bounded text the ranker scores. Only such a request may
 * borrow the ranking of an earlier one; a request with words of its own is a task of its own.
 */
export function bareContinuation(query: string): boolean {
	const significant = new Set(lexicalWords(boundedQuery(query)).map((word) => word.toLowerCase()).filter((word) => word.length > 2 || !/^[\x00-\x7f]*$/.test(word)));
	return significant.size < 3;
}

/**
 * The one order of automatic context: the rows the caller places first, the request's topic
 * matches by score, the caller's follow-ups, then every other row in rank order (a weaker positive
 * match such as a word-ending bridge first, then the caller's tie order). A cap or budget decides
 * how many rows stay; this order only decides which, so it never hides a row by itself.
 */
export function selectionOrder<T>(rows: readonly RetrievalRank<T>[], first: Iterable<T>, next: Iterable<T> = []): T[] {
	return [...new Set([...first, ...rows.filter((row) => row.hasTopic).map((row) => row.entry), ...next, ...rows.map((row) => row.entry)])];
}

type Relevance = Pick<RetrievalRank<unknown>, "hasTopic" | "score">;

/** Modifiers refine matches but cannot crowd the only subject out of a bounded page. */
export function compareRelevance(a: Relevance, b: Relevance): number {
	return Number(b.hasTopic) - Number(a.hasTopic) || b.score - a.score;
}

/** Rank generic text/tag entries; optional ties are resolved by the supplied domain comparator. */
export function rankRetrievalEntries<T extends RetrievalSource>(
	entries: readonly T[],
	query: string,
	tieBreak?: (a: T, b: T) => number,
): RetrievalRank<T>[] {
	const bounded = boundedQuery(query);
	const terms = queryTerms(bounded);
	const paths = [...new Set(repositoryPaths(bounded))];
	const ranked = entries.map((entry) => rankItem(entry, terms, paths));
	// Store-relative, so it needs no per-language word list: a word that most entries share
	// (an article, the project's own name) counts half, so a rarer word of the request ranks its
	// rows first. Order only: such a word is sometimes the subject, and a filler word of the request
	// ("how do I deploy") must not hide the rows about it. Small stores are left alone.
	if (entries.length >= COMMON_TERM_MIN_ENTRIES) {
		const spread = new Map<string, number>();
		for (const row of ranked) for (const term of row.textWeights.keys()) spread.set(term, (spread.get(term) ?? 0) + 1);
		for (const row of ranked) for (const [term, weight] of row.textWeights) if (spread.get(term)! * 2 > entries.length) row.score -= weight / 2;
	}
	return ranked.map(({ textWeights: _textWeights, ...row }) => row as RetrievalRank<T>).sort((a, b) => {
		const relevance = compareRelevance(a, b);
		if (relevance) return relevance;
		const tie = tieBreak?.(a.entry, b.entry) ?? 0;
		if (tie !== 0) return tie;
		return compareStrings(a.entry.id ?? "", b.entry.id ?? "");
	});
}

function dateTie(a: Pick<MemoryEntry, "lastSeenAt">, b: Pick<MemoryEntry, "lastSeenAt">): number {
	const aTime = Date.parse(a.lastSeenAt);
	const bTime = Date.parse(b.lastSeenAt);
	const aValid = Number.isFinite(aTime) ? aTime : Number.NEGATIVE_INFINITY;
	const bValid = Number.isFinite(bTime) ? bTime : Number.NEGATIVE_INFINITY;
	return bValid - aValid;
}

/** The empty-query order, also used to render a stable reference without allocating a second full ranking. */
export function compareMemoryOrder(a: MemoryEntry, b: MemoryEntry): number {
	const tie = KIND_PRIORITY[a.kind] - KIND_PRIORITY[b.kind] || dateTie(a, b);
	return tie !== 0 ? tie : compareStrings(a.id, b.id);
}

/**
 * Rank durable/working facts for a task or explicit recall. There is no synonym table, embedding,
 * or learned score: lexical matches (exact first, then the weaker identifier, accent and word-ending
 * bridges) and hand-authored tags explain every positive rank.
 */
export function rankMemoryEntries(entries: readonly MemoryEntry[], query: string): RetrievalRank<MemoryEntry>[] {
	return rankRetrievalEntries(entries, query, compareMemoryOrder);
}
