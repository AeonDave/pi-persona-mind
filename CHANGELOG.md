# Changelog

## Unreleased

- Injected memory now has one order for every request. Per owner group (persona, shared, project, working) the three newest invariants, two newest preferences and newest convention, plus, in the persona tier, the newest objective of any age, stay beside the entry cap whatever the request says. The request only decides which other facts take the cap: its matches first, then a working fact near expiry and each tier's latest write from today, then the rest by kind and recency. A request only orders the rows for the cap; it never hides a fact a heuristic alone would hide, and a store whose facts fit is listed whole with the same text for every request. The block is a few rows larger on a small store than before. The newest objective and the standing invariants take the token budget ahead of every match; a delegated worker pins its goal and newest invariant, and its cap bounds every row. Backlog items that are taken, due or on topic take the cap first, taken before open and overdue before dated before undated, then by match score. The 2,400-token budget stays a ceiling.
- A short reply such as "ok" that matches nothing in the stored memory reuses the ordering of the branch's last matching request, if that request still matches; a short reply that matches is ordered by itself, and a request with words of its own that matches nothing starts fresh. Session notes follow the same order: standing rules first, then matches, then every other note by recency. Explicit recall lists equal matches, and an empty query, newest recorded first and shows each stored fact's age.
- A delegated worker's memory keeps its goal and newest invariant first, then its task's matches, their later facts, standing rules and the persona's latest write from today, within the same entry cap as before.
- A matched fact is shown with a later fact on the same subject that may correct it, from any tier, beside the entry cap so it never displaces a match; the model is told to prefer the newer entry and the narrower scope. The pairing is by shared words, so a correction worded differently still needs `supersedes`.
- Age labels (`today`, `3d`, `2w`) now count UTC calendar days, so they change together at 00:00 UTC instead of at each fact's own time of day. A fact's "latest write from today" means the current UTC date.
- The capture receipt, a cue nudge and the empty-mind announcement now reach the model as a separate hidden message, not as part of the memory reference. A notice no longer changes the reference, so the provider does not re-read what follows it. Each cue gets at most one notice per session (a cue captured again after a forget gets its own receipt) and the announcement is made once, also across `/reload` and resume; a repeated cue that saves nothing new adds none. The texts are shorter and say what was true when their turn began.
- Recall now finds inflected forms of a word (test/tests, миграция/миграции) below exact matches, without language word lists. Such a match is never a topic match: in automatic context it takes a cap slot only after the matches, and in a recall it can list an unrelated row last.
- A word that most of a store repeats now counts half in ranking, so a rarer word of the request ranks its facts first. A negation or a lone digit no longer selects a fact through a tag.
- Treat a word written with combining marks (Devanagari, pointed Arabic or Hebrew) as one token. Such words no longer match unrelated facts through single-letter fragments; an inflected form of such a word no longer matches. Thai, Lao, Khmer and Burmese match as before.
- Keep the memory reference at its earlier position only when its text, the previous user message and the owner are unchanged. This is a placement hint, not a cache-hit guarantee.
- Delegated workers measure relative ages from the start of the worker session when valid, so preparation and the contract's first message agree. A v1 resume ranks by the original task.
- A `supersedes` id that retired nothing is reported instead of passing as a replacement. The save guideline tells the model to recall a changed fact and save with `supersedes`, and to forget a session note before saving its correction; a session save carrying `supersedes` is refused with that instruction.
- Repeating an identical explicit session note (same kind and text, whatever its source) reuses the existing note, also at the note limit, and says it was already noted.
- A save that only renews a record already stored now says so ("Already stored under <id>", nothing new saved) instead of "Remembered", and so does a promotion whose target already holds the fact. A `supersedes` id that is the saved fact's own record is reported as such.
- Guide saves to the narrowest destination, stable tags and `short` for a ttl. Save facts in English with quoted text, commands, names and paths verbatim. Save and promote receipts state audience and expiry, and say when a project fact saved from the home directory is reachable through recall only. A `supersedes` id stored in another tier is refused with that tier's address.
- Apply a worker's consolidation only when its text is one of its records, unchanged, that record restates every other one in full, as whole sentences and as its exact text (spacing, tabs and line breaks included; a pair that differs only in spacing is left alone), no other record was stated later, and no dropped record would outlive it, in any language. Text is compared exactly. Each operation is judged alone; any other merge leaves its records unchanged. `/mind optimize` lists such merges as suggestions. Worker-driven consolidation no longer merges near-duplicates written in different words; ask the agent to consolidate them through the memory tool, which shows the exact replacement first.
- Automatic consolidation no longer calls a model. Once the foreground settles after a save, Mind drops the older records of the same kind and owner that the newly saved record restates in full, through the same preview, receipt and undo path, and shows one toast with the undo command. The saved record never changes: its text, tags and id stay those the save returned, and an older record that would add a tag is left to `/mind optimize`. It acts only on records a save just created; restated records already in memory are left to `/mind optimize`, and an undo lasts. An apply that may have written before it failed is reported as an uncertain outcome with its undo command, not as unchanged. `/mind optimize auto status` shows the saves waiting, why a found restatement was withheld, and the last change with its receipt.
- A merged record keeps its latest statement date instead of the maintenance time. A record that replaces only older records it restates stores its own text and keeps its recording date and expiry, on every path.
- Add a development-only semver 7.8.6 override for GHSA-rfgr-cjwv-66j6, which affects the 7.8.5 that Pi 1.10.0 pins. This does not patch the user's installed Pi host.

