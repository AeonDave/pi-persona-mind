/**
 * MindService — the integration heart: it binds the durable stores (store.ts) to the resolved
 * scope (scope.ts) and the pure faculties (memory.ts / backlog.ts / inject.ts), and exposes the
 * high-level operations the Pi tools and hooks call. It has NO Pi imports, so it is fully
 * unit-testable over real temp files without a running agent.
 *
 * Five JSON stores back one scope: persona/shared durable memory, durable repository knowledge,
 * short-term (48h, auto-deleted) memory for the project, and the project backlog
 * (same default life; a later wake extends it).
 */

import { randomUUID } from "node:crypto";
import { lstat, readdir, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
	type BacklogEntry, type BacklogState, type TransitionResult,
	clampBacklogMax, compactTerminal, hasPendingWake, isExpired as isBacklogExpired, makeBacklog, openItems,
	orderBacklog, pruneExpired as pruneExpiredBacklog, retainedBacklog, transition, validateBacklog, viewFor,
	MAX_BACKLOG_NOTE_CHARS, MAX_BACKLOG_TAGS, MAX_BACKLOG_TAG_CHARS, MAX_BACKLOG_TEXT_CHARS,
} from "./backlog.ts";
import { contentId } from "./ids.ts";
import type { MindBudget } from "./inject.ts";
import { renderMindSelection } from "./inject.ts";
import { readMemory, memoryTargets, type MemoryReadResult, type MemoryReadScope } from "./memory-read.ts";
import { MemoryOptimizer } from "./optimize-service.ts";
import { OptimizeHistoryStore, type OptimizeReceipt } from "./optimize-history.ts";
import { samePersistedMemory, type OptimizeTarget } from "./optimize.ts";
import {
	type DurableScope, type MemoryDestination, type MemoryEntry, type MemoryInput, type MemoryKind,
	ageLabel, clampRecallMax, isDurableScope, isExpired, isMemoryId, isSafeMemoryContent, makeMemory,
	memoryContentKey, memoryIdMatches, memoryWriteTarget, promoteToLong, pruneExpired, recall,
	sameMemoryContent, supersedeTargets, upsertMemory, validateLongMemory, validateShortMemory,
	MAX_MEMORY_DERIVED_IDS, MAX_MEMORY_ID_CHARS, MAX_MEMORY_SOURCE_CHARS, MAX_MEMORY_TAGS,
	MAX_MEMORY_TAG_CHARS, MAX_MEMORY_TEXT_CHARS,
} from "./memory.ts";
import { scanContent } from "./scanner.ts";
import { memoryMutationLockPath, type Scope } from "./scope.ts";
import { JsonStore, type JsonStoreOptions, type StoreFile, lockIsBusy, withFileLock } from "./store.ts";

const STORE_VERSION = 1;

/** How many per-fact ids an ambiguity refusal spells out before it summarizes the remainder. */
const MAX_AMBIGUITY_IDS_IN_REASON = 5;

export interface MindServiceOptions {
	now?: () => number;
	onWarn?: (message: string) => void;
	budget?: MindBudget;
	/** Runtime owner snapshot for memory mutations; omitted by standalone store callers. */
	isCurrent?: () => boolean;
}

interface RememberInputBase {
	kind: MemoryKind;
	text: string;
	tags?: string[];
	supersedes?: string;
	source?: string;
	derivedFrom?: string[];
}

/** Long writes name their destination; short working memory is project-scoped by default. */
export type RememberInput = RememberInputBase & MemoryDestination;

export interface BacklogAddInput {
	text: string;
	tags?: string[];
	dueInSeconds?: number;
	ttlHours?: number;
}

export interface BacklogListOptions {
	all?: boolean;
	state?: BacklogState;
	/** Optional page size; omitted for the compatibility view, bounded pages use `backlogListPage`. */
	max?: number;
}

export interface BacklogListPage {
	items: BacklogEntry[];
	total: number;
	withheld: number;
}

interface FactLocations {
	targets: OptimizeTarget[];
	workingExpiresAt?: string;
}

/** One of the distinct facts a shared historical handle addresses, named by an id of its own. */
export interface AmbiguousMemory {
	/** This fact's CURRENT content id. Distinct facts always hash differently, so it names one entry. */
	id: string;
	kind: MemoryKind;
	text: string;
	/** False while this id is still the shared handle itself — the one legacy-encodable member of the
	 *  collision keeps the ambiguous id as its own, and becomes addressable once the others are gone. */
	resolves: boolean;
}

/** `created` is false when the save only renewed a record of the same content already in its tier. */
type RememberResult = { ok: true; entry: MemoryEntry; created: boolean; receiptId?: string; warning?: string } | { ok: false; reason: string };
export type BacklogAddResult = { ok: true; entry: BacklogEntry } | { ok: false; reason: string };
export type BacklogSetResult = { ok: true; entry: BacklogEntry } | { ok: false; reason?: string };
export type ForgetResult = { removed: number; reason?: "ambiguous_id"; candidates?: AmbiguousMemory[] };
export type WorkspaceResetResult =
	| { ok: true; stmRemoved: number; backlogRemoved: number; ltmKept: number }
	| { ok: false; reason: string };

function storageFailure(err: unknown): string {
	const message = err instanceof Error ? err.message : String(err);
	return `storage error: ${message || "unknown persistence failure"}`;
}

/**
 * The distinct facts a shared handle addresses, each named by an id of its OWN. A refusal that offers
 * no way forward is a dead end: destroying nothing is right, but the caller still has to be able to
 * pick one. Distinct facts always hash to distinct current ids, so every member of a collision is
 * nameable — except the single member whose v1 and v2 encodings coincide (that id IS the shared
 * handle), which becomes addressable as soon as its neighbours are gone.
 */
