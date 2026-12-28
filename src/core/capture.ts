/**
 * Deterministic, model-free capture-cue detection — the counter to the structural weakness of a
 * purely explicit memory (the agent forgets to call `remember`). Scans a user message for phrasing
 * that signals a durable preference/convention/instruction, and returns a candidate the extension
 * can either persist (only for direct, explicit user intent) or surface as a gentle candidate.
 *
 * No LLM, no network: just cues. A cue is auto-eligible only when the persistence request starts
 * the user's own sentence; a quoted example alone prompts neither a write nor a save suggestion.
 */

import { memoryExcerpt, type MemoryKind } from "./memory.ts";

export interface CaptureCue {
	/** The cued sentence (trimmed, length-capped) — quoted back in the nudge. */
	snippet: string;
	/** The suggested memory kind for the candidate. */
	kind: MemoryKind;
	/** Capture is always provisional in the native active session, regardless of durability wording. */
	term: "session";
	/** True only for a sentence-initial EXPLICIT persist-intent phrase ("from now on", "remember
	 *  that", "for future reference") — as opposed to casual "always/never"/"I prefer" or a cue
	 *  quoted inside a report. AUTO may capture only this high-confidence class, session-locally. */
	strong: boolean;
	/** A mention or a refusal is not a request, even for an optional save prompt. */
	mentionOnly?: true;
	/** The durable fact with the cue phrase removed when it can be done deterministically. */
	candidate: string;
}

export type CaptureMode = "auto" | "prompt" | "off";

/** Automatic capture is limited to direct, explicit user intent. `prompt` keeps the old nudge-only
 * behaviour; `off` disables both detection and capture. Invalid values fail back to the safe,
 * useful default instead of silently disabling memory. */
export function captureMode(env: NodeJS.ProcessEnv = process.env): CaptureMode {
	const configured = env.PI_PERSONA_MIND_CAPTURE?.trim().toLowerCase();
	return configured === "prompt" || configured === "off" ? configured : "auto";
}

interface CuePattern {
	re: RegExp;
	kind: MemoryKind;
}

