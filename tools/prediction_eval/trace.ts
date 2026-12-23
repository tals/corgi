import type { View, Surface } from "../../src/pane/surface";

export type Harness = "claude" | "codex" | "pi" | "opencode" | "shell";
export type Action = { name: string; input: string } | { name: string; cols: number; rows: number };
export interface Frame {
  after_ms: number;
  view: View;
}
export interface Step {
  action: Action;
  frames: Frame[];
  final: View;
  settled_ms: number;
  quiet: boolean;
}
export interface Recording {
  format: 1;
  harness: Harness;
  version: string;
  commit: string;
  seed: number;
  initial: View;
  steps: Step[];
}

/** Screen observations only. No draft reconstruction, editing, or predicted wrapping. */
export function observe(surface: Surface, harness: Harness) {
  const lines = surface.lines.map(line => Bun.stripANSI(line).trimEnd());
  let cursor = surface.cursor;
  let top = -1;
  let end = -1;
  if (harness === "claude") {
    top = lines.findLastIndex(line => line.startsWith("❯"));
    if (top >= 0) {
      end = lines.findIndex((line, row) => row > top && /^─{10,}$/.test(line.trim()));
      // Ghostty resolves Claude's inverse-video caret to swapped foreground/background.
      if (!cursor && end > top) {
        const base = /^\x1b\[0;38;2;(\d+;\d+;\d+);48;2;(\d+;\d+;\d+)m/.exec(surface.lines[top]);
        const carets: { x: number; y: number }[] = [];
        for (let y = top; base && y < end; y++)
          for (const run of surface.lines[y].matchAll(/\x1b\[0;38;2;(\d+;\d+;\d+);48;2;(\d+;\d+;\d+)m([^\x1b]*)/g))
            if (run[1] === base[2] && run[2] === base[1] && /^[\x20-\x7e]$/.test(run[3]))
              carets.push({ x: Bun.stringWidth(Bun.stripANSI(surface.lines[y].slice(0, run.index))), y });
        if (carets.length === 1) cursor = carets[0];
      }
    }
  } else if (harness === "codex") {
    top = lines.findLastIndex(line => /^›(?: |$)/.test(line));
    if (top >= 0) {
      const footer = lines.findIndex(
        (line, row) =>
          row > top + 1 && !lines[row - 1].trim() && /shortcuts|context left|tab to queue|GPT-|gpt-/.test(line),
      );
      if (footer >= 0) end = footer - 1;
    }
  } else if (harness === "pi") {
    end = lines.findLastIndex(line => /^─{10,}$/.test(line.trim()));
    if (end >= 2) {
      const rule = lines.slice(0, end).findLastIndex(line => /^─{10,}$/.test(line.trim()));
      if (rule >= 0) top = rule + 1;
    }
    if (!cursor && top >= 0 && end > top) {
      let fg = "",
        bg = "",
        best = 0;
      for (let y = top; y < end; y++) {
        for (const run of surface.lines[y].matchAll(/\x1b\[0;38;2;(\d+;\d+;\d+);48;2;(\d+;\d+;\d+)m([^\x1b]*)/g)) {
          if (run[1] !== run[2] && run[3].length > best) {
            best = run[3].length;
            [fg, bg] = [run[1], run[2]];
          }
        }
      }
      const carets: { x: number; y: number }[] = [];
      for (let y = top; best >= 2 && y < end; y++)
        for (const run of surface.lines[y].matchAll(/\x1b\[0;38;2;(\d+;\d+;\d+);48;2;(\d+;\d+;\d+)m([^\x1b]*)/g))
          if (run[1] === bg && run[2] === fg && /^[\x20-\x7e]$/.test(run[3]))
            carets.push({ x: Bun.stringWidth(Bun.stripANSI(surface.lines[y].slice(0, run.index))), y });
      if (carets.length === 1) cursor = carets[0];
    }
  } else if (harness === "opencode") {
    const bot = lines.findLastIndex(line => /^\s*╹▀{10,}/.test(line));
    if (bot >= 4) {
      const barCol = lines[bot].indexOf("╹");
      if (lines[bot - 1]?.[barCol] === "┃" && lines[bot - 2]?.[barCol] === "┃") {
        end = bot - 2;
        let padRow = end - 1;
        while (padRow > 0 && lines[padRow - 1]?.[barCol] === "┃") padRow--;
        if (lines[padRow]?.[barCol] === "┃") top = padRow + 1;
      }
    }
  }
  const region =
    harness === "shell"
      ? { top: cursor?.y ?? 0, end: (cursor?.y ?? 0) + 1 }
      : top >= 0 && end > top
        ? { top, end }
        : null;
  const input = region ? lines.slice(region.top, region.end) : null;
  return {
    cols: surface.cols,
    rows: surface.rows,
    cursor,
    region,
    input,
    lines,
    signature: JSON.stringify([surface.cols, surface.rows, cursor, region, input ?? lines]),
  };
}

/** Fixed regressions precede seeded edits; every seed gets the same hard cases. */
export function actions(seed: number, count: number, harness: Harness): Action[] {
  let state = seed >>> 0;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
  const key = (name: string, input: string): Action => ({ name, input });
  const chars = (value: string) => [...value].map(c => key(`type ${c}`, c));
  const keys = [
    key("left", "\x1b[D"),
    key("right", "\x1b[C"),
    key("up", "\x1b[A"),
    key("down", "\x1b[B"),
    key("backspace", "\x7f"),
    key("delete", "\x1b[3~"),
    key("ctrl+a", "\x01"),
    key("ctrl+e", "\x05"),
    key("ctrl+u", "\x15"),
    key("ctrl+k", "\x0b"),
    key("ctrl+w", "\x17"),
  ];
  const result: Action[] = [
    ...chars("alpha bravo"),
    key("left", "\x1b[D"),
    key("backspace", "\x7f"),
    key("delete", "\x1b[3~"),
    key("ctrl+e", "\x05"),
    key("ctrl+j", "\n"),
    ...chars("  second line"),
    key("up", "\x1b[A"),
    key("up at edge", "\x1b[A"),
    key("down", "\x1b[B"),
    key("down at edge", "\x1b[B"),
    key("ctrl+u", "\x15"),
    ...chars("tail"),
    key("ctrl+a", "\x01"),
    key("backspace join", "\x7f"),
    key("ctrl+e", "\x05"),
    ...chars(" words that wrap across the bounded input field with indentation"),
    { name: "narrow", cols: 32, rows: 28 },
    key("ctrl+u after wrap", "\x15"),
    ...chars("recovered"),
    { name: "wide", cols: 60, rows: 32 },
  ];
  let extraResizes = 0;
  for (let i = 0; i < count; i++) {
    const choice = random();
    if (choice < 0.49) result.push(key("type", "abc def ghij"[Math.floor(random() * 12)]));
    else if (choice < 0.93) result.push(keys[Math.floor(random() * keys.length)]);
    else if (choice < 0.99) result.push(key("ctrl+j", "\n"));
    else if (extraResizes < 1 && i >= 25) {
      extraResizes++;
      result.push({ name: "resize", cols: 38, rows: 32 });
    } else {
      result.push(key("type", "abc def ghij"[Math.floor(random() * 12)]));
    }
  }
  // A controlled recovery tail makes persistent disablement visible.
  if (harness !== "shell") result.push(key("reset", "\x03"));
  else result.push(key("ctrl+u", "\x15"));
  result.push(...chars("recovery tail"));
  result.push(key("submit", "\r"));
  result.push(...chars("after return"));
  return result;
}