function ambiguityCandidates(pool: readonly MemoryEntry[], id: string): AmbiguousMemory[] {
	const distinct = new Map<string, MemoryEntry>();
	for (const entry of pool) if (memoryIdMatches(entry, id)) distinct.set(memoryContentKey(entry), entry);
	return [...distinct.values()]
		.map((entry) => {
			const handle = contentId(entry.kind, entry.text, entry.tags);
			const reached = new Set(pool.filter((e) => memoryIdMatches(e, handle)).map((e) => memoryContentKey(e)));
			return { id: handle, kind: entry.kind, text: safePersistedText(entry.text).text, resolves: reached.size === 1 };
		})
		.sort((a, b) => Number(b.resolves) - Number(a.resolves));
}

function ambiguousSupersedesReason(id: string, candidates: readonly AmbiguousMemory[]): string {
	// The reason is read by the model, so the offer list is bounded rather than as long as the collision.
	const shown = candidates.slice(0, MAX_AMBIGUITY_IDS_IN_REASON);
	const offers = shown.map((c) => (c.resolves ? c.id : `${c.id} (still the shared handle — usable once the others are gone)`)).join(", ");
	const rest = candidates.length - shown.length;
	return `memory supersedes id ${id} is ambiguous — it addresses ${candidates.length} distinct stored memories; supersede one of them by its own current id instead: ${offers}${rest > 0 ? `, and ${rest} more` : ""}`;
}

function safePersistedText(text: string): { text: string; withheld: boolean } {
	const scan = scanContent(text);
	return scan.ok
		? { text, withheld: false }
		: { text: `[withheld unsafe stored content — ${scan.reason ?? "content policy"}]`, withheld: true };
}

function validateNewTextAndTags(text: string, tags: readonly string[] | undefined, label: string, maxText: number, maxTags: number, maxTagChars: number): string | undefined {
	if (text.length > maxText) return `${label} text exceeds ${maxText} characters`;
	if (tags === undefined) return undefined;
	if (!Array.isArray(tags)) return `${label} tags must be an array`;
	if (tags.length > maxTags) return `${label} has more than ${maxTags} tags`;
	if (tags.some((tag) => typeof tag !== "string" || tag.length > maxTagChars)) return `${label} tag exceeds ${maxTagChars} characters`;
	for (const tag of tags) {
		if (tag.trim().toLowerCase().length > maxTagChars) return `${label} normalized tag exceeds ${maxTagChars} characters`;
		const scan = scanContent(tag);
		if (!scan.ok) return `${label} tag rejected: ${scan.reason ?? "content policy"}`;
	}
	return undefined;
}

function validPositiveFutureOffset(value: number | undefined, unitMs: number, now: number): boolean {
	if (value === undefined) return true;
	if (!Number.isFinite(value) || value <= 0) return false;
	const target = now + value * unitMs;
	return Number.isFinite(target) && Number.isFinite(new Date(target).getTime());
}

export class MindService {
	private readonly scope: Scope;
	private readonly now: () => number;
	private readonly budget: MindBudget | undefined;
	private readonly ltm: JsonStore<MemoryEntry>;
	private readonly shared: JsonStore<MemoryEntry>;
	private readonly projectLtm: JsonStore<MemoryEntry>;
	private readonly stm: JsonStore<MemoryEntry>;
	private readonly backlog: JsonStore<BacklogEntry>;
	private readonly shortOpts: JsonStoreOptions<MemoryEntry>;
	private readonly backlogOpts: JsonStoreOptions<BacklogEntry>;
	private readonly memoryMutationLock: string;
	private readonly warn: (message: string) => void;
	private readonly isCurrent: () => boolean;

	constructor(
		scope: Scope,
		opts: MindServiceOptions = {},
	) {
		this.scope = scope;
		this.now = opts.now ?? Date.now;
		this.budget = opts.budget;
		this.warn = opts.onWarn ?? (() => {});
		this.isCurrent = opts.isCurrent ?? (() => true);
		const longOpts: JsonStoreOptions<MemoryEntry> = { version: STORE_VERSION, validateEntry: validateLongMemory, now: this.now };
		const shortOpts: JsonStoreOptions<MemoryEntry> = { version: STORE_VERSION, validateEntry: validateShortMemory, now: this.now };
		const backlogOpts: JsonStoreOptions<BacklogEntry> = { version: STORE_VERSION, validateEntry: validateBacklog, now: this.now };
		if (opts.onWarn) {
			longOpts.onWarn = opts.onWarn;
			shortOpts.onWarn = opts.onWarn;
			backlogOpts.onWarn = opts.onWarn;
		}
		this.shortOpts = shortOpts;
		this.backlogOpts = backlogOpts;
		this.ltm = new JsonStore<MemoryEntry>(scope.paths.ltm, longOpts);
		this.shared = new JsonStore<MemoryEntry>(scope.paths.shared, longOpts);
		this.projectLtm = new JsonStore<MemoryEntry>(scope.paths.projectLtm, longOpts);
		this.stm = new JsonStore<MemoryEntry>(scope.paths.stm, shortOpts);
		this.backlog = new JsonStore<BacklogEntry>(scope.paths.backlog, backlogOpts);
		// Persona/shared facts span workspaces. All multi-store memory decisions must serialize
		// within the agent profile, including ambiguity checks before promote/forget/supersede.
		this.memoryMutationLock = memoryMutationLockPath(scope.paths);
	}

	private safeMemories(entries: readonly MemoryEntry[], tier: string): MemoryEntry[] {
		let withheld = 0;
		const safe = entries.map((entry) => {
			const guarded = safePersistedText(entry.text);
			if (!guarded.withheld) return entry;
			withheld++;
			return { ...entry, text: guarded.text };
		});
		if (withheld > 0) this.warn(`${withheld} unsafe persisted ${tier} memor${withheld === 1 ? "y was" : "ies were"} withheld from model context`);
		return safe;
	}

