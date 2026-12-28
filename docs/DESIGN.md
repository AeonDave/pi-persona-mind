# pi-persona-mind — current design

This is the binding implementation contract for the current development tree. Release history
belongs in [CHANGELOG](../CHANGELOG.md); the user workflow is in [README](../README.md).

## Host and module boundaries

Target the latest stable Pi only, currently 1.12.0, and Node >=26. All four development Pi packages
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
Use Persona 2.0.0 or later to isolate the internal review worker from inherited memory.
The v1 handshake alone does not guarantee that isolation on earlier Persona releases.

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

Mind keeps deliberately selected facts, working context, session notes and deferred work. It does
not replace Pi's compactor, archive every tool result, provide semantic search or infer a universal
preference from a task-specific choice.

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
Tags are stable aliases or paths absent from the text (changing a tag changes the id). A `ttlHours`
on a long, persona or shared save suggests `short` with the same ttl. Save, renewal and promote
receipts state who can see the fact and when it expires; in the home directory, which is not a
repository, they say that a project fact answers recall only and is not added to context. A save
that only renews a record of the same content already stored in its tier opens with "Already stored
under <id>" and says that nothing new was saved; a promotion whose target already holds the fact says
so, renews it and removes the short-term copy. Saved facts are written in English, with quoted text,
commands, names and paths verbatim, whatever language the conversation uses: one storage language
keeps tags, recall queries and the standing rules consistent across projects. Nothing enforces it,
and an automatic capture keeps the user's own words. A prompt in another language than the stored
facts matches only through the words they share (names, paths, technical terms); one that shares none
sees the same block as any request that matches nothing (see Ranking and selection). A save that
names a `supersedes` id stored in another tier is refused with that tier's address: a narrower or
wider save never deletes a fact other projects or personas still read.

A save whose `supersedes` id retired nothing keeps the save and says so (`replaced: false` in its
details): either the id is the saved fact's own record, so there was nothing to retire, or it matched
no other stored memory in this scope and lifetime, so recall the old fact and retry with its exact
id. The save guideline tells the model to recall a changed fact and save with `supersedes=<old id>`,
and to correct a session note by forgetting it and then saving; otherwise both stay. A plain save
names no related facts: with templated phrasing ("The user prefers ...", "The project uses ...") no
lexical rule separates a correction from an unrelated fact, so such a hint would invite retiring the
wrong one. A session save carrying `supersedes` is refused with that instruction.

Every long-term `remember` requires an explicit destination: project LTM, persona LTM, or shared
LTM; there is no implicit persona destination. Short-term memory remains project-scoped by default.
Promotion defaults to project LTM, requires an owned live STM source and needs an explicit persona or
shared destination. A scope value selects API routing intent; it is not authenticated user consent.
The narrowest fit wins and the agent clarifies before widening: session for task-specific or
uncertain choices (models, strategies, task constraints), project for stable repository facts (also
across personas), persona for facts intended across all projects of the same persona, shared only for
facts truly intended across personas. Existing persona facts are never reassigned to guessed
projects. Promotion removes only its exact source row. Equal-text observations from another owner
retain their provenance. Promotion preserves the original recording date and refreshes the last-seen
time. A TTL is valid only on a short-term write. Admission checks ownership and expiry again under
the write lock.

By default, `recall` searches all long-term stores plus working memory (`scope=both`).
`scope=project` searches both project lifetimes, `short` only the working store and `session`
only the active branch. A fact present in multiple stores gets one result with all its locations.
Each line shows the stored fact's coarse age. Equal scores and an empty query list the more recently
recorded fact first (the timestamp the age counts from); equal scores then go by kind.
The tool returns aligned IDs and targets in details. If a requested store is incomplete (for
example, a row failed validation), recall still returns the readable matches. It names the affected
stores in the text and in `details.incompleteTargets`, not their paths or invalid data. Even zero
matches then say nothing about the unreadable records. A missing file or a complete recovery from
backup is not a partial read. Use `read` with the exact ID and scope to inspect a full entry.

## Scope and companion integration

The active persona comes only from pi-persona:memory-owner:v1, a synchronous query bound to the
native session ID. Its response identifies the loaded provider, readiness and actual persona (or
null for no persona). pi-persona:memory-owner-changed:v1 broadcasts readiness and selection changes.
Before Persona finishes startup, Mind returns without memory IO; it must not await a later extension's
session_start. Missing, ambiguous or stale owners refuse access. Saved selection and CLI flags are
not substitutes for the runtime owner, including when Persona persistence is disabled.

A ready null owner is a neutral supervisor. Its persona tier is the reserved `_default` store,
not a shared tier or a persona definition. A named owner cannot inherit it by switching profiles.
Project data and active-branch notes do not become persona-private on a switch.

While a compatible owner binds, Mind hides its declarations through Pi's `prepareLoadout` but
leaves the active selection to Pi and Persona. A missing or incompatible companion deactivates
the tools. There is no restore of a past selection. Native tool admission and owner checks
remain mandatory even for programmatic calls. Usage hints reflect Pi's active selection at
preparation time, not later changes during a switch. Selection does not disable automatic
reference injection or direct-input capture. The latter follows `mindCapture`; disabling
capture is not a switch for reading existing references. Omit the extension to disable both.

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
Do not filter out newer rules to make a resume pass. Changing even an unrelated shared fact **in
the selected block** can change the prompt. A refusal naming `prompt configuration` identifies the
group, not the cause. Start a fresh worker instead of deleting a fact or changing the contract.
The worker's historical objective date and shortened excerpt marker can also cause this refusal
for older transcripts. A timeout can likewise change whether the prompt contains a memory block.
These changes do not migrate or rewrite saved conversations.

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
An identical session-note save, automatic or explicit, reuses the active note when kind and trimmed
text match, whatever the source; the stored note keeps its original source. An explicit save's result
says it was already noted and names the note's id. A reuse takes no note or history slot, so it
succeeds at the note limit too, and produces no notification. After a branch-local forget, the user
can capture it again.
Injection is reference data, escaped and bounded to a 600-token planning estimate (UTF-8 bytes / 3)
with excerpts of at most 700 characters. It shares the total memory budget. Every note is a
candidate. Standing rules (invariant, preference or convention) take the budget first: an automatic
capture exists only here, and a prompt in another language never matches it by topic. Then come the
topic matches, then every other note, newest first. A bare continuation that matches no note reuses
the last request that did (see the carried request under Ranking and selection). Among equal matches
an objective wins the budget, then branch order, even if the system clock moves backwards. Selected
notes are listed in branch order, so an unchanged selection renders the same bytes. The omitted count
includes notes the budget left out. Clipping is disclosed. Explicit read returns the whole note.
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

