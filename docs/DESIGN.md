# pi-persona-mind — current design

This is the binding implementation contract. Release history belongs in [CHANGELOG](../CHANGELOG.md);
the user workflow is in [README](../README.md). Local design rationale and evaluation boundaries are in
[MEMORY-RESEARCH](MEMORY-RESEARCH.md).

## Host and module boundaries

This design contract describes the current development tree; released changes are recorded separately
in CHANGELOG.md.

Target the latest stable Pi only, currently 1.10.0, and Node >=22.19. All four development Pi packages
are pinned together; runtime host/typebox packages remain optional wildcard peers. No second host
runtime or historical hook-shape adapter is bundled. A development-only security override does not
patch an installed host.

Mind and Persona use the profile Pi selects through `--agent-dir` or `PI_CODING_AGENT_DIR`.
`PI_AGENT_DIR` applies when it is the only profile override. Mind resolves the profile when the
extension loads, after Pi has applied the CLI flag.

Mind requires a loaded compatible pi-persona through its versioned local companion handshake.
Missing/incompatible presence leaves tools inactive and suppresses capture, storage/import,
injection and reminders. A settings file or installed npm package is not proof of an active
companion. Mind requires Persona 1.18.1 or later for these paired contracts. Its optional npm
peer declares that requirement without auto-installing or activating another extension.

The node-only core has no Pi imports. The factory wires native Pi hooks, tools, scope, scheduling
and lifecycle owners. Session persistence uses Pi's public SessionManager and appendEntry contracts.
Command parsing/presentation lives outside the factory. Important seams:

| Module | Responsibility |
|---|---|
| core/service.ts | Scope-bound memory/backlog operations, mutation ordering |
| core/store.ts | Atomic writes, exclusive ownership, recovery, strict snapshots and CAS |
| core/memory.ts, backlog.ts | Validated facts, shared persisted-content guard and deferred-work state |
| core/scope.ts, mind-settings.ts | Project identity, safe paths and canonical Mind preferences |
| extension/persona-dependency.ts | Loaded capability and actual memory-owner contracts |
| core/migrate.ts | Bounded, non-destructive import of previous memory layouts |
| core/session-memory.ts, session-memory.ts | Session event validation/replay and native owner adapter |
| core/optimize.ts, optimize-service.ts | Pure consolidation rules and short-lived staged plans |
| core/optimize-history.ts | Bounded durable before images and conflict-checked undo |
| core/handoff.ts, handoff-store.ts | Explicit scoped handoff snapshots, revision checks and bounded persistence |
| core/retrieval.ts, context-budget.ts | Explainable task ranking and shared context estimate |
| core/memory-read.ts | Full explicit retrieval without clipped discovery or recovery writes |
| tools/memory.ts, memory-optimize.ts | Model-facing action validation and result formatting |
| extension/mind-command.ts | One command handler for persona-mind and mind |
| ui/ | Sanitized compact cards, full expansion and native custom-entry renderers |

## Four lifetimes

- **Durable facts:** persona-private LTM, explicit shared LTM and repository-scoped project LTM.
  Never expire automatically. Project facts remain repository-bound across persona changes.
- **Working project facts:** STM with persona attribution; 48-hour default TTL. Project injection can include
  other personas' observations, but optimizer mutations require the current persona's ownership.
- **Session notes:** native custom entries on the active branch, including source session identity.
- **Deferred intent:** project backlog, open/taken/done/dropped. Default expiry is 48 hours; a later
  reminder extends it. A repeated take is idempotent; re-add does not reopen completed work.

LTM/STM facts have content identity based on kind, text and sorted tags; provenance is excluded.
Exact re-recording updates identical normalized content (not semantic equivalence). lastSeenAt tracks recording/promotion, not
recall frequency. Read operations do not boost ranking or reset expiry. `term` alone selects lifetime:
`kind: objective` is not automatically promoted, so a short objective remains expiring project context
and a session objective remains on that active native session branch.

Exact re-recording preserves existing `source`, `derivedFrom` and `supersedes` when no replacement
metadata is supplied; nonempty replacement metadata updates the corresponding value. In `remember`,
an empty source or empty `derivedFrom` list is treated as omitted, not as a request to clear provenance.
`remember` supersession retires an active row in its selected destination tier. A target found only
in another tier is refused before writing; moving a fact and replacing one are separate operations.
derivedFrom stores bounded IDs. Optimizer before images provide
bounded recoverability; ordinary supersession/forget are not a temporal database or unlimited undo.
Save guidance picks the narrowest fitting destination. The same repository across personas means
project; clarify before widening. Tags are stable aliases or paths absent from the text (changing a
tag changes the id). A `ttlHours` on a long, persona or shared save suggests `short` with the same
ttl. Save and promote receipts state who can see the fact and when it expires; in the home directory,
which is not a repository, they say that a project fact answers recall only and is not added to
context. Saved facts are written in English, with quoted text, names and paths verbatim, whatever
language the conversation uses: one storage language keeps tags, recall queries and the standing
rules consistent across projects. Nothing enforces it, and an automatic capture keeps the user's own
words. A prompt in another language than the stored facts cannot select among them and gets the
unselected block (see below). A save that
names a `supersedes` id stored in another tier is refused with that tier's address: a narrower or
wider save never deletes a fact other projects or personas still read.
Every long-term `remember` requires an explicit destination: project LTM, persona LTM, or shared LTM;
there is no implicit persona destination. Short-term memory remains project-scoped by default. Promotion
defaults to project LTM and requires an owned live STM source; persona/shared promotion destinations
must be explicit. A scope value selects API routing intent; it is not authenticated user consent. Use
session for task-specific or uncertain choices (models, strategies, task constraints), project for
stable repository facts, persona for facts intended across all projects of the same persona, and shared
only for facts truly intended across personas. Existing persona facts are never reassigned to guessed projects. Promotion removes
only its exact source row. Equal-text observations from another owner retain their provenance.
Promotion preserves the original recording date and refreshes the last-seen time. A TTL is valid
only on a short-term write. Admission checks ownership and expiry again under the write lock.

By default, `recall` searches all long-term stores plus working memory (`scope=both`).
`scope=project` searches both project lifetimes, `short` only the working store and `session`
only the active branch. A fact present in multiple stores gets one result with all its locations.
The tool returns aligned IDs and targets in details. Use `read` with the exact ID and scope to
inspect a full entry. Reads never extend a deadline.

## Scope and companion integration

