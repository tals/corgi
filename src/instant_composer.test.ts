import { expect, test } from "bun:test";
import * as composer from "./instant_composer";
import type { Surface } from "./pane/surface";

const gray = "\x1b[0;38;2;153;153;153;48;2;40;44;52m",
  white = "\x1b[0;38;2;255;255;255;48;2;40;44;52m";

function surface(lines: string[], cursor: Surface["cursor"], cols = 40): Surface {
  return { pane: 1, cols, rows: lines.length, lines, cursor, cursor_style: "default" };
}
const row = (text: string, cols = 40) => white + text.padEnd(cols) + "\x1b[0m";
const rule = "─".repeat(40);

test("a draft takes the color of the text, not of the prompt before it", () => {
  const shape = composer.inspect(
    surface([row(""), row(rule), gray + "❯ " + white + "hi".padEnd(38) + "\x1b[0m", row(rule), row("  footer")], {
      x: 4,
      y: 2,
    }),
    "claude",
  )!;
  const projected = composer.project(shape, { text: "hi there", cursor: 8 })!;
  expect(projected.lines[2]).toStartWith(gray + "❯ " + white + "\x1b[22mhi there");
});

test("an empty box's painted caret doesn't color the draft", () => {
  const caret = "\x1b[0;38;2;40;44;52;48;2;255;255;255m";
  const shape = composer.inspect(
    surface(
      [row(""), row(rule), white + "❯ " + caret + " " + white + " ".repeat(37) + "\x1b[0m", row(rule), row("  x")],
      null,
    ),
    "claude",
  )!;
  expect(shape.cursor).toEqual({ x: 0, y: 0 });
  const projected = composer.project(shape, { text: "a", cursor: 1 })!;
  expect(projected.lines[2]).toContain(white + "\x1b[22ma");
  expect(projected.lines[2]).not.toContain(caret);
});

test("Claude's box at the top of the screen isn't projected past it", () => {
  const shape = composer.inspect(
    surface([row(rule), row("❯ aaa"), row("  bbb"), row(rule), row("  footer")], { x: 5, y: 2 }),
    "claude",
  )!;
  expect(shape.top).toBe(1);
  expect(composer.project(shape, { text: "aaa", cursor: 3 })).toBeNull();
});

/** Codex's box with its footer at the bottom of the screen, under `above`. */
function codex(above: string[], draft: string[]): Surface {
  const lines = [...above, "", ...draft.map((line, i) => (i ? "  " : "› ") + line), "", "  GPT-6 xhigh · ~/x", ""];
  const y = above.length + draft.length;
  return surface(
    lines.map(line => row(line)),
    { x: 2 + draft.at(-1)!.length, y },
  );
}
const plain = (s: Surface) => s.lines.map(line => Bun.stripANSI(line).trimEnd());

test("Codex pinned to the bottom scrolls a full transcript as its box grows and shrinks", () => {
  const transcript = ["  t1", "  t2", "  t3", "  t4", "  t5", "  t6"];
  const one = composer.inspect(codex(transcript, ["aaa"]), "codex")!;
  const grown = composer.project(one, { text: "aaa\nb", cursor: 5 })!;
  expect(plain(grown)).toEqual(plain(codex(transcript.slice(1), ["aaa", "b"])));
  const two = composer.inspect(codex(transcript.slice(1), ["aaa", "b"]), "codex")!;
  const shrunk = composer.project(two, { text: "aaa", cursor: 3 })!;
  // The transcript row that scrolls back in isn't on this screen.
  expect(plain(shrunk)).toEqual(plain(codex(["", ...transcript.slice(1)], ["aaa"])));
});

test("Codex pinned to the bottom grows into the blank rows under a short transcript", () => {
  const above = ["  header", "", "", "", "", ""];
  const one = composer.inspect(codex(above, ["aaa"]), "codex")!;
  const grown = composer.project(one, { text: "aaa\nb", cursor: 5 })!;
  expect(plain(grown)).toEqual(plain(codex(above.slice(0, -1), ["aaa", "b"])));
  const two = composer.inspect(codex(above.slice(0, -1), ["aaa", "b"]), "codex")!;
  expect(plain(composer.project(two, { text: "aaa", cursor: 3 })!)).toEqual(plain(codex(above, ["aaa"])));
});

