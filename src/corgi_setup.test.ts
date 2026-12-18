import { expect, test } from "bun:test";
import { SampleLog } from "./fixtures/event_log";
import * as i18n from "./i18n";
import { Menu, items, status, type Hit } from "./corgi_setup";
import { thresholdChoices, minutesLabel } from "./workspaces_page";
import { Menu as LauncherMenu, preferred_width, preview } from "./agent_launcher";
import { Rect } from "./layout";
import * as shellPicker from "./shell_picker";
import { Preferences } from "./preferences";
import { State as ClipboardState } from "./host_clipboard";
import { Pacer } from "./frame_pacing";
import * as corgiAnimation from "./corgi_animation";
import * as km from "./keymap";
import { Worker, pane, workspace } from "./import/catalog";
import { Writer } from "./text";
import * as releaseLabel from "./release_label";
import type { Connection } from "./rpc";
import { Style } from "./palette";
import * as screen from "./fixtures/screen";
import * as settingRow from "./setting_row";

function draw(menu: Menu, cols = 100, rows = 30, now = 0, s = status(), prefs = new Preferences()): string[] {
  const w = new Writer();
  menu.drawAt(w, s, prefs, cols, rows, now);
  return screen.lines(w.s, cols, rows);
}
/** Setup opened on Clever Corgi. */
function clever(): Menu {
  const menu = Menu.open();
  menu.item = "clever_corgi";
  return menu;
}
function hits(menu: Menu, cols = 100, rows = 30, s = status(), prefs = new Preferences()): Hit[] {
  const out: Hit[] = [];
  for (let y = 0; y < rows; y++) {
    const seen = new Set<string>();
    for (let x = 0; x < cols; x++) {
      const hit = menu.hit(cols, rows, x, y, s, prefs);
      if (hit && !seen.has(JSON.stringify(hit))) {
        seen.add(JSON.stringify(hit));
        out.push(hit);
      }
    }
  }
  return out;
}
/** The open model picker's hit at the first match of `match` on screen. */
function modelHit(
  menu: Menu,
  match: RegExp,
  s: ReturnType<typeof status>,
  prefs: Preferences,
  cols = 100,
  rows = 30,
): Hit {
  const shown = draw(menu, cols, rows, 0, s, prefs),
    y = shown.findIndex(row => match.test(row));
  expect(y).toBeGreaterThanOrEqual(0);
  const x = shown[y].search(match),
    hit = menu.hit(cols, rows, x, y, s, prefs);
  expect(hit).toEqual({ models: { x, y } });
  return hit!;
}

const no_setup_rpc: Pick<Connection, "call"> = {
  call: async () => {
    throw new Error("Unexpected setup RPC");
  },
};

test("entering a visible Clever Corgi pane starts discovery asynchronously, not on each picker open", async () => {
  const menu = clever(),
    s = status(),
    prefs = new Preferences(),
    requests: string[] = [],
    conn = {
      async call(op: string, ..._args: unknown[]) {
        requests.push(op);
        return new Promise<never>(() => {});
      },
    };
  await menu.poll(conn, 100, 30);
  expect(requests).toEqual(["inference.configure"]);
  await menu.poll(conn, 100, 30);
  menu.enter(s, prefs);
  menu.enter(s, prefs);
  await menu.poll(conn, 100, 30);
  menu.back();
  menu.enter(s, prefs);
  await menu.poll(conn, 100, 30);
  expect(requests).toHaveLength(1);
  menu.back();
  menu.item = "keyboard";
  await menu.poll(conn, 100, 30);
  menu.item = "clever_corgi";
  await menu.poll(conn, 100, 30);
  expect(requests).toHaveLength(2);
});

test("narrow setup doesn't discover models until Clever Corgi's options are actually visible", async () => {
  const menu = Menu.open(),
    s = status(),
    prefs = new Preferences(),
    requests: string[] = [],
    conn = {
      async call(op: string, ..._args: unknown[]) {
        requests.push(op);
        return new Promise<never>(() => {});
      },
    };
  await menu.poll(conn, 50, 30);
  expect(requests).toHaveLength(0);
  menu.item = "keyboard";
  menu.openOptions(s, prefs);
  await menu.poll(conn, 50, 30);
  expect(requests).toHaveLength(0);
  menu.item = "clever_corgi";
  await menu.poll(conn, 50, 30);
  expect(requests).toEqual(["inference.configure"]);
});

test("setup keeps its options while aiming diagonally across list rows and gaps", async () => {
  const menu = Menu.open(),
    s = status(),
    prefs = new Preferences();
  const hover = (x: number, y: number, now: number) => menu.hover(100, 30, x, y, s, prefs, now);
  hover(15, 3, 0);
  // Resting on the selected row does not spend the crossing's grace period.
  await menu.poll(no_setup_rpc, 100, 30, 1000);
  for (const [x, y, now] of [
    [22, 4, 1100],
    [28, 5, 1200],
    [30, 6, 1300],
    [34, 7, 1400],
  ]) {
    hover(x, y, now);
    expect(menu.item).toBe("ui_style");
  }
  // The divider and blank space in the options cancel a pending list hover.
  hover(35, 7, 1450);
  hover(36, 7, 1500);
  expect(await menu.poll(no_setup_rpc, 100, 30, 2000)).toBe(false);
  expect(menu.item).toBe("ui_style");
  // Up and to the right, toward Resources' options, crosses Shell.
  hover(25, 14, 2100);
  expect(menu.item).toBe("readings");
  hover(28, 12, 2200);
  expect(menu.item).toBe("readings");
  hover(36, 7, 2300);
  expect(menu.item).toBe("readings");
});

test("setup selects the crossed row when the pointer pauses", async () => {
  const menu = Menu.open(),
    s = status(),
    prefs = new Preferences();
  menu.hover(100, 30, 15, 3, s, prefs, 0);
  menu.hover(100, 30, 22, 4, s, prefs, 100);
  expect(await menu.poll(no_setup_rpc, 100, 30, 399)).toBe(false);
  expect(menu.item).toBe("ui_style");
  expect(await menu.poll(no_setup_rpc, 100, 30, 400)).toBe(true);
  expect(menu.item).toBe("workspaces");
});

test("vertical setup browsing selects every row immediately in both directions", async () => {
  const menu = Menu.open(),
    s = status(),
    prefs = new Preferences();
  for (const [y, item] of [
    [3, "ui_style"],
    [4, "workspaces"],
    [5, "theme"],
    [4, "workspaces"],
    [3, "ui_style"],
  ] as const) {
    menu.hover(100, 30, 15, y, s, prefs, 100);
    expect(menu.item).toBe(item);
  }
  expect(await menu.poll(no_setup_rpc, 100, 30, 500)).toBe(false);
});

test("setup keeps its options across the single-cell steps a terminal reports", () => {
  const menu = Menu.open(),
    s = status(),
    prefs = new Preferences();
  let now = 0;
  menu.hover(100, 30, 15, 7, s, prefs, now);
  // Two columns right, then a row straight down, until Keymap's options.
  for (let x = 16, y = 7; x <= 36; x++) {
    menu.hover(100, 30, x, y, s, prefs, (now += 16));
    if (x % 2 === 1 && x < 35) menu.hover(100, 30, x, ++y, s, prefs, (now += 16));
    expect(menu.item).toBe("keyboard");
  }
});

test("setup tells a column of drift down the list from a turn toward the options", () => {
  const s = status(),
    prefs = new Preferences();
  for (const [steps, item] of [
    // Drifting a column right on the way down the list keeps browsing.
    [
      [
        [16, 9, 45],
        [16, 10, 60],
      ],
      "agents",
    ],
    // Pausing on the row first, or moving two columns right, turns toward the options.
    [
      [
        [16, 9, 500],
        [16, 10, 516],
      ],
      "clever_corgi",
    ],
    [
      [
        [16, 9, 40],
        [17, 9, 50],
        [17, 10, 60],
      ],
      "clever_corgi",
    ],
  ] as const) {
    const menu = Menu.open();
    menu.hover(100, 30, 15, 7, s, prefs, 0);
    menu.hover(100, 30, 15, 9, s, prefs, 30);
    for (const [x, y, now] of steps) menu.hover(100, 30, x, y, s, prefs, now);
    expect(menu.item).toBe(item);
  }
});

test("turning straight down drops the setup guard on the second row", async () => {
  const menu = Menu.open(),
    s = status(),
    prefs = new Preferences();
  menu.hover(100, 30, 15, 3, s, prefs, 0);
  menu.hover(100, 30, 16, 3, s, prefs, 100);
  // One step straight down may be the path bending toward the options.
  menu.hover(100, 30, 16, 4, s, prefs, 150);
  expect(menu.item).toBe("ui_style");
  menu.hover(100, 30, 16, 5, s, prefs, 200);
  expect(menu.item).toBe("theme");
  expect(await menu.poll(no_setup_rpc, 100, 30, 500)).toBe(false);
});

/** A pointer's single-cell reports along a straight line between two cells. */
function walk(x0: number, y0: number, x1: number, y1: number): [number, number][] {
  const out: [number, number][] = [],
    n = 64 * Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
  for (let i = 1; i <= n; i++) {
    const x = Math.floor(x0 + 0.5 + ((x1 - x0) * i) / n),
      y = Math.floor(y0 + 0.5 + ((y1 - y0) * i) / n),
      [lx, ly] = out.at(-1) ?? [x0, y0];
    if (x !== lx || y !== ly) out.push([x, y]);
  }
  return out;
}

test("setup aims only at the options a click acts on", () => {
  const s = status(),
    prefs = new Preferences();
  const rows = draw(Menu.open(), 100, 30, 0, s, prefs);
  for (const [y, kept] of [
    [rows.findIndex(row => row.includes("○ All agents")), true],
    [rows.findIndex(row => row.includes("Release notes")), false],
  ] as const) {
    const menu = Menu.open();
    menu.hover(100, 30, 15, 3, s, prefs, 0);
    menu.hover(100, 30, 16, 3, s, prefs, 200);
    let now = 200;
    for (const [x, row] of walk(16, 3, 35, y)) menu.hover(100, 30, x, row, s, prefs, (now += 16));
    expect(menu.item === "ui_style").toBe(kept);
  }
  // Terminal capabilities has nothing to click, so nothing guards it.
  const menu = Menu.open();
  menu.hover(100, 30, 15, 16, s, prefs, 0);
  expect(menu.item).toBe("terminal");
  menu.hover(100, 30, 22, 12, s, prefs, 100);
  expect(menu.item).toBe("shell");
});

test("setup stops guarding when moving away, leaving the frame, or resizing", async () => {
  const s = status(),
    prefs = new Preferences();
  for (const end of ["back", "outside", "resize", "vertical"] as const) {
    const menu = Menu.open();
    menu.hover(100, 30, 15, 3, s, prefs, 0);
    menu.hover(100, 30, 22, 4, s, prefs, 100);
    switch (end) {
      case "back":
        menu.hover(100, 30, 21, 4, s, prefs, 200);
        break;
      case "outside":
        menu.hover(100, 30, 0, 0, s, prefs, 200);
        break;
      case "resize":
        menu.hover(102, 30, 23, 4, s, prefs, 200);
        break;
      case "vertical":
        menu.hover(100, 30, 15, 3, s, prefs, 150);
        menu.hover(100, 30, 15, 7, s, prefs, 200);
        break;
    }
    expect(menu.item).toBe(end === "outside" ? "ui_style" : end === "vertical" ? "keyboard" : "workspaces");
    expect(await menu.poll(no_setup_rpc, 100, 30, 500)).toBe(false);
  }
});

test("setup clicks and keyboard navigation override a guarded hover", async () => {
  const s = status(),
    prefs = new Preferences();
  for (const action of ["click", "move", "options"] as const) {
    const menu = Menu.open();
    menu.hover(100, 30, 15, 3, s, prefs, 0);
    menu.hover(100, 30, 28, 5, s, prefs, 100);
    if (action === "click") menu.click({ item: "shell" }, s, prefs);
    else if (action === "move") menu.move(true, s, prefs);
    else menu.openOptions(s, prefs);
    expect(await menu.poll(no_setup_rpc, 100, 30, 500)).toBe(false);
    expect(menu.item).toBe(action === "click" ? "shell" : action === "move" ? "workspaces" : "ui_style");
  }
});

test("resizing setup cancels a pending row even without further pointer motion", async () => {
  const menu = Menu.open(),
    s = status(),
    prefs = new Preferences();
  menu.hover(100, 30, 15, 3, s, prefs, 0);
  menu.hover(100, 30, 22, 4, s, prefs, 100);
  expect(await menu.poll(no_setup_rpc, 60, 30, 500)).toBe(false);
  expect(menu.item).toBe("ui_style");
});

test("single-column setup hovers immediately", () => {
  const menu = Menu.open(),
    s = status(),
    prefs = new Preferences();
  menu.hover(60, 30, 15, 3, s, prefs, 0);
  menu.hover(60, 30, 22, 4, s, prefs, 100);
  expect(menu.item).toBe("workspaces");
});

test("setup lists every setting beside the selected one's options", () => {
  const menu = clever();
  const rows = draw(menu, 100, 30, 0, status({ choice: "claude" }));
  const top = rows.findIndex(row => row.includes("Corgi setup"));
  expect(rows[top].indexOf("╭")).toBe(8);
  expect(rows[top + 2]).toMatch(/UI Style\s+│\s+Clever Corgi/);
  expect(rows.join("\n")).not.toContain("Compact sidebar");
  expect(rows.join("\n")).toMatch(/Model +● Claude ▾/);
  for (const use of ["Activity summaries", "Worktree briefs", "Smart Links", "Auto-retry capacity errors"])
    expect(rows.join("\n")).toMatch(new RegExp(`${use} +● On`));
  expect(rows.join("\n")).toContain("↑↓ move   enter choose   esc close");
  // List rows and options are clickable, in order.
  const s = status({ choice: "claude" });
  const found = hits(menu, 100, 30, s);
  expect(found.filter(hit => "item" in hit)).toEqual(items.map(item => ({ item })));
  expect(found.filter(hit => "option" in hit)).toEqual([0, 1, 2, 3, 4].map(option => ({ option })));
  expect(menu.hit(100, 30, 0, 0, s, new Preferences())).toBeNull();
  expect(menu.contains(100, 30, 50, top + 1)).toBe(true);
  // Too small for the frame: nothing draws.
  expect(draw(menu, 20, 8).join("").trim()).toBe("");
});

