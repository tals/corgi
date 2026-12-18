import * as hostImages from "./host_images";
import { capture } from "./card_transition";
import * as rowGlide from "./row_glide";
import * as viewerRef from "./viewer_ref";
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import * as i18n from "./i18n";
import * as palette from "./palette";
import * as workspaceTint from "./workspace_tint";
import { Style, colors, fg, fgRgb, bgRgb, mix, underline, luminance, use, type Rgb } from "./palette";
import * as corgiAnimation from "./corgi_animation";
import * as corgiFrames from "./corgi_frames";
import { Terminal } from "./pane/terminal";
import * as screen from "./fixtures/screen";
import { View as ContextView } from "./usage/context_window";
import * as agentSections from "./agent_sections";
import * as sidebarRows from "./sidebar_rows";
import { section } from "./agent_order";
import { Writer, displayWidth, writeClipped, directoryLabel } from "./text";
import {
  View,
  Preview,
  entry,
  isMachine,
  targetKey,
  tally,
  badgeKind,
  badgeCounts,
  animationKey,
  groupEnd,
  workspaceEntry,
  work,
  drawResources,
  resourceAt,
  compactResourceAt,
  machineHeaderAt,
  machineDiagnosticAt,
  agentAt,
  workspaceIndexAt,
  writeExit,
  writeRevealedDetail,
  linkRange,
  portLabel,
  portLink,
  portName,
  portWorkspace,
  workspaceUrl,
  linkStatus,
  writePortLabel,
  drawPorts,
  PortMenu,
  ScopeMenu,
  gitWorkspace,
  gitActionWorkspace,
  drawGitAction,
  worktreeAt,
  worktreeBadge,
  relativeTime,
  elapsed,
  panel,
  active_name,
  active_meta,
  active_bar,
  ghost_bar,
  rule_underline,
  dotted_underline,
  dashed_underline,
  star_trim,
  lists_x,
  spotlight_dim,
  unlit,
  nap_fg,
  hover_rgb,
  hover_bg,
  workspace_card_bg,
  workspace_active_bg,
  type Entry,
  type WorkspaceEntry,
  type Hit,
  type RenameState,
  drawGitTooltip,
  indicator,
  status,
  rowDetail,
  activityKind,
  corgiMode,
} from "./sidebar";
import { Dialog } from "./name_dialog";
import type { RenameTarget } from "./inline_rename";

