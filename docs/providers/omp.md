# Oh My Pi (omp)

## Channel index

| Channel              | How Corgi reads it                                                       | Signals and use                                                                                                                                                                                 |
| -------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TUI extension        | Sends JSON to `corgi hook omp`.                                          | Session switches, turn outcomes, tool calls and edits, approvals, plan reviews, questions, automatic compaction and checklist edits. Streaming tool intents supply activity labels. [Extension] |
| Task runner          | The extension subscribes to subagent lifecycle and progress events.      | Parent and child identities, role, assignment, current activity and outcome.                                                                                                                    |
| Terminal screen      | No scraping.                                                             | Corgi relies on the extension for live state. Third-party dialogs can go undetected.                                                                                                            |
| Session files        | Reads session JSONL.                                                     | Titles, model, tokens, context usage, missed checklist edits and a turn’s `corgi-settled` receipt. History and search also read these files. [Transcript reader]                                |
| Session socket       | Sends commands to the extension.                                         | Renames the selected main session or sends it a prompt.                                                                                                                                         |
| Headless RPC         | Reads JSON over `omp --mode rpc-ui` stdio.                               | Streams replies, tool activity, usage and dialogs. `session_settled` ends a turn after queued and background work. [Client]                                                                     |
| Launcher and account | Queries RPC for models, with `config.yml` as the default-model fallback. | `agent.db` identifies the login and `omp usage --json` supplies OAuth limits.                                                                                                                   |

## Subagents

Corgi links nested workers by session ID. A worker without the extension becomes identifiable when its transcript header appears. Switching sessions keeps the worker attached to its original parent.

## TUI

`/resume` switches the main session and `/new` starts one. Corgi follows the switch and restores that branch’s checklist. Alt+A opens omp’s Agent Hub. Press Enter on a local worker to read or steer it. [Agent Hub](https://github.com/can1357/oh-my-pi/blob/main/docs/agent-hub.md)

## Quirks

A terminal turn can yield while a worker continues. Corgi shows the parent paused when it awaits a background result. Manual compaction has no reliable end event, so only automatic compaction appears in Corgi.

[Extension]: ../../src/providers/omp/extension.txt
[Transcript reader]: ../../src/providers/omp/transcript.ts
[Client]: ../../src/providers/omp/headless.ts