test("the top border says when the build was made and links its commit", () => {
  const menu = clever(),
    s = status(),
    prefs = new Preferences(),
    commit = "be82c7b9090a" + "0".repeat(28);
  menu.release = releaseLabel.of("0.1.0-dev", commit, new Date(2026, 8, 25, 18, 30).toISOString());
  let rows = draw(menu, 100, 30, 0, s, prefs);
  const top = rows.findIndex(row => row.includes("Corgi setup"));
  expect(rows[top]).toMatch(/Corgi setup ─+┬─+ Build: 2026-09-25 18:30 · be82c7b ─╮/);
  const w = new Writer();
  menu.drawAt(w, s, prefs, 100, 30, 0);
  expect(w.s).toContain(`\x1b]8;;https://github.com/tals/corgi/commit/${commit}\x1b\\\x1b[4mbe82c7b`);
  // Only the commit takes a click, which opens it.
  const x = rows[top].indexOf("be82c7b"),
    url = `https://github.com/tals/corgi/commit/${commit}`;
  expect(menu.hit(100, 30, x - 2, top, s, prefs)).toBeNull();
  expect(menu.hit(100, 30, x + 6, top, s, prefs)).toEqual({ url });
  expect(menu.hit(100, 30, x + 7, top, s, prefs)).toBeNull();
  expect(menu.click({ url }, s, prefs)).toEqual({ kind: "open", url });
  // A development build's dirty mark sits outside the link.
  menu.release = releaseLabel.of("0.1.0-dev", "0123abcdef45-dirty", new Date(2026, 9, 12, 14, 3).toISOString());
  rows = draw(menu, 100, 30, 0, s, prefs);
  expect(rows[top]).toContain("─ Build: 2026-10-12 14:03 · 0123abc-dirty ─╮");
  // A narrow frame keeps the crumb and drops the release.
  menu.release = releaseLabel.of("20260925T183012Z-be82c7b9090a", commit);
  menu.openOptions(s, prefs);
  rows = draw(menu, 50, 30, 0, s, prefs);
  expect(rows.join("\n")).toContain("Corgi setup › Clever Corgi");
  expect(rows.join("\n")).not.toContain("be82c7b");
});

test("translated setup titles and chart labels leave their borders intact", () => {
  const previous = i18n.language();
  try {
    for (const language of i18n.locales) {
      i18n.setLanguage(language);
      const menu = clever(),
        s = status(),
        prefs = new Preferences();
      menu.openOptions(s, prefs);
      expect(draw(menu, 50, 30, 0, s, prefs).join("\n")).toContain(`${i18n.t`Corgi setup`} › ${i18n.t`Clever Corgi`}`);
      menu.item = "terminal";
      menu.pacing = new Pacer();
      menu.pacing.stamp(1000);
      menu.pacing.answered(1024);
      const axis = draw(menu, 80, 40, 0, s, prefs).find(row => row.includes("└─"))!;
      expect(axis).toContain(i18n.t` now`);
      expect(axis.slice(axis.indexOf(i18n.t` now`) + i18n.t` now`.length)).toMatch(/^\s*│\s*$/);
    }
  } finally {
    i18n.setLanguage(previous);
  }
});

test("Model opens the prompt's model picker on the choice in use, and Left closes it", () => {
  const menu = clever(),
    prefs = new Preferences(),
    s = status({
      choice: "codex",
      provider: "codex",
      model: "gpt-6-luna",
      models: { codex: "gpt-6-luna", claude: "claude-haiku-5-5" },
    });
  expect(menu.enter(s, prefs)).toBeNull();
  expect(menu.focus).toBe("options");
  expect(menu.cursor).toBe(0);
  expect(draw(menu, 100, 30, 0, s, prefs).join("\n")).toContain("enter change");
  expect(menu.modelSearch()).toBeNull();
  expect(menu.enter(s, prefs)).toBeNull();
  const rows = draw(menu, 100, 30, 0, s, prefs),
    top = rows.findIndex(row => row.includes("✦  Auto"));
  // The search field, Auto, then the model in use under its agent, highlighted, and a quick
  // one on the other agent. Each is its agent's own choice for now, which picking it follows.
  expect(rows.slice(top - 2, top + 6).map(row => row.slice(26, 90))).toEqual([
    "╭──────────────────────────────────────────────────────────────╮",
    "│  /  Search models, agents and accounts             2 models  │",
    "│ ✦  Auto                                   Follow your agents │",
    "│ †  Codex                                                     │",
    "│      ✓ GPT-6 Luna                                       auto │",
    "│ *  Claude                                                    │",
    "│        Haiku 5.5                                        auto │",
    "╰─ ⏎ pick · esc close ─────────────────────────────────────────╯",
  ]);
  // Turning things off is up to each use's own switch.
  expect(rows.join("\n")).not.toContain("No summaries");
  expect(rows.join("\n")).toContain("/ search   ↑↓ move   enter use   ← back   esc close");
  expect(menu.modelSearch()?.name()).toBe("");
  // The model in use has nothing to apply, and picking closes the picker.
  expect(menu.enter(s, prefs)).toBeNull();
  expect(menu.modelSearch()).toBeNull();
  // Keys wrap past either end; Space picks too.
  menu.enter(s, prefs);
  menu.move(true, s, prefs);
  expect(menu.enter(s, prefs)).toEqual({ kind: "summaries", choice: "claude" });
  menu.enter(s, prefs);
  menu.move(false, s, prefs);
  expect(menu.key(32)).toBe(false);
  expect(menu.enter(s, prefs)).toEqual({ kind: "summaries", choice: "auto" });
  menu.enter(s, prefs);
  // A click on the search field starts a search rather than picking.
  expect(menu.click(modelHit(menu, /Search models/, s, prefs), s, prefs)).toBeNull();
  expect(draw(menu, 100, 30, 0, s, prefs).join("\n")).toContain("esc back");
  expect(menu.back()).toBe(true);
  expect(menu.modelSearch()?.name()).toBe("");
  // Clicks open it and choose.
  expect(menu.back()).toBe(true);
  const row = hits(menu, 100, 30, s, prefs).find(hit => "option" in hit && hit.option === 0)!;
  expect(menu.click(row, s, prefs)).toBeNull();
  expect(menu.click(modelHit(menu, /Haiku 5\.5/, s, prefs), s, prefs)).toEqual({ kind: "summaries", choice: "claude" });
  // A click elsewhere in setup only closes it.
  menu.enter(s, prefs);
  expect(menu.click({ item: "theme" }, s, prefs)).toBeNull();
  expect(menu.item).toBe("clever_corgi");
  expect(menu.modelSearch()).toBeNull();
  // Left closes the picker, then returns to the list.
  menu.enter(s, prefs);
  expect(menu.sequence("\x1b[D")).toBe(false);
  expect(menu.back()).toBe(true);
  expect(menu.focus).toBe("options");
  expect(draw(menu, 100, 30, 0, s, prefs).join("\n")).not.toContain("✦");
  // The options wrap too: the model, two uses, Smart Links and auto-retry.
  menu.move(true, s, prefs);
  expect(menu.cursor).toBe(1);
  for (let i = 0; i < 6; i++) menu.move(true, s, prefs, false);
  expect(menu.cursor).toBe(4);
  menu.move(true, s, prefs);
  expect(menu.cursor).toBe(0);
  expect(menu.back()).toBe(true);
  expect(menu.back()).toBe(false);
  menu.move(true, s, prefs);
  expect(menu.item).toBe("agents");
  for (let i = 0; i < 20; i++) menu.move(true, s, prefs, false);
  expect(menu.item).toBe(items.at(-1)!);
  menu.move(true, s, prefs);
  expect(menu.item).toBe("ui_style");
  menu.move(false, s, prefs);
  expect(menu.item).toBe(items.at(-1)!);
});

test("typing and pasting search every model of every account; Esc leaves the search first", () => {
  const menu = clever(),
    prefs = new Preferences();
  const available = Array.from({ length: 30 }, (_, i) => ({
    provider: "pi",
    model: `custom/model-${i}`,
    name: `Model ${i}`,
    account: "/pi/work",
    account_name: "Work",
  }));
  const s = status({ choice: "pi", provider: "pi", model: "custom/model-0", account: "/pi/work", available });
  menu.enter(s, prefs);
  menu.enter(s, prefs);
  let text = draw(menu, 100, 30, 0, s, prefs).join("\n");
  expect(text).toContain("32 models");
  expect(text).not.toContain("Model 29");
  for (const byte of Buffer.from("WORK model-29")) expect(menu.key(byte)).toBe(true);
  expect(menu.modelSearch()?.name()).toBe("WORK model-29");
  text = draw(menu, 100, 30, 0, s, prefs).join("\n");
  expect(text).toContain("Model 29");
  expect(text).not.toContain("Model 28");
  expect(text).toContain("1 of 32");
  expect(text).toContain("type search   ↑↓ move   enter use   esc back");
  expect(menu.enter(s, prefs)).toEqual({
    kind: "summaries",
    choice: "pi",
    model: "custom/model-29",
    account: "/pi/work",
  });
  // A pasted line searches, its break a space.
  menu.enter(s, prefs);
  for (const byte of Buffer.from("no-such\nmodel")) menu.paste(byte);
  expect(menu.modelSearch()?.name()).toBe("no-such model");
  expect(draw(menu, 100, 30, 0, s, prefs).join("\n")).toContain("No models match");
  expect(menu.escape(s, prefs)).toBe(true);
  expect(menu.modelSearch()?.name()).toBe("");
  expect(draw(menu, 100, 30, 0, s, prefs).join("\n")).toContain("⏎ pick · esc close");
  // Outside a search, Esc is setup's, which closes.
  expect(menu.escape(s, prefs)).toBe(false);
  // Left keeps a search, and leaves an empty one.
  menu.key(47);
  menu.key("m".charCodeAt(0));
  expect(menu.sequence("\x1b[D")).toBe(true);
  menu.key(127);
  expect(menu.sequence("\x1b[D")).toBe(false);
});

test("the wheel scrolls a long search, and hovers and clicks pick the model under the pointer", () => {
  const menu = clever(),
    prefs = new Preferences(),
    s = status({
      choice: "pi",
      provider: "pi",
      model: "openai-codex/model-0",
      account: "/personal",
      selection: { provider: "pi", model: "openai-codex/model-0", account: "/personal" },
      available: Array.from({ length: 40 }, (_, i) => ({
        provider: "pi",
        model: `${i === 0 ? "openai-codex" : "github-copilot"}/model-${i}`,
        name: `Model ${i}`,
        account: i === 0 ? "/personal" : "/work",
        account_name: i === 0 ? "personal@example.com" : "work@example.com",
        plan: i === 0 ? "Pro 500" : "Business",
        subscription: true,
      })),
    });
  menu.enter(s, prefs);
  menu.enter(s, prefs);
  for (const byte of Buffer.from("work")) menu.key(byte);
  let rows = draw(menu, 100, 24, 0, s, prefs);
  expect(rows.join("\n")).not.toContain("Model 20");
  // A source's heading says where its models are routed, who it's signed in as and the plan.
  expect(rows.join("\n")).toMatch(/π  Pi · GitHub Copilot\s+work@example\.com\s+Business/);
  for (let i = 0; i < 12; i++) menu.move(true, s, prefs, false);
  rows = draw(menu, 100, 24, 0, s, prefs);
  expect(rows.join("\n")).toContain("Model 20");
  const y = rows.findIndex(row => /Model 20\b/.test(row));
  menu.hover(100, 24, rows[y].indexOf("Model 20"), y, s, prefs);
  expect(menu.enter(s, prefs)).toEqual({
    kind: "summaries",
    choice: "pi",
    model: "github-copilot/model-20",
    account: "/work",
  });
  menu.enter(s, prefs);
  for (const byte of Buffer.from("work")) menu.key(byte);
  draw(menu, 100, 24, 0, s, prefs);
  for (let i = 0; i < 12; i++) menu.move(true, s, prefs, false);
  expect(menu.click(modelHit(menu, /Model 21\b/, s, prefs, 100, 24), s, prefs)).toEqual({
    kind: "summaries",
    choice: "pi",
    model: "github-copilot/model-21",
    account: "/work",
  });
});

test("headers show each agent's mark and its account's plan and limits; rows what's true of the model alone", () => {
  const menu = clever(),
    prefs = new Preferences(),
    s = status({
      choice: "codex",
      models: { codex: "gpt-6-luna", claude: "claude-haiku-5-5" },
      available: [
        {
          provider: "pi",
          model: "openai-codex/luna",
          name: "GPT-6 Luna",
          account: "",
          account_name: "Personal",
          plan: "Pro 500",
          subscription: true,
        },
        {
          provider: "opencode2",
          model: "github-copilot/flash",
          name: "MAI-Code-1.1-Flash",
          account: "",
          account_name: "Work",
          plan: "Business",
          subscription: true,
        },
      ],
    });
  menu.agents = new LauncherMenu();
  menu.agents.preview = preview({
    options: {
      codex: {
        account: "Personal",
        plan: "Pro",
        signed_in: true,
        limits: {
          windows: [
            { minutes: 10080, used: 48 },
            { minutes: 300, used: 12 },
          ],
        },
      },
      claude: { account: "Work", signed_in: true, limits: "metered" },
    },
  });
  menu.enter(s, prefs);
  menu.enter(s, prefs);
  const rows = draw(menu, 100, 30, 0, s, prefs),
    top = rows.findIndex(row => row.includes("✦  Auto"));
  // A routed source heads its models as its agent does, so the columns make room for its name.
  expect(rows.slice(top, top + 9).map(row => row.slice(26, 90))).toEqual([
    "│ ✦  Auto                                   Follow your agents │",
    "│ †  Codex                           Pro       5h 12% · 7d 48% │",
    "│      ✓ GPT-6 Luna                                       auto │",
    "│ *  Claude                                            Metered │",
    "│        Haiku 5.5                                        auto │",
    "│ π  Pi · OpenAI Codex               Pro 500                   │",
    "│        GPT-6 Luna                                       auto │",
    "│ o  OpenCode · GitHub Copilot       Business                  │",
    "│        MAI-Code-1.1-Flash                               auto │",
  ]);
  const writer = new Writer();
  menu.drawAt(writer, s, prefs, 100, 30, 0);
  expect(writer.s).toContain(new Style({ fg: "strong", bg: "selected" }).sgr() + "GPT-6 Luna");
});

test("a launcher account that is signed out says so in its brief", () => {
  const menu = clever(),
    prefs = new Preferences(),
    s = status({ choice: "claude", models: { codex: "gpt-6-luna" } });
  menu.agents = new LauncherMenu();
  menu.agents.preview = preview({
    options: {
      codex: { plan: "Pro", signed_in: true, limits: { windows: [{ minutes: 300, used: 30 }, null] } },
      claude: { signed_in: false },
    },
  });
  menu.enter(s, prefs);
  menu.enter(s, prefs);
  const text = draw(menu, 100, 30, 0, s, prefs).join("\n");
  expect(text).toMatch(/\*  Claude\s+Signed out │/);
  expect(text).toMatch(/Haiku 5\.5\s+auto │/);
  expect(text).toMatch(/†  Codex\s+Pro\s+5h 30% │/);
  expect(text).toMatch(/GPT-6 Luna\s+auto │/);
});

