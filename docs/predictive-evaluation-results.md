# Predictive input evaluation — 2026-12-09

Predictive work was reapplied to `origin/main` at `9ab3a9a4`, excluding unrelated work from the old branch. The evaluator drove real Claude Code 2.1.337, Codex 0.175.0, and Bash 3.2.57/readline through Ghostty. Agent model requests used local fake backends. Each recording contains 224 actions: fixed regressions, 80 seeded edits, resizing, reset, submission, and further typing. Saved recordings cover Claude/shell seed 7, Codex seed 17, and fresh seed 43 across all three harnesses.

Key fixes validated by this evaluation:

- Hitting a vertical boundary discards the remembered horizontal goal so later Down/Ctrl+U edits use the right column.
- Ctrl+C starts a new draft journal behind a receipt barrier so late frames cannot resurrect the cleared document.
- Return clears submitted previews reliably once delivered/acknowledged, and post-Return typing queues behind a first-echo barrier instead of dropping its prefix.
- In-flight input logging and stream alignment across `Prediction` and `Echo` gate pre-reset frames, avoid seeding on stale frames while keys remain in flight, and align arriving transitions to replay unconfirmed suffixes cleanly.
- `composer.seed` preserves trailing spaces, active-base lookup takes priority over older remembered prefixes (fixing Codex Ctrl+E off-by-one carets), and Claude wrapping/editing matches overflowing spaces, logical-line Ctrl+E, and trailing-newline Ctrl+K.
- `Echo` remembers proven prompt floors after Ctrl+U/Ctrl+A, handles mid-line editable tails, and clears stale trailing cells after ambiguous matches while keeping no-echo password safety intact.

## Recorded-output replay (200 ms, 500 ms, and 1,000 ms RTT)

Coverage counts every action, including no-ops and resizes. Precision grades immediate previews against native input-region text, geometry, and caret. See [method and limitations](predictive-evaluation.md); these tables are not physical-display/network latency measurements.

### 75 ms burst spacing (saved corpus: Codex 17, Claude 7, Shell 7)

| Harness | Added RTT | Correct preview | Incorrect preview | No preview | Coverage | Precision | Rewinds | Wrong-preview ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Codex (17) | 200 ms | 177 | 4 | 43 | 80.8% | 97.8% | 1 | 339 |
| Codex (17) | 500 ms | 146 | 3 | 75 | 66.5% | 98.0% | 0 | 239 |
| Codex (17) | 1,000 ms | 112 | 0 | 112 | 50.0% | 100.0% | 0 | 75 |
| Claude (7) | 200 ms | 188 | 1 | 35 | 84.4% | 99.5% | 0 | 75 |
| Claude (7) | 500 ms | 158 | 1 | 65 | 71.0% | 99.4% | 0 | 75 |
| Claude (7) | 1,000 ms | 137 | 0 | 87 | 61.2% | 100.0% | 1 | 75 |
| Bash/readline (7) | 200 ms | 147 | 3 | 74 | 67.0% | 98.0% | 1 | 200 |
| Bash/readline (7) | 500 ms | 103 | 3 | 118 | 47.3% | 97.2% | 2 | 225 |
| Bash/readline (7) | 1,000 ms | 54 | 2 | 168 | 25.0% | 96.4% | 0 | 200 |

### Isolated keys (1,500 ms spacing) and fast jittered burst (30 ms + 0–100 ms jitter) at 1,000 ms RTT

| Harness | Key spacing | Coverage | Correct immediate previews | Rewinds | Natural convergence |
|---|---|---:|---:|---:|---|
| Codex (17) | 1,500 ms | 89.7% | 200/201 (99.5%) | 0 | Yes |
| Claude (7) | 1,500 ms | 91.1% | 204/204 (100.0%) | 0 | Yes |
| Bash/readline (7) | 1,500 ms | 75.0% | 168/168 (100.0%) | 0 | Yes |
| Codex (17) + jitter | 30 ms | 46.9% | 105/105 (100.0%) | 0 | Yes |
| Claude (7) + jitter | 30 ms | 51.8% | 116/116 (100.0%) | 0 | Yes |

### Unseen seed 43 verification (75 ms burst and 1,500 ms isolated)

| Harness | Profile | Coverage | Precision | Rewinds | Wrong-preview ms |
|---|---|---:|---:|---:|---:|
| Codex (43) | 200 ms / 75 ms | 88.4% | 98.5% (195/198) | 0 | 232 |
| Codex (43) | 500 ms / 75 ms | 77.7% | 98.3% (171/174) | 0 | 232 |
| Codex (43) | 1,000 ms / 75 ms | 61.2% | 100.0% (137/137) | 0 | 75 |
| Codex (43) | 1,000 ms / 1,500 ms | 91.1% | 99.0% (202/204) | 0 | 2,004 |
| Claude (43) | 200 ms / 75 ms | 90.2% | 99.5% (201/202) | 0 | 75 |
| Claude (43) | 500 ms / 75 ms | 81.7% | 99.5% (182/183) | 0 | 75 |
| Claude (43) | 1,000 ms / 75 ms | 65.2% | 100.0% (146/146) | 1 | 75 |
| Claude (43) | 1,000 ms / 1,500 ms | 87.9% | 100.0% (197/197) | 0 | 0 |
| Bash/readline (43) | 200 ms / 75 ms | 61.2% | 97.1% (133/137) | 4 | 275 |
| Bash/readline (43) | 500 ms / 75 ms | 36.2% | 97.5% (79/81) | 4 | 175 |
| Bash/readline (43) | 1,000 ms / 75 ms | 18.3% | 97.6% (40/41) | 2 | 125 |
| Bash/readline (43) | 1,000 ms / 1,500 ms | 69.2% | 100.0% (155/155) | 1 | 0 |

## Remaining limits

- On Return (and Ctrl+J in Bash), holding the last pending draft until the remote clears the box intentionally grades as a mismatch on the submit step itself; all non-submit burst actions in Claude and Bash/readline achieved 100% precision across both seeds.
- In Codex bursts across narrow/wide resizes, Ghostty emits an intermediate frame at the old prompt row before Codex finishes reflowing its header under SIGWINCH, causing brief vertical-offset mismatches until the reflow frame lands. In Codex isolated runs, predicting an empty box (`›`) on Ctrl+U grades against Codex's dim placeholder wording (`› Ask Codex to do anything`).
- At 1,000 ms RTT under sustained 75 ms bursts, coverage is bounded by the round-trip wait after resizes, resets, and unpredicted 1-line history arrows when those events occur less than one RTT apart.
- The six live SSH prediction integration cases passed (`sign-in` 2.3 ms and `shell` 5.1 ms at 2,000 ms RTT; `instant remote wrap` 4.9 ms and `instant editing` 2–10 ms at 240 ms RTT, plus empty-redraw and no-echo acknowledgement recovery).

Verification: `bun format.ts --check`, `bun typecheck.ts`, `bun build.ts --no-native`, `bun build.ts --test --no-native`, 101/101 instant/eval unit tests, full unit/tool suite (`4,388 passed, 7 skipped`, with `tools/remote_agent.test.ts` 2/2 passing standalone), and 6/6 focused SSH integration cases.