Pi 1.12.0 warms eligible provider caches by replaying the original request context. Because the
warming decision supplies no request ID, Mind stops warming if a pending projection or the last
assistant-confirmed request carries a revoked reference. Pi can retain a scheduled replay across
`/reload`, so a new Mind instance also requests a stop until it sees its own request confirmed. A
native assistant start restores Pi's normal decision; a synthetic error or abort does not confirm a
fresh request. Mind checks the owner when its decision hook runs, but Pi awaits each handler and
accepts subsequent overrides, so a later extension can delay dispatch past an owner switch or replace
Mind's action. Requests already sent and copies retained by the provider are outside the hook's
control. Pi's global `cacheWarming` setting defaults to `"idle"` for eligible, cost-effective
requests; `"streaming"` limits warming to active runs and `"off"` disables warm requests.
[Pi 1.12.0 settings](https://github.com/earendil-works/pi/blob/v1.12.0/packages/coding-agent/docs/settings.md)

## Supervision and target continuity

Mind uses native lifecycle events, not a second target state machine. Persona alone admits a
continuation, counts evidence and stops or pauses the target. An extension-launched objective
can rank facts but is not direct capture input. A custom completion report supplies no query
of its own. It can borrow the carried subject, never the older typed input or the report body.
The attributed deferred-input exception above still supplies the original user request.

Within a tool loop, a memory save, promotion, forget, optimization apply/undo or backlog
mutation invalidates the prepared projection and prevents replay of the pre-write warm request.
The next dispatch rebuilds once per batch, even for an uncertain write. Reads, inspections
and history queries reuse the projection. At `agent_end` discard the snapshot but keep the
query and accepting trigger until `agent_settled`: a further round can start without another
input event. This is not a filesystem watch. An out-of-process edit alone does not interrupt
a running tool loop. Ordinary tool results and previous notices remain in native history.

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
revision.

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

## Reviewing branch saves with the supervisor

An operator can inspect the branch without a model via `/mind optimize inspect session`.
The command displays 20 rows per expandable result card, including a literal continuation
command for the next page. It uses the same inventory and owner checks as the tool. A card
is part of native session history; the command does not edit memory, start a worker, send a
user message or authorize a later change. It is not a semantic audit.

Ask the active agent to audit the session's saves. The read-only tool call
`memory { action: "optimize", mode: "inspect", scope: "session" }` pages through active branch
notes plus still-live, safe saves, renewals and promotions identified by structured receipts in
the last 2,000 branch entries. It intersects target and exact ID with strict current store snapshots
for this persona and project root. It does not repair files, inspect other projects, include
project stores at home, create plans, launch a worker, or record a new touch log. An absent
receipt (for example a nested tool call without a transcript result), an older branch entry or
a read alone does not count. Use `max` and `offset` to finish discovery before making changes.
Pass the returned fingerprint with a positive offset. A different ordered set, including an
expiry between pages, refuses continuation; restart at zero. This is not a transaction. The tool returns
excerpts, subject to normal tool-result history, not permission to change the underlying facts.

The supervisor reads full records and checks related facts, exceptions and current evidence via
ordinary recall and read calls. It judges intent, not lexical similarity. Different defaults
and local exceptions can coexist. Ask if the user's intent or destination is unclear. Within
authorized maintenance only, verify the destination copy before considering a separately scoped
forget. This is not an atomic move: stop on failed verification, ambiguous IDs or collateral
copies (`scope=project` addresses working **and** durable project records). Do not extend
lifetime implicitly. This does not admit shared or session records to an optimizer worker.

### Branch inspection decision · 2026-12-16

In a guarded development trial, Sonnet 5.5 low inspected the seven-record branch before
a requested relocation on one of two prompt wordings. A stricter instruction to inspect
first and finish every page also passed only one of two. Both variants moved the authorized
synthetic record, checked the destination and asked about the ambiguous recipient. A
test-only hook restricted writes; the results are not a guarantee of production behavior.
No prompt change was adopted. Use the explicit operator command for a deterministic
inventory. It cannot certify what a model considered or change memory. A persona objective
can still be relevant across projects: correcting a misplaced one requires actual intent,
not its age or similarity.

## Explicit consolidation

Bare `/mind optimize` (and `/mind optimize all`) launches one bounded real Persona-hosted LLM review for each currently allowed nonshared target, sequentially, at most three workers; home allows only persona. A named `/mind optimize project|project-long|persona` remains one target. Each worker uses the exact session model and existing worker admission, prompt, strict JSON validation, provenance, preview, CAS apply and durable receipt pipeline. Explicit requests need no new save and ignore the automatic on/off setting, but honor current owner, idle/busy, single-flight and safety checks. The command returns after scheduler acceptance, before store inspection or worker admission; the default toast lists allowed targets and says one bounded window per tier will run sequentially. Completion is displayed as ordinary target-qualified Mind result cards, without a separate activity row.

Each tier inspects only one bounded page/window; no-input results show target-local counts, page coverage and a typed reason (invalid input, empty/exhausted page, no safe/owned facts, a single short fact, or insufficient full-record budget), followed by the explicit statement that no worker started and no memory changed. An empty page is not a claim that the whole target is empty. A completed worker returning no operations is a reviewed no-op, not a skipped tier. Skipped tiers and reviewed no-ops allow the batch to continue; cancellation, owner change, failed/refused/uncertain workers or writes stop later tiers. A terminal explicit batch report names the accepting/current target and, when any remain, prominently lists the exact tiers not yet examined; earlier skipped, reviewed, or applied tiers are not called unreviewed. Stale lifecycle work emits no report.

Worker refusal/failure diagnostics include run ID, model/thinking, and a retained result reference when available, but never echo malformed worker output or source records; the reference lets the operator inspect the archived result. Persona 1.17.6 can make one bounded retry after syntactically invalid JSON, within the same tracked worker and original deadline. Mind still validates the returned proposal independently; its v1 companion contract does not require this optional retry. Interrupted/stale work cannot apply, emit stale reports or schedule a manual retry. An apply that may have written reports an uncertain outcome with the undo command for its prepared receipt. Shared is explicitly refused for LLM review and points to `/mind optimize inspect shared` plus manual review. Read-only inspection is `/mind optimize inspect [target]`.

The explicit worker is a real asynchronous Persona-hosted Mind worker, visible in its standard agent
view. The exact current session model is the only allowed selection: no alternate provider/model or
fallback. It has no arbitrary tools, a 180-second deadline, and at most 12 full source records within
24,000 JSON characters, with explicit IDs and provenance. Its output is strict JSON with at most four
replacement operations and at most 12 source IDs per operation, never direct storage writes.
Selection normally reserves the newest eligible record. If that would crowd out the next full record
or separate a same-kind pair that fits without it, the window gives the older records priority, and a
page lists its restated pairs first so both halves share a window. Selection rotates within and
across pages. Each tier keeps the current page's ordered IDs in memory (up to 100). The next page
follows a recording-time and ID boundary, so new writes and changes to last-seen time cannot push
older facts continually out of reach. The next sweep can include records restored behind an already
traversed boundary. Reactivation starts from the first page. Progress is session/scope-local and
advances only for completed reviews or explicitly ineligible/already-reviewed sets; cancelled work
does not count as reviewed. Byte-excluded records remain eligible on later passes. Coverage requires
further explicit requests, never an unbounded sweep. The parent rejects malformed, unsafe,
unattributed, stale or foreign-owner changes and applies accepted replacements through the existing
plan/CAS boundary. Kind does not change lifetime: consolidating owned short-term objectives stays in
project STM and preserves the earliest expiry. Unrelated rows survive, and semantic deletion by age is
not introduced. A merge count does not establish semantic truth.

The explicit worker and the automatic pass apply one wording rule, built from the same helpers in
core/auto-optimize.ts. `consolidationRisks` checks the worker's operations against it; the automatic
pass builds only operations that rule accepts. The rule uses no word list and folds nothing, so it behaves the same in every language and script. The host applies an
operation by itself in one case only: the replacement is one of the operation's records, unchanged;
every other record is restated in it in full, as whole adjacent sentences in the same order and as
its exact text; and no other record was stated later than it. The other records are then dropped.
Nothing is reworded, joined, reordered or moved next to other text. Text is compared exactly: case,
symbols, question and exclamation marks, identifiers, versions, paths and flags all count. Only
spacing and a sentence's final period are ignored when comparing sentences, and the kept record must
also hold the dropped record's exact text (trimmed, Unicode NFC): tabs, indentation, double spaces,
NBSP and line endings included, and a multi-line text must start a line, so indentation, YAML
nesting and a Makefile tab keep their meaning. A pair that differs only in spacing is left alone. One
record alone is rewritten only when it states its whole text two or more times and the replacement
states it once, preserving the layout of every copy. In a merge, the exact text must itself occupy
whole sentences, not occur as a fragment elsewhere alongside a differently spaced sentence.

The date and expiry conditions exist because containing a text is not asserting it: "Not allowed in
this repo:" followed by a line holds that line in full and reverses it, in any language. Dropping the
earlier record into the later one is safe either way (if they agree nothing is lost, if they
disagree the later word stays); the opposite direction would delete the newest statement. A dropped
record that would outlive the kept one (it expires later, or never) would shorten how long the fact
is kept. Both are withheld.

Each operation is judged alone: verified ones apply, the others leave their records unchanged. An
explicit review lists them as suggestions with their source IDs and proposed text; the user accepts
one by asking the agent to consolidate those records through the memory tool's staged `optimize`
path, which shows the exact replacement first. A replacement that is its latest source, spacing
aside, stores that source's own text and keeps its `recordedAt`, `lastSeenAt` and expiry: only the
older records are dropped. Any other replacement keeps its sources' earliest `recordedAt` and latest
`lastSeenAt`, since maintenance is not a new statement of the fact. The prompt asks the worker to
review old records too, because age alone does not show obsolescence, and tells it that each other
source must appear in the replacement character for character, spacing and line breaks included, as
whole sentences in the same order. Correcting a single stale fact needs `/mind review` with evidence.

This is a wording check, not a proof of meaning, and it is deliberately narrow. Consolidation removes
restated records; it does not paraphrase or join. Near-duplicates worded differently, records that
only share a sentence and a later short record restated by an earlier longer one stay separate unless
a person accepts a staged merge, which takes the union of its sources' tags. No word list (it covers
one or two languages and misses every synonym) and no folding of case, punctuation or symbols (it
merges `>=` with `<`, a question with a decision, `Config` with `config`) is used: each guesses which
characters carry no meaning, and some text proves it wrong. `test/auto-optimize.test.ts` holds the
meaning-changing, later-statement, symbol, layout and multilingual cases, and a corpus of seven
restated pairs and a three-record chain (ten restated pairs in all), the latest record of each saved,
gives 8 operations (the 8-record cap), 9 dropped records and 17 entries reduced to 8. Whether an unsupervised model can paraphrase stored facts safely is left open; nothing here
measures it.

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
keep the earliest source expiry; consolidation cannot revive or extend stale working context. A
replacement that is its latest source keeps that record's own dates and expiry (see above).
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
resolved as rejected and become evictable; receipts without a fingerprint,
prepared against other bytes, or belonging to another owner stay protected. Finalization failure after a successful memory commit returns success with a warning.