## [0.9.12](https://github.com/AeonDave/pi-persona-mind/releases/tag/v0.9.12) - 2026-12-12

- Require Pi 1.10.0 and align all four development SDK packages. Pi still pins minimatch 11.0.9, so the development override retains 11.0.12.
- Show where recalled facts are stored and when working facts expire. Refuse an expiry on a permanent save.
- Improve matching for Italian questions, paths and long requests. Reuse ranking scores and avoid repeating identical facts across memory tiers.
- Preserve whole Unicode characters when shortening notes, handoffs and memory references.
- Reject malformed direct tool calls before they can route a note to the wrong scope or close a backlog item.
- Keep project memory tied to the physical workspace. Recheck ownership and expiry on writes and avoid replaying a stale reference after a failed request.
- Keep pending reminders through branch changes and cleanup. Page missed reminders under a single notification and acknowledge only displayed deadlines.

## [0.9.11](https://github.com/AeonDave/pi-persona-mind/releases/tag/v0.9.11) - 2026-12-11

- Require Pi 1.9.1 and align the four development SDK packages. The scoped development override uses minimatch 11.0.12 to address advisories affecting Pi's minimatch 11.0.9 dependency in this repository's development environment.
- The offline host smoke waits for Pi's SDK session lifecycle and verifies that capture reads the replayed request from `details.task` while excluding the appended ruling.
- Rebuild the supervisor's memory reference when the persona changes during a tool loop. Withhold results whose owner changed during the call. Ask Pi to stop warming after a reference is revoked or after reload, until a fresh request is confirmed.

## [0.9.10](https://github.com/AeonDave/pi-persona-mind/releases/tag/v0.9.10) - 2026-12-10

- Require Pi 1.9.0 and align all four development SDK packages with it. Pi 1.9.0 still pins minimatch 11.0.9, so a development override scoped to that coding-agent version moves it to 11.0.10. This does not patch the user's installed Pi host.
- Read a pi-persona replayed request from its `details.task`. pi-persona 1.21.0 appends the mandated ruling to the content of a request it queued behind a busy turn, and only the request is direct user input for capture and retrieval. Use this release with pi-persona 1.21.0 or later. A replay without that field, from an earlier pi-persona, is read from its content as before.

## [0.9.9](https://github.com/AeonDave/pi-persona-mind/releases/tag/v0.9.9) - 2026-12-04

