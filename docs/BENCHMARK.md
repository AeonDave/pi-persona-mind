# Pi Persona Mind benchmarks

**2026-12-28 · Mind 2.1 development cycle** · Pi 1.12.0 · Node 26

These checks measure recall, the reference prepared for a model and memory operations.
The separate [Persona field study](https://github.com/AeonDave/pi-persona/blob/main/docs/BENCHMARK.md)
ran **without Mind**. Its 538 attempts are not evidence of a benefit from memory.

## Retrieval and injection

The current offline evaluation uses synthetic records. Each positive query has an
expected first result. Each negative query should return no result. The last column
counts all unrelated rows included in bounded references across the cohort, not
incorrect answers.

| Set | First result correct | Correct abstentions | Unrelated rows included |
|---|---:|---:|---:|
| Main retrieval | 29/29 | 1/1 | Not compared here |
| Normalization: development | 7/7 | 5/5 | 17 |
| Normalization: separate fixture | 7/7 | 2/2 | 9 |

The two normalization sets use a 400-token test budget. The separate fixture was
written alongside the implementation, not kept blind. Correct first hits do not mean
every result was relevant. Five results in the top three across that fixture fell
outside the strict reference labels.

## Corrections and worker context

In [7,088 synthetic supervisor comparisons](DESIGN.md#capture-and-correction-checks--2026-12-28)
against 2.0.1, 362 gained only the missing correction. No previously visible line
was lost. Estimated tokens rose by 0.16% across these overlapping configurations.
Of 20 worker projections, 15 gained a dated historical-objective suffix and five
were unchanged. This says what was presented, not whether an answer improved.

In the same development study, the revised candidate met all 12 action or
abstention criteria on each of Terra and Luna. The revision was rechecked on
the same examples, not on unseen requests. Only matching proposals were executed
in disposable stores. This is not a full-catalog or multi-turn quality estimate.

## Reproduce the offline checks

In the source checkout after `npm ci`:

```sh
npm run eval:memory
node --import tsx --import ./test/setup/hermetic-env.ts --test test/memory-evaluation.test.ts
```

These commands do not call a live provider. See [verification boundaries](DESIGN.md#verification-boundaries)
for the measurement method and earlier studies. [Supervision checks](DESIGN.md#supervision-and-cost-checks)
exercise both extension orders, tool restrictions, worker returns and saved-worker
continuity using scripted responses. They do not measure real-user task success.
