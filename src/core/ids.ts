/**
 * Content-addressed identity for mind entries.
 *
 * An entry's id is derived from its meaning (kind + normalized text + tag set), not from a
 * random uuid or a counter. Two consequences follow for free: re-recording the same fact
 * produces the same id (so a `remember` becomes an idempotent update-in-place, never a
 * duplicate), and the id is a stable, citable handle for `recall`/`forget`.
 */

import { createHash } from "node:crypto";

/** Collapse trivial variation so the "same fact" hashes to the same id: trim, single-space, lowercase. */
export function normalizeText(text: string): string {
	return text.trim().replace(/\s+/g, " ").toLowerCase();
}

/** Normalize a tag set: trim, lowercase, drop empties, dedup, sort — order-independent. */
export function normalizeTags(tags: readonly string[]): string[] {
	return [...new Set(tags.map((t) => t.trim().toLowerCase()).filter(Boolean))].sort();
}

/**
 * Keep the historical tag serialization for ordinary inputs so existing ids remain stable. Once a
 * tag contains a delimiter that the legacy comma-join cannot represent unambiguously, switch the
 * whole material to a versioned JSON encoding. The leading control marker is excluded from the
 * legacy branch, so the two encodings cannot collide.
 */
function materialFor(kind: string, text: string, tags: readonly string[]): string {
	const legacySafe = ![kind, text, ...tags].some((value) => value.includes("\0") || value.includes("\u0001")) && !tags.some((tag) => tag.includes(","));
	if (legacySafe) return `${kind}\0${text}\0${tags.join(",")}`;
	return `\u0001v2\0${JSON.stringify([kind, text, tags])}`;
}

function digest(material: string): string {
	return createHash("sha256").update(material).digest("hex").slice(0, 12);
}

/** The original v1 digest, retained for reading and addressing migrated records. */
export function legacyContentId(kind: string, text: string, tags: readonly string[]): string {
	const normalizedText = normalizeText(text);
	const normalizedTags = normalizeTags(tags);
	return digest(`${kind}\0${normalizedText}\0${normalizedTags.join(",")}`);
}

/** A 12-char lowercase-hex content id over (kind, normalized text, normalized tag set). */
export function contentId(kind: string, text: string, tags: readonly string[]): string {
	const material = materialFor(kind, normalizeText(text), normalizeTags(tags));
	return digest(material);
}

/**
 * IDs that may refer to this semantic content across the v1/v2 encoding boundary. The set has one
 * member for ordinary inputs (v1 and v2 are identical there), and two for delimiter-bearing inputs.
 */
export function compatibleContentIds(kind: string, text: string, tags: readonly string[]): string[] {
	const current = contentId(kind, text, tags);
	const legacy = legacyContentId(kind, text, tags);
	return current === legacy ? [current] : [current, legacy];
}