	private safeBacklog(entries: readonly BacklogEntry[]): BacklogEntry[] {
		let withheld = 0;
		const safe = entries.map((entry) => {
			const text = safePersistedText(entry.text);
			const note = entry.note === undefined ? undefined : safePersistedText(entry.note);
			if (!text.withheld && !note?.withheld) return entry;
			withheld++;
			return {
				...entry,
				text: text.text,
				...(note ? { note: note.text } : {}),
			};
		});
		if (withheld > 0) this.warn(`${withheld} unsafe persisted backlog item${withheld === 1 ? " was" : "s were"} withheld from model context`);
		return safe;
	}

	// ── memory ────────────────────────────────────────────────────────────────

	private memoryStores() {
		return { project: this.stm, "project-long": this.projectLtm, persona: this.ltm, shared: this.shared };
	}

	/** One plan cache per native session owner. Lifecycle adapters must invalidate/discard it. */
	createOptimizer(): MemoryOptimizer {
		return new MemoryOptimizer({ stores: this.memoryStores(), persona: this.scope.persona, now: this.now, mutationLock: this.memoryMutationLock });
	}

	/** Read-only identity snapshot for inspection and native recording receipts; no store paths or IO. */
	inspectionScope(): Pick<Scope, "persona" | "projectRoot" | "homeWorkspace"> {
		return { persona: this.scope.persona, projectRoot: this.scope.projectRoot, ...(this.scope.homeWorkspace ? { homeWorkspace: true as const } : {}) };
	}

	/** A branch receipt is just a hint. Intersect it with live, safe records
	 * in the current owner's stores. No repair, migration or history writes. */
	async inspectRecorded(ids: ReadonlyMap<string, ReadonlySet<string>>) {
		const rows: { target: OptimizeTarget; entry: MemoryEntry }[] = [];
		const stores = this.memoryStores();
		for (const target of memoryTargets("both")) {
			const wanted = ids.get(target);
			if (!wanted?.size || (this.scope.homeWorkspace && target.startsWith("project"))) continue;
			this.assertMemoryOwner("inspection");
			const { store } = await stores[target].inspectStrict();
			for (const entry of store.entries) {
				if (!wanted.has(entry.id) || !isSafeMemoryContent(entry)) continue;
				if (target.startsWith("project") && entry.persona !== this.scope.persona) continue;
				rows.push({ target, entry });
			}
		}
		this.assertMemoryOwner("inspection");
		const now = this.now();
		return rows.filter(({ entry }) => !isExpired(entry, now));
	}

	/** Explicit full retrieval; reads never refresh age/expiry or repair malformed stores. */
	readMemory(id: string, scope: MemoryReadScope = "both"): Promise<MemoryReadResult> {
		return readMemory(this.memoryStores(), id, scope, this.now());
	}

	/** Store a memory (long or short term). Scanned + non-empty-checked before it is persisted. */
	async remember(input: RememberInput): Promise<RememberResult> {
		if (!this.ownerCurrent()) return { ok: false, reason: "memory owner is unavailable; no memory was stored" };
		if (input.term !== "long" && input.term !== "short") return { ok: false, reason: "unknown memory term" };
		if (input.scope !== undefined && !isDurableScope(input.scope)) return { ok: false, reason: "unknown memory scope" };
		if (input.term === "long" && input.scope === undefined) return { ok: false, reason: "long-term memory requires an explicit scope: project, persona, or shared" };
		if (input.term === "long" && input.ttlHours !== undefined) return { ok: false, reason: "ttlHours applies only to short-term memory" };
		if (input.term === "short" && input.scope !== undefined && input.scope !== "project") return { ok: false, reason: "short-term memory belongs to the project" };
		const now = this.now();
		const text = input.text.trim();
		if (!text) return { ok: false, reason: "memory text is empty" };
		const sizeError = validateNewTextAndTags(text, input.tags, "memory", MAX_MEMORY_TEXT_CHARS, MAX_MEMORY_TAGS, MAX_MEMORY_TAG_CHARS);
		if (sizeError) return { ok: false, reason: sizeError };
		if (input.source !== undefined && (typeof input.source !== "string" || input.source.length > MAX_MEMORY_SOURCE_CHARS)) {
			return { ok: false, reason: `memory source exceeds ${MAX_MEMORY_SOURCE_CHARS} characters` };
		}
		if (input.source !== undefined) {
			const sourceScan = scanContent(input.source);
			if (!sourceScan.ok) return { ok: false, reason: `memory source rejected: ${sourceScan.reason ?? "content policy"}` };
		}
		if (input.supersedes !== undefined && !isMemoryId(input.supersedes)) {
			return { ok: false, reason: `memory supersedes id must be one safe token of at most ${MAX_MEMORY_ID_CHARS} characters` };
		}
		if (input.derivedFrom !== undefined) {
			if (!Array.isArray(input.derivedFrom) || input.derivedFrom.length > MAX_MEMORY_DERIVED_IDS) {
				return { ok: false, reason: `memory has more than ${MAX_MEMORY_DERIVED_IDS} derived ids` };
			}
			if (input.derivedFrom.some((id) => !isMemoryId(id))) {
				return { ok: false, reason: `memory derived id must be one safe token of at most ${MAX_MEMORY_ID_CHARS} characters` };
			}
		}
		if (!validPositiveFutureOffset(input.ttlHours, 3_600_000, now)) return { ok: false, reason: "ttlHours must be a finite positive duration within the supported date range" };
		const scan = scanContent(text);
		if (!scan.ok) return { ok: false, reason: scan.reason ?? "rejected by content scanner" };

		// Kind describes content; only the caller-selected term controls lifetime.
		const term = input.term;
		const makeInput: MemoryInput = { term, kind: input.kind, text };
		if (input.tags) makeInput.tags = input.tags;
		if (input.ttlHours !== undefined) makeInput.ttlHours = input.ttlHours;
		if (input.supersedes) makeInput.supersedes = input.supersedes;
		if (input.source) makeInput.source = input.source;
		if (input.derivedFrom && input.derivedFrom.length > 0) makeInput.derivedFrom = input.derivedFrom;
		if (term === "short" || input.scope === "project") makeInput.persona = this.scope.persona;

		const entry = makeMemory(makeInput, now);
		const target = memoryWriteTarget(input);
		const store = this.memoryStores()[target];
		try {
			const result = await withFileLock(this.memoryMutationLock, async (): Promise<RememberResult> => {
				this.assertMemoryOwner("remember");
				if (entry.supersedes !== undefined) return this.rememberSuperseding(entry, target);
				let created = false;
				const updated = await store.update((es) => {
					this.assertMemoryOwner("remember");
					const commitTime = this.now();
					if (isExpired(entry, commitTime)) throw new Error("the memory expired before commit; record the current fact again");
					const live = term === "short" ? pruneExpired(es, commitTime) : es;
					created = !live.some((candidate) => sameMemoryContent(candidate, entry));
					return upsertMemory(live, entry);
				});
				return { ok: true, entry: updated.entries.find((candidate) => sameMemoryContent(candidate, entry)) ?? entry, created };
			});
			if (result.ok && !this.ownerCurrent()) return { ok: false, reason: "memory owner changed while remember was running; the write may have committed in its original scope; inspect that scope before retrying" };
			return result;
		} catch (err) {
			return { ok: false, reason: storageFailure(err) };
		}
	}