- Require Pi 1.8.0 and align all four development SDK packages with it. Remove the security overrides that applied to the Pi 1.7.0 development dependencies.
- Fix F10 inspector input in terminals that use xterm or Kitty key sequences. Reopened searches append text at the end of the query. The inspector accepts encoded shortcuts for search, help, source, paging and refresh. Opening memory actions requires a fresh, unmodified `a` press.
- Add a regression test for a corrected project convention across three native Pi compactions. Mind supplies the current convention on the next request even when the summary repeats the old one.

## [0.9.8](https://github.com/AeonDave/pi-persona-mind/releases/tag/v0.9.8) - 2026-12-02

- Explain how to retry `memory recall` with `scope` when a caller passes the write-only `term` field. Invalid calls are still rejected before lookup.
- Update vulnerable transitive dependencies in the Pi 1.7.0 development environment. This does not patch the user's installed Pi host.

## [0.9.7](https://github.com/AeonDave/pi-persona-mind/releases/tag/v0.9.7) - 2026-11-30

- Require Pi 1.7.0. Mind reads settings and stores memory in the profile selected by `--agent-dir`
  or `PI_CODING_AGENT_DIR`. `PI_AGENT_DIR` still works when it is the only profile override.
- Refresh the supervisor's memory from its active branch and scoped stores after native
  compaction inside a tool loop. A cue saved during that run can reach the next model response.
- Automatic consolidation reaches older records while new ones arrive, advances past records
  that exceed a window's budget and honors a foreground settle during cancellation. An unrelated
  record between two compatible notes no longer keeps them out of the same review window when the pair fits.
- Repeating an identical automatic capture reuses its active session note and stays quiet.
  Collapsed note cards show the note text. Optional suggestions preserve storage warnings.

## [0.9.6](https://github.com/AeonDave/pi-persona-mind/releases/tag/v0.9.6) - 2026-11-27

- Delegated workers can receive their selected skills and Mind memory together. Previously Mind
  could cause Persona to reject the delegation before the worker's first model call.
- Mind now requires Pi 1.6.1. Its memory, backlog and delegated-worker integration are tested
  against that host.

## [0.9.5](https://github.com/AeonDave/pi-persona-mind/releases/tag/v0.9.5) - 2026-11-25

- Saved Persona workers rank lean memory by the launch task and show relative ages as of the
  launch turn. They still load current durable memory for Persona to check against the saved
  worker contract.

## [0.9.4](https://github.com/AeonDave/pi-persona-mind/releases/tag/v0.9.4) - 2026-11-23

- A memory replacement or consolidation refused before anything was written (a full store, a lock
  timeout, any failure that left the memory unchanged) no longer leaves a permanent `prepared` receipt.
  Thirty-two of them used to block every later replacement and consolidation on that store. Receipts
  left prepared by earlier versions carry no store fingerprint and stay protected, so a store already
  holding 32 of them still refuses replacements until its history file is repaired by hand.
- Words after a dotted version are searchable again: `node:22.19-alpine` matches `alpine`, `3.12-slim`
  matches `slim`. Numeric versions stay exact (`22.19` still does not match `22.19-alpine`), and a tail
  word is never treated as a negation.
- Automatic memory review retries an interrupted input once, not on every turn. A second interruption
  parks that window until its records change, and rotation moves past it instead of stopping there.
  Turning automatic review off and on no longer resets the count. When a review is parked, the status
  line says so and a result card reports that it was interrupted twice. A worker that reaches its
  180-second deadline is a failure and is not retried with pi-persona 1.20.0 or later, which reports it
  as failed; earlier pi-persona versions report it as a stop, so it is retried once and then parked.
- A skipped review window no longer marks another window's pending retry as reviewed. An input whose
  review was interrupted could be recorded as settled when rotation reached a different window, so it
  was never reviewed. The retry is now kept, or dropped without a receipt when its own records are gone.
- The 32-handoff limit is per persona. One persona's handoffs no longer stop the others from saving;
  only the 128 KiB file limit is shared, and a save it refuses says how many entries the caller and the
  other personas hold. Handoff refusals for an unreadable file say what is wrong with it (unsafe path, size,
  version, missing with a backup, corrupt or inaccessible), name the file and no longer mention optimizing.