History/undo survive optimizer recreation. History is bounded, owner-filtered and scanner-filtered.
Undo restores only exact affected facts, preserving unrelated current records; it refuses changed
replacements, source collisions, expired facts and owner revocation. Check the lifecycle generation
inside the store mutation callback. An ambiguous interrupted receipt is never presumed applied or
discarded; unresolved IO failures can require manual recovery. This is consolidation recovery,
not rollback of arbitrary user edits or a claim of semantic correctness.

These are authorization mechanics, not truth verification: an explicit memory tool call has the same
mutation authority as existing remember/forget. The LLM chooses the destination by meaning and
context; users need not provide API scope names or a literal “global” keyword, and no per-save
confirmation loop is imposed. Automatic eligibility does not restrict ordinary model-facing saves,
updates or staged curation. The runtime does not silently invent operator approval; the full
proposal is reviewable before application.

## Automatic consolidation

The user-authorized automatic path uses the same validation and fingerprint-checked mutation
boundary, without a model. It is session-scoped, on by default unless `PI_PERSONA_MIND_OPTIMIZE=off`;
`/mind optimize auto [status|on|off]` reads or changes that session's setting. Off cancels a running
pass and clears the armed saves; saves while off arm nothing. On waits for the next save that creates
a record. Doctor reports the scheduler's current status. No persistent preference is silently
written. It never starts in a delegated worker, in print mode or without a UI. Shared memory is never
a target, and in the home directory only the persona tier is.

