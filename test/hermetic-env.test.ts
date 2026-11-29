import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Worker } from "node:worker_threads";

const REPO_ROOT = process.cwd();

test("test preload pins the SDK agent directory and cleans up its sandbox", () => {
	const output = execFileSync(process.execPath, [
		"--import", "tsx",
		"--import", "./test/setup/hermetic-env.ts",
		"--input-type=module",
		"-e",
		'import { getAgentDir } from "@earendil-works/pi-coding-agent"; console.log(JSON.stringify({ sdkDir: getAgentDir(), projectDir: process.env.PI_AGENT_DIR }));',
	], {
		cwd: REPO_ROOT,
		env: {
			...process.env,
			PI_AGENT_DIR: path.join(REPO_ROOT, "poisoned-project-agent-dir"),
			PI_CODING_AGENT_DIR: path.join(REPO_ROOT, "poisoned-sdk-agent-dir"),
		},
		encoding: "utf8",
	});
	const { sdkDir, projectDir } = JSON.parse(output.trim()) as { sdkDir: string; projectDir: string };
	assert.equal(sdkDir, projectDir, "the SDK and pi-persona alias must use the same sandbox");
	assert.ok(sdkDir.startsWith(os.tmpdir()), `expected a temp sandbox, got ${sdkDir}`);
	assert.notEqual(sdkDir, path.join(REPO_ROOT, "poisoned-sdk-agent-dir"));
	assert.equal(existsSync(sdkDir), false, `sandbox must be removed on exit: ${sdkDir}`);
});

test("worker preloads inherit the test process profile and leave its cleanup to that process", { timeout: 15_000 }, async ({ signal }) => {
	const profile = process.env.PI_CODING_AGENT_DIR;
	assert.ok(profile);
	const root = mkdtempSync(path.join(os.tmpdir(), "mind-worker-preload-"));
	try {
		const script = path.join(root, "worker.cjs");
		writeFileSync(script, `
			const { parentPort } = require("node:worker_threads");
			parentPort.postMessage([process.env.PI_AGENT_DIR, process.env.PI_CODING_AGENT_DIR]);
			parentPort.on("message", () => {});
		`);
		const worker = new Worker(script, { env: { ...process.env, TEMP: root, TMP: root, TMPDIR: root } });
		const [workerProfile] = await once(worker, "message", { signal }).finally(() => worker.terminate());
		assert.deepEqual(workerProfile, [profile, profile]);
		assert.ok(existsSync(profile), "terminating the worker must leave the test process profile intact");
		assert.deepEqual(readdirSync(root).filter((name) => name.startsWith("pi-mind-test-agent-")), []);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