const selected_bg = palette.bg("selected");
/** The untinted section's stale name styles, in the theme in use. */
const staleNames = () => workspaceTint.look(0, 0).section.stale_names;
const count = (haystack: string, needle: string) => haystack.split(needle).length - 1;
const has = (haystack: string, needle: string) => haystack.includes(needle);
const draw = (view: View, entries: Entry[], workspaces: WorkspaceEntry[], now?: number) => {
  const w = new Writer();
  if (now === undefined) view.draw(w, entries, workspaces);
  else view.drawAt(w, entries, workspaces, now);
  return w.buffered();
};
const shifted = (bytes: string, columns: number) =>
  bytes.replace(/\x1b\[(\d+);(\d+)H/g, (_, row, column) => `\x1b[${row};${Number(column) + columns}H`);
/** The herd's frame at `tick` on a row of the 28-column lists, without its colors. */
const herd = (tick: number) => corgiAnimation.writeHerd(22, tick).replace(/\x1b\[[^m]*m/g, "");

const hostText = (bytes: string, cols = 100, rows = 30) => screen.text(bytes, cols, rows);
const H = (tag: string, value?: number): Hit =>
  value === undefined ? ({ tag } as Hit) : ({ tag, [tag]: value } as Hit);
const hot = work({ id: 1, known: true, cpu: 182, memory: 3n * 2n ** 30n, read: 0n, written: 0n, cpu_pressure: true });

test("resource row omits unavailable metrics and I/O, and preserves real zeros", () => {
  const view = View.init(100, 30, true, 0, 0);
  let w = new Writer();
  drawResources(w, work({ id: 1 }), view, false, false);
  expect(has(w.s, "--")).toBe(false);
  expect(has(w.s, "C")).toBe(false);
  expect(has(w.s, "M")).toBe(false);
  expect(has(w.s, "↕")).toBe(false);
  expect(has(w.s, "›")).toBe(false);
  w = new Writer();
  drawResources(w, work({ id: 1, known: true, cpu: 0, memory: 0n, read: 0n, written: 0n }), view, false, false);
  expect(has(w.s, "C 0%")).toBe(true);
  expect(has(w.s, "M 0M")).toBe(true);
  expect(has(w.s, "›")).toBe(true);
  w = new Writer();
  drawResources(
    w,
    work({ id: 1, known: true, cpu: 0, memory: 0n, read: 3_000_000n, written: 1_000_000n }),
    view,
    false,
    false,
  );
  expect(has(w.s, "↕")).toBe(false);
  expect(has(w.s, "M/s")).toBe(false);
});

test("resource readings turn off as a whole", () => {
  let view = View.init(100, 30, true, 0, 0).withWorkspaces(1, 0).withWidth(46);
  let w = new Writer();
  drawResources(w, hot, view, false, false);
  expect(has(w.s, "CPU 182%")).toBe(true);
  expect(has(w.s, "Memory 3.0G")).toBe(true);
  expect(has(w.s, "\x1b[22m" + fg("warm") + "CPU")).toBe(true);
  // Narrower sidebars shorten labels rather than clipping values.
  w = new Writer();
  drawResources(w, hot, view.withWidth(40), false, false);
  expect(has(w.s, "CPU 182%")).toBe(true);
  expect(has(w.s, "Mem 3.0G")).toBe(true);
  expect(has(w.s, "Memory")).toBe(false);
  w = new Writer();
  drawResources(w, hot, view.withWidth(26), false, false);
  expect(has(w.s, "C 182%")).toBe(true);
  expect(has(w.s, "M 3.0G")).toBe(true);
  expect(has(w.s, "Mem")).toBe(false);
  w = new Writer();
  view.resources = { enabled: false };
  drawResources(w, hot, view, false, false);
  expect(has(w.s, "C")).toBe(false);
  view.resources = { enabled: true };
  const entries = [workspaceEntry({ id: viewerRef.workspace(1, 1), name: "a", cwd: "", active: true, resources: hot })];
  expect(resourceAt(view, entries, 3, 4)).not.toBeNull();
  let quiet = view.clone();
  quiet.rows = quiet.screen = 20;
  expect(resourceAt(quiet, entries, 3, 4)).toBeNull();
  quiet = view.clone();
  quiet.resources = { enabled: false };
  expect(resourceAt(quiet, entries, 3, 4)).toBeNull();
  // On top, the card measures the window, not the band.
  const band = View.init(100, 56, true, 0, 0, null, 14).withWorkspaces(1, 0).withWidth(46);
  expect(resourceAt(band, entries, 4, 4)).not.toBeNull();
});

test("readings off removes the resource row and moves the separator under the status", () => {
  let view = View.init(100, 30, true, 0, 0);
  view.resources = { enabled: false };
  const paged = view.withWorkspaces(8, 99);
  expect(paged.workspaceCapacity()).toBe(5);
  expect(paged.workspace_offset).toBe(3);
  expect(paged.hit(24, 2)).toEqual(H("workspace", 3));
  expect(paged.hit(24, 3)).toEqual(H("workspace", 3));
  expect(paged.hit(24, 4)).toEqual(H("workspace", 4));
  expect(paged.hit(24, 11)).toEqual(H("workspace", 7));
  expect(paged.hit(24, 12)).toEqual(H("none"));
  expect(paged.workspaceDrop(5, 4)!.index).toBe(4);
  const entries = [
    workspaceEntry({
      id: viewerRef.workspace(1, 1),
      name: "first",
      cwd: "",
      active: false,
      resources: hot,
      stats: { tools: 12, input: 0, output: 0, tokens_known: false },
    }),
    workspaceEntry({ id: viewerRef.workspace(1, 2), name: "second", cwd: "", active: true, resources: hot }),
  ];
  view = view.withWorkspaces(entries.length, 0);
  const frame = draw(view, [], entries);
  expect(has(frame, "182%")).toBe(false);
  expect(has(frame, "\x1b[4;3H" + panel + rule_underline)).toBe(true);
  expect(has(frame, rule_underline + "⚒12")).toBe(true);
  expect(has(frame, "\x1b[5;3H" + active_name + "second")).toBe(true);
  // The last workspace has no separator.
  expect(has(frame, "\x1b[6;3H" + active_meta + "\x1b[4;")).toBe(false);
  expect(resourceAt(view, entries, 3, 4)).toBeNull();
});

test("directory labels keep path boundaries, Unicode and terminal safety", () => {
  expect(directoryLabel("/home/tal/dev/corgi", "/home/tal", 256)).toBe("~/dev/corgi");
  expect(directoryLabel("/home/tally", "/home/tal", 256)).toBe("/home/tally");
  expect(directoryLabel("/home/tal/项目", "/home/tal", 256)).toBe("~/项目");
  expect(directoryLabel("/tmp/\x1b[2J\noops", null, 256)).toBe("/tmp/?[2J?oops");
  const w = new Writer();
  writeClipped(w, "ab项目", 5);
  expect(w.s).toBe("ab项");
});

test("all three workspace rows select while bottom controls remain distinct", () => {
  const view = View.init(100, 30, true, 0, 0).withWorkspaces(2, 0);
  expect(view.hit(24, 2)).toEqual(H("workspace", 0));
  expect(view.hit(24, 3)).toEqual(H("workspace", 0));
  expect(view.hit(24, 4)).toEqual(H("workspace", 0));
  expect(view.hit(24, 5)).toEqual(H("workspace", 1));
  expect(view.hit(24, 6)).toEqual(H("workspace", 1));
  expect(view.hit(24, 7)).toEqual(H("workspace", 1));
  expect(view.hit(2, 12)).toEqual(H("none"));
  expect(view.hit(2, 13)).toEqual(H("none"));
  expect(view.hit(17, 0)).toEqual(H("workspace_new"));
  expect(view.hit(21, 0)).toEqual(H("workspace_new"));
  expect(view.hit(22, 0)).toEqual(H("none"));
  expect(view.hit(23, 0)).toEqual(H("toggle"));
  expect(View.init(100, 12, true, 0, 0).width).toBe(0);
  const compact = View.init(100, 13, true, 0, 0).withWorkspaces(2, 0);
  expect(compact.hit(24, 3)).toEqual(H("workspace", 0));
  expect(compact.hit(24, 4)).toEqual(H("workspace", 0));
  expect(compact.hit(24, 5)).toEqual(H("none"));
  const paged = view.withWorkspaces(8, 99);
  expect(paged.workspaceCapacity()).toBe(4);
  expect(paged.workspace_offset).toBe(4);
  expect(paged.hit(24, 9)).toEqual(H("workspace", 6));
  expect(paged.hit(24, 12)).toEqual(H("workspace", 7));
  expect(paged.workspaceThumb()).toEqual({ start: 6, len: 5 });
  expect(paged.withWorkspaces(8, 0).workspaceThumb()).toEqual({ start: 0, len: 5 });
  expect(view.withWorkspaces(4, 0).workspaceThumb()).toBeNull();
  expect(draw(paged, [], [], 0)).not.toContain(" <  > ");
});

test("unpushed badge retains its columns beside a long workspace name", () => {
  const view = View.init(100, 30, true, 0, 0).withWorkspaces(1, 0);
  const out = draw(
    view,
    [],
    [
      workspaceEntry({
        id: viewerRef.workspace(1, 1),
        name: "abcdefghijklmnopqrstuvwxyz",
        cwd: "/tmp",
        active: true,
        git_ahead: 123,
      }),
    ],
  );
  expect(has(out, "abcdefghijklmnopqrs")).toBe(true);
  expect(has(out, "abcdefghijklmnopqrst")).toBe(false);
  expect(has(out, "\x1b[3;23H" + fg("warm") + "↑123")).toBe(true);
});

test("active workspace bar is a half block with or without Kitty graphics", () => {
  const entries = [
    workspaceEntry({ id: viewerRef.workspace(1, 1), name: "Other", cwd: "/tmp", active: false }),
    workspaceEntry({ id: viewerRef.workspace(1, 2), name: "Project", cwd: "/tmp", active: true }),
  ];
  for (const supported of [true, false]) {
    const view = View.init(100, 30, true, 0, 0).withWorkspaces(entries.length, 0);
    view.supports_kitty_graphics = supported;
    const out = draw(view, [], entries);
    for (const row of ["\x1b[6;2H", "\x1b[7;2H", "\x1b[8;2H"]) expect(has(out, row + active_bar)).toBe(true);
    expect(has(out, "\x1b[3;2H" + active_bar)).toBe(false);
    expect(has(out, active_name + "Project")).toBe(true);
  }
});

test("a dragged workspace takes the selected tint and a strong bar", () => {
  const entries = [
    workspaceEntry({ id: viewerRef.workspace(1, 1), name: "Other", cwd: "/tmp", active: false }),
    workspaceEntry({ id: viewerRef.workspace(1, 2), name: "Project", cwd: "/tmp", active: true }),
  ];
  const view = View.init(100, 30, true, 0, 0).withWorkspaces(entries.length, 0);
  view.dragged_workspace = 0;
  const out = draw(view, [], entries);
  expect(has(out, active_name + "Other")).toBe(true);
  for (const row of ["\x1b[3;2H", "\x1b[4;2H", "\x1b[5;2H"]) expect(has(out, row + ghost_bar)).toBe(true);
  expect(has(out, "\x1b[6;2H" + active_bar)).toBe(true);
});

test("unnamed agent rows show the provider name and keep explicit session names", () => {
  const entries = [
    entry({ target: viewerRef.pane(0, 1), provider: "opencode2", state: "idle" }),
    entry({ target: viewerRef.pane(0, 2), provider: "opencode2", name: "Align UI elements", state: "idle" }),
  ];
  const view = View.init(100, 30, true, 0, entries.length).withEntries(entries);
  const out = hostText(draw(view, entries, []));
  expect(out).toContain("OpenCode");
  expect(out).toContain("Align UI elements");
  expect(out).not.toContain("opencode2");
});

test("agent rows take the workspace bars: active when focused outside groups, strong when dragged", () => {
  const group = entry({
    target: { group: viewerRef.workspace(0, 1) },
    name: "corgi",
    provider: "codex",
    state: "idle",
    group: { agents: 2, working: 0, attention: 0, folded: false, current: true },
  });
  const agents_only = [
    entry({ target: viewerRef.pane(0, 1), name: "api refactor", provider: "codex", state: "idle", focused: true }),
    entry({ target: viewerRef.pane(0, 2), name: "release notes", provider: "claude", state: "idle" }),
  ];
  const grouped = [group, ...agents_only];
  let view = View.init(100, 30, true, 0, agents_only.length).withEntries(agents_only);
  for (const dragged of [null, 1]) {
    view.dragged = dragged;
    const out = draw(view, agents_only, []);
    for (let row = 0; row < 4; row++) {
      expect(has(out, `\x1b[${view.middle() + 3 + row};2H${active_bar}`)).toBe(row < 2);
      expect(has(out, `\x1b[${view.middle() + 3 + row};2H${ghost_bar}`)).toBe(dragged !== null && row >= 2);
    }
  }
  view.dragged = null;
  view = view.withEntries(grouped);
  expect(has(draw(view, grouped, []), active_bar)).toBe(false);
});

test("a hovered agent's rows tint halfway to selected, and a selected one keeps its tint", () => {
  const entries = [
    entry({ target: viewerRef.pane(0, 1), name: "api refactor", provider: "codex", state: "idle" }),
    entry({ target: viewerRef.pane(0, 2), name: "release notes", provider: "claude", state: "idle" }),
  ];
  const view = View.init(100, 30, true, 0, entries.length).withEntries(entries);
  view.hovered = 0;
  let out = draw(view, entries, []);
  for (let row = 0; row < 4; row++)
    expect(has(out, `\x1b[${view.middle() + 3 + row};2H\x1b[0m` + hover_bg)).toBe(row < 2);
  // The sleeper blends against the tint, not the panel.
  const sleeper = corgiAnimation.idle(6, { background: hover_rgb });
  expect(count(out, sleeper)).toBe(1);
  entries[0].focused = true;
  out = draw(view, entries, []);
  expect(has(out, hover_bg)).toBe(false);
  expect(has(out, "\x1b[0m" + selected_bg)).toBe(true);
});

test("subagent badge shares the second row without reserving empty space", () => {
  const e = entry({
    target: viewerRef.pane(0, 1),
    name: "Long agent title",
    provider: "codex",
    state: "working",
    activity: "abcdefghijklmnopqrstu",
    subagents: { running: 2, blocked: 0, waiting: true },
  });
  for (const width of [20, 28, 40]) {
    const view = View.init(100, 30, true, 0, 1).withWidth(width);
    const out = draw(view, [e], []);
    expect(has(out, `\x1b[18;${width - 3}H` + fg("accent") + "↳2")).toBe(true);
    expect(has(out, "Waiting")).toBe(true);
    expect(view.hit(width - 3, 17)).toEqual(H("entry", 0));
  }
  e.subagents = { running: 0, blocked: 0, waiting: false };
  const out = draw(View.init(100, 30, true, 0, 1), [e], []);
  expect(has(out, "↳")).toBe(false);
  expect(has(out, e.activity)).toBe(true);
});

test("an empty agent list points to New beside the shortcut keycap", () => {
  for (const width of [20, 28, 40]) {
    const view = View.init(100, 30, true, 0, 0).withWidth(width);
    view.new_shortcut = "Ctrl+A c";
    const out = draw(view, [], []),
      rows = hostText(out).split("\n"),
      hint = rows[view.middle() + 3];
    expect(out).toContain(palette.keycap + " Ctrl+A c ");
    expect(hint).toContain("Ctrl+A c");
    expect(view.hit(hint.indexOf("↑"), view.middle())).toEqual(H("agent_new"));
    expect(rows[view.middle() + 1].slice(0, width - 1).trim()).toBe("");
    expect(view.hit(3, view.middle() + 1)).toEqual(H("none"));
    expect(rows[view.middle() + 2].slice(0, width - 1).trim()).toBe("");
    expect(out).not.toContain("No agents yet");
    expect(out).not.toContain("Launch inside a pane:");
  }
});

test("an unread agent takes the bold dot and a bold name, and working takes the arrow", () => {
  const e = entry({
    target: viewerRef.pane(0, 1),
    name: "Release notes",
    provider: "codex",
    state: "idle",
    attention: "finished",
  });
  const view = View.init(100, 30, true, 0, 1);
  const lit = "\x1b[1m" + fg("accent");
  let out = draw(view, [e], []);
  expect(has(out, lit + "●")).toBe(true);
  expect(has(out, "\x1b[1m" + fg("strong") + "Release notes")).toBe(true);
  e.state = "working";
  out = draw(view, [e], []);
  expect(has(out, lit + "▶")).toBe(true);
  expect(has(out, "\x1b[22m" + fg("text") + "Release notes")).toBe(true);
});

test("a paused agent takes the pause glyph, green while unread and gray once read", () => {
  const e = entry({
    target: viewerRef.pane(0, 1),
    name: "Squash history",
    provider: "claude",
    state: "idle",
    attention: "finished",
    paused: true,
  });
  const view = View.init(100, 30, true, 0, 1);
  let out = draw(view, [e], []);
  expect(has(out, "\x1b[1m" + fg("accent") + "‖")).toBe(true);
  expect(has(out, "\x1b[1m" + fg("strong") + "Squash history")).toBe(true);
  expect(has(out, "●")).toBe(false);
  expect(has(out, "Paused")).toBe(false);
  // While paused, tallies and offscreen badges still count it as working rather than idle or unread.
  const counts = { agents: 0, working: 0, attention: 0 };
  tally(counts, e.state, e.attention, e.paused);
  expect(counts).toEqual({ agents: 1, working: 1, attention: 0 });
  expect(badgeKind(e)).toBe("working");
  e.attention = "none";
  out = draw(view, [e], []);
  expect(has(out, fg("muted") + "‖")).toBe(true);
  expect(has(out, "○")).toBe(false);
  // Only an idle agent shows it.
  e.state = "working";
  out = draw(view, [e], []);
  expect(has(out, "‖")).toBe(false);
});

test("a card has no machine tag and a list no active section unless given", () => {
  expect(workspaceEntry({ id: viewerRef.workspace(1, 1), name: "alpha", cwd: "/tmp", active: false }).tag).toBe("");
  const view = View.init(100, 30, true, 0, 0);
  expect(view.workspace_section).toBeNull();
  expect(view.withWorkspaces(2, 0, ["", "home"], [false, false]).workspace_section).toBeNull();
  expect(view.withWorkspaces(2, 0, ["", "home"], [false, false], 1).workspace_section).toBe(1);
});

/** The 0-based row the cursor was last moved to before `needle`. */
const rowOf = (bytes: string, needle: string) => {
  const moves = [...bytes.slice(0, bytes.indexOf(needle)).matchAll(/\x1b\[(\d+);\d+H/g)];
  return Number(moves.at(-1)![1]) - 1;
};
const card = (id: number, name: string, stale_step = 0, machine = "", fields: Partial<WorkspaceEntry> = {}) =>
  workspaceEntry({ id: viewerRef.workspace(1, id), name, cwd: "/tmp", active: false, stale_step, machine, ...fields });

test("the active heading takes the line above the section's first shown row, which no click or machine header claims", () => {
  const machines = ["", "", "home", "lab"],
    folded = machines.map(() => false);
  const view = View.init(100, 50, true, 0, 0, 24).withWorkspaces(4, 0, machines, folded, 2);
  expect(machines.map((_, i) => view.workspaceY(i))).toEqual([3, 6, 10, 14]);
  expect(view.hit(3, 2)).toEqual({ tag: "none" });
  expect(view.workspaceAt(2, 0)).toBeNull();
  expect(machineHeaderAt(view, 10, 2)).toBeNull();
  for (let i = 0; i < machines.length; i++) {
    const y = view.workspaceY(i);
    expect(view.hit(3, y)).toEqual({ tag: "workspace", workspace: i });
    expect(view.workspaceAt(y + 2, 2)).toBe(i);
    expect(machineHeaderAt(view, 10, y - 1)?.machine ?? "").toBe(machines[i]);
    expect(view.workspaceDrop(3, y)?.index).toBe(i);
  }
  // Scrolled within the section the heading stays on top; past it, a machine header is.
  const longer = ["", "", "", "home", "home", "lab"],
    at = (offset: number) =>
      View.init(100, 20, true, 0, 0, 24).withWorkspaces(
        6,
        offset,
        longer,
        longer.map(() => false),
        3,
      );
  expect(at(1).workspaceY(1)).toBe(3);
  expect(at(1).hit(3, 2)).toEqual({ tag: "none" });
  expect(at(3).workspace_offset).toBe(3);
  expect(at(3).workspaceY(3)).toBe(3);
  expect(machineHeaderAt(at(3), 10, 2)?.machine).toBe("home");
  // An empty section's heading sits above the first block's machine header.
  const blocks = ["home", "home", "home", "lab"],
    empty = (offset: number) =>
      View.init(100, 20, true, 0, 0, 24).withWorkspaces(
        4,
        offset,
        blocks,
        blocks.map(() => false),
        0,
      );
  expect(blocks.slice(0, 3).map((_, i) => empty(0).workspaceY(i))).toEqual([4, 7, 10]);
  expect(empty(0).hit(3, 2)).toEqual({ tag: "none" });
  expect(machineHeaderAt(empty(0), 10, 2)).toBeNull();
  expect(machineHeaderAt(empty(0), 10, 3)?.machine).toBe("home");
  expect(empty(1).workspace_offset).toBe(1);
  expect(empty(1).workspaceY(1)).toBe(3);
  // A machine whose rows all sit in the section keeps only its header line below it.
  const header_only = View.init(100, 50, true, 0, 0, 24).withWorkspaces(
    3,
    0,
    ["", "home", "lab"],
    [false, true, false],
    1,
  );
  expect([0, 1, 2].map(i => header_only.workspaceY(i))).toEqual([3, 7, 8]);
  expect(machineHeaderAt(header_only, 10, 6)?.machine).toBe("home");
  expect(machineHeaderAt(header_only, 10, 7)?.machine).toBe("lab");
  expect(header_only.hit(3, 7)).toEqual({ tag: "none" });
  expect(header_only.hit(3, 8)).toEqual({ tag: "workspace", workspace: 2 });
  // Without a section nothing moves.
  expect(View.init(100, 50, true, 0, 0, 24).withWorkspaces(2, 0, ["", ""], [false, false]).workspaceY(0)).toBe(2);
});

test("workspace capacity, scroll limits and reveal count the active heading, with or without machine headers", () => {
  const layouts: [string[], boolean[], number][] = [
    [["", "", "", "home", "home", "lab", "lab"], [], 3],
    [["home", "home", "lab", "lab", "lab"], [], 0],
    [["", "", "", "", "", ""], [], 6],
    [["", "", "home", "lab", "lab"], [false, false, true], 2],
  ];
  for (const rows of [13, 16, 20, 24, 30, 50])
    for (const [machines, given, section] of layouts) {
      const folded = machines.map((_, i) => given[i] ?? false),
        at = (offset: number) =>
          View.init(100, rows, true, 0, 0, 24).withWorkspaces(machines.length, offset, machines, folded, section);
      const end = at(999);
      expect(end.workspace_offset + end.workspaceCapacity()).toBe(machines.length);
      for (let offset = 0; offset <= end.workspace_offset; offset++) {
        const view = at(offset),
          last = offset + view.workspaceCapacity() - 1;
        // Each row counted fits above the rule, its header alone for a folded one; the next doesn't.
        expect(view.workspaceY(last) + (folded[last] ? -1 : 1)).toBeLessThan(view.workspaceEnd());
        if (last + 1 < machines.length && !folded[last + 1])
          expect(view.workspaceY(last + 1) + 1).toBeGreaterThanOrEqual(view.workspaceEnd());
      }
      for (let i = 0; i < machines.length; i++) {
        const shown = at(at(0).workspaceReveal(i));
        expect(i).toBeGreaterThanOrEqual(shown.workspace_offset);
        expect(i).toBeLessThan(shown.workspace_offset + shown.workspaceCapacity());
      }
    }
});

test("the active heading gives way where it would leave no room for the card under it", () => {
  const machines = ["", "", "home", "lab"],
    folded = [false, false, true, true],
    at = (rows: number) =>
      View.init(100, rows, true, 0, 0).withArchives(1, false, 0, false).withWorkspaces(4, 0, machines, folded, 2);
  // One card fits: it shows, without the heading.
  const short = at(13);
  expect([short.workspaceHeading(0), short.workspaceY(0), short.workspaceCapacity()]).toEqual([false, 2, 1]);
  // With a line to spare, the heading is back.
  const tall = at(15);
  expect([tall.workspaceHeading(0), tall.workspaceY(0), tall.workspaceCapacity()]).toEqual([true, 3, 1]);
  // An empty section's heading gives way to the first block's card the same way.
  const empty = View.init(100, 13, true, 0, 0).withWorkspaces(2, 0, ["home", "home"], [true, false], 0);
  expect([empty.workspaceHeading(0), empty.workspaceY(1), empty.workspaceCapacity()]).toEqual([false, 3, 2]);
});
test("the active heading takes Starred's gold rules, label and count, without a chevron", () => {
  const rows = [card(1, "alpha"), card(2, "bravo"), card(3, "charlie", 2, "home")];
  const view = View.init(100, 30, true, 0, 0).withWorkspaces(3, 0, ["", "", "home"], [false, false, false], 2);
  const out = draw(view, [], rows),
    lines = screen.lines(out, 100, 30);
  expect(lines[2].slice(0, view.width)).toMatch(/^  ━+ ▶ active 2 ━+│$/);
  expect(has(out, `\x1b[1m${fg("gold")}▶ ${fg("gold")}active\x1b[22m ${star_trim}2 ${star_trim}━`)).toBe(true);
  expect(lines[view.workspaceY(0)]).toContain("alpha");
  expect(lines[view.workspaceY(2) - 1]).toMatch(/▾ +home/);
  // An empty section keeps its heading, the first machine's header below it.
  const empty = View.init(100, 30, true, 0, 0).withWorkspaces(1, 0, ["home"], [false], 0),
    shown = screen.lines(draw(empty, [], [card(3, "charlie", 2, "home")]), 100, 30);
  expect(shown[2]).toMatch(/━ ▶ active 0 ━/);
  expect(shown[3]).toMatch(/▾ +home/);
  // A machine whose rows all sit in the section shows its header, unfolded, and no card.
  const header_only = View.init(100, 30, true, 0, 0).withWorkspaces(2, 0, ["", "home"], [false, true], 1),
    drawn = screen.lines(draw(header_only, [], [card(1, "alpha"), card(2, "hidden", 0, "home")]), 100, 30);
  expect(drawn[header_only.workspaceY(1) - 1]).toMatch(/▾ +home/);
  expect(drawn.join("\n")).not.toContain("hidden");
  // Scrolled past the section, there's no heading.
  const past = View.init(100, 13, true, 0, 0).withWorkspaces(3, 2, ["", "", "home"], [false, false, false], 2);
  expect(past.workspace_offset).toBe(2);
  expect(screen.text(draw(past, [], rows), 100, 13)).not.toContain("active");
});

test("with an active section, the dashed divider runs under its last row or its heading, and blocks keep plain rules", () => {
  // home's active card above its stale one would take the divider without a section.
  const rows = [card(1, "alpha"), card(2, "bravo"), card(3, "charlie", 0, "home"), card(4, "delta", 3, "home")];
  const machines = rows.map(r => r.machine),
    folded = rows.map(() => false);
  const plain = View.init(100, 60, true, 0, 0).withWorkspaces(4, 0, machines, folded);
  let out = draw(plain, [], rows);
  expect(count(out, dashed_underline)).toBe(1);
  expect(rowOf(out, dashed_underline)).toBe(plain.workspaceY(2) + 2);
  const combined = plain.withWorkspaces(4, 0, machines, folded, 2);
  out = draw(combined, [], rows);
  expect(count(out, dashed_underline)).toBe(1);
  expect(rowOf(out, dashed_underline)).toBe(combined.workspaceY(1) + 2);
  expect(count(out, rule_underline)).toBeGreaterThanOrEqual(2);
  // Without readings the divider underlines the status row.
  combined.resources = { enabled: false };
  out = draw(combined, [], rows);
  expect(rowOf(out, dashed_underline)).toBe(combined.workspaceY(1) + 1);
  // An empty section's divider underlines its heading, and only it.
  const empty = plain.withWorkspaces(2, 0, machines.slice(2), [false, false], 0);
  out = draw(empty, [], rows.slice(2));
  expect(count(out, dashed_underline)).toBe(1);
  expect(rowOf(out, dashed_underline)).toBe(2);
});

test("a section card names its machine, dimmed, right of its name and left of its ports or git badge", () => {
  const view = View.init(100, 30, true, 0, 0).withWidth(40).withWorkspaces(1, 0);
  const nameLine = (ws: WorkspaceEntry) => screen.lines(draw(view, [], [ws]), 100, 30)[2].slice(0, view.width);
  const api = card(1, "api", 0, "", { tag: "buildbox" });
  expect(nameLine(api)).toMatch(/^  api +buildbox │$/);
  expect(has(draw(view, [], [api]), `\x1b[22m${fg("faint")}buildbox`)).toBe(true);
  // On a selected or tinted card, faint would be too dim to read.
  expect(has(draw(view, [], [{ ...api, active: true }]), `\x1b[22m${fg("muted")}buildbox`)).toBe(true);
  const tinted = view.withWorkspaces(1, 0);
  tinted.workspace_tint = 100;
  expect(has(draw(tinted, [], [api]), `\x1b[22m${fg("muted")}buildbox`)).toBe(true);
  expect(nameLine({ ...api, git_ahead: 2 })).toMatch(/^  api +buildbox ↑2 +│$/);
  // With ports the tag ends a cell before the link and never takes its clicks.
  const endpoints = [endpoint({ scheme: "http", http_status: 200 })];
  const linked = {
    ...api,
    git_ahead: 2,
    ports: { workspaces: [{ id: api.id, endpoints }] },
  };
  const range = linkRange(view, linked, [linked]),
    line = nameLine(linked),
    tag = line.indexOf("buildbox");
  expect(tag).toBeGreaterThan(" api".length);
  expect(tag + "buildbox".length).toBe(range.start - 1);
  for (let x = tag; x < tag + "buildbox".length; x++) expect(portLink(view, [linked], x, 2)).toBeNull();
  expect(portLink(view, [linked], range.start, 2)).toBe("http://localhost:3000");
  // Nothing for an empty tag.
  expect(nameLine({ ...api, tag: "" })).toMatch(/^  api +│$/);
  expect(draw(view, [], [{ ...api, tag: "" }])).toBe(draw(view, [], [card(1, "api")]));
});

test("a rename's notice keeps the background of the card it's on", () => {
  const ws = card(1, "api"),
    view = View.init(100, 30, true, 0, 0)
      .withWorkspaces(1, 0)
      .withRename(renaming(ws.id, "x", "", "Busy: try again"));
  view.workspace_tint = 100;
  const { panel, hover } = view.sectionStyle(),
    fill = () => {
      const before = draw(view, [], [ws]).split("Busy")[0];
      return before.slice(before.lastIndexOf("\x1b[0m") + "\x1b[0m".length);
    };
  expect(fill().startsWith(panel.replace("\x1b[0m", ""))).toBe(true);
  view.workspace_hover = 0;
  expect(fill().startsWith(hover.replace("\x1b[0m", ""))).toBe(true);
});

test("a machine tag gives way to the name: shortened to three characters and an ellipsis, then left out", () => {
  const view = View.init(100, 30, true, 0, 0).withWorkspaces(1, 0);
  const words = (ws: WorkspaceEntry) =>
    screen
      .lines(draw(view, [], [ws]), 100, 30)[2]
      .slice(0, view.width - 1)
      .trim()
      .split(/ +/)
      .filter(word => word !== "↑2");
  for (const git_ahead of [null, 2]) {
    const seen = new Set<string>();
    for (let length = 1; length <= 30; length++) {
      const bare = card(1, "abcdefghijklmnopqrstuvwxyz0123".slice(0, length), 0, "", { git_ahead }),
        tagged = { ...bare, tag: "buildbox" };
      const [shown, tag] = words(tagged);
      // The name shows as far as it does without a tag.
      expect(shown).toBe(words(bare)[0]);
      if (tag === undefined) {
        seen.add("left out");
        expect(draw(view, [], [tagged])).toBe(draw(view, [], [bare]));
      } else if (tag === "buildbox") seen.add("whole");
      else {
        seen.add("shortened");
        expect(tag).toMatch(/^bu(i|il|ild|ildb|ildbo)…$/);
      }
    }
    // Without a badge, the git column a full name stops short of still fits a shortened tag.
    expect([...seen].sort()).toEqual(git_ahead === null ? ["shortened", "whole"] : ["left out", "shortened", "whole"]);
  }
});

test("a dashed divider separates the last active workspace from the stale ones on its machine", () => {
  const card = (id: number, name: string, stale_step: number, machine = "") =>
    workspaceEntry({ id: viewerRef.workspace(1, id), name, cwd: "/tmp", active: false, stale_step, machine });
  const rows = [card(1, "alpha", 0), card(2, "bravo", 0), card(3, "charlie", 2), card(4, "delta", 4)];
  const view = View.init(100, 60, true, 0, 0).withWorkspaces(rows.length, 0);
  let out = draw(view, [], rows);
  expect(count(out, dashed_underline)).toBe(1);
  // Between the active ones, and between the stale ones, the usual solid divider.
  expect(count(out, rule_underline)).toBeGreaterThanOrEqual(2);
  // No stale workspace, no boundary.
  out = draw(
    view,
    [],
    rows.map(r => ({ ...r, stale_step: 0 })),
  );
  expect(count(out, dashed_underline)).toBe(0);
  // Another machine's stale workspace below is no boundary of this one.
  out = draw(view, [], [card(1, "alpha", 0, "home"), card(2, "bravo", 2, "lab")]);
  expect(count(out, dashed_underline)).toBe(0);
});

test("a stale workspace's name fades by step; badges, status and a selected row keep their colors", () => {
  const names = ["zero", "one", "two", "three", "four", "five"];
  const rows = names.map((name, step) =>
    workspaceEntry({
      id: viewerRef.workspace(1, step + 1),
      name,
      cwd: "/tmp",
      active: false,
      stale_step: step,
      working: 1,
      attention: 2,
    }),
  );
  const view = View.init(100, 60, true, 0, 0).withWorkspaces(rows.length, 0);
  let out = draw(view, [], rows);
  expect(has(out, panel + "zero")).toBe(true);
  for (let step = 1; step <= 5; step++) expect(has(out, staleNames()[step - 1] + names[step])).toBe(true);
  expect(new Set(staleNames()).size).toBe(5);
  // Only the name fades: every row's status keeps the panel and agent colors.
  expect(count(out, panel + "\x1b[22m\x1b[1m" + fg("accent") + "▶1")).toBe(6);
  expect(count(out, "\x1b[1m" + fg("warm") + " ●2")).toBe(6);
  // The selected row, and a dragged one, stay readable.
  out = draw(view, [], [{ ...rows[3], active: true }]);
  expect(has(out, active_name + "three")).toBe(true);
  expect(staleNames().some(style => has(out, style))).toBe(false);
  // A disconnected machine's row dims as before, the fade under it.
  const away = workspaceEntry({
    id: viewerRef.workspace(1, 9),
    name: "away",
    cwd: "/tmp",
    active: false,
    stale_step: 2,
    unavailable: "Offline",
  });
  out = draw(View.init(100, 30, true, 0, 0).withWorkspaces(1, 0), [], [away]);
  expect(has(out, "away")).toBe(true);
  expect(has(out, staleNames()[1] + "away")).toBe(false);
});
test("a card auto-order moves fades whole through writeExit, the stronger of it and a machine's dimming winning", () => {
  const faded = (sgr: string, text: string, progress: number) => {
    const w = new Writer();
    writeExit(w, sgr + text, progress);
    return w.s;
  };
  const view = View.init(100, 30, true, 0, 0).withWorkspaces(1, 0),
    busy = workspaceEntry({ id: viewerRef.workspace(1, 1), name: "busy", cwd: "/tmp", active: false, working: 1 });
  const plain = draw(view, [], [busy]);
  // Not yet faded, the card draws as ever.
  expect(draw(view, [], [{ ...busy, fade: 0 }])).toBe(plain);
  let out = draw(view, [], [{ ...busy, fade: 0.5 }]);
  expect(has(out, faded(panel, "busy", 0.5))).toBe(true);
  expect(has(out, faded("\x1b[1m" + fg("accent"), "▶1", 0.5))).toBe(true);
  expect(has(out, panel + "busy")).toBe(false);
  // A stale name fades from its own gray.
  out = draw(view, [], [{ ...busy, stale_step: 2, fade: 0.5 }]);
  expect(has(out, faded(staleNames()[1], "busy", 0.5))).toBe(true);
  // A disconnected machine's card stays at its half dimming until the fade passes it.
  const away = { ...busy, unavailable: "Offline" };
  expect(draw(view, [], [{ ...away, fade: 0.25 }])).toBe(draw(view, [], [away]));
  out = draw(view, [], [{ ...away, fade: 0.8 }]);
  expect(has(out, faded(panel, "busy", 0.8))).toBe(true);
  expect(has(out, faded(panel, "busy", 0.5))).toBe(false);
});
test("the fade steps darken toward the napping-agent gray on dark and light themes", () => {
  const rgb = (sgr: string) =>
      sgr
        .match(/38;2;(\d+);(\d+);(\d+)m$/)!
        .slice(1)
        .map(Number) as Rgb,
    ratio = (a: Rgb, b: Rgb) => {
      const [x, y] = [luminance(a), luminance(b)];
      return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
    };
  const light = { foreground: [40, 40, 40] as Rgb, background: [250, 250, 250] as Rgb, ansi: Array(16).fill(null) };
  try {
    for (const [theme, host] of [
      ["corgi", null],
      ["animal_style", light],
    ] as const) {
      use(theme, host);
      const ratios = staleNames().map(style => ratio(rgb(style), colors.bg));
      for (let i = 1; i < ratios.length; i++) expect(ratios[i]).toBeLessThan(ratios[i - 1]);
      expect(ratios[0]).toBeLessThan(ratio(colors.muted, colors.bg));
      expect(rgb(staleNames()[4])).toEqual(mix(colors.faint, colors.bg, 50));
      expect(fgRgb(rgb(staleNames()[4]))).toBe(nap_fg);
    }
  } finally {
    use("corgi");
  }
});
test("workspace status uses agent colors and keeps usage on its second row", () => {
  const view = View.init(100, 30, true, 0, 0).withWorkspaces(1, 0);
  const stats = (tools: number) => ({ tools, input: 0, output: 0, tokens_known: true });
  let out = draw(
    view,
    [],
    [
      workspaceEntry({
        id: viewerRef.workspace(1, 1),
        name: "Project",
        cwd: "/tmp",
        active: false,
        working: 1,
        attention: 2,
        unread: 3,
        stats: stats(12),
      }),
    ],
  );
  expect(has(out, "\x1b[4;3H" + panel + "\x1b[22m\x1b[1m" + fg("accent") + "▶1")).toBe(true);
  expect(has(out, "\x1b[1m" + fg("warm") + " ●2")).toBe(true);
  expect(has(out, "\x1b[1m" + fg("accent") + "3 unread →")).toBe(true);
  expect(has(out, "⚒12")).toBe(true);
  expect(has(out, "\x1b[4;24H" + panel + "⚒12")).toBe(true);
  const empty = workspaceEntry({ id: viewerRef.workspace(1, 1), name: "Project", cwd: "/tmp", active: true });
  out = draw(view, [], [empty]);
  expect(has(out, "unread")).toBe(false);
  expect(has(out, "▶0")).toBe(false);
  expect(has(out, "⚒0")).toBe(false);
  expect(has(out, "\x1b[4;3H" + active_meta + "\x1b[22m" + fg("muted") + "○")).toBe(true);
  expect(has(out, "—")).toBe(false);
  expect(has(out, "\x1b[4;25H" + panel + "⚒0")).toBe(false);
  const away = { ...empty, active: false, stats: stats(1) };
  out = draw(view, [], [away]);
  expect(has(out, "unread")).toBe(false);
  away.working = 1;
  away.attention = 1;
  away.stats = stats(999_000);
  out = draw(view, [], [away]);
  expect(has(out, "unread")).toBe(false);
  expect(has(out, "\x1b[1m" + fg("warm") + " ●1")).toBe(true);
});

test("unread label and arrow share their hit area across sidebar widths", () => {
  const ws = workspaceEntry({
    id: viewerRef.workspace(1, 1),
    name: "Project",
    cwd: "/tmp",
    active: false,
    unread: 3,
    working: 1,
    attention: 2,
  });
  for (const width of [20, 28, 40]) {
    const view = View.init(100, 30, true, 0, 0).withWidth(width).withWorkspaces(1, 0);
    const out = draw(view, [], [ws]);
    const range = view.unreadRange(ws);
    expect(has(out, `\x1b[4;${range.start + 1}H\x1b[22m\x1b[1m` + fg("accent") + "3 unread →")).toBe(true);
    expect(view.unreadHit(ws, range.start, 3)).toBe(true);
    expect(view.unreadHit(ws, range.end - 1, 3)).toBe(true);
    expect(view.unreadHit(ws, range.start - 1, 3)).toBe(false);
    expect(view.unreadHit(ws, range.end, 3)).toBe(false);
    expect(view.unreadHit(ws, range.start, 2)).toBe(false);
  }
  ws.unread = 0;
  const view = View.init(100, 30, true, 0, 0).withWorkspaces(1, 0);
  expect(view.unreadHit(ws, view.unreadRange(ws).start, 3)).toBe(false);
});

test("compaction herds on the second agent row ahead of waiting and summaries", () => {
  const e = entry({
    target: viewerRef.pane(0, 1),
    name: "Agent title",
    provider: "codex",
    state: "working",
    compacting: true,
    compacting_since: 1_000_000,
    activity: "Old summary",
    subagents: { running: 0, blocked: 0, waiting: true },
  });
  // Lists 28 columns wide, past the box column.
  const view = View.init(100, 30, true, 0, 1).withWidth(28 + lists_x);
  draw(view, [], [], 0); // Forget herds from earlier draws.
  // The herd starts scattered beside the pile; the corgi pushes it together
  // and curls into the ellipsis, which stays. Then the time taken shows.
  const cases: [number, string][] = [
    [1000, "⣿  " + herd(0)],
    [1000 + 12 * 110, herd(12)],
    [1000 + 28 * 110, herd(28)],
    [1000 + 29 * 110, "Compacting…         3s"],
    [93_000, "Compacting…     1m 32s"],
  ];
  for (const [now, row] of cases) {
    const text = hostText(draw(view, [e], [], now));
    expect(text).toContain(row + " │");
    expect(text).not.toContain("Old summary");
    expect(text).not.toContain("Waiting on agents");
  }
  // Too narrow to herd: the text stays, and the pile still moves.
  const out = draw(view.withWidth(23), [e], [], 1000);
  expect(has(out, "\x1b[18;6H" + fg("text") + "Compacting…")).toBe(true);
  expect(has(out, "⣿")).toBe(true);
  expect(hostText(draw(view.withWidth(23), [e], [], 93_000))).not.toContain("1m 32s");
});

test("compaction follows its start across scrolling, narrow rows and unseen restarts", () => {
  const e = entry({
    target: viewerRef.pane(0, 952),
    name: "Compacting agent",
    state: "working",
    compacting: true,
    compacting_since: 1_000_000,
  });
  const view = View.init(100, 30, true, 0, 1).withWidth(28 + lists_x);
  const entries = [
    e,
    ...Array.from({ length: view.capacity }, (_, i) => entry({ target: viewerRef.pane(0, 960 + i) })),
  ];
  view.count = entries.length;
  draw(view, [], [], 0);
  // First seen partway through, not at the scattered opening frame.
  expect(hostText(draw(view, entries, [], 2320))).toContain(herd(12));
  view.offset = 1;
  expect(hostText(draw(view, entries, [], 2400))).not.toContain("Compacting agent");
  view.offset = 0;
  expect(hostText(draw(view, entries, [], 2430))).toContain(herd(13));
  const settled = draw(view, entries, [], 4190);
  expect(hostText(settled)).toContain("Compacting…         3s");
  view.offset = 1;
  draw(view, entries, [], 4200);
  view.offset = 0;
  expect(hostText(draw(view, entries, [], 4300))).toContain("Compacting…         3s");
  draw(view.withWidth(23), entries, [], 4400);
  expect(hostText(draw(view, entries, [], 4500))).toContain("Compacting…         3s");
  // A second compaction can begin without a visible non-compacting frame.
  e.compacting_since = 5_000_000;
  expect(hostText(draw(view, entries, [], 5000))).toContain(herd(0));
});

const endpoint = (fields: Record<string, unknown>) => ({
  label: "",
  label_pending: false,
  pid: 12,
  pane: 1,
  name: "web",
  transport: "tcp",
  bind_address: "127.0.0.1",
  port: 3000,
  ipv6: false,
  interfaces: [],
  scheme: "unknown",
  http_status: null,
  probed_at: 0,
  ...fields,
});

test("workspace port labels contain OSC8 URLs selected per viewer", () => {
  const ifaces = [{ name: "tailscale0", address: "100.80.1.2", kind: "tailscale", ipv6: false }];
  const endpoints = [endpoint({ bind_address: "*", scheme: "http", http_status: 200, interfaces: ifaces })];
  const ws = workspaceEntry({
    id: viewerRef.workspace(1, 1),
    name: "test",
    cwd: "/tmp",
    active: true,
    ports: {
      processes_available: true,
      ports_available: true,
      workspaces: [{ id: viewerRef.workspace(1, 1), background: 2, endpoints }],
    },
  });
  let w = new Writer();
  drawPorts(w, ws, 25, false);
  expect(has(w.s, ";http://localhost:3000\x1b\\")).toBe(true);
  ws.remote_links = true;
  w = new Writer();
  drawPorts(w, ws, 25, false);
  expect(has(w.s, "http://100.80.1.2:3000")).toBe(true);
});

test("a remote machine's loopback server links through a forward, once the pointer reserves its port", () => {
  const ws = workspaceEntry({
    id: viewerRef.workspace(1, 1),
    name: "test",
    cwd: "/tmp",
    active: true,
    remote_links: true,
    ports: {
      workspaces: [
        { id: viewerRef.workspace(1, 1), endpoints: [endpoint({ port: 8888, scheme: "http", http_status: 200 })] },
      ],
    },
  });
  // With nothing to forward it through, this computer can't reach it.
  expect(workspaceUrl(ws, 0)).toBeNull();
  let local: string | null = null;
  ws.link_forwards = { opens: () => local } as any;
  expect(workspaceUrl(ws, 0)).toBe("http://localhost:8888");
  // Until a port here is reserved, the host terminal's Cmd+click has nowhere to go.
  let w = new Writer();
  drawPorts(w, ws, 25, false);
  expect(has(w.s, "Open Link ↗")).toBe(true);
  expect(has(w.s, "\x1b]8;id=")).toBe(false);
  local = "http://localhost:8889";
  w = new Writer();
  drawPorts(w, ws, 25, false);
  expect(has(w.s, ";http://localhost:8889\x1b\\")).toBe(true);
  expect(linkStatus(ws, "http://localhost:8888")).toBe("http://localhost:8888  →  http://localhost:8889");
});

test("non-browser endpoints have no link-out control", () => {
  const endpoints = [
    endpoint({ pid: 12, name: "dns", transport: "udp", port: 5353 }),
    endpoint({ pid: 13, name: "db", bind_address: "::1", port: 5432, ipv6: true }),
  ];
  const ws = workspaceEntry({
    id: viewerRef.workspace(1, 1),
    name: "test",
    cwd: "/tmp",
    active: true,
    remote_links: true,
    ports: {
      processes_available: true,
      ports_available: true,
      workspaces: [{ id: viewerRef.workspace(1, 1), endpoints }],
    },
  });
  const w = new Writer();
  drawPorts(w, ws, 60, false);
  expect(w.s).toBe("");
});

test("port hit testing matches clipped labels and outer terminal receives link metadata", () => {
  const endpoints = [
    endpoint({ scheme: "http", http_status: 200 }),
    endpoint({ port: 3001, scheme: "http", http_status: 200 }),
  ];
  const entries = [
    workspaceEntry({
      id: viewerRef.workspace(1, 1),
      name: "test",
      cwd: "/tmp",
      active: true,
      ports: {
        processes_available: true,
        ports_available: true,
        workspaces: [{ id: viewerRef.workspace(1, 1), endpoints }],
      },
    }),
  ];
  const view = View.init(80, 24, true, 0, 0).withWorkspaces(1, 0);
  expect(portLink(view, entries, 1, 4)).toBeNull();
  expect(portWorkspace(view, entries, 12, 2)!.id).toBe(viewerRef.workspace(1, 1));
  expect(portWorkspace(view, entries, 1, 2)).toBeNull();
  const w = new Writer();
  view.draw(w, [], entries);
  expect(has(w.s, "Open Link ↗ 2")).toBe(true);
  expect(has(w.s, "http://")).toBe(false);
  const menu = new PortMenu(viewerRef.workspace(1, 1));
  menu.draw(w, entries[0], 80, 24);
  const host = new Terminal(80, 24);
  host.feed(w.s);
  const links = host.hyperlinks();
  host.destroy();
  expect(links.length).toBe(2);
  expect(links[0].uri).toBe("http://localhost:3000");
  const rect = PortMenu.bounds(80, 24);
  expect(menu.hit(entries[0], 80, 24, rect.x + 3, rect.y + 2)).toBe(0);
  expect(menu.hit(entries[0], 80, 24, 0, 0)).toBeNull();
  const single = {
    ...entries[0],
    ports: { workspaces: [{ id: viewerRef.workspace(1, 1), endpoints: endpoints.slice(0, 1) }] },
  };
  expect(portLink(view, [single], 13, 2)).toBe("http://localhost:3000");
});

test("inferred link names share clipped hit geometry and name chooser destinations", () => {
  const endpoints = [
    endpoint({ label: "Finance Dashboard", scheme: "http", http_status: 200 }),
    endpoint({ pid: 13, pane: 2, label: "API Docs", port: 3001, scheme: "http", http_status: 200 }),
  ];
  const works = [{ id: viewerRef.workspace(1, 1), endpoints: endpoints.slice(0, 1) }];
  const ws = workspaceEntry({
    id: viewerRef.workspace(1, 1),
    name: "test",
    cwd: "/tmp",
    active: true,
    ports: { workspaces: works },
  });
  for (const width of [20, 28, 40]) {
    const view = View.init(100, 30, true, 0, 0).withWidth(width).withWorkspaces(1, 0);
    const range = linkRange(view, ws, [ws]);
    expect(portLink(view, [ws], range.start, 2)).toBe("http://localhost:3000");
    expect(portLink(view, [ws], range.end, 2)).toBeNull();
    expect(portLink(view, [ws], range.start - 1, 2)).toBeNull();
  }
  works[0].endpoints = endpoints;
  expect(portLabel(ws)).toBe("Open Link ↗ 2");
  const w = new Writer();
  new PortMenu(viewerRef.workspace(1, 1)).draw(w, ws, 100, 30);
  expect(has(w.s, "Finance Dashboard · http://localhost:3000")).toBe(true);
  expect(has(w.s, "API Docs · http://localhost:3001")).toBe(true);
});

test("only a link still being named animates its placeholder dots", () => {
  const endpoints = [endpoint({ label_pending: true, scheme: "http", http_status: 200 })];
  const ws = workspaceEntry({
    id: viewerRef.workspace(1, 1),
    name: "test",
    cwd: "/tmp",
    active: true,
    ports: { workspaces: [{ id: viewerRef.workspace(1, 1), endpoints }] },
  });
  expect(portName(ws)).toBeNull();
  let w = new Writer();
  writePortLabel(w, portLabel(ws), 40, portName(ws) === null, 0);
  expect(w.s.startsWith("Open \x1b[38;2;")).toBe(true);
  expect(w.s.endsWith(" ↗")).toBe(true);
  endpoints[0] = endpoint({ label: "Docs", scheme: "http", http_status: 200 });
  expect(portName(ws)).toBe("Docs");
  w = new Writer();
  writePortLabel(w, portLabel(ws), 40, portName(ws) === null, 0);
  expect(w.s).toBe("Docs ↗");
});

test("corgi frames occupy one column per glyph in the terminal", () => {
  for (const routine of [corgiFrames.wag, corgiFrames.fetch, corgiFrames.sniff])
    for (const frame of routine) {
      expect(displayWidth(frame)).toBe([...frame].length);
      expect(displayWidth(frame)).toBeLessThanOrEqual(18);
    }
});

test("idle face replaces stale activity while working activity remains useful", () => {
  const e = entry({
    target: viewerRef.pane(0, 1),
    name: "Agent",
    provider: "codex",
    state: "idle",
    activity: "Reading source files",
  });
  const view = View.init(100, 30, true, 0, 1);
  let out = draw(view, [e], []);
  expect(has(out, "ᐯ◡ᴥ◡ᐯ") || has(out, "ᐯ◡ω◡ᐯ") || has(out, "ᐯ◡ˑ◡ᐯ")).toBe(true);
  expect(has(out, e.activity)).toBe(false);
  draw(view, [], []); // Hide the old row; labels below have no corgi to replace.
  const states: [string, string][] = [
    ["blocked", "Needs input"],
    ["initializing", "Starting session"],
    ["done", "Session ended"],
  ];
  for (const [state, label] of states) {
    e.state = state;
    out = draw(view, [e], []);
    expect(has(out, label)).toBe(true);
    expect(has(out, e.activity)).toBe(false);
  }
  e.state = "working";
  out = draw(view, [e], []);
  expect(has(out, e.activity)).toBe(true);
  e.activity = "";
  out = draw(view, [e], []);
  expect(has(out, "Working")).toBe(false);
  expect(["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"].some(glyph => has(out, glyph))).toBe(true);
  expect(has(out, "\x1b[1m" + fg("accent") + "▶")).toBe(true);
});

test("agent lifecycle labels follow the viewer language while activity stays verbatim", () => {
  const labels: Record<i18n.Locale, string[]> = {
    en: ["Starting session", "Needs input", "Session ended", "Waiting on agents"],
    zh: ["正在启动会话", "等待输入", "会话已结束", "等待智能体"],
    ja: ["セッションを開始中", "入力待ち", "セッション終了", "エージェント待ち"],
    ko: ["세션 시작 중", "입력 필요", "세션 종료됨", "에이전트 대기 중"],
    ru: ["Запуск сеанса", "Ждёт ввода", "Сеанс завершён", "Ожидание агентов"],
  };
  const view = View.init(100, 30, true, 0, 1).withWidth(50),
    e = entry({ target: viewerRef.pane(0, 9512), name: "Agent", activity: "Starting session" }),
    previous = i18n.language();
  view.corgi_intensity = 0;
  try {
    for (const language of i18n.locales) {
      i18n.setLanguage(language);
      for (const [index, state] of ["initializing", "blocked", "done", "working"].entries()) {
        e.state = state;
        e.subagents.waiting = state === "working";
        const rendered = hostText(draw(view, [e], [], 0));
        expect(rendered).toContain(labels[language][index]);
        if (language !== "en") for (const english of labels.en) expect(rendered).not.toContain(english);
      }
      e.subagents.waiting = false;
      expect(hostText(draw(view, [e], [], 0))).toContain("Starting session");
    }
  } finally {
    i18n.setLanguage(previous);
  }
});

test("a startup ghost stays dimmed in working through its first idle prompt", () => {
  const e = entry({ target: viewerRef.pane(0, 1), name: "New agent", provider: "codex", starting: true }),
    view = View.init(100, 30, true, 0, 1),
    dim = fgRgb(mix(colors.bg, colors.text, 50));
  for (const focused of [false, true]) {
    e.focused = focused;
    e.section = "working";
    let out = "";
    for (const state of ["unknown", "initializing", "idle"]) {
      e.state = state;
      out = draw(view, [e], []);
      expect(out).toContain(dim + "New agent");
      if (state === "initializing") expect(out).toContain(dim + "Starting session");
    }
    // Manual order and the other sections keep their usual appearance.
    for (const section of [null, "ready", "idle", "done"] as const) {
      e.section = section;
      out = draw(view, [e], []);
      expect(out).toContain(fg("text") + "New agent");
    }
    e.section = "working";
    e.state = "working";
    e.starting = false;
    e.activity = "Reading files";
    out = draw(view, [e], []);
    expect(out).toContain(fg("text") + "New agent");
    expect(out).not.toContain("Starting session");
    e.starting = true;
  }
});

test("agents header names its scope and opens the scope menu left of New", () => {
  for (const width of [20, 28, 40]) {
    const view = View.init(100, 30, true, 0, 0).withWidth(width);
    view.scope_label = "all";
    expect(view.hit(1, view.middle())).toEqual(H("none"));
    expect(view.hit(view.scopeStart() - 1, view.middle())).toEqual(H("none"));
    expect(view.hit(view.scopeStart(), view.middle())).toEqual(H("agent_scope"));
    const end = width === 20 ? 10 : 15;
    expect(view.hit(end - 1, view.middle())).toEqual(H("agent_scope"));
    if (width > 20) expect(view.hit(end, view.middle())).toEqual(H("none"));
    expect(view.hit(width - 10, view.middle())).toEqual(H("agent_new"));
    view.scope_label = "a workspace with a long name";
    const header = hostText(draw(view, [], [])).split("\n")[view.middle()];
    // The label never runs into the New button; at the narrowest only the arrow is left.
    expect(header).toContain("agents");
    expect(header).toContain("New");
    if (width > 20) expect(header).toContain("…");
  }
});

test("workspace drawer rows remain clickable with an active agent selection", () => {
  const view = View.init(100, 30, true, 0, 0).withWorkspaces(10, 0);
  view.drawer = "workspaces";
  view.focus = "workspaces";
  const baseline = view.clone();
  view.selection = { count: 1, hidden: 0, visual: false, toggle: "Space", menu: "m", range: "v", all: "a" };
  expect(view.hit(5, 27)).toEqual({ tag: "workspace", workspace: 8 });
  for (const y of [27, 28])
    for (const x of [5, Math.floor(view.width / 2), view.width - 4]) expect(view.hit(x, y)).toEqual(baseline.hit(x, y));
  expect(view.listEnd()).toBe(baseline.listEnd());
});

test("selection footer buttons match their labels and leave the count and gaps inert", () => {
  for (const width of [20, 28, 40]) {
    for (const menu of ["m", "Ctrl+B Opt+M"]) {
      const view = View.init(100, 30, true, 0, 0).withWidth(width);
      view.focus = "agents";
      view.selection = { count: 5, hidden: 0, visual: false, toggle: "Space", menu, range: "v", all: "a" };
      const lines = hostText(draw(view, [], []), 100, 30).split("\n");
      expect(lines[27]).toContain("5 selected");
      expect(lines[28]).toContain("Actions");
      expect(lines[28]).toContain("[Clear]");
      expect(lines[28]).not.toContain("range");
      expect(lines[28]).not.toContain("all");
      for (const [label, action] of [
        ["Actions", "agent-select-menu"],
        ["Clear", "agent-select-clear"],
      ] as const)
        for (let x = lines[28].indexOf(label); x < lines[28].indexOf(label) + label.length; x++)
          expect(view.hit(x, 28)).toEqual({ tag: "agent_selection", action });
      expect(view.hit(lines[28].indexOf("[Clear]") - 1, 28)).toEqual({ tag: "none" });
      expect(view.hit(5, 27)).toEqual({ tag: "none" });
      view.selection.count = 0;
      expect(view.hit(lines[28].indexOf("Actions"), 28)).toEqual({ tag: "none" });
    }
  }
});

test("the layout menu shows per-view inline sort states and animates into Sidebar options", () => {
  const view = View.init(100, 30, true, 0, 0).withWorkspaces(3, 0);
  const b = ScopeMenu.bounds(view, 100, 30);
  const sorts = { dual_workspace: "manual" } as const;
  const mode = { render: "dual_workspace", sort: "manual" } as const;
  const menu = new ScopeMenu();
  expect(b.h).toBe(8);
  expect(Array.from({ length: b.h }, (_, y) => menu.hit(view, 100, 30, b.x + 5, b.y + y, sorts))).toEqual([
    null,
    null,
    { kind: "render", render: "unified_workspace" },
    { kind: "render", render: "unified_all" },
    null,
    { kind: "render", render: "dual_workspace" },
    { kind: "render", render: "dual_all" },
    null,
  ]);
  expect(menu.hit(view, 100, 30, b.x + b.w - 3, b.y + 2, sorts)).toEqual({ kind: "edit", render: "unified_workspace" });
  expect(menu.hit(view, 100, 30, b.x + b.w - 3, b.y + 5, sorts)).toEqual({ kind: "edit", render: "dual_workspace" });
  expect(menu.hit(view, 100, 30, b.x, b.y + 1, sorts)).toBeNull();
  const w = new Writer();
  menu.draw(w, view, 100, 30, mode, sorts);
  const lines = hostText(w.s).split("\n");
  expect(lines[b.y + 1]).toContain("├─ Unified View ─");
  expect(lines[b.y + 2]).toMatch(/  By Workspace +Adaptive ▶ ● ○ ›/);
  expect(lines[b.y + 3]).toMatch(/  All agents +Adaptive ▶ ● ○ ›/);
  expect(lines[b.y + 4]).toContain("├─ ⊟ Dual View ─");
  expect(lines[b.y + 5]).toMatch(/✓ By Workspace +Manual ›/);
  expect(lines[b.y + 6]).toMatch(/  All agents +Adaptive ▶ ● ○ ›/);
  expect(lines[b.y + 7]).toContain("╰─");
  // Opening Sidebar options starts a slide transition into the sidebar options card.
  menu.openEdit("dual_workspace", sorts, 1000);
  expect(menu.transition.active).toBe(true);
  const eb = menu.bounds(view, 100, 30);
  expect(eb.h).toBe(6);
  const backSpan = ScopeMenu.backSpan(eb)!;
  expect(menu.hit(view, 100, 30, backSpan.x + 2, eb.y, sorts)).toEqual({ kind: "back" });
  expect(menu.hit(view, 100, 30, eb.x + 5, eb.y + 2, sorts)).toEqual({
    kind: "sort",
    render: "dual_workspace",
    sort: "activity",
  });
  expect(menu.hit(view, 100, 30, eb.x + eb.w - 5, eb.y + 2, sorts)).toEqual({
    kind: "sort",
    render: "dual_workspace",
    sort: "manual",
  });
  // Mid-slide interpolates between the two cards; after duration it settles on Sidebar options.
  menu.transition.tick(1100);
  expect(menu.transition.active).toBe(true);
  menu.transition.tick(1300);
  expect(menu.transition.active).toBe(false);
  const ew = new Writer();
  menu.draw(ew, view, 100, 30, mode, sorts);
  const editLines = hostText(ew.s).split("\n");
  expect(editLines[eb.y]).toContain("← back ─ Sidebar options");
  expect(editLines[eb.y + 1]).toContain("Dual View · By Workspace");
  expect(editLines[eb.y + 2]).toMatch(/○ Adaptive ▶ ● ○ +● Manual as dragged/);
  expect(editLines[eb.y + 4]).toMatch(/Show brand icons +† \* Λ π o +● On/);
  expect(editLines[eb.y + 4].indexOf("Show brand icons")).toBe(editLines[eb.y + 2].indexOf("Adaptive"));

  menu.edit_hovered = "activity";
  const focused = new Writer();
  menu.draw(focused, view, 100, 30, mode, sorts);
  const row = capture(focused.s, eb).cells[2];
  const last_indicator = row.findIndex(cell => cell?.text === "▶") + 4;
  expect(row[last_indicator]?.text).toBe("○");
  expect(row[last_indicator + 1]?.style).toBe(row[1]?.style);
  expect(row[last_indicator]?.style).not.toBe(row[last_indicator + 1]?.style);
});

test("translated narrow headers keep scope and new-agent controls separately reachable", () => {
  const previous = i18n.language();
  try {
    for (const language of i18n.locales) {
      i18n.setLanguage(language);
      for (const width of [20, 22, 28, 40]) {
        const view = View.init(100, 30, true, 0, 0).withWidth(width);
        view.scope_label = "app";
        const row = hostText(draw(view, [], [])).split("\n")[view.middle()],
          scope = displayWidth(row.slice(0, row.indexOf("▾"))),
          options = displayWidth(row.slice(0, row.lastIndexOf("▾"))),
          label = row.includes(i18n.t`New`) ? i18n.t`New` : "+",
          create = displayWidth(row.slice(0, row.indexOf(label)));
        expect(scope, `${language} ${width}: ${row}`).toBeLessThan(create);
        expect(create).toBeLessThan(options);
        expect(view.hit(scope, view.middle())).toEqual(H("agent_scope"));
        expect(view.hit(create, view.middle())).toEqual(H("agent_new"));
        expect(view.hit(options, view.middle())).toEqual(H("agent_options"));
      }
    }
  } finally {
    i18n.setLanguage(previous);
  }
});

test("grouped list draws one-row headers with a margin guide and measures rows per entry", () => {
  const entries = [
    entry({
      target: { group: viewerRef.workspace(0, 1) },
      name: "corgi",
      provider: "codex",
      state: "idle",
      group: { agents: 2, working: 1, attention: 0, folded: false, current: true },
    }),
    entry({ target: viewerRef.pane(0, 1), name: "api refactor", provider: "codex", state: "blocked", focused: true }),
    entry({ target: viewerRef.pane(0, 2), name: "release notes", provider: "claude", state: "done" }),
    entry({
      target: { group: viewerRef.workspace(0, 2) },
      name: "blog",
      provider: "codex",
      state: "idle",
      group: { agents: 1, working: 0, attention: 1, folded: true, current: false },
    }),
  ];
  const view = View.init(100, 30, true, 0, entries.length).withEntries(entries);
  const top = view.middle() + 2;
  expect(view.capacity).toBe(4);
  for (const [row, index] of [
    [0, 0],
    [1, 1],
    [2, 1],
    [3, 2],
    [4, 2],
    [5, 3],
  ])
    expect(view.hit(5, top + row)).toEqual(H("entry", index));
  expect(view.hit(5, top + 6)).toEqual(H("none"));
  expect(agentAt(view, entries, 5, top)).toBeNull();
  const out = draw(view, entries, []);
  const lines = hostText(out).split("\n");
  const rows = lines.slice(top, top + 6).map(line => line.slice(0, 80).trimEnd());
  // The focused agent's rail turns heavy but stays continuous.
  expect(rows).toEqual([
    " ▾ corgi ━━━━━━━━━━━━━━ 1▶ │",
    " ┣●  api refactor          │",
    " ┃   Needs input           │",
    " ╰○  release notes         │",
    "     Session ended         │",
    " ▸ blog ━━━━━━━━━━━━━━━ 1● │",
  ]);
  expect(has(out, new Style({ fg: "accent" }).sgr() + selected_bg + "┣")).toBe(true);
  // Without Kitty graphics there is no separator; with it, a dotted one under the text.
  expect(has(out, "\x1b[4:4m")).toBe(false);
  const rich = view.clone();
  rich.corgi_badge = "emoji";
  rich.supports_kitty_graphics = true;
  const richOut = draw(rich, entries, []);
  expect(has(richOut, `\x1b[${top + 3};6H\x1b[4:4m`)).toBe(true);
  expect(Math.floor(count(richOut, dotted_underline) / 2)).toBe(1);
  // Selected at the end of its group, the rail still spans both rows.
  const last = entries.map((e, i) => ({ ...e, focused: i === 2 }));
  const lastRows = hostText(draw(view.withEntries(last), last, []))
    .split("\n")
    .slice(top + 1, top + 5)
    .map(line => line.slice(0, 80).trimEnd());
  expect(lastRows).toEqual([
    " ├●  api refactor          │",
    " │   Needs input           │",
    " ┣○  release notes         │",
    " ┃   Session ended         │",
  ]);
});

test("compact sidebar draws one tree of two-line workspaces and one-line agents under the title", () => {
  const entries = [
    entry({
      target: { group: viewerRef.workspace(0, 1) },
      name: "corgi",
      compact: true,
      group: { agents: 2, working: 1, attention: 1, unread: 1, folded: false, current: true },
    }),
    entry({
      target: viewerRef.pane(0, 1),
      name: "api refactor",
      provider: "codex",
      state: "blocked",
      compact: true,
      subagents: { running: 2, blocked: 0, waiting: false },
    }),
    entry({ target: viewerRef.pane(0, 2), name: "release notes", provider: "claude", state: "working", compact: true }),
    entry({
      target: { group: viewerRef.workspace(0, 2) },
      name: "notes",
      compact: true,
      group: { agents: 0, working: 0, attention: 0, folded: false, current: false },
    }),
  ];
  const view = View.init(100, 30, true, 0, entries.length, 12, 0, true).withEntries(entries);
  // The title, the rule, the agents header and its Select button. The split is ignored.
  expect(view.middle()).toBe(2);
  const top = view.middle() + 2;
  for (const [row, index] of [
    [0, 0],
    [1, 0],
    [2, 1],
    [3, 2],
    [4, 3],
    [5, 3],
  ])
    expect(view.hit(5, top + row)).toEqual(H("entry", index));
  expect(view.hit(5, top + 6)).toEqual(H("none"));
  // No split to drag and no workspace rows; the agents header opens the layout menu.
  expect(view.splitHandle(5, view.middle() - 1)).toBe(false);
  expect(view.hit(5, 1)).toEqual(H("none"));
  expect(view.hit(view.scopeStart() + 1, view.middle())).toEqual(H("agent_scope"));
  const out = draw(view, entries, []);
  const lines = hostText(out).split("\n");
  expect(lines.slice(0, top + 6).map(line => line.slice(0, 80).trimEnd())).toEqual([
    "  workspaces     [ + ]  <  │",
    "  ━━━━━━━━━━━━━━━━━━━━━━━━━┥",
    "  agents: Unified▾ New  ▾  │",
    "                           │",
    " ▾ corgi          1▶ 1● 1● │",
    " ┃                         │",
    " ├●  api refactor       ↳2 │",
    " ╰▶  release notes         │",
    " ▾ notes                   │",
    "                           │",
  ]);
  expect(has(out, "\x1b[1m" + fg("accent") + "1▶")).toBe(true);
  expect(has(out, "\x1b[1m" + fg("warm") + " 1●")).toBe(true);
  expect(has(out, "\x1b[1m" + fg("accent") + " 1●")).toBe(true);
  const b = ScopeMenu.bounds(view, 100, 30);
  const scopeMenu = new ScopeMenu();
  const mode = { render: "unified_workspace", sort: "activity" } as const;
  expect(b.h).toBe(8);
  expect(Array.from({ length: b.h }, (_, y) => scopeMenu.hit(view, 100, 30, b.x + 5, b.y + y))).toEqual([
    null,
    null,
    { kind: "render", render: "unified_workspace" },
    { kind: "render", render: "unified_all" },
    null,
    { kind: "render", render: "dual_workspace" },
    { kind: "render", render: "dual_all" },
    null,
  ]);
  const mw = new Writer();
  scopeMenu.draw(mw, view, 100, 30, mode);
  const menu = hostText(mw.buffered()).split("\n");
  expect(menu[b.y + 2]).toMatch(/✓ By Workspace +Adaptive ▶ ● ○ ›/);
  expect(menu[b.y + 3]).toMatch(/  All agents +Adaptive ▶ ● ○ ›/);
  expect(menu[b.y + 4]).toContain("├─ ⊟ Dual View ─");
  expect(menu[b.y + 5]).toMatch(/  By Workspace +Adaptive ▶ ● ○ ›/);
  expect(menu[b.y + 6]).toMatch(/  All agents +Adaptive ▶ ● ○ ›/);
  // The current workspace's lines take the active accent tint; inactive ones take the quieter card tint.
  const other = entries.map(e => ({ ...e, group: { ...e.group, current: false } }));
  const inactive = draw(view.withEntries(other), other, []);
  expect(count(out, workspace_active_bg)).toBeGreaterThan(count(inactive, workspace_active_bg));
  expect(count(inactive, workspace_card_bg)).toBeGreaterThan(0);
  // A full sidebar gives each agent two rows, so the compact one fits twice as many.
  const agents = Array.from({ length: 40 }, (_, i) =>
    entry({ target: viewerRef.pane(0, i + 1), name: `agent ${i}`, provider: "codex" }),
  );
  const full = View.init(100, 30, true, 0, agents.length, 12).withEntries(agents);
  const compact = agents.map(e => ({ ...e, compact: true }));
  const tree = View.init(100, 30, true, 0, compact.length, 12, 0, true).withEntries(compact);
  expect(tree.capacity).toBe(tree.listRows());
  expect(tree.capacity).toBeGreaterThan(2 * full.capacity);
});

test("compact workspace second line shows git and worktree controls with their hit regions", () => {
  const checkout = (path: string, primary: boolean) => ({
    path,
    head: "abc",
    branch: primary ? "main" : "topic",
    primary,
    bare: false,
    detached: false,
    locked: null,
    holder: null,
    prunable: null,
    available: true,
    comparison: null,
    changes: null,
    created: null,
    edited: null,
    stale: false,
  });
  const ws1 = workspaceEntry({
    id: viewerRef.workspace(0, 1),
    name: "corgi",
    cwd: "/corgi",
    active: true,
    git_ahead: 3,
    resources: hot,
    worktrees: {
      common_dir: "/corgi/.git",
      base: null,
      entries: [checkout("/corgi", true), checkout("/corgi-a", false), checkout("/corgi-b", false)],
      agents: [],
      stale: false,
    },
  });
  const ws2 = workspaceEntry({
    id: viewerRef.workspace(0, 2),
    name: "notes",
    cwd: "/notes",
    active: false,
    git_ahead: 2,
  });
  const entries = [
    entry({
      target: { group: ws1.id },
      name: "corgi",
      compact: true,
      group: { agents: 1, working: 1, attention: 0, folded: false, current: true },
    }),
    entry({ target: viewerRef.pane(0, 1), name: "quick", provider: "codex", state: "working", compact: true }),
    entry({
      target: { group: ws2.id },
      name: "notes",
      compact: true,
      group: { agents: 0, working: 0, attention: 0, folded: true, current: false },
    }),
  ];
  const workspaces = [ws1, ws2];
  const view = View.init(100, 30, true, 0, entries.length, 12, 0, true).withEntries(entries);
  view.resources = { enabled: true };
  const top = view.middle() + 2;
  const out = draw(view, entries, workspaces);
  const lines = hostText(out).split("\n");
  expect(lines.slice(top, top + 5).map(line => line.slice(0, 80).trimEnd())).toEqual([
    " ▾ corgi                1▶ │",
    " ┃ ↑3          2 worktrees │",
    " ╰▶  quick                 │",
    " ▸ notes                   │",
    "   ↑2                      │",
  ]);
  const badge = worktreeBadge(view, workspaces, ws1.id)!;
  expect({ x: badge.x, y: badge.y, w: badge.w, h: badge.h }).toEqual({ x: 15, y: top + 1, w: 11, h: 1 });
  expect(worktreeAt(view, workspaces, badge.x, badge.y)?.id).toBe(ws1.id);
  expect(worktreeAt(view, workspaces, badge.x + badge.w - 1, badge.y)?.id).toBe(ws1.id);
  expect(worktreeAt(view, workspaces, badge.x - 1, badge.y)).toBeNull();
  expect(worktreeAt(view, workspaces, badge.x, top)).toBeNull();
  // Git badge sits at the left of line 2 under the name and expands right when hovered.
  expect(gitActionWorkspace(view, workspaces, null, 3, top + 1)?.id).toBe(ws1.id);
  expect(gitActionWorkspace(view, workspaces, null, 4, top + 1)?.id).toBe(ws1.id);
  expect(gitActionWorkspace(view, workspaces, null, 5, top + 1)).toBeNull();
  expect(gitActionWorkspace(view, workspaces, ws1.id, 9, top + 1)?.id).toBe(ws1.id);
  expect(gitActionWorkspace(view, workspaces, null, 3, top)).toBeNull();
  expect(gitActionWorkspace(view, workspaces, null, 3, top + 4)?.id).toBe(ws2.id);
  const hoverWriter = new Writer();
  hoverWriter.write(out);
  drawGitAction(hoverWriter, view, workspaces, ws1.id);
  expect(hostText(hoverWriter.buffered()).split("\n")[top + 1].slice(0, 80).trimEnd()).toBe(
    " ┃ Push ↑3     2 worktrees │",
  );
  // Resource hover works on line 1 and blank cells of line 2, not over the git or worktree badges.
  expect(compactResourceAt(view, entries, workspaces, 5, top)?.id).toBe(ws1.id);
  expect(compactResourceAt(view, entries, workspaces, 10, top + 1)?.id).toBe(ws1.id);
  expect(compactResourceAt(view, entries, workspaces, badge.x, badge.y)).toBeNull();
  expect(compactResourceAt(view, entries, workspaces, 3, top + 1)).toBeNull();
  // Scrolled into a workspace's agents, both lines of its sticky header stay pinned with active git & worktree controls.
  const many = [
    entries[0],
    ...Array.from({ length: 12 }, (_, i) =>
      entry({
        target: viewerRef.pane(0, i + 1),
        name: `agent ${i}`,
        provider: "codex",
        state: "working",
        compact: true,
      }),
    ),
  ];
  const scrolled = View.init(100, 14, true, 2, many.length, 12, 0, true).withEntries(many);
  expect(scrolled.offset).toBe(2);
  expect(scrolled.pinned(2)).toEqual([0]);
  expect(scrolled.hit(5, top)).toEqual(H("entry", 0));
  expect(scrolled.hit(5, top + 1)).toEqual(H("entry", 0));
  expect(scrolled.hit(5, top + 2)).toEqual(H("entry", 2));
  const stickyBadge = worktreeBadge(scrolled, workspaces, ws1.id)!;
  expect({ x: stickyBadge.x, y: stickyBadge.y, w: stickyBadge.w, h: stickyBadge.h }).toEqual({
    x: 15,
    y: top + 1,
    w: 11,
    h: 1,
  });
  expect(worktreeAt(scrolled, workspaces, stickyBadge.x, stickyBadge.y)?.id).toBe(ws1.id);
  expect(gitActionWorkspace(scrolled, workspaces, null, 3, top + 1)?.id).toBe(ws1.id);
  expect(
    hostText(draw(scrolled, many, workspaces))
      .split("\n")
      .slice(top, top + 3)
      .map(line => line.slice(0, 80).trimEnd()),
  ).toEqual([" ▾ corgi                1▶ │", " ┃ ↑3          2 worktrees │", " ├▶  agent 1               ┃"]);
});

test("compact scrolling keeps the workspace header above its agents through the end of the list", () => {
  const corgi = viewerRef.workspace(0, 1);
  const worktree = { workspace: corgi, path: "/repo/feature", ghost: false };
  const agents = (from: number, count: number, checkout: Entry["worktree"] = null) =>
    Array.from({ length: count }, (_, i) =>
      entry({ target: viewerRef.pane(0, from + i), name: `agent ${from + i}`, compact: true, worktree: checkout }),
    );
  const entries = [
    entry({ target: { group: corgi }, name: "Corgi", compact: true }),
    ...agents(1, 2),
    entry({
      target: { section: null, workspace: corgi, checkout: worktree.path, run: 0 },
      name: "feature",
      compact: true,
      worktree,
    }),
    ...agents(3, 3, worktree),
    entry({ target: { group: viewerRef.workspace(0, 2) }, name: "first_place", compact: true }),
    ...agents(6, 5),
  ];
  const at = (offset: number) => View.init(100, 16, true, offset, entries.length, null, 0, true).withEntries(entries);
  const top = at(0).middle() + 2;
  for (const offset of [1, 2, 3, 4]) {
    const view = at(offset);
    expect(view.offset).toBe(offset);
    expect(view.hit(5, top)).toEqual(H("entry", 0));
    expect(hostText(draw(view, entries, []), 100, 16).split("\n")[top]).toContain("Corgi");
  }
  const bottom = at(99);
  const lines = hostText(draw(bottom, entries, []), 100, 16).split("\n");
  expect(lines[top]).toContain("Corgi");
  expect(lines[bottom.listEnd() - 1]).toContain("agent 10");
});

test("a compact agent row shows its agent's mark before its name where the host shows images", () => {
  const entries = [
    entry({ target: viewerRef.pane(0, 1), name: "release notes", provider: "claude", compact: true }),
    entry({ target: viewerRef.pane(0, 2), name: "api refactor", provider: "pi", compact: true }),
  ];
  const view = View.init(100, 30, true, 0, entries.length, 12, 0, true).withEntries(entries);
  const plain = view.fieldRect(viewerRef.pane(0, 1), [])!;
  view.supports_kitty_graphics = true;
  const marks: [string, number, number][] = [];
  view.brand_marks = (brand, col, row) => void marks.push([brand, col, row]);
  const top = view.middle() + 2;
  const lines = hostText(draw(view, entries, [])).split("\n");
  // Claude's mark sits between the status dot and the name. Pi has no mark, but its name lines up.
  expect(marks).toEqual([["claude", 4, top]]);
  expect(lines.slice(top, top + 2).map(line => line.slice(0, 20).trimEnd())).toEqual([
    "  ○    release notes",
    "  ○    api refactor",
  ]);
  expect(view.fieldRect(viewerRef.pane(0, 1), [])!.x).toBe(plain.x + 2);

  view.show_brand_icons = false;
  marks.length = 0;
  const hidden = hostText(draw(view, entries, [])).split("\n");
  expect(marks).toEqual([]);
  expect(hidden.slice(top, top + 2).map(line => line.slice(0, 20).trimEnd())).toEqual([
    "  ○ release notes",
    "  ○ api refactor",
  ]);
  expect(view.fieldRect(viewerRef.pane(0, 1), [])!.x).toBe(plain.x - 1);
});

test("compact rows unpack the context percentage into letters before herding", () => {
  const e = entry({
    target: viewerRef.pane(0, 42),
    name: "A long conversation name",
    state: "working",
    compact: true,
    compacting_since: 1_000_000,
    context: new ContextView({ used: 90_000n, window: 100_000n, at: 1 }),
  });
  const entries = [e, entry({ target: viewerRef.pane(0, 43), name: "Next conversation", compact: true })];
  const view = View.init(100, 30, true, 0, entries.length, null, 0, true).withWidth(40).withEntries(entries);
  view.corgi_intensity = 0;
  const top = view.middle() + 2;
  const lines = (now: number, width = 40) => hostText(draw(view.withWidth(width), entries, [], now)).split("\n");
  expect(lines(999)[top]).toMatch(/A long conversation name +90%/);

  e.compacting = true;
  expect(lines(1000)[top]).toBe(lines(999)[top]);
  expect(lines(1400)[top]).toMatch(/A long conversation … C.*%/);
  expect(lines(1710)[top]).toMatch(/A long conver… C.*m.*p/);
  expect(lines(1710)[top]).not.toContain("%");

  const herd_width = corgiAnimation.herdWidth();
  const herd_at = 1000 + corgiAnimation.unpack_ms;
  for (const step of [0, 12, 30]) {
    const [row, next] = lines(herd_at + step * 110).slice(top, top + 2);
    const frame = corgiAnimation.writeHerd(herd_width, step).replace(/\x1b\[[^m]*m/g, "");
    expect(row).toContain(`A long conver… ${step === 30 ? frame.slice(0, -2) + "4s" : frame} │`);
    expect(next).toContain("Next conversation");
  }
  expect(lines(93_000)[top]).toContain("A long conver… Compacting… 1m 32s │");
  expect(lines(1700, 28)[top]).toMatch(/A long.*… C/);
  expect(lines(herd_at, 28)[top]).toContain(`A long… ${corgiAnimation.spinner(true, herd_at)} Compacting… │`);
  expect(lines(herd_at, 20)[top]).toContain(`A long con… ${corgiAnimation.spinner(true, herd_at)} │`);

  e.compacting = false;
  expect(lines(5501)[top]).toMatch(/A long conversation name +90%/);
});

test("a workspace's line in the compact tree opens its readings card", () => {
  const entries = [
    entry({
      target: { group: viewerRef.workspace(0, 1) },
      name: "corgi",
      compact: true,
      group: { agents: 1, working: 0, attention: 0, folded: false, current: true },
    }),
    entry({ target: viewerRef.pane(0, 1), name: "quick", provider: "codex", compact: true }),
  ];
  const view = View.init(100, 30, true, 0, entries.length, 12, 0, true).withEntries(entries);
  view.resources = { enabled: true };
  const workspaces = [
    workspaceEntry({ id: viewerRef.workspace(0, 1), name: "corgi", cwd: "", active: true, resources: hot }),
  ];
  const top = view.middle() + 2;
  expect(compactResourceAt(view, entries, workspaces, 5, top)?.name).toBe("corgi");
  expect(compactResourceAt(view, entries, workspaces, 5, top + 1)?.name).toBe("corgi");
  // An agent's line has its own hover.
  expect(compactResourceAt(view, entries, workspaces, 5, top + 2)).toBeNull();
  view.resources = { enabled: false };
  expect(compactResourceAt(view, entries, workspaces, 5, top)).toBeNull();
});

test("a compact row renames under its name and keeps its notes beside its subagents", () => {
  const row = entry({
    target: viewerRef.pane(0, 1),
    name: "quick",
    provider: "codex",
    compact: true,
    notes: 2,
    subagents: { running: 2, blocked: 0, waiting: false },
  });
  const view = View.init(100, 30, true, 0, 1, 12, 0, true).withEntries([row]);
  const rect = view.fieldRect(viewerRef.pane(0, 1), [])!;
  expect(rect.x).toBe(lists_x + view.nameLead(row));
  const line = hostText(draw(view, [row], [])).split("\n")[view.middle() + 2];
  expect(line).toContain("↳2");
  expect(line).toContain("2 notes");
});

test("compact workspace headers align with machine headers, with padding between machine groups", () => {
  const machine = (name: string, quality: 0 | 1 | 2 | 3 | 4 | null, gap: boolean, folded = false) =>
    entry({
      target: { machine: name },
      name,
      compact: true,
      group: { agents: 0, working: 0, attention: 0, folded, current: false, gap, link: { quality, status: null } },
    });
  const entries = [
    machine("orion", null, false),
    entry({
      target: { group: viewerRef.workspace(0, 1) },
      name: "dev",
      compact: true,
      group: { agents: 1, working: 0, attention: 0, folded: false, current: true },
    }),
    entry({
      target: { section: null, workspace: viewerRef.workspace(0, 1), checkout: "/dev/feature", run: 0 },
      name: "feature",
      compact: true,
      group: { agents: 1, working: 0, attention: 0, folded: false, current: false, branch: true },
    }),
    entry({ target: viewerRef.pane(0, 1), name: "quick", provider: "codex", compact: true }),
    machine("atlas", 4, true),
    entry({
      target: { group: viewerRef.workspace(1, 1) },
      name: "homelab",
      compact: true,
      group: { agents: 0, working: 0, attention: 0, folded: false, current: false },
    }),
    machine("draco", null, true, true),
  ];
  const view = View.init(100, 30, true, 0, entries.length, null, 0, true).withEntries(entries);
  const top = view.middle() + 2;
  const out = draw(view, entries, []);
  expect(
    hostText(out)
      .split("\n")
      .slice(top, top + 11)
      .map(line => line.slice(0, 80).trimEnd()),
  ).toEqual([
    " ▾ orion                   │",
    " ▾ dev                     │",
    " ┃                         │",
    "  ⌥  feature ┄┄┄┄┄┄┄┄┄┄┄┄┄ │",
    " ╰○  quick                 │",
    "                           │",
    " ▾ atlas              ▂▄▆█ │",
    " ▾ homelab                 │",
    "                           │",
    "                           │",
    " ▸ draco                   │",
  ]);
  // Each row maps to its owning entry.
  for (const [row, index] of [
    [0, 0],
    [1, 1],
    [2, 1],
    [3, 2],
    [4, 3],
    [6, 4],
    [7, 5],
    [8, 5],
    [10, 6],
  ])
    expect(view.hit(5, top + row)).toEqual(H("entry", index));
  expect(view.hit(5, top + 5)).toEqual(H("none"));
  expect(view.hit(5, top + 9)).toEqual(H("none"));
  // A workspace's last agent closes its rail before the next machine.
  expect(has(out, "╰")).toBe(true); // The keyboard cursor on a machine's line takes the selected tint.
  const focused = entries.map((e, i) => ({ ...e, focused: i === entries.length - 1 }));
  expect(count(draw(view.withEntries(focused), focused, []), selected_bg)).toBeGreaterThan(count(out, selected_bg));
});

test("group headers name their machine, which takes at most half the room", () => {
  const header = (name: string, machine: string) =>
    entry({
      target: { group: viewerRef.workspace(0, 1) },
      name,
      provider: "codex",
      state: "idle",
      group: { agents: 1, working: 0, attention: 0, folded: true, current: false, machine },
    });
  const entries = [header("corgi", "work"), header("a long project name", "a long machine name")];
  const view = View.init(100, 30, true, 0, entries.length).withEntries(entries);
  const top = view.middle() + 2;
  const rows = hostText(draw(view, entries, []))
    .split("\n")
    .slice(top, top + 2)
    .map(line => line.slice(0, 80).trimEnd());
  expect(rows).toEqual([" ▸ corgi  work ━━━━━━━━━━━ │", " ▸ a long pro…  a long … ━ │"]);
});

test("grouped scrolling fits more rows when headers are shorter", () => {
  const entries = Array.from({ length: 7 }, (_, i) =>
    entry({
      target: i % 3 === 0 ? { group: viewerRef.workspace(0, i) } : viewerRef.pane(0, i),
      provider: "codex",
      state: "idle",
    }),
  );
  // 13 rows leave five list rows: three entries where only two agents fit.
  // Scrolled into a group, its pinned header takes one, except at the end,
  // where the last entries fill the list.
  const view = View.init(100, 13, true, 0, entries.length).withEntries(entries);
  expect(view.capacity).toBe(3);
  expect(view.pinned(1)).toEqual([0]);
  expect(view.maxOffset()).toBe(4);
  expect(view.pinned(4)).toEqual([]);
  expect(view.reveal(3)).toBe(2);
  expect(View.init(100, 13, true, 99, entries.length).withEntries(entries).offset).toBe(4);
});

test("worktree groups branch off the workspace rail and pin their headers above scrolled rows", () => {
  const worktree = { workspace: viewerRef.workspace(0, 1), path: "/repo/.worktrees/one", ghost: false };
  const agent = (pane: number, name: string, inside: boolean) =>
    entry({
      target: viewerRef.pane(0, pane),
      name,
      provider: "codex",
      state: "done",
      worktree: inside ? worktree : null,
    });
  const entries = [
    entry({
      target: { group: viewerRef.workspace(0, 1) },
      name: "corgi",
      group: { agents: 3, working: 0, attention: 0, folded: false, current: true },
    }),
    agent(1, "direct", false),
    entry({
      target: { worktree: worktree.path, workspace: viewerRef.workspace(0, 1) },
      name: "one",
      worktree,
      group: { agents: 2, working: 0, attention: 0, folded: false, current: false },
    }),
    agent(2, "first", true),
    agent(3, "second", true),
    entry({
      target: { group: viewerRef.workspace(0, 2) },
      name: "blog",
      group: { agents: 1, working: 0, attention: 0, folded: true, current: false },
    }),
    entry({
      target: { group: viewerRef.workspace(0, 3) },
      name: "site",
      group: { agents: 1, working: 0, attention: 0, folded: true, current: false },
    }),
    entry({
      target: { group: viewerRef.workspace(0, 4) },
      name: "docs",
      group: { agents: 1, working: 0, attention: 0, folded: true, current: false },
    }),
    entry({
      target: { group: viewerRef.workspace(0, 5) },
      name: "notes",
      group: { agents: 1, working: 0, attention: 0, folded: true, current: false },
    }),
  ];
  const rows = (view: View, n: number) => {
    const top = view.middle() + 2;
    return hostText(draw(view, entries, []))
      .split("\n")
      .slice(top, top + n)
      .map(line => line.slice(0, 80).trimEnd());
  };
  const whole = View.init(100, 30, true, 0, entries.length).withEntries(entries);
  expect(whole.pinned(0)).toEqual([]);
  expect(rows(whole, 9)).toEqual([
    " ▾ corgi ━━━━━━━━━━━━━━━━━ │",
    " ├○  direct                │",
    " │   Session ended         │",
    " ├▾ ⌥ one ───────────── 2○ │",
    " ├○  first                 │",
    " │   Session ended         │",
    " ╰○  second                │",
    "     Session ended         │",
    " ▸ blog ━━━━━━━━━━━━━━━━━━ │",
  ]);
  // Scrolled to "second", corgi's and the worktree's headers stay on top;
  // the lower one underlines its row, and both hit as themselves.
  const scrolled = View.init(100, 13, true, 4, entries.length).withEntries(entries);
  expect(scrolled.offset).toBe(4);
  expect(scrolled.pinned(4)).toEqual([0, 2]);
  expect(scrolled.pinned(2)).toEqual([0]);
  expect(rows(scrolled, 5)).toEqual([
    " ▾ corgi ━━━━━━━━━━━━━━━━━ │",
    " ├▾ ⌥ one ───────────── 2○ │",
    " ╰○  second                ┃",
    "     Session ended         ┃",
    " ▸ blog ━━━━━━━━━━━━━━━━━━ │",
  ]);
  const top = scrolled.middle() + 2;
  expect([0, 1, 2, 4].map(row => scrolled.hit(5, top + row))).toEqual([
    H("entry", 0),
    H("entry", 2),
    H("entry", 4),
    H("entry", 5),
  ]);
  const out = draw(scrolled, entries, []);
  expect(has(out, `\x1b[${top + 2};2H\x1b[0m${palette.bg("bg")}${rule_underline}`)).toBe(true);
  expect(count(out, rule_underline)).toBe(1);
});

test("a lit worktree keeps its colors while the rest of the agent list fades", () => {
  const worktree = { workspace: viewerRef.workspace(0, 1), path: "/repo/.worktrees/one", ghost: false };
  const entries = [
    entry({ target: viewerRef.pane(0, 1), name: "direct", provider: "codex", state: "done" }),
    entry({
      target: { worktree: worktree.path, workspace: viewerRef.workspace(0, 1) },
      name: "one",
      worktree,
      group: { agents: 1, working: 0, attention: 0, folded: false, current: false },
    }),
    entry({ target: viewerRef.pane(0, 2), name: "inside", provider: "codex", state: "done", worktree }),
  ];
  const faded = (sgr: string) => {
    const w = new Writer();
    writeExit(w, sgr, spotlight_dim);
    return w.buffered();
  };
  const view = View.init(100, 30, true, 0, entries.length).withEntries(entries);
  const plain = draw(view, entries, []);
  expect(has(plain, "\x1b[22m" + fg("text") + "direct")).toBe(true);
  view.spotlight = { workspace: viewerRef.workspace(0, 1), path: worktree.path };
  const lit = draw(view, entries, []);
  expect(has(lit, "\x1b[22m" + faded(fg("text")) + "direct")).toBe(true);
  expect(has(lit, "\x1b[22m" + fg("text") + "inside")).toBe(true);
  expect(has(lit, faded(fg("text")) + "one")).toBe(false);
  expect(hostText(lit)).toBe(hostText(plain));
  // With no path, the workspace's own rows stay lit and its worktrees fade.
  view.spotlight = { workspace: viewerRef.workspace(0, 1), path: null };
  const main = draw(view, entries, []);
  expect(has(main, "\x1b[22m" + fg("text") + "direct")).toBe(true);
  expect(has(main, "\x1b[22m" + faded(fg("text")) + "inside")).toBe(true);
});

test("in All, a lit main checkout keeps its workspace's header and direct rows", () => {
  const worktree = { workspace: viewerRef.workspace(0, 1), path: "/repo/.worktrees/one", ghost: false };
  const entries = [
    entry({ target: { group: viewerRef.workspace(0, 1) }, name: "repo" }),
    entry({ target: viewerRef.pane(0, 1), name: "direct" }),
    entry({ target: { worktree: worktree.path, workspace: viewerRef.workspace(0, 1) }, name: "one", worktree }),
    entry({ target: viewerRef.pane(0, 2), name: "inside", worktree }),
    entry({ target: { group: viewerRef.workspace(0, 2) }, name: "other" }),
    entry({ target: viewerRef.pane(0, 3), name: "elsewhere" }),
  ];
  expect(unlit(entries, null)).toEqual([false, false, false, false, false, false]);
  expect(unlit(entries, { workspace: viewerRef.workspace(0, 1), path: null })).toEqual([
    false,
    false,
    true,
    true,
    true,
    true,
  ]);
  expect(unlit(entries, { workspace: viewerRef.workspace(0, 1), path: worktree.path })).toEqual([
    true,
    true,
    false,
    false,
    true,
    true,
  ]);
});

test("agent list shows a scrollbar on the border only when it overflows", () => {
  const entries = Array.from({ length: 6 }, (_, i) =>
    entry({ target: viewerRef.pane(0, i), provider: "codex", state: "idle" }),
  );
  // 23 rows leave ten list rows: five agents.
  const fits = View.init(80, 23, true, 0, 5).withEntries(entries.slice(0, 5));
  expect(fits.thumb()).toBeNull();
  expect(has(draw(fits, entries.slice(0, 5), [], 0), "┃")).toBe(false);
  const top = View.init(80, 23, true, 0, entries.length).withEntries(entries);
  expect(top.thumb()!.start).toBe(0);
  expect(top.thumb()!.len).toBe(8);
  expect(View.init(80, 23, true, 99, entries.length).withEntries(entries).thumb()!.start).toBe(2);
  const out = draw(top, entries, [], 0);
  expect(count(out, "┃")).toBe(8);
  expect(has(out, "\x1b[14;28H")).toBe(true);
  expect(has(out, "/6")).toBe(false);
  expect(top.hit(5, top.rows - 2)).toEqual(H("entry", 4));
  // The search hint takes the bottom row.
  const searching = View.init(80, 24, true, 0, 5)
    .withSearch({ text: "", cursor: 0, selection: null })
    .withEntries(entries.slice(0, 5));
  expect(searching.capacity).toBe(5);
  expect(searching.hit(5, searching.rows - 1)).toEqual(H("none"));
});

test("git badge hit area follows sidebar width and workspace scroll", () => {
  const entries = [
    workspaceEntry({ id: viewerRef.workspace(1, 1), name: "one", cwd: "/tmp", active: false }),
    workspaceEntry({ id: viewerRef.workspace(1, 2), name: "two", cwd: "/tmp", active: true, git_ahead: 14 }),
    workspaceEntry({ id: viewerRef.workspace(1, 3), name: "three", cwd: "/tmp", active: false }),
  ];
  const view = View.init(100, 20, true, 0, 0).withWidth(36).withWorkspaces(3, 1);
  expect(gitWorkspace(view, entries, 31, 2)!.id).toBe(viewerRef.workspace(1, 2));
  expect(gitWorkspace(view, entries, 30, 2)).toBeNull();
  expect(gitWorkspace(view, entries, 34, 2)).toBeNull();
  expect(gitWorkspace(view, entries, 32, 3)).toBeNull();
  expect(gitWorkspace(view, entries, 32, 5)).toBeNull();
  expect(gitWorkspace(View.init(100, 20, false, 0, 0), entries, 32, 2)).toBeNull();
});

test("compaction time reads to the second, then to the minute past an hour", () => {
  expect(elapsed(-5)).toBe("0s");
  expect(elapsed(59_999)).toBe("59s");
  expect(elapsed(60_000)).toBe("1m 0s");
  expect(elapsed(92_400)).toBe("1m 32s");
  expect(elapsed(3_900_000)).toBe("1h 5m");
});

test("commit relative time humanizes elapsed and future timestamps", () => {
  expect(relativeTime(10000, 10010)).toBe("just now");
  expect(relativeTime(10000, 10060)).toBe("1 minute ago");
  expect(relativeTime(10000, 17200)).toBe("2 hours ago");
  expect(relativeTime(17200, 10000)).toBe("in 2 hours");
});

test("content wipes over the old corgi in terminal cells and then clears it", () => {
  const host = new Terminal(100, 30);
  const e = entry({ target: viewerRef.pane(0, 10001), name: "Agent", provider: "codex", state: "working" });
  const view = View.init(100, 30, true, 0, 1);
  host.feed(draw(view, [e], [], 0));
  e.activity = "Reading files";
  host.feed(draw(view, [e], [], 100));
  host.feed(draw(view, [e], [], 145));
  // Two revealed cells overlay the old tail and ear; the awake face stays below.
  expect(host.text()).toContain("Re•");
  e.state = "working";
  e.activity = "OK";
  expect(has(draw(view, [e], [], 150), "ᐯ◡ᴥ◡ᐯ")).toBe(false);
  host.feed(draw(view, [e], [], 550));
  const completed = host.text();
  host.destroy();
  expect(completed).toContain("OK                    ");
  expect(completed).not.toContain("ᐯ");
});

test("reveal pads short text and never splits a wide glyph or moves the ellipsis", () => {
  const cases: [string, number, number, string][] = [
    ["OK", 10, 6, "OK    "],
    ["界abcdef", 5, 1, " "],
    ["界abcdef", 5, 3, "界a"],
    ["界abcdef", 5, 5, "界ab…"],
  ];
  for (const [text, room, revealed, expected] of cases) {
    const w = new Writer();
    writeRevealedDetail(w, text, room, revealed, null);
    expect(w.s).toBe(expected);
  }
});

test("closing card keeps its glyphs and geometry while all colors fade into the panel", () => {
  const frame =
    "\x1b[19;1H" + new Style({ bg: "surface" }).sgr() + " \x1b[1m" + fg("strong") + "Agent" + rule_underline + " corgi";
  let w = new Writer();
  writeExit(w, frame, 0);
  expect(w.s).toBe(frame);
  w = new Writer();
  writeExit(w, frame, 0.5);
  expect(has(w.s, fgRgb(mix(colors.strong, colors.bg, 50)) + "Agent")).toBe(true);
  expect(has(w.s, "\x1b[19;1H")).toBe(true);
  w = new Writer();
  writeExit(w, frame, 1);
  expect(w.s).toBe(
    "\x1b[19;1H" + new Style({ bg: "bg" }).sgr() + " \x1b[1m" + fg("bg") + "Agent\x1b[4m" + underline("bg") + " corgi",
  );
});

test("a moved row rides a Kitty tint from where it was and shows as it lands; elsewhere its background tints", () => {
  const worktree = { workspace: viewerRef.workspace(0, 1), path: "/repo/.worktrees/one", ghost: false };
  const moved = (ms: number): Entry[] => [
    entry({ target: viewerRef.pane(0, 2), name: "stays", provider: "codex" }),
    entry({
      target: { worktree: worktree.path, workspace: viewerRef.workspace(0, 1) },
      name: "one",
      worktree,
      group: { agents: 1, working: 0, attention: 0, folded: false, current: false },
    }),
    { ...entry({ target: viewerRef.pane(0, 1), name: "moves", provider: "codex", worktree }), moved: { from: 0, ms } },
  ];
  const kitty = View.init(100, 30, true, 0, 3).withEntries(moved(0));
  kitty.supports_kitty_graphics = true;
  kitty.cell = { width: 10, height: 20 };
  const top = kitty.middle() + 2;
  /** Draws the sidebar at `ms` into the glide; its text, and the pictures it shows. */
  const glide = (ms: number) => {
    const pictures = (kitty.pictures = new hostImages.FrameImages(kitty.cell!));
    return { out: draw(kitty, moved(ms), [], 0), pictures: pictures.commands() };
  };
  // Halfway there, the tint is between the row it left and the one it lands
  // on, and the row's text is still hidden.
  let shown = glide(150);
  const at = (row: number) => `\x1b[${row};${lists_x + 1}H\x1b_Ga=p,i=${rowGlide.sidebar_tint.drawn!.image.id},`;
  expect(has(shown.pictures, `${at(top + 2)}p=1,`)).toBe(true);
  expect(has(shown.pictures, ",Y=10,")).toBe(true);
  expect(has(shown.out, fgRgb(colors.bg) + "moves")).toBe(true);
  // Landed, the row shows and the tint fades on it.
  shown = glide(400);
  expect(has(shown.pictures, at(top + 4))).toBe(true);
  expect(has(shown.pictures, ",Y=")).toBe(false);
  expect(has(shown.out, fg("text") + "moves")).toBe(true);
  shown = glide(2000);
  expect(shown.pictures).toBe("");
  expect(has(shown.out, "_G")).toBe(false);
  let out: string;
  // Without Kitty graphics, the row shows at once on a tinted background.
  const plain = View.init(100, 30, true, 0, 3).withEntries(moved(0));
  out = draw(plain, moved(0), [], 0);
  expect(has(out, "_G")).toBe(false);
  expect(has(out, fg("text") + "moves")).toBe(true);
  expect(has(out, bgRgb(colors.bg.map((v, n) => Math.round(v + (colors.accent[n] - v) * 0.2)) as palette.Rgb))).toBe(
    true,
  );
});

test("only one sleeping corgi puffs at a time, and turning them off leaves a faint Z", () => {
  const entries = Array.from({ length: 4 }, (_, i) =>
    entry({ target: viewerRef.pane(0, i + 1), name: "Agent", provider: "claude", state: "idle" }),
  );
  const view = View.init(100, 30, true, 0, entries.length);
  view.scope_label = "Corgi";
  let puffed = false;
  let now = 0;
  let out = "";
  while (now < corgiAnimation.dream_period_ms) {
    out = draw(view, entries, [], now);
    const letters = count(out, "ᶻ") + count(out, "z");
    expect(letters).toBeLessThanOrEqual(2);
    puffed = puffed || letters > 0;
    now += 150;
  }
  expect(puffed).toBe(true);
  expect(count(out, "~ᐯ◡ᴥ◡ᐯ")).toBe(entries.length);
  // A focused row is selected, where the sleeper is muted.
  entries[0].focused = true;
  out = draw(view, entries, [], now);
  expect(count(out, fg("muted") + "~ᐯ◡ᴥ◡ᐯ")).toBe(1);
  entries[0].focused = false;
  view.corgi_intensity = 0;
  out = draw(view, entries, [], 0);
  expect(has(out, "ᐯ◡ᴥ◡ᐯ")).toBe(false);
  expect(count(out, "\x1b[22m" + nap_fg + "ᶻ")).toBe(entries.length);
  // Question marks outside escape sequences would be a placeholder label.
  expect(count(out, "\x1b[?")).toBe(count(out, "?"));
});

test("zero intensity cancels fetch and reveals immediately but leaves compaction alone", () => {
  const e = entry({ target: viewerRef.pane(0, 951), name: "intensity", state: "working" });
  const view = View.init(100, 30, true, 0, 1);
  draw(view, [], [], 0);
  draw(view, [e], [], 0);
  const presentation = corgiAnimation.observe(animationKey(e), "awake", 0)!;
  presentation.playback.enter("fetch", 0);
  expect(presentation.playback.active).toBe(true);
  view.corgi_intensity = 0;
  e.activity = "Ready immediately";
  const out = draw(view, [e], [], 100);
  expect(hostText(out)).toContain("Ready immediately");
  expect(out).not.toContain("ᐯ");
  expect(presentation.playback.active).toBe(false);
  expect(presentation.last_corgi).toBeNull();
  expect(presentation.reveal_started_ms).toBeNull();
  expect(corgiAnimation.frameDelay()).toBe(75);
  e.compacting = true;
  e.compacting_since = 100_000;
  draw(view, [e], [], 100);
  const compacting = draw(view, [e], [], 1420);
  expect(hostText(compacting)).toContain("Compacting");
  expect(hostText(compacting)).toContain("ᐯ•ᴥ•ᐯ");
  view.corgi_intensity = 100;
  expect(draw(view, [e], [], 1420)).toBe(compacting);
});

test("context shows on the name line only near compaction and dims while compacting", () => {
  const entries = [
    entry({
      target: viewerRef.pane(0, 1),
      name: "migrate checkpoints",
      provider: "codex",
      state: "working",
      context: new ContextView({ used: 190_000n, window: 258_400n, at: 1 }),
    }),
    entry({
      target: viewerRef.pane(0, 2),
      name: "api refactor",
      provider: "codex",
      state: "working",
      context: new ContextView({ used: 120_000n, window: 258_400n, at: 1 }),
    }),
    entry({
      target: viewerRef.pane(0, 3),
      name: "release notes",
      provider: "claude",
      state: "working",
      compacting: true,
      context: new ContextView({ used: 380_000n, window: 1_000_000n, compacts_at: 400_000n, at: 1 }),
    }),
  ];
  const out = draw(View.init(100, 30, true, 0, entries.length), entries, []);
  const text = hostText(out);
  // 74% of the window is 74% of the way: warm, and the name gives way.
  expect(text).toContain("migrate checkpoi… 74%");
  expect(has(out, fg("warm") + "74%")).toBe(true);
  // 46% of the way shows nothing.
  expect(text).toContain("api refactor");
  expect(text).not.toContain("46%");
  // 38% of a 1M window is 95% of the way to a learned 400k: hot, faded toward the row.
  expect(has(out, fgRgb(mix(colors.hot, colors.bg, 60)) + "38%")).toBe(true);
});
test("the drawer runs the workspace list to the bottom and leaves panes and tabs where folded", () => {
  const folded = View.init(100, 30, false, 0, 0);
  const open = View.init(100, 30, true, 0, 0);
  open.drawer = "workspaces";
  const view = open.withWorkspaces(12, 0);
  expect(view.area()).toEqual(folded.area());
  expect(view.tabX()).toBe(folded.tabX());
  expect(view.workspaceCapacity()).toBe(9);
  expect(view.hit(24, 28)).toEqual(H("workspace", 8));
  expect(view.hit(24, 29)).toEqual(H("none"));
  const entries = Array.from({ length: 12 }, (_, i) =>
    workspaceEntry({ id: viewerRef.workspace(1, i + 1), name: `ws${i + 1}`, cwd: "/tmp", active: i === 0 }),
  );
  const text = hostText(draw(view, [], entries));
  expect(text).toContain("ws9");
  expect(text).not.toContain("agents");
});

test("the agents drawer runs the agent list from the top, under its header alone", () => {
  const open = View.init(100, 30, true, 0, 0);
  open.drawer = "agents";
  const entries = Array.from({ length: 20 }, (_, i) =>
    entry({ target: viewerRef.pane(0, i + 1), name: `agent${i + 1}`, provider: "claude", state: "idle" }),
  );
  const view = open.withEntries(entries);
  expect(view.area()).toEqual(View.init(100, 30, false, 0, 0).area());
  // Its box's top edge, the header, a gap, then the list down to the bottom edge.
  expect(view.listRows()).toBe(26);
  expect(view.hit(10, 3)).toEqual(H("entry", 0));
  expect(view.hit(10, 2)).toEqual(H("none"));
  expect(view.hit(24, 0)).toEqual(H("none"));
  view.focus = "agents";
  const lines = hostText(
    draw(view, entries, [
      workspaceEntry({ id: viewerRef.workspace(1, 1), name: "Project", cwd: "/tmp", active: true }),
    ]),
  )
    .split("\n")
    .map(line => line.slice(0, 28));
  expect(lines[0]).toBe("┌" + "─".repeat(26) + "┐");
  expect(lines[1]).toContain("agents");
  expect(lines[29]).toBe("└" + "─".repeat(26) + "┘");
  expect(lines.join("\n")).toContain("agent13");
  // A drawer doesn't search, so it shows no `/`.
  expect(lines[2]).not.toContain("/ search");
  expect(lines.join("\n")).not.toContain("workspaces");
  expect(lines.join("\n")).not.toContain("Project");
});

test("the focused list sits in a box in the focused pane's outline, sharing the rule", () => {
  const outline = new Style({ bg: "bg" }).sgr() + fgRgb(palette.outline);
  const view = View.init(100, 30, true, 0, 0);
  expect(has(draw(view, [], []), outline)).toBe(false);
  const box = (v: View) =>
    hostText(draw(v, [], []))
      .split("\n")
      .map(line => line.slice(0, 28));
  const edge = (left: string, right: string) => left + "─".repeat(26) + right;
  // The rule carries a grip in its middle, unboxed or boxed.
  const grip = " ⠶⠶⠶ ";
  const rule = (left: string, stroke: string, right: string) =>
    left + stroke.repeat(10) + grip + stroke.repeat(10) + right;
  let lines = box(view);
  expect(lines[13]).toBe(rule("  ", "━", "┥"));
  expect(has(draw(view, [], []), panel + fg("line") + "━")).toBe(true);
  expect(has(draw(view, [], []), fg("faint") + grip + fg("line") + "━")).toBe(true);
  view.focus = "agents";
  lines = box(view);
  expect(lines[12]).toBe(" ".repeat(27) + "│");
  expect(lines[13]).toBe(rule("┌─", "─", "┐"));
  expect(lines[15]).toBe("│" + " ".repeat(26) + "│");
  expect(lines[17]).toBe("│" + " ".repeat(19) + "↑" + " ".repeat(6) + "│");
  expect(lines[22]).toBe("│" + " ".repeat(26) + "│");
  expect(lines[29]).toBe(edge("└", "┘"));
  expect([0, 12, 13, 29].map(y => view.outlines(y))).toEqual([false, false, true, true]);
  view.focus = "workspaces";
  lines = box(view);
  expect(lines[1]).toBe(edge("┌", "┐"));
  expect(lines[13]).toBe(rule("└─", "─", "┘"));
  expect(lines[29]).toBe(" ".repeat(27) + "│");
  expect(lines[15].trim()).toBe("│");
  expect(lines[17]).toBe(" ".repeat(20) + "↑" + " ".repeat(6) + "│");
  expect([0, 12, 13, 29].map(y => view.outlines(y))).toEqual([false, true, true, false]);
  view.drawer = "workspaces";
  lines = box(view);
  expect(lines[1]).toBe(edge("┌", "┐"));
  expect(lines[29]).toBe(edge("└", "┘"));
  // A focused list's thumb takes its outline's color; the other keeps the plain one.
  const many = Array.from({ length: 20 }, (_, i) =>
    entry({ target: viewerRef.pane(0, i + 1), name: `agent${i + 1}`, provider: "claude", state: "idle" }),
  );
  const listed = View.init(100, 30, true, 0, 0).withEntries(many);
  const thumb = outline + "┃";
  expect(has(draw(listed, many, []), thumb)).toBe(false);
  listed.focus = "agents";
  expect(has(draw(listed, many, []), thumb)).toBe(true);
});

test("a dragged split moves the agents header within bounds", () => {
  const half = View.init(100, 30, true, 0, 0);
  expect(half.middle()).toBe(14);
  expect(half.splitHandle(5, 13)).toBe(true);
  expect(half.splitHandle(27, 13)).toBe(false);
  expect(View.init(100, 30, true, 0, 0, 10).middle()).toBe(10);
  expect(View.init(100, 30, true, 0, 0, 2).middle()).toBe(6);
  expect(View.init(100, 30, true, 0, 0, 40).middle()).toBe(25);
  expect(View.init(100, 30, true, 0, 0, 10).listRows()).toBe(18);
});

test("an unfolded group scrolls into view as far as it fits, its header at most on top", () => {
  const header = (id: number) =>
    entry({
      target: { group: viewerRef.workspace(0, id) },
      group: { agents: 0, working: 0, attention: 0, folded: false, current: false },
    });
  const agents = (from: number, n: number) =>
    Array.from({ length: n }, (_, i) => entry({ target: viewerRef.pane(0, from + i) }));
  // 14 list rows: the first group takes 11, so the second's header sits on the 12th.
  const small = [header(1), ...agents(1, 5), header(2), ...agents(10, 2)];
  let view = View.init(100, 30, true, 0, small.length).withEntries(small);
  const shown = view.revealGroup(6);
  expect(shown).toBeGreaterThan(0);
  expect(shown).toBeLessThanOrEqual(6);
  view = View.init(100, 30, true, shown, small.length).withEntries(small);
  expect(small.length - 1).toBeLessThan(shown + view.fits(shown));
  // A group longer than the list stops with its header on top.
  const big = [header(1), ...agents(1, 5), header(2), ...agents(10, 9)];
  expect(View.init(100, 30, true, 0, big.length).withEntries(big).revealGroup(6)).toBe(6);
  // One already in view doesn't move the list.
  const near = [header(1), ...agents(1, 1), header(2), ...agents(10, 2)];
  expect(View.init(100, 30, true, 0, near.length).withEntries(near).revealGroup(2)).toBe(0);
});

test("a worktree's group runs while rows are its checkout's", () => {
  const info = { workspace: viewerRef.workspace(0, 1), path: "/w", ghost: false };
  const entries = [
    entry({ target: { worktree: "/w", workspace: viewerRef.workspace(0, 1) }, worktree: info }),
    entry({ target: viewerRef.pane(0, 1), worktree: info }),
    entry({ target: { asleep: "s", provider: "claude" }, worktree: info }),
    entry({ target: { worktree: "/v", workspace: viewerRef.workspace(0, 1) }, worktree: { ...info, path: "/v" } }),
    entry({ target: viewerRef.pane(0, 2) }),
  ];
  expect(groupEnd(entries, 0)).toBe(3);
  expect(groupEnd(entries, 3)).toBe(4);
});

test("every resource row keeps a GPU place, whether the host has GPUs or not", () => {
  const view = Object.assign(View.init(100, 30, true, 0, 0).withWorkspaces(1, 0), { gpus: true }),
    calm = { ...hot, cpu_pressure: false },
    plain = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, ""),
    row = (fields: Partial<typeof hot>, v: View = view) => {
      const w = new Writer();
      drawResources(w, work({ ...calm, ...fields }), v, false, false);
      return plain(w.s);
    };
  const idle = row({ gpu: 0 }),
    busy = row({ gpu: 150, gpu_shown: true });
  expect(idle).not.toMatch(/ G \d/);
  expect(busy).toContain("G 150%");
  // CPU and memory sit in the same columns either way.
  expect(idle.indexOf("M 3.0G")).toBe(busy.indexOf("M 3.0G"));
  expect(idle.length).toBe(busy.length);
  expect(row({ gpu: 150, gpu_shown: true }, Object.assign(view.clone(), { gpus: false }))).toBe(idle);
  const wide = row({ gpu: 150, gpu_shown: true }, view.withWidth(40));
  expect(wide).toContain("CPU 182%");
  expect(wide).toContain("Mem 3.0G");
  expect(wide).toContain("GPU 150%");
});

test("the push popover shows what the push and each commit change", () => {
  const none = { files: 0, insertions: 0, deletions: 0 };
  const commit = (subject: string, diff: typeof none) => ({
    hash: "abc1234",
    subject,
    author: "A",
    date: "2026-10-23 10:00",
    timestamp: 0,
    diff,
  });
  const ws = workspaceEntry({
    id: viewerRef.workspace(1, 1),
    name: "w",
    cwd: "/tmp",
    active: true,
    git_ahead: 2,
    git_commits: [commit("Grow", { files: 1, insertions: 1, deletions: 0 }), commit("Empty", none)],
  });
  let w = new Writer();
  drawGitTooltip(w, { ...ws, git_diff: { files: 3, insertions: 120, deletions: 4 } }, 100, 30, 0, 0);
  let text = hostText(w.s);
  expect(text).toMatch(/↑ 2 unpushed commits +3 files {2}\+120 −4 │/);
  expect(text).toMatch(/abc1234 {2}Grow +│ *\n.*A · 2026-10-23 10:00 · +1 file {5}\+1 −0 │/);
  expect(text).toMatch(/abc1234 {2}Empty +│ *\n.*A · 2026-10-23 10:00 · +│/);
  w = new Writer();
  drawGitTooltip(w, { ...ws, git_commits: [commit("Grow", none)] }, 100, 30, 0, 0);
  expect(hostText(w.s)).not.toContain("file");
});

test("the agent list draws into the bottom row and cuts off the entry that runs past it", () => {
  const entries = Array.from({ length: 10 }, (_, i) => entry({ target: viewerRef.pane(0, i + 1), name: `agent ${i}` }));
  const view = View.init(80, 20, true, 0, entries.length).withEntries(entries);
  const lines = hostText(draw(view, entries, []), 80, 20).split("\n");
  expect(lines[19]).toContain("agent 4");
  expect(view.hit(5, 19)).toEqual({ tag: "entry", entry: 4 });
  // Scrolling still stops where the last entry fits whole.
  expect(view.maxOffset()).toBe(6);
  const focused = View.init(80, 20, true, 0, entries.length).withEntries(entries);
  focused.focus = "agents";
  expect(hostText(draw(focused, entries, []), 80, 20).split("\n")[19]).not.toContain("agent 4");
});

test("badges reveal all the agents they count when those agents fit at the ends of the list", () => {
  const working = new Set([0, 1, 7]);
  const entries = Array.from({ length: 10 }, (_, i) =>
    entry({
      target: viewerRef.pane(0, i + 1),
      name: `agent ${i}`,
      state: working.has(i) ? "working" : i === 8 ? "blocked" : "idle",
      attention: i === 9 ? "finished" : "none",
    }),
  );
  const view = View.init(80, 21, true, 3, entries.length).withEntries(entries);
  const lines = hostText(draw(view, entries, []), 80, 21).split("\n");
  expect(lines[11]).toContain(" 2 ▶ ↑ ");
  expect(lines[20]).toContain(" 1 ▶ 1 ● 1 ● ↓ ");
  const above = view.lists().badge("above")!,
    below = view.lists().badge("below")!;
  expect(view.hit(above.x + lists_x + 1, above.y)).toEqual({ tag: "active", offset: 0, entry: 1, side: "above" });
  expect(view.hit(below.x + lists_x + 1, below.y)).toEqual({ tag: "active", offset: 6, entry: 7, side: "below" });
  // There, the three it counted all show, and nothing is left below.
  const scrolled = View.init(80, 21, true, 6, entries.length).withEntries(entries);
  const shown = hostText(draw(scrolled, entries, []), 80, 21);
  for (const n of [7, 8, 9]) expect(shown).toContain(`agent ${n}`);
  expect(scrolled.lists().badge("below")).toBeNull();
  const top = View.init(80, 21, true, 0, entries.length).withEntries(entries);
  expect(top.lists().badge("above")).toBeNull();
  const searching = view.withSearch({ text: "", cursor: 0, selection: null });
  expect(searching.lists().badge("below")).toBeNull();
});

test("both badges center the nearest agent when the others are too far away", () => {
  const working = new Set([2, 25, 40, 60]);
  const entries = Array.from({ length: 64 }, (_, i) =>
    entry({ target: viewerRef.pane(0, i + 1), name: `agent ${i}`, state: working.has(i) ? "working" : "idle" }),
  );
  const view = View.init(80, 25, true, 30, entries.length).withEntries(entries);
  for (const [side, target] of [
    ["above", 25],
    ["below", 40],
  ] as const) {
    const badge = view.lists().badge(side)!;
    const hit = view.hit(badge.x + lists_x + 1, badge.y);
    // Five two-line agents fit above the bottom badge.
    expect(hit).toEqual({ tag: "active", offset: target - 2, entry: target, side });
    const scrolled = View.init(80, 25, true, target - 2, entries.length).withEntries(entries);
    expect(scrolled.hit(5, 18)).toEqual({ tag: "entry", entry: target });
    expect(scrolled.lists().badge(side)).not.toBeNull();
  }
});

test("the arrow badges center nearby agents together without skipping the nearest", () => {
  const active = new Set([2, 16, 18, 55, 57, 80]);
  const entries = Array.from({ length: 90 }, (_, i) =>
    entry({ target: viewerRef.pane(0, i + 1), compact: true, state: active.has(i) ? "working" : "idle" }),
  );
  const view = View.init(80, 16, true, 30, entries.length, null, 0, true).withEntries(entries);
  for (const [side, offset, target] of [
    ["above", 12, 18],
    ["below", 51, 55],
  ] as const) {
    const badge = view.lists().badge(side)!;
    expect(view.hit(badge.x + lists_x, badge.y)).toEqual({ tag: "active", offset, entry: target, side });
  }
});

test("badges count offscreen folded headings and ignore open, idle, and exiting ones", () => {
  const foldedGroup = (id: number, counts: { working?: number; attention?: number; unread?: number }) =>
    entry({
      target: { group: viewerRef.workspace(0, id) },
      name: `ws ${id}`,
      compact: true,
      group: {
        agents: (counts.working ?? 0) + (counts.attention ?? 0) + (counts.unread ?? 0),
        working: counts.working ?? 0,
        attention: counts.attention ?? 0,
        unread: counts.unread ?? 0,
        folded: true,
        current: false,
      },
    });
  const openGroup = entry({
    target: { group: viewerRef.workspace(0, 99) },
    name: "open",
    compact: true,
    group: { agents: 2, working: 2, attention: 0, unread: 0, folded: false, current: false },
  });
  const exitingFolded = entry({
    target: { section: "working" },
    name: "working",
    exit: { frame_ms: 0, progress: 0.5 },
    group: { agents: 2, working: 2, attention: 0, unread: 0, folded: true, current: false },
  });
  expect(badgeCounts(openGroup)).toBeNull();
  expect(badgeCounts(exitingFolded)).toBeNull();
  expect(badgeCounts(foldedGroup(1, {}))).toBeNull();
  expect(badgeCounts(foldedGroup(1, { working: 2, attention: 1, unread: 3 }))).toEqual({
    working: 2,
    attention: 1,
    unread: 3,
  });

  const entries = [
    foldedGroup(1, { working: 2 }),
    foldedGroup(2, { attention: 1 }),
    foldedGroup(3, {}),
    openGroup,
    ...Array.from({ length: 8 }, (_, i) => entry({ target: viewerRef.pane(0, i + 1), compact: true, state: "idle" })),
    entry({
      target: { section: "ready" },
      name: "ready",
      compact: true,
      group: { agents: 3, working: 0, attention: 1, unread: 2, folded: true, current: false },
    }),
    entry({
      target: { machine: "remote" },
      name: "remote",
      compact: true,
      group: { agents: 1, working: 1, attention: 0, unread: 0, folded: true, current: false },
    }),
  ];
  const view = View.init(80, 14, true, 4, entries.length, null, 0, true).withEntries(entries);
  const above = view.lists().badge("above")!,
    below = view.lists().badge("below")!;
  expect(above).toMatchObject({ working: 2, attention: 1, unread: 0, nearest: 1, side: "above" });
  expect(below).toMatchObject({ working: 1, attention: 1, unread: 2, nearest: 12, side: "below" });
  expect(view.hit(above.x + lists_x + 1, above.y)).toMatchObject({ tag: "active", entry: 1, side: "above" });
  expect(view.hit(below.x + lists_x + 1, below.y)).toMatchObject({ tag: "active", entry: 12, side: "below" });

  // Two-column top band maps the hit entry back to the full list index.
  const top = View.init(160, 40, true, 0, entries.length, null, 10, true)
    .withEntries(entries)
    .withColumns({ left: [0, 1, 2, 3, 4, 5], right: [6, 7, 8, 9, 10, 11, 12, 13], right_offset: 0, right_push: null });
  const right_below = top.agentColumnView(1).badge("below")!;
  expect(right_below).toMatchObject({ working: 1, attention: 1, unread: 2, nearest: 6, side: "below" });
  const x = top.agentsX() + lists_x + top.agents().lists().columnSplit() + right_below.x + 1;
  expect(top.hit(x, right_below.y)).toMatchObject({ tag: "active", entry: 12, side: "below", column: 1 });
});

test("a visible name stays put even when its activity line is clipped, unless a badge hides the name", () => {
  const entries = agents(30);
  const view = View.init(80, 20, true, 10, entries.length).withEntries(entries);
  expect(view.hit(5, 19)).toEqual({ tag: "entry", entry: 14 });
  expect(view.revealInColumn(14, "center").offset).toBe(10);
  entries[20].state = "working";
  const covered = view.withEntries(entries);
  expect(covered.badge("below")?.y).toBe(19);
  expect(covered.revealInColumn(14, "center").offset).toBe(13);
});

test("centering an offscreen agent clamps to the first and last full screen", () => {
  const entries = agents(30);
  const view = View.init(80, 24, true, 10, entries.length).withEntries(entries);
  expect(view.revealInColumn(0, "center")).toEqual({ column: 0, offset: 0 });
  expect(view.revealInColumn(14, "center")).toEqual({ column: 0, offset: 10 });
  expect(view.revealInColumn(16, "center")).toEqual({ column: 0, offset: 14 });
  expect(view.revealInColumn(29, "center")).toEqual({ column: 0, offset: 25 });
  expect(view.revealInColumn(14)).toEqual({ column: 0, offset: 10 });
  // Centering the first agent under a leading header lands at offset 0 rather than pinning the header.
  const sectioned = [
    entry({
      target: { section: "working" },
      name: "working",
      group: { agents: 1, working: 1, attention: 0, folded: false, current: false },
    }),
    entry({ target: viewerRef.pane(0, 1), name: "first", state: "working" }),
    entry({
      target: { section: "idle" },
      name: "idle",
      group: { agents: 10, working: 0, attention: 0, folded: false, current: false, gap: true },
    }),
    ...agents(10),
  ];
  const scrolled = View.init(80, 24, true, 5, sectioned.length).withEntries(sectioned);
  expect(scrolled.revealInColumn(1, "center")).toEqual({ column: 0, offset: 0 });
});

test.each(["working", "unread"] as const)("selection footers keep hidden %s agents counted and reachable", kind => {
  for (const distant of [false, true]) {
    const entries = Array.from({ length: 10 }, (_, i) => {
      const marked = i === 3 || (distant && i === 7);
      return entry({
        target: viewerRef.pane(1, i + 1),
        name: `agent ${i}`,
        state: marked && kind === "working" ? "working" : "idle",
        attention: marked && kind === "unread" ? "finished" : "none",
      });
    });
    const initial = View.init(80, 21, true, 0, entries.length);
    initial.focus = "agents";
    initial.selection = { count: 1, hidden: 0, visual: false, toggle: "Space", menu: "m", range: "v", all: "a" };
    const view = initial.withEntries(entries);
    expect(hostText(draw(view, entries, []), 80, 21)).not.toContain("agent 3");
    const below = view.lists().badge("below")!;
    expect(below[kind]).toBe(distant ? 2 : 1);
    const clicked = view.hit(below.x + lists_x + 1, below.y);
    expect(clicked.tag).toBe("active");
    if (clicked.tag !== "active") throw new Error("expected a badge click");
    view.offset = clicked.offset;
    const scrolled = view.withEntries(entries);
    const shown = hostText(draw(scrolled, entries, []), 80, 21);
    expect(shown).toContain("agent 3");
    expect(shown).not.toContain("agent 7");
    expect(scrolled.lists().badge("below")?.[kind] ?? 0).toBe(distant ? 1 : 0);
  }
});

test("the top badge keeps its nearest agent above the selection footer", () => {
  const entries = Array.from({ length: 10 }, (_, i) =>
    entry({ target: viewerRef.pane(1, i + 1), name: `agent ${i}`, state: i === 1 || i === 4 ? "working" : "idle" }),
  );
  const initial = View.init(80, 21, true, 5, entries.length);
  initial.focus = "agents";
  initial.selection = { count: 1, hidden: 0, visual: false, toggle: "Space", menu: "m", range: "v", all: "a" };
  const view = initial.withEntries(entries);
  const above = view.lists().badge("above")!;
  expect(above.working).toBe(2);
  const clicked = view.hit(above.x + lists_x, above.y);
  if (clicked.tag !== "active") throw Error("expected a badge click");
  view.offset = clicked.offset;
  const scrolled = view.withEntries(entries);
  const shown = hostText(draw(scrolled, entries, []), 80, 21);
  expect(shown).toContain("agent 4");
  expect(scrolled.lists().badge("above")?.working).toBe(1);
});

test("a selection leaves its agent visible at the lowest split and in a short unified band", () => {
  for (const compact of [false, true]) {
    const entries = [
      entry({ target: { group: viewerRef.workspace(1, 1) }, name: "app", compact }),
      entry({ target: viewerRef.pane(1, 1), name: "marked agent", compact, marked: true }),
    ];
    const view = View.init(100, 30, true, 0, entries.length, 25, compact ? 10 : 0, compact);
    view.focus = "agents";
    view.selection = { count: 1, hidden: 0, visual: false, toggle: "Space", menu: "m", range: "v", all: "a" };
    view.offset = view.withEntries(entries).reveal(1);
    const shown = view.withEntries(entries);
    const lines = hostText(draw(shown, entries, []), 100, 30).split("\n");
    const y = lines.findIndex(line => line.includes("marked agent"));
    expect(y).toBeGreaterThan(shown.middle());
    expect(shown.hit(5, y)).toEqual(H("entry", 1));
    expect(lines[shown.rows - 3]).toContain("1 selected");
  }
});

test("the top-docked sidebar keeps selection controls in the active list footer", () => {
  const entries = [entry({ target: viewerRef.pane(1, 1), name: "agent 1" })];
  const workspaces = [workspaceEntry({ id: viewerRef.workspace(1, 1), name: "app", cwd: "/app", active: true })];
  const idle = View.init(100, 40, true, 0, entries.length, null, 14)
    .withWorkspaces(workspaces.length, 0)
    .withEntries(entries);
  const idleText = hostText(draw(idle, entries, workspaces), 100, 40);
  expect(idleText).not.toContain("[Select]");
  expect(idle.hit(idle.agentsX() + 3, idle.agents().middle() + 1)).toEqual(H("none"));

  const active = idle.clone();
  active.focus = "agents";
  active.selection = { count: 1, hidden: 0, visual: false, toggle: "Space", menu: "m", range: "v", all: "a" };
  const activeView = active.withEntries(entries);
  const activeText = hostText(draw(activeView, entries, workspaces), 100, 40);
  expect(activeText).toContain("1 selected");
  expect(activeText).toContain("[m Actions]");
  expect(activeText).toContain("[Clear]");
  const buttonY = activeView.agents().rows - 2;
  expect(activeView.hit(activeView.agentsX() + 3, buttonY)).toEqual({
    tag: "agent_selection",
    action: "agent-select-menu",
  });
  expect(activeView.hit(3, buttonY)).toEqual(H("none"));
});

test("a focused agent list scrolls its last agent fully into view", () => {
  const entries = Array.from({ length: 10 }, (_, i) => entry({ target: viewerRef.pane(0, i + 1), name: `agent ${i}` }));
  const view = View.init(80, 22, true, 99, entries.length);
  view.focus = "agents";
  const focused = view.withEntries(entries);
  expect(focused.offset).toBe(6);
  expect(hostText(draw(focused, entries, []), 80, 22).split("\n")[18]).toContain("agent 9");
});

test("the agent list stops scrolling once its last entry shows", () => {
  const entries: Entry[] = [];
  for (let g = 0; g < 4; g++) {
    const worktree = { workspace: viewerRef.workspace(0, 1), path: `/w/${g}`, ghost: false };
    entries.push(
      entry({ target: { worktree: worktree.path, workspace: viewerRef.workspace(0, 1) }, name: `wt ${g}`, worktree }),
    );
    for (let a = 0; a < 3; a++)
      entries.push(entry({ target: viewerRef.pane(0, g * 10 + a + 1), name: `agent ${g}.${a}`, worktree }));
  }
  const view = View.init(80, 31, true, 99, entries.length).withEntries(entries);
  expect(view.offset).toBe(8);
  const lines = hostText(draw(view, entries, []), 80, 31).split("\n");
  expect(lines[29]).toContain("agent 3.2");
  expect(lines[30]).toContain("~");
  // Past another workspace's worktree, its two pinned headers would leave
  // three rows empty at the end; they give way instead.
  const shape = "GddWaaWaWaaGddWaa";
  let pane = 0,
    group = 0,
    checkout: Entry["worktree"] = null;
  const grouped = [...shape].map(c => {
    if (c === "G") return entry({ target: { group: viewerRef.workspace(0, ++group) }, name: `ws ${group}` });
    if (c === "W") {
      checkout = { workspace: viewerRef.workspace(0, group), path: `/w/${pane}`, ghost: false };
      return entry({
        target: { worktree: checkout.path, workspace: viewerRef.workspace(0, group) },
        name: "wt",
        worktree: checkout,
      });
    }
    return entry({ target: viewerRef.pane(0, ++pane), name: `agent ${pane}`, worktree: c === "a" ? checkout : null });
  });
  const end = View.init(80, 29, true, 99, grouped.length).withEntries(grouped);
  expect(end.offset).toBe(10);
  expect(end.pinned(end.offset)).toEqual([8]);
  expect(hostText(draw(end, grouped, []), 80, 29).split("\n")[28]).toContain("~");
});

test("activity sections draw centered headers with the chevron over their rows' glyphs, worktree labels over their rows", () => {
  const now = 100_000_000;
  const item = (
    pane: number,
    name: string,
    state: string,
    minutes: number,
    fields: Partial<agentSections.Item> = {},
  ) => ({
    key: `pane:${pane}`,
    entry: entry({
      target: viewerRef.pane(0, pane),
      name,
      provider: "claude",
      state,
      attention: "none",
      paused: pane === 5,
    }),
    workspace: viewerRef.workspace(0, 1),
    checkout: null,
    since: now - minutes * 60_000,
    pin: null,
    rank: 0,
    section: section(state, "none", pane === 5),
    ...fields,
  });
  const entries = agentSections.arrange(
    [
      item(1, "Zig bump", "idle", 180, { pin: 0 }),
      item(2, "Fix ssh test", "blocked", 2),
      item(3, "Linux build", "blocked", 9, { checkout: "/repo/release" }),
      item(4, "Sidebar", "working", 0),
      item(5, "Docs", "idle", 40),
      item(6, "Old idea", "idle", 300),
    ],
    {
      all: false,
      folded: new Set(),
      workspaces: [viewerRef.workspace(0, 1)],
      label: (_, checkout) => checkout?.slice(6) ?? "main",
    },
  );
  const view = View.init(100, 44, true, 0, entries.length).withEntries(entries);
  const lines = hostText(draw(view, entries, [], now), 100, 44)
    .split("\n")
    .map(line =>
      [...line]
        .slice(0, view.width - 1)
        .join("")
        .trimEnd(),
    );
  const start = lines.findIndex(line => line.includes("starred"));
  // Second lines with a corgi on them vary with its animation.
  expect(lines.slice(start, start + 20)).toEqual([
    "  ▾ ━━━━━ ★ starred 1 ━━━━━",
    "  ○  Zig bump",
    expect.any(String),
    // A blank row parts each section from the one above.
    "",
    "  ▾ ━━━━━ ▶ working 4 ━━━━━",
    "  ▶  Sidebar",
    expect.any(String),
    // Waiting on the user, or paused, an agent stays at work, with its own glyph.
    "  ●  Fix ssh test",
    "     Needs input",
    // A worktree labels the rows that sit together, without moving them.
    "  ⌥  release ┄┄┄┄┄┄┄┄┄┄┄┄┄",
    "  ●  Linux build",
    "     Needs input",
    // After a worktree's rows, the workspace's own checkout is named too.
    "  ⌥  main ┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄",
    "  ‖  Docs",
    expect.any(String),
    "",
    "  ▾ ━━━━━━ ○ idle 1 ━━━━━━━",
    "  ○  Old idea",
    expect.any(String),
    "",
  ]);
  // Its name takes the needs-input color.
  expect(draw(view, entries, [], now)).toContain("\x1b[1m" + fg("warm") + "Fix ssh test");
  // The starred heading is gold.
  expect(draw(view, entries, [], now)).toContain("\x1b[1m" + fg("gold") + "★ " + fg("gold") + "starred");
});
test("starred agents take a gold edge, divider and star; focus keeps its bar", () => {
  const entries = [
    entry({ target: viewerRef.pane(0, 1), name: "Ship notes", provider: "claude", state: "idle", starred: true }),
    entry({
      target: viewerRef.pane(0, 2),
      name: "Fix login",
      provider: "claude",
      state: "idle",
      starred: true,
      focused: true,
    }),
    entry({ target: viewerRef.pane(0, 3), name: "Plain", provider: "claude", state: "idle" }),
  ];
  const view = View.init(80, 20, true, 0, entries.length).withEntries(entries);
  const out = draw(view, entries, []);
  const row = (name: string) =>
    hostText(out, 80, 20)
      .split("\n")
      .find(line => line.includes(name))!;
  expect(row("Ship notes")).toStartWith(" ▏○  ★ Ship notes");
  expect(out).toContain("\x1b[1m" + fg("gold") + "★ ");
  expect(out).toContain("\x1b[4m" + palette.underlineRgb(mix(colors.gold, colors.bg, 55)));
  expect(row("Fix login")).toStartWith(" ▌○  ★ Fix login");
  expect(row("Plain")).toStartWith("  ○  Plain");
  // Under a workspace's rail, the rail stays; only the star is gold.
  const group = entry({ target: { group: viewerRef.workspace(0, 1) }, name: "app" });
  const grouped = [group, entry({ ...entries[0], focused: false })];
  const all = View.init(80, 20, true, 0, grouped.length).withEntries(grouped);
  const drawn = hostText(draw(all, grouped, []), 80, 20).split("\n");
  expect(drawn.find(line => line.includes("Ship notes"))).toStartWith(" ╰○  ★ Ship notes");
});
test("an opening section scrolls to show all of it, or when too long, just its first agent", () => {
  const rows = (n: number, from: number) =>
    Array.from({ length: n }, (_, i) =>
      entry({
        target: viewerRef.pane(0, from + i),
        name: `agent ${from + i}`,
        provider: "claude",
        state: "idle",
        section: "idle",
      }),
    );
  const head = (section: "working" | "idle") =>
    entry({
      target: { section },
      name: section,
      group: { agents: 0, working: 0, attention: 0, folded: false, current: false, gap: section === "idle" },
    });
  const short = [head("working"), ...rows(4, 1), head("idle"), ...rows(2, 10)];
  let view = View.init(100, 30, true, 0, short.length).withEntries(short);
  // It fits: the list scrolls just enough to show all of it.
  const fit = view.revealSection(5);
  const shown = View.init(100, 30, true, fit, short.length).withEntries(short);
  expect(fit).toBeLessThanOrEqual(5);
  expect(shown.reveal(short.length - 1)).toBe(fit);
  expect(shown.reveal(5)).toBe(fit);
  const long = [head("working"), ...rows(4, 1), head("idle"), ...rows(19, 10)];
  view = View.init(100, 30, true, 0, long.length).withEntries(long);
  // Too long to fit: the header and its first agent show, without the header jumping to the top.
  const offset = view.revealSection(5);
  expect(offset).toBeLessThan(5);
  const scrolled = View.init(100, 30, true, offset, long.length).withEntries(long);
  expect(scrolled.reveal(6)).toBe(offset);
});
test.each([null, "/repo/topic"])("opening a large section reveals its first agent past subhead %s", checkout => {
  const rows = (from: number, count: number) =>
      Array.from({ length: count }, (_, i) =>
        entry({ target: viewerRef.pane(0, from + i), name: `agent ${from + i}` }),
      ),
    entries = [
      entry({ target: { section: "working" } }),
      ...rows(1, 5),
      entry({
        target: { section: "idle" },
        group: { agents: 10, working: 0, attention: 0, folded: false, current: false, gap: true },
      }),
      entry({ target: { section: "idle", workspace: viewerRef.workspace(0, 1), checkout, run: 0 } }),
      ...rows(6, 10),
    ],
    view = View.init(100, 30, true, 0, entries.length).withEntries(entries),
    offset = view.revealSection(6),
    shown = View.init(100, 30, true, offset, entries.length).withEntries(entries);
  expect(shown.reveal(8)).toBe(offset);
  expect(shown.reveal(6)).toBe(offset);
  expect(offset).toBeLessThan(6);
});
test("the agent list's menu moves up to fit when the header sits low", () => {
  const view = View.init(100, 16, true, 0, 0).withWorkspaces(3, 0);
  const b = ScopeMenu.bounds(view, 100, 16);
  const menu = new ScopeMenu();
  expect(b.h).toBe(8);
  expect(b.y + b.h).toBeLessThanOrEqual(15);
  expect(b.y).toBeLessThan(view.middle() + 1);
  expect(menu.hit(view, 100, 16, b.x + 5, b.y + 5)).toEqual({ kind: "render", render: "dual_workspace" });
  expect(menu.hit(view, 100, 16, b.x + 5, b.y + 6)).toEqual({ kind: "render", render: "dual_all" });
  expect(menu.hit(view, 100, 16, b.x + b.w - 3, b.y + 6)).toEqual({ kind: "edit", render: "dual_all" });
});
test("a row stepping aside draws off its place, never over the list's header", () => {
  const view = View.init(100, 30, true, 0, 2),
    entries = ["Alpha", "Beta"].map((name, i) =>
      entry({ target: viewerRef.pane(0, i + 1), name, provider: "claude", state: "idle", attention: "none" }),
    );
  const lines = () =>
    hostText(
      draw(view, entries, [workspaceEntry({ id: viewerRef.workspace(1, 1), name: "ws", cwd: "", active: true })], 0),
    ).split("\n");
  const row = (text: string, screen: string[]) => screen.findIndex(line => line.includes(text));
  const settled = lines();
  entries[1].slide = 2;
  expect(row("Beta", lines())).toBe(row("Beta", settled) + 2);
  // A click finds the row where it shows.
  const beta = row("Beta", settled) + 2;
  expect(view.withEntries(entries).hit(5, beta)).toEqual({ tag: "entry", entry: 1 });
  expect(view.withEntries(entries).hit(5, row("Beta", settled))).toEqual({ tag: "none" });
  entries[0].slide = -2;
  const pushed = lines();
  expect(row("Alpha", pushed)).toBe(-1);
  expect(pushed.slice(0, row("Alpha", settled))).toEqual(settled.slice(0, row("Alpha", settled)));
});
test("clicks follow the top row when successive reorders overlap animations", () => {
  const base = [1, 2, 3, 4].map(pane =>
    entry({ target: viewerRef.pane(0, pane), name: `Agent ${pane}`, provider: "claude", state: "idle" }),
  );
  for (const graphics of [false, true]) {
    const state = new sidebarRows.State();
    state.update(1, base, [], 1000);
    state.update(1, [base[0], base[1], base[3], base[2]], [], 2000);
    for (const now of [2070, 2090, 2110, 2140, 2300]) {
      const entries = state.update(1, [base[0], base[2], base[1], base[3]], [], now),
        view = View.init(100, 30, true, 0, entries.length).withEntries(entries);
      view.supports_kitty_graphics = graphics;
      view.cell = graphics ? { width: 10, height: 20 } : null;
      const lines = hostText(draw(view, entries, [], now)).split("\n");
      expect(lines.some(line => line.includes("Agent 4"))).toBe(true);
      for (let y = 0; y < lines.length; y++) {
        const shown = entries.findIndex(e => lines[y].includes(e.name));
        if (shown >= 0) expect(view.hit(8, y)).toEqual({ tag: "entry", entry: shown });
      }
    }
  }
});

test.each(["normal", "search", "fade", "ghost", "graphics", "agents", "workspaces"] as const)(
  "a positioned sidebar draws %s rows as at the left edge, shifted",
  mode => {
    const checkout = { workspace: viewerRef.workspace(0, 1), path: "/repo/branch", ghost: false },
      entries = [
        entry({
          target: { group: viewerRef.workspace(0, 1) },
          name: "project",
          group: { agents: 3, working: 2, attention: 0, folded: false, current: true },
        }),
        entry({
          target: viewerRef.pane(0, 99101),
          name: "running 界",
          provider: "codex",
          state: "working",
          activity: "editing",
          focused: true,
        }),
        entry({
          target: { worktree: checkout.path, workspace: viewerRef.workspace(0, 1) },
          name: "branch",
          worktree: checkout,
        }),
        entry({
          target: viewerRef.pane(0, 99102),
          name: "other",
          provider: "claude",
          state: "working",
          activity: "reading",
          worktree: checkout,
        }),
        entry({ target: viewerRef.pane(0, 99103), name: "waiting", provider: "claude", state: "blocked" }),
      ],
      workspaces = [
        workspaceEntry({
          id: viewerRef.workspace(1, 1),
          name: "project",
          cwd: "/repo",
          active: true,
          agents: 3,
          working: 2,
          unread: 1,
          resources: hot,
        }),
      ];
    let view = View.init(100, 40, true, 0, entries.length).withEntries(entries).withWorkspaces(1, 0);
    view.corgi_intensity = 0;
    view.focus = "agents";
    if (mode === "search") view = view.withSearch({ text: "running", cursor: 5, selection: [1, 4] });
    if (mode === "fade" || mode === "graphics") {
      entries[1].exit = { frame_ms: 5000, progress: 0.4 };
      entries[3].enter = 0.3;
      entries[4].moved = { from: 0, ms: 150 };
      view.spotlight = { workspace: viewerRef.workspace(0, 1), path: checkout.path };
    }
    if (mode === "graphics") {
      view.supports_kitty_graphics = true;
      view.cell = { width: 8, height: 16 };
    }
    if (mode === "ghost") {
      entries[2].worktree = { ...checkout, ghost: true };
      entries[3].worktree = { ...checkout, ghost: true, end: true };
      view = view.withEntries(entries);
    }
    if (mode === "agents" || mode === "workspaces") view.drawer = mode;
    const plain = new Writer(),
      writer = new Writer(7);
    view.drawAt(plain, entries, workspaces, 5000);
    writer.write("prefix");
    view.drawAt(writer, entries, workspaces, 5000);
    expect(writer.s).toBe("prefix" + shifted(plain.s, 7));
    expect(writer.column).toBe(7);
    writer.clear();
    view.searchCursor(writer);
    const cursor = new Writer();
    view.searchCursor(cursor);
    expect(writer.s).toBe(shifted(cursor.s, 7));
  },
);

test("positioned git details keep nested columns and cursor save/restore unchanged", () => {
  const workspace = workspaceEntry({
    id: viewerRef.workspace(1, 1),
    name: "repo",
    cwd: "/repo",
    active: true,
    git_ahead: 1,
    git_diff: { files: 3, insertions: 120, deletions: 4 },
    git_commits: [
      {
        hash: "abc1234",
        subject: "change",
        author: "A",
        date: "2026-10-23",
        timestamp: 0,
        diff: { files: 2, insertions: 100, deletions: 3 },
      },
    ],
  });
  const plain = new Writer(),
    positioned = new Writer(9);
  drawGitTooltip(plain, workspace, 100, 30, 0, 0);
  drawGitTooltip(positioned, workspace, 100, 30, 0, 0);
  expect(positioned.s).toBe(shifted(plain.s, 9));
  expect(positioned.s).toContain("\x1b7");
  expect(positioned.s).toContain("\x1b8");
});

test("positioned activity sections and overflow badges keep their column offsets", () => {
  const entries = [
      entry({
        target: { section: "working" },
        group: { agents: 12, working: 12, attention: 0, folded: false, current: false },
      }),
      entry({
        target: { section: "working", workspace: viewerRef.workspace(0, 1), checkout: "/topic", run: 0 },
        name: "topic",
      }),
      ...Array.from({ length: 12 }, (_, index) =>
        entry({
          target: viewerRef.pane(0, 99300 + index),
          name: `agent ${index}`,
          state: "working",
          section: "working",
        }),
      ),
    ],
    view = View.init(100, 30, true, 0, entries.length).withEntries(entries);
  view.corgi_intensity = 0;
  const plain = new Writer(),
    writer = new Writer(7);
  view.drawAt(plain, entries, [], 5000);
  view.drawAt(writer, entries, [], 5000);
  expect(writer.s).toBe(shifted(plain.s, 7));
});
test("an agent waiting on a retry shows a warm pause and counts down", () => {
  const e = entry({
    target: viewerRef.pane(0, 1),
    name: "Agent title",
    provider: "codex",
    state: "working",
    retry_at: 60_000,
  });
  expect(indicator(e, false)).toEqual({ icon: "‖", color: "\x1b[1m" + fg("warm"), unread: false });
  expect(indicator({ ...e, retry_at: 0 }, false).icon).toBe("▶");
  const view = View.init(100, 30, true, 0, 1).withWidth(28 + lists_x);
  expect(hostText(draw(view, [e], [], 15_500))).toContain("◷  Retrying in 45s");
  expect(hostText(draw(view, [e], [], 60_000))).toContain("◷  Retrying…");
  // `corgi watch --json` reports the same.
  expect([status(e), rowDetail(e, 15_500), activityKind(e, 1), corgiMode({ ...e, activity: "" }, 1)]).toEqual([
    "retrying",
    "Retrying in 45s",
    "waiting",
    "content",
  ]);
});

/** A rename open on `target` with the caret at the end of `text`, as the controller opens one. */
const renaming = (target: RenameTarget, text: string, fallback = "", message: string | null = null): RenameState => {
  const field = Dialog.init(
    viewerRef.isPane(target) ? { agent: viewerRef.parts(target).id } : { workspace_name: viewerRef.parts(target).id },
    text,
  );
  field.selected = false;
  field.position(field.len);
  return { target, field, message, fallback };
};
const three_workspaces = [1, 2, 3].map(id =>
  workspaceEntry({ id: viewerRef.workspace(1, id), name: `ws${id}`, cwd: "/tmp", active: id === 1 }),
);
const agents = (n: number) =>
  Array.from({ length: n }, (_, i) =>
    entry({ target: viewerRef.pane(0, i + 1), name: `agent ${i}`, provider: "claude" }),
  );

test("the rename field hugs a row's name and says where its message goes", () => {
  const entries = agents(4);
  const view = View.init(100, 30, true, 0, entries.length).withWorkspaces(3, 0).withEntries(entries);
  // The name starts a column into the lists; a short one still gets eight columns.
  expect(view.fieldRect(viewerRef.workspace(1, 1), three_workspaces)).toEqual({ x: 2, y: 2, width: 8, message_y: 3 });
  expect(view.fieldRect(viewerRef.workspace(1, 3), three_workspaces)).toEqual({ x: 2, y: 8, width: 8, message_y: 9 });
  // Agent rows start two below the header; the field is the name, the caret and a spare column.
  expect(view.fieldRect(viewerRef.pane(0, 1), three_workspaces)).toEqual({ x: 5, y: 16, width: 9, message_y: 17 });
  expect(view.fieldRect(viewerRef.pane(0, 4), three_workspaces)).toEqual({ x: 5, y: 22, width: 9, message_y: 23 });
  // Open, it follows the text typed, up to the git column.
  expect(
    view
      .withRename(renaming(viewerRef.workspace(1, 1), "renamed ws"))
      .fieldRect(viewerRef.workspace(1, 1), three_workspaces)!.width,
  ).toBe(12);
  expect(
    view
      .withRename(renaming(viewerRef.workspace(1, 1), "a much longer workspace name"))
      .fieldRect(viewerRef.workspace(1, 1), three_workspaces)!.width,
  ).toBe(19);
  expect(view.fieldRect(viewerRef.workspace(1, 9), three_workspaces)).toBeNull();
  expect(view.fieldRect(viewerRef.pane(0, 9), three_workspaces)).toBeNull();
  expect(View.init(100, 30, false, 0, 0).fieldRect(viewerRef.workspace(1, 1), three_workspaces)).toBeNull();
  expect(View.init(100, 30, false, 0, 0).fieldRect(viewerRef.pane(0, 1), three_workspaces)).toBeNull();
  // Readings off shorten the workspace rows; the agent list moves with the split.
  const compact = View.init(100, 30, true, 0, entries.length, 10).withWorkspaces(3, 0).withEntries(entries);
  compact.resources = { enabled: false };
  expect(compact.fieldRect(viewerRef.workspace(1, 3), three_workspaces)!.y).toBe(6);
  expect(compact.fieldRect(viewerRef.pane(0, 1), three_workspaces)!.y).toBe(12);
  // A long name runs to the figure and the notes, which keep their columns at the right.
  const long = entries.map(e =>
    viewerRef.isPane(e.target) && viewerRef.parts(e.target).id === 2
      ? { ...e, name: "an agent with a very long name" }
      : e,
  );
  expect(view.withEntries(long).fieldRect(viewerRef.pane(0, 2), three_workspaces)!.width).toBe(21);
  const busy = long.map(e =>
    viewerRef.isPane(e.target) && viewerRef.parts(e.target).id === 2 ? { ...e, notes: 2 } : e,
  );
  expect(view.withEntries(busy).fieldRect(viewerRef.pane(0, 2), three_workspaces)!.width).toBe(21 - 8);
});

test("a renamed row scrolled out of its list has no field, and the last visible line puts the message above", () => {
  const workspaces = Array.from({ length: 8 }, (_, i) =>
    workspaceEntry({ id: viewerRef.workspace(1, i + 1), name: `ws${i + 1}`, cwd: "/tmp", active: i === 0 }),
  );
  const entries = agents(20);
  const view = View.init(100, 30, true, 3, entries.length).withWorkspaces(8, 2).withEntries(entries);
  expect(view.workspaceCapacity()).toBe(4);
  expect(view.fieldRect(viewerRef.workspace(1, 2), workspaces)).toBeNull();
  expect(view.fieldRect(viewerRef.workspace(1, 3), workspaces)).toEqual({ x: 2, y: 2, width: 8, message_y: 3 });
  expect(view.fieldRect(viewerRef.workspace(1, 6), workspaces)!.y).toBe(11);
  expect(view.fieldRect(viewerRef.workspace(1, 7), workspaces)).toBeNull();
  expect(view.offset).toBe(3);
  expect(view.fieldRect(viewerRef.pane(0, 3), workspaces)).toBeNull();
  expect(view.fieldRect(viewerRef.pane(0, 4), workspaces)!.y).toBe(16);
  expect(view.fieldRect(viewerRef.pane(0, 10), workspaces)!.y).toBe(28);
  expect(view.fieldRect(viewerRef.pane(0, 11), workspaces)).toBeNull();
  // Boxed, the list ends a row higher: the seventh row shows its name line only.
  const boxed = View.init(100, 30, true, 0, entries.length);
  boxed.focus = "agents";
  const focused = boxed.withEntries(entries);
  expect(focused.fieldRect(viewerRef.pane(0, 6), workspaces)).toEqual({ x: 5, y: 26, width: 9, message_y: 27 });
  expect(focused.fieldRect(viewerRef.pane(0, 7), workspaces)).toEqual({ x: 5, y: 28, width: 9, message_y: 27 });
  expect(focused.fieldRect(viewerRef.pane(0, 8), workspaces)).toBeNull();
});

test("the workspaces drawer finds a visible workspace row's field", () => {
  const workspaces = Array.from({ length: 12 }, (_, i) =>
    workspaceEntry({ id: viewerRef.workspace(1, i + 1), name: `ws${i + 1}`, cwd: "/tmp", active: i === 0 }),
  );
  const open = View.init(100, 30, true, 0, 0);
  open.drawer = "workspaces";
  const view = open.withWorkspaces(12, 0);
  expect(view.fieldRect(viewerRef.workspace(1, 9), workspaces)).toEqual({ x: 2, y: 26, width: 8, message_y: 27 });
  expect(view.fieldRect(viewerRef.workspace(1, 10), workspaces)).toBeNull();
  expect(view.fieldRect(viewerRef.pane(0, 1), workspaces)).toBeNull();
  const agents_drawer = View.init(100, 30, true, 0, 0);
  agents_drawer.drawer = "agents";
  expect(agents_drawer.withWorkspaces(12, 0).fieldRect(viewerRef.workspace(1, 1), workspaces)).toBeNull();
  const lines = hostText(draw(view.withRename(renaming(viewerRef.workspace(1, 9), "ninth")), [], workspaces)).split(
    "\n",
  );
  expect(lines[26].startsWith("  ninth ")).toBe(true);
  expect(lines[26]).not.toContain("ws9");
});

test("a renamed row shows its field in place of the name, muted fallback while empty", () => {
  const entries = agents(3);
  const workspaces = three_workspaces.map(ws => (ws.id === viewerRef.workspace(1, 2) ? { ...ws, git_ahead: 3 } : ws));
  const view = View.init(100, 30, true, 0, entries.length).withWorkspaces(3, 0).withEntries(entries);
  const fill = new Style({ fg: "text", bg: "surface" }).sgr();
  const hint = new Style({ fg: "muted", bg: "surface" }).sgr();
  let out = draw(view.withRename(renaming(viewerRef.workspace(1, 2), "renamed")), entries, workspaces);
  let lines = hostText(out).split("\n");
  expect(lines[5].startsWith("  renamed  ")).toBe(true);
  expect(lines[5]).not.toContain("ws2");
  // The rest of the row keeps its place, and the other rows their names.
  expect(lines[5]).toContain("↑3");
  expect(lines[2]).toContain("ws1");
  expect(lines[16]).toContain("agent 0");
  // The field covers the text, the caret and a spare column, not the room before the git figure.
  expect(has(out, fill + " ".repeat(9))).toBe(true);
  expect(has(out, fill + " ".repeat(10))).toBe(false);
  expect(has(out, fill + "renamed")).toBe(true);
  out = draw(view.withRename(renaming(viewerRef.workspace(1, 2), "", "project")), entries, workspaces);
  lines = hostText(out).split("\n");
  expect(lines[5].startsWith("  project ")).toBe(true);
  expect(has(out, hint + "project")).toBe(true);
  out = draw(view.withRename(renaming(viewerRef.pane(0, 2), "tagged")), entries, workspaces);
  lines = hostText(out).split("\n");
  // The field starts where the name stood.
  expect(
    hostText(draw(view, entries, workspaces))
      .split("\n")[18]
      .indexOf("agent 1"),
  ).toBe(5);
  expect(lines[18].slice(5, 12)).toBe("tagged ");
  expect(lines[18]).not.toContain("agent 1");
  expect(lines[16]).toContain("agent 0");
  expect(lines[20]).toContain("agent 2");
  expect(has(out, fill + " ".repeat(8))).toBe(true);
  expect(has(out, fill + " ".repeat(9))).toBe(false);
  out = draw(view.withRename(renaming(viewerRef.pane(0, 2), "", "Claude")), entries, workspaces);
  expect(hostText(out).split("\n")[18].slice(5, 12)).toBe("Claude ");
  expect(has(out, hint + "Claude")).toBe(true);
  // A rename on a row that isn't listed changes nothing.
  view.corgi_intensity = 0;
  expect(draw(view.withRename(renaming(viewerRef.pane(0, 9), "lost")), entries, workspaces, 5000)).toBe(
    draw(view, entries, workspaces, 5000),
  );
});

test("a rename's message takes the line below the field, or the one above on the list's last line", () => {
  const entries = agents(3);
  const view = View.init(100, 30, true, 0, entries.length).withWorkspaces(3, 0).withEntries(entries);
  let out = draw(
    view.withRename(renaming(viewerRef.workspace(1, 2), "x", "", "Busy: try again")),
    entries,
    three_workspaces,
  );
  let lines = hostText(out).split("\n");
  expect(lines[6].startsWith("  Busy: try again")).toBe(true);
  expect(has(out, fg("hot") + "Busy: try again")).toBe(true);
  // Clipped to the sidebar, short of the border.
  const long = "Could not rename this workspace";
  lines = hostText(
    draw(view.withRename(renaming(viewerRef.workspace(1, 2), "x", "", long)), entries, three_workspaces),
  ).split("\n");
  expect(lines[6].slice(2, 28)).toBe("Could not rename this w… │");
  out = draw(view.withRename(renaming(viewerRef.pane(0, 2), "x", "", "Busy: try again")), entries, three_workspaces);
  lines = hostText(out).split("\n");
  expect(lines[18].slice(5, 7)).toBe("x ");
  expect(lines[19].startsWith("  Busy: try again")).toBe(true);
  // The seventh row of a boxed list shows its name line alone: the message goes above.
  const many = agents(20);
  const boxed = View.init(100, 30, true, 0, many.length);
  boxed.focus = "agents";
  const focused = boxed.withEntries(many).withRename(renaming(viewerRef.pane(0, 7), "seventh", "", "Busy: try again"));
  lines = hostText(draw(focused, many, three_workspaces)).split("\n");
  expect(lines[28].slice(5, 12)).toBe("seventh");
  expect(lines[27].startsWith("│ Busy: try again")).toBe(true);
  expect(lines[29].slice(0, 28)).toBe("└" + "─".repeat(26) + "┘");
});

test("a name longer than the field shows its tail, and the caret follows it", () => {
  const entries = agents(3);
  const view = View.init(100, 30, true, 0, entries.length).withWorkspaces(3, 0).withEntries(entries);
  const long = "a very long workspace name indeed";
  const renamed = view.withRename(renaming(viewerRef.workspace(1, 2), long));
  const lines = hostText(draw(renamed, entries, three_workspaces)).split("\n");
  expect(lines[5].slice(2, 21)).toBe("kspace name indeed ");
  const caret = (v: View) => {
    const w = new Writer();
    v.renameCursor(w, three_workspaces);
    return w.buffered();
  };
  expect(caret(renamed)).toBe("\x1b[0m\x1b[6;21H\x1b[?25h");
  expect(caret(view.withRename(renaming(viewerRef.workspace(1, 1), "ws")))).toBe("\x1b[0m\x1b[3;5H\x1b[?25h");
  expect(caret(view.withRename(renaming(viewerRef.workspace(1, 1), "", "folder")))).toBe("\x1b[0m\x1b[3;3H\x1b[?25h");
  expect(caret(view.withRename(renaming(viewerRef.pane(0, 1), "abc")))).toBe("\x1b[0m\x1b[17;9H\x1b[?25h");
  // The caret sits where the field's text has it, not at its end.
  const inside = renaming(viewerRef.pane(0, 1), "abc");
  inside.field.position(1);
  expect(caret(view.withRename(inside))).toBe("\x1b[0m\x1b[17;7H\x1b[?25h");
  expect(caret(view)).toBe("");
  expect(caret(view.withRename(renaming(viewerRef.pane(0, 9), "lost")))).toBe("");
  const scrolled = View.init(100, 30, true, 3, 20).withWorkspaces(3, 0).withEntries(agents(20));
  expect(caret(scrolled.withRename(renaming(viewerRef.pane(0, 1), "gone")))).toBe("");
});

test("a compact row's rename message stays over the agent below it", () => {
  const entries = [
    entry({ target: viewerRef.pane(0, 1), name: "release notes", provider: "claude", compact: true }),
    entry({ target: viewerRef.pane(0, 2), name: "api refactor", provider: "codex", compact: true }),
  ];
  const view = View.init(100, 30, true, 0, entries.length, 12, 0, true)
    .withEntries(entries)
    .withRename(renaming(viewerRef.pane(0, 1), "notes", "", "Names are 64 characters at most"));
  const top = view.middle() + 2;
  const lines = hostText(draw(view, entries, [])).split("\n");
  expect(lines[top + 1]).toContain("Names are 64");
  expect(lines[top + 1]).not.toContain("api refactor");
});

test("compact workspace preview moves a workspace with its agents and preserves machine headers", () => {
  const ws = (m: number, id: number, name: string) =>
    entry({
      target: { group: viewerRef.workspace(m, id) },
      name,
      compact: true,
      group: { agents: 0, working: 0, attention: 0, folded: false, current: false },
    });
  const agent = (m: number, id: number, name: string) =>
    entry({ target: viewerRef.pane(m, id), name, provider: "claude", compact: true });
  const machine = (name: string, gap = false) =>
    entry({
      target: { machine: name },
      name,
      compact: true,
      group: { agents: 0, working: 0, attention: 0, folded: false, current: false, gap },
    });

  // Single machine: dragging ws1 past ws2 brings its agents along.
  const single = [ws(0, 1, "ws1"), agent(0, 1, "a1"), agent(0, 2, "a2"), ws(0, 2, "ws2"), agent(0, 3, "a3")];
  expect(new Preview(0, 1).applyCompact(single).map(e => e.name)).toEqual(["ws2", "a3", "ws1", "a1", "a2"]);

  // Multi-machine: moving a workspace across machines keeps machine headers accurate.
  const multi = [
    machine("orion"),
    ws(0, 1, "a"),
    agent(0, 1, "a1"),
    ws(0, 2, "b"),
    machine("work", true),
    ws(1, 1, "c"),
    agent(1, 2, "c1"),
  ];
  const moved = new Preview(0, 2).applyCompact(multi);
  expect(moved.map(e => e.name)).toEqual(["orion", "b", "work", "c", "c1", "orion", "a", "a1"]);
  expect(moved.filter(e => typeof e.target === "object" && "machine" in e.target).map(e => e.group.gap)).toEqual([
    false,
    true,
    true,
  ]);
});

test("compact top-band focus box shares the band rule, search hint renders once, and flat split preserves rails", () => {
  const ws = viewerRef.workspace(0, 1);
  const entries = [
    entry({
      target: { group: ws },
      name: "repo",
      compact: true,
      group: { agents: 4, working: 0, attention: 0, folded: false, current: true },
    }),
    entry({ target: viewerRef.pane(0, 1), name: "a1", provider: "claude", compact: true }),
    entry({ target: viewerRef.pane(0, 2), name: "a2", provider: "claude", compact: true }),
    entry({ target: viewerRef.pane(0, 3), name: "a3", provider: "claude", compact: true }),
    entry({ target: viewerRef.pane(0, 4), name: "a4", provider: "claude", compact: true }),
  ];
  const base = View.init(140, 30, true, 0, entries.length, null, 10, true)
    .withEntries(entries)
    .withColumns({ left: [0, 1, 2], right: [3, 4], right_offset: 0, right_push: null });

  // Focus box bottom sits on the band rule (row 9 = band - 1) without losing a list row.
  const focused = base.clone();
  focused.focus = "agents";
  expect(focused.column().box()?.bottom).toBe(focused.rows);
  expect(focused.column().listEnd()).toBe(focused.rows);

  // Two-column flat split keeps rails in column 1 and does not draw a closing ╰ on column 0's a2.
  const lines = hostText(draw(base, entries, [workspaceEntry({ id: ws, name: "repo", cwd: "/repo", active: true })]))
    .split("\n")
    .slice(0, 10);
  const a2Line = lines.find(line => line.includes("a2"))!;
  const a3Line = lines.find(line => line.includes("a3"))!;
  const a4Line = lines.find(line => line.includes("a4"))!;
  expect(a2Line.slice(0, 70)).toContain("├");
  expect(a2Line.slice(0, 70)).not.toContain("╰");
  expect(a3Line.slice(68)).toContain("├");
  expect(a4Line.slice(68)).toContain("╰");

  // Search hint renders once on the bottom row and the divider stops above it.
  const searching = base.withSearch({ text: "a", cursor: 1, selection: null });
  const searchLines = hostText(draw(searching, entries, []))
    .split("\n")
    .slice(0, 10);
  const hintRow = searchLines[searching.rows - 1];
  expect(hintRow.match(/Esc back/g)?.length).toBe(1);
  expect(hintRow).not.toContain("│");
});

test("compact machineHeaderAt and machineDiagnosticAt hit compact machine headers across columns", () => {
  const entries = [
    entry({
      target: { machine: "remote" },
      name: "remote",
      compact: true,
      group: {
        agents: 0,
        working: 0,
        attention: 0,
        folded: false,
        current: false,
        link: {
          quality: null,
          status: { label: "disconnected", color: "hot", seconds: null, diagnostic: true },
        },
      },
    }),
    entry({
      target: { group: viewerRef.workspace(1, 1) },
      name: "ws",
      compact: true,
      group: { agents: 0, working: 0, attention: 0, folded: false, current: false },
    }),
  ];
  const view = View.init(100, 30, true, 0, entries.length, null, 0, true).withEntries(entries);
  const hit = machineHeaderAt(view, 4, 4);
  expect(hit?.machine).toBe("remote");
  expect(hit?.rect.y).toBe(4);
  expect(machineDiagnosticAt(view, [], view.width - 4, 4)).toBe(true);
  expect(machineDiagnosticAt(view, [], 4, 4)).toBe(false);
});

test("Kitty brand_marks and signal_marks skip clipped and heavily faded rows", () => {
  const ws = viewerRef.workspace(0, 1);
  const entries = [
    entry({
      target: { machine: "remote" },
      name: "remote",
      compact: true,
      group: {
        agents: 0,
        working: 0,
        attention: 0,
        folded: false,
        current: false,
        link: { quality: 4, status: null },
      },
    }),
    entry({ target: { group: ws }, name: "repo", compact: true }),
    entry({
      target: viewerRef.pane(0, 1),
      name: "fading",
      provider: "claude",
      compact: true,
      exit: { progress: 0.8, frame_ms: 1 },
    }),
    entry({ target: viewerRef.pane(0, 2), name: "visible", provider: "claude", compact: true }),
    entry({ target: viewerRef.pane(0, 3), name: "extra1", provider: "claude", compact: true }),
    entry({ target: viewerRef.pane(0, 4), name: "extra2", provider: "claude", compact: true }),
    entry({ target: viewerRef.pane(0, 5), name: "extra3", provider: "claude", compact: true }),
    entry({ target: viewerRef.pane(0, 6), name: "extra4", provider: "claude", compact: true }),
    entry({ target: viewerRef.pane(0, 7), name: "extra5", provider: "claude", compact: true }),
  ];
  const view = View.init(100, 13, true, 0, entries.length, null, 0, true).withEntries(entries);
  const brands: number[] = [];
  const signals: number[] = [];
  view.brand_marks = (_brand, _col, row) => brands.push(row);
  view.signal_marks = (_quality, _col, row) => signals.push(row);
  draw(view, entries, []);
  const end = view.lists().drawEnd(view.lists().badge("below"));
  expect(brands.every(row => row < end)).toBe(true);
  // Row 7 is the fading agent (exit.progress = 0.8 > 0.5) and must not place a full-opacity brand mark.
  expect(brands).not.toContain(7);
  expect(signals).toEqual([4]);
});

test("applyCompact assigns distinct machine run targets when a drag interleaves machines", () => {
  const entries = [
    entry({ target: { machine: "local" }, name: "local", compact: true }),
    entry({ target: { group: viewerRef.workspace(0, 1) }, name: "l1", compact: true }),
    entry({ target: { group: viewerRef.workspace(0, 2) }, name: "l2", compact: true }),
    entry({ target: { machine: "work" }, name: "work", compact: true }),
    entry({ target: { group: viewerRef.workspace(1, 1) }, name: "w1", compact: true }),
  ];
  const preview = new Preview(2, 1).applyCompact(entries);
  const machines = preview.filter(e => isMachine(e.target));
  expect(machines.map(e => e.target)).toEqual([
    { machine: "local" },
    { machine: "work" },
    { machine: "local", run: 1 },
  ]);
  expect(new Set(machines.map(e => targetKey(e.target))).size).toBe(3);
});

/** Workspaces with a selected one, a port, readings, tools and unread; `fields` adds to each. */
function tintWorkspaces(n: number, fields: (i: number) => Partial<WorkspaceEntry> = () => ({})): WorkspaceEntry[] {
  const endpoints = [endpoint({ label: "web", scheme: "http", http_status: 200 })];
  return Array.from({ length: n }, (_, i) =>
    workspaceEntry({
      id: viewerRef.workspace(0, i + 1),
      name: `ws${i + 1}`,
      cwd: "/tmp",
      active: i === 1,
      resources: work({ id: i + 1, known: true, cpu: 12 + i, memory: 2n ** 30n, read: 0n, written: 0n }),
      stats: { tools: 3 + i, input: 0, output: 0, tokens_known: false },
      unread: i === 3 ? 2 : 0,
      ports:
        i === 2
          ? {
              processes_available: true,
              ports_available: true,
              workspaces: [{ id: viewerRef.workspace(0, i + 1), endpoints }],
            }
          : { workspaces: [] },
      ...fields(i),
    }),
  );
}
/** A workspace list as the view gets it: the cards, their machine headers,
 * which machines are folded and the combined section's length. */
type TintSet = { workspaces: WorkspaceEntry[]; machines: string[]; section: number | null };
/** The lists the tints must leave alone at 0: auto-order off; one machine
 * with active and stale cards, one fading; the combined section; and two
 * machine blocks with combine off, one of them offline. With auto-order on,
 * the active cards are in its active group, as the controller marks them. */
function tintSets(): [string, TintSet][] {
  const stale = [0, 0, 2, 5],
    combined = ["", "", "home", "lab"],
    blocks = ["home", "home", "lab", "lab"];
  return [
    ["auto-order off", { workspaces: tintWorkspaces(6), machines: [], section: null }],
    [
      "stale",
      {
        workspaces: tintWorkspaces(4, i => ({
          stale_step: stale[i],
          active_group: stale[i] === 0,
          fade: i === 3 ? 0.4 : null,
        })),
        machines: [],
        section: null,
      },
    ],
    [
      "combined",
      {
        workspaces: tintWorkspaces(4, i => ({
          stale_step: [0, 0, 1, 3][i],
          active_group: i < 2,
          section: i < 2,
          tag: i < 2 ? ["home", "lab"][i] : "",
          machine: combined[i] || ["home", "lab"][i],
        })),
        machines: combined,
        section: 2,
      },
    ],
    [
      "two machines",
      {
        workspaces: tintWorkspaces(4, i => ({
          stale_step: [0, 2, 0, 4][i],
          active_group: [0, 2, 0, 4][i] === 0,
          machine: blocks[i],
          unavailable: blocks[i] === "lab" ? "Offline" : "",
        })),
        machines: blocks,
        section: null,
      },
    ],
  ];
}
/** Panes no other test animates: corgi slots are shared and randomly seeded. */
const tint_agents = (["working", "blocked", "done", "idle"] as const).map((state, i) =>
  entry({ target: viewerRef.pane(0, 9101 + i), name: `agent${i + 1}`, provider: "claude", state }),
);
/** The sidebar in each layout the tints must leave alone at 0. Decorative
 * corgis are off so the agent rows draw the same in any test order. */
function tintLayouts(set: TintSet): [string, View][] {
  const n = set.workspaces.length,
    folded = set.machines.map(() => false),
    listed = (v: View) => v.withWorkspaces(n, 0, set.machines, folded, set.section);
  const base = () => {
    const v = listed(View.init(100, 30, true, 0, 0)).withEntries(tint_agents);
    v.corgi_intensity = 0;
    return v;
  };
  const split = base(),
    focused = base(),
    drawer = base(),
    agents = base();
  focused.focus = "workspaces";
  drawer.drawer = "workspaces";
  drawer.focus = "workspaces";
  agents.drawer = "agents";
  return [
    ["split", split],
    ["focused", focused],
    ["workspaces drawer", listed(drawer)],
    ["agents drawer", agents],
    ["lists", split.lists()],
  ];
}
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

test("unset workspace tints draw today's sidebar in every layout", () => {
  // Recorded from the sidebar before the tints existed (d668bb5a), the
  // combined ones since a selected card's machine tag takes muted.
  const expected: Record<string, string> = {
    "auto-order off, split": "b4ce45e9a23fcf0e2e1feb3632e505ea748c9886bc8885c4691acaa9b7358192",
    "auto-order off, focused": "07ca43be11d52c4aaba5c04b16eb5531db595f92d828e25599c4c59306b02643",
    "auto-order off, workspaces drawer": "dc5c9a1e0aebe7a1ab741719f4795cdc4a6867967dc91259a550daf4c44d5f34",
    "auto-order off, agents drawer": "1f41953defdefe7a665de145896653d07b5863674388ebee915e1715366c688a",
    "auto-order off, lists": "2209c57bf106b1e3340c977841f219dbe3d2449087dc83031bf326b702734bbf",
    "stale, split": "8016ab28c68c875d8ca17be1aa7d4f6821fd9367d1847fccb08f9c91cc0f60f7",
    "stale, focused": "4ddc0a8896168434035fb8365d506687f05659132e5a2120845afb2440a464b8",
    "stale, workspaces drawer": "afa761cb9062e7f3ad4c0285ac5e4283c91af92e3a29cd820f4f6d98c821ae49",
    "stale, agents drawer": "1f41953defdefe7a665de145896653d07b5863674388ebee915e1715366c688a",
    "stale, lists": "7666f2c97273616450fdb9a4eb48260a1a1351a6a35cdda01c2b84fdcfcd8eda",
    "combined, split": "2c9e043275cfa6a8ae3a687dc87e2d4068da4192ed426140c3194824bab7452d",
    "combined, focused": "f1d16554e2e309225cf0a5a5d83201b2a389a36ce4eb9c3ad9b15f2c021999d9",
    "combined, workspaces drawer": "e9ec5e254a282122326bf3923a317a0ee0c51388a03dd6ed5083767af9ed72ff",
    "combined, agents drawer": "1f41953defdefe7a665de145896653d07b5863674388ebee915e1715366c688a",
    "combined, lists": "b3570911d776d44ef3d26d00e29598784814b61e6a7facfcdffbdfe0d1819ab3",
    "two machines, split": "071a31d8566c3cafb2084a14eaed90c373db6bc9b6c2793fcab5e8a6ed3920eb",
    "two machines, focused": "d213f4a6b1c36ea738de78f6801a7895e747ac22657974d13c332fda24f6451f",
    "two machines, workspaces drawer": "767daa2dd0ca2e4474e3bd9023501d1702c26b52b308ff8b8234cd2a65817253",
    "two machines, agents drawer": "1f41953defdefe7a665de145896653d07b5863674388ebee915e1715366c688a",
    "two machines, lists": "1d48f73c07cad76230689513ccd4e8d63d33436501f596ee1d992c296c285c98",
  };
  const recorded: Record<string, string> = {};
  for (const [set_name, set] of tintSets())
    for (const [name, view] of tintLayouts(set)) {
      expect(view.workspace_tint).toBe(0);
      expect(view.workspace_active_tint).toBe(0);
      expect(view.workspace_hover).toBeNull();
      const out = draw(view, tint_agents, set.workspaces, 1_000_000);
      expect(draw(view, tint_agents, set.workspaces, 1_000_000)).toBe(out);
      recorded[`${set_name}, ${name}`] = sha(out);
      if (name !== "split") continue;
      // Each set draws what it stands for.
      const text = hostText(out);
      expect(count(out, dashed_underline), set_name).toBe(set_name === "auto-order off" ? 0 : 1);
      expect(text.includes("active 2"), set_name).toBe(set_name === "combined");
      expect(text.includes("lab"), set_name).toBe(set_name === "combined" || set_name === "two machines");
    }
  expect(recorded).toEqual(expected);
});

/** Each cell's background after `bytes`: "bg" for the terminal's default,
 * else the truecolor value as `r;g;b`. Only CUP, SGR and OSC 8 are expected. */
function backgrounds(bytes: string, cols = 100, rows = 30): string[][] {
  const grid = Array.from({ length: rows }, () => Array<string>(cols).fill("bg"));
  let x = 0,
    y = 0,
    background = "bg";
  for (let i = 0; i < bytes.length;) {
    if (bytes.startsWith("\x1b]", i)) {
      const end = bytes.indexOf("\x1b\\", i);
      i = end < 0 ? bytes.length : end + 2;
      continue;
    }
    if (bytes.startsWith("\x1b[", i)) {
      let end = i + 2;
      while (end < bytes.length && (bytes.charCodeAt(end) < 0x40 || bytes.charCodeAt(end) > 0x7e)) end++;
      const params = bytes.slice(i + 2, end);
      if (bytes[end] === "H") {
        const [row, column] = params.split(";").map(Number);
        y = row - 1;
        x = column - 1;
      } else if (bytes[end] === "m") {
        const fields = params.split(";");
        for (let f = 0; f < fields.length; f++) {
          const field = fields[f];
          if (field === "" || field === "0" || field === "49") background = "bg";
          else if (field === "38") f += fields[f + 1] === "5" ? 2 : 4;
          else if (field === "48") {
            background = fields.slice(f + 2, f + 5).join(";");
            f += 4;
          }
        }
      }
      i = end + 1;
      continue;
    }
    const ch = String.fromCodePoint(bytes.codePointAt(i)!);
    const width = displayWidth(ch);
    for (let n = 0; n < width; n++) if (y >= 0 && y < rows && x + n >= 0 && x + n < cols) grid[y][x + n] = background;
    x += width;
    i += ch.length;
  }
  return grid;
}
const rgbKey = (rgb: palette.Rgb) => rgb.join(";");
/** `workspaces` as one list on this machine, auto-order off. */
const plainSet = (workspaces: WorkspaceEntry[]): TintSet => ({ workspaces, machines: [], section: null });

test("a workspace tint fills the workspace section and nothing else", () => {
  const tinted = rgbKey(workspaceTint.sectionBackground(100)!),
    selected = rgbKey(colors.selected),
    surface = rgbKey(colors.surface);
  const tint = (view: View) => {
    const v = view.clone();
    v.workspace_tint = 100;
    return v;
  };
  /** Rows `rows` of columns `from` to `to` take the tint, but for the active
   * workspace's rows and the `[ + ]` button. */
  const expectTinted = (
    grid: string[][],
    rows: number[],
    from: number,
    to: number,
    active: number[],
    where: string,
  ) => {
    let button = 0;
    for (const y of rows)
      for (let x = from; x <= to; x++) {
        const cell = grid[y][x];
        if (active.includes(y)) expect(cell, `${where} ${x},${y}`).toBe(selected);
        else if (y === 0 && cell === surface) button += 1;
        else expect(cell, `${where} ${x},${y}`).toBe(tinted);
      }
    expect(button, where).toBe(5);
  };
  const expectPlain = (grid: string[][], cells: [number, number][], where: string) => {
    for (const [x, y] of cells) expect(grid[y][x], `${where} ${x},${y}`).not.toBe(tinted);
  };
  const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const column = (x: number, rows: number[]) => rows.map(y => [x, y] as [number, number]);
  const rows = (ys: number[], xs: number[]) => ys.flatMap(y => xs.map(x => [x, y] as [number, number]));
  // Fewer workspaces than fit, so empty rows sit between the last and the rule.
  const few = tintWorkspaces(3),
    many = tintWorkspaces(6);
  const [[, split], [, focused], [, drawer], [, agents], [, lists]] = tintLayouts(plainSet(few));
  const view = tint(split);
  expect(view.middle()).toBe(14);
  let out = draw(view, tint_agents, few, 1_000_000),
    grid = backgrounds(out);
  // Rows 0 to 12, columns 1 to 26: the margin is column 0 and the border 27.
  expectTinted(grid, range(0, 12), 1, 26, [5, 6, 7], "split");
  expectPlain(grid, [...column(0, range(0, 29)), ...column(27, range(0, 29))], "split edges");
  // The rule, the agents header, the New row and the agents keep their background.
  expectPlain(grid, rows(range(13, 29), range(0, 27)), "split agents");
  // Glyphs and their colors stay as untinted.
  expect(hostText(out)).toBe(hostText(draw(split, tint_agents, few, 1_000_000)));
  // The workspace scrollbar in the border column keeps its background too.
  const scrolled = tint(View.init(100, 30, true, 0, 0).withWorkspaces(many.length, 0).withEntries(tint_agents));
  expect(scrolled.workspaceThumb()).not.toBeNull();
  grid = backgrounds(draw(scrolled, tint_agents, many, 1_000_000));
  expectTinted(grid, range(0, 12), 1, 26, [5, 6, 7], "scrolled");
  expectPlain(grid, column(27, range(0, 29)), "scrollbar");
  // The lists' own view, unframed: its columns start at 0.
  grid = backgrounds(draw(tint(lists), tint_agents, few, 1_000_000));
  expectTinted(grid, range(0, 12), 0, 25, [5, 6, 7], "lists");
  expectPlain(grid, [...column(26, range(0, 29)), ...rows(range(13, 29), range(0, 26))], "lists agents");
  // The focus box's top edge sits on the tint, in the outline's color; its
  // left edge in the margin and the border keep theirs.
  out = draw(tint(focused), tint_agents, few, 1_000_000);
  grid = backgrounds(out);
  expectTinted(grid, range(0, 12), 1, 26, [5, 6, 7], "focused");
  expectPlain(grid, [...column(0, range(0, 29)), ...column(27, range(0, 29)), ...rows([13], range(0, 27))], "box");
  expect(has(out, bgRgb(workspaceTint.sectionBackground(100)!) + fgRgb(palette.outline) + "─")).toBe(true);
  // The workspaces drawer tints its whole list, box edges included.
  out = draw(tint(drawer), tint_agents, few, 1_000_000);
  grid = backgrounds(out);
  expectTinted(grid, range(0, 29), 1, 26, [5, 6, 7], "drawer");
  expectPlain(grid, [...column(0, range(0, 29)), ...column(27, range(0, 29))], "drawer edges");
  // The agents drawer shows no workspaces, so no tint.
  out = draw(tint(agents), tint_agents, few, 1_000_000);
  expect(has(out, bgRgb(workspaceTint.sectionBackground(100)!))).toBe(false);
});

test("a hovered workspace sits halfway between its section and the selected tint", () => {
  const few = tintWorkspaces(3);
  const view = (tint: number, hover: number | null, offset = 0, workspaces = few) => {
    const v = View.init(100, 30, true, 0, 0).withWorkspaces(workspaces.length, offset).withEntries(tint_agents);
    v.corgi_intensity = 0;
    v.workspace_tint = tint;
    v.workspace_hover = hover;
    return v;
  };
  const rowsOf = (grid: string[][], ys: number[]) => ys.flatMap(y => grid[y].slice(1, 27));
  const selected = rgbKey(colors.selected);
  for (const tint of [0, 100]) {
    const section = workspaceTint.sectionBackground(tint) ?? colors.bg,
      hover = rgbKey(mix(section, colors.selected, 50));
    // Off, it takes the agent rows' hover.
    if (tint === 0) expect(hover).toBe(rgbKey(hover_rgb));
    // Name, status and readings rows, across the list.
    let grid = backgrounds(draw(view(tint, 0), tint_agents, few, 1_000_000));
    expect(new Set(rowsOf(grid, [2, 3, 4])), `tint ${tint}`).toEqual(new Set([hover]));
    expect(rowsOf(grid, [8, 9, 10]).includes(hover), `tint ${tint}`).toBe(false);
    // The margin and the border keep theirs.
    for (const y of [2, 3, 4]) {
      expect(grid[y][0]).not.toBe(hover);
      expect(grid[y][27]).not.toBe(hover);
    }
    // The active workspace stays selected under the pointer.
    grid = backgrounds(draw(view(tint, 1), tint_agents, few, 1_000_000));
    expect(new Set(rowsOf(grid, [5, 6, 7]))).toEqual(new Set([selected]));
    expect(has(draw(view(tint, 1), tint_agents, few, 1_000_000), bgRgb(mix(section, colors.selected, 50)))).toBe(false);
    // So does a dragged one.
    const dragged = view(tint, 0);
    dragged.dragged_workspace = 0;
    const out = draw(dragged, tint_agents, few, 1_000_000);
    grid = backgrounds(out);
    expect(new Set(rowsOf(grid, [2, 3, 4]))).toEqual(new Set([selected]));
    expect(has(out, ghost_bar)).toBe(true);
  }
  // A reading under the pointer keeps its own highlight on the hovered row.
  const reading = view(100, 0);
  reading.resource_hover = few[0].id;
  const grid = backgrounds(draw(reading, tint_agents, few, 1_000_000));
  const hover = rgbKey(mix(workspaceTint.sectionBackground(100)!, colors.selected, 50));
  expect(grid[4].slice(1, 27)).toContain(rgbKey(colors.selected));
  expect(grid[4].slice(1, 27)).toContain(hover);
  expect(new Set(rowsOf(grid, [2, 3]))).toEqual(new Set([hover]));
  // On a tinted section, readings lift from faint to muted to keep their
  // contrast, hovered or not; off, they stay faint. At this width the
  // readings take one-letter labels, and every CPU reads 12% to 14%.
  const cpu = "C 1";
  const plain = draw(view(100, null), tint_agents, few, 1_000_000),
    hovered = draw(view(100, 0), tint_agents, few, 1_000_000),
    untinted = draw(view(0, null), tint_agents, few, 1_000_000);
  expect(count(plain, fg("faint") + cpu)).toBe(0);
  expect(count(hovered, fg("faint") + cpu)).toBe(0);
  expect(count(plain, fg("muted") + cpu)).toBe(few.length);
  expect(count(hovered, fg("muted") + cpu)).toBe(few.length);
  expect(count(untinted, fg("faint") + cpu)).toBe(count(untinted, cpu) - count(untinted, fg("muted") + cpu));
  expect(count(untinted, fg("faint") + cpu)).toBeGreaterThan(0);
  // Scrolled, the hover is by index in the whole list.
  const many = tintWorkspaces(6);
  const scrolled = view(0, 3, 2, many);
  expect(scrolled.workspace_offset).toBe(2);
  const off = rgbKey(hover_rgb);
  const at = backgrounds(draw(scrolled, tint_agents, many, 1_000_000));
  expect(new Set(rowsOf(at, [5, 6, 7]))).toEqual(new Set([off]));
  expect(rowsOf(at, [2, 3, 4]).includes(off)).toBe(false);
});

test("the pointer names the workspace whose rows it is on", () => {
  const view = View.init(100, 30, true, 0, 0).withWorkspaces(6, 2);
  // Framed: the lists start a column in; each workspace takes three rows from row 2.
  expect(workspaceIndexAt(view, 5, 2)).toBe(2);
  expect(workspaceIndexAt(view, 5, 4)).toBe(2);
  expect(workspaceIndexAt(view, 5, 5)).toBe(3);
  expect(workspaceIndexAt(view, 5, 0)).toBeNull();
  expect(workspaceIndexAt(view, 5, 1)).toBeNull();
  expect(workspaceIndexAt(view, 5, 13)).toBeNull();
  expect(workspaceIndexAt(view, 5, 20)).toBeNull();
  expect(workspaceIndexAt(view, 27, 5)).toBeNull();
});

test("stale names fade on the section tint, ordered, down to faint halfway into it", () => {
  const steps = [0, 1, 2, 3, 4, 5];
  const rows = steps.map(step =>
    workspaceEntry({
      id: viewerRef.workspace(1, step + 1),
      name: `n${step}`,
      cwd: "/tmp",
      active: false,
      stale_step: step,
    }),
  );
  const view = View.init(100, 60, true, 0, 0).withWorkspaces(rows.length, 0);
  view.workspace_tint = 100;
  const out = draw(view, [], rows),
    look = workspaceTint.look(100, 0).section,
    ground = look.ground,
    rgb = (sgr: string) =>
      sgr
        .match(/38;2;(\d+);(\d+);(\d+)m$/)!
        .slice(1)
        .map(Number) as Rgb;
  expect(ground).toEqual(workspaceTint.sectionBackground(100)!);
  expect(has(out, look.panel + "n0")).toBe(true);
  for (let step = 1; step <= 5; step++) {
    expect(has(out, look.stale_names[step - 1] + `n${step}`)).toBe(true);
    // Never a plain hole in the tint.
    expect(look.stale_names[step - 1]).toContain(bgRgb(ground));
  }
  const distances = look.stale_names.map(style => workspaceTint.dist(rgb(style), ground));
  for (let i = 1; i < distances.length; i++) expect(distances[i]).toBeLessThan(distances[i - 1]);
  expect(rgb(look.stale_names[4])).toEqual(mix(colors.faint, ground, 50));
});

test("a fading or dimmed card on the tint blends toward the tint, not the plain background", () => {
  const faded = (sgr: string, text: string, progress: number, ground: Rgb) => {
    const w = new Writer();
    writeExit(w, sgr + text, progress, ground);
    return w.s;
  };
  const view = View.init(100, 30, true, 0, 0).withWorkspaces(1, 0),
    busy = workspaceEntry({ id: viewerRef.workspace(1, 1), name: "busy", cwd: "/tmp", active: false, working: 1 });
  view.workspace_tint = 100;
  const look = workspaceTint.look(100, 0).section;
  let out = draw(view, [], [{ ...busy, fade: 0.5 }]);
  expect(has(out, faded(look.panel, "busy", 0.5, look.ground))).toBe(true);
  expect(has(out, faded(look.panel, "busy", 0.5, colors.bg))).toBe(false);
  // A token still names the ground it fades into.
  expect(faded(panel, "busy", 0.5, colors.bg)).toBe(
    (() => {
      const w = new Writer();
      writeExit(w, panel + "busy", 0.5);
      return w.s;
    })(),
  );
  // A disconnected machine's card dims by half toward the tint.
  out = draw(view, [], [{ ...busy, unavailable: "Offline" }]);
  expect(has(out, faded(look.panel, "busy", 0.5, look.ground))).toBe(true);
});

/** Cards whose auto-order fade is `steps`, the active ones (step 0) in the band. */
const bandCards = (steps: number[], fields: (i: number) => Partial<WorkspaceEntry> = () => ({})) =>
  tintWorkspaces(steps.length, i => ({ stale_step: steps[i], active_group: steps[i] === 0, ...fields(i) }));
/** A framed sidebar with both tints set, and `machines` and `combined` as `withWorkspaces` takes them. */
function bandView(
  workspaces: WorkspaceEntry[],
  section: number,
  active: number,
  machines: string[] = [],
  combined: number | null = null,
  rows = 40,
  offset = 0,
): View {
  const v = View.init(100, rows, true, 0, 0)
    .withWorkspaces(
      workspaces.length,
      offset,
      machines,
      machines.map(() => false),
      combined,
    )
    .withEntries(tint_agents);
  v.corgi_intensity = 0;
  v.workspace_tint = section;
  v.workspace_active_tint = active;
  return v;
}
/** The backgrounds of rows `ys` across the lists' columns, framed. */
const across = (grid: string[][], ys: number[]) => new Set(ys.flatMap(y => grid[y].slice(1, 27)));
const cardRows = (v: View, i: number) => [0, 1, 2].map(row => v.workspaceY(i) + row);

test("the active workspaces sit on a band of their own; stale cards, headers and empty rows do not", () => {
  for (const section of [0, 50]) {
    const band = rgbKey(workspaceTint.activeBackground(section, 100)!),
      ground = rgbKey(workspaceTint.sectionBackground(section) ?? colors.bg),
      selected = rgbKey(colors.selected);
    expect(band).not.toBe(ground);
    // The selected card is stale, so the band ends at the second card's dashed divider.
    const cards = bandCards([0, 0, 2, 4], i => ({ active: i === 3 })),
      view = bandView(cards, section, 100),
      out = draw(view, tint_agents, cards, 1_000_000),
      grid = backgrounds(out, 100, 40);
    expect(count(out, dashed_underline)).toBe(1);
    expect(rowOf(out, dashed_underline)).toBe(cardRows(view, 1)[2]);
    for (const i of [0, 1])
      expect(across(grid, cardRows(view, i)), `section ${section} card ${i}`).toEqual(new Set([band]));
    expect(across(grid, cardRows(view, 2))).toEqual(new Set([ground]));
    expect(across(grid, cardRows(view, 3))).toEqual(new Set([selected]));
    // The title row and the empty rows down to the rule keep the section's.
    const empty = Array.from(
      { length: view.middle() - 2 - cardRows(view, 3)[2] },
      (_, n) => cardRows(view, 3)[2] + 1 + n,
    );
    expect(empty.length).toBeGreaterThan(0);
    expect(across(grid, empty)).toEqual(new Set([ground]));
    expect(grid[0].slice(1, 27)).toContain(ground);
    expect(grid[0].slice(1, 27)).not.toContain(band);
    // The margin, the border and the agents keep theirs.
    for (let y = 0; y < 40; y++) for (const x of [0, 27]) expect(grid[y][x]).not.toBe(band);
    expect(
      across(
        grid,
        Array.from({ length: 40 - view.middle() }, (_, n) => view.middle() + n),
      ).has(band),
    ).toBe(false);
    // On the band, dim readings and the unread separator lift to muted.
    const unread = bandCards([0, 2], () => ({ unread: 2, working: 1, active: false })),
      lifted = draw(bandView(unread, section, 100), tint_agents, unread, 1_000_000);
    expect(count(lifted, "\x1b[22m" + fg("muted") + " · ")).toBe(section > 0 ? 2 : 1);
    expect(count(lifted, "\x1b[22m" + fg("faint") + " · ")).toBe(section > 0 ? 0 : 1);
    expect(count(lifted, fg("muted") + "C 1")).toBe(section > 0 ? 2 : 1);
  }
});

test("on the band, the selected and dragged cards keep their tint and a hovered one sits halfway to it", () => {
  const cards = bandCards([0, 0, 0, 3]),
    band = workspaceTint.activeBackground(100, 100)!,
    view = (fields: Partial<View>) => Object.assign(bandView(cards, 100, 100), fields),
    grid = (v: View) => backgrounds(draw(v, tint_agents, cards, 1_000_000), 100, 40);
  // Card 1 is selected.
  expect(across(grid(view({})), cardRows(view({}), 1))).toEqual(new Set([rgbKey(colors.selected)]));
  const hovered = view({ workspace_hover: 0 });
  expect(across(grid(hovered), cardRows(hovered, 0))).toEqual(new Set([rgbKey(mix(band, colors.selected, 50))]));
  expect(across(grid(hovered), cardRows(hovered, 2))).toEqual(new Set([rgbKey(band)]));
  const dragged = view({ dragged_workspace: 2 });
  const out = draw(dragged, tint_agents, cards, 1_000_000);
  expect(across(backgrounds(out, 100, 40), cardRows(dragged, 2))).toEqual(new Set([rgbKey(colors.selected)]));
  expect(has(out, ghost_bar)).toBe(true);
  // A fading card on the band blends toward the band.
  const area = workspaceTint.look(100, 100).active!,
    fading = cards.map((ws, i) => (i === 0 ? { ...ws, fade: 0.5 } : ws)),
    faded = (ground: Rgb) => {
      const w = new Writer();
      writeExit(w, area.panel + "ws1", 0.5, ground);
      return w.s;
    },
    drawn = draw(view({}), tint_agents, fading, 1_000_000);
  expect(has(drawn, faded(area.ground))).toBe(true);
  expect(has(drawn, faded(workspaceTint.sectionBackground(100)!))).toBe(false);
});

test("the band follows auto-order's groups in every layout", () => {
  const band = rgbKey(workspaceTint.activeBackground(0, 100)!),
    plain = rgbKey(colors.bg);
  // With the section tint off, only the band is tinted.
  const only = bandCards([0, 2], i => ({ active: false }));
  let view = bandView(only, 0, 100),
    grid = backgrounds(draw(view, tint_agents, only, 1_000_000), 100, 40);
  expect(across(grid, cardRows(view, 0))).toEqual(new Set([band]));
  expect(across(grid, cardRows(view, 1))).toEqual(new Set([plain]));
  // With nothing active there is no band.
  const stale = bandCards([1, 2, 3]);
  expect(
    has(draw(bandView(stale, 0, 100), tint_agents, stale, 1_000_000), bgRgb(workspaceTint.activeBackground(0, 100)!)),
  ).toBe(false);
  // With all of them active, there's no divider: the band takes every card, the rows below keep the section's.
  const all = bandCards([0, 0, 0], i => ({ active: false }));
  view = bandView(all, 50, 100);
  grid = backgrounds(draw(view, tint_agents, all, 1_000_000), 100, 40);
  for (const i of [0, 1, 2])
    expect(across(grid, cardRows(view, i))).toEqual(new Set([rgbKey(workspaceTint.activeBackground(50, 100)!)]));
  expect(across(grid, [cardRows(view, 2)[2] + 1])).toEqual(new Set([rgbKey(workspaceTint.sectionBackground(50)!)]));
  // The combined section's heading is part of the band; the machine headers below are not.
  const combined = ["", "", "home", "lab"],
    rows = bandCards([0, 0, 1, 3], i => ({ active: false, section: i < 2, machine: combined[i] || "home" }));
  view = bandView(rows, 0, 100, combined, 2);
  grid = backgrounds(draw(view, tint_agents, rows, 1_000_000), 100, 40);
  const heading = view.workspaceY(0) - 1;
  expect(across(grid, [heading])).toEqual(new Set([band]));
  for (const i of [0, 1]) expect(across(grid, cardRows(view, i))).toEqual(new Set([band]));
  for (const i of [2, 3]) {
    expect(across(grid, [view.workspaceY(i) - 1]).has(band)).toBe(false);
    expect(across(grid, cardRows(view, i)).has(band)).toBe(false);
  }
  // An empty section's heading too.
  const blocks = ["home", "home"],
    none = bandCards([1, 2], i => ({ active: false, machine: "home" }));
  view = bandView(none, 0, 100, blocks, 0);
  grid = backgrounds(draw(view, tint_agents, none, 1_000_000), 100, 40);
  expect(across(grid, [2])).toEqual(new Set([band]));
  expect(across(grid, cardRows(view, 0)).has(band)).toBe(false);
  // With combine off, each machine's block has its own band; headers keep theirs.
  const two = ["home", "home", "lab", "lab"],
    split = bandCards([0, 2, 0, 4], i => ({ active: false, machine: two[i] }));
  view = bandView(split, 0, 100, two);
  grid = backgrounds(draw(view, tint_agents, split, 1_000_000), 100, 40);
  for (const i of [0, 2]) {
    expect(across(grid, cardRows(view, i))).toEqual(new Set([band]));
    expect(across(grid, [view.workspaceY(i) - 1]).has(band)).toBe(false);
  }
  for (const i of [1, 3]) expect(across(grid, cardRows(view, i)).has(band)).toBe(false);
  // The workspaces drawer draws the band the same way.
  const drawer = bandView(only, 0, 100);
  drawer.drawer = "workspaces";
  drawer.focus = "workspaces";
  view = drawer.withWorkspaces(only.length, 0);
  grid = backgrounds(draw(view, tint_agents, only, 1_000_000), 100, 40);
  expect(across(grid, cardRows(view, 0))).toEqual(new Set([band]));
  expect(across(grid, cardRows(view, 1)).has(band)).toBe(false);
  // Scrolled partway into the band, the visible active cards keep it.
  const many = bandCards([0, 0, 0, 0, 0, 3], i => ({ active: false }));
  view = bandView(many, 0, 100, [], null, 30, 2);
  expect(view.workspace_offset).toBe(2);
  grid = backgrounds(draw(view, tint_agents, many, 1_000_000), 100, 30);
  for (let i = 2; i < 2 + view.workspaceCapacity() && i < 5; i++)
    expect(across(grid, cardRows(view, i)), `card ${i}`).toEqual(new Set([band]));
});

test("with auto-order off, the section tint fills the whole list and no band shows, whatever the active tint", () => {
  // The controller puts no card in the band while auto-order is off.
  const cards = tintWorkspaces(3, () => ({ active: false })),
    view = bandView(cards, 50, 100),
    out = draw(view, tint_agents, cards, 1_000_000),
    grid = backgrounds(out, 100, 40),
    ground = rgbKey(workspaceTint.sectionBackground(50)!);
  for (const i of [0, 1, 2]) expect(across(grid, cardRows(view, i))).toEqual(new Set([ground]));
  expect(has(out, bgRgb(workspaceTint.activeBackground(50, 100)!))).toBe(false);
});