A remember or promotion that creates a record (a new id; renewing an existing record does not count)
arms that record. At most the 8 latest armed records are kept, across tiers. 2 s after native
`agent_settled`, while idle and without queued work, one single-flight pass per tier takes a strict
snapshot and computes `restatedOperations` for that tier's armed records only. Each armed record is
kept and compared with at most 64 older records of the same kind and owner whose first sentence is
one of its sentences, latest stated first; a record the checks below withhold still counts toward the
64. A record joins the kept one only when the kept record restates it in full, as whole adjacent
sentences in order and as its exact text (trimmed, Unicode NFC: spacing, tabs, NBSP and line endings
included; a multi-line record must start a line); it adds no tag the kept record lacks; it does not
expire later; and the plan rules accept the group (source and provenance bounds, scanner). Receipt
bytes estimated from the records' sizes and the lineage count are checked before a candidate's
sentence comparison or plan; the exact-text comparison runs first, then the expiry and tag checks.
Dropped records stop joining once the receipt's
before/after images reach 128 KiB.

The kept record's text, tags and content-addressed id stay those the save returned, so the id the
memory tool reported keeps resolving; it keeps its dates and expiry and gains the dropped ids as
lineage (a saved record with leading or trailing space keeps nothing). A record that would add a tag,
and restated records that no new save touches, stay for explicit `/mind optimize`, which can apply a
tag-adding merge (the kept record then takes the union of tags and a new id). A pair that differs only
in spacing is dropped by neither path; explicit review only suggests it.

The operations go through preview and CAS apply with a write-ahead receipt, so `/mind optimize
history` and guarded undo cover them. Each armed record is decided once. A store conflict at preview
or apply leaves it armed for the next settled turn, and so does a foreground interruption unless the
change already committed. Anything else clears it: success, nothing to drop, a refused plan, an
unreadable store, an apply failure (one attention card, not retried) or an unexpected error. There is
no continuation over a backlog and the pass never re-arms itself; nothing is marked reviewed. An undo
lasts: a restored record is reconsidered only if a new save restates it.

Success shows one `mind` toast with the number of dropped records and the undo command; a success
whose receipt carries a warning, or none, shows an attention card instead. An apply whose write may
have landed before it failed (its receipt stays prepared) is reported as an uncertain outcome, never
as "not applied": an attention card says the store may have changed and gives the undo command for
that receipt, and its saves are not retried. A plain apply failure says memory is unchanged. A pass
that drops nothing is silent; when it withheld a record, its status names why.
`/mind optimize auto status` shows the saves still waiting and the last committed or uncertain change
with its receipt id and `/mind optimize history <target>`, where the receipt's state shows whether it
was undone, through later passes, until a new commit or an owner change.

The audit entry, written before apply, holds ids and counts only; the receipt holds the
before-images. If the entry cannot be appended, nothing applies. New input, `agent_start`,
`model_select`, a native prompt opening, native branch navigation, off, session/persona/workspace
changes and shutdown cancel the pass and invalidate its plan; it cannot apply or report on the new
branch. Competing sessions may consolidate the same tier, and the fingerprint check prevents a stale
plan from overwriting newer facts. Automatic receipts share the per-target 32-receipt history with
explicit and supersede receipts, and each pass that drops records adds one per tier.

A pass validates and scans the tier's text once (linear in its bytes, which the store's 4 MiB cap
bounds), then works on at most 8 × 64 candidates' text; past that floor its cost follows candidate
text size, not record count. Measured offline during development through a real store, the worst
shape found (8 saved 8K-character records over 448 restated near-8K prefixes, 3.7 MB) takes about
0.95 s to decide, and 10,000 small records take 0.2 to 0.3 s. No semantic quality or token saving
follows: the pass only drops records a saved record restates in full.

## Durable files and recovery

Under <agentDir>/persona-mind/:

- memory/ltm/<persona>.json and memory/ltm/_shared.json
- memory/project/<project>.json
- memory/stm/<project>.json
- backlog/<project>.json

Beside a store: `.bak` (last good copy), `.optimize-history.json`, `.corrupt-N` (quarantine), `.lock`, and
for working stores `.handoffs.json` and `.wakeowner`.

Session start also cleans up for projects nobody reopened and for killed processes. It deletes a
working store and its backup once every row has expired, day-old temporary files and wake owners
whose local process is dead. A lock left by a dead local process does not protect a store. A busy, damaged or partly live store, a pending alarm, durable memory,
handoffs, receipts and quarantined files stay.

Stores carry version, sequence, updatedAt and entries. Mutations use same-directory temporary writes,
fsync, atomic rename, exclusive lockfiles and ownership checks. Directory fsync is best-effort on
Windows. A live/foreign/malformed lock holder is never stolen merely for being old. Corruption is
recovered or quarantined with diagnostics, never silently treated as an empty valid store.
Backup recovery re-reads the live file after acquiring its exclusive lock: a writer that committed
while recovery waited takes precedence over the previously observed backup. Recovery never overwrites
that new live state or replaces a healthy backup with the damaged/missing state it is repairing.
Windows sharing conflicts during recovery-gate acquisition return to the existing bounded lock
wait; they never authorize entering the protected callback or deleting another recovery gate.
A writer that takes the freed lock before the recovering one is waited for the same way.
Ordinary memory stores default to 10,000 entries and 4 MiB; writes over capacity fail without truncating
existing facts. Backlog terminal retention and optimizer history have their own bounds. Retrieval and
injection remain bounded independently of archive size.
Third-party attribution and license notices are retained in [LICENSE](../LICENSE).

Multi-store memory decisions serialize through one profile-wide memory transaction lock, anchored
beside shared LTM. A project-only lock is insufficient: persona/shared facts are visible across
projects, and another Pi could otherwise invalidate an ambiguity check before deletion. Lock order
is memory transaction → target history transaction → individual store; backlog remains independently
serialized. This is local same-profile coordination, not cross-host replication. Exocom scope aliases
do not change Mind's actual workspace identity or import another Pi's memory.