test("a provider's recommended model follows the provider's choice, and picking it again stops keeping to one", () => {
  const prefs = new Preferences(),
    available = [
      {
        provider: "claude",
        model: "claude-haiku-5-5",
        name: "Haiku 5.5",
        account: "",
        ready: true,
        subscription: true,
      },
      { provider: "claude", model: "claude-sonnet-5-5", name: "Sonnet 5.5", account: "", subscription: true },
      { provider: "claude", model: "claude-opus-5-5", name: "Opus 5.5", account: "", subscription: true },
    ],
    pinned = (model: string) =>
      status({
        choice: "claude",
        provider: "claude",
        model,
        launches: { claude: 2 },
        selection: { provider: "claude", model, account: "" },
        available,
      }),
    open = (s: ReturnType<typeof status>) => {
      const menu = clever();
      menu.enter(s, prefs);
      menu.enter(s, prefs);
      return menu;
    };
  // Kept to Opus, Haiku follows Claude's choice.
  let s = pinned("claude-opus-5-5"),
    menu = open(s);
  let rows = draw(menu, 100, 30, 0, s, prefs);
  // The plan is the account's, on its header; "auto" is Haiku's alone.
  expect(rows.find(row => row.includes("✓ "))).toMatch(/✓ Opus 5\.5\s+│/);
  expect(rows.join("\n")).toMatch(/\*  Claude\s+Plan │/);
  expect(rows.join("\n")).toMatch(/Haiku 5\.5\s+auto │/);
  expect(menu.click(modelHit(menu, /Haiku 5\.5/, s, prefs), s, prefs)).toEqual({ kind: "summaries", choice: "claude" });
  menu.enter(s, prefs);
  for (const byte of Buffer.from("sonnet")) menu.key(byte);
  expect(menu.enter(s, prefs)).toEqual({
    kind: "summaries",
    choice: "claude",
    model: "claude-sonnet-5-5",
    account: "",
  });
  // Following Claude, Haiku is in use; Opus keeps to Opus.
  s = status({ choice: "claude", provider: "claude", model: "claude-haiku-5-5", available });
  menu = open(s);
  rows = draw(menu, 100, 30, 0, s, prefs);
  expect(rows.find(row => row.includes("✓ "))).toMatch(/✓ Haiku 5\.5\s+auto │/);
  expect(menu.enter(s, prefs)).toBeNull();
  menu.enter(s, prefs);
  for (const byte of Buffer.from("opus")) menu.key(byte);
  expect(menu.enter(s, prefs)).toEqual({ kind: "summaries", choice: "claude", model: "claude-opus-5-5", account: "" });
  // Kept to Haiku by name, picking Haiku goes back to following.
  s = pinned("claude-haiku-5-5");
  menu = open(s);
  draw(menu, 100, 30, 0, s, prefs);
  expect(menu.enter(s, prefs)).toEqual({ kind: "summaries", choice: "claude" });
});

test("named accounts list their own models, and a pick carries the account", () => {
  const menu = clever(),
    prefs = new Preferences(),
    s = status({
      choice: "claude",
      provider: "claude",
      model: "haiku",
      account: "/claude/nvidia",
      models: { claude: "haiku", codex: "gpt-6-luna" },
    });
  menu.agents = new LauncherMenu();
  menu.agents.preview = preview({
    accounts: [
      {
        provider: "claude",
        account: "/claude/nvidia",
        name: "nvidia",
        option: { account: "Work", plan: "API", limits: "metered", signed_in: true },
      },
      {
        provider: "codex",
        account: "/codex/nvidia",
        name: "nvidia",
        option: { account: "Personal", limits: "metered", signed_in: true, model: "nvidia/kimi-k3" },
      },
    ],
  });
  menu.enter(s, prefs);
  menu.enter(s, prefs);
  // The model in use, under its account, comes first after Auto.
  let rows = draw(menu, 100, 40, 0, s, prefs);
  const y = rows.findIndex(row => row.includes("✓ Haiku"));
  expect(rows[y - 2]).toMatch(/\*  Claude\s+│/);
  expect(rows[y - 1]).toMatch(/ Work\s+API\s+│/);
  for (const byte of Buffer.from("nvidia Codex")) menu.key(byte);
  rows = draw(menu, 100, 40, 0, s, prefs);
  expect(rows.join("\n")).toMatch(/†  Codex · Personal\s+Metered │/);
  expect(rows.join("\n")).toMatch(/GPT-6 Luna/);
  expect(rows.join("\n")).not.toContain("Haiku");
  expect(menu.enter(s, prefs)).toEqual({
    kind: "summaries",
    choice: "codex",
    model: "gpt-6-luna",
    account: "/codex/nvidia",
  });
});

test("suggestions are cheap models, with heavier ones a search away", () => {
  for (const provider of ["codex", "claude"] as const) {
    const menu = clever(),
      prefs = new Preferences(),
      available = ["", "/nvidia"].flatMap(account =>
        Array.from({ length: 8 }, (_, i) => ({
          provider,
          account,
          model: `model-${i}`,
          name: i === 0 ? "Heavy chat model" : i === 7 ? "Cheap model" : `Mid model ${i}`,
          account_name: account ? "work@example.com" : "personal@example.com",
          subscription: !account,
          input_cost: i === 1 ? null : 8 - i,
          output_cost: i === 1 ? null : 5 * (8 - i),
        })),
      ),
      s = status({ choice: "auto", provider, launches: { [provider]: 3 }, available });
    menu.agents = new LauncherMenu();
    menu.agents.preview = preview({
      accounts: [
        {
          provider,
          account: "/nvidia",
          name: "nvidia",
          option: { model: "model-0", model_name: "Heavy chat model", limits: "metered", signed_in: true },
        },
      ],
    });
    menu.enter(s, prefs);
    menu.enter(s, prefs);
    let text = draw(menu, 100, 40, 0, s, prefs).join("\n");
    expect(text).toMatch(/✦  Auto\s+Follow (Codex|Claude) │/);
    expect(text).toContain("Cheap model");
    expect(text).not.toContain("Heavy chat model");
    for (const byte of Buffer.from("nvidia Heavy")) menu.key(byte);
    text = draw(menu, 100, 40, 0, s, prefs).join("\n");
    expect(text).toMatch(/Codex|Claude/);
    expect(text).toMatch(/ · nvidia\s+Metered │/);
    expect(text).toMatch(/        Heavy chat model\s+│/);
    expect(menu.enter(s, prefs)).toEqual({ kind: "summaries", choice: provider, model: "model-0", account: "/nvidia" });
  }
});

test("a selected native account's model does not leak into the default account row", () => {
  const menu = clever(),
    prefs = new Preferences(),
    s = status({
      choice: "codex",
      provider: "codex",
      model: "nvidia/kimi-k3",
      account: "/codex/nvidia",
      selection: { provider: "codex", model: "nvidia/kimi-k3", account: "/codex/nvidia" },
      models: { codex: "nvidia/kimi-k3" },
    });
  menu.agents = new LauncherMenu();
  menu.agents.preview = preview({
    accounts: [{ provider: "codex", account: "/codex/nvidia", name: "nvidia", option: { model: "nvidia/kimi-k3" } }],
  });
  menu.enter(s, prefs);
  menu.enter(s, prefs);
  const rows = draw(menu, 100, 40, 0, s, prefs);
  const y = rows.findIndex(row => row.includes("✓ nvidia/kimi-k3"));
  expect(rows[y - 1]).toMatch(/ nvidia\s+│/);
  expect(rows[y - 2]).toMatch(/†  Codex\s+│/);
  expect(menu.click(modelHit(menu, /GPT-6 Luna/, s, prefs, 100, 40), s, prefs)).toEqual({
    kind: "summaries",
    choice: "codex",
  });
});

test("a heavy explicit default selection doesn't become another native account's inference default", () => {
  for (const [provider, heavy, cheap] of [
    ["codex", "gpt-6-astra", "gpt-6-luna"],
    ["claude", "claude-opus-5-5[1m]", "claude-haiku-5-5"],
  ] as const) {
    const menu = clever(),
      prefs = new Preferences(),
      s = status({
        choice: provider,
        provider,
        model: heavy,
        models: { [provider]: heavy },
        selection: { provider, model: heavy, account: "" },
      });
    menu.agents = new LauncherMenu();
    menu.agents.preview = preview({
      accounts: [{ provider, account: "/nvidia", name: "nvidia", option: { model: heavy, limits: "metered" } }],
    });
    menu.enter(s, prefs);
    menu.enter(s, prefs);
    for (const byte of Buffer.from("nvidia")) menu.key(byte);
    draw(menu, 100, 30, 0, s, prefs);
    expect(menu.enter(s, prefs)).toEqual({ kind: "summaries", choice: provider, model: cheap, account: "/nvidia" });
  }
});

test("cached models stay listed while catalogs refresh, and arrive in an open picker", () => {
  const menu = clever(),
    prefs = new Preferences(),
    loading = status({ choice: "pi", provider: "pi", loading: true });
  menu.enter(loading, prefs);
  menu.enter(loading, prefs);
  let text = draw(menu, 100, 40, 0, loading, prefs).join("\n");
  expect(text).toContain("GPT-6 Luna");
  expect(text).not.toContain("Cached model");
  menu.move(true, loading, prefs);
  const cached = status({
    choice: "pi",
    provider: "pi",
    loading: true,
    available: [
      { provider: "pi", model: "custom/cached", name: "Cached model", account: "", ready: true },
      { provider: "opencode2", model: "custom/old", name: "Older model", account: "", ready: false },
      { provider: "omp", model: "custom/omp", name: "omp model", account: "", ready: true },
    ],
  });
  text = draw(menu, 100, 40, 0, cached, prefs).join("\n");
  expect(text).toContain("Cached model");
  expect(text).not.toMatch(/checking|Checking|Fetching/);
  for (const byte of Buffer.from("older")) menu.key(byte);
  expect(draw(menu, 100, 40, 0, cached, prefs).join("\n")).toMatch(/OpenCode · custom[^]*Older model\s+Check failed │/);
  expect(menu.enter(cached, prefs)).toEqual({
    kind: "summaries",
    choice: "opencode2",
    model: "custom/old",
    account: "",
  });
  menu.enter(cached, prefs);
  for (const byte of Buffer.from("cached")) menu.key(byte);
  draw(menu, 100, 40, 0, cached, prefs);
  // The model in use has nothing to apply.
  expect(menu.enter(cached, prefs)).toBeNull();
});

test("a narrow frame clips names inside the picker without crossing its borders", () => {
  const prefs = new Preferences(),
    s = status({
      available: [
        {
          provider: "pi",
          model: "a-very-long-provider/model",
          name: "A very long model name that cannot fit",
          account: "/work",
          account_name: "A very long account name",
          subscription: true,
        },
        { provider: "pi", model: "custom/cheap", name: "Cheap", account: "", ready: true },
      ],
    });
  for (const cols of [44, 50]) {
    const menu = clever();
    menu.enter(s, prefs);
    menu.enter(s, prefs);
    const rows = draw(menu, cols, 30, 0, s, prefs),
      model = rows.find(row => /A very long(?! account)/.test(row))!;
    expect(model).toContain("…");
    expect(model.trimEnd().endsWith("│ │")).toBe(true);
    expect(
      rows
        .find(row => row.includes("a-very-long-provider"))!
        .trimEnd()
        .endsWith("│ │"),
    ).toBe(true);
    expect(menu.click(modelHit(menu, /A very long(?! account)/, s, prefs, cols, 30), s, prefs)).toEqual({
      kind: "summaries",
      choice: "pi",
      model: "a-very-long-provider/model",
      account: "/work",
    });
  }
});

test("where the picker overhangs the settings list, clicks go to the picker", () => {
  const menu = clever(),
    prefs = new Preferences(),
    s = status({ models: { codex: "gpt-6-luna" } });
  menu.enter(s, prefs);
  menu.enter(s, prefs);
  const rows = draw(menu, 80, 30, 0, s, prefs),
    y = rows.findIndex(row => row.includes("GPT-6 Luna")),
    border = rows[y].lastIndexOf("│", rows[y].indexOf("GPT-6 Luna")),
    divider = rows.find(row => row.includes("Clever Corgi"))!.indexOf("│", 4);
  expect(border).toBeLessThan(divider);
  expect(menu.hit(80, 30, border, y, s, prefs)).toEqual({ models: { x: border, y } });
  expect(menu.click({ models: { x: divider, y } }, s, prefs)).toEqual({ kind: "summaries", choice: "codex" });
});

test("catalog billing reads as plans, metered, free or nothing", () => {
  const menu = clever(),
    prefs = new Preferences(),
    s = status({
      available: [
        { provider: "pi", model: "custom/plan", name: "Plan model", account: "", subscription: true },
        { provider: "pi", model: "custom/tokens", name: "Token model", account: "", input_cost: 1, output_cost: 5 },
        { provider: "pi", model: "custom/free", name: "Free model", account: "", input_cost: 0, output_cost: 0 },
        { provider: "pi", model: "custom/unknown", name: "Unknown model", account: "" },
      ],
    });
  menu.enter(s, prefs);
  menu.enter(s, prefs);
  for (const byte of Buffer.from("custom")) menu.key(byte);
  const rows = draw(menu, 100, 40, 0, s, prefs);
  // The source heads its models with the first one's billing; a model billed
  // otherwise says how. The plan model is Pi's choice for now.
  expect(rows.join("\n")).toMatch(/π  Pi · custom\s+Plan │/);
  for (const [model, brief] of [
    ["Plan model", "auto"],
    ["Token model", "Metered"],
    ["Free model", "Free"],
    ["Unknown model", ""],
  ])
    expect(rows.find(row => row.includes(model))).toMatch(new RegExp(`${model}\\s+${brief}${brief ? " " : ""}│`));
});

test("the automatic choice says whom it follows", () => {
  const menu = clever(),
    prefs = new Preferences();
  let text = draw(
    menu,
    100,
    30,
    0,
    status({
      choice: "auto",
      provider: "claude",
      launches: { claude: 3, codex: 1 },
      models: { claude: "claude-haiku-5-5" },
    }),
  ).join("\n");
  expect(text).toContain("Following you → Claude · Haiku 5.5");
  expect(text).toContain("Since start: codex 1× · claude 3×");
  const locked = status({
    choice: "auto",
    provider: "codex",
    locked: true,
    models: { codex: "gpt-6-luna", claude: "claude-haiku-5-5" },
  });
  menu.openOptions(locked, prefs);
  menu.enter(locked, prefs);
  text = draw(menu, 100, 30, 0, locked, prefs).join("\n");
  expect(text).toContain("Use Codex · GPT-6 Luna");
  expect(text).toContain("Haiku 5.5");
});

