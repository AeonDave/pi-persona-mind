/**
 * Durable, cross-OS, concurrency-safe JSON persistence for pi-persona-mind's stores.
 *
 * A store is one JSON file rewritten in full. Without care, a crash mid-write leaves a torn
 * file that loads as a silent empty store (memory vanishes with no signal), and two writers
 * race with last-writer-wins. These primitives prevent both, using only the Node stdlib — no
 * native binding, no `flock`/`lockf` (so it works on Windows, unlike the POSIX-lock stores in
 * the Pi memory ecosystem):
 *
 *   1. {@link atomicWriteFile} — temp-in-same-dir → fsync → atomic rename. A crash before the
 *      rename leaves the prior file intact; never a partially-written store.
 *   2. {@link casUpdate} — the load→mutate→write runs inside a per-file advisory lockfile
 *      (`wx`/O_EXCL create, polled, with dead-local recovery for a crashed holder and an ownership
 *      token so a stolen hold is never wrongly released). No committed write is lost.
 *   3. {@link quarantineCorrupt} — a file that fails validation is moved aside to `*.corrupt-N`
 *      (never silently replaced with empty, which would present absence as current fact).
 *
 * The pattern is adapted from OpenLore's `atomic-store.ts` (clay-good/openlore, MIT).
 */

import { isUtf8 } from "node:buffer";
import { constants as fsConstants } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { copyFile, link, lstat, mkdir, open, rename, rmdir, unlink } from "node:fs/promises";
import { hostname } from "node:os";
import { performance } from "node:perf_hooks";
import { basename, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/** Every persisted store carries the monotonic compare-and-swap counter. */
export interface StoreFile<E> {
	version: number;
	updatedAt: string;
	/** Monotonic write counter: orders writes and lets an external reader detect change. */
	sequence: number;
	entries: E[];
}

/**
 * A tolerant read together with whether it saw every row. `complete` is false when the result may be
 * missing rows that exist on disk: rows hidden as invalid, a file quarantined to start empty, or an
 * existing backup that could not be used while the live file is absent. `reasons` says why.
 */
export interface StoreRead<E> {
	file: StoreFile<E>;
	complete: boolean;
	reasons: string[];
}

export interface StoreSnapshot<E> {
	store: StoreFile<E>;
	/** Binds the exact live bytes and store path, including same-sequence replacements. */
	fingerprint: string;
}

export class StoreConflictError extends Error {
	constructor() { super("memory store changed since preview; inspect and preview again"); this.name = "StoreConflictError"; }
}

/** Defensive defaults for out-of-band/corrupt stores. Normal stores are far smaller than these. */
export const DEFAULT_STORE_MAX_BYTES = 4 * 1024 * 1024;
export const DEFAULT_STORE_MAX_ENTRIES = 10_000;

// Lock tokens are process-local sequence values. Temp names use cryptographic randomness and are
// still opened with O_EXCL so a pre-created symlink can never be followed by a writer.
let lockSeq = 0;

// Invalid raw entries are retained only inside an update's private state. They are never returned by
// JsonStore.load(), but the next atomic rewrite can put them back verbatim instead of silently
// erasing data that the current validator does not understand yet.
const PRESERVED_INVALID_ENTRIES: unique symbol = Symbol("preservedInvalidEntries");
// Set on an empty store that stands in for data which exists but could not be read, so loadChecked()
// can tell it from a store that is genuinely empty. Never persisted.
const UNREAD_REASON: unique symbol = Symbol("unreadReason");
type InternalStoreFile<E> = StoreFile<E> & { [PRESERVED_INVALID_ENTRIES]?: unknown[]; [UNREAD_REASON]?: string };

/** What the `.bak` sidecar offers: nothing, a valid store, or a file that exists but cannot be used. */
type BackupRead<E> = { kind: "absent" } | { kind: "usable"; store: InternalStoreFile<E> } | { kind: "unusable"; reason: string };

export interface AtomicWriteOptions {
	/** Refresh the `.bak` sidecar from the current live file only when this returns true for its
	 *  bytes. Guards against copying a torn file — one that load() just recovered FROM `.bak` — over
	 *  the only good backup, which would destroy the sole recoverable copy. Absent ⇒ always refresh. */
	backupIf?: (currentRaw: string) => boolean;
	/** Maximum live-file bytes read when evaluating `backupIf`; oversized files are not backed up. */
	maxBackupBytes?: number;
}

export type BoundedReadFailureKind = "bytes" | "entries" | "path" | "encoding";

export class BoundedReadFailure extends Error {
	readonly kind: BoundedReadFailureKind;

	constructor(kind: BoundedReadFailureKind, message: string) {
		super(message);
		this.kind = kind;
		this.name = "BoundedReadFailure";
	}
}

/**
 * Thrown when a store envelope carries a version this build does not implement. It is deliberately
 * NOT a corruption signal: a store written by another version is intact, just unreadable here, so it
 * must be left in place (never quarantined, never overwritten) until a build that understands it —
 * or a migration — runs. Failing loudly is the only non-destructive answer available.
 */
export class StoreVersionError extends Error {
	readonly found: number;
	readonly expected: number;

	constructor(found: number, expected: number) {
		super(`mind store version ${found} was written by a different pi-persona-mind build (this one reads version ${expected}); the file is left untouched`);
		this.found = found;
		this.expected = expected;
		this.name = "StoreVersionError";
	}
}

/** Thrown before an update writes a store that the next bounded load would reject. */
export class StoreCapacityError extends Error {
	readonly kind: "bytes" | "entries";
	readonly actual: number;
	readonly limit: number;

	constructor(kind: "bytes" | "entries", actual: number, limit: number) {
		super(`mind store capacity: ${kind} ${actual} exceeds limit ${limit}`);
		this.kind = kind;
		this.actual = actual;
		this.limit = limit;
		this.name = "StoreCapacityError";
	}
}

const noFollow = (fsConstants as { O_NOFOLLOW?: number }).O_NOFOLLOW;
const readFlags: string | number = noFollow === undefined ? "r" : fsConstants.O_RDONLY | noFollow;

function sameFile(a: { dev: number; ino: number }, b: { dev: number; ino: number }): boolean {
	return a.dev === b.dev && a.ino === b.ino;
}

const LOCK_POLL_MS = 25;
const LOCK_MAX_WAIT_MS = 30_000;
const LOCK_RELEASE_MAX_WAIT_MS = 2_000;
const REPLACE_MAX_WAIT_MS = 30_000;

type LockStats = { dev: number; ino: number };

export interface FileLockOptions {
	/** Internal seam used to prove cleanup when closing a newly-created lock handle fails. */
	close?: (handle: Awaited<ReturnType<typeof open>>) => Promise<void>;
}

async function unlinkIfSameFile(path: string, expected: LockStats): Promise<void> {
	try {
		const current = await lstat(path);
		if (sameFile(expected, current)) await unlink(path).catch(() => {});
	} catch {
		/* the failed acquisition may already have been cleaned up */
	}
}

/** Create a lockfile and clean up its inode if writing or closing the handle fails. */
async function createLockFile(
	lockPath: string,
	token: string,
	closeHandle: (handle: Awaited<ReturnType<typeof open>>) => Promise<void> = (handle) => handle.close(),
): Promise<void> {
	const fh = await open(lockPath, "wx");
	let created: LockStats | undefined;
	try {
		created = await fh.stat();
		await fh.writeFile(token);
		await closeHandle(fh);
	} catch (err) {
		// A failed write can leave an empty/partial lock that no waiter can safely attribute. Close
		// the descriptor when possible, then remove only the inode this acquisition created.
		await fh.close().catch(() => {});
		if (created) await unlinkIfSameFile(lockPath, created);
		throw err;
	}
}

/** Read at most one byte beyond the fstat-observed size, rejecting symlinks, replacements, and floods. */
export async function readTextFileBounded(path: string, maxBytes: number): Promise<string> {
	if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new RangeError("store maxBytes must be a positive safe integer");
	let listed;
	try {
		listed = await lstat(path);
	} catch (err) {
		throw err;
	}
	if (listed.isSymbolicLink()) throw new BoundedReadFailure("path", "store path is a symbolic link");
	if (!listed.isFile()) throw new BoundedReadFailure("path", "store path is not a regular file");

	let fh;
	try {
		fh = await open(path, readFlags);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ELOOP") {
			throw new BoundedReadFailure("path", "store path is a symbolic link");
		}
		throw err;
	}
	try {
		const opened = await fh.stat();
		if (!opened.isFile() || !sameFile(listed, opened)) {
			throw new BoundedReadFailure("path", "store path changed or is not a regular file");
		}
		const observedSize = opened.size;
		if (!Number.isSafeInteger(observedSize) || observedSize > maxBytes) {
			throw new BoundedReadFailure("bytes", `store file exceeds the ${maxBytes}-byte limit`);
		}
		const bytes = Buffer.allocUnsafe(observedSize + 1);
		let offset = 0;
		while (offset < bytes.length) {
			const result = await fh.read(bytes, offset, bytes.length - offset, offset);
			if (result.bytesRead === 0) break;
			offset += result.bytesRead;
		}
		if (offset > observedSize) throw new BoundedReadFailure("bytes", "store file grew while it was being read");
		const finalOpened = await fh.stat();
		if (!finalOpened.isFile() || !sameFile(opened, finalOpened) || finalOpened.size !== observedSize || offset !== observedSize) {
			throw new BoundedReadFailure("path", "store file changed or was truncated while it was being read");
		}
		const current = await lstat(path);
		if (current.isSymbolicLink() || !current.isFile() || !sameFile(opened, current) || current.size !== observedSize) {
			throw new BoundedReadFailure("path", "store path changed while it was being read");
		}
		const content = bytes.subarray(0, offset);
		if (!isUtf8(content)) throw new BoundedReadFailure("encoding", "store contains invalid UTF-8 bytes");
		return content.toString("utf8");
	} finally {
		await fh.close();
	}
}

