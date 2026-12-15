# Adaptive Mind review (2026-12-15)

Small synthetic checks of query-driven injection, cache placement and consolidation. They are
regression evidence, not benchmarks.

## Purpose

Inject fewer unrelated records without losing relevant ones or the standing rules, avoid moving the
memory reference when nothing changed, and apply a consolidation only when its wording can be
verified in any language.

## Method

- Development and held-out sets compare the previous lexical baseline with the new selection
  (`npm run eval:memory`).
- An independent contrast set (`selection.mts`) tests topical and off-topic old objectives.
- A wording corpus (`consolidation.mts`) holds 12 pairs of near-duplicate facts in English, Italian
  and Russian, 33 merges that read well and change the meaning, and 8 merges that would drop a later
  statement into an earlier record. Eighteen of the 33, and all 8, come from two adversarial reviews
  of earlier checks and passed those checks.
- A live cache run used Sonnet 5.5 (`claude-pro-max-native`, low effort): 6 pairs × 4 calls per arm.
  Answers were checked, then the fact was replaced to confirm both arms read the new value.
- Data and verification: `cache.json`, `check.mjs`, `selection.mts`, `consolidation.mts`.

## Results

| Measure | Before | After |
|---|---|---|
| Unrelated rows injected, development set | 17 | 17 |
| Unrelated rows injected, held-out set | 9 (lexical baseline 11) | 6 |
| Relevant cases kept, development / held-out | 7/7, 7/7 | 7/7, 7/7 |
| Sentinels | 7/7 | 7/7 |
| Contrast set, correct | 8/9 (8 off-topic old objectives included) | 9/9 |
| Contrast set, positive-score only | 7/9 | — |
| Consolidation: restated record dropped | 12/12 applied (word-list veto) | 12/12 applied |
| Consolidation: near-duplicates reworded into one | 5/12 applied (word-list veto) | 0/12 applied |
| Consolidation: records joined without one restating the other | 12/12 applied (word-list veto) | 0/12 applied |
| Consolidation: meaning-changing merge | 27/33 applied (word-list veto) | 0/33 applied |
| Consolidation: later statement dropped into an earlier record | 7/8 applied (word-list veto) | 0/8 applied |
| Cache write, repeated unchanged calls | 12,077 tokens | 1,262 tokens |
| Cache write, repeated calls, the two pairs without row churn | 1,977 tokens | 422 tokens |
| Estimated cost, repeated calls | $0.05453 | $0.02780 |
| Estimated total cost | $0.21388 | $0.17143 (−19.8%) |

The live run answered 48/48 correctly. After the fact was replaced, both arms used the new value.
Costs use catalog rates, not invoices. A cache hit is never guaranteed.

## Reading the rows

- Each evaluation case runs alone. A request that matches nothing then has no earlier request to
  carry, so it lists every tier by kind and recency, as the previous release did. The development
  set shows no reduction (17 rows in both); the held-out set drops from 9 to 6. The reduction
  applies to requests that match a stored subject. An earlier revision showed such requests the
  standing rules only (12 and 2 rows) and hid every other fact from a prompt written in another
  language than the store; that was withdrawn.
- The cache run was recorded on an earlier revision of this change. `cache.json` lists the source
  hashes it ran against; the selection, ranking and consolidation code changed afterwards and the
  run was not repeated, because it spends on a provider account. It measures where the reference is
  placed, which did not change, not the final selection.
- Pairs 3 to 6 change the injected rows between calls in the control arm only. The −19.8% total
  therefore combines the placement effect with that churn. The two pairs without it isolate
  placement: 1,977 → 422 cache-write tokens over four repeated calls ($0.01305 → $0.00926).
- The reference keeps its place only while its text is unchanged. Selection follows the request, so
  the text changes whenever the request's subject does. A short reply that matches nothing ("ok")
  reuses the previous selection and leaves it unchanged, and every request that selects nothing
  renders the same unselected block.
- The word-list veto figures were measured on this corpus with the first revision of this change,
  before that veto was replaced. They are not replayable from this tree.
- Rendering one block ranks the store several times (the request, the canonical order, up to four
  later-fact probes), tokenizing each record once. On 1,000 synthetic facts a matching request took
  28 ms against 18 ms for the previous release, and on 10,000, the store's size limit, 274 ms
  against 154 ms; injection is skipped for a turn past 750 ms. One ranking call alone costs about
  1.6 times the previous one.
- The consolidation rows measure what the host applies from a proposal. They do not measure what a
  model proposes.

## Limits

- Matching is lexical, not semantic. A paraphrase, a synonym or an inflected form ("deployment" for
  a fact that says "deploy") can miss a topical fact; the standing rules, the carried request and
  `memory recall` remain. Recall finds inflected forms in five scripts and can list an unrelated
  row last; automatic context does not use them, because the same rule would match model/mode. An
  inflected Hindi, Arabic or Hebrew word matches only its exact form.
- A prompt in another language than the stored facts selects nothing and gets the unselected
  block, unless it shares a name, path or technical term with a fact; then only those facts and the
  standing rules are shown. In a store that mixes languages, such a prompt can instead keep the
  selection of the request before it.
- A follow-up of three or more words that shares none with the store is treated like a prompt in
  another language: it gets the unselected block, not the previous selection.
- Up to nine standing invariants take the token budget before the matches. Nine long rules beside a
  full session-notes block can push a match out.
- A word most of the store repeats counts half. A row that matches only a filler word of the
  request can then take the last slot of a tier from a row about the subject.
- A later fact is paired with the match it may correct by shared words. A correction that shares
  none is not found; an unrelated newer fact that shares a rare word can be.
- A worker applies only the removal of a record a later record restates in full. Near-duplicates
  worded differently, records that only share a sentence, and a later short record restated by an
  earlier longer one stay separate unless a person accepts a staged merge. The later record's other
  sentences can qualify the text it restates; the later statement is the one kept. The kept record
  takes the dropped record's tags.
- That accepted shape needs no model. The automatic review still launches a worker for it.
- Differently worded duplicates across tiers are not detected and each takes a slot.
- Automatic capture recognizes English and Italian cues only.
- Thai, Lao, Khmer and Burmese text is not segmented into words; it matches through fragments
  between combining marks, as in the previous release.
- Old records are reached by rotation over time, not in one pass.
- Sets are small and written with the implementation. One model, one provider, one run.

## Replay

```bash
node docs/reviews/2026-12-15-adaptive-mind/check.mjs
node --import tsx docs/reviews/2026-12-15-adaptive-mind/selection.mts
node --import tsx docs/reviews/2026-12-15-adaptive-mind/consolidation.mts
npm run eval:memory
```
