import { expect, test } from "bun:test";
import { configureScrollback, Terminal } from "./terminal";
import { default_scrollback_bytes } from "../settings";
import { Screen } from "../persist/checkpoint";

const fixtures = [
  { name: "empty", text: "" },
  { name: "Unicode and styles", text: "\x1b[1;38;2;80;120;200mwide 界 👩‍💻 é\x1b[0m\r\nnext" },
  { name: "links", text: "\x1b]8;id=one;https://example.com/界\x1b\\linked\x1b]8;;\x1b\\ plain" },
  { name: "alternate screen and input modes", text: "primary\r\nhistory\x1b[?1049h\x1b[?2004h\x1b[?1000hALTERNATE" },
  {
    name: "scrolling history",
    text: Array.from({ length: 512 }, (_, i) => `line ${i} ${"x".repeat(120)}\r\n`).join(""),
  },
];

test.each(fixtures)("a recovery snapshot replays without input modes: $name", ({ text }) => {
  const source = new Terminal(132, 47),
    restored = new Terminal(132, 47);
  try {
    source.feed(text);
    for (const resize of [false, true]) {
      if (resize) source.resize(80, 24);
      const owned = source.snapshot(),
        expected = Buffer.from(owned),
        encoded = source.snapshotBase64();
      expect(encoded).toBe(expected.toString("base64"));
      expect(Screen.capture(source, false).data).toBe(encoded);
      // A second capture frees its own native storage, never a returned Buffer's.
      expect(source.snapshot()).toEqual(expected);
      expect(owned).toEqual(expected);
      restored.feed(owned);
      expect(restored.native({ op: "info" }).active_screen).toBe("primary");
      expect(restored.bracketed_paste).toBe(false);
    }
  } finally {
    source.destroy();
    restored.destroy();
  }
});

test("snapshot buffers survive feeds, later captures and destruction", () => {
  const source = new Terminal(80, 24);
  source.feed("first 界");
  const first = source.snapshot(),
    expected = Buffer.from(first);
  source.feed("\rsecond");
  expect(source.snapshot()).not.toEqual(first);
  source.destroy();
  expect(first).toEqual(expected);
  expect(() => source.snapshot()).toThrow("TerminalClosed");
  expect(() => source.snapshotBase64()).toThrow("TerminalClosed");
  expect(() => source.compressIdle()).toThrow("TerminalClosed");
});

test("large scrollback stays searchable while recovery and live snapshots cap at 50 KB", () => {
  const source = new Terminal(80, 24),
    replayed = new Terminal(80, 24),
    liveReplayed = new Terminal(80, 24);
  try {
    const lines = Array.from({ length: 2000 }, (_, i) => `LINE_${String(i).padStart(4, "0")} ${"x".repeat(60)}\r\n`);
    source.feed(lines.join(""));
    expect(source.search("LINE_0000").offset).not.toBeNull();
    const saved = source.snapshot(),
      live = source.liveSnapshot();
    expect(saved.length).toBeLessThanOrEqual(50 * 1024);
    expect(live.length).toBeLessThanOrEqual(50 * 1024);
    replayed.feed(saved);
    expect(replayed.search("LINE_1999").offset).not.toBeNull();
    expect(replayed.search("LINE_0000").offset).toBeNull();
    liveReplayed.feed(live);
    expect(liveReplayed.search("LINE_1999").offset).not.toBeNull();
    expect(liveReplayed.search("LINE_0000").offset).toBeNull();
    expect(typeof source.compressIdle()).toBe("boolean");
  } finally {
    source.destroy();
    replayed.destroy();
    liveReplayed.destroy();
  }
});

test("idle compression skips paused live terminals but still runs on stopped ones", async () => {
  const terminal = new Terminal(80, 24);
  try {
    const lines = Array.from({ length: 2500 }, (_, i) => `STOP_${String(i).padStart(4, "0")} ${"y".repeat(60)}\r\n`);
    terminal.feed(lines.join(""));
    // First call observes the activity and arms the 250 ms idle delay.
    expect(terminal.compressIdle()).toBe(false);
    await Bun.sleep(260);
    terminal.pause();
    expect(terminal.compressIdle()).toBe(false);
    terminal.stop();
    expect(terminal.compressIdle()).toBe(true);
    let steps = 0;
    while (terminal.compressIdle()) expect(++steps).toBeLessThan(256);
    expect(terminal.search("STOP_0000").offset).not.toBeNull();
  } finally {
    terminal.destroy();
  }
});

test("configureScrollback and setScrollback control scrollback retention", () => {
  configureScrollback(0);
  const disabled = new Terminal(40, 4);
  const dynamic = new Terminal(40, 4);
  try {
    disabled.feed("GONE\r\n1\r\n2\r\n3\r\n4\r\n5\r\n");
    expect(disabled.search("GONE").offset).toBeNull();

    dynamic.setScrollback(null);
    dynamic.feed("KEPT\r\n1\r\n2\r\n3\r\n4\r\n5\r\n");
    expect(dynamic.search("KEPT").offset).not.toBeNull();
    dynamic.setScrollback(0);
    expect(dynamic.search("KEPT").offset).toBeNull();
  } finally {
    configureScrollback(default_scrollback_bytes);
    disabled.destroy();
    dynamic.destroy();
  }
  expect(() => dynamic.setScrollback(0)).toThrow("TerminalClosed");
});