	private ownerCurrent(): boolean {
		try { return this.isCurrent(); } catch { return false; }
	}

	private assertMemoryOwner(operation: string): void {
		if (!this.ownerCurrent()) throw new Error(`memory owner changed; ${operation} refused before commit`);
	}

	/**
	 * Tolerant read that must have seen every row: a clean read, an absent tier, or a full restore from a valid
	 * backup. Rows that were preserved but hidden, a quarantine that started the tier empty, or a backup that
	 * exists but could not be used could hold the very id being superseded, so they refuse instead of passing as
	 * an empty tier.
	 */
	private async loadCompletely(store: JsonStore<MemoryEntry>, identity = "supersedes id"): Promise<StoreFile<MemoryEntry>> {
		const refuse = (detail: string): Error => new Error(`memory store ${store.filePath} was not read completely, so it cannot be checked for an ambiguous ${identity}: ${detail}`);
		let read;
		try {
			read = await store.loadChecked();
		} catch (err) {
			throw refuse(err instanceof Error ? err.message : String(err));
		}
		if (!read.complete) throw refuse(read.reasons.join("; "));
		return read.file;
	}

	/** Under the memory transaction lock: resolve across tiers, but retire only in the destination. */
	private async rememberSuperseding(entry: MemoryEntry, target: OptimizeTarget): Promise<RememberResult> {
		const store = this.memoryStores()[target];
		// The destination is compare-and-swapped, so only its strict snapshot may anchor the write. The other
		// tiers merely feed the ambiguity check, so they are read without blocking on repairable damage: a clean
		// read or a full restore from the backup counts. Any tier whose identities were not all checked (hidden
		// rows, quarantine, foreign version, I/O error) could hide the id being superseded, so it refuses, naming the store.
		const snapshot = await store.inspectStrict().catch((err: unknown) => {
			throw new Error(`destination memory store ${store.filePath}: ${(err instanceof Error ? err.message : String(err)).replace("; repair before optimizing", "; repair it before replacing a memory")}`);
		});
		const stores = this.memoryStores();
		const elsewhere = (Object.keys(stores) as OptimizeTarget[]).filter((name) => stores[name] !== store);
		const others = await Promise.all(elsewhere.map((name) => this.loadCompletely(stores[name])));
		const visible = [snapshot.store, ...others].flatMap((file) => pruneExpired(file.entries, this.now()));
		const resolved = supersedeTargets(visible, entry.supersedes!);
		if (resolved.ambiguous) return { ok: false, reason: ambiguousSupersedesReason(entry.supersedes!, ambiguityCandidates(visible, entry.supersedes!)) };
		const active = pruneExpired(snapshot.store.entries, this.now());
		if (resolved.targets.length > 0 && !active.some((candidate) => memoryIdMatches(candidate, entry.supersedes!))) {
			// A narrower or wider save must not delete a fact that other projects or personas still read.
			const address: Record<OptimizeTarget, string> = { project: "term=short", "project-long": "term=long scope=project", persona: "term=long scope=persona", shared: "term=long scope=shared" };
			const holders = elsewhere.filter((_, index) => pruneExpired(others[index]!.entries, this.now()).some((candidate) => memoryIdMatches(candidate, entry.supersedes!)));
			return { ok: false, reason: `memory supersedes id is stored under ${holders.map((name) => address[name]).join(" and ")}, not under ${address[target]}; a save never deletes a fact in another tier. To replace it, save with that term and scope. To keep both, save without supersedes: where entries disagree, the narrower applicable scope takes precedence, then recency within a scope` };
		}
		const retired = supersedeTargets(active, entry.supersedes!).targets.filter((candidate) => !sameMemoryContent(candidate, entry));
		let created = false;
		const mutate = (entries: MemoryEntry[]) => {
			this.assertMemoryOwner("remember");
			if (isExpired(entry, this.now())) throw new Error("the replacement expired before commit; record the current fact again");
			const live = target === "project" ? pruneExpired(entries, this.now()) : entries;
			created = !live.some((candidate) => sameMemoryContent(candidate, entry));
			return upsertMemory(live, entry);
		};
		if (!retired.length) {
			const updated = await store.compareAndUpdate(snapshot.fingerprint, mutate);
			return { ok: true, entry: updated.entries.find((candidate) => sameMemoryContent(candidate, entry)) ?? entry, created };
		}
		const next = mutate(snapshot.store.entries);
		const after = next.find((candidate) => sameMemoryContent(candidate, entry))!;
		// If the new fact already exists, upsert also updates that row's metadata: retain it too.
		const before = active.filter((candidate) => retired.includes(candidate) || sameMemoryContent(candidate, entry));
		const receipt: OptimizeReceipt = { receiptId: randomUUID(), origin: "replacement", target, persona: this.scope.persona,
			createdAt: new Date(this.now()).toISOString(), state: "prepared", storePath: store.filePath, changes: [{ before, after }] };
		const history = new OptimizeHistoryStore(`${store.filePath}.optimize-history.json`, this.now);
		const updated = await history.commit(store, snapshot.fingerprint, receipt, () => structuredClone(next), () => {
			this.assertMemoryOwner("remember");
			if (before.some((source) => isExpired(source, this.now()))) throw new Error("a superseded source expired before commit; record the current fact again");
			if (isExpired(after, this.now())) throw new Error("the replacement expired before commit; record the current fact again");
		});
		return { ok: true, entry: updated.entries.find((candidate) => sameMemoryContent(candidate, entry))!, created, receiptId: receipt.receiptId,
			...(updated.warning ? { warning: updated.warning } : {}) };
	}

