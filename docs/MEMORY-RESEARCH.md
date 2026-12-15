# Memory design decisions and evaluation

This document records Mind's local design rationale and verification boundaries. The binding
implementation contract is [DESIGN](DESIGN.md); callable operations and setup are described in
[README](../README.md). It is not a comparative quality ranking or a claim of perfect memory.

## Responsibilities and boundaries

Mind preserves deliberately selected facts, working project context, native session notes and deferred
work. It does not replace the host's conversation compactor, continuously archive every tool result,
provide a semantic-search database or infer universal user preferences from a task-specific choice.

Each destination has a distinct purpose:

- Session notes belong to the active native branch. They can survive compaction and resume when
  session history is persisted; a new independent session does not inherit them.
- Working project memory has a bounded lifetime. Durable project memory remains tied to the repository.
- Persona memory crosses projects for the same persona. Shared memory crosses personas as well.
  These are deliberately broad destinations, not defaults for operational choices.
- Backlog records deferred work rather than turning an incomplete task into a durable preference.

Long-term writes must name their destination. Content kind does not authorize a longer lifetime:
requesting a short objective does not make it durable. Automatic direct-user capture is provisional
session capture only. Broader persistence requires a separate deliberate scoped operation; a
model-supplied scope is routing intent, not authenticated proof of user consent.

Existing facts are not automatically moved or deleted based on wording. Repairing already mis-scoped
facts requires inspection and an explicit reviewed maintenance plan.

## Retrieval and context

Mind uses deterministic lexical, tag and path ranking, with explicit full reads separate from bounded
injection. This is explainable and avoids an additional indexing service, but differently worded
queries may miss relevant facts. No general semantic-recall guarantee follows from a passing test.

Identifier components, vowel-accent folding and word endings (test/tests, миграция/миграции) are
lower-weight fallback matches, behind exact words and paths. Numeric versions stay exact atoms; alphabetic tail words are also indexed at ordinary
word weight, while numeric or digit-bearing tail parts stay inside the atom. Negation remains searchable, and Unicode/CJK
segmentation is preserved. A fallback can still add irrelevant rows: fewer missed identifiers does
not imply perfect precision. Tags already normalized when saved cannot recover lost camel casing.

The word-ending bridge compares stems within one script and needs no language table. It cannot
tell an inflection from another word: model/mode, import/important and contract/contrast pass any
length rule that test/tests passes. It therefore never selects a fact for automatic context. In an
explicit recall it ranks below every exact match, and it can list an unrelated row last when
nothing else matches. A request in an inflected language can thus miss a fact stored in another
form of the word; an inflection that changes the stem's letters misses in recall too, and so does
any inflection in a script the bridge does not cover, such as Devanagari.

`npm run eval:memory` compares the previous ranker and injection renderer with the current ones on
the same corpus, scope and budget. In the 12-case development fixture, positive top-one hits improve
from 2/7 to 7/7; in the separate nine-case held-out set, they improve from 6/7 to 7/7.
The held-out set was written alongside the implementation, not withheld from it.
Negative queries with results fall from one to zero in each set. Strict false positives among the top
three, ignoring `acceptableIds`, remain 1 to 1 in development and 5 to 5 in the held-out set.
With acceptable labels, the counts are 1 to 1 and 5 to 3 respectively; that held-out reduction depends
on the labels excusing weaker accent matches. A weak `memory`/`memoryOwnership` match remains.
The preceding 30-case fixture's metrics and
seven sentinel outcomes are unchanged. These small synthetic sets and their labels are inspectable
regression evidence, not an external benchmark or a general semantic-quality claim.