test("seed preserves trailing spaces on single-line and multiline drafts", () => {
  const single = composer.inspect(
    surface([row(""), row("› hello   "), row(""), row("  GPT-6"), row("")], { x: 9, y: 1 }),
    "codex",
  )!;
  expect(composer.seed(single)).toEqual({ text: "hello  ", cursor: 7 });

  const multi = composer.inspect(
    surface([row(""), row("› first"), row("   "), row(""), row("  GPT-6"), row("")], { x: 3, y: 2 }),
    "codex",
  )!;
  expect(composer.seed(multi)).toEqual({ text: "first\n ", cursor: 7 });
});

test("Claude wrapping and logical-line edits handle overflowing spaces and trailing newlines", () => {
  // An overflowing space after a full row reduces the next row's wrap budget by 1.
  const wrapped = composer.wrap(
    { text: "alpha bratailline words that wrap across the bounded reco", cursor: 57 },
    28,
    "claude",
  );
  expect(wrapped.lines).toEqual(["alpha bratailline words that", "wrap across the bounded", "reco"]);
  expect(wrapped.cursor).toEqual({ x: 4, y: 2 });

  // A trailing space overflowing a full row hangs at the start of the following row.
  const full = "a".repeat(28) + " ";
  expect(composer.wrap({ text: full, cursor: 29 }, 28, "claude").cursor).toEqual({ x: 0, y: 1 });
  expect(composer.wrap({ text: full, cursor: 28 }, 28, "claude").cursor).toEqual({ x: 0, y: 1 });

  // Ctrl+E reaches the logical paragraph end across soft wraps; Ctrl+K on a trailing empty line is a no-op;
  // Ctrl+U on an overflowing-space soft-wrap continuation clears the wrapped row.
  const soft = { text: "alpha bravo charlie delta echo", cursor: 1 };
  expect(composer.edit(soft, "\x05", true, { width: 15, provider: "claude" })).toEqual({
    text: soft.text,
    cursor: soft.text.length,
  });
  const trailing = { text: "first\n", cursor: 6 };
  expect(composer.edit(trailing, "\x0b", true, { width: 20, provider: "claude" })).toEqual(trailing);
  expect(composer.edit({ text: full, cursor: 29 }, "\x15", true, { width: 28, provider: "claude" })).toEqual({
    text: "",
    cursor: 0,
  });

  // Codex Ctrl+A / Ctrl+E at a line edge step one line at a time rather than jumping across the whole draft.
  const fourLines = "c\nc\nei\n";
  expect(composer.edit({ text: fourLines, cursor: 3 }, "\x05", true, { width: 40, provider: "codex" })).toEqual({
    text: fourLines,
    cursor: 6,
  });
  expect(composer.edit({ text: "c\nc\n", cursor: 4 }, "\x01", true, { width: 40, provider: "codex" })).toEqual({
    text: "c\nc\n",
    cursor: 2,
  });
});

test("Pi composer detects painted caret at col 0, grows upward, and wraps at cols - 1", () => {
  const inverse = "\x1b[0;38;2;40;44;52;48;2;255;255;255m";
  const piRule = "\x1b[0;38;2;108;108;108;48;2;0;0;0m" + "─".repeat(40) + "\x1b[0m";
  const emptyRow = inverse + " " + white + " ".repeat(39) + "\x1b[0m";
  const s = surface([row(""), row(""), piRule, emptyRow, piRule, row("~/proj"), row("0.0%  model")], null, 40);
  const shape = composer.inspect(s, "pi")!;
  expect(shape).not.toBeNull();
  expect(shape.left).toBe(0);
  expect(shape.width).toBe(39);
  expect(shape.cursor).toEqual({ x: 0, y: 0 });
  expect(composer.seed(shape)).toEqual({ text: "", cursor: 0 });

  const grown = composer.project(shape, { text: "hello\nworld", cursor: 11 })!;
  expect(grown.cursor).toEqual({ x: 5, y: 3 });
  expect(plain(grown).slice(1, 5)).toEqual(["─".repeat(40), "hello", "world", "─".repeat(40)]);

  // Pi Ctrl+W at column 0 right after a newline deletes only that newline.
  expect(composer.edit({ text: "edb\nbfg", cursor: 4 }, "\x17", true, shape)).toEqual({ text: "edbbfg", cursor: 3 });
});