test("Workspaces sits right below UI Style with auto-order's value, and UI Style keeps no workspace setting", () => {
  const menu = Menu.open(),
    prefs = new Preferences(),
    s = status();
  expect(items.indexOf("workspaces")).toBe(items.indexOf("ui_style") + 1);
  const rows = () => draw(menu, 100, 30, 0, s, prefs),
    listed = (label: string) => {
      const row = rows().find(row => new RegExp(`│  ${label}\\b`).test(row))!;
      return row.slice(row.indexOf("│") + 1, row.indexOf("│", row.indexOf("│") + 1)).trim();
    };
  const shown = rows(),
    ui = shown.findIndex(row => row.includes("│  UI Style"));
  expect(shown[ui + 1]).toMatch(/│  Workspaces\b/);
  expect(shown.join("\n")).not.toContain("Workspace order");
  // Its value is auto-order's, blank while this machine is too old for it.
  expect(listed("Workspaces")).toBe("Workspaces");
  menu.auto_order = { enabled: false, pause_after: 5, stale_after: 10, archive_after: 480 };
  expect(listed("Workspaces")).toMatch(/^Workspaces +Off$/);
  menu.auto_order = { ...menu.auto_order, enabled: true };
  expect(listed("Workspaces")).toMatch(/^Workspaces +On$/);
  // UI Style's value stays blank.
  expect(listed("UI Style")).toBe("UI Style");
  // Visual flourishes keeps the corgi's brightness and its preview, and no tint.
  menu.item = "ui_style";
  prefs.workspace_tint = 60;
  const text = draw(menu, 100, 40, 0, s, prefs).join("\n");
  expect(text).toMatch(/Visual flourishes[^]*Intensity +50%[^]*100 Bright[^]*Preview/);
  for (const gone of ["Workspace tint", "Tint", "100 Strong", "60%"]) expect(text).not.toContain(gone);
});
test("every workspace setting changes from the Workspaces page with arrows and Enter", () => {
  const menu = Menu.open(),
    prefs = new Preferences(),
    s = status();
  menu.item = "workspaces";
  menu.auto_order = { enabled: true, pause_after: 5, stale_after: 10, archive_after: 480 };
  expect(menu.openOptions(s, prefs)).toBe(true);
  const step = (next: boolean, times = 1) => {
    for (let i = 0; i < times; i++) menu.move(next, s, prefs);
  };
  // Options open on the stale time in use; the switch and Combine sit above it.
  step(false, 2);
  expect(menu.enter(s, prefs)).toEqual({ kind: "auto_order", on: false });
  step(true);
  expect(menu.enter(s, prefs)).toEqual({ kind: "combine_active", on: true });
  step(true, 2);
  expect(menu.enter(s, prefs)).toEqual({ kind: "auto_order_threshold", field: "stale_after", minutes: 15 });
  step(true, 4);
  expect(menu.enter(s, prefs)).toEqual({ kind: "auto_order_threshold", field: "archive_after", minutes: 120 });
  // Past the other archive times, the workspace tint, then the active workspaces tint, last.
  step(true, 6);
  expect(menu.sliderKey("right", s, prefs)).toEqual({ kind: "workspace_tint", value: 5 });
  step(true);
  expect(menu.sliderKey("right", s, prefs)).toEqual({ kind: "workspace_active_tint", value: 5 });
  expect([menu.item, menu.focus]).toEqual(["workspaces", "options"]);
});
test("Workspaces offers auto-order, stale and archive presets, with a value from the file among them", () => {
  const menu = Menu.open(),
    prefs = new Preferences(),
    s = status();
  menu.item = "workspaces";
  expect(draw(menu, 100, 30, 0, s, prefs).join("\n")).toContain("too old to order workspaces");
  menu.auto_order = { enabled: false, pause_after: 5, stale_after: 10, archive_after: 480 };
  let text = draw(menu, 120, 70, 0, s, prefs).join("\n");
  expect(text).toMatch(/Workspaces\s+Off/);
  for (const label of ["Auto-order workspaces", "Stale after", "Archive after", "30 min", "24 h"])
    expect(text).toContain(label);
  // The pause is no setup choice; the note says what it does.
  expect(text).not.toContain("Pause after");
  expect(text).toContain("stops after 5 min");
  menu.openOptions(s, prefs);
  const pick = (cursor: number) => {
    menu.cursor = cursor;
    return menu.enter(s, prefs);
  };
  // 0 toggles, 1 combines; stale is 2 to 5 (10, 15, 30, 60 min); archive is 6 to 12.
  expect(pick(0)).toEqual({ kind: "auto_order", on: true });
  // The one in use sends the values shown again, to bring other machines in line.
  expect(pick(2)).toEqual({ kind: "auto_order_threshold", field: "stale_after", minutes: 10 });
  expect(pick(3)).toEqual({ kind: "auto_order_threshold", field: "stale_after", minutes: 15 });
  expect(pick(12)).toEqual({ kind: "auto_order_threshold", field: "archive_after", minutes: null });
  // A value the file holds outside the presets shows, chosen, in its place.
  menu.auto_order = { enabled: true, pause_after: 1, stale_after: 7, archive_after: null };
  text = draw(menu, 120, 70, 0, s, prefs).join("\n");
  expect(text).toMatch(/Workspaces\s+On/);
  expect(text).toContain("7 min");
  expect(text).toContain("stops after 1 min");
  expect(pick(2)).toEqual({ kind: "auto_order_threshold", field: "stale_after", minutes: 7 });
  expect(pick(3)).toEqual({ kind: "auto_order_threshold", field: "stale_after", minutes: 10 });
  // Archive 60 min would not be longer than stale 60: it is grayed out.
  menu.auto_order = { enabled: true, pause_after: 5, stale_after: 60, archive_after: 480 };
  expect(pick(6)).toBeNull();
  expect(pick(7)).toEqual({ kind: "auto_order_threshold", field: "archive_after", minutes: 120 });
});
test("Workspaces names other machines whose auto-order differs, is missing or turned the last change down", () => {
  const menu = Menu.open(),
    prefs = new Preferences(),
    s = status();
  menu.item = "workspaces";
  menu.auto_order = { enabled: true, pause_after: 5, stale_after: 10, archive_after: 480 };
  const lines = () => draw(menu, 120, 70, 0, s, prefs);
  const plain = lines().join("\n");
  menu.auto_order_others = [{ name: "twin", order: { ...menu.auto_order }, rejected: false }];
  // A machine with the same values goes unnamed.
  expect(lines().join("\n")).toBe(plain);
  menu.auto_order_others = [
    // "Pause after" is no setup choice, so it isn't compared.
    {
      name: "buildbox",
      order: { enabled: false, pause_after: 2, stale_after: 30, archive_after: null },
      rejected: false,
    },
    { name: "pi", order: { enabled: true, pause_after: 5, stale_after: 10, archive_after: 120 }, rejected: true },
    { name: "oldbox", order: null, rejected: false },
  ];
  const text = lines();
  const at = (label: string) => text.findIndex(line => line.includes(label));
  const below = (label: string, note: string) => {
    expect(at(note)).toBeGreaterThan(at(label));
    return at(note);
  };
  // Each note sits under its setting, before the next one's heading.
  expect(below("Auto-order workspaces", "off on buildbox")).toBeLessThan(at("Stale after idle for"));
  expect(text.join("\n")).not.toContain("on on pi");
  expect(below("60 min", "30 min on buildbox")).toBeLessThan(at("Archive after idle for"));
  expect(text.join("\n")).not.toContain("10 min on pi");
  // Both machines apart on the archive time share its note.
  below("Archive after idle for", "Off on buildbox and 2 h on pi");
  // Machines too old for it or turning the change down are named under the switch.
  expect(below("off on buildbox", "Too old to order workspaces by activity: oldbox")).toBeLessThan(
    at("Stale after idle for"),
  );
  expect(below("off on buildbox", "pi did not accept the change")).toBeLessThan(at("Stale after idle for"));
  expect(text.join("\n")).not.toContain("buildbox did not accept");
  // A short frame keeps them among the options it scrolls through.
  const short = draw(menu, 120, 24, 0, s, prefs).join("\n");
  expect(short).toContain("Too old to order workspaces by activity: oldbox");
  expect(short).toContain("pi did not accept the change");
  // A machine without auto-order differs in nothing else.
  expect(text.filter(line => line.includes("on oldbox"))).toEqual([]);
  // The notes are no options: the cursor still counts the same choices.
  menu.openOptions(s, prefs);
  menu.cursor = 2;
  expect(menu.enter(s, prefs)).toEqual({ kind: "auto_order_threshold", field: "stale_after", minutes: 10 });
});
test("Workspaces offers combining every machine's active workspaces, a choice of this computer", () => {
  const menu = Menu.open(),
    prefs = new Preferences(),
    s = status();
  menu.item = "workspaces";
  // Too old for auto-order, it shows, dimmed.
  expect(draw(menu, 120, 70, 0, s, prefs).join("\n")).toContain("Combine active workspaces");
  menu.auto_order = { enabled: true, pause_after: 5, stale_after: 10, archive_after: 480 };
  menu.auto_order_others = [
    {
      name: "buildbox",
      order: { enabled: false, pause_after: 5, stale_after: 10, archive_after: 480 },
      rejected: false,
    },
  ];
  const text = draw(menu, 120, 70, 0, s, prefs);
  const at = (label: string) => text.findIndex(line => line.includes(label));
  // Below the switch and its notes, above the thresholds.
  expect(at("Combine active workspaces")).toBeGreaterThan(at("off on buildbox"));
  expect(at("Combine active workspaces")).toBeLessThan(at("Stale after idle for"));
  expect(text[at("Combine active workspaces")]).toMatch(/Combine active workspaces +this computer +○ Off/);
  menu.openOptions(s, prefs);
  menu.cursor = 1;
  expect(menu.enter(s, prefs)).toEqual({ kind: "combine_active", on: true });
  prefs.combine_active_workspaces = true;
  expect(draw(menu, 120, 70, 0, s, prefs).find(line => line.includes("Combine active"))).toMatch(/On/);
  menu.cursor = 1;
  expect(menu.enter(s, prefs)).toEqual({ kind: "combine_active", on: false });
  // The thresholds follow it.
  menu.cursor = 2;
  expect(menu.enter(s, prefs)).toEqual({ kind: "auto_order_threshold", field: "stale_after", minutes: 10 });
});
test("Workspaces sets the workspace tint on a slider of its own, keyed and dragged like the corgi's", () => {
  const menu = Menu.open(),
    prefs = new Preferences(),
    s = status();
  prefs.corgi_intensity = 40;
  menu.item = "workspaces";
  menu.auto_order = { enabled: true, pause_after: 5, stale_after: 10, archive_after: 480 };
  // Off the slider, ← and → are not for it.
  menu.openOptions(s, prefs);
  expect(menu.sliderKey("left", s, prefs)).toBeNull();
  // Up from the first option wraps to the last, the active workspaces tint; one more is the tint, scrolled into view.
  menu.cursor = 0;
  menu.move(false, s, prefs);
  menu.move(false, s, prefs);
  let text = draw(menu, 120, 70, 0, s, prefs).join("\n");
  expect(text).toMatch(/Workspace tint +this computer +Off/);
  expect(text).toContain("100 Strong");
  expect(text).not.toContain("100 Bright");
  // Below auto-order's settings, the first of the two tints.
  expect(text.indexOf("Workspace tint")).toBeGreaterThan(text.indexOf("Idle time"));
  expect(text.indexOf("Workspace tint")).toBeLessThan(text.indexOf("Active workspaces tint"));
  prefs.workspace_tint = 35;
  expect(draw(menu, 120, 70, 0, s, prefs).join("\n")).toMatch(/Workspace tint +this computer +35%/);
  prefs.workspace_tint = 0;
  // Its bar hits it, from 0 at the left end to 100 at the right.
  const ends = hits(menu, 120, 70, s, prefs).flatMap(hit =>
    "slider" in hit && hit.slider === "workspace_tint" ? [hit.value] : [],
  );
  expect(ends).toContain(0);
  expect(ends).toContain(100);
  expect(menu.sliderKey("left", s, prefs)).toEqual({ kind: "workspace_tint", value: 0 });
  expect(menu.sliderKey("right", s, prefs)).toEqual({ kind: "workspace_tint", value: 5 });
  expect(menu.sliderKey("end", s, prefs)).toEqual({ kind: "workspace_tint", value: 100 });
  prefs.workspace_tint = 100;
  expect(menu.sliderKey("right", s, prefs)).toEqual({ kind: "workspace_tint", value: 100 });
  expect(menu.sliderKey("left", s, prefs)).toEqual({ kind: "workspace_tint", value: 95 });
  expect(menu.sliderKey("home", s, prefs)).toEqual({ kind: "workspace_tint", value: 0 });
  expect(menu.sliderKey("enter" as never, s, prefs)).toBeNull();
  expect(prefs.corgi_intensity).toBe(40);
  // Its thumb is the one lit, and the footer names its ends.
  const out = () => {
    const w = new Writer();
    menu.drawAt(w, s, prefs, 120, 70, 0);
    return w.s;
  };
  expect(out().split(new Style({ fg: "strong", bg: "surface", bold: true }).sgr() + "●").length - 1).toBe(1);
  text = draw(menu, 120, 70, 0, s, prefs).join("\n");
  expect(text).toMatch(/end strong/);
  // Down moves to the active workspaces tint, which keys step on its own; up from the tint, the archive choices.
  menu.move(true, s, prefs);
  expect(menu.sliderKey("end", s, prefs)).toEqual({ kind: "workspace_active_tint", value: 100 });
  menu.move(false, s, prefs);
  menu.move(false, s, prefs);
  expect(menu.sliderKey("left", s, prefs)).toBeNull();
  // A drag previews, saves once on release, and leaves the corgi alone.
  prefs.workspace_tint = 0;
  expect(menu.click({ slider: "workspace_tint", value: 30 }, s, prefs)).toBeNull();
  expect(menu.sliderKey("right", s, prefs)).toEqual({ kind: "workspace_tint", value: 35 });
  expect(menu.click({ slider: "workspace_tint", value: 30 }, s, prefs)).toBeNull();
  expect(menu.draggingSlider()).toBe(true);
  expect(menu.previewSlider("workspace_tint", prefs)).toBe(30);
  expect(menu.previewIntensity(prefs)).toBe(40);
  menu.dragSlider(120, 70, 500);
  expect(menu.previewSlider("workspace_tint", prefs)).toBe(100);
  expect(prefs.workspace_tint).toBe(0);
  expect(menu.finishSlider()).toEqual({ kind: "workspace_tint", value: 100 });
  expect(menu.draggingSlider()).toBe(false);
  expect(menu.previewSlider("workspace_tint", prefs)).toBe(0);
});
test("a short Workspaces page scrolls each slider into view with its track and ends", () => {
  const menu = Menu.open(),
    prefs = new Preferences(),
    s = status();
  menu.item = "workspaces";
  menu.auto_order = { enabled: true, pause_after: 5, stale_after: 10, archive_after: 480 };
  menu.openOptions(s, prefs);
  // From the last option up.
  const sliders = ["Active workspaces tint", "Workspace tint"];
  // Where the lead wraps long, the cursor's own row stays, its track and ends as far as there's room.
  for (const cols of [50, 80])
    for (let rows = 12; rows <= 40; rows++)
      for (const [back, label] of sliders.entries()) {
        menu.cursor = 0;
        for (let i = 0; i <= back; i++) menu.move(false, s, prefs);
        const lines = draw(menu, cols, rows, 0, s, prefs);
        expect(lines.filter(line => line.includes(label)).length, `${label} at ${cols}x${rows}`).toBe(1);
      }
  for (let rows = 12; rows <= 70; rows++)
    for (const [back, label] of sliders.entries()) {
      // Put the cursor on the slider: up from the first option wraps to the last.
      menu.cursor = 0;
      for (let i = 0; i <= back; i++) menu.move(false, s, prefs);
      const lines = draw(menu, 100, rows, 0, s, prefs),
        at = lines.findIndex(line => line.includes(label)),
        where = `${label} at ${rows} rows`;
      expect(at, where).toBeGreaterThanOrEqual(0);
      expect(lines.filter(line => line.includes(label)).length, where).toBe(1);
      expect(lines[at + 1], where).toContain("●");
      expect(lines[at + 2], where).toContain("100 Strong");
    }
});
test("while auto-order is off, Combine and the active tint dim: skipped, unchangeable, and kept", () => {
  const menu = Menu.open(),
    prefs = new Preferences(),
    s = status();
  prefs.combine_active_workspaces = true;
  prefs.workspace_active_tint = 40;
  menu.item = "workspaces";
  menu.auto_order = { enabled: false, pause_after: 5, stale_after: 10, archive_after: 480 };
  menu.openOptions(s, prefs);
  // 0 the switch, 1 Combine, 2 to 5 stale, 6 to 12 archive, 13 the tint, 14 the active tint.
  expect(menu.cursor).toBe(2);
  menu.move(false, s, prefs);
  expect(menu.cursor).toBe(0);
  menu.move(true, s, prefs);
  expect(menu.cursor).toBe(2);
  menu.cursor = 13;
  menu.move(true, s, prefs);
  expect(menu.cursor).toBe(0);
  menu.move(false, s, prefs);
  expect(menu.cursor).toBe(13);
  // Shown with their saved values, and the note.
  menu.cursor = 0;
  expect(draw(menu, 120, 70, 0, s, prefs).join("\n")).toMatch(/Combine active workspaces +this computer +● On/);
  menu.cursor = 14;
  const text = draw(menu, 120, 70, 0, s, prefs).join("\n");
  expect(text).toMatch(/Active workspaces tint +this computer +40%/);
  expect(text).toContain("Applies while auto-order is on.");
  // Enter and clicks on Combine do nothing.
  menu.cursor = 1;
  expect(menu.enter(s, prefs)).toBeNull();
  expect(menu.click({ option: 1 }, s, prefs)).toBeNull();
  // Its track takes no click or drag.
  menu.cursor = 14;
  const rows = draw(menu, 120, 70, 0, s, prefs),
    track = rows.findIndex(row => row.includes("Active workspaces tint")) + 1;
  expect(rows[track]).toContain("━");
  for (let x = 0; x < 120; x++) {
    const hit = menu.hit(120, 70, x, track, s, prefs);
    expect(hit !== null && "slider" in hit, `x ${x}`).toBe(false);
    if (hit) menu.click(hit, s, prefs);
    expect(menu.draggingSlider()).toBe(false);
  }
  // On it when auto-order turns off elsewhere, the keys leave it be.
  menu.auto_order = { ...menu.auto_order, enabled: true };
  menu.focus = "options";
  menu.cursor = 14;
  expect(menu.sliderKey("left", s, prefs)).toEqual({ kind: "workspace_active_tint", value: 35 });
  menu.auto_order = { ...menu.auto_order, enabled: false };
  for (const key of ["left", "right", "home", "end"] as const) expect(menu.sliderKey(key, s, prefs)).toBeNull();
  expect([prefs.combine_active_workspaces, prefs.workspace_active_tint]).toEqual([true, 40]);
  // Back on, both apply again from their saved values.
  menu.auto_order = { ...menu.auto_order, enabled: true };
  expect(menu.sliderKey("right", s, prefs)).toEqual({ kind: "workspace_active_tint", value: 45 });
  menu.cursor = 1;
  expect(menu.enter(s, prefs)).toEqual({ kind: "combine_active", on: false });
});
test("Combine and the active tint draw quiet while dimmed, and in their usual colors otherwise", () => {
  const menu = Menu.open(),
    prefs = new Preferences(),
    s = status();
  prefs.workspace_active_tint = 40;
  menu.item = "workspaces";
  const raw = (cursor: number) => {
    menu.cursor = cursor;
    const w = new Writer();
    menu.drawAt(w, s, prefs, 120, 70, 0);
    return w.s;
  };
  // The workspace tint stays at 0, so the only filled track is the active tint's.
  const quiet = settingRow.normal.quiet,
    label = settingRow.normal.label,
    faint = new Style({ fg: "faint", bg: "surface" }).sgr(),
    accent = new Style({ fg: "accent", bg: "surface" }).sgr();
  for (const enabled of [false, true]) {
    menu.auto_order = { enabled, pause_after: 5, stale_after: 10, archive_after: 480 };
    menu.openOptions(s, prefs);
    // The cursor on the workspace tint scrolls to the bottom and leaves the active row unlit.
    const top = raw(0),
      bottom = raw(13);
    expect(top.includes(quiet + "Combine active workspaces"), `combine ${enabled}`).toBe(!enabled);
    expect(top.includes(label + "Combine active workspaces"), `combine ${enabled}`).toBe(enabled);
    expect(bottom.includes(quiet + "Active workspaces tint"), `active ${enabled}`).toBe(!enabled);
    expect(bottom.includes(label + "Active workspaces tint"), `active ${enabled}`).toBe(enabled);
    expect(bottom.includes(faint + "━"), `track ${enabled}`).toBe(!enabled);
    expect(bottom.includes(accent + "━"), `track ${enabled}`).toBe(enabled);
  }
});
test("a drag on the active tint lets go once auto-order turns off, and saves nothing", () => {
  const menu = Menu.open(),
    prefs = new Preferences(),
    s = status();
  menu.item = "workspaces";
  menu.auto_order = { enabled: true, pause_after: 5, stale_after: 10, archive_after: 480 };
  menu.click({ slider: "workspace_active_tint", value: 30 }, s, prefs);
  expect(menu.draggingSlider()).toBe(true);
  menu.auto_order = { ...menu.auto_order, enabled: false };
  menu.dragSlider(120, 70, 60);
  expect(menu.draggingSlider()).toBe(false);
  expect(menu.previewSlider("workspace_active_tint", prefs)).toBe(0);
  expect(menu.finishSlider()).toBeNull();
  // Released before the next motion, it saves nothing either.
  menu.auto_order = { ...menu.auto_order, enabled: true };
  menu.click({ slider: "workspace_active_tint", value: 30 }, s, prefs);
  menu.auto_order = { ...menu.auto_order, enabled: false };
  expect(menu.finishSlider()).toBeNull();
  // The workspace tint doesn't need auto-order.
  menu.click({ slider: "workspace_tint", value: 30 }, s, prefs);
  expect(menu.finishSlider()).toEqual({ kind: "workspace_tint", value: 30 });
});
test("the page shows which settings stay on this computer, beside their names", () => {
  const menu = Menu.open(),
    prefs = new Preferences(),
    s = status();
  menu.item = "workspaces";
  menu.auto_order = { enabled: true, pause_after: 5, stale_after: 10, archive_after: 480 };
  menu.openOptions(s, prefs);
  for (const cols of [100, 120, 200]) {
    // The top of the page, then scrolled down to the tints.
    menu.cursor = 0;
    const top = draw(menu, cols, 40, 0, s, prefs);
    menu.cursor = 14;
    const bottom = draw(menu, cols, 40, 0, s, prefs);
    const row = (rows: string[], label: string) => rows.find(row => row.includes(label)) ?? "";
    expect(row(top, "Combine active workspaces"), `${cols}`).toMatch(/Combine active workspaces +this computer +○ Off/);
    expect(row(top, "Auto-order workspaces"), `${cols}`).not.toContain("this computer");
    expect(row(bottom, "Active workspaces tint"), `${cols}`).toMatch(/Active workspaces tint +this computer +Off/);
    expect(row(bottom, "Workspace tint"), `${cols}`).toMatch(/Workspace tint +this computer +Off/);
  }
});
test("threshold choices keep presets in order and label hours and Off", () => {
  expect(thresholdChoices("stale_after", 7)).toEqual([7, 10, 15, 30, 60]);
  expect(thresholdChoices("stale_after", 90)).toEqual([10, 15, 30, 60, 90]);
  expect(thresholdChoices("archive_after", 90)).toEqual([60, 90, 120, 240, 480, 720, 1440, null]);
  expect(thresholdChoices("archive_after", 2000)).toEqual([60, 120, 240, 480, 720, 1440, 2000, null]);
  expect(thresholdChoices("archive_after", null)).toEqual([60, 120, 240, 480, 720, 1440, null]);
  expect([5, 90, 120, null].map(minutesLabel)).toEqual(["5 min", "90 min", "2 h", "Off"]);
});
test("resource readings flip from the list and offer the opposite", () => {
  const menu = Menu.open(),
    prefs = new Preferences(),
    s = status();
  menu.item = "readings";
  expect(draw(menu, 100, 30, 0, s, prefs).join("\n")).toContain("enter turn off");
  expect(menu.enter(s, prefs)).toEqual({ kind: "readings", on: false });
  expect(menu.focus).toBe("list");
  prefs.resources.enabled = false;
  expect(draw(menu, 100, 30, 0, s, prefs).join("\n")).toMatch(/Resources\s+Off/);
});