Injection selects by subject when the request matches one: topic matches, a standing core of rules
per owner group, the later fact that may correct a match, and one recent record per tier. The
2,400-token budget is a ceiling, not a fill target. Selection stays lexical, so a paraphrase, a
synonym or an inflected form can miss a topical fact; a fact that is neither a rule nor matched
then needs `memory recall`. A prompt in another language than the stored facts is a different
case: it matches nothing, on every turn. A first version showed such a request the standing rules
only, and an adversarial review found that an Italian or Russian prompt against English facts then
lost every fact the previous release had shown. Lexical matching cannot tell an unrelated request
from an unreadable one, so a request that selects nothing, with no earlier request to carry, now
gets every tier listed by kind and recency, as before. The noise reduction therefore applies to
requests that match something, and the development set, whose negative cases run alone, shows
none. The rule adopted for every heuristic here (a word list, a word-ending bridge, a frequency
discount) is that it may order rows and never hide one: each of them hid a relevant fact in review
when it was allowed to. Measurements are in the
[adaptive Mind review](https://github.com/AeonDave/pi-persona-mind/tree/main/docs/reviews/2026-12-15-adaptive-mind);
they are synthetic and small.

Injection is a planning budget, not a billing measurement. Preserve wrappers, omission counts and
whole admitted excerpts within the documented limits. The runtime estimate operates on UTF-8 bytes;
it must not select a correction factor by detecting a language. A comparison against a named reference
encoding remains a comparison to that encoding, not a count for every possible session model.

## Consolidation and recovery

1. Exact content deduplication and expiry of working memory/backlog remain deterministic.
2. A semantic review receives explicit bounded source records and proposes structured replacements;
   it does not write stores directly. Similarity may suggest candidates but does not approve a merge.
3. The parent validates source ownership, provenance, freshness and the target fingerprint before
   applying an immutable plan. Preserve unrelated records, lineage and the shortest applicable expiry.
4. Reject ambiguity instead of guessing which fact or owner an identifier addresses. Scope changes
   and lifecycle revocation prevent stale work from applying to a new owner.
5. Do not infer obsolescence from age, store size or recall frequency. Durable facts do not acquire
   automatic decay or semantic eviction. Automatic review remains bounded, visible, cancellable and
   subject to the admission and cost-control rules documented in [DESIGN](DESIGN.md).
6. Retain bounded before/after receipts and guarded undo. This is recovery of affected consolidation
   records, not unlimited history or rollback of unrelated user edits.

A worker's operation is applied only when a wording check verifies that its text is one of its
records, unchanged, that this record restates every other one in full, and that no other record
was stated later. The check uses no word list and folds nothing. A list of negations, conditions
or environments covers one or two languages and misses every synonym: on the review corpus the
first, list-based veto applied 27 of 33 meaning-changing merges while withholding 7 of 12 faithful
rewordings. A second design compared sentences after folding case, punctuation and symbols; an
adversarial review then merged `>=` with `<`, a question with a decision and `Config` with
`config` through it. Each normalization is a guess about which characters carry no meaning, and
some text always proves it wrong. A third design required exact containment, and a second review
showed that containing a text is not asserting it: an older record that lists a line under "Not
allowed:" holds that line in full. Requiring the containing record to be the later statement
closes that case without reading the text: if the two agree nothing is lost, and if they disagree
the later word stays. The cost is stated plainly: a worker no longer merges near-duplicates worded
differently, records that only share a sentence, or a later short record into an earlier longer
one. An explicit run shows such merges as suggestions, and the staged memory-tool path applies one
after the exact replacement has been shown. Whether an unsupervised model can paraphrase stored
facts safely is left open; nothing here measures it.

Successful validation establishes structural permission and freshness, not semantic truth. A worker
can still propose a bad summary. Keep proposals inspectable and state that limitation explicitly.

Ordinary explicit supersession now uses that same receipt protocol. This preserves a changed
decision's original evidence without making historical facts compete with current facts in recall.
An ordinary receipt is read-only; consolidation undo retains its existing conflict checks. No second
archive, embeddings service or automatically generated summary is introduced.

Cross-session handoffs address a separate need: a deliberately saved work snapshot with a next step,
origin and explicit completion resolution. They remain owner-scoped and manually discoverable, never
automatic instructions or a claim that a worker session was restored. Quota refusal and explicit
forgetting preserve unfinished work instead of silently deleting it on a timer.

## What verification can establish

The local suite exercises store concurrency, atomic replacement, stale-plan refusal, provenance,
owner isolation, session replay, bounded context and recovery paths. The offline evaluator exercises
synthetic retrieval cases against an explicit baseline. These checks answer narrower questions than
whether a model will remember every useful detail on real project work.

An offline regression test replaces a saved project convention, then inspects the model request
after three manual compactions through Pi's native SDK. The fixture provider returns a scripted
summary with the old convention on every cycle. The active project store and the single Mind
reference carry the replacement. The fixture in `test/mind-compaction-native.test.ts` checks which
information reaches the model. Whether a model then follows the convention requires a coding test.

Useful evaluation cases include:

- later corrections paired with historical queries, so current and earlier facts remain distinguishable;
- negated facts and exceptions that must not disappear from the retained evidence;
- source and owner provenance, including project facts that must not become cross-project preferences;
- malformed delimiters and Unicode text that must remain data rather than instructions;
- explicit omissions and bounded excerpts rather than silent claims that the whole store was reviewed.

Measure individual ranks, retained evidence and identified omissions. A detector needs a negative
control showing that it notices a deliberately corrupted result; fixture self-consistency alone is
not evidence of retrieval quality. Synthetic success does not replace a real-world semantic evaluation.

Token diagnostics need an independently inspectable reference tied to exact fixture bytes and a pinned
implementation or published vector source. Record its provenance and limitations. Do not infer the
isolated memory contribution from the provider's total conversation usage, fabricate unavailable
reference counts or automatically tune the production budget from a small fixture set.

## Inspector architecture decision

The memory inspector adds a read-only view over existing stores and the native active branch, rather
than introducing a permanent transcript and summary tree. This preserves Mind's role as
selective scoped memory and avoids a second retention policy, summarizer budget and source of truth.
A separate archive could eventually make older cross-session episodes navigable, but would require an
explicit access, deletion and retention design; an opaque source string is not that authorization.

The boundaries are small: pure native-record projection and source matching, a strict-store/native-session
query adapter, an owner-bound lifecycle controller, and a native TUI view. The context tab observes the
existing prepared block rather than implementing its own retrieval or inferring selection from a changed
store. Source opening is a drill-down into an attributed matching recording, not semantic verification.
Legacy facts without attributable recordings remain readable but have no invented source link.

Verification targets branch isolation, exact recording association, stale async completion, unavailable
sources, bounded paging, malformed native data, terminal-control sanitization and narrow/short terminals.
The native-session integration test proves the prepared block reaches the inspector and is revoked on
branch navigation without a model wake or extra transcript append. It does not establish visual quality
in every terminal or cross-session historical recall.

## Evidence-review decision

Consolidation and knowledge review have different authority. Consolidation combines compatible memory
records; review evaluates a bounded, explicitly selected evidence packet and stages corrective proposals.
Neither an LLM classification nor a valid citation certifies semantic truth. Repository observations do
not establish universal preferences, and native user-role messages can be quoted or programmatic.

The parent collects evidence and owns freshness checks; the worker has no tools. This is preferable here
to a tool-enabled autonomous researcher: it keeps filesystem scope, secret filtering, provider usage and
reproducible source snapshots under host control. The trade-off is limited evidence coverage and explicit
file selection; missing or ambiguous support must remain insufficient rather than trigger a wider search.

Review corrections use a separate staged optimizer instance and explicit approval, with existing CAS,
receipts and undo. A synchronous evidence guard checks again at commit. Repository writers do not share
that lock, so this is checked-snapshot freshness, not an atomic transaction over code and memory.
Retirement remains advisory because existing receipts represent replacements, not arbitrary deletions;
pretending an empty replacement is a reversible retirement would violate the storage contract.

The current companion protocol admits only the exact session model. A different same-provider model
would require an explicit versioned companion capability; inferring quality from a model name or bypassing
the worker contract was rejected. The parent reservation is released once a proposal is staged, avoiding
an indefinite maintenance lock while the user reads; apply reacquires admission and rejects changed sources
or stores instead of assuming the old proposal is still valid.

## Review standard

Preserve each verification command's own exit status, not a downstream formatter's status. Distinguish
observed command/API results from inference and worker claims. A digest being present or computed is
not a verified match without an observed expected-versus-actual comparison.

Report a demonstrated failure, an uncorroborated claim and an untested case differently. Fewer records
or shorter text are improvements only when the relevant exceptions, history and provenance remain
available. No unsupported accuracy, cost-saving or superiority claim belongs in the release notes.