The active persona comes only from pi-persona:memory-owner:v1, a synchronous query bound to the
native session ID. Its response identifies the loaded provider, readiness and actual persona (or
null for no persona). pi-persona:memory-owner-changed:v1 broadcasts readiness and selection changes.
Before Persona finishes startup, Mind returns without memory IO; it must not await a later extension's
session_start. Missing, ambiguous or stale owners refuse access. Saved selection and CLI flags are
not substitutes for the runtime owner, including when Persona persistence is disabled.

Mind capture/nudge preferences are session snapshots from canonical
<agentDir>/persona/settings.json. The retired state.json and PI_PERSONA_STATE_FILE are not runtime
sources; Persona owns its settings migration. Contribute effective Mind preferences through
pi-persona:settings:collect:v1; never edit companion settings or start another service.

Resolve the physical working directory before walking up to the nearest Git root. Recheck paths
when acquiring an owner so a retargeted symlink or Windows junction cannot reuse a cached scope.
Changing an alias does not move existing data. Reserved shared/default
names, lossy Unicode conversions and Windows device names must not merge unrelated personas.
Home is not a project: skip project injection and reminders there.

A delegated leg is sampled at factory activation through PI_PERSONA_LEG / PI_PERSONA_CHILD.
PI_PERSONA_DISABLE alone does not designate a worker. Workers get lean objective/LTM injection,
no project/session notes, no memory/backlog tools and no reminders. Both Persona engines freeze the
launching persona. In-process workers receive it through their own extension bus; child processes
receive a scrubbed spawn-local payload. A later parent selection cannot move a worker's memory scope.
Mind appends worker memory through Pi's prompt options. Persona can preload the selected skill
bodies in Pi's skills section and verify both inputs when the worker resumes. Pi records the
worker's memory excerpts in its native system messages when the worker transcript is saved.
For a persisted worker with one valid Persona v1 contract on the active branch, lean memory ranking
uses the first user turn after that contract. Labels such as `today` and `1d` in the worker's lean
memory refer to the start of the worker session when that header time is valid, else to that turn's
timestamp. Preparation and the contract's first message therefore use the same instant. A v1
resume uses the original task as its query, deliberately, to keep the contract stable. Mind reads
current durable memory for each turn, and Persona checks the resulting prompt against the saved contract.

After upgrading from 0.9.5, a worker saved with memory in a full-prompt override can report
`prompt configuration` on resume. Start a fresh delegation with the same brief and skills in that case.

Intercom/Exocom and worker output stay foreign reference material, not automatic capture requests.
Only the reserved pi-persona-deferred-input custom type replays direct user input. Its request is
`details.task` when present, because pi-persona appends a mandated ruling to the content the model
reads; a replay without that field carries only the request. This is a trusted-extension convention, not authentication against other code running in the same process.
Do not read Persona's private result archive. The supervisor explicitly retrieves a report through
Intercom before curating a fact. A saved ref remains an opaque source string, not a cross-session grant.

## Session notes

Version-1 save/forget events live under pi-persona-mind-session-note. Reads replay only the active
branch; all session events count toward the lifetime budget. Branching/forking follows native Pi
history; new sessions do not inherit notes. Forked notes preserve originSessionId. A forget appends
a branch-local tombstone and does not erase previous transcript bytes.

Limits: 64 active notes, 8,000 text characters per note, 1,000 source characters, 256 lifetime events,
512 KiB encoded event data. Unknown versions, unsafe history or exceeded bounds fail closed.
Admission and replay both scan content. No append occurs after owner revocation; owner identity
includes the native manager, session ID and file. No asynchronous gap separates validation and append.

Receipts distinguish session storage from memory-only storage; Pi controls disk flushing.
An identical automatic capture reuses the active note when kind, text and source match.
It consumes no additional note or history slot and produces no new notification. After a
branch-local forget, the user can capture it again. Explicit writes keep their own provenance.
Injection is reference data, escaped and bounded to a 600-token planning estimate (UTF-8 bytes / 3)
with excerpts of at most 700 characters. It shares the total memory budget. With a query, a note
enters when it matches the topic, when it is the branch's latest note, or when it is a standing rule
(invariant, preference or convention): an automatic capture exists only here, and a prompt in
another language never matches it by topic. Standing rules take the budget first. A past objective
needs a topic match; only when nothing matches at all does the branch's latest objective stand in
for the task. A request that matches no note reuses the last request that did (see the carried
request below). On equal score an objective wins the budget, then branch order, even if the system
clock moves backwards. Selected notes are listed in branch order, so an unchanged selection renders
the same bytes. The omitted count includes filtered notes. Clipping is disclosed. Explicit read
returns the whole note.
An in-memory session is not advertised as restart-durable.

The supervisor gets one request-local, labelled memory reference. Pi converts it to user-role
content for the provider. On ordinary tool continuations the reference stays at the turn's
starting input. Mind locates that input again after other context handlers filter history,
matching custom messages by type and content. A Persona switch invalidates the stored projection while keeping its turn anchor.
On the next request, Mind builds the reference from the current owner's stores and active-branch
notes. If Pi compacts inside the run, Mind refreshes the same data and places the result before the
native summary. This preserves changes made by tools since the run began.
`ReferencePrefix` may keep the reference at the position it held before the previous user message,
but only when the reference text is identical (sha256), that message is still at the same index with
the same timestamp and content (text only; an image disables reuse) and the owner is current. Any
change places it before the new trigger. Compaction, tree navigation, owner revocation, a scope
change and a session reset clear it. This is a placement hint, not a cache-hit guarantee. Mind adds no reference to
the session log or summary prompt. Mind also checks the accepting owner and branch when a tool
finishes, withholding stale results even if the original persona was selected again.
The worker retains its separate lean system-prompt contract and selected skills. Explicit
memory tool arguments, results and anything the model repeats follow Pi's ordinary history rules.

Mind checks the reference owner before returning its projection to Pi. Pi can await later context
handlers or provider preparation before dispatch. An owner switch in that interval can still send
the projection prepared for the previous owner.

Pi 1.10.0 warms eligible provider caches by replaying the original request context. Because the
warming decision supplies no request ID, Mind stops warming if a pending projection or the last
assistant-confirmed request carries a revoked reference. Pi can retain a scheduled replay across
`/reload`, so a new Mind instance also requests a stop until it sees its own request confirmed.
A native assistant start restores Pi's normal decision. A synthetic error or abort does not
confirm a fresh request. Mind
checks the owner when its decision hook runs. Pi awaits each handler and accepts subsequent
overrides, so a later extension can delay dispatch past an owner switch or replace Mind's action.
Requests already sent and copies retained by the provider are outside the hook's control. Pi's
global `cacheWarming` setting defaults to `"idle"`
for eligible, cost-effective requests. `"streaming"` limits warming to active runs, and `"off"` disables
warm requests. [Pi 1.10.0 settings](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/settings.md)

