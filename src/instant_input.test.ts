import { expect, spyOn, test } from "bun:test";
import { Prediction, flight_timeout_ms, timeout_ms } from "./instant_input";
import * as composer from "./instant_composer";
import type { Provider } from "./providers";
import type { Surface, View } from "./pane/surface";
import { Terminal as Mirror } from "./mirror";
import { Terminal } from "./pane/terminal";
import { transport } from "./fixtures/transport";
import * as palette from "./palette";

interface Fixture {
  provider: Provider;
  version: string;
  cases: { input: string; draft: string; surface: Surface }[];
}
const fixtures: Fixture[] = await Promise.all(
  ["codex", "claude"].map(p => Bun.file(new URL(`./fixtures/instant-${p}.json`, import.meta.url)).json()),
);
function view(surface: Surface, revision = 1n): View {
  return {
    surface,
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
function setup(provider: Provider = "codex") {
  const fixture = fixtures.find(f => f.provider === provider)!;
  const prediction = new Prediction();
  prediction.configure(provider, "session-1");
  prediction.receive(view(fixture.cases[0].surface), 0);
  prediction.input("e", 10);
  expect(prediction.surface(10)).not.toBeNull();
  prediction.receive(view(fixture.cases[1].surface, 2n), 100);
  return { prediction, fixture, shape: composer.inspect(fixture.cases[1].surface, provider)! };
}

for (const fixture of fixtures) {
  test(`${fixture.provider} ${fixture.version}: wrapping and backspace agree with captured native screens`, () => {
    for (const frame of fixture.cases) {
      if (!frame.draft) continue; // Empty input displays the app's placeholder.
      const shape = composer.inspect(frame.surface, fixture.provider);
      expect(shape, frame.draft).not.toBeNull();
      expect(composer.matches(shape!, { text: frame.draft, cursor: frame.draft.length }), frame.draft).toBe(true);
    }
  });
  test(`${fixture.provider}: projected word wraps and unwraps agree with native composer geometry`, () => {
    for (let i = 1; i < fixture.cases.length; i++) {
      const previous = fixture.cases[i - 1],
        current = fixture.cases[i];
      if (current.input === "\x15") continue;
      const shape = composer.inspect(previous.surface, fixture.provider)!;
      const surface = composer.project(shape, { text: current.draft, cursor: current.draft.length });
      expect(surface, current.draft).not.toBeNull();
      expect(surface!.cursor, current.draft).toEqual(current.surface.cursor);
      const result = composer.inspect(surface!, fixture.provider)!;
      expect(result.lines, current.draft).toEqual(composer.inspect(current.surface, fixture.provider)!.lines);
      if (previous.draft)
        expect(surface!.lines.map(Bun.stripANSI), current.draft).toEqual(current.surface.lines.map(Bun.stripANSI));
    }
  });
}

for (const provider of ["codex", "claude"] as const) {
  const edits: Fixture & { cases: { input: string; draft: string; cursor: number; surface: Surface }[] } =
    await Bun.file(new URL(`./fixtures/instant-${provider}-edits.json`, import.meta.url)).json();
  test(`${provider}: first character, lateral editing and literal punctuation match captured agent screens`, () => {
    const prediction = new Prediction();
    prediction.configure(provider, "session-1");
    prediction.receive(view(edits.cases[0].surface), 0);
    let previews = 0;
    for (let i = 1; i < edits.cases.length; i++) {
      const previous = edits.cases[i - 1],
        current = edits.cases[i];
      const draft = { text: current.draft, cursor: current.cursor };
      expect(composer.edit({ text: previous.draft, cursor: previous.cursor }, current.input), String(i)).toEqual(draft);
      const shape = composer.inspect(current.surface, provider)!;
      expect(composer.matches(shape, draft), String(i)).toBe(true);
      prediction.input(current.input, i * 300);
      const preview = prediction.surface(i * 300);
      if (preview) {
        previews++;
        expect(preview.cursor, String(i)).toEqual(current.surface.cursor);
        expect(composer.matches(composer.inspect(preview, provider)!, draft), String(i)).toBe(true);
        expect(composer.inspect(preview, provider)!.top, String(i)).toBe(shape.top);
      }
      prediction.receive(view(current.surface, BigInt(i + 1)), i * 300 + 240);
    }
    // Only the popup, indistinguishable cursor positions, no-ops, and Claude's
    // unstyled empty placeholder need remote output in this editing sequence.
    expect(previews).toBeGreaterThan(edits.cases.length - 9);
  });
}

test("enabling on a fresh existing surface predicts the very first key", () => {
  const prediction = new Prediction();
  prediction.configure(null, "session-1");
  prediction.receive(view(fixtures[0].cases[0].surface), 0);
  prediction.configure("codex", "session-1");
  prediction.input("e");
  expect(composer.inspect(prediction.surface()!, "codex")!.lines).toEqual(["he"]);
});
test("agent identity arriving after an idle surface seeds the first edit without another frame", () => {
  const prediction = new Prediction();
  prediction.configure(null, "unclaimed");
  prediction.receive(view(fixtures[0].cases[0].surface));
  prediction.configure("codex", "session-1");
  prediction.input("e");
  expect(prediction.surface()).not.toBeNull();
  expect(composer.inspect(prediction.surface()!, "codex")!.lines).toEqual(["he"]);
  prediction.configure("codex", "session-2");
  expect(prediction.surface()).toBeNull();
  prediction.input("i");
  expect(composer.inspect(prediction.surface()!, "codex")!.lines).toEqual(["hi"]);
});

test("Claude's painted caret enables prediction without leaving a second block behind", () => {
  const { shape } = setup("claude");
  // Current Claude hides DECTCEM and draws inverse video on the character at its caret.
  const colors = /^\x1b\[0;38;2;(\d+;\d+;\d+);48;2;(\d+;\d+;\d+)m/.exec(shape.surface.lines[shape.top])!;
  const normal = colors[0],
    inverse = `\x1b[0;38;2;${colors[2]};48;2;${colors[1]}m`;
  const surface = structuredClone(shape.surface);
  surface.cursor = null;
  surface.lines[shape.top] = normal + "❯ h" + inverse + "e" + normal + " ".repeat(surface.cols - 4) + "\x1b[0m";
  const inspected = composer.inspect(surface, "claude")!;
  expect(inspected.cursor).toEqual({ x: 1, y: 0 });
  expect(composer.seed(inspected)).toEqual({ text: "he", cursor: 1 });
  const prediction = new Prediction();
  prediction.configure("claude");
  prediction.receive(view(surface), 0);
  prediction.input("X", 1);
  const preview = prediction.surface(1)!;
  expect(composer.inspect(preview, "claude")!.lines).toEqual(["hXe"]);
  expect(preview.cursor).toEqual({ x: 4, y: shape.top });
  expect(preview.lines[shape.top]).not.toContain(inverse);
  expect(surface.lines[shape.top]).toContain(inverse); // Authoritative pixels stay untouched.

  // A selection or multiple inverted cells do not identify an insertion point.
  for (const highlight of [inverse + "he" + normal, inverse + "h" + normal + inverse + "e" + normal]) {
    surface.lines[shape.top] = normal + "❯ " + highlight + " ".repeat(surface.cols - 4);
    expect(composer.inspect(surface, "claude")).toBeNull();
  }
});

for (const provider of ["codex", "claude"] as const) {
  test(`${provider}: raw, Kitty and modifyOtherKeys Ctrl+J all insert a draft newline`, () => {
    for (const input of ["\n", "\x1b[106;5u", "\x1b[27;5;106~"]) {
      expect(composer.edit({ text: "ab", cursor: 1 }, input)).toEqual({ text: "a\nb", cursor: 2 });
      expect(composer.edit({ text: "ab", cursor: 1 }, input, false)).toBeNull();
    }
  });
  test(`${provider}: Ctrl+J predicts a newline and keeps accepting edits while old frames arrive`, () => {
    const { prediction, shape } = setup(provider);
    prediction.input("\n", 110);
    prediction.input("x", 120);
    const expected = { text: "he\nx", cursor: 4 };
    expect(composer.matches(composer.inspect(prediction.surface(121)!, provider)!, expected)).toBe(true);
    prediction.receive(view(composer.project(shape, { text: "he\n", cursor: 3 })!, 3n), 200);
    expect(composer.matches(composer.inspect(prediction.surface(201)!, provider)!, expected)).toBe(true);
    prediction.receive(view(composer.project(shape, expected)!, 4n), 300);
    expect(prediction.surface(301)).toBeNull();
    prediction.input("\x7f", 310);
    prediction.input("\x7f", 320);
    expect(composer.inspect(prediction.surface(321)!, provider)!.lines).toEqual(["he"]);
  });
}

test("a completion popup pauses a known wrapped draft and closing it resumes without retraining", () => {
  const { prediction, shape } = setup();
  const text = "hello there this is a test of wrapping some words ";
  prediction.input(text.slice(2), 110);
  prediction.receive(view(composer.project(shape, { text, cursor: text.length })!, 3n), 350);
  prediction.input("@", 360);
  expect(prediction.surface(361)).toBeNull();
  const popup = structuredClone(shape.surface);
  popup.lines[shape.top + shape.height + 1] = "enter to select";
  prediction.receive(view(popup, 4n), 400);
  prediction.input("unknown ", 410);
  expect(prediction.surface(411)).toBeNull();
  const completed = text + "@unknown ";
  prediction.receive(view(composer.project(shape, { text: completed, cursor: completed.length })!, 5n), 650);
  prediction.input("and more", 660);
  expect(composer.inspect(prediction.surface(661)!, "codex")!.lines.join(" ")).toContain("@unknown and more");
});

test("identical wrap cursor pixels retain the latest preview without confirming editing offsets", () => {
  const { prediction, shape } = setup();
  const text = "hello there this is a tes of wrapping some words";
  prediction.input(text.slice(2), 110);
  prediction.receive(view(composer.project(shape, { text, cursor: text.length })!, 3n), 200);
  for (let i = text.length; i > 37; i--) prediction.input("\x1b[D", 210);
  prediction.receive(view(composer.project(shape, { text, cursor: 37 })!, 4n), 300);
  expect(prediction.surface(301)!.cursor).toEqual(composer.project(shape, { text, cursor: 37 })!.cursor);
  prediction.input("Z", 310);
  const edited = text.slice(0, 37) + "Z" + text.slice(37);
  prediction.receive(view(composer.project(shape, { text: edited, cursor: 38 })!, 5n), 400);
  prediction.input("Q", 410);
  expect(prediction.surface(411)).not.toBeNull();
  expect(composer.inspect(prediction.surface(411)!, "codex")!.lines.join(" ")).toContain("ZQ");
});

test("no-op navigation does not add ambiguous pending edits", () => {
  const { prediction, shape } = setup();
  prediction.input("\x1b[C", 110);
  prediction.input("l", 120);
  prediction.receive(view(composer.project(shape, { text: "hel", cursor: 3 })!, 3n), 220);
  prediction.input("l", 230);
  expect(prediction.surface(231)).not.toBeNull();
});

test("typing appears before a remote frame and coalesced confirmations retain only the remaining suffix", () => {
  const { prediction, shape } = setup();
  prediction.input("l", 110);
  prediction.input("l", 120);
  prediction.input("o", 130);
  expect(composer.inspect(prediction.surface(131)!, "codex")!.lines).toEqual(["hello"]);
  prediction.receive(view(composer.project(shape, { text: "hell", cursor: 4 })!, 3n), 220);
  expect(composer.inspect(prediction.surface(221)!, "codex")!.lines).toEqual(["hello"]);
  prediction.receive(view(composer.project(shape, { text: "hello", cursor: 5 })!, 4n), 230);
  expect(prediction.surface(231)).toBeNull();
  prediction.input("!", 240);
  expect(composer.inspect(prediction.surface(241)!, "codex")!.lines).toEqual(["hello!"]);
});

test("unrelated output retains a prediction; a changed composer corrects it immediately", () => {
  const { prediction, fixture, shape } = setup();
  prediction.input("l", 110);
  const update = structuredClone(fixture.cases[1].surface);
  update.lines[0] = "background output";
  prediction.receive(view(update, 3n), 120);
  expect(prediction.surface(121)?.lines[0]).toBe("background output");
  prediction.receive(view(composer.project(shape, { text: "HE", cursor: 2 })!, 4n), 130);
  expect(prediction.surface(131)).toBeNull();
  prediction.input("ignored locally", 140);
  expect(prediction.surface(141)).toBeNull();
});

test("type then backspace returning to the same pixels cannot falsely confirm queued input", () => {
  const { prediction, fixture } = setup();
  prediction.input("x", 110);
  prediction.input("\x7f", 120);
  prediction.receive(view(fixture.cases[1].surface, 3n), 130);
  expect(composer.inspect(prediction.surface(131)!, "codex")!.lines).toEqual(["he"]);
  prediction.input("y", 140);
  prediction.receive(
    view(composer.project(composer.inspect(fixture.cases[1].surface, "codex")!, { text: "hex", cursor: 3 })!, 4n),
    150,
  );
  expect(composer.inspect(prediction.surface(151)!, "codex")!.lines).toEqual(["hey"]);
});

test("deleting the final character clears the native box locally before the remote placeholder returns", () => {
  for (const provider of ["codex", "claude"] as const) {
    const { prediction, fixture } = setup(provider);
    prediction.input("\x7f", 110);
    prediction.receive(view(fixture.cases[0].surface, 3n), 120);
    prediction.input("\x7f", 130);
    const empty = prediction.surface(131);
    expect(empty).not.toBeNull();
    expect(composer.inspect(empty!, provider)?.lines).toEqual([""]);
    expect(empty!.cursor?.x).toBe(2);
    // Placeholder wording belongs to the app, so wait for its authoritative decoration.
    prediction.receive(view(fixture.cases[25].surface, 4n), 200);
    expect(prediction.surface(201)).toBeNull();
  }
});

for (const [name, key] of [
  ["Ctrl+C", "\x03"],
  ["Ctrl+U", "\x15"],
]) {
  test(`${name}: an empty redraw cannot erase typing while its echo is still in flight`, () => {
    const { prediction, fixture, shape } = setup();
    prediction.input(key, 110);
    const empty = fixture.cases[25].surface;
    const cleared = view(empty, 3n);
    if (name === "Ctrl+C") {
      cleared.input_ack = { epoch: "cleared", sequence: 1n };
      prediction.delivered(prediction.sequence, cleared.input_ack, 190);
    }
    prediction.receive(cleared, 200);
    prediction.input("h", 210);
    expect(composer.inspect(prediction.surface(211)!, "codex")!.lines).toEqual(["h"]);
    const redraw = structuredClone(empty);
    redraw.lines[0] = "unrelated output after clearing";
    prediction.receive(view(redraw, 4n), 250);
    expect(prediction.surface(251)).not.toBeNull();
    expect(composer.inspect(prediction.surface(251)!, "codex")!.lines).toEqual(["h"]);
    expect(prediction.surface(251)!.lines[0]).toBe(redraw.lines[0]);
    prediction.input("i", 260);
    prediction.receive(view(fixture.cases[0].surface, 5n), 300);
    expect(composer.inspect(prediction.surface(301)!, "codex")!.lines).toEqual(["hi"]);
    prediction.receive(view(composer.project(shape, { text: "hi", cursor: 2 })!, 6n), 350);
    expect(prediction.surface(351)).toBeNull();
  });
}

test("empty redraws do not acknowledge pending typing or extend its timeout", () => {
  const { prediction, fixture } = setup();
  prediction.input("\x15", 110);
  prediction.receive(view(fixture.cases[25].surface, 3n), 200);
  prediction.input("h", 210);
  prediction.receive(view(fixture.cases[25].surface, 4n), 210 + timeout_ms - 1);
  expect(prediction.surface(210 + timeout_ms - 1)).not.toBeNull();
  expect(prediction.surface(210 + timeout_ms)).toBeNull();
});

test("only a recognizable empty placeholder matches an empty draft", () => {
  const empty = fixtures[0].cases[25].surface;
  const shape = composer.inspect(empty, "codex")!;
  const draft = { text: "", cursor: 0 };
  expect(composer.seed(shape)).toEqual(draft);
  expect(composer.matches(shape, draft)).toBe(true);
  const unstyled = structuredClone(empty);
  unstyled.lines[shape.top] = Bun.stripANSI(unstyled.lines[shape.top]);
  const unknown = composer.inspect(unstyled, "codex")!;
  expect(composer.seed(unknown)).toBeNull();
  expect(composer.matches(unknown, draft)).toBe(false);
  const text = composer.inspect(fixtures[0].cases[0].surface, "codex")!;
  expect(composer.matches(text, draft)).toBe(false);
});

test("a blackhole expires from the oldest unconfirmed edit even while typing continues", () => {
  const { prediction } = setup();
  prediction.input("l", 110);
  prediction.input("l", 110 + timeout_ms - 1);
  expect(prediction.surface(110 + timeout_ms - 1)).not.toBeNull();
  expect(prediction.surface(110 + timeout_ms)).toBeNull();
  prediction.input("o", 110 + timeout_ms + 1);
  expect(prediction.surface(110 + timeout_ms + 1)).toBeNull();
});

test("slow-link deadlines survive remote echo latency and cannot be extended by later samples", () => {
  let budget = 6500;
  const prediction = new Prediction(() => budget);
  prediction.configure("codex", "slow");
  prediction.receive(view(fixtures[0].cases[0].surface), 0);
  prediction.input("e", 10);
  expect(prediction.surface(4010)).not.toBeNull();
  prediction.receive(view(fixtures[0].cases[1].surface, 2n), 4010);
  prediction.input("l", 4020);
  budget = 30000;
  prediction.input("o", 5000);
  expect(prediction.surface(10519)).not.toBeNull();
  expect(prediction.surface(10520)).toBeNull();
});

function shell(line = "$ ", revision = 1n, cursor = line.length): View {
  return view(
    { pane: 1, cols: 80, rows: 3, lines: ["", line, ""], cursor: { x: cursor, y: 1 }, cursor_style: "default" },
    revision,
  );
}

test("terminal insert, arrows and repeated deletion states retain the latest trajectory until convergence", () => {
  const prediction = new Prediction();
  prediction.configure("terminal");
  prediction.receive(shell(), 0);
  prediction.input("a", 10);
  prediction.receive(shell("$ a", 2n), 20);
  const steps: [string, string, number][] = [
    ["b", "ab", 2],
    ["c", "abc", 3],
    ["\x1b[D", "abc", 2],
    ["\x7f", "ac", 1],
    ["b", "abc", 2],
    ["\x1b[3~", "ab", 2],
    ["\x1b[D", "ab", 1],
    ["X", "aXb", 2],
    ["\x7f", "ab", 1],
    ["Z", "aZb", 2],
  ];
  for (const [key, draft, cursor] of steps) {
    prediction.input(key, 30);
    expect(Bun.stripANSI(prediction.surface(31)!.lines[1]).trimEnd()).toBe("$ " + draft);
    expect(prediction.surface(31)!.cursor).toEqual({ x: cursor + 2, y: 1 });
  }
  for (const [i, [, draft, cursor]] of steps.entries()) {
    const frame = shell("$ " + draft, BigInt(i + 3), cursor + 2);
    prediction.receive(frame, 50 + i);
    const shown = prediction.surface(60) ?? frame.surface;
    expect(Bun.stripANSI(shown.lines[1]).trimEnd()).toBe("$ aZb");
    expect(shown.cursor).toEqual({ x: 4, y: 1 });
  }
  expect(prediction.surface(61)).toBeNull();
});

test("a surface received before the first pane binding can train terminal echo", () => {
  const prediction = new Prediction();
  prediction.receive(shell());
  prediction.configure(null, "first-binding");
  prediction.configure("terminal", "first-binding");
  prediction.input("a");
  prediction.receive(shell("$ a", 2n));
  prediction.input("b");
  expect(prediction.surface()).not.toBeNull();
});

for (const target of ["terminal", "claude", "codex"] as const) {
  test(`${target}: plain echoed prompts train once and predict without changing authoritative pixels`, () => {
    const prediction = new Prediction(() => 6500);
    prediction.configure(target, "shell");
    prediction.receive(shell(), 0);
    prediction.input("a", 10);
    expect(prediction.surface(11)).toBeNull();
    prediction.receive(shell("$ a", 2n), 2010);
    prediction.input("bc", 2020);
    expect(Bun.stripANSI(prediction.surface(2021)!.lines[1]).trimEnd()).toBe("$ abc");
    expect(prediction.surface(4020)).not.toBeNull();
    prediction.receive(shell("$ ab", 3n), 4030);
    expect(Bun.stripANSI(prediction.surface(4031)!.lines[1]).trimEnd()).toBe("$ abc");
    prediction.receive(shell("$ abc", 4n), 4040);
    expect(prediction.surface(4041)).toBeNull();
    prediction.input("\x7f", 4050);
    expect(Bun.stripANSI(prediction.surface(4051)!.lines[1]).trimEnd()).toBe("$ ab");
    prediction.receive(shell("$ ab", 5n), 4060);
    prediction.input("\r", 4070);
    prediction.input("secret", 4080);
    expect(prediction.surface(4081)).toBeNull();
    prediction.receive(shell("Password: ", 6n), 6000);
    prediction.input("secret", 6010);
    prediction.receive(shell("Password: ", 7n), 6020);
    expect(prediction.surface(6021)).toBeNull();
  });
}

test("terminal prediction corrects mismatches, retrains on controls and expires on silence", () => {
  const prediction = new Prediction();
  prediction.configure("terminal");
  prediction.receive(shell(), 0);
  prediction.input("a", 10);
  prediction.receive(shell("$ a", 2n), 20);
  prediction.input("b", 30);
  prediction.receive(shell("new prompt> ", 3n), 40);
  expect(prediction.surface(41)).toBeNull();
  prediction.input("x", 50);
  expect(prediction.surface(51)).toBeNull();
  prediction.receive(shell("new prompt> x", 4n), 60);
  prediction.input("y", 70);
  expect(prediction.surface(71)).not.toBeNull();
  prediction.input("z", 70 + timeout_ms - 1);
  expect(prediction.surface(70 + timeout_ms)).toBeNull();
});

test("terminal prediction preserves styled Unicode prompts during cursor edits and stops at unknown wraps", () => {
  const prediction = new Prediction();
  prediction.configure("terminal");
  const prompt = "\x1b[32m❯ \x1b[0m";
  prediction.receive(shell(prompt, 1n, 2), 0);
  prediction.input("a", 10);
  prediction.receive(shell(prompt + "a", 2n, 3), 20);
  prediction.input("b", 30);
  expect(prediction.surface(31)!.lines[1]).toStartWith("\x1b[32m❯ ");
  prediction.input("\x1b[D", 40);
  expect(prediction.surface(41)!.cursor).toEqual({ x: 3, y: 1 });
  prediction.receive(shell("a".repeat(77), 3n), 50);
  prediction.input("b", 60);
  prediction.receive(shell("a".repeat(77) + "b", 4n), 70);
  prediction.input("c", 80);
  expect(prediction.surface(81)).toBeNull();
});

test("each terminal mismatch starts a tentative epoch and confirmed echo recovers on the same row", () => {
  const prediction = new Prediction();
  prediction.configure("terminal");
  prediction.receive(shell(), 0);
  prediction.input("a", 10);
  prediction.receive(shell("$ a", 2n), 20);
  prediction.input("b", 30);
  expect(prediction.surface(31)).not.toBeNull();
  prediction.receive(shell("$ aB", 3n), 40);
  prediction.input("c", 50);
  expect(prediction.surface(51)).toBeNull();
  prediction.receive(shell("$ aBc", 4n), 60);
  prediction.input("d", 70);
  expect(prediction.surface(71)).not.toBeNull();
  prediction.receive(shell("$ aBcD", 5n), 80);
  prediction.input("e", 90);
  prediction.receive(shell("$ aBcDe", 6n), 100);
  prediction.input("f", 110);
  expect(prediction.surface(111)).not.toBeNull();
  const moved = shell("", 7n, 0);
  moved.surface.cursor!.y = 2;
  prediction.receive(moved, 120);
  prediction.input("x", 130);
  const echoed = structuredClone(moved);
  echoed.stamp.revision = 8n;
  echoed.surface.lines[2] = "x";
  echoed.surface.cursor!.x = 1;
  prediction.receive(echoed, 140);
  prediction.input("y", 150);
  expect(prediction.surface(151)).not.toBeNull();
});

test("blank echo cannot train prediction and screen borders and cell styles survive projection", () => {
  const prediction = new Prediction();
  prediction.configure("terminal");
  const box = (draft: string, revision: bigint) => {
    const value = shell("", revision, 2 + draft.length);
    value.surface.lines = ["box heading", "\x1b[44m│ " + draft.padEnd(5) + "\x1b[31m│\x1b[0m", "status bar"];
    return value;
  };
  prediction.receive(box("", 1n), 0);
  prediction.input(" ", 10);
  prediction.receive(box(" ", 2n), 20);
  prediction.input("a", 30);
  expect(prediction.surface(31)).toBeNull();
  prediction.receive(box(" a", 3n), 40);
  prediction.input("b", 50);
  expect(prediction.surface(51)!.lines).toEqual(["box heading", "\x1b[44m│  ab  \x1b[31m│\x1b[0m", "status bar"]);
  prediction.input("cd", 60);
  expect(prediction.surface(61)).toBeNull();
});

test("history, paste, completion and wide or combining text immediately remove prediction", () => {
  for (const input of ["\x1b", "\x1b[A", "\x1b[200~", " @", " $", "界", "e\u0301", "👨‍👩‍👧"]) {
    const { prediction } = setup();
    prediction.input("l", 110);
    expect(prediction.surface(110), input).not.toBeNull();
    prediction.input(input, 120);
    expect(prediction.surface(120), input).toBeNull();
  }
});

for (const target of ["terminal", "codex", "claude"] as const) {
  test(`${target}: Return retains the latest caret while earlier predicted states arrive`, () => {
    const prediction = new Prediction();
    prediction.configure(target);
    const shape = target === "terminal" ? null : setup(target).shape;
    const frame = (draft: string, revision: bigint) =>
      shape
        ? view(composer.project(shape, { text: draft, cursor: draft.length })!, revision)
        : shell("$ " + draft, revision);
    prediction.receive(frame("h", 1n), 0);
    prediction.input("e", 10);
    prediction.receive(frame("he", 2n), 100);
    prediction.input("l", 110);
    prediction.input("l", 120);
    prediction.input("o there this is a test of wrapping some words", 130);
    const latest = prediction.surface(131)!;
    expect(latest).not.toBeNull();
    prediction.input("\r", 140);
    expect(prediction.surface(141)).toEqual(latest);
    for (const [i, draft] of ["he", "hel", "hell"].entries()) {
      prediction.receive(frame(draft, BigInt(i + 3)), 200 + i * 10);
      expect(prediction.surface(221)!.cursor).toEqual(latest.cursor);
      expect(prediction.surface(221)!.lines.map(Bun.stripANSI)).toEqual(latest.lines.map(Bun.stripANSI));
    }
    prediction.input("queued", 230);
    expect(prediction.surface(231)).toBeNull();
    const caughtUp = frame("hello there this is a test of wrapping some words", 6n);
    prediction.receive(caughtUp, 240);
    expect(prediction.surface(241)).toBeNull();
    expect(caughtUp.surface.cursor).toEqual(latest.cursor);
    prediction.input("more", 250);
    expect(prediction.surface(251)).toBeNull();
    // The application has now processed Return and replaced its input.
    prediction.receive(frame("", 7n), 300);
    expect(prediction.surface(301)).toBeNull();
  });

  test(`${target}: submission expiry is bounded and only generic echo trusts the settling receipt`, () => {
    for (const expire of [false, true]) {
      const prediction = new Prediction();
      prediction.configure(target);
      const shape = target === "terminal" ? null : setup(target).shape;
      const frame = (draft: string, revision: bigint) =>
        shape
          ? view(composer.project(shape, { text: draft, cursor: draft.length })!, revision)
          : shell("$ " + draft, revision);
      prediction.receive(frame("h", 1n));
      prediction.input("e");
      prediction.receive(frame("he", 2n));
      const now = performance.now();
      prediction.input("l", now);
      prediction.input("\r", now + 1);
      expect(prediction.surface(now + 2)).not.toBeNull();
      if (expire) {
        expect(prediction.surface(now + timeout_ms)).toBeNull();
      } else {
        prediction.delivered(prediction.sequence, { epoch: "one", sequence: 1n });
        prediction.receive({ ...frame("he", 2n), input_ack: { epoch: "one", sequence: 1n } });
        if (target === "terminal") expect(prediction.surface()).toBeNull();
        else {
          expect(prediction.surface()).not.toBeNull();
          prediction.receive(frame("", 3n));
          expect(prediction.surface()).toBeNull();
        }
      }
    }
  });
}

test("off, a pane binding change and reconnect discard speculative state", () => {
  for (const kind of ["off", "binding", "reconnect"] as const) {
    const { prediction, fixture } = setup();
    prediction.input("l", 110);
    const next = view(structuredClone(fixture.cases[1].surface), 3n);
    switch (kind) {
      case "off":
        prediction.configure(null);
        break;
      case "binding":
        prediction.configure("codex", "session-2");
        break;
      case "reconnect":
        next.stamp.identity++;
        prediction.receive(next, 120);
        break;
    }
    expect(prediction.surface(121), kind).toBeNull();
  }
});

test("prediction is bounded when a stream stops confirming edits", () => {
  const { prediction } = setup();
  for (let i = 0; i < 129; i++) prediction.input("a", 110);
  expect(prediction.surface(111)).toBeNull();
});

test("a preexisting multiline draft, hidden cursor, overlay or uncertain wrap cannot start prediction", () => {
  for (const fixture of fixtures) {
    const multiline = fixture.cases[4].surface;
    expect(composer.seed(composer.inspect(multiline, fixture.provider)!)).toBeNull();
    expect(composer.inspect({ ...multiline, cursor: null }, fixture.provider)).toBeNull();
    const overlay = structuredClone(multiline);
    overlay.lines[overlay.lines.length - 1] = "enter to confirm";
    expect(composer.inspect(overlay, fixture.provider)).toBeNull();
    const shape = composer.inspect(fixture.cases[1].surface, fixture.provider)!;
    expect(composer.project(shape, { text: "a-path/".repeat(10), cursor: 70 })).toBeNull();
  }
});

test("visual prediction cannot enter copy, authoritative state, or input replay", async () => {
  const sent: unknown[] = [];
  const conn = {
    ...transport(async (_op, fields) => {
      sent.push(fields);
      throw Error("ConnectionClosed");
    }),
    remote: true,
  };
  const terminal = new Mirror(conn, 1, 40, 24);
  const host = new Terminal(40, 24);
  const fixture = fixtures[0];
  try {
    terminal.instant("codex", "session-1");
    terminal.receive(view(fixture.cases[0].surface));
    terminal.send("e");
    terminal.receive(view(fixture.cases[1].surface, 2n));
    terminal.send("l");
    host.feed(terminal.rows(1, 0, 0, 40, 24, false, null));
    expect(host.text()).toContain("› hel");
    expect(terminal.inner.text()).toContain("› he ");
    expect(terminal.known).toEqual({ identity: 1n, revision: 2n, offset: null });
    await expect(terminal.flush()).rejects.toThrow("ConnectionClosed");
    terminal.resetPrediction();
    await terminal.flush();
    expect(sent).toEqual([{ command: { "pane.input": { target: 1, data: "el" } } }]);
    host.feed(terminal.rows(1, 0, 0, 40, 24, false, null));
    expect(host.text()).toContain("› he ");
  } finally {
    terminal.destroy();
    host.destroy();
  }
});

test("late acknowledgements invalidate no-echo input on unchanged pixels, then retrain", () => {
  const prediction = new Prediction(() => 6500);
  prediction.configure("terminal");
  const receive = (line: string, revision: bigint, sequence: bigint) => {
    const frame = shell(line, revision);
    frame.input_ack = { epoch: "one", sequence };
    prediction.receive(frame);
  };
  receive("$ ", 1n, 0n);
  prediction.input("a");
  prediction.delivered(prediction.sequence, { epoch: "one", sequence: 1n });
  receive("$ a", 2n, 1n);
  prediction.input("b");
  const through = prediction.sequence;
  expect(prediction.surface()).not.toBeNull();
  // The screen may arrive before the control reply that identifies this batch.
  receive("$ a", 2n, 2n);
  expect(prediction.surface()).not.toBeNull();
  prediction.delivered(through, { epoch: "one", sequence: 2n });
  expect(prediction.surface()).toBeNull();
  prediction.input("c");
  expect(prediction.surface()).toBeNull();
  prediction.delivered(prediction.sequence, { epoch: "one", sequence: 3n });
  receive("$ ac", 3n, 3n);
  prediction.input("d");
  expect(prediction.surface()).not.toBeNull();
});

test("late receipts disambiguate type then erase without discarding newer unacknowledged edits", () => {
  const prediction = new Prediction();
  prediction.configure("terminal");
  prediction.receive(shell());
  prediction.input("a");
  prediction.receive(shell("$ a", 2n));
  prediction.input("b");
  prediction.input("\x7f");
  const through = prediction.sequence;
  prediction.input("c");
  prediction.delivered(through, { epoch: "one", sequence: 2n });
  const same = shell("$ a", 2n);
  same.input_ack = { epoch: "one", sequence: 2n };
  prediction.receive(same);
  expect(Bun.stripANSI(prediction.surface()!.lines[1]).trimEnd()).toBe("$ ac");
});

for (const provider of ["terminal", "codex", "claude"] as const) {
  test(`${provider}: optional gray affects only speculative text and clears on confirmation`, () => {
    const prediction = new Prediction();
    prediction.configure(provider, "dim-test", true);
    if (provider === "terminal") {
      prediction.receive(shell("\x1b[44m$ \x1b[0m", 1n, 2));
      prediction.input("a");
      prediction.receive(shell("\x1b[44m$ a\x1b[0m", 2n, 3));
      prediction.input("b");
      const projected = prediction.surface()!;
      expect(projected.lines[1]).toContain(palette.fg("muted") + "b");
      expect(projected.lines[1]).toStartWith("\x1b[44m$ a");
      prediction.receive(shell("\x1b[44m$ ab\x1b[0m", 3n, 4));
    } else {
      const fixture = fixtures.find(f => f.provider === provider)!;
      prediction.receive(view(fixture.cases[0].surface));
      prediction.input("e");
      expect(prediction.surface()!.lines.join("\n")).toContain(palette.fg("muted") + "e");
      prediction.receive(view(fixture.cases[1].surface, 2n));
    }
    expect(prediction.surface()).toBeNull();
    prediction.input("x");
    expect(prediction.surface()!.lines.join("\n")).toContain(palette.fg("muted"));
    prediction.configure(provider, "dim-test", false);
    expect(prediction.surface()!.lines.join("\n")).not.toContain(palette.fg("muted"));
  });
}

for (const provider of ["claude", "codex"] as const) {
  test(`${provider}: late frames after Ctrl+C cannot resurrect the cleared draft`, () => {
    const { prediction, shape } = setup(provider);
    prediction.input("old", 110);
    const old = composer.project(shape, { text: "heold", cursor: 5 })!;
    prediction.input("\x03", 120);
    const cancelled = prediction.sequence;
    prediction.receive(view(old, 3n), 130);
    prediction.input("r", 140);
    expect(prediction.surface(141)).toBeNull();
    prediction.delivered(cancelled, { epoch: "cancel", sequence: 1n }, 145);
    prediction.receive({ ...view(old, 4n), input_ack: { epoch: "cancel", sequence: 1n } }, 150);
    expect(prediction.surface(151)).toBeNull();
    prediction.receive(
      { ...view(composer.project(shape, { text: "r", cursor: 1 })!, 5n), input_ack: { epoch: "cancel", sequence: 1n } },
      160,
    );
    prediction.input("e", 170);
    expect(composer.inspect(prediction.surface(171)!, provider)!.lines).toEqual(["re"]);
  });

  test(`${provider}: a boundary arrow resets the vertical goal even when its pixels do not change`, () => {
    const { prediction } = setup(provider);
    for (const input of ["\n", "1234567", "\x1b[A", "\x1b[A", "\x1b[B"]) prediction.input(input, 130);
    const shown = composer.inspect(prediction.surface(131)!, provider)!;
    expect(shown.lines).toEqual(["he", "1234567"]);
    expect(shown.cursor).toEqual({ x: provider === "claude" ? 2 : 0, y: 1 });
    prediction.input("\x15", 140);
    const cut = composer.inspect(prediction.surface(141)!, provider)!;
    expect(cut.lines).toEqual(provider === "claude" ? ["he", "34567"] : ["he1234567"]);
  });

  test(`${provider}: encoded editing keys and boundary arrows preserve a multiline trajectory`, () => {
    const { prediction, shape } = setup(provider);
    prediction.input("\x1b[106;5u", 110);
    prediction.input("second", 120);
    prediction.input("\x1b[106;5u", 130);
    prediction.input("third", 140);
    prediction.input("\x1b[117;5u", 150);
    prediction.input("\x1b[117;5u", 160);
    prediction.input("\x1b[B", 170);
    prediction.input("!", 180);
    const expected = { text: "he\nsecond!", cursor: 10 };
    const preview = prediction.surface(181)!;
    expect(composer.matches(composer.inspect(preview, provider)!, expected)).toBe(true);
    prediction.delivered(prediction.sequence, { epoch: "editor", sequence: 9n });
    for (const [i, value] of [
      "he\n",
      "he\nsecond",
      "he\nsecond\n",
      "he\nsecond\nthird",
      "he\nsecond\n",
      "he\nsecond",
    ].entries()) {
      prediction.receive(
        {
          ...view(composer.project(shape, { text: value, cursor: value.length })!, BigInt(i + 3)),
          input_ack: { epoch: "editor", sequence: 9n },
        },
        200 + i,
      );
      expect(composer.matches(composer.inspect(prediction.surface(210)!, provider)!, expected)).toBe(true);
    }
    prediction.receive(view(composer.project(shape, expected)!, 10n), 220);
    expect(prediction.surface(221)).toBeNull();
  });

  test(`${provider}: unknown input pauses a known multiline journal until a later edit confirms it`, () => {
    const { prediction, shape } = setup(provider);
    prediction.input("\n", 110);
    prediction.input("second", 111);
    const initial = composer.project(shape, { text: "he\nsecond", cursor: 9 })!;
    prediction.receive(view(initial, 3n), 120);
    prediction.input("\x1b[24~", 130);
    expect(prediction.surface(131)).toBeNull();
    prediction.input("!", 140);
    prediction.receive(view(initial, 4n), 150);
    expect(prediction.surface(151)).toBeNull();
    const confirmed = { text: "he\nsecond!", cursor: 10 };
    prediction.receive(view(composer.project(shape, confirmed)!, 5n), 160);
    prediction.input("?", 170);
    expect(composer.inspect(prediction.surface(171)!, provider)!.lines).toEqual(["he", "second!?"]);
  });

  test(`${provider}: timed-out and temporarily hidden drafts recover without losing hard breaks`, () => {
    const { prediction, shape } = setup(provider);
    const text = "he\nsecond line\nthird";
    prediction.input("\n", 110);
    prediction.input("second line", 120);
    prediction.input("\n", 130);
    prediction.input("third", 140);
    expect(prediction.surface(110 + timeout_ms)).toBeNull();
    const popup = structuredClone(shape.surface);
    popup.lines[popup.lines.length - 1] = "enter to select";
    prediction.receive(view(popup, 3n), 900);
    prediction.receive(view(composer.project(shape, { text, cursor: text.length })!, 4n), 1000);
    prediction.input("\x7f", 1010);
    expect(composer.inspect(prediction.surface(1011)!, provider)!.lines).toEqual(["he", "second line", "thir"]);
  });

  test(`${provider}: input reflows on resize while matching old frames retain the newest edit`, () => {
    const { prediction, shape } = setup(provider);
    const text = "hello there this is a test of wrapping some words";
    prediction.input(text.slice(2), 110);
    prediction.receive(view(composer.project(shape, { text, cursor: text.length })!, 3n), 150);
    prediction.input("\n", 160);
    prediction.input("tail", 170);
    const resized = { ...shape, width: shape.width - 7, surface: { ...shape.surface, cols: shape.surface.cols - 7 } };
    const remote = composer.project(resized, { text, cursor: text.length })!;
    prediction.receive(view(remote, 4n), 200);
    const expected = { text: text + "\ntail", cursor: text.length + 5 };
    expect(composer.matches(composer.inspect(prediction.surface(201)!, provider)!, expected)).toBe(true);
    prediction.receive(view(composer.project(resized, expected)!, 5n), 220);
    prediction.input("!", 230);
    expect(
      composer.matches(composer.inspect(prediction.surface(231)!, provider)!, {
        text: expected.text + "!",
        cursor: expected.cursor + 1,
      }),
    ).toBe(true);
  });

  test(`${provider}: a transient unmatched redraw hides the overlay without losing the draft`, () => {
    const { prediction, shape } = setup(provider);
    prediction.input("\n", 110);
    prediction.input("second", 120);
    prediction.receive(view(composer.project(shape, { text: "rendering", cursor: 9 })!, 3n), 150);
    expect(prediction.surface(151)).toBeNull();
    prediction.input("!", 160);
    prediction.receive(view(composer.project(shape, { text: "he\nsecond", cursor: 9 })!, 4n), 170);
    expect(composer.inspect(prediction.surface(171)!, provider)!.lines).toEqual(["he", "second!"]);
  });

  test(`${provider}: confirmed history suppresses late intermediate redraws only within the original deadline`, () => {
    const { prediction, shape } = setup(provider);
    prediction.input("l", 110);
    prediction.input("lo", 120);
    prediction.receive(view(composer.project(shape, { text: "hello", cursor: 5 })!, 3n), 150);
    prediction.receive(view(composer.project(shape, { text: "hel", cursor: 3 })!, 4n), 160);
    expect(composer.inspect(prediction.surface(161)!, provider)!.lines).toEqual(["hello"]);
    expect(prediction.surface(120 + timeout_ms)).toBeNull();
  });
}

test("Claude can wait for real box growth without discarding its predicted newline", () => {
  const { prediction, shape } = setup("claude");
  const crowded = structuredClone(shape.surface);
  crowded.lines[shape.top - 3] = "transcript above the prompt";
  prediction.receive(view(crowded, 3n), 110);
  prediction.input("\n", 120);
  expect(prediction.surface(121)).toBeNull();
  prediction.input("x", 130);
  prediction.receive(view(composer.project(shape, { text: "he\n", cursor: 3 })!, 4n), 150);
  expect(composer.inspect(prediction.surface(151)!, "claude")!.lines).toEqual(["he", "x"]);
});

test("multiline acquisition accepts provable hard breaks and refuses ambiguous soft wraps", () => {
  for (const provider of ["claude", "codex"] as const) {
    const { shape } = setup(provider);
    const value = "first\nsecond\n";
    const hard = composer.inspect(composer.project(shape, { text: value, cursor: value.length })!, provider)!;
    expect(composer.seed(hard)).toEqual({ text: value, cursor: value.length });
    const wrapped = "hello there this is a test of wrapping some words";
    const soft = composer.inspect(composer.project(shape, { text: wrapped, cursor: wrapped.length })!, provider)!;
    expect(composer.seed(soft)).toBeNull();
  }
});

/** Codex's box with its footer at the bottom of the screen, under a full transcript. */
function pinnedCodex(draft: string[], revision = 1n): View {
  const above = ["  t1", "  t2", "  t3", "  t4", "  t5", "  t6"].slice(draft.length - 1);
  const lines = [...above, "", ...draft.map((line, i) => (i ? "  " : "› ") + line), "", "  GPT-6 xhigh · ~/x"];
  return view(
    {
      pane: 1,
      cols: 40,
      rows: lines.length,
      lines: lines.map(line => line.padEnd(40)),
      cursor: { x: 2 + draft.at(-1)!.length, y: above.length + draft.length },
      cursor_style: "default",
    },
    revision,
  );
}

test("gray marks only unconfirmed characters when the box moves", () => {
  const prediction = new Prediction();
  prediction.configure("codex", "dim-move", true);
  prediction.receive(pinnedCodex(["aaa"]));
  prediction.input("\n");
  prediction.input("b");
  const shown = prediction.surface()!;
  const rows = shown.lines.map(line => Bun.stripANSI(line).trimEnd());
  expect(rows.indexOf("› aaa")).toBe(rows.indexOf("  b") - 1);
  expect(shown.lines[rows.indexOf("› aaa")]).not.toContain(palette.fg("muted"));
  expect(shown.lines[rows.indexOf("  b")]).toContain(palette.fg("muted") + "b");
});

for (const provider of ["codex", "claude"] as const) {
  // Codex's dim placeholder, and Claude's box without one.
  const rule = "─".repeat(40);
  const empty: Surface =
    provider === "codex"
      ? (await Bun.file(new URL("./fixtures/instant-codex-edits.json", import.meta.url)).json()).cases[0].surface
      : {
          pane: 1,
          cols: 40,
          rows: 5,
          lines: ["", rule, "❯\u00a0", rule, "  footer"],
          cursor: { x: 2, y: 2 },
          cursor_style: "default",
        };
  test(`${provider}: an acknowledged Return from an empty box drops the sent draft`, () => {
    for (const acknowledged of [false, true]) {
      const prediction = new Prediction(() => 2000);
      prediction.configure(provider, "submit");
      prediction.receive(view(empty), 0);
      for (const key of ["h", "i", "\r"]) prediction.input(key, 10);
      expect(prediction.surface(11)).not.toBeNull();
      // The agent cleared its box: the same pixels as before typing.
      const cleared = view(empty, 2n);
      if (acknowledged) {
        prediction.delivered(prediction.sequence, { epoch: "one", sequence: 1n });
        cleared.input_ack = { epoch: "one", sequence: 1n };
      }
      prediction.receive(cleared, 400);
      if (acknowledged) expect(prediction.surface(401)).toBeNull();
      else expect(prediction.surface(401)).not.toBeNull();
    }
  });

  test(`${provider}: Return clearing to an older empty draft ends the submitted preview`, () => {
    const prediction = new Prediction(() => 2000);
    prediction.configure(provider);
    prediction.receive(view(empty), 0);
    prediction.input("hi", 10);
    const typed = prediction.surface(11)!;
    prediction.receive(view(typed, 2n), 50);
    prediction.input("!", 60);
    prediction.input("\r", 70);
    const receipt = { epoch: "return", sequence: 1n };
    prediction.delivered(prediction.sequence, receipt, 80);
    prediction.receive({ ...view(empty, 3n), input_ack: receipt }, 100);
    expect(prediction.surface(101)).toBeNull();
    prediction.input("a", 110);
    expect(composer.inspect(prediction.surface(111)!, provider)!.lines).toEqual(["a"]);
  });

  test(`${provider}: a Return the agent ignores stops holding typing once it expires`, () => {
    const prediction = new Prediction();
    prediction.configure(provider, "ignored");
    prediction.receive(view(empty), 0);
    prediction.input("\r", 10);
    // Typing before the next frame is drawn still counts.
    prediction.input("h", 20 + timeout_ms);
    expect(prediction.surface(21 + timeout_ms)).not.toBeNull();
  });
}

test("terminal edits that reach text before the learned line stop the preview", () => {
  for (const key of ["\x7f\x7f", "\x01", "\x17", "\x15"]) {
    const prediction = new Prediction();
    prediction.configure("terminal");
    prediction.receive(shell("$ git status"), 0);
    prediction.input("x", 10);
    prediction.receive(shell("$ git statusx", 2n), 20);
    for (const byte of key) prediction.input(byte, 30);
    expect(prediction.surface(31), JSON.stringify(key)).toBeNull();
    prediction.input("a", 40);
    expect(prediction.surface(41), JSON.stringify(key)).toBeNull();
  }
  // One Backspace back to where learning began is still known.
  const prediction = new Prediction();
  prediction.configure("terminal");
  prediction.receive(shell("$ git status"), 0);
  prediction.input("x", 10);
  prediction.receive(shell("$ git statusx", 2n), 20);
  prediction.input("\x7f", 30);
  expect(Bun.stripANSI(prediction.surface(31)!.lines[1]).trimEnd()).toBe("$ git status");
});

test("a terminal Return stops the preview once output scrolls a fresh prompt onto its row", () => {
  const prediction = new Prediction(() => 2000);
  prediction.configure("terminal");
  prediction.receive(shell("$ "), 0);
  prediction.input("x", 10);
  prediction.receive(shell("$ x", 2n), 20);
  prediction.input("\x7f", 30);
  prediction.receive(shell("$ ", 3n), 40);
  for (const key of ["l", "s", "\r"]) prediction.input(key, 50);
  expect(Bun.stripANSI(prediction.surface(51)!.lines[1]).trimEnd()).toBe("$ ls");
  const scrolled = shell("$ ", 4n);
  scrolled.surface.lines = ["$ ls", "$ ", ""];
  prediction.receive(scrolled, 200);
  expect(prediction.surface(201)).toBeNull();
});

test("a partial flush doesn't claim the keys it left behind were delivered", async () => {
  const conn = {
    ...transport(async () => ({ ok: true, result: { input_receipt: { epoch: "one", sequence: 1n } } })),
    remote: true,
  };
  const terminal = new Mirror(conn, 1, 40, 24);
  const delivered = spyOn(Prediction.prototype, "delivered");
  try {
    terminal.send("a".repeat(32));
    await terminal.flush(16);
    expect(delivered).not.toHaveBeenCalled();
    await terminal.flush(16);
    expect(delivered).toHaveBeenCalledTimes(1);
  } finally {
    delivered.mockRestore();
    terminal.destroy();
  }
});

for (const provider of ["codex", "claude"] as const) {
  test(`${provider}: stale pre-reset frames cannot corrupt post-reset typing and stream alignment replays in-flight keys`, () => {
    const { prediction, shape } = setup(provider);
    const wrapped = "hello bravo charlie delta echo foxtrot golf hotel";
    prediction.input(wrapped.slice(2), 110);
    const seqBeforeReset = prediction.sequence;
    prediction.delivered(seqBeforeReset, { epoch: "e", sequence: 1n }, 120);
    prediction.receive(
      {
        ...view(composer.project(shape, { text: wrapped, cursor: wrapped.length })!, 3n),
        input_ack: { epoch: "e", sequence: 1n },
      },
      130,
    );

    // Resize triggers reset; user keeps typing while pre-reset / resize frames are in flight.
    prediction.reset();
    prediction.input("\x15", 200);
    const seqKill = prediction.sequence;
    prediction.input("r", 210);
    const seqR = prediction.sequence;
    prediction.input("e", 220);
    prediction.input("c", 230);

    // A stale pre-reset frame (same size, delivered_through <= seqBeforeReset) must not seed.
    prediction.receive(
      { ...view(composer.project(shape, { text: "he", cursor: 2 })!, 4n), input_ack: { epoch: "e", sequence: 1n } },
      240,
    );
    expect(prediction.surface(241)).toBeNull();

    // The resized frame arrives with the exact pre-reset wrapped text at the new width.
    const narrow = { ...shape, width: shape.width - 10, surface: { ...shape.surface, cols: shape.surface.cols - 10 } };
    const resizedSurface = composer.project(narrow, { text: wrapped, cursor: wrapped.length })!;
    prediction.receive({ ...view(resizedSurface, 5n), input_ack: { epoch: "e", sequence: 1n } }, 250);
    // In-flight Ctrl+U + "rec" replays accurately at the new width.
    const shown = prediction.surface(251);
    expect(shown).not.toBeNull();
    const expected =
      provider === "codex"
        ? { text: "rec", cursor: 3 }
        : composer.edit(
            composer.edit({ text: wrapped, cursor: wrapped.length }, "\x15", true, narrow)!,
            "rec",
            true,
            narrow,
          )!;
    expect(composer.matches(composer.inspect(shown!, provider)!, expected)).toBe(true);
    prediction.delivered(seqKill, { epoch: "e", sequence: 2n }, 260);
    prediction.delivered(seqR, { epoch: "e", sequence: 3n }, 270);
  });

  test(`${provider}: typing queued after Return stays hidden until its first echo confirms, then resumes with full text`, () => {
    const { prediction, shape } = setup(provider);
    prediction.input("\r", 110);
    const seqReturn = prediction.sequence;
    prediction.input("a", 120);
    const seqA = prediction.sequence;
    prediction.input("fter", 130);
    expect(prediction.surface(131)).toBeNull();

    prediction.delivered(seqReturn, { epoch: "r", sequence: 1n }, 150);
    prediction.receive(
      { ...view(composer.project(shape, { text: "", cursor: 0 })!, 3n), input_ack: { epoch: "r", sequence: 1n } },
      160,
    );
    // Still hidden until the first post-Return character is echoed.
    expect(prediction.surface(161)).toBeNull();

    prediction.delivered(seqA, { epoch: "r", sequence: 2n }, 170);
    prediction.receive(
      { ...view(composer.project(shape, { text: "a", cursor: 1 })!, 4n), input_ack: { epoch: "r", sequence: 1n } },
      180,
    );
    expect(composer.inspect(prediction.surface(181)!, provider)!.lines).toEqual(["after"]);
    prediction.input("!", 190);
    expect(composer.inspect(prediction.surface(191)!, provider)!.lines).toEqual(["after!"]);
  });
}

test("codex: settled boundary arrow and mismatch recovery preserve trailing spaces without getting stuck", () => {
  const { prediction, shape } = setup("codex");
  prediction.input(" ", 110);
  const seqSpace = prediction.sequence;
  prediction.delivered(seqSpace, { epoch: "c", sequence: 1n }, 120);
  prediction.receive(
    { ...view(composer.project(shape, { text: "he ", cursor: 3 })!, 3n), input_ack: { epoch: "c", sequence: 1n } },
    130,
  );
  // Down on 1-line box is uncertain; settling receipt confirms it was a no-op.
  prediction.input("\x1b[B", 140);
  const seqDown = prediction.sequence;
  expect(prediction.surface(141)).toBeNull();
  prediction.delivered(seqDown, { epoch: "c", sequence: 2n }, 150);
  prediction.receive(
    { ...view(composer.project(shape, { text: "he ", cursor: 3 })!, 4n), input_ack: { epoch: "c", sequence: 2n } },
    160,
  );
  // Up moves cursor to 0 (mismatch); once settled, active base preserves the trailing space.
  prediction.input("\x1b[A", 170);
  const seqUp = prediction.sequence;
  prediction.delivered(seqUp, { epoch: "c", sequence: 3n }, 180);
  prediction.receive(
    { ...view(composer.project(shape, { text: "he ", cursor: 0 })!, 5n), input_ack: { epoch: "c", sequence: 3n } },
    190,
  );
  prediction.input("X", 200);
  expect(composer.inspect(prediction.surface(201)!, "codex")!.lines).toEqual(["Xhe"]);
  prediction.input("\x05", 210);
  // Trailing space preserved -> cursor lands at 4 (after "Xhe "), not 3.
  expect(composer.inspect(prediction.surface(211)!, "codex")!.cursor).toEqual({ x: 4, y: 0 });
});

test("terminal burst stream alignment recovers without stale mispredictions and keeps password prompts silent", () => {
  const prediction = new Prediction(() => 2000);
  prediction.configure("terminal");
  prediction.receive(shell("$ ", 1n), 0);

  // Burst typing after an unpredicted control key (Ctrl+U) while keys are in flight.
  prediction.input("old", 10);
  prediction.delivered(prediction.sequence, { epoch: "t", sequence: 1n }, 20);
  prediction.receive({ ...shell("$ old", 2n), input_ack: { epoch: "t", sequence: 1n } }, 30);

  prediction.input("\x15", 40);
  const seqKill = prediction.sequence;
  prediction.input("r", 50);
  const seqR = prediction.sequence;
  prediction.input("e", 60);
  prediction.input("c", 70);

  // On an already-trusted row, Ctrl+U clearing to "$ " proves the prompt floor and aligns immediately.
  prediction.delivered(seqKill, { epoch: "t", sequence: 2n }, 100);
  prediction.receive({ ...shell("$ ", 3n), input_ack: { epoch: "t", sequence: 2n } }, 110);
  expect(Bun.stripANSI(prediction.surface(111)!.lines[1]).trimEnd()).toBe("$ rec");

  // Echoed printable character ("r") confirms cleanly and retains "rec".
  prediction.delivered(seqR, { epoch: "t", sequence: 3n }, 120);
  prediction.receive({ ...shell("$ r", 4n), input_ack: { epoch: "t", sequence: 2n } }, 130);
  expect(Bun.stripANSI(prediction.surface(131)!.lines[1]).trimEnd()).toBe("$ rec");

  // Because prompt floor was proven at "$ ", Ctrl+A keeps predicting cleanly.
  prediction.input("\x01", 140);
  expect(prediction.surface(141)!.cursor).toEqual({ x: 2, y: 1 });

  // Return clears prompt trust so a subsequent no-echo Password prompt stays silent.
  prediction.input("\r", 150);
  const seqRet = prediction.sequence;
  prediction.delivered(seqRet, { epoch: "t", sequence: 4n }, 160);
  prediction.receive({ ...shell("Password: ", 5n), input_ack: { epoch: "t", sequence: 4n } }, 170);
  prediction.input("s", 180);
  expect(prediction.surface(181)).toBeNull();

  // A no-echo Password prompt must NEVER gain trust even when typing a char then Ctrl+U.
  const pw = new Prediction(() => 2000);
  pw.configure("terminal");
  pw.receive(shell("Password: ", 1n), 0);
  pw.input("a", 10);
  pw.input("\x15", 20);
  pw.delivered(pw.sequence, { epoch: "p", sequence: 1n }, 30);
  pw.receive({ ...shell("Password: ", 2n), input_ack: { epoch: "p", sequence: 1n } }, 40);
  pw.input("s", 50);
  expect(pw.surface(51)).toBeNull();
});

test("terminal proven prompt floor survives resize and resets on Return", () => {
  const prediction = new Prediction(() => 2000);
  prediction.configure("terminal");
  prediction.receive(shell("eval> old", 1n), 0);
  prediction.input("\x15", 10);
  const seqKill = prediction.sequence;
  prediction.delivered(seqKill, { epoch: "p", sequence: 1n }, 20);
  prediction.receive({ ...shell("eval> ", 2n), input_ack: { epoch: "p", sequence: 1n } }, 30);
  prediction.input("abc", 40);
  const seqAbc = prediction.sequence;
  prediction.delivered(seqAbc, { epoch: "p", sequence: 2n }, 50);
  prediction.receive({ ...shell("eval> abc", 3n), input_ack: { epoch: "p", sequence: 2n } }, 60);

  // Resize resets active state, but the proven prompt prefix and echo trust survive on the resized prompt.
  prediction.reset();
  const narrow = shell("eval> abc", 4n);
  narrow.surface.cols = 40;
  prediction.receive({ ...narrow, input_ack: { epoch: "p", sequence: 2n } }, 70);
  prediction.input("d", 80);
  expect(Bun.stripANSI(prediction.surface(81)!.lines[1]).trimEnd()).toBe("eval> abcd");
  const seqD = prediction.sequence;
  prediction.delivered(seqD, { epoch: "p", sequence: 3n }, 90);
  const narrowD = shell("eval> abcd", 5n);
  narrowD.surface.cols = 40;
  prediction.receive({ ...narrowD, input_ack: { epoch: "p", sequence: 3n } }, 100);
  prediction.input("\x01", 110);
  expect(prediction.surface(111)!.cursor).toEqual({ x: 6, y: 1 });
});

test("codex: 1-line Up mismatch recovers immediately at exact delivery and collapses trailing no-op alignment", () => {
  const { prediction, shape } = setup("codex");
  prediction.input(" ", 110);
  const seqSpace = prediction.sequence;
  prediction.delivered(seqSpace, { epoch: "u", sequence: 1n }, 120);
  prediction.receive(
    { ...view(composer.project(shape, { text: "he ", cursor: 3 })!, 3n), input_ack: { epoch: "u", sequence: 1n } },
    130,
  );
  // Press 1-line Up (uncertain), then queue typing while Up is in flight.
  prediction.input("\x1b[A", 140);
  const seqUp = prediction.sequence;
  expect(prediction.surface(141)).toBeNull();
  prediction.input("X", 150);
  // When Up's frame arrives at delivered_through === seqUp, recover immediately with queued "X" and trailing space.
  prediction.delivered(seqUp, { epoch: "u", sequence: 2n }, 160);
  prediction.receive(
    { ...view(composer.project(shape, { text: "he ", cursor: 0 })!, 4n), input_ack: { epoch: "u", sequence: 1n } },
    170,
  );
  const shown = prediction.surface(171);
  expect(shown).not.toBeNull();
  expect(composer.matches(composer.inspect(shown!, "codex")!, { text: "Xhe ", cursor: 1 })).toBe(true);

  // Ctrl+C while unseeded after a resize still lifts once a non-empty frame clears at delivered_through >= seqCancel.
  prediction.reset();
  prediction.input("\x03", 200);
  const seqCancel = prediction.sequence;
  prediction.input("r", 210);
  prediction.delivered(seqCancel, { epoch: "u", sequence: 3n }, 220);
  prediction.receive(
    { ...view(composer.project(shape, { text: "Xhe ", cursor: 1 })!, 5n), input_ack: { epoch: "u", sequence: 2n } },
    230,
  );
  expect(prediction.surface(231)).toBeNull();
  prediction.receive(
    { ...view(composer.project(shape, { text: "", cursor: 0 })!, 6n), input_ack: { epoch: "u", sequence: 2n } },
    240,
  );
  expect(composer.matches(composer.inspect(prediction.surface(241)!, "codex")!, { text: "r", cursor: 1 })).toBe(true);
});

test("Pi prediction dims speculative text starting at column 0 and predicts 1-line Down", () => {
  const white = "\x1b[0;38;2;255;255;255;48;2;0;0;0m";
  const inverse = "\x1b[0;38;2;0;0;0;48;2;255;255;255m";
  const piRule = "\x1b[0;38;2;108;108;108;48;2;0;0;0m" + "─".repeat(40) + "\x1b[0m";
  const piView = view(
    {
      pane: 1,
      cols: 40,
      rows: 7,
      lines: [
        white + " ".repeat(40) + "\x1b[0m",
        white + " ".repeat(40) + "\x1b[0m",
        piRule,
        inverse + " " + white + " ".repeat(39) + "\x1b[0m",
        piRule,
        white + "~/proj".padEnd(40) + "\x1b[0m",
        white + "0.0%  model".padEnd(40) + "\x1b[0m",
      ],
      cursor: null,
      cursor_style: "default",
    },
    1n,
  );
  const prediction = new Prediction();
  prediction.configure("pi", "pi-session", true);
  prediction.receive(piView, 0);
  prediction.input("hi", 10);
  const shown = prediction.surface(11)!;
  expect(shown).not.toBeNull();
  expect(shown.cursor).toEqual({ x: 2, y: 3 });
  expect(shown.lines[3]).toContain(palette.fg("muted") + "hi");
  // Down on a 1-line draft moves to end instead of dropping prediction.
  prediction.input("\x01", 20);
  prediction.input("\x1b[B", 30);
  expect(prediction.surface(31)!.cursor).toEqual({ x: 2, y: 3 });
});

test("confirming progress after a latency spike restores the full draft without stepping through expired edits", () => {
  // Composer: multiple pending keys expire during a spike; the very first confirming frame restores the full draft.
  const { prediction, shape } = setup("codex");
  prediction.input("l", 100);
  prediction.input("l", 150);
  prediction.input("o", 200);
  prediction.input("!", 250);
  const afterSpike = 250 + timeout_ms + 500;
  expect(prediction.surface(afterSpike)).toBeNull();
  // First delayed frame ("hel") arrives: remaining pending edits refresh so "hello!" returns immediately.
  prediction.receive(view(composer.project(shape, { text: "hel", cursor: 3 })!, 3n), afterSpike + 10);
  const restored = prediction.surface(afterSpike + 11);
  expect(restored).not.toBeNull();
  expect(composer.matches(composer.inspect(restored!, "codex")!, { text: "hello!", cursor: 6 })).toBe(true);

  // Terminal echo: same recovery after a latency spike without dropping trust or flickering step by step.
  const term = new Prediction(() => timeout_ms);
  term.configure("terminal");
  term.receive(shell("$ ", 1n), 0);
  term.input("a", 10);
  term.receive(shell("$ a", 2n), 20);
  term.input("b", 100);
  term.input("c", 150);
  term.input("d", 200);
  expect(term.surface(afterSpike)).toBeNull();
  term.receive(shell("$ ab", 3n), afterSpike + 10);
  const termRestored = term.surface(afterSpike + 11);
  expect(termRestored).not.toBeNull();
  expect(Bun.stripANSI(termRestored!.lines[1]).trimEnd()).toBe("$ abcd");
});

test("receipt-capable links hold predictions across network spikes and time out only after delivery or flight cap", () => {
  // Composer: in-flight keys survive a 10 s network spike without flickering,
  // expire promptly once delivered if the app stays silent, and still obey the 30 s flight cap.
  const { prediction, fixture, shape } = setup("codex");
  prediction.receive({ ...view(fixture.cases[1].surface, 2n), input_ack: { epoch: "link", sequence: 0n } }, 0);
  prediction.input("l", 100);
  const seqL = prediction.sequence;
  prediction.input("o", 120);
  expect(prediction.surface(10_000)).not.toBeNull();
  expect(composer.matches(composer.inspect(prediction.surface(10_000)!, "codex")!, { text: "helo", cursor: 4 })).toBe(
    true,
  );
  // Daemon confirms delivery at 10 s; if the app stays silent, the post-delivery budget retracts it.
  prediction.delivered(seqL, { epoch: "link", sequence: 1n }, 10_000);
  expect(prediction.surface(10_000 + timeout_ms - 1)).not.toBeNull();
  expect(prediction.surface(10_000 + timeout_ms)).toBeNull();
  // Once the remote catches up with "hel", the remaining undelivered "o" returns cleanly.
  prediction.receive(
    { ...view(composer.project(shape, { text: "hel", cursor: 3 })!, 3n), input_ack: { epoch: "link", sequence: 1n } },
    10_000 + timeout_ms + 50,
  );
  expect(
    composer.matches(composer.inspect(prediction.surface(10_000 + timeout_ms + 51)!, "codex")!, {
      text: "helo",
      cursor: 4,
    }),
  ).toBe(true);
  // True blackhole (never delivered): retracts at flight_timeout_ms from the key's send time.
  expect(prediction.surface(120 + flight_timeout_ms - 1)).not.toBeNull();
  expect(prediction.surface(120 + flight_timeout_ms)).toBeNull();

  // Terminal echo: same separation between network flight time and post-delivery app silence.
  const term = new Prediction(() => timeout_ms);
  term.configure("terminal");
  term.receive({ ...shell("$ ", 1n), input_ack: { epoch: "sh", sequence: 0n } }, 0);
  term.input("a", 10);
  term.delivered(term.sequence, { epoch: "sh", sequence: 1n }, 15);
  term.receive({ ...shell("$ a", 2n), input_ack: { epoch: "sh", sequence: 1n } }, 20);
  term.input("b", 100);
  const seqB = term.sequence;
  term.input("c", 120);
  expect(Bun.stripANSI(term.surface(10_000)!.lines[1]).trimEnd()).toBe("$ abc");
  term.delivered(seqB, { epoch: "sh", sequence: 2n }, 10_000);
  expect(term.surface(10_000 + timeout_ms - 1)).not.toBeNull();
  expect(term.surface(10_000 + timeout_ms)).toBeNull();
  term.receive({ ...shell("$ ab", 3n), input_ack: { epoch: "sh", sequence: 2n } }, 10_000 + timeout_ms + 50);
  expect(Bun.stripANSI(term.surface(10_000 + timeout_ms + 51)!.lines[1]).trimEnd()).toBe("$ abc");
  expect(term.surface(120 + flight_timeout_ms - 1)).not.toBeNull();
  expect(term.surface(120 + flight_timeout_ms)).toBeNull();
});