- `remember` with `supersedes` is no longer blocked by a corrupt memory tier it does not write to, when
  that tier recovers completely from its backup. It still refuses, naming the store, when another tier
  cannot be read completely, because that tier could hide the fact being replaced. A backup that exists
  but cannot be used is now reported as a warning on every read instead of being treated as absent.
- Session shutdown waits at most 5 seconds for a Persona worker's completion; local apply and
  persistence work is still joined in full.
- The memory evaluation reports held-out false positives both strictly and with its acceptable-match
  labels (5 and 5 strictly; 5 and 3 with labels), and states that the held-out set was written alongside
  the implementation.

## [0.9.3](https://github.com/AeonDave/pi-persona-mind/releases/tag/v0.9.3) - 2026-11-22

- Improve lexical recall for camelCase/acronyms and vowel accents with weaker fallback scores;
  preserve Unicode, exact paths, numeric versions and negation. Extend the offline evaluator with
  the preceding implementation, negative controls and a separate labelled holdout.
- Retain before/after receipts for ordinary explicit memory replacements in the existing bounded
  history. Discover them with `memory history` or `/mind history`, then page the full retained detail.
  Historical facts stay outside active recall; ordinary replacement undo is deliberately unavailable.
- Add explicit project/persona handoffs with goals, completed/pending work, next steps, references
  and native session/branch provenance. Read them in later sessions; completion and forgetting require
  the current revision. No automatic expiry, injection, model call or worker restoration is involved.
- Target and qualify Pi 1.6.0, keeping all four development host packages aligned and unbundled.
- Recheck the accepting memory owner and replacement expiry under the write lock. Refuse malformed
  history/handoff records, keep discovery output bounded, and distinguish branch navigation from
  ordinary native-session appends.

- Preserve recording provenance and lineage when an identical memory is recorded again without
  replacement metadata.
- Refuse `remember` replacements whose `supersedes` target exists only in another memory tier,
  instead of reporting success while keeping both facts active. No cross-tier deletion is implied.

## [0.9.2](https://github.com/AeonDave/pi-persona-mind/releases/tag/v0.9.2) - 2026-11-18

- F10 divides its title, content and keys with the same rules as F9, and its key legend uses the
  same glyphs for the plain keys (`↑↓`, `⏎`, `esc`). The margin above and below the content comes
  from the shared inspector frame of pi-persona 1.19.0; with 1.18.1 the window keeps its previous
  height.

## [0.9.1](https://github.com/AeonDave/pi-persona-mind/releases/tag/v0.9.1) - 2026-11-18

- Require pi-persona 1.18.1 or later for the shared F9/F10 inspector frame.

- Recheck the live memory file under the recovery lock before restoring a backup, preserving facts
  committed by another writer while recovery was waiting.
- Preserve negated capture requests: “Never remember that …” no longer creates a positive session
  note; negated decision premises are retained instead of discarded before `:`. Affirmative requests
  whose fact contains negative wording, such as “Remember that I never …”, remain valid.
- Acknowledge backlog reminders by both ID and the displayed deadline, preserving concurrent
  rescheduling instead of silently consuming the new reminder.
- Recheck persisted memory content before promotion through the shared content guard. Unsafe
  out-of-band records cannot move into durable/shared memory, and refusal preserves both stores.
- Suppress late status counts and storage warnings after persona changes or shutdown, using the
  same accepting-owner guard as other asynchronous memory operations.
- Simplify the README around memory lifetimes, retrieval, F10 and deliberate maintenance, with
  technical details linked to the design contract.
- Share Persona's F9 window frame in F10, including responsive dimensions, gutters and theme
  border. Page navigation follows the visible content without gaps; narrow windows preserve the
  selected record and search focus belongs only to the active native input.

## [0.9.0](https://github.com/AeonDave/pi-persona-mind/releases/tag/v0.9.0) - 2026-11-13