Ordinary recovery and migrations preserve user data. Imports scan bounded historical layouts,
deduplicate by semantic identity and reconcile the later record; originals are not removed.
A manifest records each imported source. An unchanged working source is not imported again, even after
cleanup deleted its store: its rows were closed or had expired. A missing durable store is restored.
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

## Capture and notices

Persona exposes pi-persona:companion:v1 as a synchronous local capability query. Exactly one
valid loaded provider is required; disabled, absent, ambiguous or incompatible responses refuse
Mind access. Tools remain guarded even through programmatic executeTool. Real delegated legs
receive memory capability for lean injection, not write tools or activity publishing.

The manual, model-free optimize path publishes pi-persona:activity:v1 only for actual inspect/stage/apply
work: `/mind optimize inspect|apply|history|undo` and the memory tool's `optimize` action (history counts
as inspect, undo as apply). The closed payload contains session identity, activity identity, phase, state
and target, never memory text, paths, model or token claims. Persona projects it as a Mind activity row,
separate from agents and wake sources. It cannot be steered, stopped as a worker, counted as an agent or
exported as agent telemetry. Pending proposals are staged, not running. Native owner and scope changes
suppress late events; terminal rows have bounded retention. This is cooperative UI, not task authority.

In AUTO mode, strong direct-user persistence cues may be captured deterministically before the model
starts, but every such capture is provisional and writes only a native active-branch session note—never
external project/persona/shared memory, migration destinations, or the automatic pass's armed saves. This includes
“remember”, “from now on”, and explicitly durable/permanent wording. The receipt distinguishes
this session's note from a deliberate save for another session: `term=short` with the requested
TTL for temporary project facts, `term=long` with explicit scope for durable facts. An append failure has no
durable fallback. Prompt mode remains nudge-only and off disables detection/capture. Quoted, fenced,
peer, worker, extension-follow-up and unattributed content are not direct-user capture input.

A quoted example alone or a leading refusal like “Never remember that …” triggers neither a save
nor a suggestion to save. Quoted values inside a request keep their punctuation and qualifiers.
A question is not an automatic instruction. An immediate “Don't save this.” or “Non memorizzarlo.”
cancels the preceding candidate before any append. This is a sentence heuristic, not general intent
recognition or deletion of earlier notes. Decision extraction also rejects negation in a premise it
would discard before `:`. Negative wording inside an affirmative fact (“Remember that I never …”
or “We decided …: never …”) remains valid. Automatic capture recognizes English and Italian cues
only. No-cue input skips migration waits.
Lifecycle/current-input/owner generations prevent stale capture notices; accepted notes stay with the
original native owner and are never copied to a replacement session. Asynchronous status reads use that
same owner guard: results and failures from a previous owner cannot replace the current owner's counts
or display a stale storage warning after shutdown.

The receipt, the append-failure line, a nudge (soft cue, prompt mode or unknown provenance) and the
one-time empty-mind announcement reach the model as a separate hidden `pi-persona-mind-notice` message that `before_agent_start` appends to that run's
input. It holds no stored memory text: session-note ids, fixed failure reasons and static wording. It
is outside the memory reference and its token estimate, so a notice never changes the reference; F10
Context shows the reference without it, and Mind never reads its own notice as input, as a capture or
as a query. A notice stays in the session history and is fed to compaction, so each states what was
true for its own turn (the empty-mind announcement says the persona's memory and backlog were empty
when that turn began). Each cue gets at most one notice per session: a receipt for a capture (an
appended note, or an identical note already held when the cue was not yet acknowledged), or one
nudge. A cue captured again after a forget creates a note again and gets its own receipt; repeating
an acknowledged cue that saves nothing new adds nothing, and the announcement is made once per
session. A cue counts as acknowledged only when the notice is
returned from `before_agent_start`. A failed append acknowledges nothing, so its warning line repeats
whenever the cue is saved again and fails again. The message's `details`, which Pi does not send to the model,
record the acknowledged cues as digests and the announcement; Mind recalls them from the session's
notice entries at every session start, `/reload` and resume included.

## Ranking and selection

Ranking is local and lexical, not semantic: Mind adds no embedding service, index, cache or retrieval
model. Exact words, tags and paths outrank weaker identifier, accent and word-ending matches. The
word-ending bridge finds inflected forms of one word (test/tests, миграция/миграции) in Latin, Cyrillic,
Greek, Armenian and Georgian text, with no per-language word list. No length rule tells an inflection
from another word (model/mode), so a bridged word is never a topic match: in automatic context it takes
a cap slot only after the matches. In an explicit recall it ranks below every exact match and can list
an unrelated row last. A word written with combining marks (Devanagari, Arabic or Hebrew pointing) is
one token, and such scripts match whole words only. Chinese, Japanese and Korean match by character
pairs, including beside a Latin word. Long unspaced CJK prose retains complete text at the two
ends of the query window instead of becoming an empty continuation. Cuts through a version,
identifier or path are still discarded. Thai, Lao, Khmer and Burmese are written without spaces: their text splits at combining marks, so
a query matches a clause through shared fragments, imprecisely. A word that more than half of a store of
eight or more records repeats counts half, in any language, so a rarer word of the request ranks its
rows first. This orders rows and hides none: the shared word is sometimes the subject. English stop
words are skipped, and common Italian function words are skipped in a prompt that uses two or more of
them; standalone terms and uppercase acronyms stay searchable. Negations and exceptions remain signals
but select nothing alone, in the text or in a tag. Explicit recall (including session notes) lists
positive matches without a subject after the subject hits, so a page of unrelated negations or
incidental digits cannot displace the only subject hit. For turns longer than 1,024 characters Mind scores
the first and last 512, dropping split tokens at the cuts. A clue only in the middle or a paraphrase
without matching terms can miss; the standing core and a targeted `memory recall` remain.

Working facts carry UTC deadlines in the prepared reference and in recall. Shared identity facts are
labelled. A fact's age label (`today`, `3d`, `2w`, `5mo`, `1y`, `?` for an unreadable date) counts
UTC calendar days since it was recorded: `today` is the current UTC date, `1d` the previous one, and
every label that changes on a given day changes at 00:00 UTC, not at the fact's own time of day. The
latest-write continuity row below uses the same date, and recall lines show the same age. Besides the
age labels and the latest-write row, the clock changes the reference at a working fact's near-expiry
warning, at its expiry and when a backlog item becomes overdue. 8 listed facts sampled every 5 minutes
for 24 hours, offline, changed the reference only at midnight and at the warning.