test("Command keys turn on and off under the keymap", () => {
  const menu = Menu.open(),
    prefs = new Preferences(),
    s = status();
  menu.item = "keyboard";
  let text = draw(menu, 100, 30, 0, s, prefs).join("\n");
  expect(text).toMatch(/│ {2}Keymap +Corgi {2}│/);
  expect(text).toMatch(/│ {2}Keymap +│ *$/m);
  expect(text).toMatch(/⌘ Command keys +○ Off/);
  expect(text).toContain("Ghostty only, on this Mac; not over SSH.");
  // A mini keymap shows what the keys do.
  expect(text).toMatch(/New tab +⌘T/);
  expect(text).toMatch(/Select tab +⌘1–9/);
  // Where Ghostty isn't local, the cursor passes the switch by.
  // The presets, Prefix, Customize, then All keys; cmux is macOS-only.
  const all_keys = km.available_presets.length + 2;
  menu.openOptions(s, prefs);
  for (let i = 0; i < 10; i++) menu.move(true, s, prefs, false);
  expect(menu.cursor).toBe(all_keys);
  menu.integration = "disabled";
  menu.move(true, s, prefs, false);
  expect(menu.cursor).toBe(all_keys + 1);
  expect(menu.enter(s, prefs)).toEqual({ kind: "ghostty", on: true });
  menu.back();
  menu.integration = "enabled";
  text = draw(menu, 100, 30, 0, s, prefs).join("\n");
  expect(text).toMatch(/⌘ Command keys +● On/);
  expect(text).toContain("In Ghostty only, these keys drive Corgi:");
  // Ghostty asks for a reload only after a change.
  expect(text).not.toContain("Reload Ghostty");
  menu.reload_ghostty = true;
  expect(draw(menu, 100, 30, 0, s, prefs).join("\n")).toContain("Reload Ghostty with ⌘⇧, to apply.");
});

test("Command keys omit unbound actions and show customized cmux keys", () => {
  const menu = Menu.open(),
    prefs = new Preferences(),
    s = status();
  menu.item = "keyboard";
  menu.integration = "enabled";
  prefs.keys = { new: [] };
  let text = draw(menu, 100, 30, 0, s, prefs).join("\n");
  expect(text).not.toMatch(/New tab +⌘T/);
  expect(text).toMatch(/Close tab +⌘W/);
  prefs.keys = { tab: "prefix+1..2" };
  text = draw(menu, 100, 30, 0, s, prefs).join("\n");
  expect(text).toMatch(/Select tab +⌘1–2/);
  expect(text).not.toMatch(/Select tab +⌘1–9/);
  prefs.preset = "cmux";
  prefs.keys = { new: "cmd+f1" };
  text = draw(menu, 100, 30, 0, s, prefs).join("\n");
  expect(text).toMatch(/New tab +⌘F1/);
  expect(text).not.toMatch(/New tab +⌘T/);
});

test("UI Style puts the sidebar above the visual flourishes, whose slider takes left and right", () => {
  const menu = Menu.open(),
    prefs = new Preferences(),
    s = status();
  menu.item = "ui_style";
  const text = (now = 0) => draw(menu, 100, 30, now, s, prefs).join("\n");
  expect(text()).toMatch(
    /Sidebar position[^]*● Left[^]*Sidebar style[^]*╭─ Unified View ─+╮[^]*○ By Workspace +Adaptive ▶ ● ○ ›/,
  );
  expect(text()).toMatch(
    /○ All agents +Adaptive ▶ ● ○ ›[^]*├─ ⊟ Dual View ─+┤[^]*● By Workspace +Adaptive ▶ ● ○ ›[^]*○ All agents +Adaptive ▶ ● ○ ›[^]*╰─+╯[^]*Visual flourishes[^]*Intensity +50%/,
  );
  expect(text()).toContain("Intensity");
  expect(text()).toContain("━");
  expect(text()).toContain("agents: corgi ▾");
  expect(text()).toContain("Visual flourishes");
  expect(text()).toContain("Release notes");
  expect(text()).toContain("~ᐯ•.•ᐯ");
  expect(text()).toContain("~ᐯ◡ᴥ◡ᐯ ᶻ");
  expect(text(corgiAnimation.puff_duration_ms)).not.toContain("ᶻ");
  expect(text()).not.toContain("Sleeping corgi");
  expect(text()).not.toContain("Reset");
  expect(menu.sliderKey("left", s, prefs)).toBeNull();
  // Options open on the sidebar in use, where left goes back.
  menu.openOptions(s, prefs);
  expect(menu.sliderKey("left", s, prefs)).toBeNull();
  expect(menu.escape(s, prefs)).toBe(false);
  menu.move(false, s, prefs);
  expect(menu.sliderKey("left", s, prefs)).toEqual({ kind: "corgi_intensity", value: 45 });
  expect(menu.sliderKey("right", s, prefs)).toEqual({ kind: "corgi_intensity", value: 55 });
  expect(menu.sliderKey("home", s, prefs)).toEqual({ kind: "corgi_intensity", value: 0 });
  expect(menu.sliderKey("end", s, prefs)).toEqual({ kind: "corgi_intensity", value: 100 });
  prefs.corgi_intensity = 0;
  expect(menu.sliderKey("left", s, prefs)).toEqual({ kind: "corgi_intensity", value: 0 });
  expect(text()).not.toContain("~ᐯ");
  expect(text()).toContain("ᶻ");
  expect(text()).toContain("Release notes");
});

