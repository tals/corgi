# How Corgi tracks agents

The daemon identifies the harness running in a pane. Its adapter reads the channels that harness exposes and translates them into observations about a session or turn. A headless session gets those observations directly from the harness protocol. [Adapter interface](../src/providers/adapter.ts)

Core keeps state by harness and session ID. Fresh hook and protocol reports take priority over screen readings. Codex, for example, can emit a permission hook before it shows a prompt. Corgi checks the screen before marking the session as needing input. When a pane switches sessions, activity, children and unread completions stay with the session that produced them. [Observation service](../src/observer_service.ts) · [Conversation registry](../src/conversations.ts)

## Channel index

| Harness                  | Main channels for live terminal sessions                                            | Does Corgi scrape the screen?                                                                     |
| ------------------------ | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| [Codex]                  | Thread ID in the terminal title, app-server RPC, hooks and rollout JSONL            | Yes. Status, approval prompts, compaction, background terminals, sign-in and composer checks.     |
| [Claude Code]            | Hooks, team plugin and project transcripts                                          | Yes. Initial status, interruptions, dismissed dialogs and sign-in.                                |
| [Pi]                     | Extension events and session JSONL                                                  | Yes. The `esc to interrupt` footer signals work. Sign-in reads browser and code prompts.          |
| [OpenCode 2]             | Session ID from launch, service event stream and HTTP snapshots                     | No. The observer follows the session chosen at launch.                                            |
| [Oh My Pi]               | Extension events, task-runner events and session JSONL                              | No. The extension reports live state and supported dialogs.                                       |
| [Google Antigravity CLI] | Hooks, status-line callback, process-held session lock, SQLite index and transcript | Yes. Trust and approval dialogs, compaction, interruptions, spinner activity and composer checks. |

[Codex]: providers/codex.md
[Claude Code]: providers/claude.md
[Pi]: providers/pi.md
[OpenCode 2]: providers/opencode.md
[Oh My Pi]: providers/omp.md
[Google Antigravity CLI]: providers/antigravity.md
