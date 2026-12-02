# Codex

## Channel index

| Channel                    | How Corgi reads it                                                                      | Signals and use                                                                                                                                                                             |
| -------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Process and terminal title | Detects foreground Codex and adds `thread-id` to the title metadata.                    | The ID selects the thread shown in the pane. Shortened IDs must match uniquely. “Action Required” flags blocked input.                                                                      |
| Hooks                      | Codex passes JSON to `"$CORGI_BIN" hook codex` via `hooks.json`.                        | Prompts, tools, permission requests, compaction, interrupts and stops.                                                                                                                      |
| Screen scraping            | Reads visible prompt and status rows and the composer cursor.                           | Confirms approval prompts, detects compaction and background terminals, infers initializing/working/idle. Recognizes sign-in screens and checks for a draft before typing. [Screen watcher] |
| Shared app server          | Polls threads, turns, items and background terminals over the account’s Unix WebSocket. | Turn outcomes, blocked input, commands, edits and working directories. [Observer]                                                                                                           |
| Session files              | Reads rollout JSONL and `session_index.jsonl`.                                          | Headers identify standalone threads. Records supply names, completion, commentary, tools, tokens and context. History reads rollout tails. Search includes compressed archives.             |
| Launcher probes            | Queries a tool-less app server over stdio.                                              | Model, login, history and quota windows. Optional `individualLimit` in `account/rateLimits/read` reports monthly credits.                                                                   |
| Headless sessions          | Drives `codex app-server --listen stdio://` over JSON-RPC.                              | Streams turns, messages, tools and usage. Accepts steering, interrupts and approval replies. [Client]                                                                                       |
| PTY input (control only)   | Types into an empty composer.                                                           | Rename or message when RPC is unavailable.                                                                                                                                                  |

## Subagents

`thread/list` finds nested children by parent ID. An active `wait` marks a waiting parent. Hover for names, roles, states and tokens. Headless `thread/started` links children. Approvals stay with the requesting thread.

## TUI

Codex’s `/agents` opens its command center. `/subagents` switches agents. Corgi follows the title and can resume or fork threads.

## Quirks

Trust hooks in `/hooks` per account. The shared server can stamp all hooks with its first pane, so Corgi routes by thread. An ephemeral `/btw` leaves the parent selected. Child rollouts copy parent history, which Corgi excludes from usage.

[Screen watcher]: ../../src/providers/codex/screen.ts
[Observer]: ../../src/providers/codex/observer.ts
[Client]: ../../src/providers/codex/headless.ts