test("the sidebar style box encloses every choice and only its interior takes clicks", () => {
  const menu = Menu.open(),
    prefs = new Preferences(),
    s = status();
  prefs.sidebar_render = "dual_workspace";
  menu.openOptions(s, prefs);
  for (const cols of [44, 100]) {
    const rows = draw(menu, cols, 36, 0, s, prefs);
    const top = rows.findIndex(row => row.includes("╭─ Unified View"));
    expect(top).toBeGreaterThan(0);
    const left = rows[top].indexOf("╭─"),
      right = rows[top].indexOf("╮", left);
    const bottom = rows.findIndex((row, y) => y > top && row[left] === "╰");
    expect(rows[bottom][right]).toBe("╯");
    for (let y = top + 1; y < bottom; y++) {
      if (rows[y][left] === "├") {
        expect(rows[y][right]).toBe("┤");
        expect(menu.hit(cols, 36, left + 2, y, s, prefs)).toBeNull();
      } else {
        expect([rows[y][left], rows[y][right]]).toEqual(["│", "│"]);
        expect(menu.hit(cols, 36, left, y, s, prefs)).toBeNull();
        expect(menu.hit(cols, 36, left + 3, y, s, prefs)).toHaveProperty("option");
        expect(menu.hit(cols, 36, right - 1, y, s, prefs)).toHaveProperty("sidebar_edit");
      }
    }
    expect(bottom - top).toBe(6);
  }
});

test("Sidebar style per-view sort chevron slides into Sidebar options and saves per view", () => {
  const menu = Menu.open(),
    prefs = new Preferences(),
    s = status();
  menu.item = "ui_style";
  const rows = draw(menu, 100, 36, 0, s, prefs);
  const dualHeading = rows.findIndex(row => row.includes("⊟ Dual View"));
  const dualWsRow = dualHeading + 1;
  expect(rows[dualWsRow]).toMatch(/● By Workspace +Adaptive ▶ ● ○ ›/);
  const chevronX = rows[dualWsRow].lastIndexOf("›");
  const editHit = menu.hit(100, 36, chevronX, dualWsRow, s, prefs);
  expect(editHit).toEqual({ sidebar_edit: "dual_workspace" });
  expect(menu.click(editHit!, s, prefs)).toBeNull();
  expect(menu.sidebarTransitionActive()).toBe(true);
  // Advance past the 260ms slide transition so Sidebar options settles.
  const settled = Date.now() + 500;
  const editRows = draw(menu, 100, 36, settled, s, prefs);
  expect(menu.sidebarTransitionActive()).toBe(false);
  const editText = editRows.join("\n");
  expect(editText).toContain("← back ─ Sidebar options");
  expect(editText).toContain("Dual View · By Workspace");
  const sortRow = editRows.findIndex(row => row.includes("● Adaptive"));
  expect(editRows[sortRow]).toMatch(/● Adaptive ▶ ● ○ +○ Manual as dragged/);
  const iconRow = editRows.findIndex(row => row.includes("Show brand icons"));
  expect(editRows[iconRow]).toMatch(/Show brand icons .+● On/);
  expect(editRows[iconRow].indexOf("Show brand icons")).toBe(editRows[sortRow].indexOf("Adaptive"));
  const toggle = menu.hit(100, 36, editRows[iconRow].indexOf("Show brand icons"), iconRow, s, prefs);
  expect(menu.click(toggle!, s, prefs)).toEqual({ kind: "sidebar_brand_icons", on: false });
  // Visual flourishes stays anchored at the same row while editing.
  expect(editRows.findIndex(row => row.includes("Visual flourishes"))).toBe(
    rows.findIndex(row => row.includes("Visual flourishes")),
  );
  // Return to the sort row and preview Manual without applying it.
  menu.move(false, s, prefs);
  menu.horizontal(true, s, prefs);
  expect(menu.previewSidebar(s, prefs)).toEqual({ render: "dual_workspace", sort: "manual" });
  expect(menu.escape(s, prefs)).toBe(true);
  expect(draw(menu, 100, 36, settled + 500, s, prefs).join("\n")).toContain("╭─ Unified View");
  // Pressing → on the focused view row reopens Sidebar options and Enter applies Manual for that view.
  expect(menu.openOptions(s, prefs)).toBe(true);
  menu.horizontal(true, s, prefs);
  expect(menu.enter(s, prefs)).toEqual({
    kind: "sidebar_style",
    choice: { render: "dual_workspace", sort: "manual" },
  });
  prefs.sidebar_sorts = { dual_workspace: "manual" };
  expect(draw(menu, 100, 36, settled + 1000, s, prefs).join("\n")).toContain("● Manual");
  expect(menu.enter(s, prefs)).toBeNull();
  menu.horizontal(false, s, prefs);
  expect(menu.previewSidebar(s, prefs)?.sort).toBe("activity");
  menu.horizontal(false, s, prefs);
  expect(draw(menu, 100, 36, settled + 1500, s, prefs).join("\n")).toContain("╭─ Unified View");
});

test("the intensity slider previews a drag, clamps outside its track, and cancels", () => {
  for (const [cols, rows] of [
    [100, 30],
    [60, 22],
    [80, 14],
  ]) {
    const menu = Menu.open(),
      prefs = new Preferences(),
      s = status();
    menu.item = "ui_style";
    menu.openOptions(s, prefs);
    menu.move(false, s, prefs);
    const rendered = draw(menu, cols, rows, 0, s, prefs);
    const y = rendered.findIndex(row => row.includes("━"));
    expect(y).toBeGreaterThanOrEqual(0);
    const left = rendered[y].indexOf("━"),
      right = rendered[y].lastIndexOf("─");
    expect(menu.hit(cols, rows, left, y, s, prefs)).toEqual({ slider: "corgi_intensity", value: 0 });
    expect(menu.hit(cols, rows, right, y, s, prefs)).toEqual({ slider: "corgi_intensity", value: 100 });
    expect(menu.click({ slider: "corgi_intensity", value: 25 }, s, prefs)).toBeNull();
    expect(menu.previewIntensity(prefs)).toBe(25);
    expect(prefs.corgi_intensity).toBe(50);
    menu.dragSlider(cols, rows, -20);
    expect(menu.previewIntensity(prefs)).toBe(0);
    expect(draw(menu, cols, rows, 0, s, prefs).join("\n")).not.toContain("~ᐯ");
    menu.dragSlider(cols, rows, cols + 20);
    expect(menu.finishSlider()).toEqual({ kind: "corgi_intensity", value: 100 });
    expect(menu.draggingSlider()).toBe(false);
    menu.click({ slider: "corgi_intensity", value: 0 }, s, prefs);
    menu.back();
    expect(menu.previewIntensity(prefs)).toBe(50);
    expect(menu.finishSlider()).toBeNull();
  }
});