	/** Preserve repository scope unless the caller explicitly selects a broader durable tier. */
	async promote(id: string, target: DurableScope = "project"): Promise<{ ok: true; entry: MemoryEntry; created: boolean; ambiguousSupersedes?: string } | { ok: false; reason?: string }> {
		if (!isDurableScope(target)) return { ok: false, reason: "unknown promotion scope" };
		if (!this.ownerCurrent()) return { ok: false, reason: "memory owner is unavailable; promotion refused" };
		try {
			return await withFileLock(this.memoryMutationLock, async () => {
				this.assertMemoryOwner("promotion");
				const stm = await this.loadCompletely(this.stm, "promotion source");
				const matches = stm.entries.filter((e) => memoryIdMatches(e, id));
				if (matches.length !== 1) return { ok: false, reason: "source missing or ambiguous" } as const;
				const found = matches[0]!;
				if (isExpired(found, this.now()) || found.persona !== this.scope.persona) return { ok: false, reason: "source expired or belongs to another persona" } as const;
				if (!isSafeMemoryContent(found)) return { ok: false, reason: "source contains unsafe memory content; promotion refused" } as const;
				const promoted = promoteToLong(found, this.now());
				if (target === "project") promoted.persona = this.scope.persona;
				const destination = this.memoryStores()[memoryWriteTarget({ term: "long", scope: target })];
				// Write the durable tier FIRST, then remove from short-term: a crash between the two leaves a
				// harmless duplicate (collapsed by content on recall/inject) rather than losing the entry entirely.
				let globallyAmbiguous = false;
				if (promoted.supersedes !== undefined) {
					const otherStores = Object.values(this.memoryStores()).filter((store) => store !== this.stm);
					const loaded = await Promise.all(otherStores.map((store) => this.loadCompletely(store)));
					const visible = [stm, ...loaded].flatMap((snapshot) => pruneExpired(snapshot.entries, this.now()));
					globallyAmbiguous = supersedeTargets(visible, promoted.supersedes).ambiguous;
				}
				let unretired: string | undefined;
				let created = false;
				const updated = await destination.update((es) => {
					this.assertMemoryOwner("promotion");
					if (isExpired(found, this.now())) throw new Error("promotion source expired before commit");
					// The lineage handle rides along from the short-term entry, so it can be one of the shared v1
					// ids `upsertMemory` refuses to act on. The graduation still stands, but a caller told only
					// "promoted" would believe the retirement happened. Re-derived per attempt: the store may
					// replay this mutator after lock recovery, and only the committed attempt counts.
					unretired = promoted.supersedes !== undefined && (globallyAmbiguous || supersedeTargets(es, promoted.supersedes).ambiguous) ? promoted.supersedes : undefined;
					created = !es.some((candidate) => sameMemoryContent(candidate, promoted));
					return upsertMemory(es, promoted, unretired === undefined);
				});
				const assertOwnerAfterWrite = () => {
					if (!this.ownerCurrent()) throw new Error("memory owner changed after the durable copy was written; inspect the original scope before retrying");
				};
				await this.stm.update((es) => {
					assertOwnerAfterWrite();
					return es.filter((e) => !samePersistedMemory(e, found));
				});
				assertOwnerAfterWrite();
				const entry = updated.entries.find((e) => sameMemoryContent(e, promoted)) ?? promoted;
				return unretired === undefined ? ({ ok: true, entry, created } as const) : ({ ok: true, entry, created, ambiguousSupersedes: unretired } as const);
			});
		} catch (err) {
			return { ok: false, reason: storageFailure(err) };
		}
	}

	/** Historical ids may differ across copies. Keep one ranked fact and all its visible stores.
	 * Identity injection prefers the persona copy, explicit discovery the most recently seen. */
	private async visibleFacts(targets: readonly OptimizeTarget[], prefer: "persona" | "recent") {
		const stores = this.memoryStores();
		const loaded = await Promise.all(targets.map(async (target) => ({ target, ...await stores[target].loadChecked() })));
		const now = this.now();
		const facts = new Map<string, { entry: MemoryEntry; locations: FactLocations }>();
		for (const { target, file } of loaded) {
			for (const entry of file.entries) {
				if (isExpired(entry, now)) continue;
				const key = memoryContentKey(entry);
				let fact = facts.get(key);
				if (!fact) {
					fact = { entry, locations: { targets: [] } };
					facts.set(key, fact);
				} else if (prefer === "persona" ? target === "persona" : Date.parse(entry.lastSeenAt) > Date.parse(fact.entry.lastSeenAt)) {
					fact.entry = entry;
				}
				if (!fact.locations.targets.includes(target)) fact.locations.targets.push(target);
				if (target === "project" && entry.expiresAt) fact.locations.workingExpiresAt = new Date(entry.expiresAt).toISOString();
			}
		}
		return { facts, incompleteTargets: loaded.filter(read => !read.complete).map(read => read.target) };
	}

	private async longMemories() {
		return (await this.visibleFacts(["shared", "persona"], "persona")).facts;
	}

