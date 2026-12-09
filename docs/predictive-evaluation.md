# Predictive input evaluation

Build the native layer once with `bun build.ts --test`. Then run:

```sh
bun tools/prediction_eval.ts --harness codex,claude,shell --seed 17 --count 80 --out /tmp/prediction-eval
```

The default profiles inject 0, 100, **200**, **500**, and 1,000 ms of round-trip delay into recorded-output replay. A 200 ms one-way delay corresponds to `--rtt 400`; 500 ms each way corresponds to `--rtt 1000`. The delay is added to frame delivery, not just the prediction timeout. Isolated-key baseline samples verify that real drawing time plus the injected delay is paid when prediction is disabled.

This runs the installed **real Claude and Codex TUIs**, with disposable settings and the sandbox's localhost model backends. The shell adapter runs actual Bash/readline inside a `read` loop: submitted text is data, never a shell command. It leaves your running agents and credentials alone. Missing binaries, startup failures, and unsettled captures fail the run rather than counting as successful fallback. Progress goes to stderr; stdout contains one JSON summary per profile.

Each seed includes fixed cases before randomized editing: left/right, up/down at boundaries, backspace and Delete, Ctrl+A/E/U/K/W, encoded Ctrl+J, hard newlines, indented word wrapping, shrinking/growing the terminal, Ctrl+C recovery, Return, and typing after a local model response. `--count` adds that many random actions to the fixed cases. The exact input bytes, sizes, native frames, and timestamps are retained in `*.recording.json`.

## Two independent layers

**Capture** sends one action at a time to a PTY and feeds its bytes into Corgi's actual Ghostty terminal. It waits for the input region to stop changing; it does not wait for a prediction to match. Native software carets, absolute row positions, and input-region pixels are the oracle. The oracle does not call the predictor's editor, wrapping, projection, or matching functions. It has small version-sensitive adapters for locating each app's input box; their boundaries and software-caret decoding have separate tests. ANSI color differences and invisible trailing spaces are excluded. Full-screen text agreement is reported separately so changing status/footer text does not masquerade as an input error.

**Replay** sends the captured key stream to the production `Prediction` class and delivers actual captured frames on a simulated ordered link. It retains intermediate redraws. RTT means upstream key delay plus downstream frame delay; measured application drawing time is added, while capture's quiet waiting is excluded. Positive jitter is added to frame delivery, preserving order. The 50 ms daemon acknowledgement heuristic and command receipts are simulated separately. The prediction timeout uses the production formula with the supplied RTT and jitter bound, rather than measuring an EWMA during replay.

This is a deterministic model test against real TUI observations, **not a full network benchmark**. Compressing a paced recording cannot reproduce an application's behavior when actual rapid keys overlap an asynchronous resize, completion, or response. Failures near those transitions are reproducible stress cases to investigate live. For the real viewer/daemon/transport path, run the SSH integration cases too:

```sh
bun integration.ts remote --jobs 1 -- -t 'prediction|instant_|shell_typing|agent_signin'
```

Those cases check exact input delivery, local rendering under delay, no-echo acknowledgements, and blackhole recovery. Their bounded agent screen is a fixture, so they complement the real-app recordings.

## Comparing profiles

Replay a saved recording without launching another app:

```sh
# Isolated keys: enough time to observe every response at 1 s RTT.
bun tools/prediction_eval.ts --replay /tmp/prediction-eval/codex-17.recording.json --interval 1500 --rtt 1000 --out /tmp/prediction-isolated

# Sustained typing plus jitter.
bun tools/prediction_eval.ts --replay /tmp/prediction-eval/codex-17.recording.json --interval 30 --rtt 1000 --jitter 100 --out /tmp/prediction-burst
```

Use isolated keys for latency comparisons and bursts for coverage, incorrect previews, and intermediate redraws. Every report includes the profile, harness version, seed, evaluation source fingerprints, per-action samples, and up to 30 mismatch examples with expected and displayed text/caret. Recordings also include capture provenance. Keep recordings when changing the predictor so before/after comparisons use the same oracle.

- **Coverage:** fraction of actions with a preview immediately after the action; fallback is counted, not discarded. The denominator includes no-ops and resizes.
- **Precision:** fraction of those previews whose input text, bounds, dimensions, and caret match the corresponding native result. A correct cursor alone is insufficient.
- **Wrong-preview exposure:** total simulated time a preview disagrees with the latest input's native result. Full-screen and cursor agreement have separate counts.
- **Rewinds:** transitions from a correct display to an incorrect one without intervening input. These include falling back to an older authoritative frame.
- **Local compute:** measured wall-clock cost of applying input to the predictor. **App draw:** measured input-to-first-native-frame matching the settled result, excluding no-ops and the capture quiet wait. Neither measures physical display scanout.
- **Visible latency:** time until the first correct display, with a separate prediction-disabled baseline. A state overtaken by another key is censored, reported as `null` in samples and counted under `superseded_*`. Compare percentiles only with their sample counts; a burst's predicted and baseline populations differ. Zero means available in the same simulated input turn, not zero physical latency.
- **Convergence:** agreement after natural frame delivery and timeout drain. `resync_converged` separately measures a forced final snapshot; it cannot turn a failed natural convergence into a pass.

For example, 111 correct previews, 15 incorrect previews and 98 actions without a preview means 126/224 = **56% coverage**, and 111/126 = **88% precision**. A fallback contributes to the coverage denominator, but not the precision denominator. An action without a preview can already look correct if it is a no-op; it does not necessarily wait for an echo. These metrics compare the whole input box and caret after each action, not individual character accuracy. Convergence alone does not establish a good typing experience.

The runner deliberately reports poor performance without exiting nonzero. Correctness thresholds depend on the harness/profile and should be based on a checked-in corpus, not an arbitrary global percentage. Unit tests ensure the evaluator detects deliberately incorrect output, excludes capture waits from latency, counts censored states, and refuses unsettled references. Extend `trace.ts` for scenarios and `record.ts` for additional harness startup; an unsupported TUI must get a real screen oracle before its accuracy can be reported.
