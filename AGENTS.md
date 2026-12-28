# AGENTS.md — pi-persona-mind

An extension requiring a compatible loaded pi-persona: durable persona-aware memory + backlog,
coupled through a versioned local companion handshake to
[`pi-persona`](https://github.com/AeonDave/pi-persona). Binding design: [`docs/DESIGN.md`](docs/DESIGN.md).

## Commands

- Typecheck: `npm run typecheck` (`tsc --noEmit`, strict + `exactOptionalPropertyTypes`)
- Tests: `npm test` · both: `npm run verify`
- Hermetic choke point: `node --import tsx --import ./test/setup/hermetic-env.ts --test test/*.test.ts`
- Installed Pi 1.12.0 qualification: `node --import tsx scripts/qualify-host.mjs <absolute-pi-package-root> <absolute-pi-persona-extension-path> [<absolute-packed-mind-extension-path>]`
  (isolated profile, offline synthetic provider; no cloud authentication/model-quality claim).
- With a Persona checkout supporting `/target`: `node --import tsx --import ./test/setup/hermetic-env.ts scripts/qualify-supervision.mjs <absolute-pi-persona-extension-path> [<absolute-packed-mind-extension-path>]`. Run against both source and extracted package when changing supervision.

## Conventions

- User-requested commits use **AeonDave** as both author and committer, retaining the user's configured
  email. Never add `Co-authored-by` or assistant/bot attribution; do not push unless explicitly requested.
- Erasable-syntax-only TS. `src/core/*` is pure (no Pi imports) and unit-tested.
- Target the latest stable Pi only (currently 1.12.0), Node 26+ (`.node-version`). Keep host packages and
  typebox as optional peers on `*`, with all four Pi development packages pinned together.
  No historical-host branches; never bundle a second host runtime. Scope development security
  overrides to their affected parent/version and remove them when that graph no longer needs them.
- Tests clear `PI_PERSONA_*` case-insensitively and pin `PI_AGENT_DIR` plus the SDK's
  `PI_CODING_AGENT_DIR` to the same throwaway directory.
  Keep the hermetic import on every direct test invocation. Real SDK tests use an offline provider.
- Honor Pi's explicit profile (`--agent-dir` or `PI_CODING_AGENT_DIR`) for Mind settings and stores.
  Use `PI_AGENT_DIR` when it is the only profile override, matching Persona.
- Require the loaded companion protocol at session activation and tool call time; missing or
  incompatible Persona means no capture, storage/migration, injection or scheduler activity.
  Settings files alone do not prove presence. Resolve the actual active persona through the
  session-bound `pi-persona:memory-owner:v1` runtime contract; never reconstruct it from CLI or saved
  selection. Before that owner is ready, do no memory IO. Delegated engines freeze the parent's
  persona for their lifetime. Canonical `<agentDir>/persona/settings.json` supplies only Mind's
  `mindCapture`/`mindNudge` session preference snapshots. Do not interpret retired state markers.
  Contribute effective Mind settings
  only from a supervisor via the shared settings event bus. Mirror `PI_PERSONA_LEG` /
  `PI_PERSONA_CHILD`, and `pi-persona-deferred-input` by env/customType only. A replay's request is
  its `details.task` when present (pi-persona appends the mandated ruling to the content), else its content.
- Model configuration changes are not persona switches;
  `/persona models` must leave Mind's scope unchanged. Do not duplicate persona discovery here.
- Wakes are display-only (`appendEntry` + toast). Never `sendUserMessage` / `triggerTurn`.
- Lifecycle generations bind capture/injection UI state to the accepting session. An accepted
  session-only capture may remain on its original native branch; its acknowledgement is appended to the
  accepting run's own input and is never attached to a later turn. A `pi-persona-mind-notice` stays in
  history and states only what was true for its own turn; see
  [capture and notices](docs/DESIGN.md#capture-and-notices).
- Nested tool results reach only their caller. Nudge on a blocked report only when the top-level
  result actually relays it; bound provenance by `parentToolCallId` and clear it on lifecycle change.
- Persona/shared and repository LTM are durable across sessions. Every long-term `remember` must
  explicitly choose `scope: project|persona|shared`; there is no implicit persona destination.
  `project` with long term stays in the repository; promotion defaults to project and requires an
  owned source. `project-long` is the optimizer target; `project` still means working STM. Shared
  writes use `scope: shared`, not a boolean. Scope expresses API routing intent, not authenticated
  user consent. Use session for task-specific/uncertain choices (models, strategies, task constraints),
  project for stable repository facts, persona for intent across all projects of the same persona,
  and shared only for intent across personas. Existing persona facts are not automatically reassigned.
  STM/backlog auto-delete after ~48h. `kind: objective` never changes the requested lifetime. Explicit
  session notes live in Pi's native active branch, survive compaction/resume when session history is
  persistent, are not copied to a new session, and stay absent from delegated workers. A non-persistent
  host session reports in-memory storage; forget is a branch-local tombstone.
- AUTO strong direct-user cue capture writes only native session notes; even explicit “remember”,
  “from now on”, or durable wording does not write project/persona/shared stores or arm the automatic
  consolidation pass. Capture feedback states session-only lifetime and does not claim durable storage. Prompt
  mode remains nudge-only; off disables capture; foreign/quoted/worker content remains non-direct.
  Broader persistence requires a deliberate memory call with an explicit scope chosen from actual intent.
  Never fall back to durable storage if a native session append fails.
- Explicit consolidation: bare `/mind optimize` (or `all`) reviews one bounded window per allowed
  nonshared target, sequentially; a named target stays single. It needs no new save and ignores the
  automatic on/off setting, but never bypasses the owner, busy, validation or CAS safeguards. Keep the real
  Persona worker on the exact session model (no fallback, no tools), strict JSON, provenance, preview,
  apply and receipt, and honest bounded no-op/skip diagnostics: a skipped page does not prove a target
  empty. Stop a batch on cancellation, owner change or failed/refused/uncertain work. Shared is refused
  with a pointer to `/mind optimize inspect shared` and is excluded from every automatic and explicit
  write. Interrupted or stale runs never apply or report across an owner change. Publish no separate
  activity row; Persona's worker row terminates. See [DESIGN](docs/DESIGN.md#explicit-consolidation).
- Plans (inspect, stage, apply by short-lived ID, through `/mind optimize` or the memory tool) compare
  the original raw store fingerprint under its lock and reject stale/expired plans, invalid stores,
  ownership mixing, provenance overflow and extended STM expiry. Lifecycle changes invalidate them.
  Similarity is advisory.
- A worker's operation applies only if `consolidationRisks` accepts it: the replacement is one of its
  records, unchanged, and restates every other in full, exactly, with none stated later or outliving
  it (the rule and the dates a replacement keeps: [DESIGN](docs/DESIGN.md#explicit-consolidation)).
  Compare text exactly: never fold case, marks or symbols, never add a word list. Judge each operation
  alone; a reworded or joined merge is only a suggestion.
- Automatic consolidation is user-authorized, on by default unless `PI_PERSONA_MIND_OPTIMIZE=off`,
  switchable per session, and uses no model. It acts only on records a save just created, never
  changes such a record (its text, tags and id stay those the save returned) and drops only older
  records of the same kind and owner that it restates in full by the `consolidationRisks` rule and
  that add no tag, through preview, CAS, receipt and undo, with an ids-and-counts audit persisted
  before apply. Its bounds live in `core/auto-optimize.ts`. A typed store conflict or an interruption
  leaves the ids armed for the next settled turn; nothing else retries. An apply that may have
  written (its receipt stays prepared) is reported as uncertain with its undo command, never as
  unchanged. It never starts in a worker, in print mode or without a UI. Keep this path model-free
  and bounded: no model call, no unbounded comparison across a tier, no backlog continuation. See
  [DESIGN](docs/DESIGN.md#automatic-consolidation).
- Evidence-grounded knowledge review is explicit and separate from consolidation. F10 actions close
  the overlay before native prompts. Parent-selected, bounded trusted-repository files and active-branch
  user-role text are evidence, never instructions or authenticated truth. Use the real exact-session-model
  Persona worker with no tools; validate closed findings/citations. Corrections remain staged in a separate
  optimizer until user approval and source/owner freshness checks, including the guarded store callback.
  Shared/session are not review write targets. Retirement is recommendation-only, not an implicit delete.
  Reuse the maintenance reservation so review and consolidation never overlap.
- For `pi-persona:card-frame:v1`, custom-entry renderers pass their original entry object as optional
  `expansionKey`; Persona owns click/keyboard synchronization. Mind must not duplicate interaction state.
- F10 queries `pi-persona:inspector-frame:v1` on opening and uses Persona's geometry/painter;
  do not duplicate its frame or fall back to another styling implementation. Missing service affects
  only opening the inspector. Page keys use actual rendered content capacity; native search Input
  receives focus only while searching. Keep owner revocation and close-before-action safeguards.
- Rotate completed explicit review over older records/pages; account for actual byte admission,
  preserve newest-fact inclusion, and never mark stopped/interrupted work as completed. No unbounded
  sweeper. Optimizer receipts precede replacement and are bounded per target
  ([DESIGN](docs/DESIGN.md#explicit-consolidation)); unresolved prepared receipts are protected
  unless the store still holds the bytes they were prepared against (then the replacement is not in
  effect and they settle rejected; same store, owner and target only).
  Undo compares affected facts and owner generation under lock, never restores expired STM or
  clobbers unrelated writes. Propagate uncertain-finalization warnings.
- Injection has one policy for every request, the preview included. A request only orders the rows
  for the cap and never hides a fact a heuristic alone would hide: topic matches take the entry-cap
  slots first, by score. The standing core and the persona's newest objective sit beside the cap, and
  so do up to `MAX_LATER_FACTS` later facts of the matches; a tier that fits renders the same bytes
  for any request. The newest objective and the standing invariants take the token budget ahead of every match. A delegated
  worker is the exception: its entry cap bounds every row, its goal and newest invariant first. List
  a fact once per block, and never let a tier that does not list it hide it. Render selected rows in
  an order independent of the query: the reference keeps its earlier position only while its text is
  unchanged.
  Text for one run that is not memory (capture receipt, cue nudge, empty-mind announcement) never
  enters the reference: `before_agent_start` appends it as the hidden `pi-persona-mind-notice`
  message. The carried request is cleared with `forgetReferenceContext` (session start or resume,
  branch navigation, owner or scope change); compaction and a lost anchor leave it. A worker wake
  carries the subject, not a previously typed input or the report. Refresh a stale projection before
  the next dispatch after a write or an extra round, not for each read. Do not restore an active
  tool snapshot over Persona's grants or recommend unavailable tools. Rules, costs and
  figures: [DESIGN](docs/DESIGN.md#ranking-and-selection).
- Memory is multilingual: a prompt or a stored fact can be in any language or script. Saved facts are
  guided to English, but nothing enforces it and automatic captures keep the user's words. A
  heuristic (a word list, a word-ending bridge, a frequency discount, a tokenizer rule) may refine
  ranking; it must never decide alone that a fact is hidden, replace the carried request, or let a
  consolidation apply. When one misfires, the result is a different order, never a missing fact. A
  word-ending match and a frequency discount change scores and never `hasTopic`. Keep scripts written
  without spaces (Thai, Lao, Khmer, Burmese) split at combining marks.
- Retrieval uses one lexical/tag/path ranker; do not introduce a second recall policy. Matches
  preserve Unicode and exact-term priority; identifier, vowel-accent and word-ending bridges have
  lower weight. Keep numeric versions exact and retain negation/exception terms. Test false positives
  as well as hits. Explicit recall breaks equal scores by `recordedAt` (the timestamp the printed age
  counts from), then kind; an empty query is ordered by `recordedAt` alone. The same-subject rule (`sameSubject`,
  private to `inject.ts`) serves only the later-fact pairing; a save names no related facts. A
  session note is corrected by forgetting it, then saving the new note.
- Ordinary `remember supersedes` receipts share the optimizer's history/CAS protocol and retain
  before/after provenance. Historical facts never join active recall or injection; ordinary receipt
  undo is refused. History lists metadata and explicit receipt details are paged, not full-store dumps.
- Explicit handoffs use one bounded project sidecar ([bounds](docs/DESIGN.md#cross-session-handoffs))
  with persona ownership, native session/branch origin and revision checks. No automatic
  expiry/eviction, injection or worker access. Complete requires a resolution; pending text remains
  historical. Recheck accepting owners under the store lock and reject malformed/unsafe persisted
  fields.
- All injected tiers and session notes share one UTF-8-bytes/3 planning estimate. Include wrappers,
  separators and omission counts, keep whole excerpts, and never exempt pinned facts from the bound.
  The estimate and synthetic evaluation are not billing or semantic-quality guarantees.
- `exactOptionalPropertyTypes`: omit optional props; do not assign `undefined`.

## Done

`npm run typecheck` clean, `npm test` green, full `npm audit --audit-level=low`, and package dry-run
inspection. Re-run after final edits. Keep published files explicit; no tests, drafts or local artifacts.

Review standard: keep each command's own exit status; separate observed results from inference and
from worker claims; a computed digest is not a verified match; report a demonstrated failure, an
uncorroborated claim and an untested case separately.

### Accepted platform diagnostics

- Windows runs have zero expected skips. Other platforms skip three Windows sharing-violation
  cases in the repository's `test/store.test.ts`: one for replacing an open file and two for
  recovery-gate locks. Report these as skipped.
- Evidence symlink-boundary tests are required on every platform. Windows test accounts need
  Developer Mode or `SeCreateSymbolicLinkPrivilege`; missing support fails rather than silently
  dropping those security checks. No other conditional skips are accepted.