const MAX_LOCK_TOKEN_BYTES = 1024;

async function openRandomTemp(dir: string, base: string): Promise<{ path: string; handle: Awaited<ReturnType<typeof open>> }> {
	for (let attempt = 0; attempt < 16; attempt++) {
		const path = join(dir, `.${base}.tmp-${randomBytes(16).toString("hex")}`);
		try {
			return { path, handle: await open(path, "wx") };
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
		}
	}
	throw new Error(`mind store: could not allocate a unique temporary file beside ${base}`);
}

async function copyToRandomTemp(source: string, dir: string, base: string): Promise<string> {
	for (let attempt = 0; attempt < 16; attempt++) {
		const path = join(dir, `.${base}.tmp-${randomBytes(16).toString("hex")}`);
		try {
			await copyFile(source, path, fsConstants.COPYFILE_EXCL);
			return path;
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
		}
	}
	throw new Error(`mind store: could not allocate a unique backup temporary file beside ${base}`);
}

/** Replace a destination path without ever opening/following an existing destination symlink. */
async function replacePath(staged: string, destination: string): Promise<void> {
	const started = performance.now();
	try {
		await rename(staged, destination);
		return;
	} catch (err) {
		const code = (err as NodeJS.ErrnoException).code;
		if (code !== "EEXIST" && code !== "EPERM" && code !== "ENOTEMPTY") throw err;
	}
	// Windows may reject rename over a live destination while another process still has an open
	// handle. Keep the staged bytes in place and retry the remove/rename sequence until that handle
	// closes. The destination identity is checked before unlinking so a concurrent replacement is
	// never removed by a stale retry.
	for (;;) {
		let observed;
		try {
			observed = await lstat(destination);
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
		}
		if (observed) {
			let current;
			try {
				current = await lstat(destination);
			} catch (err) {
				if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
				throw err;
			}
			if (!sameFile(observed, current)) continue;
			try {
				await unlink(destination);
			} catch (err) {
				const code = (err as NodeJS.ErrnoException).code;
				if (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY") throw err;
				if (performance.now() - started > REPLACE_MAX_WAIT_MS) throw err;
				await sleep(LOCK_POLL_MS);
				continue;
			}
		}
		try {
			await rename(staged, destination);
			return;
		} catch (err) {
			const code = (err as NodeJS.ErrnoException).code;
			if (code !== "EEXIST" && code !== "EPERM" && code !== "ENOTEMPTY") throw err;
			if (performance.now() - started > REPLACE_MAX_WAIT_MS) throw err;
			await sleep(LOCK_POLL_MS);
		}
	}
}

/**
 * Replace the live store atomically. Windows rejects rename-over-destination while a reader still
 * holds the destination open; retry the SAME rename (without unlinking the committed file) until
 * that short-lived reader closes. The old or new file is therefore always present.
 */
async function replaceLivePath(staged: string, destination: string): Promise<void> {
	const started = performance.now();
	for (;;) {
		try {
			await rename(staged, destination);
			return;
		} catch (err) {
			const code = (err as NodeJS.ErrnoException).code;
			if (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY") throw err;
			if (performance.now() - started > REPLACE_MAX_WAIT_MS) throw err;
			await sleep(LOCK_POLL_MS);
		}
	}
}

async function refreshBackup(source: string, destination: string): Promise<void> {
	const listed = await lstat(source);
	if (!listed.isFile()) return;
	const staged = await copyToRandomTemp(source, dirname(destination), basename(destination));
	let replaced = false;
	try {
		const current = await lstat(source);
		if (!current.isFile() || !sameFile(listed, current)) return;
		await replacePath(staged, destination);
		replaced = true;
	} finally {
		if (!replaced) await unlink(staged).catch(() => {});
	}
}

/** Lock metadata is trusted only when it is a tiny regular file; never read an attacker-sized token. */
async function readLockToken(lockPath: string): Promise<string | null> {
	let listed;
	try {
		listed = await lstat(lockPath);
		if (!listed.isFile()) return null;
		const fh = await open(lockPath, readFlags);
		try {
			const opened = await fh.stat();
			if (!opened.isFile() || !sameFile(listed, opened) || opened.size > MAX_LOCK_TOKEN_BYTES) return null;
			const bytes = Buffer.alloc(MAX_LOCK_TOKEN_BYTES);
			const result = await fh.read(bytes, 0, MAX_LOCK_TOKEN_BYTES, 0);
			if (result.bytesRead !== opened.size) return null;
			const current = await lstat(lockPath);
			if (!current.isFile() || !sameFile(opened, current) || current.size !== opened.size) return null;
			return bytes.subarray(0, result.bytesRead).toString("utf8");
		} finally {
			await fh.close();
		}
	} catch {
		return null;
	}
}

/**
 * Write `data` to `path` atomically: to a sibling temp file, flushed to disk (`fsync`), then
 * moved into place with a single atomic `rename`. A crash before the rename leaves the previous
 * file untouched. The directory fsync is best-effort — Windows rejects it, and the data fsync
 * already bounds the loss.
 */
export async function atomicWriteFile(path: string, data: string, opts: AtomicWriteOptions = {}): Promise<void> {
	const dir = dirname(path);
	await mkdir(dir, { recursive: true });
	const temp = await openRandomTemp(dir, basename(path));
	const tmp = temp.path;
	let renamed = false;
	try {
		const fh = temp.handle;
		try {
			await fh.writeFile(data, "utf-8");
			await fh.sync();
		} finally {
			await fh.close();
		}
		// Preserve the current (known-good) file as a last-known-good sidecar BEFORE we overwrite it,
		// so a later torn/truncated live file can be rolled back to it (JsonStore.load consults .bak
		// before quarantining). But never clobber a good .bak with a live file that isn't itself good
		// (a torn file we just recovered FROM .bak): that would destroy the only recoverable copy.
		try {
			if (!opts.backupIf) {
				await refreshBackup(path, `${path}.bak`);
			} else {
				const current = await readTextFileBounded(path, opts.maxBackupBytes ?? DEFAULT_STORE_MAX_BYTES);
				if (opts.backupIf(current)) await refreshBackup(path, `${path}.bak`);
			}
		} catch {
			/* no current file, unsafe path, or oversized current file — nothing to preserve */
		}
		await replaceLivePath(tmp, path);
		renamed = true;
	} finally {
		if (!renamed) await unlink(tmp).catch(() => {});
	}
	try {
		const dh = await open(dir, "r");
		try {
			await dh.sync();
		} finally {
			await dh.close();
		}
	} catch {
		/* directory fsync unsupported (e.g. Windows) — skip */
	}
}

// Dead-lock recovery is itself a critical section. The directory gate is process-wide (not merely
// an in-memory promise), and contenders check it before every acquisition attempt. A recovering
// process keeps the gate until it has installed its replacement token, so another process can never
// observe the old dead lock removed and enter the callback during the hand-off window.
const recoveryTails = new Map<string, Promise<void>>();
async function withRecoveryGate<T>(lockPath: string, fn: () => Promise<T>): Promise<T> {
	const previous = recoveryTails.get(lockPath) ?? Promise.resolve();
	let release!: () => void;
	const current = new Promise<void>((resolve) => {
		release = resolve;
	});
	recoveryTails.set(lockPath, current);
	await previous;
	try {
		return await fn();
	} finally {
		release();
		if (recoveryTails.get(lockPath) === current) recoveryTails.delete(lockPath);
	}
}

function recoveryGatePath(lockPath: string): string {
	return `${lockPath}.recovery`;
}

function takenByContender(err: unknown): boolean {
	const code = (err as NodeJS.ErrnoException).code;
	return code === "EEXIST" || (process.platform === "win32" && code === "EPERM");
}

async function recoveryGateExists(lockPath: string): Promise<boolean> {
	try {
		await lstat(recoveryGatePath(lockPath));
		return true;
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
		return true; // an unreadable gate is treated as held: fail closed, never race recovery
	}
}

/**
 * Is the lock held by a LOCAL process that is already dead? The lock token is `host:pid-seq`; only
 * when the host matches ours can we probe the pid (`process.kill(pid, 0)`: ESRCH ⇒ gone). A token
 * from another machine (network FS) or an unparseable/legacy one returns false and is never
 * stealable by age: without a trustworthy owner identity, time alone cannot distinguish a crashed
 * process from a slow-but-alive one.
 */
function tokenHolderIsDeadLocal(content: string): boolean {
	const match = /^([^:\r\n]+):([0-9]+)-([0-9]+)$/.exec(content);
	if (!match || match[1] !== hostname()) return false;
	const pid = Number(match[2]);
	if (!Number.isSafeInteger(pid) || pid <= 0 || !Number.isSafeInteger(Number(match[3]))) return false;
	try {
		process.kill(pid, 0);
		return false; // exists (alive)
	} catch (err) {
		return (err as NodeJS.ErrnoException).code === "ESRCH"; // ESRCH ⇒ dead; EPERM ⇒ alive
	}
}

/**
 * Recover a dead lock while holding a cross-process gate. The replacement lock is created before
 * the gate is released; this is the key ordering that prevents a second process from deleting a
 * fresh lock after observing the same old dead token. A recovery process that itself crashes leaves
 * the gate behind; waiters fail closed after the normal bounded wait instead of guessing that a
 * potentially live recovery owner is dead.
 */
async function recoverDeadLocalLock(
	lockPath: string,
	token: string,
	closeHandle: (handle: Awaited<ReturnType<typeof open>>) => Promise<void>,
): Promise<boolean> {
	return withRecoveryGate(lockPath, async () => {
		const gate = recoveryGatePath(lockPath);
		try {
			await mkdir(gate);
		} catch (err) {
			// Windows may report EPERM while a contender's removed gate is still pending
			// deletion. We acquired nothing: retry through the caller's bounded contention
			// wait, without removing the gate or inspecting/replacing the canonical token.
			if (takenByContender(err)) return false;
			throw err;
		}
		try {
			const observed = await readLockToken(lockPath);
			if (observed === null || !tokenHolderIsDeadLocal(observed)) return false;
			// Re-read immediately before removal while every other contender is required to honor `gate`.
			if ((await readLockToken(lockPath)) !== observed) return false;
			await unlink(lockPath);
			// Acquire the canonical lock before releasing the recovery gate, so contenders that honor the
			// gate cannot enter during this hand-off. One that looked for the gate before it existed can
			// still create its lock first: that lock is live, and the caller keeps polling.
			try {
				await createLockFile(lockPath, token, closeHandle);
			} catch (err) {
				if (takenByContender(err)) return false;
				throw err;
			}
			return true;
		} finally {
			await rmdir(gate).catch(() => {});
		}
	});
}

/** Thrown internally when the commit lock was stolen mid-critical-section; {@link casUpdate} re-acquires. */
class LockLostError extends Error {}

/**
 * Run `fn` while holding a per-file advisory lock (exclusive-create lockfile, polled, with dead-local
 * recovery for a crashed holder). The lock carries an ownership token — passed to `fn` so it can
 * re-verify ownership before committing — and is released only if still ours, so a hold stolen after
 * proving its local owner is dead is never wrongly deleted. Foreign, malformed, or otherwise
 * unprobeable locks fail closed after the bounded wait instead of being stolen by age.
 */
export async function withFileLock<T>(lockPath: string, fn: (token: string) => Promise<T>, options: FileLockOptions = {}): Promise<T> {
	await mkdir(dirname(lockPath), { recursive: true });
	const token = `${hostname()}:${process.pid}-${lockSeq++}`;
	const start = performance.now();
	const closeHandle = options.close ?? ((handle: Awaited<ReturnType<typeof open>>) => handle.close());
	for (;;) {
		if (await recoveryGateExists(lockPath)) {
			if (performance.now() - start > LOCK_MAX_WAIT_MS) {
				throw new Error(
					`mind store lock: timed out after ${LOCK_MAX_WAIT_MS}ms waiting for ${lockPath} ` +
						`(recovery gate is held) — retry the operation; if this persists with every Pi closed, delete ${recoveryGatePath(lockPath)}`,
				);
			}
			await sleep(LOCK_POLL_MS);
			continue;
		}
		try {
			await createLockFile(lockPath, token, closeHandle);
			break;
		} catch (err) {
			const code = (err as NodeJS.ErrnoException).code;
			if (code !== "EEXIST") {
				// Windows can report EPERM, rather than EEXIST, when another process has the
				// lockfile open. Treat it as contention only when the path can be observed; a
				// genuine permission failure on an absent/inaccessible path must still surface.
				if (code !== "EPERM") throw err;
				try {
					await lstat(lockPath);
				} catch (probeErr) {
					// On Windows an open racing with a concurrent unlink can report EPERM even
					// though the path has already vanished. Retry the acquisition; surfacing that
					// transient error would strand otherwise live writers.
					if ((probeErr as NodeJS.ErrnoException).code === "ENOENT") continue;
					throw err;
				}
			}
			// A crashed LOCAL holder is stolen at once (no 10s wait).
			if (await recoverDeadLocalLock(lockPath, token, closeHandle)) {
				break;
			}
			// A LIVE local holder is genuinely mid-critical-section, while a foreign or malformed
			// token is unprobeable. Never time-steal either case: age cannot prove that the owner is
			// dead, and stealing could let both writers pass their ownership checks and lose a commit.
			if (performance.now() - start > LOCK_MAX_WAIT_MS) {
				throw new Error(
					`mind store lock: timed out after ${LOCK_MAX_WAIT_MS}ms waiting for ${lockPath} ` +
						`(sustained write contention) — retry the operation; if this persists with every Pi closed, delete ${lockPath}`,
				);
			}
			await sleep(LOCK_POLL_MS);
		}
	}
	try {
		return await fn(token);
	} finally {
		await releaseLock(lockPath, token);
	}
}

/**
 * Remove our own lock. Windows can briefly refuse to read or delete a file another program has open;
 * giving up at once would leave a lock that names a live process, which nobody may recover.
 */
async function releaseLock(lockPath: string, token: string): Promise<void> {
	const started = performance.now();
	for (;;) {
		const current = await readLockToken(lockPath);
		if (current !== null && current !== token) return;
		try {
			if (current === token) {
				await unlink(lockPath);
				return;
			}
			await lstat(lockPath); // unreadable, or already gone
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
		}
		if (performance.now() - started > LOCK_RELEASE_MAX_WAIT_MS) return;
		await sleep(LOCK_POLL_MS);
	}
}

/** Whether {@link withFileLock} would have to wait. A lock left by a dead local process is recovered at once. */
export async function lockIsBusy(lockPath: string): Promise<boolean> {
	if (await recoveryGateExists(lockPath)) return true;
	try {
		await lstat(lockPath);
	} catch (err) {
		return (err as NodeJS.ErrnoException).code !== "ENOENT";
	}
	const token = await readLockToken(lockPath);
	return token === null || !tokenHolderIsDeadLocal(token);
}

/**
 * Atomically read-modify-write a sequenced JSON store. The load→mutate→write runs inside the
 * per-store lock, so the lock (not an optimistic sequence guard) is the serialization point:
 * `mutate` always runs against the freshest on-disk store and a competing write cannot interleave.
 * `mutate` MUST be a pure merge over the loaded store; every writer MUST go through this function.
 */
export async function casUpdate<T extends { sequence: number }>(opts: {
	storePath: string;
	load: (token?: string) => Promise<T>;
	mutate: (current: T) => T;
	serialize: (next: T) => string;
	/** Forwarded to atomicWriteFile: gate the `.bak` refresh on the current live file being valid. */
	backupIf?: (currentRaw: string) => boolean;
	/** Forwarded to atomicWriteFile: bound the live bytes inspected for `.bak` refresh. */
	maxBackupBytes?: number;
}): Promise<T> {
	const lockPath = `${opts.storePath}.lock`;
	for (let attempt = 0; ; attempt++) {
		try {
			return await withFileLock(lockPath, async (token) => {
				const current = await opts.load(token);
				if (!Number.isSafeInteger(current.sequence + 1)) throw new Error("memory store sequence exhausted");
				const merged = opts.mutate(current);
				const next: T = { ...merged, sequence: current.sequence + 1 };
				// Re-verify ownership before committing: recovery or a post-crash dual-steal could have
				// handed the lock to another writer while we loaded/mutated — writing now would overwrite
				// their committed entry with our stale snapshot. If we no longer own the lock, re-acquire.
				const owner = await readLockToken(lockPath);
				if (owner !== token) throw new LockLostError();
				const writeOptions: AtomicWriteOptions = {};
				if (opts.backupIf) writeOptions.backupIf = opts.backupIf;
				if (opts.maxBackupBytes !== undefined) writeOptions.maxBackupBytes = opts.maxBackupBytes;
				await atomicWriteFile(opts.storePath, opts.serialize(next), writeOptions);
				return next;
			});
		} catch (err) {
			if (err instanceof LockLostError && attempt < 5) continue; // re-acquire and retry
			throw err;
		}
	}
}

export interface QuarantineOptions {
	/** Existing store-lock ownership, used internally when the caller already holds the lock. */
	lockToken?: string;
	/** Test seam executed after the hard-link claim and before the source is removed. */
	beforeRemove?: () => Promise<void>;
}

async function quarantineUnderLock(path: string, opts: QuarantineOptions): Promise<string | null> {
	const lockPath = `${path}.lock`;
	for (let n = 0; ; n++) {
		const dest = `${path}.corrupt-${n}`;
		let original;
		try {
			original = await lstat(path);
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
			throw err;
		}
		try {
			await link(path, dest);
		} catch (err) {
			const code = (err as NodeJS.ErrnoException).code;
			if (code === "EEXIST") continue;
			if (code === "ENOENT") return null; // already moved by a concurrent loader
			if (code !== "EPERM" && code !== "ENOSYS" && code !== "EXDEV" && code !== "EMLINK") throw err;
			// Filesystems without hard links use rename, but still revalidate the source and lock first.
			if (opts.beforeRemove) await opts.beforeRemove();
			const current = await lstat(path);
			if (!sameFile(original, current) || (opts.lockToken !== undefined && (await readLockToken(lockPath)) !== opts.lockToken)) return null;
			let claimed = false;
			try {
				await rename(path, dest);
				claimed = true;
				return dest;
			} finally {
				if (!claimed) await unlink(dest).catch(() => {});
			}
		}
		try {
			if (opts.beforeRemove) await opts.beforeRemove();
			const current = await lstat(path);
			const claim = await lstat(dest);
			const ownsLock = opts.lockToken === undefined || (await readLockToken(lockPath)) === opts.lockToken;
			if (!sameFile(original, current) || !sameFile(original, claim) || !ownsLock) {
				await unlink(dest).catch(() => {});
				return null;
			}
			await unlink(path);
			return dest;
		} catch (err) {
			await unlink(dest).catch(() => {});
			if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
			throw err;
		}
	}
}

/**
 * Move a store that failed validation aside to `${path}.corrupt-<n>` (first free suffix, derived
 * from disk not wall-clock so recovery is reproducible), instead of silently substituting empty.
 * Quarantine is serialized by the same per-store lock used by updates, and the hard-link claim is
 * revalidated before removal so a concurrent atomic replacement can never be unlinked.
 */
export async function quarantineCorrupt(path: string, reason: string, opts: QuarantineOptions = {}): Promise<string | null> {
	void reason;
	if (opts.lockToken !== undefined) {
		try {
			return await quarantineUnderLock(path, opts);
		} catch {
			return null;
		}
	}
	try {
		return await withFileLock(`${path}.lock`, async (token) => quarantineUnderLock(path, { ...opts, lockToken: token }));
	} catch {
		return null; // could not move it aside — caller degrades to empty, loudly
	}
}

export interface JsonStoreOptions<E> {
	version: number;
	/** Validate one raw entry; return the typed entry, or null to drop it (schema drift). */
	validateEntry: (raw: unknown) => E | null;
	/** Maximum bytes read from or written to a live or backup store. Defaults to {@link DEFAULT_STORE_MAX_BYTES}. */
	maxBytes?: number;
	/** Maximum entries accepted from a store wrapper. Defaults to {@link DEFAULT_STORE_MAX_ENTRIES}. */
	maxEntries?: number;
	/** Wall clock for `updatedAt` (injectable for tests). Default Date.now. */
	now?: () => number;
	/** Surfacing for recovery events (quarantine). Default: none. */
	onWarn?: (message: string) => void;
}

/**
 * A typed, durable store of entries in one JSON file. Load degrades safely (missing → empty;
 * torn/invalid shape → quarantine + empty; individual invalid entries → hidden and preserved).
 * Update is serialized and atomic. The generic `E` is the entry type; the file wraps `E[]` with
 * version and the CAS sequence.
 */
export class JsonStore<E> {
	readonly filePath: string;
	private readonly opts: JsonStoreOptions<E>;
	private readonly now: () => number;
	private readonly onWarn: (message: string) => void;
	private readonly maxBytes: number;
	private readonly maxEntries: number;

	constructor(
		filePath: string,
		opts: JsonStoreOptions<E>,
	) {
		this.filePath = filePath;
		this.opts = opts;
		this.now = opts.now ?? Date.now;
		this.onWarn = opts.onWarn ?? (() => {});
		this.maxBytes = opts.maxBytes ?? DEFAULT_STORE_MAX_BYTES;
		this.maxEntries = opts.maxEntries ?? DEFAULT_STORE_MAX_ENTRIES;
		if (!Number.isSafeInteger(this.maxBytes) || this.maxBytes <= 0) throw new RangeError("mind store maxBytes must be a positive safe integer");
		if (!Number.isSafeInteger(this.maxEntries) || this.maxEntries <= 0) throw new RangeError("mind store maxEntries must be a positive safe integer");
	}

	private empty(): StoreFile<E> {
		return { version: this.opts.version, updatedAt: new Date(this.now()).toISOString(), sequence: 0, entries: [] };
	}

	/** Parse + validate raw store bytes into a StoreFile, or null on unparseable JSON / wrong shape. */
	private parseStore(raw: string): InternalStoreFile<E> | null {
		let parsed: unknown;
		try {
			parsed = JSON.parse(raw);
		} catch {
			return null;
		}
		if (!parsed || typeof parsed !== "object" || !Array.isArray((parsed as { entries?: unknown }).entries)) return null;
		const obj = parsed as Partial<StoreFile<unknown>>;
		if (obj.version !== this.opts.version) {
			// A well-formed envelope naming another version is a different build's store, not corruption:
			// surface it and leave the file alone. An absent/garbage version is envelope corruption.
			if (typeof obj.version === "number" && Number.isSafeInteger(obj.version) && obj.version > 0) throw new StoreVersionError(obj.version, this.opts.version);
			return null;
		}
		if (typeof obj.updatedAt !== "string" || !Number.isFinite(Date.parse(obj.updatedAt))) return null;
		if (typeof obj.sequence !== "number" || !Number.isSafeInteger(obj.sequence) || obj.sequence < 0) return null;
		const rawEntries = obj.entries as unknown[];
		if (rawEntries.length > this.maxEntries) {
			throw new BoundedReadFailure("entries", `store file exceeds the ${this.maxEntries}-entry limit`);
		}
		const entries: E[] = [];
		const invalidEntries: unknown[] = [];
		for (const rawEntry of rawEntries) {
			const e = this.opts.validateEntry(rawEntry);
			if (e !== null) entries.push(e);
			else invalidEntries.push(rawEntry);
		}
		const store: InternalStoreFile<E> = {
			version: obj.version,
			updatedAt: obj.updatedAt,
			sequence: obj.sequence,
			entries,
		};
		if (invalidEntries.length > 0) store[PRESERVED_INVALID_ENTRIES] = invalidEntries;
		return store;
	}

	private async restoreLive(store: InternalStoreFile<E>): Promise<void> {
		const invalidEntries = store[PRESERVED_INVALID_ENTRIES] ?? [];
		const persisted = invalidEntries.length > 0 ? { ...store, entries: [...store.entries, ...invalidEntries] } : store;
		await atomicWriteFile(this.filePath, `${JSON.stringify(persisted, null, 2)}\n`, {
			backupIf: () => false,
			maxBackupBytes: this.maxBytes,
		});
	}

	/** A missing backup is normal; one that exists but cannot be used is not, and is never repaired or moved. */
	private async readBak(): Promise<BackupRead<E>> {
		try {
			const store = this.parseStore(await readTextFileBounded(`${this.filePath}.bak`, this.maxBytes));
			return store ? { kind: "usable", store } : { kind: "unusable", reason: "unparseable or unexpected shape" };
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === "ENOENT") return { kind: "absent" };
			return { kind: "unusable", reason: err instanceof Error ? err.message : String(err) };
		}
	}

	/** Restore the last-known-good `.bak` over the live path. Only an unusable backup warns; an absent one is silent. */
	private async recoverFromBak(reason: string): Promise<BackupRead<E>> {
		const bak = await this.readBak();
		if (bak.kind === "unusable") this.onWarn(`mind store: ${this.filePath}.bak rejected — ${bak.reason}`);
		if (bak.kind !== "usable") return bak;
		this.onWarn(`mind store: ${this.filePath} ${reason}; recovered from ${this.filePath}.bak`);
		this.warnInvalidEntries(bak.store);
		await this.restoreLive(bak.store);
		return bak;
	}

	/** Empty stand-in for data that exists but was not read, flagged so loadChecked() reports it incomplete. */
	private unreadEmpty(reason: string): InternalStoreFile<E> {
		const store: InternalStoreFile<E> = this.empty();
		store[UNREAD_REASON] = reason;
		return store;
	}

	/** An unreadable live file was set aside: announce it and start empty, flagged incomplete. */
	private startEmpty(reason: string): InternalStoreFile<E> {
		this.onWarn(`mind store: ${this.filePath} ${reason}`);
		return this.unreadEmpty(reason);
	}

	private invalidEntriesNote(store: InternalStoreFile<E>): string | null {
		const count = store[PRESERVED_INVALID_ENTRIES]?.length ?? 0;
		return count === 0 ? null : `contained ${count} invalid entr${count === 1 ? "y" : "ies"}; preserved raw and hidden from consumers`;
	}

	private warnInvalidEntries(store: InternalStoreFile<E>): void {
		const note = this.invalidEntriesNote(store);
		if (note !== null) this.onWarn(`mind store: ${this.filePath} ${note}`);
	}

	private async recoverBoundedFailure(failure: BoundedReadFailure, lockToken?: string): Promise<InternalStoreFile<E>> {
		if (lockToken === undefined) {
			// Keep healthy/missing reads non-blocking. A bounded failure is re-read under the same
			// store lock before quarantine so a writer that repaired the path wins the race safely.
			return withFileLock(`${this.filePath}.lock`, async (token) => this.loadInternal(token));
		}
		const bak = await this.recoverFromBak(`rejected — ${failure.message}`);
		if (bak.kind === "usable") return bak.store;
		const quarantineOptions: QuarantineOptions = {};
		if (lockToken !== undefined) quarantineOptions.lockToken = lockToken;
		const dest = await quarantineCorrupt(this.filePath, failure.message, quarantineOptions);
		return this.startEmpty(`rejected — ${failure.message}; no usable backup, quarantined to ${dest ?? "(nowhere)"}, starting empty`);
	}

	private async loadInternal(lockToken?: string): Promise<InternalStoreFile<E>> {
		let raw: string;
		try {
			raw = await readTextFileBounded(this.filePath, this.maxBytes);
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === "ENOENT") {
				if (lockToken === undefined) {
					// Missing was only an optimistic observation: a writer may repair and commit while this reader
					// waits. Unless there is no backup at all, re-read live state under its lock before restoring.
					if ((await this.readBak()).kind === "absent") return this.empty();
					return withFileLock(`${this.filePath}.lock`, async (token) => this.loadInternal(token));
				}
				const bak = await this.recoverFromBak("missing");
				if (bak.kind === "usable") return bak.store;
				// Only an absent backup makes this tier genuinely empty. One that exists but cannot be used leaves
				// the tier unread: the rows it holds may be exactly the ones a caller needs to see. The backup
				// warning has already been given by recoverFromBak.
				return bak.kind === "unusable" ? this.unreadEmpty(`has no live file and its backup ${this.filePath}.bak could not be used (${bak.reason}); the tier was not read`) : this.empty();
			}
			if (err instanceof BoundedReadFailure) return this.recoverBoundedFailure(err, lockToken);
			throw err;
		}
		let parsed: InternalStoreFile<E> | null;
		try {
			parsed = this.parseStore(raw);
		} catch (err) {
			if (err instanceof BoundedReadFailure) return this.recoverBoundedFailure(err, lockToken);
			throw err;
		}
		if (parsed) {
			this.warnInvalidEntries(parsed);
			return parsed;
		}
		if (lockToken === undefined) {
			// The first read was only an optimistic check. Re-read while holding the update lock before
			// deciding whether the path is still corrupt and may be quarantined.
			return withFileLock(`${this.filePath}.lock`, async (token) => this.loadInternal(token));
		}
		// Live file is torn/invalid — roll back to the last-known-good backup before giving up.
		const bak = await this.recoverFromBak("was corrupt — the last committed write may be lost");
		if (bak.kind === "usable") return bak.store;
		const quarantineOptions: QuarantineOptions = {};
		if (lockToken !== undefined) quarantineOptions.lockToken = lockToken;
		const dest = await quarantineCorrupt(this.filePath, "unparseable / unexpected shape", quarantineOptions);
		return this.startEmpty(`was corrupt and had no usable backup — quarantined to ${dest ?? "(nowhere)"}, starting empty`);
	}

	private plain(store: InternalStoreFile<E>): StoreFile<E> {
		return { version: store.version, updatedAt: store.updatedAt, sequence: store.sequence, entries: [...store.entries] };
	}

	async load(): Promise<StoreFile<E>> {
		return this.plain(await this.loadInternal());
	}

	/**
	 * The same tolerant read as {@link load}, plus whether it saw every row. A missing file with no backup is
	 * complete, and so is a restore from a valid backup. Rows hidden as invalid, a quarantine that started the
	 * store empty, or a backup that exists but could not be used while the live file is absent are not. A foreign
	 * version or an I/O error on the live file still throws, exactly as it does for `load`.
	 */
	async loadChecked(): Promise<StoreRead<E>> {
		const store = await this.loadInternal();
		const reasons = [store[UNREAD_REASON], this.invalidEntriesNote(store)].filter((reason): reason is string => typeof reason === "string");
		return { file: this.plain(store), complete: reasons.length === 0, reasons };
	}

	/** Read without recovery, quarantine, warnings or writes; invalid rows make editing unsafe. */
	async inspectStrict(): Promise<StoreSnapshot<E>> {
		let raw: string | undefined;
		try {
			raw = await readTextFileBounded(this.filePath, this.maxBytes);
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
			try {
				await lstat(`${this.filePath}.bak`);
				throw new Error("memory store is missing with a recoverable backup; repair before optimizing");
			} catch (backupError) {
				if ((backupError as NodeJS.ErrnoException).code !== "ENOENT") throw backupError;
			}
		}
		const store: InternalStoreFile<E> | null = raw === undefined ? this.empty() : this.parseStore(raw);
		if (!store || (store[PRESERVED_INVALID_ENTRIES]?.length ?? 0) > 0) {
			throw new Error("memory store is corrupt or contains invalid entries; repair before optimizing");
		}
		const fingerprint = createHash("sha256").update(JSON.stringify([this.filePath, raw ?? null])).digest("hex");
		return { store: { version: store.version, updatedAt: store.updatedAt, sequence: store.sequence, entries: [...store.entries] }, fingerprint };
	}

	/** Strict one-file CAS. A stale preview and a no-op leave live bytes and backups untouched. */
	async compareAndUpdate(fingerprint: string, mutate: (entries: E[]) => E[]): Promise<StoreFile<E>> {
		return withFileLock(`${this.filePath}.lock`, async (token) => {
			const current = await this.inspectStrict();
			if (current.fingerprint !== fingerprint) throw new StoreConflictError();
			const previousEntries = JSON.stringify(current.store.entries);
			const entries = mutate(current.store.entries);
			if (JSON.stringify(entries) === previousEntries) return current.store;
			if (!Number.isSafeInteger(current.store.sequence + 1)) throw new Error("memory store sequence exhausted");
			const next = { ...current.store, entries, sequence: current.store.sequence + 1, updatedAt: new Date(this.now()).toISOString() };
			const serialized = this.serializeStore(next);
			const validated = this.parseStore(serialized);
			if (!validated || (validated[PRESERVED_INVALID_ENTRIES]?.length ?? 0) > 0) throw new Error("invalid memory store update");
			if ((await readLockToken(`${this.filePath}.lock`)) !== token) throw new StoreConflictError();
			await atomicWriteFile(this.filePath, serialized, { backupIf: () => true, maxBackupBytes: this.maxBytes });
			return next;
		});
	}

	/** Delete a readable store and its backup once every row is disposable. A missing file is an empty store. */
	async removeIf(disposable: (entries: readonly E[]) => boolean): Promise<void> {
		if (!disposable((await this.inspectStrict()).store.entries)) return;
		await withFileLock(`${this.filePath}.lock`, async () => {
			if (!disposable((await this.inspectStrict()).store.entries)) return;
			await unlink(`${this.filePath}.bak`).catch((err: NodeJS.ErrnoException) => { if (err.code !== "ENOENT") throw err; });
			await unlink(this.filePath);
		});
	}

	private serializeStore(next: InternalStoreFile<E>): string {
		const invalidEntries = next[PRESERVED_INVALID_ENTRIES] ?? [];
		const count = next.entries.length + invalidEntries.length;
		if (count > this.maxEntries) throw new StoreCapacityError("entries", count, this.maxEntries);
		const persisted = invalidEntries.length > 0 ? { ...next, entries: [...next.entries, ...invalidEntries] } : next;
		const serialized = `${JSON.stringify(persisted, null, 2)}\n`;
		const bytes = Buffer.byteLength(serialized, "utf8");
		if (bytes > this.maxBytes) throw new StoreCapacityError("bytes", bytes, this.maxBytes);
		return serialized;
	}

	/** Atomically apply `mutate` to the current entries and persist. Returns the committed store. */
	async update(mutate: (entries: E[]) => E[]): Promise<StoreFile<E>> {
		const next = await casUpdate<InternalStoreFile<E>>({
			storePath: this.filePath,
			load: (token) => this.loadInternal(token),
			mutate: (current) => ({ ...current, updatedAt: new Date(this.now()).toISOString(), entries: mutate(current.entries) }),
			serialize: (next) => this.serializeStore(next),
			// Only refresh the .bak from a live file that still parses — never let a torn file we just
			// recovered from .bak overwrite that good backup.
			backupIf: (raw) => {
				try {
					return this.parseStore(raw) !== null;
				} catch {
					return false;
				}
			},
			maxBackupBytes: this.maxBytes,
		});
		return { version: next.version, updatedAt: next.updatedAt, sequence: next.sequence, entries: [...next.entries] };
	}
}