- Require pi-persona 1.18.0 or later for this release. Mind custom entries use the shared
  primary-click expansion contract, preserving state across ordinary renderer rebuilds.
- Invalidate consolidation and staged plans on native branch navigation without treating ordinary
  appended turns as owner changes. Old workers cannot apply or report on the new branch;
  automatic maintenance retains its existing fresh-worker retry policy.
- Join admitted knowledge-review application through approval, persistence, receipt finalization
  and cleanup during shutdown. Revocation does not pretend to roll back already committed writes.
- Keep evidence root/file checks on the same native canonicalization path, including Windows
  short-name aliases. Cross-platform swap tests retain real symlink and descriptor defenses.
  Lifecycle tests explicitly advance automatic admission timers on the minimum supported Node.
- Add explicit consolidation and evidence-grounded knowledge-review actions to F10. Review selected
  facts or bounded scope windows against parent-selected repository files and active-branch user-role
  text on the session model; show cited findings before separately approved corrections.
- Revalidate reviewed evidence inside guarded optimizer application and retain the existing CAS,
  history and undo path. Knowledge review shares maintenance admission/accounting; retirement findings
  remain recommendations, not deletions. Owner/input/model/branch changes cancel pending review work.

- Add a read-only F10 memory inspector (`/mind browse`) with scoped facts, the last prepared Mind
  context, and a bounded active-branch conversation timeline (`/mind timeline`). Search, paginated
  lists and scrollable detail/source views do not start model calls or change storage.
- Attribute new explicit save receipts to their accepting owner and target. Open only matching native
  recording sources; keep legacy/free-text provenance literal and distinguish recordings from truth.
  Session/branch/owner changes revoke open views and prepared-context snapshots.

- Show the active worker as lowercase `mind`; successful automatic consolidation emits one informative
  toast instead of routine result cards. Proposal audits and durable undo history remain available;
  explicit reports and important warnings stay visible.
- Include manual worker launches in automatic cooldown/token accounting, preserve their completed
  digests, and keep interrupted manual work out of automatic retries. Hold the active slot until a
  cancelled worker settles when attempt persistence fails.
- Refuse optimization previews invalidated while their store read is in flight.
- Use the same lexical/path ranker for session recall and archive retrieval, including punctuation,
  source references and CJK text. Save receipts explain bounded context selection instead of promising
  that every saved fact will reappear automatically.
- Parse each retrieval query once per search instead of once per record, preserving ranking and
  tie order while reducing repeated work in large archives.
- Restore only the latest automatic attempt for each target; persist uncertain terminal failures
  without advancing coverage and surface attempt-persistence failures after cancellation joins.
- Handle Windows sharing conflicts while acquiring the dead-lock recovery gate as bounded
  contention, preserving exclusive callbacks and the existing ownership checks.
- Qualify long-project memory at the 10,000-entry store limit: old-fact recall/read/injection,
  pagination, reopen, capacity refusal, consolidation, undo and preservation of unrelated facts.
- Update live qualification to verify the actual toast/audit/receipt contract, exact multi-source
  application and successful undo in both Persona engines.
- Resolve installed Pi qualification dependencies through the selected host's public package
  exports, including ordinary hoisted npm layouts.
- Use lowercase Mind card headings and review notification prefixes while preserving saved history
  and custom titles.
- Keep automatic maintenance quiet: persist the full proposal audit without a visible proposal card,
  omit no-op notifications, and preserve manual detail and important warnings.
- Limit background application to multi-source consolidation; skip model admission without a
  compatible pair and leave single-record edits available to explicit workflows. This is an eligibility
  guard, not a semantic-truth guarantee. Ordinary LLM-selected global memory saves remain available.
- Preserve short-objective lifetime and earliest expiry when consolidating project working memory.
- Require explicit project/persona/shared scope for every long-term remember at both the public tool and
  MindService boundary; short-term memory stays project-scoped by default, and objective kind no longer
  changes the caller-selected lifetime.