Normal injection uses entry caps (8 persona/shared LTM, 4 project LTM, 5 STM, 6 backlog), plus a
combined 2,400-token planning estimate across all memory blocks, including session notes (up to 600),
wrappers and omission notices. The estimate is UTF-8 bytes / 3, not a provider tokenizer or billing
guarantee. Whole excerpts are admitted; they never bypass the token estimate. The 2,400 budget is a
ceiling, not a fill target. A stored-memory injection that takes longer than 750 ms is skipped for that
turn, with a warning; session notes still apply. In one offline development measurement, on a store of
10,000 persona records and 2,500 project records of about 90 words each with a 300-word matching
request, the render took about 0.74 s on the development machine, so stores of that size can hit
the skip.

Every request, the preview included, takes one path. A request matches a stored subject through exact
or normalized text, tag or path. Negation or exception words never suffice alone, and neither does a
single digit unless it is the whole query.

- **Standing core.** Per owner group (the persona's own facts, shared facts, durable project facts,
  working facts): the three newest invariants, two newest preferences and newest convention, and in
  the persona tier the newest identity objective, however old. Supervisors and delegated workers
  see the recording date in UTC and a reminder that a saved objective is not the current assignment.
  No completion or project membership is inferred from age, text or an unavailable receipt.
  These rows sit beside the entry cap and do
  not depend on the request. Later facts (see below) also sit beside the cap, so a request changes
  how many rows a tier offers only by at most two later facts, or by one fewer when a fact stored in
  two tiers is listed by the upper tier. Shared rules have their own allowance, so newer persona
  rules cannot evict them. The objective and the invariants take the token budget first, ahead of
  every match, so many long rules beside a full session-notes block can push a match out.
- **Cap slots.** The request decides which other rows take the slots. In each tier, in order: every
  topic match by score; a working fact within six hours of expiry; the tier's latest write from today;
  then every other row in rank order, a weaker positive match such as a word-ending bridge first, then
  kind and recency. When the token budget binds, pinned facts come first, then subject matches and
  their paired later facts, then the remaining rows. At equal relevance the narrower applicable scope
  takes priority among comparable candidates. A store that fits all caps renders the same bytes
  for any request. When an entry cap or the total token budget binds, at most a quarter of the
  supervisor's token budget goes to fallback lines (600 of 2,400 by default). Standing rules,
  the identity goal, matches, paired later facts, the continuity selection and taken or dated work
  do not spend that allowance. The complete reference still obeys the hard bound. The soft limit
  is not a relevance guarantee: some unmatched rows remain, and words shared by unrelated records
  can change the ranking.
- **Carried request.** A bare continuation (fewer than three significant words in the text the
  ranker scores, ASCII words of one or two letters aside, such as "ok" or "procedi") is ranked as
  itself whenever it matches something. Only when it matches nothing in the block being ranked does
  it reuse the ranking of the last request of this branch that matched, and only if that request
  still matches something there. Any request that matches becomes the carried one. A request with
  words of its own that the store ranked and found matching nothing ends it; a timed-out or failed injection
  leaves it as it was. Session notes and stored memory each apply it to their own block. A session
  start or resume, branch navigation and an owner or scope change clear it, including a fallback
  already copied for a running turn; compaction does not.

A fact stored in several tiers is listed at most once per block. The tiers choose in long-term,
project, working order and share one record of what they listed; a lower copy is skipped only when an
upper tier listed it, and its slot goes to the next row. A tier that overflows without choosing the
fact leaves the lower copy free to list it, so a copy elsewhere never hides a fact. The omission line counts
a row as not shown only when no tier lists its content. Recall still lists every visible location of
a fact. A single rendered copy also names its narrower locations and marks any expiry as belonging
only to the working copy. Differently worded duplicates are not detected.

A delegated worker runs one task: its entry cap bounds every row. Its goal (the persona's newest
objective) and newest invariant come first and take the token budget first, whatever the request;
then come its matches, their later facts, its standing rules and the persona's latest write from today.

Backlog items that are taken, due (any due date) or on topic take the backlog cap first, ordered
taken before open, overdue before dated before undated, then by match score; the block lists the
chosen items in the backlog's own order (taken before open, overdue before dated before undated,
then earliest due date, then newest).

A matched fact also brings the later fact that may correct it. For up to four of the best matches,
the same ranker looks among records last seen later, in every tier, for one on the matched fact's own
subject and admits the best: one per match, two in total. It sits beside its own tier's entry cap
with the match's claim on the token budget, so it never takes a match's slot and is shown whenever
its match is, budget permitting. "The dev server listens on port 8080" then arrives with "local HTTP
port moved to 9090". A fact stored in two tiers is probed once and gets at most one later fact; a
later fact already paired, or itself a match, is skipped. One shared word is a subject only while few
records use it: the later fact must share a path, two words or tags of the matched fact, or one word
or tag that at most three records of the store contain. Rows already shown as standing rules are
skipped.

Adding “port” to “restart the dev server” can make the newer fact itself a match, but too weak
to take a slot. The supervisor can use an unused pair for this case. For a selected match without
a partner, take the newest unseen update sharing an exact query subject (not a modifier or fuzzy
match) present in at most three matching rows. Skip this extra step for queries naming a path or
containing a number: a product name alone must not bring in another release. Extra rows only use
space left after the existing selection, in their own enabled tiers. The four-probe and two-pair
limits still apply; worker projections get no extra rows.

Both rules are lexical: a correction that shares no word with the fact it corrects can be missed,
and an unrelated newer fact that shares a rare word can be included. Saving a correction with
`supersedes` replaces the old fact instead. The supervisor resolves conflicting defaults by applicable scope first:
active session, working, durable project, persona, shared. Recency breaks ties within a scope.
This guides interpretation, not a hard-coded semantic decision or permission to write.

Selected rows are listed by kind and recency, never by match score. Two requests that select the same
records render the same bytes, which the reference placement above needs. A heuristic (a word list, a
word-ending bridge, a frequency discount, a tokenizer rule) may order rows and never decides alone
that a fact is hidden: the offline evaluation showed each of them hiding a relevant fact when it was
allowed to.

