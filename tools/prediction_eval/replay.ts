import { Prediction } from "../../src/instant_input";
import type { View } from "../../src/pane/surface";
import { settle_ms } from "../../src/input_ack";
import * as trace from "./trace";

export interface Profile {
  rtt_ms: number;
  interval_ms: number;
  jitter_ms: number;
}
export interface Sample {
  step: number;
  name: string;
  preview: boolean;
  correct: boolean;
  cursor_correct: boolean;
  screen_correct: boolean;
  compute_ms: number;
  visible_ms: number | null;
  baseline_ms: number | null;
}
type Event = { at: number; step: number } & (
  { kind: "input" } | { kind: "frame"; view: View } | { kind: "receipt" } | { kind: "ack" } | { kind: "tick" }
);
export function distribution(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    count: sorted.length,
    median: sorted[Math.floor(sorted.length * 0.5)] ?? null,
    p95: sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? null,
  };
}

/** Replay real output on an ordered link. RTT is key upstream + frame downstream;
 * measured app drawing time is added. Quiet capture waits are never added. */
export function replay(recording: trace.Recording, profile: Profile) {
  const unsettled = recording.steps.findIndex(step => !step.quiet);
  if (unsettled >= 0) throw Error(`Unsettled oracle at step ${unsettled}; inspect the recording before scoring it`);
  const budget = Math.min(30000, Math.max(750, 250 + profile.rtt_ms * 3 + profile.jitter_ms * 4));
  const prediction = new Prediction(() => budget);
  prediction.configure(
    recording.harness === "shell" ? "terminal" : recording.harness === "opencode" ? "opencode2" : recording.harness,
    "evaluation",
    true,
  );
  prediction.receive(recording.initial, 0);
  const events: Event[] = [];
  const starts: number[] = [];
  let last = 0;
  const truth = recording.steps.map(step => trace.observe(step.final.surface, recording.harness));
  const samples: Sample[] = [];
  for (const [index, step] of recording.steps.entries()) {
    const at = 10 + index * profile.interval_ms;
    starts.push(at);
    events.push({ kind: "input", at, step: index });
    if ("input" in step.action) {
      events.push({ kind: "receipt", at: at + profile.rtt_ms, step: index });
      events.push({ kind: "ack", at: at + profile.rtt_ms + settle_ms, step: index });
    }
    for (const [frameIndex, frame] of step.frames.entries()) {
      const jitter = (profile.jitter_ms * ((Math.imul(index + 1, 1103515245) + frameIndex * 12345) >>> 0)) / 2 ** 32;
      last = Math.max(last, at + profile.rtt_ms + frame.after_ms + jitter);
      events.push({ kind: "frame", at: last, step: index, view: frame.view });
    }
  }
  const end = Math.max(last, starts.at(-1) ?? 0) + Math.max(3000, profile.rtt_ms * 4 + 1000);
  // The viewer polls prediction expiry while waiting for output too.
  for (let at = 10; at <= end; at += 16) events.push({ kind: "tick", at, step: -1 });
  events.sort((a, b) => a.at - b.at || (a.kind === "input" ? -1 : b.kind === "input" ? 1 : 0));
  let remote = recording.initial;
  let current = -1;
  let wasCorrect = false;
  let rewinds = 0;
  let wrongMs = 0;
  let previewMs = 0;
  let previousAt = 0;
  let previousPreview = false;
  let previousWrong = false;
  let finalCorrect = false;
  let acknowledged = 0n;
  const sequences: number[] = [];
  const failures: { at_ms: number; step: number; name: string; expected: unknown; shown: unknown }[] = [];
  const compared = (view: View["surface"], index: number) => {
    const shown = trace.observe(view, recording.harness),
      expected = truth[index];
    return {
      correct: shown.signature === expected.signature,
      cursor: JSON.stringify(shown.cursor) === JSON.stringify(expected.cursor),
      screen: JSON.stringify(shown.lines) === JSON.stringify(expected.lines),
      shown,
      expected,
    };
  };
  for (const event of events) {
    if (previousPreview) previewMs += event.at - previousAt;
    if (previousWrong) wrongMs += event.at - previousAt;
    previousAt = event.at;
    let compute = 0;
    if (event.kind === "input") {
      current = event.step;
      wasCorrect = false;
      const action = recording.steps[current].action;
      const start = performance.now();
      if ("input" in action) prediction.input(action.input, event.at);
      else prediction.reset(); // Geometry changes invalidate the viewer's projection.
      sequences[current] = prediction.sequence;
      compute = performance.now() - start;
    } else if (event.kind === "frame") {
      remote = { ...event.view, input_ack: { epoch: "eval", sequence: acknowledged } };
      prediction.receive(remote, event.at);
    } else if (event.kind === "receipt") {
      prediction.delivered(sequences[event.step], { epoch: "eval", sequence: BigInt(event.step + 1) }, event.at);
    } else if (event.kind === "ack") {
      acknowledged = BigInt(event.step + 1);
      remote = { ...remote, input_ack: { epoch: "eval", sequence: acknowledged } };
      prediction.receive(remote, event.at);
    }
    if (current < 0) continue;
    const preview = prediction.surface(event.at);
    const result = compared(preview ?? remote.surface, current);
    const baseline = compared(remote.surface, current).correct;
    if (event.kind === "input") {
      samples.push({
        step: current,
        name: recording.steps[current].action.name,
        preview: preview !== null,
        correct: result.correct,
        cursor_correct: result.cursor,
        screen_correct: result.screen,
        compute_ms: compute,
        visible_ms: null,
        baseline_ms: null,
      });
      if (preview && !result.correct && failures.length < 30)
        failures.push({
          at_ms: event.at,
          step: current,
          name: recording.steps[current].action.name,
          expected: { cursor: result.expected.cursor, region: result.expected.region, input: result.expected.input },
          shown: { cursor: result.shown.cursor, region: result.shown.region, input: result.shown.input },
        });
    }
    const sample = samples[current];
    if (result.correct && sample.visible_ms === null) sample.visible_ms = event.at - starts[current];
    if (baseline && sample.baseline_ms === null) sample.baseline_ms = event.at - starts[current];
    if (wasCorrect && !result.correct) rewinds++;
    wasCorrect = result.correct;
    previousPreview = preview !== null;
    previousWrong = preview !== null && !result.correct;
    finalCorrect = result.correct;
  }
  const previews = samples.filter(sample => sample.preview);
  const appDraw = recording.steps.flatMap((step, index) => {
    const previous = index ? truth[index - 1] : trace.observe(recording.initial.surface, recording.harness);
    if (previous.signature === truth[index].signature) return [];
    const frame = step.frames.find(
      frame => trace.observe(frame.view.surface, recording.harness).signature === truth[index].signature,
    );
    return frame ? [frame.after_ms] : [];
  });
  const final = recording.steps.at(-1)?.final ?? recording.initial;
  // Deliver the authoritative final snapshot, including no-output edits, and drain.
  prediction.receive(final, end + 1);
  const resyncConverged =
    trace.observe(prediction.surface(end + 1) ?? final.surface, recording.harness).signature ===
    trace.observe(final.surface, recording.harness).signature;
  return {
    harness: recording.harness,
    version: recording.version,
    seed: recording.seed,
    profile,
    prediction_budget_ms: budget,
    actions: samples.length,
    unsettled: recording.steps.filter(step => !step.quiet).length,
    previews: previews.length,
    correct_previews: previews.filter(sample => sample.correct).length,
    correct_cursor_previews: previews.filter(sample => sample.cursor_correct).length,
    correct_screen_previews: previews.filter(sample => sample.screen_correct).length,
    coverage: previews.length / Math.max(1, samples.length),
    precision: previews.length ? previews.filter(sample => sample.correct).length / previews.length : null,
    rewinds,
    wrong_preview_ms: wrongMs,
    preview_ms: previewMs,
    converged: finalCorrect,
    resync_converged: resyncConverged,
    local_compute_ms: distribution(samples.map(sample => sample.compute_ms)),
    app_draw_ms: distribution(appDraw),
    visible_ms: distribution(samples.flatMap(sample => (sample.visible_ms === null ? [] : [sample.visible_ms]))),
    baseline_ms: distribution(samples.flatMap(sample => (sample.baseline_ms === null ? [] : [sample.baseline_ms]))),
    superseded_before_visible: samples.filter(sample => sample.visible_ms === null).length,
    baseline_superseded: samples.filter(sample => sample.baseline_ms === null).length,
    samples,
    failures,
  };
}