	/** Discovery metadata (where the fact is stored, its coarse age) follows each ranked slot and is never persisted. */
	async recall(query: string, term: MemoryReadScope, max: number) {
		const { facts, incompleteTargets } = await this.visibleFacts(memoryTargets(term), "recent");
		const now = this.now();
		const all = recall(Array.from(facts.values(), (fact) => fact.entry), query, now, { max: Number.MAX_SAFE_INTEGER });
		const page = all.slice(0, clampRecallMax(max));
		const locations = page.map((entry) => ({ ...facts.get(memoryContentKey(entry))!.locations, age: ageLabel(entry.recordedAt, now) }));
		let withheldUnsafe = 0;
		const hits = page.map((entry) => {
			const guarded = safePersistedText(entry.text);
			if (guarded.withheld) withheldUnsafe++;
			return guarded.withheld ? { ...entry, text: guarded.text } : entry;
		});
		return { hits, locations, total: all.length, withheldUnsafe, incompleteTargets };
	}

	/** Remove a memory by id from every memory tier it appears in. Returns how many were removed. */
	async forget(id: string, scope: MemoryReadScope = "both"): Promise<ForgetResult> {
		return withFileLock(this.memoryMutationLock, async () => {
			this.assertMemoryOwner("forget");
			const allStores = this.memoryStores();
			const stores = memoryTargets(scope).map((target) => allStores[target]);
			const loaded = await Promise.all(stores.map((store) => store.load()));
			const matches = loaded.flatMap((result) => result.entries.filter((entry) => memoryIdMatches(entry, id)));
			const representatives = new Set(matches.map((entry) => memoryContentKey(entry)));
			// A v1 id can be ambiguous because comma-joining erased the tag boundary. Never delete two
			// different semantic facts merely because they share that historical handle — but hand back
			// the per-fact ids that DO resolve, or the refusal is a store the caller can never repair.
			if (representatives.size > 1) {
				return { removed: 0, reason: "ambiguous_id", candidates: ambiguityCandidates(loaded.flatMap((result) => result.entries), id) };
			}
			let removed = 0;
			for (let i = 0; i < stores.length; i++) {
				const selected = loaded[i]!.entries.filter((entry) => memoryIdMatches(entry, id));
				if (!selected.length) continue;
				let removedHere = 0;
				await stores[i]!.update((entries) => {
					this.assertMemoryOwner("forget");
					// Imports and normal sessions share the profile lock. Still preserve out-of-band
					// edits made through the lower-level store: an alias never selects future facts.
					if (selected.some((source) => !entries.some((entry) => samePersistedMemory(entry, source)) && entries.some((entry) => entry.id === source.id))) throw new Error("selected memory changed since lookup; read again before forgetting");
					const kept = entries.filter((entry) => !selected.some((source) => samePersistedMemory(entry, source)));
					removedHere = entries.length - kept.length;
					return kept;
				});
				removed += removedHere;
			}
			return { removed };
		});
	}

	// ── backlog ───────────────────────────────────────────────────────────────

	/** Add a deferred intent (open). Scanned + non-empty-checked. */
	async backlogAdd(input: BacklogAddInput): Promise<BacklogAddResult> {
		if (!this.ownerCurrent()) return { ok: false, reason: "backlog owner is unavailable" };
		const now = this.now();
		const text = input.text.trim();
		if (!text) return { ok: false, reason: "backlog text is empty" };
		const sizeError = validateNewTextAndTags(text, input.tags, "backlog", MAX_BACKLOG_TEXT_CHARS, MAX_BACKLOG_TAGS, MAX_BACKLOG_TAG_CHARS);
		if (sizeError) return { ok: false, reason: sizeError };
		if (!validPositiveFutureOffset(input.dueInSeconds, 1_000, now)) return { ok: false, reason: "dueInSeconds must be a finite positive duration within the supported date range" };
		if (!validPositiveFutureOffset(input.ttlHours, 3_600_000, now)) return { ok: false, reason: "ttlHours must be a finite positive duration within the supported date range" };
		const scan = scanContent(text);
		if (!scan.ok) return { ok: false, reason: scan.reason ?? "rejected by content scanner" };
		const makeInput = { text, persona: this.scope.persona } as Parameters<typeof makeBacklog>[0];
		if (input.tags) makeInput.tags = input.tags;
		if (input.dueInSeconds !== undefined) makeInput.dueInSeconds = input.dueInSeconds;
		if (input.ttlHours !== undefined) makeInput.ttlHours = input.ttlHours;
		const entry = makeBacklog(makeInput, now);
		try {
			let refused: BacklogEntry | undefined;
			let kept: BacklogEntry | undefined;
			await this.backlog.update((es) => {
				this.assertMemoryOwner("backlog add");
				const commitTime = this.now();
				if (isBacklogExpired(entry, commitTime)) throw new Error("backlog item expired before commit");
				refused = undefined;
				kept = undefined;
				const retained = retainedBacklog(es, commitTime, entry.id);
				const existing = retained.find((e) => e.id === entry.id);
				if (existing && existing.state !== "open") {
					refused = existing;
					return es;
				}
				if (existing) {
					const merged: BacklogEntry = { ...existing };
					if (entry.dueAtEpochMs !== undefined) merged.dueAtEpochMs = entry.dueAtEpochMs;
					if (entry.expiresAt !== undefined) merged.expiresAt = new Date(Math.max(Date.parse(entry.expiresAt), merged.dueAtEpochMs ?? -Infinity)).toISOString();
					kept = merged;
					return es.map((e) => (e === existing ? merged : e));
				}
				return [...compactTerminal(retained), entry];
			});
			if (!this.ownerCurrent()) return { ok: false, reason: "backlog owner changed; the add may have committed in its original scope" };
			if (refused) return { ok: false, reason: `backlog item already ${refused.state} — use a new wording, or done/drop first` };
			return { ok: true, entry: kept ?? entry };
		} catch (err) {
			return { ok: false, reason: storageFailure(err) };
		}
	}

	/** The active view must be correct even when disk cleanup is deferred. */
	private liveBacklog(rows: readonly BacklogEntry[], now: number, opts: BacklogListOptions = {}): BacklogEntry[] {
		const entries = viewFor(pruneExpiredBacklog(rows, now), this.scope.persona, opts.all ?? false);
		return opts.state ? entries.filter((e) => e.state === opts.state) : openItems(entries);
	}

