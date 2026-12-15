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
loaded in the same Pi instance. Install the current companion release for this Pi version.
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
  compacts a tool loop. Your newest standing rules and preferences stay in context whatever the
  request says, and a short reply such as “ok” keeps the context of the request before it. A
  request that matches no saved fact gets the newest facts of each kind.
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

Browsing, recall and full-record reads use local data and need no additional model call.
Automatic consolidation is on by default. After eligible saves and once the foreground settles,
a visible Persona worker can use the **current session model** to consolidate saved facts. It starts
only when a saved fact restates an earlier one in full, and the only change it applies is dropping
the earlier one. `/mind optimize` also lists merges of facts worded differently as suggestions; to
accept one, ask the agent to consolidate those facts and check the replacement it shows.
Use `/mind optimize auto status` to check or `/mind optimize auto off` to disable it for this session.
Set `PI_PERSONA_MIND_OPTIMIZE=off` to start with it disabled.

Explicit consolidation and evidence-grounded review also use the current model. Use
`/mind optimize history` to inspect consolidation changes. Guarded undo restores them when conflict
checks pass. Explicit fact replacements retain a before/after history for inspection. To check
a fact against trusted repository files or recent user messages, start `/mind review` in the TUI,
choose the evidence and approve any proposed correction before it is applied.

## Learn more

- [Storage, scopes and companion integration](docs/DESIGN.md#scope-and-companion-integration) · [Session notes](docs/DESIGN.md#session-notes) · [Handoffs](docs/DESIGN.md#cross-session-handoffs)
- [F10 inspector and recording sources](docs/DESIGN.md#read-only-memory-inspector)
- [Automatic consolidation and usage limits](docs/DESIGN.md#automatic-semantic-review) · [Replacement history](docs/DESIGN.md#replacement-history) · [Knowledge review](docs/DESIGN.md#evidence-grounded-knowledge-review)
- [Design decisions and evaluation](docs/MEMORY-RESEARCH.md) · [Release history](CHANGELOG.md)