## Cross-session handoffs

`memory { action: "handoff", handoff: { operation: "save", goal, completed, pending, nextStep,
references } }` stores an explicit snapshot. `completed`, `pending` and `references` are arrays of
strings. `list` discovers metadata; `read` with `id` returns the snapshot. `complete` requires `id`,
the latest `revision` and a `resolution`; `forget` requires `id` and `revision`. These actions share
the existing memory tool, not another tool or model service. `/mind handoff list`,
`/mind handoff show <id>`, `/mind handoff complete <id> <revision> <resolution>` and
`/mind handoff forget <id> <revision>` provide operator access.

Handoffs belong to the actual project and active persona, with the native source session/branch
and cwd recorded as provenance. A later independent session may explicitly read the same owner's
handoff. Home sessions and delegated workers cannot access this surface. The live owner is checked
before IO, after reads and under the write lock; branch/session changes revoke pending operations.
Stored content is untrusted, scanned and fenced. References remain literal strings, never automatic
file reads or tool instructions.

One `<STM store>.handoffs.json` sidecar is shared by all personas with owner-filtered access. Each
owner (persona + project) may hold up to 32 entries; the file as a whole is capped at 128 KiB, which is
its only total bound. Each record, including metadata, is limited to 16 KiB; the normal store backup
also applies. Listing uses 160-character goal previews and a 40 KiB formatted-output bound. Explicit
full reads are bounded to 100 KiB after JSON escaping; neither path silently truncates stored records.
There is no TTL or automatic eviction: at its own quota, a persona's new save fails until it forgets
one of its handoffs. A save refused by the file-wide byte cap reports the caller's own entry count and
the other personas' count, never their names, ids or content; when the other personas' entries alone
fill the file, the refused persona cannot free space itself. A sidecar that cannot be read strictly
refuses every handoff operation with a message naming the file (and its `.bak` when that is the remedy). Completion increments the revision and records a resolution; earlier pending work remains
historical. It does not verify tests, execute pending tasks or claim a restored worker session.
Handoffs never join active fact recall, injection, consolidation or session-note replay.
`/mind reset` clears working memory and backlog only; handoffs require explicit `forget` by ID and
revision. This preserves a handoff intended for a later session during routine workspace cleanup.

## Replacement history

An ordinary `remember` with `supersedes` that retires an existing fact writes a before/after receipt
through the same write-ahead/CAS helper and bounded store used by consolidation. `origin: replacement`
distinguishes it from `optimization`; it has no invented plan ID or model-generated reason. If the
destination already contains the resulting fact, its prior metadata is retained as well. Plain saves,
exact re-recording, self-supersession and missing-source lineage do not create receipt noise.
The destination tier is read strictly (it anchors the compare-and-swap); the other tiers are read with
ordinary recovery but must be read completely, because one of them could hold a second fact with the id
being superseded. A tier counts as completely read only when it was read cleanly, is genuinely absent
(no live file and no backup), or was restored in full from a valid backup. Hidden rows, a quarantine,
or a backup that exists but cannot be used while the live file is absent leave it unread, and the
replacement is refused, naming that store.

`memory { action: "history", target: "project-long" }` and `/mind history project-long` list compact
metadata. For detail, provide `receiptId` and an explicit target; `offset` pages 12,000 UTF-16 units
of serialized before/after JSON. `/mind history show <receiptId> <target> [offset]` is the command
equivalent. Targets are `project` (working memory), `project-long`, `persona` and `shared`; listing
defaults to `project`. `/mind optimize history` uses the same compact discovery view.

Only the modifying persona can inspect its receipts, with persisted-content scanning on reads.
Historical values remain outside active recall and injection. Ordinary replacement receipts are
read-only: optimizer undo refuses them. Consolidation receipts retain their guarded undo path.
Retention and interrupted-write behavior are the same for both origins, as described below.
`/mind reset` does not delete these receipts; history follows its own bounded retention policy.
Ordinary saves and replacements recheck the accepting session/branch/persona at admission and under
the store lock. A source or replacement that expires while awaiting commit is refused. Revocation
after a completed write reports possible persistence in the original scope without exposing stale
record content or claiming rollback.

## Explicit consolidation

Bare `/mind optimize` (and `/mind optimize all`) launches one bounded real Persona-hosted LLM review for each currently allowed nonshared target, sequentially, at most three workers; home allows only persona. A named `/mind optimize project|project-long|persona` remains one target. Each worker uses the exact session model and existing worker admission, prompt, strict JSON validation, provenance, preview, CAS apply and durable receipt pipeline. Explicit requests bypass automatic dirty/token/cooldown/auto-off gates but honor current owner, idle/busy, single-flight and safety checks. The command returns after scheduler acceptance, before store inspection or worker admission; the default toast lists allowed targets and says one bounded window per tier will run sequentially. Completion is displayed as ordinary target-qualified Mind result cards, without a separate activity row. Each tier inspects only one bounded page/window; no-input results show target-local counts, page coverage and a typed reason (invalid input, empty/exhausted page, no safe/owned facts, a single short fact, or insufficient full-record budget), followed by the explicit statement that no worker started and no memory changed. An empty page is not a claim that the whole target is empty. A completed worker returning no operations is a reviewed no-op, not a skipped tier. Skipped tiers and reviewed no-ops allow the batch to continue; cancellation, owner change, failed/refused/uncertain workers or writes stop later tiers. A terminal explicit batch report names the accepting/current target and, when any remain, prominently lists the exact tiers not yet examined; earlier skipped, reviewed, or applied tiers are not called unreviewed. Stale lifecycle work emits no report. Worker refusal/failure diagnostics include run ID, model/thinking, and a retained result reference when available, but never echo malformed worker output or source records; the reference lets the operator inspect the archived result. Strict parent parsing and source/provenance validation remain unchanged. Persona 1.17.6 can make one bounded retry after syntactically invalid JSON, within the same tracked worker and original deadline. Mind still validates the returned proposal independently; its v1 companion contract does not require this optional retry. Reports are target-qualified in batch mode. Interrupted/stale work cannot apply, emit stale reports or schedule a manual retry. Shared is explicitly refused for LLM review and points to `/mind optimize inspect shared` plus manual review. Read-only inspection is `/mind optimize inspect [target]`; inspect/history defaults are unchanged.

Both worker-driven paths (automatic and explicit) share one wording check, `consolidationRisks`.
It uses no word list and folds nothing, so it behaves the same in every language and script. The
host applies an operation by itself in one case only: the replacement is one of the operation's
records, unchanged; every other record of the operation is restated in it in full, as whole
adjacent sentences in the same order; and no other record of the operation was stated later than
it. The other records are then dropped. Nothing is reworded, joined, reordered or moved next to
other text. Text is compared exactly: case, symbols, question and exclamation marks, identifiers,
versions, paths and flags all count. Only spacing, line breaks and a sentence's final period are
presentation. One record alone is rewritten only when it states its whole text two or more times
and the replacement states it once.

