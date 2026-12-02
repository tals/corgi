# Google Antigravity CLI

## Channel index

| Channel                           | How Corgi reads it                                                    | Signals and use                                                                                                           |
| --------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| [CLI hooks]                       | JSON callbacks                                                        | `SessionStart`, `PreInvocation`, tool start/result and `Stop` report turns, questions, edits, checklists and outcomes.    |
| `statusLine`                      | JSON sent to a silent command                                         | Window size and percent used drive the context meter. A custom or disabled status line takes precedence.                  |
| [Terminal]                        | Scrapes the live composer, footer and spinner                         | Detects trust and approval prompts, compaction and missed interrupts. Spinner text supplies progress for summaries.       |
| [Presence lock and session index] | Inspects the CLI process’s open lock and queries SQLite               | The lock identifies the selected session. The index supplies titles, directories, resume history and child relationships. |
| Transcript                        | Reads `transcript.jsonl`                                              | Token counts, tool activity, checklist recovery and conversation search.                                                  |
| Headless ACP                      | JSON-RPC over `agy acp` stdio                                         | Streams replies and tools, routes approval answers, reports turn outcomes and usage.                                      |
| Launcher probes                   | Reads settings, `agy models` output, `/usage` JSON and an ACP profile | Shows models, plan and quota. Probe log text supplies fallback identity and model labels.                                 |

## Subagents

Corgi matches `invoke_subagent` with child hooks and checks the parent against the index. Concurrent launches can leave the parent ambiguous until its child row appears. The hover card shows nested activity, questions and usage. Child tool approvals need attention inside Antigravity. [Child tracking](../../src/providers/antigravity/conversation.ts)

## TUI

Corgi follows native `/resume` and `/fork` switches through the lock. Rename and messaging use the composer. Corgi’s Fork opens a second tab, resumes the parent, submits `/fork` and waits for the new ID. [Fork flow](../../src/providers/antigravity/fork.ts)

## Quirks

A completed `Stop` with `fullyIdle: false` leaves the agent paused while background work can wake it. Opening the same conversation twice leaves the second pane unbound if the first already holds its lock.

[CLI hooks]: ../../src/providers/antigravity/hooks.ts
[Terminal]: ../../src/providers/antigravity/screen.ts
[Presence lock and session index]: ../../src/providers/antigravity/observer.ts
