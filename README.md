<h1 align="center">pi-persona-mind</h1>

**Local memory for Pi and pi-persona.** Recall repository decisions in a new session, carry
preferences across projects with the same persona, and keep temporary notes on the active session
branch.

<p align="center">
  <img src="https://raw.githubusercontent.com/AeonDave/pi-persona-mind/v0.9.12/assets/banner.png" width="540" alt="pi-persona-mind — durable memory for Pi">
</p>

[![CI](https://github.com/AeonDave/pi-persona-mind/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/AeonDave/pi-persona-mind/actions/workflows/test.yml)
[![npm version](https://img.shields.io/npm/v/@aeondave/pi-persona-mind?logo=npm)](https://www.npmjs.com/package/@aeondave/pi-persona-mind)
[![License](https://img.shields.io/github/license/AeonDave/pi-persona-mind)](LICENSE)

## Quick start

Mind requires **Pi 1.10.0**, **Node.js 22.19.0+** and a compatible **pi-persona 1.18.1+** release
loaded in the same Pi instance. Persona works without Mind. Without Persona, Mind stays inactive:
no memory tools, capture, injection or maintenance. Install the current companion release for this Pi version.
[pi-persona releases](https://github.com/AeonDave/pi-persona/releases)

```bash
pi install npm:@aeondave/pi-persona
pi install npm:@aeondave/pi-persona-mind
```

Restart Pi or run **`/reload`**. For an existing installation, run `pi update <source>` for each
package, using the same `npm:` sources shown above. Mind uses the active Pi profile for project,
persona and shared storage.

Try this in a repository.

1. Ask **“Save this as a durable project decision: every database schema change needs a migration.”**
2. Open a fresh Pi session in the same repository and ask **“What did we decide about schema changes?”**
3. Press **F10** and select **Memories** to read the full saved record. **Context** shows the last
   reference Mind prepared. Use `/mind doctor` to check active settings or storage warnings.

## Features

- **Ranked recall.** Search saved facts by words, code identifiers, tags or paths. Mind supplies
  relevant excerpts for the current request, up to a context budget, and refreshes the supervisor’s reference after Pi
  compacts a tool loop. Your newest standing rules, preferences and objective stay in context whatever the request
  says, and a short reply such as “ok” keeps the context of the request before it. A store that fits
  its entry caps and the token ceiling is listed whole, the same for every request; a larger one
  gives matching facts priority and limits unrelated fallback lines. A project exception takes
  precedence over a persona or shared default, a working exception over the durable project rule,
  and an active session exception over both.
- **Memory inspector.** Use **F10** to browse full records, inspect prepared context or read the
  active branch’s timeline.
- **Worker context.** Delegated workers receive a short selection of objectives and durable facts
  alongside their assigned skills. Session notes and memory tools stay with the supervisor.
- **Handoffs and reminders.** Save the goal, progress, next step and references for a later session
  with the same project and persona. Backlog reminders appear in Pi without starting a model turn.
- **Maintenance.** Remove restated facts, inspect replacement history or review a fact against
  evidence you select.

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

The agent picks the narrowest destination that fits and asks before widening one.
Automatic capture saves provisional session notes. Repeated cues reuse the same note on that
branch. A long-term save needs a deliberate destination and has no automatic expiry.
The agent saves facts in English, keeping quoted text, names and paths as written. You can write
in the language you prefer: a prompt matches saved facts through the words they share, such as
names, paths and technical terms.
Ask “What do you remember about staging, and where is that saved?” to check the source and expiry.
For a branch-only decision, ask the agent to search **session notes** explicitly.

Backlog items expire after 48 hours by default. A later reminder extends the item's lifetime.
For longer work, ask the agent to save a handoff.
Use `/mind handoff list` and `/mind handoff show <id>` to consult it when you return.

## Maintenance and model usage

For an explicit audit, ask: **“Use `memory optimize inspect scope=session` to review the branch’s
saves. Check related facts and ask before resolving unclear intent.”** This lists active notes and
current facts linked to recent save receipts, then read the related records across scopes and
judge whether they actually disagree. Local exceptions can coexist with defaults. The supervisor
should ask if intent is unclear, and verify any authorized destination copy before removing
the original. No background model, automatic move or similarity-based popup is involved.
[Coverage and limits](docs/DESIGN.md#reviewing-branch-saves-with-the-supervisor).

Browsing, recall and full-record reads use local data and need no additional model call.
Automatic consolidation is on by default and uses no model. Once the foreground settles
after a save, Mind drops older facts that the newly saved fact restates in full, word for word
(spacing and line breaks included) and that carry no tag it lacks; the new fact is kept exactly as
written. Restated facts already in memory are left to `/mind optimize`. A toast shows how many facts
were dropped and the undo command; if Mind cannot tell whether a change was written, it says so and
names the undo command.
Use `/mind optimize auto status` to check or `/mind optimize auto off` to disable it for this session.
Set `PI_PERSONA_MIND_OPTIMIZE=off` to start with it disabled.

Explicit `/mind optimize` and evidence-grounded review run a visible worker on the **current
session model**. `/mind optimize` also lists merges of facts worded differently as suggestions; to
accept one, ask the agent to consolidate those facts and check the replacement it shows. Use
`/mind optimize history` to inspect consolidation changes. Guarded undo restores them when conflict
checks pass. Explicit fact replacements retain a before/after history for inspection. To check
a fact against trusted repository files or recent user messages, start `/mind review` in the TUI,
choose the evidence and approve any proposed correction before it is applied.

## Learn more

- [Storage, scopes and companion integration](docs/DESIGN.md#scope-and-companion-integration) · [Session notes](docs/DESIGN.md#session-notes) · [Handoffs](docs/DESIGN.md#cross-session-handoffs)
- [F10 inspector and recording sources](docs/DESIGN.md#read-only-memory-inspector)
- [Automatic consolidation](docs/DESIGN.md#automatic-consolidation) · [Replacement history](docs/DESIGN.md#replacement-history) · [Knowledge review](docs/DESIGN.md#evidence-grounded-knowledge-review)
- [Ranking, selection and what it costs](docs/DESIGN.md#ranking-and-selection) · [Verification boundaries](docs/DESIGN.md#verification-boundaries) · [Release history](CHANGELOG.md)