- Route AUTO strong direct-user cues only to native active-branch session notes, with explicit session-only
  receipts and no durable fallback or optimizer dirtying. Session tool corrections include canonical
  examples; redundant `scope=session` is accepted without making scope mandatory.
- Target the current Pi 1.5.2 host and align offline qualification metadata.
- Standalone Mind entries use Persona's one shared card frame through a versioned local presentation
  query, honoring native padding and configured expand keys. Native memory/backlog tool shells remain
  host-owned; retained entries have a readable plain-text fallback without a compatible frame provider.
- Expanded save receipts expose their original IDs and lifetime evidence; compact summaries disclose
  hidden detail. Explicit scope mismatches cannot tombstone a session note through another tier.
- Extend the existing offline evaluator with paired sentinel outcomes and provenance-checked token
  reference diagnostics. Calculation is language-agnostic; no runtime ranking, budget, dependency,
  service or model-call changes are introduced. Published reference vectors are not billing counts.

## [0.8.7](https://github.com/AeonDave/pi-persona-mind/releases/tag/v0.8.7) - 2026-10-27

- Interrupted explicit optimization batches identify the tiers not yet reviewed. Worker failures
  and invalid proposals retain the worker's model/effort and terminal-report reference without
  echoing malformed model output. Invalid proposals never reach application.
- Setup failures report that no tier was reviewed; cleanup failures cannot overwrite completed
  results or retain the active-work slot. Migration-warning tests wait for background completion,
  and the live smoke checks proposal order, confirmed application counts and durable undo receipts;
  refused or uncertain writes cannot pass as successful application.

## [0.8.6](https://github.com/AeonDave/pi-persona-mind/releases/tag/v0.8.6) - 2026-10-26

- Allow bare `/mind optimize` and `/mind optimize all` to review one bounded window per currently
  allowed nonshared tier sequentially; home sessions allow persona only. Named targets remain
  single-target, and shared remains excluded from LLM review.
- Report target-local skip reasons and visible batch outcomes. Skips and reviewed no-ops can continue;
  cancellation, owner changes, and failed, refused, or uncertain work stop later tiers. Prevent
  overlapping batch work; add regression coverage for these behaviors.

## [0.8.5](https://github.com/AeonDave/pi-persona-mind/releases/tag/v0.8.5) - 2026-10-26

- Add `/mind optimize [project|project-long|persona]` for an immediate, bounded review by a visible Persona-hosted worker using the current session model. Changes pass Mind's validation, provenance and compare-and-swap checks; successful writes retain receipts and support guarded undo.
- Remove the worker row on completion while retaining results in the conversation. Keep reviews bounded, rotate completed windows, and handle busy sessions, cancellation, stale owners and errors safely.
- **Usage change:** use `/mind optimize inspect [target]` to inspect; `/mind optimize [target]` now starts a review instead.

## [0.8.4](https://github.com/AeonDave/pi-persona-mind/releases/tag/v0.8.4) - 2026-10-25

- Add durable project memory and scope-preserving promotion; expose project/persona/shared scope
  consistently in tools, snapshots and diagnostics. Replace the shared-write boolean with scope.
- Rank injected context and recall by task words, tags and repository paths; apply a combined
  token estimate across archive and session context, retaining explicit omissions and full reads.
- Rotate bounded automatic reviews over older records and retain durable consolidation receipts.
  Add history and guarded undo that preserves unrelated writes and refuses stale affected facts.
- Add deterministic retrieval evaluation with an explicit baseline and no semantic-quality claim.

- Add automatic semantic consolidation through a visible asynchronous Mind worker on the current
  session model. The first new-memory burst queues an idle review; subsequent attempts require new
  memories and 1M main-session input tokens, excluding output/cache/worker usage. Rapid saves coalesce;
  new input cancels the worker. Parent validation and fingerprint checks protect application; shared
  memory is excluded.
  `/mind optimize auto [status|on|off]` controls this session, doctor reports its state, and
  `PI_PERSONA_MIND_OPTIMIZE=off` changes the initial default.
