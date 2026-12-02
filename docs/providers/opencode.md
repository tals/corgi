# OpenCode 2

## Channel index

| Channel         | How Corgi reads it                                                  | Signals and use                                                                                                                                                            |
| --------------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Launch wrapper  | Resolves the session and emits `SessionStart`.                      | Pane binding, session ID, directory, model and permission mode. [Launch]                                                                                                   |
| Terminal screen | No screen scraping.                                                 | No status or identity fallback.                                                                                                                                            |
| Service events  | Follows `/api/event` and polls on disconnect.                       | Session and child events trigger snapshots.                                                                                                                                |
| Session API     | Reads active sessions, context, permissions and forms.              | Turn outcomes, blocked input, terminal compaction, commentary, tools, changed files and tokens. Last-call tokens against catalog limits give context occupancy. [Observer] |
| Local files     | Reads `service.json`, watches `model.json`, queries `opencode.db`.  | Service address and password, launcher model selection, searchable messages and tool records. Resume history comes from the API.                                           |
| Model access    | Reads catalog and credentials. Probes with tiny tool-less requests. | Prices, account details and verified access for Clever Corgi’s Auto.                                                                                                       |
| Headless worker | Combines API snapshots with streamed text deltas.                   | Replies, tools, usage and requests. Supports steering, interrupts and answers. [Worker]                                                                                    |

## Subagents

Corgi lists children by parent ID with title, role and state. Refreshing children can reveal grandchildren. Each headless poll covers the root and up to 31 direct children.

## TUI

OpenCode’s `/agents` selects an agent, `/sessions` switches conversations and Down opens the subagent picker. Corgi can resume, rename, fork or message the launch session. Switch Corgi panes to follow another conversation.

## Quirks

Switching inside OpenCode leaves Corgi bound to the original ID. Running the executable directly identifies the foreground program but bypasses session binding. Managed launches reject `--standalone` and `--server` because the observer follows the default local service. When it is down, a saved login lets the picker and history borrow a private `serve --stdio` process.

[Launch]: ../../src/providers/opencode2/launch.ts
[Observer]: ../../src/providers/opencode2/observer.ts
[Worker]: ../../src/providers/opencode2/worker.ts
