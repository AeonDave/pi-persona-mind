// Replay recorded SDK counters only. No private inputs, provider access or model code.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const input = readFileSync(new URL("cache.json", import.meta.url), "utf8").replaceAll("\r\n", "\n");
assert.equal(createHash("sha256").update(input).digest("hex"), "ca74de174b6a32fd0a3958e02d702455cea76cbf0a9c3a6677eb736982f73a91");
const { rows, rates, tools, pin } = JSON.parse(input);
assert.equal(pin, "claude-pro-max-native/claude-sonnet-5-5");
assert.equal(tools, 21);
assert.equal(rows.length, 12);
for (const [index, row] of rows.entries()) {
	assert.equal(row.i, Math.floor(index / 2));
	assert.equal(row.arm, (row.i + index) % 2 === 0 ? "control" : "adaptive");
	assert.equal(row.calls.length, 4);
	assert.deepEqual(row.correct, [true, true, true, true]);
	assert.equal(new Set(row.calls.map(c => c.system)).size, 1);
	for (const [stage, call] of row.calls.entries()) {
		assert.equal(call.stage, stage);
		const usd = (call.in * rates.input + call.out * rates.output + call.read * rates.cacheRead + call.write * rates.cacheWrite) / 1e6;
		assert.ok(Math.abs(usd - call.estimate) < 1e-10);
		assert.equal(call.tokens, call.in + call.out + call.read + call.write);
		assert.ok(call.tokens > 0);
		assert.equal(call.fullPrefix, row.arm === "adaptive" && (stage === 1 || stage === 2));
		assert.equal(call.noise, row.i >= 2 && row.arm === "control");
		assert.equal(call.refAt, call.fullPrefix ? row.calls[0].refAt : stage * 3 + 1);
	}
}
function statistics(calls) {
	const sum = key => calls.reduce((total, c) => total + c[key], 0);
	return { calls: calls.length, usd: sum("estimate"), tokens: sum("tokens"), reads: sum("read"), writes: sum("write") };
}
for (const arm of ["control", "adaptive"]) {
	const sessions = rows.filter(r => r.arm === arm);
	const calls = sessions.flatMap(s => s.calls);
	const repeated = sessions.flatMap(s => s.calls.slice(1, 3));
	console.log(arm, {
		total: statistics(calls), perAccepted: statistics(calls).usd / sessions.length,
		first: statistics(sessions.map(s => s.calls[0])), repeated: statistics(repeated),
		cleanRepeated: statistics(repeated.slice(0, 4)), noisyRepeated: statistics(repeated.slice(4)),
		afterChange: statistics(sessions.map(s => s.calls[3])),
	});
}