	private async backlogView(opts: BacklogListOptions): Promise<BacklogEntry[]> {
		const snapshot = await this.backlog.load();
		const now = this.now();
		return this.safeBacklog(orderBacklog(this.liveBacklog(snapshot.entries, now, opts), now));
	}

	/** The persona's unfinished view by default; `all` crosses personas and `state` selects history. */
	async backlogList(opts: BacklogListOptions = {}): Promise<BacklogEntry[]> {
		const entries = await this.backlogView(opts);
		return opts.max === undefined ? entries : entries.slice(0, clampBacklogMax(opts.max));
	}

	/** Bounded tool-facing backlog page with an explicit withheld count. */
	async backlogListPage(opts: BacklogListOptions = {}): Promise<BacklogListPage> {
		const entries = await this.backlogView(opts);
		const max = clampBacklogMax(opts.max);
		return { items: entries.slice(0, max), total: entries.length, withheld: Math.max(0, entries.length - max) };
	}

	/** Transition one backlog item; ok=false when the id is unknown. */
	async backlogSet(id: string, state: BacklogState, note?: string): Promise<BacklogSetResult> {
		if (!this.ownerCurrent()) return { ok: false, reason: "backlog owner is unavailable" };
		if (note !== undefined && (typeof note !== "string" || note.length > MAX_BACKLOG_NOTE_CHARS)) {
			return { ok: false, reason: `backlog note exceeds ${MAX_BACKLOG_NOTE_CHARS} characters` };
		}
		if (note !== undefined) {
			const noteScan = scanContent(note);
			if (!noteScan.ok) return { ok: false, reason: `backlog note rejected: ${noteScan.reason ?? "content policy"}` };
		}
		try {
			let outcome: TransitionResult = { ok: false, entries: [], reason: "not_found" };
			const store = await this.backlog.update((es) => {
				this.assertMemoryOwner("backlog transition");
				const current = es.find((entry) => entry.id === id);
				outcome = current && isBacklogExpired(current, this.now())
					? { ok: false, entries: es, reason: "not_found" }
					: transition(es, id, state, note);
				return outcome.entries;
			});
			if (!this.ownerCurrent()) return { ok: false, reason: "backlog owner changed; the transition may have committed in its original scope" };
			if (outcome.ok) {
				const entry = store.entries.find((e) => e.id === id);
				return entry ? { ok: true, entry } : { ok: false, reason: "backlog item disappeared during update" };
			}
			if (outcome.reason === "not_found") return { ok: false, reason: "backlog item not found" };
			const current = store.entries.find((e) => e.id === id);
			if (current) {
				const closed = current.state === "done" || current.state === "dropped";
				return {
					ok: false,
					reason: closed
						? `already ${current.state} — cannot ${state === "taken" ? "take" : state} a closed item`
						: `already ${current.state} — use done or drop`,
				};
			}
			return { ok: false, reason: `cannot transition backlog item to ${state}` };
		} catch (err) {
			return { ok: false, reason: storageFailure(err) };
		}
	}

	/** Include overdue alarms until acknowledged, even at their item's expiry. */
	async pendingWakeItems(): Promise<BacklogEntry[]> {
		const entries = (await this.backlog.load()).entries.filter(hasPendingWake);
		return this.safeBacklog(orderBacklog(entries, this.now()));
	}

	/**
	 * Delete expired STM and backlog rows from disk. Call after delivering due wakes (so a lead that
	 * expires at its due time still gets one reminder) and before injection so stale leads never
	 * re-enter the prompt. Best-effort: a store error must not block the session.
	 */
	async sweepExpired(): Promise<{ stmRemoved: number; backlogRemoved: number }> {
		const now = this.now();
		let stmRemoved = 0;
		let backlogRemoved = 0;
		try {
			await withFileLock(this.memoryMutationLock, async () => {
				const stm = await this.stm.load();
				const kept = pruneExpired(stm.entries, now);
				stmRemoved = stm.entries.length - kept.length;
				if (stmRemoved > 0) await this.stm.update(() => kept);
			});
			const backlog = await this.backlog.load();
			const keptB = retainedBacklog(backlog.entries, now);
			if (keptB.length < backlog.entries.length) {
				// Another supervisor may append or settle work after the unlocked read. Prune the
				// current locked state instead of replacing it with that earlier snapshot.
				await this.backlog.update((entries) => {
					const kept = retainedBacklog(entries, now);
					backlogRemoved = entries.length - kept.length;
					return kept;
				});
			}
		} catch {
			/* hygiene must not take the session down */
		}
		return { stmRemoved, backlogRemoved };
	}

	/**
	 * Clean up for projects nobody reopened and for killed processes: working stores in which every
	 * row has expired, day-old temporary files and wake owners whose process is dead. A busy, damaged
	 * or partly live store is left alone, without waiting; the next session start looks again.
	 */
	async sweepAbandoned(ownerIsDead: (path: string) => boolean): Promise<void> {
		const { ltm, projectLtm, stm, backlog } = this.scope.paths;
		const now = this.now();
		for (const dir of [ltm, projectLtm, stm, backlog].map((path) => dirname(path))) {
			for (const name of await readdir(dir).catch(() => [])) {
				const path = join(dir, name);
				try {
					if (/^\..+\.tmp-[a-f0-9]{32}$/.test(name)) {
						// A Windows copy keeps its source's modification time; ctime tells when this file appeared.
						const { mtimeMs, ctimeMs } = await lstat(path);
						if (now - Math.max(mtimeMs, ctimeMs) > 24 * 3_600_000) await unlink(path);
					} else if (name.endsWith(".wakeowner")) {
						if (ownerIsDead(path)) await unlink(path);
					} else if (/^(?!.*\.json\.).+\.json$/.test(name) && path !== stm && path !== backlog && !(await lockIsBusy(`${path}.lock`))) {
						if (dir === dirname(stm)) await new JsonStore(path, this.shortOpts).removeIf((rows) => pruneExpired(rows, now).length === 0);
						else if (dir === dirname(backlog)) await new JsonStore(path, this.backlogOpts).removeIf((rows) => retainedBacklog(rows, now).length === 0);
					}
				} catch { /* in use, unreadable or just removed */ }
			}
		}
	}

