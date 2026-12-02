# Pi

## Channel index

| Channel              | How Corgi reads it                                                                         | Signals and use                                                                                                                                  |
| -------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Process              | Inspects the foreground command and environment.                                           | Identifies Pi and its launch settings.                                                                                                           |
| Extension hooks      | Corgi’s extension sends JSON to `corgi hook pi`.                                           | Selected session, transcript path, model, prompts, tools, edits, dialogs, compaction and turn outcome. [Extension]                               |
| Terminal screen      | Scrapes the footer for `esc to interrupt`. During sign-in, reads browser and code prompts. | Working-state fallback and sign-in guidance.                                                                                                     |
| Session files        | Reads JSONL messages and extension records.                                                | Titles, tokens, context, activity and search. A `corgi-settled` record confirms the outcome for a matching session and turn. [Transcript reader] |
| Session socket       | Sends JSON commands to the extension’s Unix socket.                                        | Renames the selected session or sends a prompt that steers an active turn.                                                                       |
| Headless RPC         | Exchanges JSONL over stdio.                                                                | Messages, tools, dialogs, usage and settlement.                                                                                                  |
| Launcher and account | Reads settings and credentials, queries offline RPC and runs `pi auth check`.              | Effective model, catalog and login. ChatGPT’s usage API supplies limits for `openai-codex` OAuth.                                                |

## Subagents

Plugins create child sessions and supply their controls. Corgi’s extension observes spawned Pi processes and wraps the SDK to catch extension-free children in-process. Child events identify both sessions, so core can show each child’s task, state and usage under its parent while the pane keeps its selection. [Child tracking](../../src/providers/pi/conversation.ts)

## TUI

`/resume` switches sessions, `/tree` moves within one, and `/fork` creates another. Corgi follows the ID reported by the extension. Its launcher resumes and forks saved sessions.

## Quirks

Retries and queued prompts can outlast `agent_end`. Corgi waits for `agent_settled`. With `--no-extensions`, load Corgi’s extension explicitly with `-e` to keep hook reporting.

[Extension]: ../../src/providers/pi/extension.txt
[Transcript reader]: ../../src/providers/pi/transcript.ts