test("OpenCode composer derives box geometry, recognizes placeholder, and shifts centered vs anchored boxes", () => {
  const bg = "\x1b[0;38;2;255;255;255;48;2;8;8;8m";
  const bar = "\x1b[0;38;2;118;153;254;48;2;8;8;8m";
  const boxInk = "\x1b[0;38;2;255;255;255;48;2;32;32;32m";
  const muted = "\x1b[0;38;2;128;128;128;48;2;32;32;32m";
  const ocRow = (content: string, cols = 60, mutedText = false) =>
    bg +
    "  " +
    bar +
    "┃" +
    boxInk +
    "  " +
    (mutedText ? muted + content + boxInk + " ".repeat(53 - content.length) : content.padEnd(53)) +
    bg +
    "  \x1b[0m";
  const ocBot = bg + "  " + bar + "╹" + "\x1b[0;38;2;32;32;32;48;2;8;8;8m" + "▀".repeat(55) + bg + "  \x1b[0m";
  const blank = bg + " ".repeat(60) + "\x1b[0m";
  const lines = [
    ...Array.from({ length: 10 }, () => blank),
    bg + "           LOGO".padEnd(60) + "\x1b[0m",
    ...Array.from({ length: 6 }, () => blank),
    ocRow(""),
    ocRow('Ask anything… "Fix a TODO"', 60, true),
    ocRow(""),
    ocRow("Build · Claude Sonnet 4.6"),
    ocBot,
    bg + "  hint".padEnd(60) + "\x1b[0m",
    ...Array.from({ length: 9 }, () => blank),
  ];
  const shape = composer.inspect(surface(lines, { x: 5, y: 18 }, 60), "opencode2")!;
  expect(shape).not.toBeNull();
  expect(shape.left).toBe(5);
  expect(shape.width).toBe(51);
  expect(shape.lines).toEqual([""]);
  expect(shape.box?.anchor).toBe("center");

  // Centered growth by 1 line when free=19 keeps top at 18 and shifts footer down to 22.
  const two = composer.project(shape, { text: "alpha\nbeta", cursor: 10 })!;
  expect(two.cursor).toEqual({ x: 9, y: 19 });
  expect(composer.inspect(two, "opencode2")!.lines).toEqual(["alpha", "beta"]);

  // OpenCode Ctrl+W consumes a preceding hard newline when erasing the first word on a line,
  // and Ctrl+A / Ctrl+E at a line edge step across the adjacent newline.
  expect(composer.edit({ text: "abc\ndef", cursor: 7 }, "\x17", true, shape)).toEqual({ text: "abc", cursor: 3 });
  expect(composer.edit({ text: "abc \ndef ", cursor: 9 }, "\x17", true, shape)).toEqual({ text: "abc ", cursor: 4 });
  expect(composer.edit({ text: "abc\n def", cursor: 8 }, "\x17", true, shape)).toEqual({ text: "abc\n ", cursor: 5 });
  expect(composer.edit({ text: "abc\n", cursor: 4 }, "\x17", true, shape)).toEqual({ text: "abc", cursor: 3 });
  expect(composer.edit({ text: "abc\n\ndef", cursor: 8 }, "\x17", true, shape)).toEqual({ text: "abc\n", cursor: 4 });
  expect(composer.edit({ text: "ab\ncd\nef", cursor: 5 }, "\x05", true, shape)).toEqual({
    text: "ab\ncd\nef",
    cursor: 6,
  });
  expect(composer.edit({ text: "ab\ncd\nef", cursor: 6 }, "\x01", true, shape)).toEqual({
    text: "ab\ncd\nef",
    cursor: 5,
  });
});