**What this costs.** The standing core and the newest objective sit beside the entry cap for every
request. A store that fits is listed whole, so small stores cost more than a strict match filter. In the held-out
evaluation set the block injects 9 unrelated rows where selecting by request injected 6. In return a
request only orders the rows for the cap; it never hides a fact a heuristic alone would hide. A store
that fits renders the same bytes for any request, so the reference changes only when memory does.
Each change of the reference text makes the provider re-read what follows the reference's previous
position (see the placement hint under Session notes). These are offline character counts measured
during development, not billed tokens, and this tree does not replay them: a change costs the new
block (about 1.8K to 3.9K characters) plus what follows that position, about 1.8K to 6K characters
when the position is recent and 40K to 42K when a 38 KB tool result sits after it. The reference
changed at about 2 of 13 run starts in a store that fit its caps (the first fill and each memory
write) and at about 9 of 13 in a store over its caps, where the request chooses which rows take the
slots. A persisted reference that would pay only for the changed block is not built, because it would
put memory text into the session log, which Mind keeps out of it.

Anything left out remains available through `memory recall`. Full reads are
explicit; no whole worker report is inserted as a memory merely because it exists. Scanner checks
run on admission and resurfacing, including new full-read source/tags. Scanning/fencing mitigates
unsafe content but cannot prove semantic truth or provide a security boundary against same-process code.

## Reminders and cards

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

The inspector is a query/view layer, not a new memory engine: it adds no permanent transcript, second
retention policy or summarizer, and a separate archive would need its own access, deletion and
retention design (an opaque source string is not that authorization). Its explicit `a` action launcher closes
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

Context inspection holds only the last block prepared by Mind in memory, including session notes
and omission notices but not capture notices. It never reconstructs a supposedly historical selection from today's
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
change providers, or silently choose a fallback. The real visible `mind` worker still has no tools: the parent collects the evidence and keeps
filesystem scope, secret filtering and source snapshots under host control, so coverage is limited to
what the user selects and missing or ambiguous support stays insufficient.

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

A parent review reservation prevents consolidation and review from overlapping. Staging releases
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
injection outcomes, retaining historical queries and corruption/removed-fact negative controls. It
compares the previous ranker and injection renderer with the current ones on the same corpus, scope
and budget. Positive top-one hits go from 2/7 to 7/7 in the 12-case development fixture and from 6/7
to 7/7 in the separate 9-case held-out set, which was written alongside the implementation, not
withheld from it. Negative queries with results fall from 1 to 0 in each. Strict false positives
among the top three stay at 1 (development) and 5 (held-out); a weak `memory`/`memoryOwnership`
match remains. Unrelated rows injected go from 22 to 17 in the development set and from 11 to 9 in
the held-out set; each case runs alone, so a request that matches nothing has no earlier request to
carry. The repository's `test/memory-evaluation.test.ts` pins these values. These small synthetic sets and their
labels are inspectable regression evidence, not an external benchmark or a semantic-quality claim.

### Supervision and cost checks

Run the two qualification commands in [AGENTS.md](../AGENTS.md) with a trusted Persona
entry. The RPC panel uses both extension orders and separate allow/deny profiles, including
reload, neutral and named owners, a correction, one approved reassessment, no-progress pause,
wrong-owner refusal and a real asynchronous worker completion. Each combination uses 21
scripted supervisor requests and one worker request. The installed-host check separately exercises
saved workers in-process and through the Pi CLI. Each engine accepts unchanged memory, refuses a
changed shared convention before a worker request, then accepts the restored fixture. The
in-process check also refuses a changed persona objective. The RPC panel removes the companion
and verifies tool recovery on reload, and checks supervisor tools during delegation. These
are runtime checks with scripted model responses, not evidence that a model chooses well.

Compared with Mind `c62e735` on Persona `e1002c93` and Pi 1.12.0, the two serialized callable
declarations went from 7,487 to 7,076 UTF-8 bytes. The SDK's preamble, tools, rules and Persona
runtime sections together went from 3,421 to 2,969 bytes with just the two Mind tools enabled.
Removing description strings left identical parameter schemas. `test/tool-cost.test.ts` separately
caps registered declarations and prompt copy. These counts are not billed tokens.

A small comprehension check gave each of Sol 6.2 and Terra 6.1 one batch of the same 17
synthetic requests per arm, with the respective SDK declarations and selected prompt sections as
text. Exact action and arguments (or abstention) matched on 33/34 before and 34/34 after.
The one difference was a neutral-only save. Both candidate batches repeated the same result
after clarifying the neutral store and queue expiry. No generated action ran. This is not a native
tool-calling benchmark, an independent sample per decision or evidence of better model quality.

A later correction must be newer than its match. If no eligible row is newer, skip the expensive
second ranking for that probe. Otherwise rank the **whole** store: excluding older rows would
change the spread of common words. Still check for weak matches outside the cap. On Windows,
alternating the two renderers on 12,500 synthetic notes with fresh record objects and four matches
newer than the rest gave a median 166.7 → 97.2 ms (seven measured pairs). With older matches,
167.2 → 172.0 ms; all rows matching, 98.9 → 102.3 ms. This optimization is workload-dependent;
it measures no I/O. A separate 3,000-case synthetic comparison kept selection and topical status
identical for short records without objectives. Halving the fallback allowance reduced unrelated
held-out rows from nine to seven but dropped an open backlog row in the comparison below.
That change was rejected.

### Capture and correction checks · 2026-12-28

The release could save “Remember …” from the second sentence of a quotation, or save a request
immediately followed by “Non memorizzarlo.” A separate retrieval failure depended on the query:
adding “port” made the newer value a match but left it outside the entry cap. The older 8080
remained visible without 9090. The historical `eval:memory` report was identical before and after;
it did not detect any of these failures.

To compare against a **trusted** local checkout of 2.0.1 (`3dfaf8a`, with development dependencies)
run the following from this checkout. The script imports the other checkout's renderer, not its
extension or any user store:

```sh
node --import tsx --import ./test/setup/hermetic-env.ts scripts/compare-context.ts /path/to/2.0.1
```

The 7,088 supervisor comparisons vary query, carried context, fixed space for session notes,
project cap, token budget and profile, including shared rules, working facts and taken/due backlog.
In 362 cases the new block added **only** the missing correction. No previously visible line was
lost, duplicated or pushed past the estimate. Estimated supervisor tokens including fixed space
rose from 4,152,612 to 4,159,394 (+0.16%). Of 20 separate worker projections, five stayed
identical and 15 gained only the expected dated objective suffix (5,410 → 5,670 estimated tokens
across all 20). These fixtures have no long excerpts. These are overlapping test configurations,
not a workload distribution. While developing this check, a smaller profile exposed
an older setup detail winning over the latest update. A separate tight-budget check caught extra
unrelated rows when the last hidden update fit. Both have focused regression tests in `inject.test.ts`.