- Require the loaded pi-persona companion protocol; without it Mind remains inactive, including
  direct programmatic calls. Local optimization appears as a Mind activity row in Persona's tree/F9.
- Use the actual live persona for memory ownership even with selection persistence disabled;
  delegated workers keep their launching persona on both engines. Remove the obsolete selection mirror.
- Target Pi 1.4.0 exclusively; align development packages and native event contracts, and remove
  the retired companion state-marker fallback. Existing memory-data imports remain available.
- Add active-branch session notes, honest persistent/in-memory receipts, and full ID-based memory
  reads. Session notes preserve their origin across forks and never enter delegated worker context.
- Add explicit, bounded memory consolidation: inspect candidates, stage exact replacements, then
  apply a fingerprint-checked plan. Preserve source lineage and STM expiry; refuse stale plans.
- Paginate inspection to reach older facts, and distinguish slow background imports from persistent
  failures instead of leaving a successful import marked with a warning.
- Add `/persona-mind` with `/mind` as the same-handler alias, strict command parsing, session and
  optimization commands, and consistent expandable command cards.
- Include inline flow reports in the blocked-work hint and preserve concurrent backlog additions
  during expiry cleanup. Qualify package and companion integration on the current host.

## [0.8.3](https://github.com/AeonDave/pi-persona-mind/releases/tag/v0.8.3) - 2026-10-20

- Read persona selection and startup `defaultPersona`/`persist` preferences from pi-persona's
  canonical settings store, preserving legacy marker fallback only when canonical settings are absent.
- Contribute Mind's capture/nudge settings to pi-persona's unified settings panel, while retaining
  environment overrides and session-start snapshot behavior.
- Scope marker latches and Mind-specific preference snapshots to Pi session IDs so child sessions
  cannot reset their supervisor's active scope or companion controls.
- Match pi-persona's extension-factory snapshot for the scalar persona selectors, keeping Mind's
  memory scope aligned across `/new` sessions until Pi reloads/restarts extensions.
- Reject malformed UTF-8 in canonical and legacy persona markers rather than deriving a replacement-character memory scope.

## [0.8.2](https://github.com/AeonDave/pi-persona-mind/releases/tag/v0.8.2) - 2026-10-19

- Respect Pi's `--` CLI separator when resolving persona memory scope; prompt text resembling
  `--persona` no longer selects a different memory store.
- Add isolated installed-Pi 1.3 qualification alongside the minimum-Pi 1.0 SDK suite, including
  optional pi-persona integration for model refresh and delegated read-only memory.

## [0.8.1](https://github.com/AeonDave/pi-persona-mind/releases/tag/v0.8.1) - 2026-10-13

- Handle Pi 1.2 custom-triggered completion reports from their attributed `before_agent_start`
  message event, deduplicate follow-up nudges, and keep custom report text out of direct-user capture.

## [0.8.0](https://github.com/AeonDave/pi-persona-mind/releases/tag/v0.8.0) - 2026-10-03

- Require Pi 1.0.0+ and Node.js 22.19.0+; keep host libraries and typebox as host-provided peers.
- Reset capture hints and empty-store announcements when a session changes; prevent late capture
  notices and memory injection from leaking into the next session.
- Skip migration/storage waits for ordinary input with no capture cue.
- Preserve undelivered backlog alarms across slow storage reads and concurrent re-arm calls; a
  newly queued reminder that is already due is shown immediately, without restarting Pi.
- Deduplicate a reminder's displayed deadline while acknowledgement persists, including re-arms
  triggered by background migration; a later deadline remains eligible.
- Suggest backlog capture only for blocked nested output actually relayed by its outer tool.
- Enforce erasable-only TypeScript, including store/service constructors.
- Isolate test profiles; exercise capture, persistence, tool execution, display-only reminders and
  read-only workers in real Pi 1.0 SDK sessions with an offline provider.
- Align package/lock metadata, upgrade development dependencies and pin three-platform CI actions.

Older storage roots remain readable through non-destructive migration. No existing store is deleted
or moved by the host compatibility update.