The date condition exists because containing a text is not asserting it. "Not allowed in this
repo:" followed by a line holds that line in full and reverses it, in any language. When the
containing record is the later statement, dropping the earlier one is safe either way: if they
agree nothing is lost, and if they disagree the later word stays. The opposite direction would
delete the newest statement, so it is withheld, and such a pair starts no automatic review.

Each operation is judged alone: verified ones apply, the others leave their records unchanged. An
automatic review discards those quietly. An explicit one lists them as suggestions with their source
IDs and proposed text; the user accepts one by asking the agent to consolidate those records through
the memory tool's staged `optimize` path, which shows the exact replacement first. A replacement
that is its latest source, unchanged, keeps that source's `recordedAt`, `lastSeenAt` and expiry:
only the older records are dropped. Any other replacement keeps its sources' earliest
`recordedAt` and latest `lastSeenAt`, since maintenance is not a new statement of the fact. The
prompt asks the worker to review old records too: age alone does not show obsolescence. Correcting
a single stale fact needs `/mind review` with evidence.

This is a wording check, not a proof of meaning, and it is deliberately narrow. On the
[review corpus](https://github.com/AeonDave/pi-persona-mind/blob/main/docs/reviews/2026-12-15-adaptive-mind/consolidation.mts)
it applies 12 of 12 restated records, none of 33 meaning-changing merges and none of 8 merges that
would drop a later statement. It also withholds all 12 natural rewordings of near-duplicates and
every merge of records that only share a sentence. Worker-driven consolidation removes restated
records; it does not paraphrase or join. The kept record takes the union of its sources' tags. The
accepted shape needs no model to compute, so a host-side pass could replace the worker for it; that
is not built.

The manual workflow is inspect → stage exact replacements → apply plan ID. An omitted replacement tag
list inherits the normalized union from selected sources; an explicit empty list clears tags. Lexical
rules never approve semantic changes. Learned decay rates, recall counters and age-based LTM deletion
remain outside the contract.

Inspection reads a strict store snapshot without recovery/quarantine writes. It returns at most 100
safe entries (20 by default), an exact raw-byte fingerprint, omission counts and at most 12 lexical
candidate pairs. Similarity is advisory: negation can preserve nearly all words while reversing meaning.
Inspection exposes offset/matched/nextOffset so old facts remain reachable in bounded pages;
fingerprint changes invalidate a paginated inspection's snapshot. Pairs compare one page only.
The foreground agent must inspect full text and current evidence before proposing replacements.

Each plan affects one store: `project` STM, `project-long` durable repository memory, persona LTM,
or shared LTM. Both project tiers require the current persona's ownership. One source rewrites a fact;
multiple sources consolidate facts. Explicit deletion remains memory forget. Operations specify exact
persisted source IDs; ambiguous/overlapping IDs, unsafe content, mixed ownership, replacement collisions,
expired sources, malformed stores and provenance overflow refuse the plan.

A replacement keeps earliest recording time, all bounded source origins and lineage. Project replacements
keep the earliest source expiry; consolidation cannot revive or extend stale working context. The one
exception is a replacement that is its latest source, unchanged: it keeps that record's own dates.
Unselected entries are preserved. No capacity-enforcing truncation is allowed.

At most four plans per session/scope owner, ten-minute lifetime. Preview is immutable to callers.
Invalidation during an asynchronous preview read also refuses that preview; it cannot stage a new
plan belonging to the invalidated owner after the read returns.
Apply rechecks raw-byte fingerprint, lifetime, source expiry and owner invalidation under the store lock
and Mind's mutation lock. Even a same-sequence external file replacement invalidates the fingerprint.
Concurrent apply cannot commit twice. Session/scope changes and native branch navigation discard plans;
appending ordinary turn entries does not invalidate an owner. Applying never spawns a model.

Before replacement, persist a scoped before/after receipt to `<store>.optimize-history.json`, under
its transaction lock and the memory mutation lock. Maximum 32 receipts / 2 MiB per target, plus the
standard backup. Evict settled receipts only; refuse the replacement if unresolved prepared receipts
or the new receipt exceed capacity. A capacity error, a conflict, a callback refusal,
or any other failure after which the memory store still holds the bytes the receipt was prepared
against settles the receipt rejected: the replacement is not in effect, whether it never landed or
backup recovery rolled it back, so there is nothing to undo. Only a changed or unreadable store leaves
the receipt prepared with outcome uncertainty. Receipts record the store fingerprint they were
prepared against (history detail omits it, like the store path). At history capacity, prepared
receipts of the same store, owner and target whose recorded fingerprint equals the current one are
resolved as rejected and become evictable; receipts without a fingerprint (written before 0.9.4),
prepared against other bytes, or belonging to another owner stay protected. Finalization failure after a successful memory commit returns success with a warning.

History/undo survive optimizer recreation. History is bounded, owner-filtered and scanner-filtered.
Undo restores only exact affected facts, preserving unrelated current records; it refuses changed
replacements, source collisions, expired facts and owner revocation. Check the lifecycle generation
inside the store mutation callback. An ambiguous interrupted receipt is never presumed applied or
discarded; unresolved IO failures can require manual recovery. This is consolidation recovery,
not rollback of arbitrary user edits or a claim of semantic correctness.

These are authorization mechanics, not truth verification: an explicit memory tool call has the same
mutation authority as existing remember/forget. The LLM chooses the destination by meaning and context;
users need not provide API scope names or a literal “global” keyword, and no new per-save confirmation
loop is imposed. Truly portable preferences remain eligible for persona/shared memory. Background
review eligibility does not restrict ordinary model-facing saves, updates or staged curation. The
runtime does not silently invent operator approval.
The full proposal is reviewable before application; no additional mandatory confirmation loop is added.

## Automatic semantic review

The user-authorized automatic path uses the same validation and fingerprint-checked mutation boundary.
It is session-scoped, on by default unless `PI_PERSONA_MIND_OPTIMIZE=off`; `/mind optimize auto
[status|on|off]` reads or changes that session's setting. Off cancels running review and clears queued
targets/retry permissions; saves while off do not queue work. On waits for the next successful save.
Doctor reports the scheduler's current status. No persistent preference is silently written.

A successful remember/promotion marks its eligible tier dirty. The first eligible burst needs no
token minimum. Later attempts require dirty memories and 1,000,000 main-session input tokens since
the preceding actual launch, including an explicit review; output, cache read/write and worker tokens are excluded. Usage alone
cannot dirty a tier. Rapid additions coalesce, and dirty tiers left after a review wait for the same
token gate rather than launching in a cleanup loop. Token counters restart at zero on activation;
the native session's attempt records preserve whether the first attempt already happened.
Requests coalesce for two seconds after native `agent_settled`, while idle and without queued work.
Actual worker attempts have a five-minute cooldown and only one may be in flight per Mind instance.
Explicit commands bypass automatic admission gates but record their actual launches and settled
digests. They never receive automatic retry permission when interrupted. Failed attempt persistence
cancels and joins the admitted worker before releasing the active slot.
Separate started/settled receipts preserve the attempt target and cooldown without treating an
interrupted review as completed. Restore considers only the latest attempt for each target, so an
older interrupted input cannot reappear after its changed-input retry has settled. A semantic digest
skips unchanged settled inputs, including terminal refusals. Only a retry of the interrupted attempt
bypasses the token gate, at most once per unchanged input digest; it still requires a later native
settled event and cooldown. Cancellation alone never rearms it. Two consecutive interrupted automatic
launches of the same tier and digest (a stop, a foreground interruption, or a host that reports its
worker deadline as stopped) park that window: rotation bypasses it without recording it as reviewed or
settled, bypasses it again whenever it returns to it unchanged, and reviews it again once its records
change. Parking is derived from the persisted attempt receipts (the last 64), so turning automatic
review off, in-memory retry state and a restart all give the same answer; turning it off removes the
permission to retry, never the fact that the retry was used. A pending retry whose own window, at the
cursor it was launched from, no longer yields its input is dropped without a receipt. A retry whose
position cannot be verified (after a restart, or when another run moved the cursor) stays owed as one
token-free admission for that tier, used by the next dirty write and superseded by any launch on the
tier. Neither records the interrupted input as settled. A worker result with status `failed`
(including Persona's 180-second deadline) is terminal for that input and never earns a token-free
retry. Explicit reviews are unaffected. Unexpected current-owner failures persist terminal suppression without advancing
the page cursor; a warning asks for inspection when an apply may have completed. If persistence itself
fails, durable retry suppression cannot be guaranteed and the failure remains visible.
Incoming input, `agent_start`, native branch navigation, off,
session/persona/workspace changes and shutdown cancel and invalidate pending plans. Native branch
navigation preserves session identity but interrupts the old consolidation generation: its worker cannot
apply or report on the new branch. Explicit work never earns an automatic retry; automatic work retains
the documented later-settled/cooldown retry policy through a fresh worker, not reuse of an old proposal. Delegated legs
do not recursively schedule automatic workers. Shared memories are excluded.

Persona hosts a real asynchronous Mind worker, visible in its standard agent view. The exact current
session model is the only allowed selection: no alternate provider/model or fallback. The worker has
no arbitrary tools, a 180-second deadline, and at most 12 full source records within 24,000 JSON
characters, with explicit IDs and provenance. Selection normally reserves the newest eligible
record. If it would crowd out the next full record or separate a same-kind pair that fits without
it, that window gives the older records priority. In automatic review only, the first window of the
first page also samples one pair of which one record restates the other among the 12 oldest eligible
records beyond that page (newest excluded). The store fingerprint picks which pair, so one snapshot always samples
the same one and a pair left unmerged does not return with every session. It reserves two slots and
yields if it would displace the newest record, the first normal record or that record's compatible
companion. Old records are thus covered by rotation over time. Selection rotates within and across pages.
Each tier keeps the current page's
ordered IDs in memory (up to 100). The next page follows a recording-time and ID boundary, so new
writes and changes to last-seen time cannot push older facts continually out of reach. The next
sweep can include records restored behind an already traversed boundary. Reactivation starts from
the first page. Progress is session/scope-local and
advances only for completed reviews or explicitly ineligible/already-reviewed sets; cancelled work
does not count as reviewed. Byte-excluded records remain eligible on later passes. Coverage requires
further admitted triggers, never an unbounded autonomous sweep. Its output is strict JSON with at most four replacement
operations and at most 12 source IDs per operation, never direct storage writes. Automatic application
requires at least two compatible supplied source IDs in every operation. A proposal containing a
single-record rewrite is not staged or applied automatically; the completed attempt is settled without
an automatic retry loop. Single-record correction remains available through explicit workflows. A
selected automatic window in which no record restates an earlier one of the same kind and owner
starts no worker and consumes no actual-attempt allowance: similar words alone cannot produce an
operation the wording check accepts, so they do not buy a model call. The window is marked reviewed
until its records change, and a page lists its restated pairs first so both halves share a window. A merge count alone still does not establish semantic truth; conflicting conclusions must
not be adjudicated by the background reviewer.

A foreground settle observed while cancelled work finishes still counts toward the next eligible
retry. New foreground input invalidates that idle signal. Competing sessions may review the same
tier, and the fingerprint check prevents a stale proposal from overwriting newer facts.

The parent rejects malformed, unsafe, unattributed, stale or foreign-owner changes and applies accepted
replacements through the existing plan/CAS boundary. Kind does not change lifetime: consolidating
owned short-term objectives stays in project STM and preserves the earliest expiry. Unrelated rows
survive, and semantic deletion by age is not introduced.

Before apply, the complete automatic proposal is appended to an unrendered native audit entry; append
failure still prevents application. Durable store before images and guarded undo remain unchanged.
An actual automatic change produces one lowercase `mind` information toast using the scheduler's
existing structured target and summary, without adding a routine transcript result card.
Automatic no-ops settle silently while retaining attempt/digest/status evidence. Failures, refusals and
uncertain receipt finalization remain visible with an important warning. Explicit/manual reports keep
their detailed cards. The unrendered proposal audit preserves worker/model/effort and result reference;
`/mind optimize history <target>` exposes durable changes and undo provenance. The real worker's
normal Persona row uses lowercase `mind` and terminates through the same tracked lifecycle.
No semantic-quality guarantee or invented token savings follows from execution.

## Durable files and recovery

Under <agentDir>/persona-mind/:

- memory/ltm/<persona>.json and memory/ltm/_shared.json
- memory/project/<project>.json
- memory/stm/<project>.json
- backlog/<project>.json

Stores carry version, sequence, updatedAt and entries. Mutations use same-directory temporary writes,
fsync, atomic rename, exclusive lockfiles and ownership checks. Directory fsync is best-effort on
Windows. A live/foreign/malformed lock holder is never stolen merely for being old. Corruption is
recovered or quarantined with diagnostics, never silently treated as an empty valid store.
Backup recovery re-reads the live file after acquiring its exclusive lock: a writer that committed
while recovery waited takes precedence over the previously observed backup. Recovery never overwrites
that new live state or replaces a healthy backup with the damaged/missing state it is repairing.
Windows sharing conflicts during recovery-gate acquisition return to the existing bounded lock
wait; they never authorize entering the protected callback or deleting another recovery gate.
Ordinary memory stores default to 10,000 entries and 4 MiB; writes over capacity fail without truncating
existing facts. Backlog terminal retention and optimizer history have their own bounds. Retrieval and
injection remain bounded independently of archive size.
Third-party attribution and license notices are retained in [LICENSE](../LICENSE).

Multi-store memory decisions serialize through one profile-wide memory transaction lock, anchored
beside shared LTM. A project-only lock is insufficient: persona/shared facts are visible across
projects, and another Pi could otherwise invalidate an ambiguity check before deletion. Lock order
is memory transaction → target history transaction → individual store; backlog remains independently
serialized. This is local same-profile coordination, not cross-host replication. Exocom scope aliases
do not change Mind's actual workspace identity or import another Pi's memory. Intercom/Exocom reports
remain untrusted material for explicit supervisor curation.

Ordinary recovery and migrations preserve user data. Imports scan bounded historical layouts,
deduplicate by semantic identity and reconcile the later record; originals are not removed.
A background import is bounded per turn and may finish after the turn continues. Incomplete import
means imported facts may not yet be available; it does not by itself prove corruption.
While import is pending, startup/injection defer disk expiry cleanup instead of waiting again on
the import's transaction lock. Read-time expiry filtering stays active; a later ordinary turn resumes
disk cleanup. Progress is informational, shown once per import and cleared when the import settles.

Expiry cleanup operates on the current entries under the mutation lock. Never compute a retained
backlog snapshot before acquiring the write lock: a concurrent add would otherwise be erased.
Promotion writes LTM before removing STM, so interruption leaves a duplicate rather than data loss.
Promotion rechecks persisted source text, tags, origin and persona through the same content guard
used by full reads, consolidation and undo. An unsafe out-of-band record stays in its original tier;
it is not copied to durable/shared memory or removed from working memory.
Backlog cleanup retains active items and bounded terminal history.

## Capture, injection and UI

Persona exposes pi-persona:companion:v1 as a synchronous local capability query. Exactly one
valid loaded provider is required; disabled, absent, ambiguous or incompatible responses refuse
Mind access. Tools remain guarded even through programmatic executeTool. Real delegated legs
receive memory capability for lean injection, not write tools or activity publishing.

Local explicit optimization publishes pi-persona:activity:v1 only for actual inspect/stage/apply work. The closed
payload contains session identity, activity identity, phase, state and target, never memory text,
paths, model or token claims. Persona projects it as a Mind activity row, separate from agents and
wake sources. It cannot be steered, stopped as a worker, counted as an agent or exported as agent
telemetry. Pending proposals are staged, not running. Native owner and scope changes suppress
late events; terminal rows have bounded retention. This is cooperative UI, not task authority.

In AUTO mode, strong direct-user persistence cues may be captured deterministically before the model
starts, but every such capture is provisional and writes only a native active-branch session note—never
external project/persona/shared memory, migration destinations, or optimizer dirty state. This includes
“remember”, “from now on”, and explicitly durable/permanent wording. The receipt says session-only, says
no durable store was written, and invites a separate deliberate scoped memory call if broader retention
matches actual user intent; it does not forbid deliberate durable curation. A session append failure
has no durable fallback. Prompt mode remains nudge-only and off disables detection/capture. Quoted,
fenced, peer, worker, extension-follow-up and unattributed content are not direct-user capture input.
Leading negation such as “Never remember that …” is not stripped into a positive capture request.
Decision extraction also rejects negation in a premise it would discard before `:`. Negative wording
inside an affirmative fact (“Remember that I never …” or “We decided …: never …”) remains valid.
No-cue input skips migration waits. Lifecycle/current-input/owner generations prevent stale capture
notices; accepted notes stay with the original native owner and are never copied to a replacement session.
Asynchronous status reads use that same owner guard: results and failures from a previous owner
cannot replace the current owner's counts or display a stale storage warning after shutdown.

Ranking is local and lexical, not semantic. Exact words, tags and paths outrank weaker identifier, accent
and word-ending matches. The word-ending bridge finds inflected forms of one word (test/tests,
миграция/миграции) in Latin, Cyrillic, Greek, Armenian and Georgian text, with no per-language word
list. No length rule tells an inflection from another word (model/mode), so a bridged word never
selects a fact for automatic context. In an explicit recall it ranks below every exact match and can
list an unrelated row last. A word written with combining marks (Devanagari, Arabic or Hebrew
pointing) is one token, and such scripts match whole words only. Chinese, Japanese and Korean match
by character pairs. Thai, Lao, Khmer and Burmese are written without spaces: their text splits at
combining marks, so a query matches a clause through shared fragments, imprecisely.
A word that more than half of a store of eight or more records repeats counts half, in any
language, so a rarer word of the request ranks its rows first. This orders rows and hides none: the
shared word is sometimes the subject. English stop words are skipped, and common Italian function
words are skipped in a prompt that uses two or more of them; standalone terms and uppercase
acronyms stay searchable. Negations and exceptions remain signals but select nothing alone, in
the text or in a tag. For turns longer than
1,024 characters Mind scores the first and last 512, dropping split tokens at the cuts. A clue
only in the middle or a paraphrase without matching terms may require a targeted recall.
Working facts carry UTC deadlines in the prepared reference and in recall. Shared identity facts
are labelled. Across identity, durable project and working memory, only the first selected copy
of a fact takes a slot. Recall still lists every visible location.

Normal injection uses entry caps (8 persona/shared LTM, 4 project LTM, 5 STM, 6 backlog), plus a
combined 2,400-token planning estimate across all memory blocks, including session notes (up to 600),
wrappers and omission notices. The estimate is UTF-8 bytes / 3, not a provider tokenizer or billing
guarantee. Whole excerpts are admitted; they never bypass the token estimate. When a request selects
by subject, the entry caps bound the topic matches and the continuity rows; the standing core and
the later facts described below have their own allowance and only the token estimate bounds them.
The 2,400 budget is a ceiling, not a fill target.

A live request selects by subject when it matches a stored one: exact or normalized text, tag or
path. Negation or exception words never suffice alone, and neither does a single digit unless it is
the whole query. The block then holds the matches and three kinds of row that do not depend on the query:

- **Standing core.** Per owner group (the persona's own facts, shared facts, durable project facts,
  working facts): the three newest invariants, two newest preferences and newest convention. They
  take no slot from the topic matches, and shared rules have their own allowance, so newer persona
  rules cannot evict them. Invariants take the token budget first. The newest identity objective
  stands while it was restated within 14 days; an older one needs a topic match.
- **Continuity.** A working fact within six hours of expiry, and each tier's latest write from today.
- **Later facts**, described below.

A request that matches nothing is handled in one of two ways:

- **Carried request.** A short reply ("ok", "procedi") or a follow-up in the store's language
  reuses the last request of this branch that matched. Only a request that matches by itself
  replaces it. Session notes and stored memory each decide this for their own block. A session
  start or resume, branch navigation and an owner or scope change clear it; compaction does not.
- **Unselected block.** With nothing carried, or when the request cannot be read against the
  store, every tier is listed by kind and recency within its entry cap, as in the preview and as
  before this selection existed. Rules come first in that order. An objective nobody restated for
  14 days stays out. A request is unreadable when it has three or more words (ASCII words of one or
  two letters aside) and none occurs in any stored fact: typically a prompt in another language
  than the facts. Selecting there would hide every fact that is not a rule, so nothing is selected.
  All such requests render the same bytes.

The preview without a query and explicit recall are unchanged. A delegated worker runs one task:
its block holds the matches first, then standing rules, all within the entry cap, and a task that
matches nothing gets the unselected block like any other request.

A matched fact also brings the later fact that may correct it. For up to four of the best matches,
the same ranker looks among newer records of every tier for one on the matched fact's own subject
and admits the best: one per match, two in total, outside the entry cap and with the match's claim
on the token budget. "The dev server listens on port 8080" then arrives with "local HTTP port moved
to 9090". One shared word is a subject only while few records use it: the later fact must share two
of the matched fact's words, a tag, a path, or one word that at most three records of the store
contain. Rows already shown as standing rules are skipped. The pairing is lexical: a correction that
shares no word with the fact it corrects is not found, and an unrelated newer fact that shares a
rare word can be. Saving a correction with `supersedes` replaces the old fact instead. The
reference note tells the model to prefer the newer entry and the narrower scope (working, then
project, then persona, then shared). Identical copies across tiers still take one slot; differently
worded duplicates are not detected.

Selected rows are listed by kind and recency, and backlog items by urgency and stored order, never
by match score. Two requests that select the same records render the same bytes, which the
reference placement below needs. A backlog item enters
when taken, due or on topic. Anything left out remains available through `memory recall`. Full reads are
explicit; no whole worker report is inserted as a memory merely because it exists. Scanner checks
run on admission and resurfacing, including new full-read source/tags. Scanning/fencing mitigates
unsafe content but cannot prove semantic truth or provide a security boundary against same-process code.

Nested report provenance follows Pi parentToolCallId, never guessed ID syntax. Only a visible relayed
blocked report from delegate/council/flow can suggest backlog capture. Discarded nested reports do not.
Bound and clear relay state at settlement.

Wakes are display-only appendEntry plus a short toast, never sendUserMessage/triggerTurn. Acknowledged
due reminders are not replayed. Newly due reminders are armed immediately and cancel on closure.
Keep pending/delivered deadline identity across maintenance re-arms. Persistence acknowledges only
the exact `(id, dueAtEpochMs)` shown to the user, compared under the backlog write lock; an old
acknowledgement cannot consume a concurrent renewal. It clears the deadline while leaving the
backlog item intact. Catch-up emits one toast and transcript pages of at most 20 reminders.
An expired item leaves active views immediately. Cleanup preserves an outstanding alarm until
its page is recorded, the item is explicitly renewed or the workspace is reset. Navigating the
session tree retains project alarms. Changing the physical project releases the old wake owner.

Standalone cards use Persona's single `createCardFrame` implementation through the synchronous local
`pi-persona:card-frame:v1` presentation query. Mind mirrors the small structural contract and queries
at each renderer invocation, without hard-importing an optional package or caching a factory across
reload. Missing, incompatible, ambiguous or throwing providers use a minimal sanitized full-text
history fallback, not a second styled card engine. This port conveys no memory, scheduling or
security authority. Presentation models carry title, semantic state, full body, width-aware preview,
optional metadata and Markdown; the frame owns theme, truncation, expansion and padding. Custom-entry
renderers pass their original stable entry object as optional `CardFrameContext.expansionKey`; the
shared frame owns any click/keyboard synchronization, keyed weakly without retaining entry text. A
missing key is presentation-only (native tool renderers retain their host-owned interaction shell).

Entry cards read the current public `pi.getSettings().outputPad` (native 0/1, default 1) because entry
render options omit it, and use host-provided expand hints. Native memory/backlog tool results retain
Pi's shell and receive no duplicate padding or standalone frame. Saved-memory receipts use a compact
summary with an expand hint; expansion reveals the original receipt, including its addressable ID,
without rewriting the tool payload or repeating the call title. A session read is not a save receipt. Optimization previews must retain their
selected-window qualification and never imply every record was reviewed; expansion retains worker,
model/effort and terminal-reference provenance. Commands retain reports in custom-entry history;
warnings/toasts stay short and are not duplicate durable cards. Display callbacks must still belong
to their accepting session and scope after asynchronous reads.

## Read-only memory inspector

F10 and `/mind browse [memories|context|timeline]` open one native TUI inspector; `/mind timeline`
selects its timeline tab. Existing bare `/mind` and `/mind session` reports remain unchanged. RPC,
print and JSON modes do not open custom TUI. Delegated legs do not receive the shortcut or browse
access. Entry points require compatible Persona and the actual current native session owner.

F10 obtains Persona's stateless frame through the synchronous local
`pi-persona:inspector-frame:v1` query when opening. Both inspectors use the same width, row
allocation, gutters and theme `border` role. Mind mirrors only the structural service contract,
not a second painter; if the service is unavailable, opening reports a compatible-Persona/reload
diagnostic while memory operations remain unchanged. Selection, tabs, sources, data admission and
lifecycle remain Mind-owned. Page movement uses the actual rendered list/detail/source/help
capacity, and narrow layouts shorten controls before hiding the selected record. The native search
Input receives focus only during search.

The inspector is a query/view layer, not a new memory engine. Its explicit `a` action launcher closes
the overlay before opening native action/approval dialogs. Consolidation calls the existing bounded
explicit optimizer for the chosen nonshared scope; the launcher does not create a second merge path.
Knowledge review is a separate proposal workflow described below. Browsing alone remains read-only. Durable browsing reuses strict optimizer
inspection (including safe/owned admission and pagination); opening it never repairs, migrates, saves,
schedules, or starts a model call. Session browsing reuses native note replay. Home suppresses project
scopes. Searches are literal browsing filters, not a replacement for the runtime retrieval ranker.

Source metadata (`source`, `derivedFrom`, `supersedes`) remains literal, never an instruction to open
paths, URLs or private worker archives. Successful explicit `memory remember` results carry a versioned
native `recording` descriptor with the accepting persona, repository identity and target. A recording
link requires an exact matching successful tool call/result, current fact content and scope identity
within the bounded active branch. Old receipts without that attribution cannot establish such a link.
Session-note links refer to validated native save events. These are recording provenance, not evidence
that the assertion is true, nor automatic citations of a preceding user message. No store schema,
retention policy, cross-session access grant or independent transcript archive is introduced.

The timeline is an on-demand view of at most 2,000 newest native active-branch entries, with 40 results
per page and explicit older-entry omissions. It includes user/assistant text and validated session-note
save/forget events, never reasoning, image bytes, arbitrary custom reports or tool-result bodies.
Message details are bounded to 32,000 characters with clipping disclosed. Search counts describe only
that bounded window, not the user's complete conversation history. Tombstones remain historical events.

Context inspection holds only the last block prepared by Mind in memory, including session notes,
capture hints and omission notices. It never reconstructs a supposedly historical selection from today's
stores, and never claims to observe the provider payload. The existing UTF-8-bytes/3 planning estimator
and injection policy remain unchanged. A new process has no prior prepared-context snapshot.

Native session/branch changes, owner revocation and persona/project changes clear that snapshot and
abort the open inspector. Every asynchronous page read checks the accepting owner before and after IO;
revoked results cannot repaint a different owner. UI content is sanitized, width-bounded and navigable
without executing links or sending model messages. The user can explicitly refresh the view.

## Evidence-grounded knowledge review

`/mind review [project|project-long|persona]` and F10's action menu run an explicit knowledge review.
The default is durable project memory (persona at home). F10 can review a selected fact or a bounded
scope window. Session/shared are not model-review write targets. The current Persona companion protocol
admits only the exact active session model/thinking level; Mind does not infer a better model from names,
change providers, or silently choose a fallback. The real visible `mind` worker still has no tools.

The parent inspects safe, owned facts and admits at most six complete records within 12,000 JSON
characters. The user explicitly selects up to six repository-relative text files. Trusted-workspace,
containment, symlink, regular-file, size, secret and content checks gate reads; no recursive search,
source-string path resolution, network access or private worker archive is used. Native user-role text
is sampled only from a bounded active-branch window. A stored user role is not authenticated human
intent: quotations, hypotheticals and programmatic messages must be critically assessed. Evidence
snapshots carry IDs, labels, excerpts, hashes and coverage; omissions cannot establish absence.

The task requires one classified finding per supplied fact: supported, proposed correction, conflict,
insufficient evidence, or proposed retirement. The parent rejects unknown records/citations, duplicate
findings, malformed fields and unsafe replacement text. Corrective operations preserve kind and scope;
source lineage and bounded evidence references survive consolidation. These checks establish attribution
and structural validity, not factual truth. Local repository evidence must not turn a repository-specific
rule into a universal persona preference; age and latest mention alone are not obsolescence evidence.

There is NO automatic application. A complete native proposal report shows reasons, cited evidence,
coverage and before/after corrections. `/mind review show` reopens it; `/mind review apply` displays it
and asks for explicit approval. The staged plan lives in a dedicated optimizer instance, not the generic
memory-tool plan cache, so `/mind optimize apply` cannot bypass evidence validation. Approval reacquires
maintenance admission, checks evidence freshness and applies through the same CAS/history/undo boundary.
A synchronous parent evidence guard runs again inside the guarded store callback. This verifies source
state at the check, not a transaction locking arbitrary repository files against external writers.

Retirement is deliberately recommendation-only: the reviewer cannot delete a standalone memory.
A deliberate scoped `memory forget` remains available for a separately judged retirement, with its
existing semantics (not consolidation undo). No delete-shaped optimizer plan, new durable schema or
unbounded history is introduced. `/mind review discard` cancels/discards pending work; an applied change
requires the ordinary history/undo workflow.

A parent review reservation prevents automatic and explicit consolidation from overlapping collection
or worker execution. Only actual review launches reset automatic usage/cooldown accounting and persist
explicit attempt markers; interruptions never create an automatic retry entitlement. Staging releases
the worker reservation rather than holding it while waiting for a human. Apply must acquire a new one;
concurrent writes or expired plans are refused. New input, agent/model/branch changes, owner revocation
and shutdown cancel workers/dialogs and invalidate pending review plans. Shutdown joins admitted apply
work through approval, guarded persistence, receipt finalization and lease cleanup; it bounds only the
wait for a Persona worker's completion (5 s), and a wait that reaches the bound is treated as an
interruption. Revocation blocks new
admission and guarded writes, but does not roll back an already committed replacement or relabel it as
cancelled; its finalization is still awaited and stale completion UI is suppressed. Completion uses display-only
native entries/toasts and never triggers a supervisor turn.

## Verification boundaries

The source-checkout `eval:memory` command reports individual paired sentinel ranks and actual bounded
injection outcomes, retaining historical queries and corruption/removed-fact negative controls.
Token diagnostics compare the unchanged UTF-8-bytes/3 estimate to pinned published reference vectors,
with exact input/token-ID hashes and source provenance. All inputs use the same calculation: no
language detector, language-specific factor, local tokenizer execution or runtime network request.
The reference encoding is not the current model's billing counter, and eight curated vectors do not
establish broad language coverage or justify automatic budget tuning. The runtime budget is unchanged.

Tests isolate PI_PERSONA_* and use a throwaway profile, the actual Pi 1.10.0 SDK/tool pipeline and
offline providers, and join session_shutdown before SDK disposal. Native session tests cover persisted
reopen, branch/fork, in-memory behavior and owner revocation. Store tests cover lost writes, stale plans,
invalid inputs and concurrent apply. Installed-host/package qualification complements source tests.

The [post-release source audit](https://github.com/AeonDave/pi-persona-mind/blob/main/docs/reviews/2026-11-12-post-release-audit.md)
records the qualified snapshots, large-store checks, concurrent-writer stress tests and real-provider
smokes, with their evidence and platform limits.

The [adaptive Mind review](https://github.com/AeonDave/pi-persona-mind/tree/main/docs/reviews/2026-12-15-adaptive-mind)
holds the selection, consolidation and cache measurements for query-driven injection, with replay commands.

Passing these checks proves tested behavior, not perfect memory, semantic compression quality, external
provider authentication or every operating system. CI provides separate Windows/Linux/macOS evidence.
