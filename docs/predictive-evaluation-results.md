# Predictive input evaluation — 2026-12-09

Predictive work was reapplied to `origin/main` at `9ab3a9a4`, excluding unrelated work from the old branch. The evaluator drove real Claude Code 2.1.337, Codex 0.175.0, Pi 1.8.0, OpenCode v2.4.5, and Bash 3.2.57/readline through Ghostty. Agent model requests used local fake backends. Each recording contains 224 actions: fixed regressions, 80 seeded edits, resizing, reset, submission, and further typing, evaluated across two seeds per harness (seed 7/17 and unseen seed 43).

Key capabilities and fixes validated by this evaluation:

- Added composer adapters for Pi (`pi`: full-width horizontal-rule box, painted inverse-video caret, `cols - 1` wrap width, upward growth) and OpenCode (`opencode2`: bordered `┃`/`╹▀…` box with dynamically derived padding/width, muted placeholder detection, and flexbox-centered home vs. bottom-anchored session growth).
- Tracked command delivery (`delivered_through`) separately from daemon settling (`through`) and added bounded in-flight input logging plus transition alignment in both `Prediction` and `Echo`, gating pre-reset frames, preserving remembered drafts across resizes and consecutive resets, queueing post-Return typing behind a first-echo barrier, and lifting `Ctrl+C` barriers on delivery + cleared-box match.
- Predicted 1-line `Down` arrows for recognized composers (only `Up` can enter prompt history from a live draft), discarded vertical goals on boundary hits, preserved trailing spaces in `seed()` and active-base lookup, fixed Claude overflowing-space wraps, logical-line `Ctrl+E`, and trailing-newline `Ctrl+K`, and persisted proven shell prompt prefixes across resizes (clearing on `Return`/`Ctrl+J`) while keeping no-echo password safety intact.

## Recorded-output replay (5 harnesses × 2 seeds, 224 actions each)

Coverage counts every action, including no-ops and resizes. Precision grades immediate previews against native input-region text, geometry, and caret. See [method and limitations](predictive-evaluation.md); these tables are not physical-display/network latency measurements.

### 75 ms burst spacing and 1,500 ms isolated keys (`coverage / precision`)

| Harness (seed) | 200 ms / 75 ms | 500 ms / 75 ms | 1,000 ms / 75 ms | 1,000 ms / 1,500 ms |
|---|---:|---:|---:|---:|
| Codex (17) | 83.0% / 97.3% | 67.9% / 98.0% | 50.0% / 100.0% | 89.7% / 99.5% |
| Codex (43) | 92.0% / 98.1% | 83.0% / 97.8% | 69.6% / 98.7% | 91.1% / 99.0% |
| Claude (7) | 87.1% / 99.5% | 75.0% / 99.4% | 64.3% / 100.0% | 91.1% / 100.0% |
| Claude (43) | 92.0% / 99.5% | 83.5% / 99.5% | 67.4% / 99.3% | 88.8% / 100.0% |
| Pi (17) | 84.4% / 99.5% | 69.2% / 99.4% | 50.0% / 100.0% | 89.7% / 100.0% |
| Pi (43) | 92.0% / 99.5% | 83.5% / 99.5% | 69.6% / 99.4% | 89.3% / 100.0% |
| OpenCode (17) | 80.4% / 99.4% | 66.5% / 99.3% | 50.0% / 100.0% | 89.7% / 99.5% |
| OpenCode (43) | 83.5% / 95.2% | 74.6% / 94.6% | 64.7% / 93.8% | 89.7% / 97.0% |
| Bash/readline (7) | 70.5% / 98.1% | 50.4% / 97.3% | 28.1% / 95.2% | 76.8% / 100.0% |
| Bash/readline (43) | 65.2% / 97.3% | 42.0% / 97.9% | 21.9% / 95.9% | 71.0% / 100.0% |

All 40 runs converged naturally (`converged: true`, `resync_converged: true`). In fast jittered bursts (`1,000 ms` RTT, `30 ms` spacing, `0–100 ms` jitter), Codex (17), Claude (7), Pi (17), and OpenCode (17) all achieved **100.0% precision** with `0 ms` wrong-preview exposure.

## Remaining limits

- On `Return` (and `Ctrl+J` in Bash), holding the last pending draft until the remote clears the box intentionally grades as a mismatch on the submit step itself; all non-submit burst actions in Claude, Pi, OpenCode (17), and Bash/readline achieved 100% precision.
- When `Ctrl+U` or `Ctrl+W` empties the composer in Codex or OpenCode, predicting a blank box (`›` / `┃`) grades against the app's placeholder wording (`Ask Codex to do anything` / `Ask anything…`)—accounting for 7 of 9 burst diffs in OpenCode (43), while cursor accuracy on OpenCode (43) stayed at 98.6–98.9%.
- In Codex bursts across narrow/wide resizes, Ghostty emits an intermediate frame at the old prompt row before Codex finishes reflowing its header under SIGWINCH, causing brief vertical-offset mismatches until the reflow frame lands.
- At 1,000 ms RTT under sustained 75 ms bursts, coverage is bounded by the round-trip wait after resizes, resets, and unpredicted 1-line `Up` history arrows when those events occur less than one RTT apart.
- The six live SSH prediction integration cases passed (`sign-in` 2.3 ms and `shell` 5.1 ms at 2,000 ms RTT; `instant remote wrap` 4.9 ms and `instant editing` 2–10 ms at 240 ms RTT, plus empty-redraw and no-echo acknowledgement recovery).