// Ordered by specificity: the first match wins and picks the kind.
const CUES: CuePattern[] = [
	{ re: /\b(?:architectural\s+decision|durable\s+decision|permanent\s+convention|stable\s+invariant|decisione\s+architetturale|decisione\s+durevole|convenzione\s+permanente|invariante\s+stabile)\b/i, kind: "rationale" },
	{ re: /\b(?:always|never)\b/i, kind: "convention" },
	{ re: /\b(?:i\s+prefer|i'd\s+prefer|prefer\s+that|from\s+now\s+on|going\s+forward|in\s+(?:the\s+)?future|preferisco|preferirei|da\s+ora\s+in\s+poi|da\s+questo\s+momento|d['’]ora\s+in\s+poi|in\s+futuro|per\s+il\s+futuro)\b/i, kind: "preference" },
	{ re: /\b(?:remember(?:\s+that)?|keep\s+in\s+mind|note\s+that|don'?t\s+forget|for\s+future\s+reference|commit\s+(?:this\s+)?to\s+memory|ricorda(?:ti)?(?:\s+(?:che|di))?|tieni\s+(?:a\s+mente|presente)|nota\s+che|non\s+dimentica(?:re|rti)|memorizza|segnati|conserva\s+in\s+memoria|salva(?:lo)?\s+(?:in|nella)\s+memoria)\b/i, kind: "note" },
	{ re: /\b(?:the\s+user\s+is|i\s+am\s+(?:on|using)|i'm\s+(?:on|using)|we\s+use|my\s+\w+\s+is|io\s+uso|uso\s+\w+|usiamo)\b/i, kind: "preference" },
];

const MAX_SNIPPET = 200;

const DIRECT_DECISION_OWNER = /^\s*(?:we\b|i\b|this\s+project\b|for\s+this\s+project\b|abbiamo\b|ho\b|questo\s+progetto\b|per\s+questo\s+progetto\b)/i;
const DURABLE_WORD = /\b(?:durable|permanent|stable|durevole|permanente|stabile)\b/i;
const DECISION_WORD = /\b(?:architectural\s+decision|decision|convention|invariant|decisione\s+architetturale|decisione|convenzione|invariante)\b/i;
const DECISION_ACTION = /\b(?:decided|chosen|chose|adopted|established|made|set|abbiamo\s+(?:deciso|scelto|adottato|stabilito|definito)|ho\s+(?:deciso|scelto|adottato|stabilito|definito))\b/i;
const REPORTED_DECISION = /^\s*(?:i\s+(?:saw|noticed|read|heard|observed|found|learned)\b|ho\s+(?:visto|notato|letto|sentito|osservato|scoperto|appreso)\b|mi\s+sono\s+accort[oa]\b)/i;

function isDirectDurableDecision(sentence: string): boolean {
	if (REPORTED_DECISION.test(sentence) || !DIRECT_DECISION_OWNER.test(sentence) || !DURABLE_WORD.test(sentence) || !DECISION_WORD.test(sentence)) return false;
	const action = DECISION_ACTION.exec(sentence);
	if (action === null) return false;
	const colon = sentence.indexOf(":");
	// Reject negation anywhere in a premise that extraction would discard. Otherwise inspect
	// only before the adoption verb: a negative fact remains eligible and keeps its wording.
	const premiseEnd = colon >= 0 && sentence.slice(colon + 1).trim() ? colon : action.index;
	return !/\b(?:never|not|non|mai|decided\s+against)\b|n['’]t\b/i.test(sentence.slice(0, premiseEnd));
}

const QUOTES = new Map([['"', '"'], ["'", "'"], ["“", "”"], ["‘", "’"], ["«", "»"]]);

/** Keep quoted material with its introduction. An inner sentence cannot start a
 * direct request, and an explicitly requested quoted value must stay intact. */
function sentences(text: string) {
	// Foreign/quoted material is data, not the user's own persistence request. Parse Markdown fences
	// linearly so an unclosed fence also consumes the rest; a regex that requires a closing ``` would
	// turn malformed pasted code into durable memory. Four-space/tab-indented code is data too.
	let fence: { char: "`" | "~"; width: number } | undefined;
	const prose: string[] = [];
	for (const line of text.split(/\r?\n/)) {
		const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
		if (fence) {
			if (marker?.[0] === fence.char && marker.length >= fence.width) fence = undefined;
			continue;
		}
		if (marker) {
			fence = { char: marker[0] as "`" | "~", width: marker.length };
			continue;
		}
		if (/^(?: {4,}|\t)/.test(line) || /^\s*>/.test(line)) continue;
		prose.push(line);
	}
	const body = prose.join("\n");
	// An apostrophe inside a contraction cannot close a quotation.
	let lastApostrophe = -1;
	for (const match of body.matchAll(/'(?![\p{L}\p{N}])/gu)) lastApostrophe = match.index;
	const parts: { text: string; direct: string }[] = [];
	let start = 0, plainStart = 0;
	let close: string | undefined;
	let plain: string[] = [];
	function finish(end: number) {
		const text = body.slice(start, end).trim();
		if (!close) plain.push(body.slice(plainStart, end));
		if (text) parts.push({ text, direct: plain.join(" ").trim() });
		start = plainStart = end;
		plain = [];
	}
	for (let i = 0; i < body.length; i++) {
		const at = i;
		// Treat each Markdown backtick run as one delimiter, including inside a span.
		if (body[i] === "`") while (body[i + 1] === "`") i++;
		const ch = body.slice(at, i + 1);
		if (close) {
			if (ch !== close || ((ch === "'" || ch === "’") && /[\p{L}\p{N}]/u.test(body[i + 1] ?? ""))) continue;
			close = undefined;
			plainStart = i + 1;
			// Punctuation inside a quoted value is not a boundary: in “Ship it!”
			// does not mean approval, the qualification belongs to the same fact.
			if (!/[.!?]/.test(body[at - 1] ?? "")) continue;
			const next = body.slice(i + 1).trimStart();
			if (!REFUSAL.test(next) && !WITHDRAWAL.test(next) && !CUE_PREFIXES.some(prefix => prefix.re.test(next))) continue;
		} else if (ch.startsWith("`") || (QUOTES.has(ch) && (at === 0 || /[\s([{=:]/.test(body[at - 1]!)))) {
			// A year elision with no closing quote ('90, '90s, '24) isn't reported speech.
			if (ch === "'" && i >= lastApostrophe && /^\d{2}s?\b/i.test(body.slice(i + 1, i + 5))) continue;
			plain.push(body.slice(plainStart, at));
			close = QUOTES.get(ch) ?? ch;
			continue;
		} else if (ch !== "\n" && !/[.!?]/.test(ch)) continue;
		if (ch === "\n" || /\s/.test(body[i + 1] ?? "")) finish(i + 1);
	}
	finish(body.length);
	return parts;
}

const REFUSAL = /^(?:(?:please\s+)?(?:never|do not|don['’]t)\s+(?:remember|save|store|keep in mind)|non\s+(?:memorizzare|salvare|ricordare))\b/i;
const WITHDRAWAL = /^(?:(?:do not|don['’]t) (?:save|store|remember) (?:this|that|it)|non (?:salvarlo|memorizzarlo|ricordarlo))[.!]?$/i;

const CUE_PREFIXES: readonly { re: RegExp; explicit: boolean }[] = [
	{ re: /^\s*(?:please\s+)?(?:remember(?:\s+that)?|keep\s+in\s+mind(?:\s+that)?|don'?t\s+forget(?:\s+that)?|for\s+future\s+reference|commit\s+(?:this\s+)?to\s+memory(?:\s+that)?)(?![\p{L}\p{M}\p{N}_])/iu, explicit: true },
	{ re: /^\s*(?:i\s+(?:want|need)\s+you\s+to\s+remember(?:\s+that)?)(?![\p{L}\p{M}\p{N}_])/iu, explicit: true },
	{ re: /^\s*(?:from\s+now\s+on|going\s+forward|in\s+the\s+future)(?![\p{L}\p{M}\p{N}_])/iu, explicit: true },
	{ re: /^\s*(?:per\s+favore\s+)?(?:ricorda(?:ti)?(?:\s+(?:che|di))?|tieni\s+(?:a\s+mente|presente)(?:\s+che)?|non\s+dimentica(?:re|rti)(?:\s+che)?|memorizza(?:\s+che)?|segnati(?:\s+che)?|conserva\s+in\s+memoria(?:\s+che)?|salva(?:lo)?\s+(?:in|nella)\s+memoria(?:\s+che)?)(?![\p{L}\p{M}\p{N}_])/iu, explicit: true },
	{ re: /^\s*(?:voglio\s+che\s+tu\s+ricordi(?:\s+che)?)(?![\p{L}\p{M}\p{N}_])/iu, explicit: true },
	{ re: /^\s*(?:da\s+ora\s+in\s+poi|da\s+questo\s+momento|d['’]ora\s+in\s+poi|in\s+futuro|per\s+il\s+futuro)(?![\p{L}\p{M}\p{N}_])/iu, explicit: true },
	{ re: /^\s*(?:i(?:'d)?\s+prefer|prefer\s+that|preferisco|preferirei)(?![\p{L}\p{M}\p{N}_])/iu, explicit: false },
	{ re: /^\s*(?:note\s+that|nota\s+che)(?![\p{L}\p{M}\p{N}_])/iu, explicit: false },
];

function candidateFor(sentence: string, prose: string): { text: string; explicit: boolean } {
	// A Markdown/list marker is presentation owned by the user, not part of the requested fact.
	// Block quotes were already excluded by `sentences`, so accepting a bullet here does not turn
	// quoted foreign material into an automatic write.
	const bullet = /^\s*(?:(?:[-+*])\s+(?:\[[ xX]\]\s+)?|(?:\d+[.)])\s+)/;
	const direct = sentence.replace(bullet, "");
	if (isDirectDurableDecision(prose.replace(bullet, "")) && isDirectDurableDecision(direct)) {
		const colon = direct.indexOf(":");
		const afterColon = colon >= 0 ? direct.slice(colon + 1).trim() : "";
		const text = afterColon || direct;
		return { text, explicit: /[\p{L}\p{N}]/u.test(text) };
	}
	// "Always remember" reinforces consent; stripping "never" would reverse a refusal.
	const withoutAlways = direct.replace(/^\s*always\s+/i, "");
	for (const prefix of CUE_PREFIXES) {
		const match = prefix.re.exec(withoutAlways);
		if (!match) continue;
		const text = withoutAlways.slice(match[0].length).trim().replace(/^[,;:\-]\s*/, "");
		return { text: text || direct, explicit: prefix.explicit && /[\p{L}\p{N}]/u.test(text) };
	}
	return { text: direct, explicit: false };
}

/** Every durable cue in direct user prose, capped so a hostile/accidental wall of cues cannot turn
 * one input into an unbounded write burst. */
export function detectCaptureCues(userText: string): CaptureCue[] {
	if (typeof userText !== "string" || !userText.trim()) return [];
	const found: CaptureCue[] = [];
	const mentions: CaptureCue[] = [];
	const parts = sentences(userText);
	for (const [index, { text: sentence, direct }] of parts.entries()) {
		if (WITHDRAWAL.test(sentence) || WITHDRAWAL.test(parts[index + 1]?.text ?? "")) continue;
		for (const cue of CUES) {
			if (!cue.re.test(sentence)) continue;
			const snippet = memoryExcerpt(sentence, MAX_SNIPPET);
			if (REFUSAL.test(direct) || (direct !== sentence && !CUES.some(pattern => pattern.re.test(direct)))) {
				if (mentions.length < 4) mentions.push({ snippet, kind: cue.kind, term: "session", strong: false, candidate: sentence, mentionOnly: true });
				break;
			}
			const candidate = candidateFor(sentence, direct);
			const strong = candidate.explicit && !/\?[!?]*$/.test(sentence);
			if (found.some(prior => prior.kind === cue.kind && prior.strong === strong && prior.candidate === candidate.text)) break;
			found.push({ snippet, kind: cue.kind, term: "session", strong, candidate: candidate.text });
			break;
		}
		if (found.length >= 4) break;
	}
	return [...found, ...mentions].slice(0, 4);
}

/** The first durable cue in `userText`, or null. Returns the cued sentence + a suggested kind. */
export function detectCaptureCue(userText: string): CaptureCue | null {
	return detectCaptureCues(userText)[0] ?? null;
}