	/** Acknowledge only the shown deadline; a concurrent renewal must keep its new alarm. */
	async acknowledgeDue(shown: readonly { id: string; dueAtEpochMs: number }[]): Promise<number> {
		if (shown.length === 0 || !this.ownerCurrent()) return 0;
		const wanted = new Map(shown.map((item) => [item.id, item.dueAtEpochMs]));
		let cleared = 0;
		try {
			await this.backlog.update((es) => {
				this.assertMemoryOwner("reminder acknowledgement");
				cleared = 0;
				return es.map((e) => {
					if (!hasPendingWake(e) || wanted.get(e.id) !== e.dueAtEpochMs) return e;
					cleared++;
					const next: BacklogEntry = { ...e };
					delete next.dueAtEpochMs;
					return next;
				});
			});
			return cleared;
		} catch {
			return 0;
		}
	}

	// ── injection ───────────────────────────────────────────────────────────────

	/**
	 * Wipe THIS PROJECT's short-term memory and backlog. Long-term persona identity (private + shared)
	 * is left intact — that is not workspace-scoped. Counts every stored STM/backlog row, including
	 * expired notes and closed leads, because "reset" means the files are empty.
	 */
	async resetWorkspace(): Promise<WorkspaceResetResult> {
		try {
			let stmRemoved = 0;
			let backlogRemoved = 0;
			await withFileLock(this.memoryMutationLock, async () => {
				this.assertMemoryOwner("reset");
				if ((await this.stm.load()).entries.length) await this.stm.update((entries) => {
					this.assertMemoryOwner("reset");
					stmRemoved = entries.length;
					return [];
				});
			});
			if ((await this.backlog.load()).entries.length) await this.backlog.update((entries) => {
				this.assertMemoryOwner("backlog reset");
				backlogRemoved = entries.length;
				return [];
			});
			const ltmKept = (await this.longMemories()).size + (await this.projectLtm.load()).entries.length;
			return { ok: true, stmRemoved, backlogRemoved, ltmKept };
		} catch (err) {
			return { ok: false, reason: storageFailure(err) };
		}
	}

	/** Cheap counts for the status line and `/mind` header (expired STM and closed backlog excluded). */
	async summary(): Promise<{ ltm: number; projectLtm: number; stm: number; backlogOpen: number }> {
		const now = this.now();
		const [ltm, project, stm, backlog] = await Promise.all([this.longMemories(), this.projectLtm.load(), this.stm.load(), this.backlog.load()]);
		return { ltm: ltm.size, projectLtm: project.entries.length, stm: pruneExpired(stm.entries, now).length, backlogOpen: this.liveBacklog(backlog.entries, now).length };
	}

	/**
	 * Assemble the deterministic `<persona-mind>` block. Full mode = long-term ⊕ working-context ⊕
	 * open backlog. `lean` mode (a DELEGATED worker leg) = durable identity (long-term) selected for its
	 * launch task ONLY, dropping the supervisor's working-context (STM) and backlog: a one-shot worker is not the
	 * persona, so it inherits who the persona IS but not the supervisor's project state or deferred
	 * intent. (The caller also withholds the write tools + wakes from a leg — see index.ts.)
	 */
	async buildInjection(opts: { lean?: boolean; tools?: readonly string[]; query?: string; fallbackQuery?: string; onTopical?: () => void; fixedBlocks?: readonly string[]; cleanup?: boolean; leanReferenceTime?: number } = {}): Promise<string> {
		// Workers inherit a read-only lean block; they must not mutate the supervisor's stores.
		// A background import may own the profile lock while awaiting another store writer. Reads
		// already filter expiry; defer disk hygiene until a later turn rather than joining that import.
		if (!opts.lean && opts.cleanup !== false) await this.sweepExpired();
		const now = this.now();
		const project = !opts.lean && !this.scope.homeWorkspace;
		const [identity, projectRaw, stmRaw, backlogRaw] = await Promise.all([
			this.longMemories(), project ? this.projectLtm.load() : undefined,
			project ? this.stm.load() : undefined, project ? this.backlog.load() : undefined,
		]);
		const shared = new Set<MemoryEntry>();
		const alsoPersona = new Set<MemoryEntry>();
		const ltm = Array.from(identity.values(), ({ entry, locations }) => {
			if (locations.targets.includes("shared")) {
				shared.add(entry);
				if (locations.targets.includes("persona")) alsoPersona.add(entry);
			}
			return entry;
		});
		const selection = renderMindSelection({
			persona: this.scope.persona,
			ltm: this.safeMemories(ltm, "long-term"),
			shared, alsoPersona,
			projectLtm: this.safeMemories(projectRaw?.entries ?? [], "project long-term"),
			stm: this.safeMemories(pruneExpired(stmRaw?.entries ?? [], now), "short-term"),
			backlog: this.safeBacklog(orderBacklog(this.liveBacklog(backlogRaw?.entries ?? [], now), now)),
			now: opts.lean ? opts.leanReferenceTime ?? now : now,
			...(opts.lean ? { lean: true } : {}),
			...(opts.tools ? { tools: opts.tools } : {}),
			...(opts.query === undefined ? {} : { query: opts.query }),
			...(opts.fallbackQuery === undefined ? {} : { fallbackQuery: opts.fallbackQuery }),
			...(opts.fixedBlocks === undefined ? {} : { fixedBlocks: opts.fixedBlocks }),
			...(this.budget ? { budget: this.budget } : {}),
		});
		if (selection.topical) opts.onTopical?.();
		return selection.text;
	}
}
