<h1 align="center">pi-persona-mind</h1>

**Remember a project decision without repeating it in every Pi session.** Keep a workaround
on one branch, share a rule across a repository, or carry a preference between projects.
Press **F10** to see what Mind saved and what it last prepared for the model.

<p align="center">
  <img src="https://raw.githubusercontent.com/AeonDave/pi-persona-mind/v2.0.1/assets/banner.png" width="540" alt="pi-persona-mind — durable memory for Pi">
</p>

[![CI](https://github.com/AeonDave/pi-persona-mind/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/AeonDave/pi-persona-mind/actions/workflows/test.yml)
[![npm version](https://img.shields.io/npm/v/@aeondave/pi-persona-mind?logo=npm)](https://www.npmjs.com/package/@aeondave/pi-persona-mind)
[![License](https://img.shields.io/github/license/AeonDave/pi-persona-mind)](LICENSE)

[Quick start](#quick-start) · [Features](#features) · [Persona and `/target`](#with-persona-and-target) · [Benchmarks](#quality-and-benchmarks) · [Storage](#choose-what-persists)

## Quick start

Mind requires **Pi 1.12.0** or later, **Node.js 26+** and **pi-persona 1.18.1+** loaded in the
same Pi instance. Without Persona, Mind stays inactive. Before Persona 2.0.0, the worker that
reviews your memory also receives saved facts as background; update Persona to avoid that.

```bash
pi install npm:@aeondave/pi-persona
pi install npm:@aeondave/pi-persona-mind
```

Restart Pi or run `/reload`. Try this in a repository:

1. **Save:** “Remember for this project: every schema change needs a migration.”
2. **Check:** Press **F10**, then **→** twice to reach **Project**. The fact should be listed; press **s** to see where it was saved.
3. **Reopen:** Start a fresh session in the same repo. Ask “What did we decide about schema changes?” In **F10**, press **Tab** for **Context**, the last reference Mind prepared.

## Features

| Your workflow | What Mind does |
|---|---|
| **Find a decision** | Ranks local facts by topic, identifier, tag and path. A project exception can override a broader preference. |
| **Keep prompts small** | Limits the supervisor's reference to about 2,400 estimated tokens. Persona's workers get only persona and shared facts, so put any project rule they need in the task. |
| **Resume a job** | Ask for a handoff to save progress, references and the next step. Ask for it again in the next session; Mind doesn't load it by itself. Unfinished tasks can wait in a backlog for about 48 hours, with an optional reminder that doesn't start a model turn. |
| **Audit a branch** | `/mind optimize inspect session` lists recent active saves without edits or a model call. |
| **Check a missing fact** | If recall reports an incomplete store, the matches are still usable, but a missing result doesn't mean the fact was never saved. |
| **Correct a fact** | Ask the agent to correct it. `/mind history project-long` keeps recent replaced versions. Only changes made by consolidation or `/mind review` can be undone. |

## With Persona and `/target`

With `/persona off`, Mind still works. A **persona** save belongs to the neutral
profile (`_default`) across projects. It is not shared with named personas. Branch notes
and project facts keep their usual scope when you switch.

Persona decides which tools the agent can use. Denying `memory` or `backlog` **does not**
turn off reference injection or automatic capture. To stop automatic capture, set
`PI_PERSONA_MIND_CAPTURE=off` before starting Pi. To work without memory context,
disable the Mind extension.

### Try a target with a project rule

In a repository where the CSV format matters, send these as **two separate requests**:

```text
Remember for this repository: CSV exports must keep the original column order.
/target Check the CSV exporter against the saved rule and report any mismatch.
```

Before starting the target, check **F10 → Project** for the rule. During the review, **F10 → Context**
shows what Mind last prepared. If a worker needs the rule, include it in the assignment: workers
receive persona and shared facts, not the project's memory.

When a worker reports back, Mind keeps the target's subject. If the agent corrects a fact,
the next request can use the correction. Neither the objective nor a report or automatic
reassessment triggers an automatic save. Persona controls [target mode](https://github.com/AeonDave/pi-persona#target-mode)
(experimental), including pauses and extra rounds. A saved fact never restarts a target.

### Resuming a worker

Persona checks the prompt of a saved worker before resuming it. If you see
`Worker session contract changed: prompt configuration`, a selected memory or another part
of the prompt may have changed. Start a new worker with the current task and evidence.
This update changes how workers see saved objectives and excerpts, so affected older
conversations may need a fresh worker too.

## Quality and benchmarks

The [supervision checks](docs/DESIGN.md#supervision-and-cost-checks) cover both extension load
orders, restricted tools, worker reports and saved conversations. Against the previous development
build, the two tool declarations shrank from 7,487 to 7,076 UTF-8 bytes with the same argument
schemas. This measures the declarations, not the whole prompt or the provider's bill.

In a [comparison with 2.0.1](docs/DESIGN.md#capture-and-correction-checks--2026-12-28), 362 of
7,088 synthetic supervisor contexts gained a missing port correction. None lost an existing line.
The extra context cost 0.16% more by Mind's estimate. The same study checks unwanted saves, scopes and
expiry with two models.

In a **Sonnet 5.5** development comparison, two synthetic profiles tested repeated questions,
topic changes and a replaced fact. Persona and the 21 available tools stayed fixed.

| Per 10 requests | Before tuning | After tuning |
|---|---:|---:|
| Exact answers | 10/10 | **10/10** |
| Cache-write tokens | 17,714 | **14,802** (−16.4%) |
| Estimated cost at catalog rates | $0.06442 | **$0.05668** (−12.0%) |

Most savings came from the larger profile. These are development builds, not a comparison
against the previous release or a billing guarantee. [Method and limits](docs/DESIGN.md#verification-boundaries) · [Windows, Linux and macOS CI](https://github.com/AeonDave/pi-persona-mind/actions/workflows/test.yml)

## Choose what persists

Tell the agent who needs the information and for how long. It can choose the destination from
plain language. You can check the result in **F10**.

| What you say | Where it belongs | Who can use it later |
|---|---|---|
| “For this investigation, compare both approaches.” | Session note | This Pi branch, including after compaction or resume |
| “Staging is booked until 16:00 UTC today.” | Short-term project fact | Personas in this project until expiry (48 hours by default) |
| “In this repo, keep export v1 for the warehouse scanners.” | Long-term project fact | All personas in this project |
| “As reviewer, lead with the failing test in every repo.” | Persona preference | This persona across projects |
| “Use UTC for me everywhere.” | Shared preference | Every persona and project in this Pi profile |

In automatic mode, a direct request such as “remember” or “from now on” (English or Italian)
can create a **session note**. To keep the fact beyond this session, the agent must also save it
to the intended destination. A session receipt alone does not confirm a durable save.
Mind stores facts locally in your Pi profile. Selected facts enter the model's context.
Search matches words and identifiers, not arbitrary synonyms.

## Maintenance and model usage

- **No extra model call:** browse with F10, inspect saves or check `/mind doctor`. Automatic
  consolidation removes only older facts fully restated by a new save, subject to scope,
  tag and lifetime checks. Disable it for this session with `/mind optimize auto off`.
- **Uses your session model:** `/mind optimize` reviews short-term project, long-term project and
  persona facts in turn, with a visible worker. It removes verified repetitions right away and lists
  other rewrites as suggestions. It never changes shared facts.
  With `/mind review`, you choose repository files, Mind adds your recent messages from this
  session, and nothing changes until you approve.
- **Undo:** run the `/mind optimize undo` command shown with the change. To find it later, use
  `/mind optimize history project-long`, or `project` for short-term and `persona` for persona facts.
  Then run `/mind optimize undo <receipt> project-long` with the same target.

`/mind help` lists every command. [Branch audit and coverage](docs/DESIGN.md#reviewing-branch-saves-with-the-supervisor)

## Update, turn off or remove

- **Update:** run `pi update npm:@aeondave/pi-persona-mind`, then restart Pi.
- **Stop automatic notes:** in `/persona-settings`, set **Memory capture mode** to `off`, then run `/reload`.
- **Stop automatic consolidation in every session:** start Pi with `PI_PERSONA_MIND_OPTIMIZE=off`.
- **Delete facts:** ask the agent to forget one. `/mind reset` clears this project's short-term facts
  and backlog at once, without asking.
- **Remove:** run `pi remove npm:@aeondave/pi-persona-mind`. Saved facts stay in
  `~/.pi/agent/persona-mind/`. To erase them, close Pi and delete that folder and, if present,
  `~/.pi/agent/pi-persona-mind/`. If you use another Pi profile folder, look there instead.

## Learn more

- [Storage and recovery](docs/DESIGN.md#durable-files-and-recovery) · [Scopes and companion integration](docs/DESIGN.md#scope-and-companion-integration) · [Session notes](docs/DESIGN.md#session-notes) · [Handoffs](docs/DESIGN.md#cross-session-handoffs)
- [F10 inspector and recording sources](docs/DESIGN.md#read-only-memory-inspector)
- [Automatic consolidation](docs/DESIGN.md#automatic-consolidation) · [Replacement history](docs/DESIGN.md#replacement-history) · [Knowledge review](docs/DESIGN.md#evidence-grounded-knowledge-review)
- [Ranking, selection and what it costs](docs/DESIGN.md#ranking-and-selection) · [Verification boundaries](docs/DESIGN.md#verification-boundaries) · [Release history](CHANGELOG.md)
