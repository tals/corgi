import { expect, test } from "bun:test";
import { actions, observe, type Recording } from "./prediction_eval/trace";
import { replay } from "./prediction_eval/replay";
import type { View } from "../src/pane/surface";

function view(value = "", revision = 1n): View {
  return {
    surface: {
      pane: 1,
      cols: 40,
      rows: 8,
      lines: ["header", "", `› ${value}`, "", "  gpt-5.4", "", "", ""].map(line => line.padEnd(40)),
      cursor: { x: 2 + value.length, y: 2 },
      cursor_style: "default",
    },
    stamp: { identity: 1n, revision, offset: null },
    bottom: 0,
    offset: 0,
    modes: {
      bracketed_paste: true,
      cursor_keys: false,
      keypad_keys: false,
      backarrow: false,
      numlock: true,
      alt_escape: true,
      modify_other: false,
      kitty: 0,
      mouse_event: "none",
      mouse_format: "sgr",
      paste_events: false,
    },
  };
}
function recording(values = ["a", "ab"]): Recording {
  return {
    format: 1,
    harness: "codex",
    version: "test",
    commit: "test",
    seed: 1,
    initial: view(),
    steps: values.map((value, index) => ({
      action: { name: "type", input: "ab"[index] },
      frames: [{ after_ms: 10, view: view(value, BigInt(index + 2)) }],
      final: view(value, BigInt(index + 2)),
      settled_ms: 900,
      quiet: true,
    })),
  };
}

test("seeded traces reproduce controls, edge movement, wraps and resizing", () => {
  expect(actions(17, 30, "codex")).toEqual(actions(17, 30, "codex"));
  expect(actions(17, 30, "codex")).not.toEqual(actions(43, 30, "codex"));
  expect(actions(17, 30, "codex").some(action => "cols" in action)).toBe(true);
  for (const input of ["\x15", "\x01", "\x05", "\x7f", "\x1b[3~", "\x1b[A", "\x1b[B", "\n"])
    expect(actions(17, 0, "codex").some(action => "input" in action && action.input === input)).toBe(true);
});
test("the oracle bounds an empty first line and ignores multiple Codex footer rows", () => {
  const surface = view().surface;
  surface.lines = ["header", "", "› ", "  second", "", "  gpt-5.4", "  ? for shortcuts", ""];
  surface.cursor = { x: 8, y: 3 };
  expect(observe(surface, "codex").input).toEqual(["›", "  second"]);
});
test("the oracle reads Claude's software caret without using the predictor", () => {
  const surface = view().surface;
  const ink = "\x1b[0;38;2;200;200;200;48;2;0;0;0m";
  const inverse = "\x1b[0;38;2;0;0;0;48;2;200;200;200m";
  surface.lines = ["", "─".repeat(40), ink + "❯ a" + inverse + " " + ink + " ", "─".repeat(40)];
  surface.cursor = null;
  expect(observe(surface, "claude").cursor).toEqual({ x: 3, y: 2 });
});
test("the oracle locates Pi's painted caret and OpenCode's bordered input region", () => {
  const ink = "\x1b[0;38;2;255;255;255;48;2;0;0;0m";
  const inverse = "\x1b[0;38;2;0;0;0;48;2;255;255;255m";
  const pi = view().surface;
  pi.lines = ["", "─".repeat(40), inverse + " " + ink + " ".repeat(39), "─".repeat(40), "~/proj", "0.0%"];
  pi.cursor = null;
  const piObs = observe(pi, "pi");
  expect(piObs.region).toEqual({ top: 2, end: 3 });
  expect(piObs.cursor).toEqual({ x: 0, y: 2 });

  const oc = view().surface;
  oc.lines = ["", "  ┃", "  ┃  hello", "  ┃", "  ┃  Build", "  ╹" + "▀".repeat(35), "  hint", ""];
  oc.cursor = { x: 10, y: 2 };
  const ocObs = observe(oc, "opencode");
  expect(ocObs.region).toEqual({ top: 2, end: 3 });
  expect(ocObs.input).toEqual(["  ┃  hello"]);
});
test("latency uses real draw timing plus RTT, excluding the quiet capture wait", () => {
  for (const rtt of [0, 200, 500, 1000]) {
    const report = replay(recording(), { rtt_ms: rtt, interval_ms: 2000, jitter_ms: 0 });
    expect(report.samples.map(sample => sample.baseline_ms)).toEqual([rtt + 10, rtt + 10]);
    expect(report.samples.map(sample => sample.visible_ms)).toEqual([0, 0]);
    expect(report.precision).toBe(1);
    expect(report.converged).toBe(true);
  }
});
test("older frames do not rewind a correct preview and superseded baseline states stay censored", () => {
  const report = replay(recording(), { rtt_ms: 1000, interval_ms: 75, jitter_ms: 0 });
  expect(report.rewinds).toBe(0);
  expect(report.samples[0].baseline_ms).toBeNull();
  expect(report.baseline_superseded).toBe(1);
  expect(report.converged).toBe(true);
});
test("real screen disagreement is counted as wrong even when the predictor likes its own edit", () => {
  const report = replay(recording(["z"]), { rtt_ms: 1000, interval_ms: 75, jitter_ms: 0 });
  expect(report.previews).toBe(1);
  expect(report.precision).toBe(0);
  expect(report.failures[0].step).toBe(0);
  expect(report.wrong_preview_ms).toBe(1010);
  expect(report.samples[0].visible_ms).toBe(1010);
  expect(report.converged).toBe(true);
});
test("an unsettled native reference cannot silently grade predictions", () => {
  const input = recording();
  input.steps[0].quiet = false;
  expect(() => replay(input, { rtt_ms: 100, interval_ms: 75, jitter_ms: 0 })).toThrow("Unsettled oracle at step 0");
});
