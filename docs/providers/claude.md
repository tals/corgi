# Claude Code

## Channel index

| Channel           | How Corgi reads it                                                           | Signals and use                                                                                                                                                                |
| ----------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Process           | Foreground executable, arguments and process ancestry                        | Agent identity, launch options and background hook origins.                                                                                                                    |
| Hooks             | Account `settings.json` runs `"$CORGI_BIN" hook claude`                      | Session ID, transcript path, model, permissions, prompts, tools, writes, worktree moves, questions and compaction.                                                             |
| Terminal scraping | Samples title, footer and composer                                           | Infers initial state, detects interruptions and answered dialogs after hooks arrive, and recognizes sign-in screens. [Watcher]                                                 |
| Transcript        | Tails project JSONL                                                          | History, search, titles, activity, tokens and context. After ordinary `Stop`, a fresh `turn_duration` confirms completion. A cancelled Stop can confirm interruption. [Reader] |
| Team plugin       | Reads Claude's roster, turns and verified teammate notifications             | Sends `Stop` with `corgi_team_complete: true` through the same hook command when in-process teammates settle and the leader answers. [Plugin]                                  |
| Live sessions     | Reads job and peer-socket records                                            | Attaches background jobs, renames sessions and queues messages.                                                                                                                |
| Headless          | Reads stream JSON over stdio                                                 | Turns, text, tools, approvals and usage.                                                                                                                                       |
| Account           | Reads settings, `auth status --json`, control initialization and `get_usage` | Login, models, five-hour and weekly limits, personal monthly spend from `rate_limits.extra_usage`.                                                                             |

## Subagents

Async launches and hook task lists identify children. Start/stop hooks track them. The hover card shows roles, tasks and usage. Listed children keep the parent working. Idle teammates can still have undelivered notifications. The plugin excludes separate-pane teams because roster entries can outlive their processes. [Child tracking](../../src/providers/claude/conversation.ts)

## TUI

Claude's `/resume` switches conversations. Corgi follows `SessionStart` and transcript continuations. Its launcher focuses, resumes or forks sessions. Select an in-process teammate in Claude's panel and press Enter to message it. Corgi's card is read-only. [Claude agent teams](https://code.claude.com/docs/en/agent-teams)

## Quirks

Background Claude processes can inherit `CORGI_PANE`. Their hooks only update known sessions. A shell, monitor or one-shot wakeup can leave Claude paused after Stop.

[Watcher]: ../../src/providers/claude/screen.ts
[Reader]: ../../src/providers/claude/transcript.ts
[Plugin]: ../../src/providers/claude/team_completion.txt