A separate Windows render-only probe alternated the two versions on the same all-matching data.
For 6, 160 and 12,500 notes, warm median times were 0.53 → 0.59, 2.00 → 1.80 and 154.73 → 152.38 ms.
At 12,500 notes the first render took 486 → 532 ms and warm p90 was 186 → 197 ms (11 warm samples).
The output was identical. This measures neither file I/O nor the complete 750 ms injection deadline.

For the live check, Pi 1.12.0 and Persona Dev at `cc339d30` built the SDK request for each isolated
synthetic user input with only `memory` and `backlog` declared. OpenAI `gpt-6.1-terra` and `gpt-6-luna`
each made one low-effort decision per case (512 output tokens, 60 s, no retry). The first three
versions rotated by case, in reverse order on Luna. The last row is a **later check on those same
cases** with Luna's cases reversed, not another randomized arm or a held-out test.

| Version | Terra /12 | Luna /12 | SDK tokens | Cache reads | Trial seconds | Catalog USD |
|---|---:|---:|---:|---:|---:|---:|
| 2.0.1 | 9 | 8 | 84,170 | 17,920 | 59.686 | 0.036402 |
| Earlier local AUTO wording | 9 | 9 | 84,460 | 33,024 | 59.989 | 0.024787 |
| First candidate | 12 | 11 | 83,611 | 32,512 | 62.935 | 0.019419 |
| Revised candidate | 12 | 12 | 83,687 | 26,624 | 53.292 | 0.025162 |

- Each version got both project saves, a persona save, a shared save and both two-hour saves
  right on both models. Only matching proposals were executed, through the SDK in disposable
  stores. Checks required the test value, the right destination, one stored record and exactly
  two hours for temporary facts. AUTO itself never wrote outside the branch. This panel did
  **not** show an improvement in the durable save rate.
- Both earlier versions wrote an unwanted session note in the quotation and withdrawal cases
  despite answering `OK`. Neither candidate did. All versions passed the explicit refusal and
  direct port controls. Getting the current port required both visible evidence and the exact
  answer `9090`. In the harder restart question Terra proposed recall on both earlier versions;
  Luna proposed recall on 2.0.1 and answered `8080` on the local version. Both candidates exposed
  both numbers and received the right answer. A recall might succeed on another turn.
- The session-only request required one automatic note and an answer without another call.
  On Luna, 2.0.1 and the first candidate proposed another session save. Neither proposal ran.
  The first candidate lost that case relative to the earlier local version. The revision
  restored the explicit confirmation that the note already covers this session, while separating
  temporary from permanent retention. Both models then acknowledged the correct value and limit.

These 96 decisions used 335,928 SDK tokens and 235.902 summed trial seconds including setup and
teardown, about $0.10577 at catalog rates. Cache reads differed despite requesting no retention;
reported cache writes were zero. This is not a billing comparison or evidence that one sentence
caused the change. The offline checks do not replay inference. The next useful check is on fresh,
multi-turn examples with the full tool catalog, including recovery after recall and ambiguous
requests. Do not trade known correct outcomes for a smaller prompt.

### Cache, scope and intent checks · 2026-12-16

A development comparison held Persona at `046d6504`, with Sonnet 5.5 at low effort and
21 tools. The control was the local Mind candidate **before** the new fallback allowance and
scope guidance, not the published release. Two synthetic profiles held two project facts and
either two short or fourteen long unrelated persona facts. Each arm ran five requests per
profile, with reversed order in the second: ask twice, change subject, replace a fact, ask twice.

| Per ten requests | Control | Candidate |
|---|---:|---:|
| Exact values, including replacements | 10 | 10 |
| Total SDK tokens | 212,191 | 204,701 |
| Cache-write tokens | 17,714 | 14,802 |
| Cached share of input | 91.63% | 92.75% |
| Cached share on six unchanged prefixes | 99.38% | 99.36% |
| Estimated cost (catalog USD) | 0.06442 | 0.05668 |

Cached share means cache reads divided by ordinary input plus cache reads and writes, not the
fraction of requests with any hit. The six repeats wrote 767 tokens per arm. Most savings
came from the crowded profile. Initial cache state differed. The earlier placement-only trial
on two clean pairs saw 1,977 versus 422 cache-write tokens on four repeats. These are separate
experiments, not additive discounts, billing claims or guaranteed hits. Raw live traces are not
distributed; the offline evaluation above does not reproduce inference.

Two temporary repositories shared a profile. No project facts, working notes or backlog items
crossed repositories. A deliberately misplaced persona fact and objective **did** follow that
persona. The agent cannot infer the right destination from ownership alone. Both arms made
the expected choice on six Italian scenarios with English facts (including two requiring a
question). In a separate strict one-word conflict trial, only 4/10 answers with scope guidance
were exact; listing alternatives did not count. An authorized move in a guarded synthetic profile
preserved the other six records and elicited a clarification, but the model skipped the branch
index when not explicitly prompted to use it. These samples do not warrant automatic
relocation or a claim that every save will be reviewed.

### Coverage limits

Token diagnostics compare the unchanged UTF-8-bytes/3 estimate to pinned published reference vectors,
with exact input/token-ID hashes and source provenance. All inputs use the same calculation: no
language detector, language-specific factor, local tokenizer execution or runtime network request.
The reference encoding is not the current model's billing counter, and eight curated vectors do not
establish broad language coverage or justify automatic budget tuning. The runtime budget is unchanged.

Tests isolate PI_PERSONA_* and use a throwaway profile, the actual Pi 1.12.0 SDK/tool pipeline and
offline providers, and join session_shutdown before SDK disposal. Native session tests cover persisted
reopen, branch/fork, in-memory behavior and owner revocation. Store tests cover lost writes, stale plans,
invalid inputs, concurrent apply and a full-size store. Installed-host/package qualification complements
source tests.

Fewer records or shorter text count as an improvement only when the relevant exceptions, history and
provenance remain available, and no unsupported accuracy, cost-saving or superiority claim belongs in
the release notes. Passing these checks proves tested behavior, not perfect memory, semantic
compression quality, crash consistency on network filesystems, provider authentication or every
operating system. CI provides separate Windows/Linux/macOS evidence.