test("the theme under the cursor previews until Enter keeps it", () => {
  const menu = Menu.open(),
    prefs = new Preferences(),
    s = status();
  menu.item = "theme";
  let text = draw(menu, 100, 30, 0, s, prefs).join("\n");
  expect(text).toMatch(/Theme\s+Corgi\s+│/);
  expect(text).toMatch(/● Corgi\s+▶ ● ○  Corgi's own/);
  expect(text).toMatch(/○ Animal Style\s+▶ ● ○  your terminal's/);
  // Unset, the terminal picks.
  expect(menu.previewTheme(prefs)).toBeUndefined();
  expect(menu.enter(s, prefs)).toBeNull();
  expect(menu.cursor).toBe(0);
  menu.move(true, s, prefs);
  expect(menu.previewTheme(prefs)).toBe("animal_style");
  expect(menu.enter(s, prefs)).toEqual({ kind: "theme", theme: "animal_style" });
  prefs.theme = "animal_style";
  expect(draw(menu, 100, 30, 0, s, prefs).join("\n")).toMatch(/Theme\s+Animal Style/);
  menu.move(false, s, prefs);
  expect(menu.previewTheme(prefs)).toBe("corgi");
  menu.back();
  expect(menu.previewTheme(prefs)).toBe("animal_style");
});

test("language choices return stable locale codes and can follow the system", () => {
  const menu = Menu.open(),
    prefs = new Preferences(),
    s = status();
  menu.item = "language";
  menu.enter(s, prefs);
  expect(menu.enter(s, prefs)).toBeNull();
  menu.move(true, s, prefs);
  expect(menu.enter(s, prefs)).toEqual({ kind: "language", language: "en" });
  menu.move(true, s, prefs);
  expect(menu.enter(s, prefs)).toEqual({ kind: "language", language: "zh" });
  prefs.language = "zh";
  menu.cursor = 0;
  expect(menu.enter(s, prefs)).toEqual({ kind: "language", language: undefined });
});

test("terminal capabilities report what the terminal can do, not settings", () => {
  const menu = Menu.open(),
    prefs = new Preferences(),
    s = status();
  menu.item = "terminal";
  let text = draw(menu, 100, 30, 0, s, prefs).join("\n");
  expect(text).toContain("Detected, not settings: what this terminal can do.");
  expect(text).toContain("Didn't say its name");
  expect(text).toMatch(/– Kitty graphics/);
  expect(text).toContain("This viewer has no terminal to paste from.");
  // Nothing in it takes the cursor.
  expect(menu.enter(s, prefs)).toBeNull();
  expect(menu.focus).toBe("list");
  menu.terminal = { name: "ghostty 1.3.0", ssh: true, graphics: true, colors: true };
  const clipboard = new ClipboardState();
  clipboard.support = "denied";
  menu.image_paste = clipboard;
  text = draw(menu, 100, 30, 0, s, prefs).join("\n");
  expect(text).toContain("ghostty 1.3.0 · over SSH");
  expect(text).toMatch(/✓ Kitty graphics/);
  expect(text).toMatch(/✓ Theme colors/);
  expect(text).toMatch(/! Image paste/);
  expect(text).toContain("Blocked by clipboard-read = deny.");
});

test("frame pacing charts how fast the host answers, in one row on a short frame", () => {
  const menu = Menu.open(),
    pacing = new Pacer();
  menu.item = "terminal";
  menu.pacing = pacing;
  expect(draw(menu, 100, 40).join("\n")).toContain("Never answered, so frames never wait.");
  // Two minutes of answers in 24 ms, but one in 1.2 s and one lost.
  let now = 1_000_000;
  for (let i = 0; i < 600; i++) {
    pacing.stamp(now);
    if (i === 400) pacing.waiting((now += 5000));
    else pacing.answered((now += i === 300 ? 1200 : 24));
    now += 200;
  }
  let text = draw(menu, 100, 40, now).join("\n");
  expect(text).toMatch(/✓ Frame pacing/);
  expect(text).toContain("Answers in 24 ms ± 0.");
  expect(text).toContain("2 late enough to hold frames; one never came.");
  // The mean sits on the 30 ms row, and the slow answer lifts it to 100 ms.
  const rows = text.split("\n").filter(row => row.includes("┤"));
  expect(rows.map(row => row.split("┤")[0].split("│").at(-1)!.trim())).toEqual([
    "1 s",
    "wait",
    "100 ms",
    "",
    "10 ms",
    "",
    "1 ms",
  ]);
  expect(rows[0]).toContain("✕");
  expect(rows[2]).toContain("█");
  expect(rows[3]).toMatch(/█{20}/);
  expect(text).toMatch(/└─ −\d+ s ─+ now/);
  text = draw(menu, 100, 24, now).join("\n");
  expect(text).not.toContain("┤");
  expect(text).toMatch(/▄{10}.*✕.*24 ms ± 0/);
  expect(text).toContain("2 late enough to hold frames; one never came.");
});

test("shell options are the shell picker's entries", () => {
  const menu = Menu.open(),
    prefs = new Preferences(),
    s = status();
  menu.shell = shellPicker.status({
    path: "/bin/zsh",
    source: "account",
    default: "/bin/zsh",
    default_source: "account",
  });
  menu.shells = ["/bin/bash", "/bin/zsh"];
  menu.item = "shell";
  let text = draw(menu, 100, 30, 0, s, prefs).join("\n");
  expect(text).toMatch(/Shell\s+zsh/);
  expect(text).toContain("● Default   zsh · your account");
  expect(menu.enter(s, prefs)).toBeNull();
  menu.move(true, s, prefs);
  expect(menu.enter(s, prefs)).toEqual({ kind: "shell", entry: { path: "/bin/bash" } });
  menu.move(true, s, prefs);
  menu.move(true, s, prefs);
  expect(menu.enter(s, prefs)).toEqual({ kind: "shell", entry: "other" });
  text = draw(menu, 100, 30, 0, s, prefs).join("\n");
  expect(text).toContain("enter type a path");
  // Too short for every entry: the cursor's stays in view.
  const visible = hits(menu, 100, 12, s, prefs).filter(hit => "option" in hit);
  expect(visible.at(-1)).toEqual({ option: 3 });
});

test("shortcuts grow the frame into onboarding's preset detail", () => {
  const menu = Menu.open(),
    prefs = new Preferences(),
    s = status();
  menu.item = "keyboard";
  menu.openOptions(s, prefs);
  // The growth starts with the first frame after Enter.
  let text = draw(menu, 140, 36, 1000, s, prefs).join("\n");
  expect(text).toContain("UI Style");
  expect(text).not.toContain("PREFIX");
  text = draw(menu, 140, 36, 1100, s, prefs).join("\n");
  expect(text).not.toContain("UI Style");
  expect(text).not.toContain("PREFIX");
  text = draw(menu, 140, 36, 2000, s, prefs).join("\n");
  expect(text).toContain("Corgi setup › Keymap");
  expect(text).toContain("PREFIX    [ Ctrl+B ]  Release, then press a key.");
  expect(text).toContain("[ ? Full keymap ]");
  expect(text).toContain("v Right");
  // The detail follows the preset under the cursor.
  menu.move(true, s, prefs);
  text = draw(menu, 140, 36, 2100, s, prefs).join("\n");
  expect(text).toContain("% Right");
  expect(text).toMatch(/○ tmux +Classic splits/);
  expect(menu.enter(s, prefs)).toEqual({ kind: "preset", preset: "tmux" });
  // Clicks land on the grown frame's options.
  expect(hits(menu, 140, 36, s, prefs).filter(hit => "item" in hit)).toEqual([]);
  expect(menu.back()).toBe(true);
  text = draw(menu, 140, 36, 2200, s, prefs).join("\n");
  text = draw(menu, 140, 36, 3000, s, prefs).join("\n");
  expect(text).toContain("UI Style");
  expect(text).not.toContain("PREFIX");
});

test("without room for the preset detail, a line of keys stands in", () => {
  const menu = Menu.open(),
    prefs = new Preferences(),
    s = status();
  menu.item = "keyboard";
  menu.openOptions(s, prefs);
  for (const [cols, rows] of [
    [64, 24],
    [100, 18],
  ]) {
    draw(menu, cols, rows, 0, s, prefs);
    const text = draw(menu, cols, rows, 1000, s, prefs).join("\n");
    expect(text).toContain("Ctrl+B then   c tab   v - split   ← ↓ ↑ → focus");
    expect(text).not.toContain("PREFIX");
  }
});

test("each import source opens its sessions beside the list", async () => {
  const menu = Menu.open(),
    prefs = new Preferences(),
    s = status(),
    worker = new Worker("tmux"),
    tab = (id: string, name: string) => ({ id, name, nodes: [], panes: [pane({ id, name })] });
  worker.done = true;
  worker.catalog.workspaces = [
    workspace({ id: "0", name: "corgi", tabs: [tab("1", "editor")] }),
    workspace({ id: "1", name: "notes", tabs: [tab("2", "shell")] }),
  ];
  menu.import_picker.workers.set("tmux", worker);
  menu.item = "import_tmux";
  let text = draw(menu, 100, 30, 0, s, prefs).join("\n");
  // The sources sit under one heading.
  expect(text).toMatch(/│ {2}Import from +│/);
  expect(text).toMatch(/│ {4}Herdr +│/);
  // The pane's title row ends at the frame.
  expect(text).toMatch(/│ {2}Import from tmux +│ *$/m);
  expect(text).toContain("Copy sessions, scrollback and commands.");
  // The list keeps the cursor; the sessions show without one.
  expect(text).toContain(" [x] corgi");
  expect(text).not.toContain("›[x]");
  expect(menu.enter(s, prefs)).toBeNull();
  expect(menu.focus).toBe("options");
  text = draw(menu, 100, 30, 0, s, prefs).join("\n");
  expect(text).toContain("›[x] corgi");
  expect(text).toContain("enter import 2");
  // Space and clicks select; Enter asks the controller to copy.
  expect(menu.key(32)).toBe(true);
  expect(menu.import_picker.selectionCount()).toBe(1);
  const notes = hits(menu, 100, 30, s, prefs).find(
    hit => "picker" in hit && "select" in hit.picker && hit.picker.select === 1,
  );
  expect(notes).toBeDefined();
  expect(menu.click(notes!, s, prefs)).toBeNull();
  expect(menu.import_picker.cursor).toBe(1);
  expect(menu.import_picker.selectionCount()).toBe(0);
  expect(menu.enter(s, prefs)).toBeNull();
  menu.key(32);
  expect(menu.enter(s, prefs)).toEqual({ kind: "import" });
  // Setup stays on a copy until it ends, then opens what it made.
  const progress = {
    phase: "copying",
    completed: 0,
    total: 1,
    workspace: 7,
    message: "Creating workspaces and shells",
  };
  const conn: any = { call: async (op: string) => (op === "onboarding.status" ? { progress } : { ok: true }) };
  await menu.import_picker.begin(conn);
  expect(await menu.poll(conn, 100, 30)).toBe(true);
  expect(draw(menu, 100, 30, 0, s, prefs).join("\n")).toContain("Copying into Corgi");
  expect(menu.back()).toBe(true);
  expect(menu.focus).toBe("options");
  expect(menu.escape(s, prefs)).toBe(true);
  expect(menu.focus).toBe("options");
  progress.phase = "complete";
  menu.import_picker.last_poll = 0;
  await menu.poll(conn, 100, 30);
  expect(draw(menu, 100, 30, 0, s, prefs).join("\n")).toContain("Import complete");
  expect(menu.enter(s, prefs)).toEqual({ kind: "imported", workspace: 7 });
  menu.close();
});

test("the frame takes the terminal's height, and a short list scrolls", () => {
  const menu = Menu.open(),
    prefs = new Preferences(),
    s = status();
  let rows = draw(menu, 100, 40, 0, s, prefs);
  expect(rows.findIndex(row => row.includes("╭"))).toBe(1);
  expect(rows.findLastIndex(row => row.includes("╰"))).toBe(38);
  // Too short for every row: the selected item and its heading stay in view.
  menu.item = items.at(-1)!;
  rows = draw(menu, 100, 14, 0, s, prefs);
  let text = rows.join("\n");
  expect(text).toContain("Import from");
  expect(text).not.toContain("Clever Corgi");
  expect(text).toContain("┃");
  expect(hits(menu, 100, 14, s, prefs).filter(hit => "item" in hit)).toContainEqual({ item: items.at(-1)! });
  menu.move(true, s, prefs);
  text = draw(menu, 100, 14, 0, s, prefs).join("\n");
  expect(text).toContain("Clever Corgi");
  expect(text).not.toMatch(/│ {4}cmux|│ {4}Herdr/);
});

test("Detach sits at the bottom and leaves from the list", () => {
  const menu = Menu.open(),
    prefs = new Preferences(),
    s = status();
  expect(items.at(-1)).toBe("detach");
  menu.item = "detach";
  const text = draw(menu, 100, 30, 0, s, prefs).join("\n");
  expect(text).toMatch(/│ {2}Detach +Ctrl\+B q {2}│/);
  expect(text).toMatch(/Come back +corgi/);
  expect(text).toContain("enter detach");
  expect(menu.enter(s, prefs)).toEqual({ kind: "detach" });
  expect(menu.focus).toBe("list");
  // The preset's detach shortcut works in setup; other prefix keys don't.
  expect(menu.prefixKey(2, prefs)).toBe("taken");
  expect(menu.prefixKey(113, prefs)).toBe("detach");
  expect(menu.prefixKey(113, prefs)).toBeNull();
  prefs.preset = "tmux";
  expect(draw(menu, 100, 30, 0, s, prefs).join("\n")).toMatch(/│ {2}Detach +Ctrl\+B d {2}│/);
  menu.prefixKey(2, prefs);
  expect(menu.prefixKey(113, prefs)).toBe("taken");
  menu.prefixKey(2, prefs);
  expect(menu.prefixKey(100, prefs)).toBe("detach");
});

test("Source control's box takes the worktree folder, shows where it leads, and refuses what can't work", () => {
  const menu = Menu.open(),
    prefs = new Preferences(),
    s = status();
  menu.project = { name: "corgi", root: "/src/corgi" };
  menu.item = "source_control";
  let text = draw(menu, 100, 30, 0, s, prefs).join("\n");
  expect(text).toContain("│ $PROJECT_ROOT/.worktrees/$NAME");
  expect(text).toContain("→ /src/corgi/.worktrees/fix-login");
  expect(text).toMatch(/\$PROJECT_ROOT +\/src\/corgi/);
  expect(text).toMatch(/\$NAME +fix-login/);
  // Opening the pane puts the caret in the box; q and space are typing.
  expect(menu.enter(s, prefs)).toBeNull();
  expect(menu.editing).not.toBeNull();
  for (const _ of ".worktrees/$NAME") menu.key(127);
  for (const byte of Buffer.from("wt q/$BRANCH")) expect(menu.key(byte)).toBe(true);
  text = draw(menu, 100, 30, 0, s, prefs).join("\n");
  expect(text).toContain("$BRANCH isn't a variable; did you mean $NAME?");
  expect(text).not.toContain("→");
  expect(menu.enter(s, prefs)).toBeNull();
  expect(menu.editing).not.toBeNull();
  for (const _ of "$BRANCH") menu.key(127);
  for (const byte of Buffer.from("$NAME")) menu.key(byte);
  expect(draw(menu, 100, 30, 0, s, prefs).join("\n")).toContain("→ /src/corgi/wt q/fix-login");
  expect(menu.enter(s, prefs)).toEqual({ kind: "worktree_folder", template: "$PROJECT_ROOT/wt q/$NAME" });
  expect([menu.editing, menu.focus]).toEqual([null, "list"]);
  // Back drops an edit; an emptied box saves the default it shows.
  prefs.worktree_folder = "$PROJECT_ROOT/wt/$NAME";
  menu.enter(s, prefs);
  menu.key(127);
  expect(menu.back()).toBe(true);
  expect([menu.editing, menu.focus]).toEqual([null, "list"]);
  // Typing ./ spells out the project root.
  menu.enter(s, prefs);
  menu.key(21);
  for (const byte of Buffer.from("./wt/$NAME")) menu.key(byte);
  expect(menu.editing!.name()).toBe("$PROJECT_ROOT/wt/$NAME");
  expect(draw(menu, 100, 30, 0, s, prefs).join("\n")).toContain("→ /src/corgi/wt/fix-login");
  menu.back();
  menu.enter(s, prefs);
  menu.key(21);
  expect(draw(menu, 100, 30, 0, s, prefs).join("\n")).toContain("│ $PROJECT_ROOT/.worktrees/$NAME");
  expect(menu.enter(s, prefs)).toEqual({ kind: "worktree_folder", template: "$PROJECT_ROOT/.worktrees/$NAME" });
});

test("About links its acknowledgements and makes the whole spaceship a keyboard and pointer target", () => {
  const s = status(),
    prefs = new Preferences();
  for (const [cols, rows] of [
    [100, 30],
    [56, 24],
    [80, 20],
  ]) {
    const menu = Menu.open();
    menu.item = "about";
    menu.enter(s, prefs);
    expect(menu.enter(s, prefs)).toEqual({ kind: "open", url: "https://github.com/tals/corgi" });
    const initial = draw(menu, cols, rows, 0, s, prefs).join("\n");
    if (rows >= 24) expect(initial).toContain("Acknowledgements");
    expect(initial).toContain("ᐯ•ᴥ•ᐯ");
    expect(initial).not.toContain("With thanks");
    expect(initial).not.toContain("Play Moonlander");
    menu.move(false, s, prefs);
    const scene = draw(menu, cols, rows, 0, s, prefs),
      bottom = scene.findLastIndex(row => row.includes("esc close"));
    expect(scene[bottom - 3]).toMatch(/━{16,}/);
    expect(scene.join("\n")).not.toContain("×2");
    expect(menu.enter(s, prefs)).toEqual({ kind: "moonlander" });
    const ship = hits(menu, cols, rows, s, prefs).filter(hit => "option" in hit && hit.option === menu.cursor);
    expect(ship.length).toBe(8);
    for (const hit of ship) expect(menu.click(hit, s, prefs)).toEqual({ kind: "moonlander" });
  }
  const menu = Menu.open();
  menu.item = "about";
  const w = new Writer();
  menu.draw(w, s, prefs, 100, 30);
  for (const url of [
    "https://ghostty.org",
    "https://sw.kovidgoyal.net/kitty/",
    "https://github.com/herdrdev/herdr",
    "https://github.com/persiyanov/herdr-reviewr",
    "https://github.com/earendil-works/pi/tree/main/packages/tui",
    "https://bun.sh",
  ])
    expect(w.s).toContain(`\x1b]8;;${url}\x1b\\`);
});

test("Manage agents shares the launcher's view inside wide and narrow settings", () => {
  for (const cols of [60, 100, 160]) {
    const menu = Menu.open(),
      s = status(),
      prefs = new Preferences(),
      launch = new LauncherMenu();
    launch.managing = true;
    launch.manager.back = "settings";
    menu.agents = launch;
    menu.item = "agents";
    expect(menu.openOptions(s, prefs)).toBe(true);
    expect(menu.managing()).toBe(true);
    let rows = draw(menu, cols, 24);
    expect(rows.join("\n")).toContain("Search");
    expect(rows.join("\n")).toContain("Active ·");
    expect(rows.join("\n")).toContain("Hidden ·");
    expect(rows.join("\n")).not.toContain("New tab");
    const searchY = rows.findIndex(row => row.includes("Search")),
      searchX = rows[searchY].indexOf("Search"),
      hit = menu.hit(cols, 24, searchX, searchY, s, prefs);
    expect(hit).toHaveProperty("manager");
    launch.manager.key(47, launch.manageModel());
    for (const ch of "custom") menu.paste(ch.charCodeAt(0));
    expect(launch.manager.query.name()).toBe("custom");
    launch.manager.key(9, launch.manageModel());
    launch.manager.key(13, launch.manageModel());
    expect(launch.manager.page).toBe("command");
    rows = draw(menu, cols, 24);
    expect(rows.join("\n")).toContain("Paste a command");
    expect(rows.join("\n")).toContain("[Cancel]  [Add]");
    expect(menu.back()).toBe(true);
    expect(menu.managing()).toBe(false);
    const w = new Writer();
    menu.drawAt(w, s, prefs, cols, 24, 0);
    expect(w.s).not.toContain("\x1b[?25h");
  }
});

test("Manage agents expands and returns with Keymap's easing, keeping visible pointer targets", () => {
  const menu = Menu.open(),
    s = status(),
    prefs = new Preferences();
  menu.agents = new LauncherMenu();
  menu.agents.managing = true;
  menu.item = "agents";
  const width = (rows: string[]) => {
    const top = rows.find(row => row.includes("Corgi setup"))!;
    return top.lastIndexOf("╮") - top.indexOf("╭") + 1;
  };
  const normal = width(draw(menu, 160, 36, 1000));
  menu.openOptions(s, prefs);
  expect(width(draw(menu, 160, 36, 1000))).toBe(normal);
  const middle = draw(menu, 160, 36, 1100),
    midWidth = width(middle);
  expect(midWidth).toBeGreaterThan(normal);
  expect(midWidth).toBeLessThan(preferred_width + 2);
  const y = middle.findIndex(row => row.includes("Search")),
    x = middle[y].indexOf("Search");
  const hit = menu.hit(160, 36, x, y, s, prefs);
  expect(hit && "manager" in hit ? hit.manager.x + 7 : null).toBe(x);
  expect(width(draw(menu, 160, 36, 1280))).toBe(preferred_width + 2);
  menu.back();
  expect(width(draw(menu, 160, 36, 1300))).toBe(preferred_width + 2);
  const shrinking = width(draw(menu, 160, 36, 1400));
  expect(shrinking).toBeGreaterThan(normal);
  expect(shrinking).toBeLessThan(preferred_width + 2);
  // Reversing midway starts at the current width, with no jump.
  menu.openOptions(s, prefs);
  expect(width(draw(menu, 160, 36, 1400))).toBe(shrinking);
  expect(width(draw(menu, 160, 36, 1680))).toBe(preferred_width + 2);
  menu.back();
  draw(menu, 160, 36, 1700);
  expect(width(draw(menu, 160, 36, 1900))).toBe(normal);
  expect(draw(menu, 60, 24, 2000).join("\n")).toContain("Manage agents");
});

test("expanded settings and the popup render the same account rows and usage bars", () => {
  const now = Math.floor(Date.now() / 1000),
    launch = new LauncherMenu();
  launch.managing = true;
  launch.preview = preview({
    pending: false,
    options: {
      claude: {
        signed_in: true,
        account: "me@example.com",
        usage_fetched_at: now,
        limits: {
          windows: [
            { minutes: 300, used: 20, reset_at: now + 3600 },
            { minutes: 10080, used: 40, reset_at: now + 86400 },
          ],
        },
      },
    },
    accounts: [
      {
        provider: "claude",
        account: "/accounts/work",
        name: "work",
        option: {
          signed_in: true,
          account: "me@work.com",
          limits: "metered",
          usage_fetched_at: now,
          spend: {
            used_minor: 590000,
            limit_minor: 1000000,
            currency: "USD",
            exponent: 2,
            period_start: now - 60,
            reset_at: now + 86400,
          },
        },
      },
    ],
  });
  const menu = Menu.open();
  menu.agents = launch;
  menu.item = "agents";
  menu.openOptions(status(), new Preferences());
  draw(menu, 180, 36, 1000);
  const expanded = draw(menu, 180, 36, 1300);
  const w = new Writer();
  launch.manager.draw(w, new Rect(0, 0, preferred_width, 30), launch.manageModel());
  const popup = screen.lines(w.s, 180, 36);
  // Claude's accounts, by the mark each wears.
  const accountRows = (rows: string[]) =>
    rows
      .filter(row => row.includes("≡ * ") && row.includes("@"))
      .map(row => row.slice(row.indexOf("≡ * ")).replace(/[│ ]+$/, ""));
  expect(accountRows(expanded)).toEqual(accountRows(popup));
  expect(accountRows(expanded)).toHaveLength(2);
  for (const row of accountRows(expanded)) expect(row).toContain("━");
  expect(accountRows(expanded)[1]).toContain("$5.9k / $10k");
});

test("Report a bug opens an issue at once, filled in once its details are in, and copies them", () => {
  const s = status(),
    prefs = new Preferences(),
    menu = Menu.open("/tmp/report-test/control.sock");
  menu.item = "report_bug";
  // Already under way, so drawing doesn't ask the real daemon.
  (menu as unknown as { gathering: boolean }).gathering = true;
  // While the details are gathered, the button opens a blank issue.
  const gathering = draw(menu, 100, 30, 0, s, prefs).join("\n");
  expect(gathering).toContain("Gathering bug report info…");
  expect(gathering).not.toContain("Copy details");
  const early = hits(menu, 100, 30, s, prefs).filter(hit => "option" in hit);
  expect(new Set(early.map(hit => hit.option))).toEqual(new Set([0, 2, 3]));
  expect(gathering).toContain("/tmp/report-test/server.log");
  expect(
    menu.click(
      early.find(hit => hit.option === 2)!,
      s,
      prefs,
    ),
  ).toEqual({
    kind: "copy",
    text: "/tmp/report-test/server.log",
    copied: "log_path",
  });
  expect(menu.click(early[0], s, prefs)).toEqual({ kind: "open", url: "https://github.com/tals/corgi/issues/new" });
  menu.report = {
    corgi: "1.2.3 (abc1234), linux-x64",
    install: { path: "/usr/bin/corgi", auto_update: null },
    system: {
      os: "Ubuntu 24.04.1 LTS",
      os_timed_out: false,
      kernel: "Linux 6.8.0",
      locale: "C.UTF-8",
      shell: { path: "/usr/bin/fish", version: "fish, version 3.7.1" },
      agents: [
        {
          name: "Codex",
          version: "codex-cli 0.46.0",
          path: "/usr/bin/codex",
          old: false,
          unanswered: false,
          hooks: "installed",
        },
      ],
    },
    daemon: null,
    slow: { daemon: false, sessions: false, report: false },
    terminal: null,
    overrides: [],
    logs: { server: "/tmp/server.log", crashes: 0 },
    warnings: ["warn: only local"],
    hook_trouble: null,
    inference: null,
  };
  const shown = draw(menu, 100, 30, 0, s, prefs),
    text = shown.join("\n");
  // The details go in the issue and on the clipboard, not on the page.
  expect(text).not.toContain("fish, version 3.7.1");
  expect(text).toContain("ᴥ");
  const [button, copy] = hits(menu, 100, 30, s, prefs).filter(hit => "option" in hit),
    open = menu.click(button, s, prefs);
  expect(open?.kind).toBe("open");
  const url = (open as { url: string }).url;
  expect(url).toContain("https://github.com/tals/corgi/issues/new?body=");
  expect(decodeURIComponent(url)).toContain("- Shell: fish, version 3.7.1 (/usr/bin/fish)");
  // The label is a link the terminal and the link card take, under its own cells.
  const [link] = menu.hyperlinks(),
    row = shown.findIndex(line => line.includes("Open an Issue on GitHub"));
  expect(link).toMatchObject({ uri: url, row, start: shown[row].indexOf("Open") });
  const details = menu.click(copy, s, prefs) as { kind: string; text: string; copied: string };
  expect(details).toMatchObject({ kind: "copy", copied: "details" });
  expect(details.text).toContain("- Shell: fish, version 3.7.1 (/usr/bin/fish)");
  expect(details.text).not.toContain("only local");
  expect(text).not.toContain("Gathering bug report info");
  // It says so in place of its label, then goes back.
  menu.noteCopied("details", 0);
  const copied = draw(menu, 100, 30, 0, s, prefs).join("\n");
  expect(copied).toContain("✓ Copied");
  expect(copied).not.toContain("Copy details for a bug report");
  expect(draw(menu, 100, 30, 1500, s, prefs).join("\n")).toContain("Copy details for a bug report");
  // No browser opens over SSH, so the same button copies the link and says so.
  menu.terminal = { ...menu.terminal, ssh: true };
  expect(menu.click(button, s, prefs)).toEqual({ kind: "copy", text: url, copied: "link" });
  expect(draw(menu, 100, 30, 0, s, prefs).join("\n")).toContain("enter copy link");
  expect(menu.hyperlinks()[0]?.uri).toBe(url);
  menu.noteCopied("link", 0);
  const linked = draw(menu, 100, 30, 0, s, prefs).join("\n");
  expect(linked).toContain("✓ Copied");
  expect(linked).not.toContain("Open an Issue on GitHub");
  expect(linked).toContain("Copy details for a bug report");
  menu.full_path = "/tmp/full_bug_report.txt";
  const attach = draw(menu, 100, 30, 0, s, prefs).join("\n");
  expect(attach).toContain("Please attach /tmp/full_bug_report.txt,");
  expect(attach).toContain("Corgi runs on.");
});
test("the report log follows events, holds its place in history and returns to the report", async () => {
  const menu = Menu.open(),
    prefs = new Preferences(),
    s = status(),
    log = new SampleLog(),
    logPath = "/remote/runtime/" + "workspace-".repeat(8) + "/server.log";
  prefs.corgi_intensity = 0;
  menu.item = "report_bug";
  (menu as unknown as { gathering: boolean }).gathering = true;
  menu.enter(s, prefs);
  const conn = {
    call: async (
      op: string,
      q: { before: number | null; limit: number; query: string; offset: number; activity_and_warnings: boolean },
    ) => {
      expect(op).toBe("log.list");
      return {
        ok: true,
        path: logPath,
        ...log.page(q.before, q.limit, q.query, q.offset, undefined, q.activity_and_warnings),
      };
    },
  } as Pick<Connection, "call">;
  const render = (now: number) => draw(menu, 60, 24, now, s, prefs).join("\n");
  expect(render(0)).toContain("Loading events…");
  await menu.poll(conn, 60, 24, 1);
  const empty = render(1).split("\n"),
    pathRow = empty.findIndex(row => row.includes("server.log")),
    pathHit = menu.hit(60, 24, empty[pathRow].indexOf("server.log"), pathRow, s, prefs)!,
    copyPath = { kind: "copy", text: logPath, copied: "log_path" } as const;
  expect(empty.join("\n")).toContain("No events yet");
  expect(empty[pathRow + 1]).toContain("▸ Event log");
  expect(empty[pathRow]).toContain("…");
  expect(menu.click(pathHit, s, prefs)).toEqual(copyPath);
  expect(menu.enter(s, prefs)).toEqual(copyPath);
  for (let i = 0; i < 20; i++)
    if (i % 10 === 0)
      log.add({ kind: "turn.finished", message: "finished a turn", fields: { outcome: "completed" } }, "transcript", {
        kind: "conversation",
        id: i + 7,
        provider: "claude",
        name: `Review ${i}`,
      });
    else log.pane(i, "opened");
  await menu.poll(conn, 60, 24, 1100);
  const preview = render(1100).split("\n"),
    heading = preview.findIndex(row => row.includes("▸ Event log")),
    dog = preview.findLastIndex(row => row.includes("ᴥ")),
    last = dog - 2,
    visible = last - heading,
    count = `…${20 - visible} more`;
  expect(heading).toBeGreaterThan(preview.findIndex(row => row.includes("Gathering bug report info")));
  expect(visible).toBeGreaterThan(4);
  expect(preview[heading]).toContain(count);
  expect(preview[heading + 1]).toContain(`pane ${20 - visible}`);
  expect(preview[last]).toMatch(/│ +\d\d:\d\d:\d\d +opened +pane 19/);
  expect(preview[dog - 1]).not.toContain(count);
  expect(dog).toBe(24 - 4);
  draw(menu, 60, 40, 1100, s, prefs);
  await menu.poll(conn, 60, 40, 1100);
  const tall = draw(menu, 60, 40, 1100, s, prefs).join("\n");
  expect(tall).toContain("Review 0");
  expect(tall).toContain("pane 19");
  expect(tall).not.toMatch(/…\d+ more/);
  render(1100);
  await menu.poll(conn, 60, 24, 1100);
  expect(render(1100)).toBe(preview.join("\n"));
  const hit = menu.hit(60, 24, preview[heading].indexOf(count), heading, s, prefs);
  expect(hit).toEqual({ option: 3 });
  menu.click(hit!, s, prefs);
  expect(render(1100)).toContain("▾ Event log");
  await menu.poll(conn, 60, 24, 1101);
  const expanded = render(1101);
  expect(expanded).toMatch(/│ +\d\d:\d\d:\d\d\.\d{3}Z +opened +pane 19[^\n]*\n[^\n]*│ +\d{4}-\d\d-\d\d +daemon/);
  expect(expanded).toMatch(/opened +pane 18[\s\S]*opened +pane 19/);
  expect(expanded).not.toContain(count);
  expect(menu.key(9)).toBe(true);
  expect(menu.enter(s, prefs)).toEqual(copyPath);
  expect(menu.sequence("\x1b[Z")).toBe(true);
  menu.sequence("\x1b[5~");
  await menu.poll(conn, 60, 24, 1200);
  const older = render(1200);
  expect(older).not.toContain("pane 19");
  log.pane(20, "closed");
  await menu.poll(conn, 60, 24, 2300);
  expect(render(2300)).toBe(older);
  menu.sequence("\x1b[F");
  await menu.poll(conn, 60, 24, 2400);
  expect(render(2400)).toMatch(/closed +pane 20/);
  expect(render(2400)).toContain("/ search");
  menu.sequence("\x1b[5~");
  await menu.poll(conn, 60, 24, 2401);
  const beforeSearch = render(2401);
  menu.key(47);
  for (const byte of Buffer.from("review CLAUDE")) menu.key(byte);
  await menu.poll(conn, 60, 24, 2401);
  const filtered = render(2401);
  expect(filtered).toContain("2 of 21");
  const filteredPath = filtered.split("\n").findIndex(row => row.includes("server.log"));
  expect(
    menu.click(
      menu.hit(60, 24, filtered.split("\n")[filteredPath].indexOf("server.log"), filteredPath, s, prefs)!,
      s,
      prefs,
    ),
  ).toEqual(copyPath);
  expect(render(2401)).toBe(filtered);
  expect(menu.key(9)).toBe(true);
  expect(menu.enter(s, prefs)).toEqual(copyPath);
  expect(menu.key(9)).toBe(true);
  expect(render(2401)).toContain("2 of 21");
  expect(filtered).toMatch(/finished a turn +\* +Review 0/);
  expect(filtered).toMatch(/finished a turn +\* +Review 10/);
  expect(filtered).not.toContain("conversation 7");
  const marks: string[] = [];
  menu.marks = provider => {
    marks.push(provider);
    return true;
  };
  const wide = draw(menu, 130, 30, 2401, s, prefs).join("\n");
  expect(wide).toMatch(/│ +\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}Z +finished a turn +transcript +Review 10/);
  expect(wide).not.toContain("claude conversation");
  expect(marks).toEqual(["claude", "claude"]);
  menu.marks = null;
  expect(filtered).not.toContain("pane 20");
  menu.key(13);
  expect(menu.inputField()).toBeNull();
  menu.key(47);
  for (const byte of Buffer.from("\nmissing")) menu.paste(byte);
  await menu.poll(conn, 60, 24, 2402);
  expect(render(2402)).toContain("No matches.");
  expect(menu.inputField()?.raw()).toBe("review CLAUDE missing");
  expect(menu.escape(s, prefs)).toBe(true);
  await menu.poll(conn, 60, 24, 2403);
  expect(render(2403)).toBe(beforeSearch);
  expect(menu.escape(s, prefs)).toBe(true);
  expect(render(2401)).toContain("Open an Issue on GitHub");
  expect(menu.cursor).toBe(3);
  expect(render(2410)).toContain("▸ Event log");
  menu.key(47);
  for (const byte of Buffer.from("Review")) menu.key(byte);
  render(2411);
  await menu.poll(conn, 60, 24, 2411);
  expect(render(2411)).toContain("2 of 21");
  menu.escape(s, prefs);
  menu.escape(s, prefs);
  log.add({ kind: "message.received", message: "received a user message" }, "hook", {
    kind: "conversation",
    id: 22,
    provider: "claude",
    name: "Investigate a very long conversation title",
  });
  render(3500);
  await menu.poll(conn, 60, 24, 3500);
  const latest = render(3500).split("\n"),
    received = latest.find(row => row.includes("received a user message"))!,
    opened = latest.find(row => row.includes("pane 19"))!;
  expect(received).toMatch(/│ +\d\d:\d\d:\d\d +received a user message +\* +Invest[^\n]*…/);
  expect(received.indexOf("*")).toBe(opened.indexOf("pane 19"));
  menu.full_path = "/some/very/long/path/for/a/full/diagnostic/report.txt";
  const tiny = draw(menu, 44, 12, 3500, s, prefs),
    top = tiny.findIndex(row => row.includes("▸ Event log"));
  expect(tiny[top + 1]).toMatch(/│ +\d\d:\d\d:\d\d +received[^…]*… +\* +Inv[^…]*…/);
  expect(tiny[top]).toContain("…21 more");
  expect(tiny[top + 3]).toContain("ᴥ");
  menu.enter(s, prefs);
  expect(draw(menu, 44, 12, 3501, s, prefs).join("\n")).toContain("▾ Event log");
  const diagnostic = { at: Date.now(), kind: "diagnostic", subject: null, scope: "summary", source: "daemon" } as const;
  log.append({ ...diagnostic, level: "warn", message: "usage read failed" });
  log.append({ ...diagnostic, level: "info", message: "summary requested" });
  await menu.poll(conn, 60, 24, 4600);
  expect(render(4600)).toMatch(/usage read failed +summary/);
  expect(render(4600)).not.toContain("summary requested");
  menu.key(47);
  for (const byte of Buffer.from("summary info")) menu.key(byte);
  await menu.poll(conn, 60, 24, 4601);
  expect(render(4601)).toMatch(/summary requested +summary/);
  expect(render(4601)).not.toContain("usage read failed");
  log.append({ ...diagnostic, level: "info", message: "requested a new conversation summary" });
  await menu.poll(conn, 130, 30, 5700);
  expect(draw(menu, 130, 30, 5700, s, prefs).join("\n")).toMatch(/requested a new conversation summary +info +summary/);
  menu.noteCopied("log_path", 5700);
  expect(render(5701)).toContain("✓ Copied");
  expect(render(7200)).toContain("server.log");
});
test("a setup choice or provider the viewer doesn't know reads as auto and none", () => {
  expect([status({ choice: "future", provider: "future" }).choice, status({ provider: "future" }).provider]).toEqual([
    "auto",
    null,
  ]);
  expect([status({ choice: "off" }).choice, status({ choice: "codex", provider: "codex" }).provider]).toEqual([
    "off",
    "codex",
  ]);
});
