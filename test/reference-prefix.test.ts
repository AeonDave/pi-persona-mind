import assert from "node:assert/strict";
import { test } from "node:test";
import type { ContextWithSystemEvent } from "@earendil-works/pi-coding-agent";
import { ReferencePrefix } from "../src/extension/reference-anchor.ts";

type Message = ContextWithSystemEvent["messages"][number];

const user = (timestamp: number): Message => ({ role: "user", content: `prompt ${timestamp}`, timestamp });
const custom = (timestamp: number): Message => ({
	role: "custom", customType: "note", content: `note ${timestamp}`, display: false, timestamp,
});
const summary = (timestamp: number): Message => ({
	role: "compactionSummary", summary: "older history", tokensBefore: 1, timestamp,
});

const live = (): boolean => true;

/** Seeds the placement hint with a first user trigger at index 0. */
function seeded(text = "reference", current: () => boolean = live): ReferencePrefix {
	const prefix = new ReferencePrefix();
	assert.equal(prefix.position([user(10)], 0, text, current), 0);
	return prefix;
}

// Turn two of a conversation: the historical user message at 0, the new trigger at 2.
const turnTwo: readonly Message[] = [user(10), custom(15), user(20)];

test("an unchanged, current reference stays at the prior user boundary and keeps doing so", () => {
	const prefix = seeded();
	assert.equal(prefix.position(turnTwo, 2, "reference", live), 0);
	assert.equal(prefix.position([...turnTwo, custom(25), user(30)], 4, "reference", live), 0);
});

test("a mutated reference moves to the trigger and becomes the new anchor", () => {
	const prefix = seeded();
	assert.equal(prefix.position(turnTwo, 2, "changed", live), 2);
	assert.equal(prefix.position([...turnTwo, custom(25), user(30)], 4, "changed", live), 2);
});

test("a revoked prior current() forces the trigger, using the closure of the previous call", () => {
	let valid = true;
	const prefix = seeded("reference", () => valid);
	valid = false;
	assert.equal(prefix.position(turnTwo, 2, "reference", live), 2);
});

test("a different user in the old slot with the same timestamp cannot inherit placement", () => {
	const prefix = seeded();
	const replacement: Message = { role: "user", timestamp: 10, content: "other task" };
	assert.equal(prefix.position([replacement, custom(15), user(20)], 2, "reference", live), 2);
});

test("an anchor that was shifted, filtered or replaced falls back to the trigger", () => {
	const shifted = seeded();
	assert.equal(shifted.position([user(5), user(10), user(20)], 2, "reference", live), 2, "other user message in the old slot");
	const retyped = seeded();
	assert.equal(retyped.position([custom(10), custom(15), user(20)], 2, "reference", live), 2, "old slot is no longer a user message");
	const filtered = seeded();
	assert.equal(filtered.position([user(20)], 0, "reference", live), 0, "old index is not before the trigger");
});

test("clear drops the hint", () => {
	const prefix = seeded();
	prefix.clear();
	assert.equal(prefix.position(turnTwo, 2, "reference", live), 2);
});

test("custom triggers and compaction summaries are returned as-is and never reuse the historical index", () => {
	for (const trigger of [custom(20), summary(20)]) {
		const prefix = seeded();
		assert.equal(prefix.position([user(10), custom(15), trigger], 2, "reference", live), 2);
		// The non-user call also dropped the hint: a later user trigger starts afresh.
		assert.equal(prefix.position([user(10), custom(15), trigger, user(30)], 3, "reference", live), 3);
	}
});

test("an out-of-range trigger is returned unchanged and drops the hint", () => {
	const prefix = seeded();
	assert.equal(prefix.position(turnTwo, 7, "reference", live), 7);
	assert.equal(prefix.position(turnTwo, 2, "reference", live), 2);
});

test("empty then non-empty text starts fresh at the trigger; empty clears an existing hint", () => {
	const fresh = new ReferencePrefix();
	assert.equal(fresh.position([user(10)], 0, "", live), 0);
	assert.equal(fresh.position(turnTwo, 2, "reference", live), 2);

	const prefix = seeded();
	assert.equal(prefix.position(turnTwo, 2, "", live), 2);
	assert.equal(prefix.position([...turnTwo, custom(25), user(30)], 4, "reference", live), 4);
});
