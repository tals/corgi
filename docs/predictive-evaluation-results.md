# Predictive input evaluation — 2026-12-09

Predictive work was reapplied to `origin/main` at `9ab3a9a4`, excluding unrelated work from the old branch. The evaluator drove real Claude Code 2.1.337, Codex 0.175.0, Pi 1.8.0, OpenCode v2.4.5, and Bash 3.2.57/readline through Ghostty. Agent model requests used local fake backends. Each recording contains 224 actions: fixed regressions (including a narrow/wide resize pair), 80 seeded edits (with rare, non-bursty resizing: at most one extra `38x32` resize), reset, submission, and further typing, evaluated across two seeds per harness (seeds 17 and 43).

Key capabilities and fixes validated by this evaluation:

- Added composer adapters for Pi (`pi`: full-width horizontal-rule box, painted inverse-video caret, `cols - 1` wrap width, upward growth) and OpenCode (`opencode2`: bordered `┃`/`╹▀…` box with dynamically derived padding/width, muted placeholder detection, and flexbox-centered home vs. bottom-anchored session growth).
- Tracked command delivery (`delivered_through`) separately from daemon settling (`through`) and added bounded in-flight input logging plus transition alignment in both `Prediction` and `Echo`, gating pre-reset frames, preserving remembered drafts and `pre_reset` sequence anchors across resizes and consecutive resets, collapsing contiguous trailing no-ops during alignment, recovering immediately on 1-line `Up` mismatches at exact delivery, queueing post-Return typing behind a first-echo barrier, and lifting `Ctrl+C` barriers on delivery + cleared-box match (even when `Ctrl+C` followed a resize).
- Predicted 1-line `Down` arrows for recognized composers (only `Up` can enter prompt history from a live draft), discarded vertical goals on boundary hits, preserved trailing spaces in `seed()` and active-base/probe lookup, fixed Claude overflowing-space wraps, logical-line `Ctrl+E`, and trailing-newline `Ctrl+K`, matched OpenCode `Ctrl+W` newline consumption at line start, and persisted proven shell prompt prefixes and echo trust across resizes and in-row edits (clearing on `Return`/`Ctrl+J`/mismatch) while keeping no-echo password safety intact.

## Recorded-output replay (5 harnesses × 2 seeds, 224 actions each)

Coverage counts every action, including no-ops and resizes. Precision grades immediate previews against native input-region text, geometry, and caret. See [method and limitations](predictive-evaluation.md); these tables are not physical-display/network latency measurements.

### 75 ms burst spacing and 1,500 ms isolated keys (`coverage / precision`)

| Harness (seed) | 200 ms / 75 ms | 500 ms / 75 ms | 1,000 ms / 75 ms | 1,000 ms / 1,500 ms |
|---|---:|---:|---:|---:|
| Codex (17) | 88.8% / 97.5% | 77.7% / 97.7% | 61.2% / 97.8% | 90.2% / 99.0% |
| Codex (43) | 94.2% / 96.7% | 87.1% / 96.4% | 76.3% / 97.1% | 93.3% / 98.1% |
| Claude (17) | 91.1% / 97.1% | 82.1% / 96.7% | 68.8% / 98.7% | 90.2% / 99.5% |
| Claude (43) | 90.2% / 99.0% | 84.4% / 99.5% | 76.3% / 100.0% | 91.5% / 100.0% |
| Pi (17) | 90.6% / 99.5% | 78.6% / 99.4% | 58.0% / 99.2% | 92.4% / 100.0% |
| Pi (43) | 94.6% / 99.5% | 87.5% / 99.5% | 76.8% / 99.4% | 92.9% / 100.0% |
| OpenCode (17) | 87.5% / 99.5% | 76.8% / 99.4% | 62.5% / 99.3% | 92.4% / 99.5% |
| OpenCode (43) | 89.7% / 97.5% | 83.5% / 97.3% | 76.3% / 97.1% | 93.3% / 98.1% |
| Bash/readline (17) | 64.7% / 95.9% | 44.2% / 96.0% | 19.6% / 97.7% | 73.2% / 100.0% |
| Bash/readline (43) | 69.2% / 97.4% | 47.3% / 97.2% | 22.8% / 96.1% | 75.9% / 100.0% |

All 40 runs converged naturally (`converged: true`, `resync_converged: true`). In fast jittered bursts (`1,000 ms` RTT, `30 ms` spacing, `0–100 ms` jitter), composers reached `46.9–67.0%` coverage at `98.6–100.0%` precision (`100.0%` on Codex 17, Claude 43, Pi 17/43, OpenCode 17, and Bash 17/43).

## Remaining limits

- On `Return` (and `Ctrl+J` in Bash), holding the last pending draft until the remote clears the box intentionally grades as a mismatch on the submit step itself; all non-submit burst actions in Claude, Pi, OpenCode (17), and Bash/readline achieved 100% precision.
- When `Ctrl+U` or `Ctrl+W` empties the composer in Codex or OpenCode, predicting a blank box (`›` / `┃`) grades against the app's placeholder wording (`Ask Codex to do anything` / `Ask anything…`)—accounting for 7 of 9 burst diffs in OpenCode (43), while cursor accuracy on OpenCode (43) stayed at 98.6–98.9%.
- In Codex bursts across narrow/wide resizes, Ghostty emits an intermediate frame at the old prompt row before Codex finishes reflowing its header under SIGWINCH, causing brief vertical-offset mismatches until the reflow frame lands.
- At 1,000 ms RTT under sustained 75 ms bursts, coverage is bounded by the round-trip wait after resizes, resets, and unpredicted 1-line `Up` history arrows when those events occur less than one RTT apart.
- The six live SSH prediction integration cases passed (`sign-in` 2.3 ms and `shell` 5.1 ms at 2,000 ms RTT; `instant remote wrap` 4.9 ms and `instant editing` 2–10 ms at 240 ms RTT, plus empty-redraw and no-echo acknowledgement recovery).
