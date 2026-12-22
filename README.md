<h1 align="center">pi-persona-mind</h1>

**Remember a project decision without repeating it in every Pi session.** Keep a workaround
on one branch, share a rule across a repository, or carry a preference between projects.
Press **F10** to see what Mind saved and what it sent to the model.

<p align="center">
  <img src="https://raw.githubusercontent.com/AeonDave/pi-persona-mind/v1.0.0/assets/banner.png" width="540" alt="pi-persona-mind — durable memory for Pi">
</p>

[![CI](https://github.com/AeonDave/pi-persona-mind/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/AeonDave/pi-persona-mind/actions/workflows/test.yml)
[![npm version](https://img.shields.io/npm/v/@aeondave/pi-persona-mind?logo=npm)](https://www.npmjs.com/package/@aeondave/pi-persona-mind)
[![License](https://img.shields.io/github/license/AeonDave/pi-persona-mind)](LICENSE)

[Quick start](#quick-start) · [Features](#features) · [Benchmarks](#quality-and-benchmarks) · [Storage](#choose-what-persists)

## Quick start

Mind requires **Pi 1.11.0**, **Node.js 22.19.0+** and **pi-persona 1.18.1+** loaded in the same
Pi instance. Use **Persona 2.0.0+** for review workers without inherited memory.
Without Persona, Mind stays inactive.

```bash
pi install npm:@aeondave/pi-persona
pi install npm:@aeondave/pi-persona-mind
```

Restart Pi or run `/reload`. Try this in a repository:

1. **Save:** “Remember for this project: every schema change needs a migration.”
2. **Reopen:** Start a fresh session in the same repo. Ask “What did we decide about schema changes?”
3. **Verify:** In **F10**, open **Memories** for the source and **Context** for the last prepared reference.

## Features

| Your workflow | What Mind does |
|---|---|
| **Find a decision** | Ranks local facts by topic, identifier, tag and path. A project exception can override a broader preference. |
| **Keep prompts small** | Limits the supervisor's reference to about 2,400 estimated tokens. Workers get a shorter selection, without session notes or memory tools. |
| **Resume a job** | Saves handoffs with progress, references and the next step. Backlog reminders don't start a model turn. |
| **Audit a branch** | `/mind optimize inspect session` lists recent active saves without edits or a model call. |
| **Correct a fact** | Review evidence in the terminal, inspect replacement history and undo eligible changes. |

## Quality and benchmarks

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

Automatic capture creates **session notes only**. Durable saves need an explicit destination.
Mind stores facts locally in your Pi profile. Selected facts enter the model's context.
Search matches words and identifiers, not arbitrary synonyms.

## Maintenance and model usage

- **No extra model call:** browse with F10, inspect saves or check `/mind doctor`. Automatic
  consolidation removes only older facts fully restated by a new save, subject to scope,
  tag and lifetime checks. Disable it for this session with `/mind optimize auto off`.
- **Uses your session model:** `/mind optimize` runs a visible worker. Verified repetitions can
  be consolidated; other rewrites are suggestions. See `/mind optimize history` for changes.
  With `/mind review`, you select the evidence and approve factual corrections.

[Branch audit and coverage](docs/DESIGN.md#reviewing-branch-saves-with-the-supervisor) · [Handoffs](docs/DESIGN.md#cross-session-handoffs)

## Learn more

- [Storage, scopes and companion integration](docs/DESIGN.md#scope-and-companion-integration) · [Session notes](docs/DESIGN.md#session-notes) · [Handoffs](docs/DESIGN.md#cross-session-handoffs)
- [F10 inspector and recording sources](docs/DESIGN.md#read-only-memory-inspector)
- [Automatic consolidation](docs/DESIGN.md#automatic-consolidation) · [Replacement history](docs/DESIGN.md#replacement-history) · [Knowledge review](docs/DESIGN.md#evidence-grounded-knowledge-review)
- [Ranking, selection and what it costs](docs/DESIGN.md#ranking-and-selection) · [Verification boundaries](docs/DESIGN.md#verification-boundaries) · [Release history](CHANGELOG.md)
