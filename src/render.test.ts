import * as viewerRef from "./viewer_ref";
import { expect, test } from "bun:test";
import {
  frame,
  ui,
  tabStart,
  maxTabStart,
  revealTab,
  tabThumb,
  track_rule,
  thumb_rule,
  tabDrop,
  drawDividers,
  drawGhost,
  drawWorkspaceGhost,
  divider_focused,
  drawRestoring,
  shellUnits,
  commandLines,
  drawPrefixBar,
  untitledTab,
  tabBrand,
  sidebarView,
  type Pointer,
  type Ui,
  type Restoring,
} from "./render";
import { Model, Selection, View, Rect, type Axis } from "./layout";
import * as downloadProgress from "./download_progress";
import * as palette from "./palette";
import * as sidebar from "./sidebar";
import * as connectivityCard from "./connectivity_card";
import * as docking from "./docking";
import * as resourceTooltip from "./resource_tooltip";
import * as corgiBadge from "./corgi_badge";
import { TabMenu } from "./commands";
import { agent, type Pane } from "./mirror";
import * as hostImages from "./host_images";
import { Menu as LauncherMenu } from "./agent_launcher";
import { Menu as SetupMenu } from "./corgi_setup";
import { Writer } from "./text";
import { Dialog } from "./name_dialog";
import { Terminal } from "./pane/terminal";
import type { Prefix } from "./keymap";
import * as trickStyle from "./trick_style";
import * as markup from "./trick_markup";
import * as tricks from "./tricks";
import * as trickCard from "./trick_card";
import * as trickUi from "./trick_ui";
import * as agentRows from "./agent_rows";

function emptyView() {
  return new View(new Model(), new Selection());
}
const count = (haystack: string, needle: string) => haystack.split(needle).length - 1;
type Rows = (x: number, y: number, h: number, dimmed: boolean) => string;
/** A pane's terminal that draws `rows`, with no links. */
function stubTerminal(rows: Rows = () => "", cursor: { x: number; y: number } | null = null) {
  return {
    updateRender() {},
    hyperlinks: () => [],
    cursor: () => cursor,
    cursorStyle: () => "default",
    rows: (_id: number, x: number, y: number, _w: number, h: number, dimmed: boolean) => rows(x, y, h, dimmed),
  };
}
/** Rows that say at their corner whether they were dimmed. */
const marked: Rows = (x, y, _h, dimmed) => `\x1b[${y + 1};${x + 1}H${dimmed ? "dimmed" : "plain"}`;
/** Each row numbered, "dim" before it when dimmed. */
const numbered: Rows = (x, y, h, dimmed) =>
  Array.from({ length: h }, (_, row) => `\x1b[${y + row + 1};${x + 1}H${dimmed ? "dim" : ""}row${row}`).join("");
/** A pane at a prompt in /w/corgi, showing `terminal`. */
function stubPane(fields: Partial<Omit<Pane, "terminal">>, terminal = stubTerminal()): Pane {
  return {
    id: 1,
    label: "",
    cwd: "/w/corgi",
    command: "",
    brand: null,
    agent: agent(),
    restoring: "",
    ...fields,
    terminal,
  } as unknown as Pane;
}

test("the empty sidebar's New keycap prefers short direct bindings and falls back to the prefix", () => {
  const u = ui({ sidebar_open: true, message: "", copy_mode: false });
  u.prefs.prefix = "ctrl+a";
  expect(frame(emptyView(), [], 100, 30, u)).toContain(palette.keycap + " Ctrl+T ");
  u.prefs.keys = { new: ["Prefix+c", "Ctrl+Shift+n", "Alt+n"] };
  expect(frame(emptyView(), [], 100, 30, u)).toContain(palette.keycap + " Opt+N ");
  u.prefs.keys = { new: "Prefix+c" };
  expect(frame(emptyView(), [], 100, 30, u)).toContain(palette.keycap + " Ctrl+A c ");
});

test("machine reception shows Kitty pixels from the first frame, falls back to blocks, and yields to retry text, cards and menus", () => {
  const store = new hostImages.Store();
  const row = sidebar.workspaceEntry({
    id: viewerRef.workspace(1, 1),
    name: "project",
    cwd: "/tmp",
    active: true,
    machine: "atlas",
    link_quality: 4,
  });
  const cell = { width: 10, height: 20 };
  const u = ui({
    message: "",
    workspaces: [row],
    sidebar_open: true,
    copy_mode: false,
    cell_pixels: cell,
  });
  let pictures = store.frame(cell);
  const draw = () => frame(null, [], 120, 40, { ...u, pictures: (pictures = store.frame(cell)) });
  // The first frame places the bars; their picture goes ahead of it.
  const first = draw();
  expect(first).not.toContain("█");
  const bars = /a=p,i=\d+,/.exec(pictures.commands())![0];
  expect(store.present().send).toContain("f=32");
  draw();
  expect(pictures.commands()).toContain(bars);
  expect(store.present().send).toBe("");
  // Under a menu drawn over the frame, they keep their room but aren't placed.
  u.signal_bars_hidden = true;
  const hidden = draw();
  expect(pictures.commands()).not.toContain(bars);
  expect(hidden).not.toContain("█");
  u.signal_bars_hidden = false;
  row.connecting = true;
  row.connection_status = { label: "connecting", seconds: 4, color: "warm" };
  expect(draw()).toContain("connecting 4s");
  expect(pictures.commands()).not.toContain(bars);
  row.connecting = false;
  row.connection_status = null;
  u.connection_card = { rect: new Rect(1, 1, 70, 20), lines: [{ text: "atlas · online" }] };
  draw();
  expect(pictures.commands()).not.toContain(bars);
  // The pointer over it, with no other card open.
  u.pointer = { x: 30, y: 10 };
  expect(draw()).toContain("atlas · online");
  expect(u.connection_card.shown).toBe(true);
  u.pointer = null;
  u.connection_card = null;
  expect(frame(null, [], 120, 40, u)).toContain("█");
});

test("machine card advertises hand and text pointers and reveals the cursor while adding a port forward", () => {
  const adding = new connectivityCard.AddPort();
  adding.key(null, "3", 0);
  const rect = new Rect(30, 4, 76, 22);
  const u = ui({ message: "", copy_mode: false, sidebar_open: true });
  u.connection_card = {
    rect,
    lines: [{ text: "atlas · online", color: "strong", heading: true }],
    ports: {
      list: [],
      room: 0,
      pinned: true,
      selected: null,
      offset: 0,
      notice: "",
      adding: null,
      pointer: null,
    },
  };
  // Hovering + Forward port advertises the pointing hand.
  const headingY = rect.y + rect.h - 7;
  u.pointer = { x: rect.x + rect.w - 5, y: headingY };
  expect(frame(null, [], 120, 40, u)).toContain("\x1b]22;pointer\x1b\\");
  // Opening the inline add form shows the terminal cursor and advertises text cursor inside the input.
  u.connection_card.ports!.adding = adding;
  const barY = rect.y + rect.h - 3;
  u.pointer = { x: rect.x + 8, y: barY };
  const out = frame(null, [], 120, 40, u);
  expect(out).toContain("\x1b[?25h");
  expect(out).toContain("\x1b]22;text\x1b\\");
  // Hovering a non-interactive cell of the card emits default pointer instead of bleeding underlying shapes.
  u.pointer = { x: rect.x + 2, y: rect.y + 1 };
  expect(frame(null, [], 120, 40, u)).toContain("\x1b]22;default\x1b\\");
});

test("setup clips signal bars at its border and restores them when closed", () => {
  const store = new hostImages.Store(),
    host = Terminal.create(134, 30);
  const u = ui({
    message: "",
    copy_mode: false,
    sidebar_open: true,
    workspaces: [
      sidebar.workspaceEntry({
        id: viewerRef.workspace(1, 1),
        name: "project",
        cwd: "/tmp",
        active: true,
        machine: "atlas",
        link_quality: 4,
      }),
    ],
    cell_pixels: { width: 8, height: 16 },
  });
  const draw = () => {
    u.pictures = store.frame(u.cell_pixels!);
    frame(null, [], 134, 30, u);
    const p = store.present();
    host.feed(p.send + p.draw + p.free);
    return host.surface(1).surface.images!.filter(p => p.image.width === 16);
  };
  try {
    draw();
    const [shown] = draw();
    expect(shown.source_width).toBe(16);
    u.corgi_setup = SetupMenu.open();
    const [clipped] = draw();
    expect(clipped.x).toBe(shown.x);
    expect(clipped.source_width).toBe(8);
    u.corgi_setup = null;
    expect(draw()[0].source_width).toBe(16);
  } finally {
    host.destroy();
  }
});

test("machine headers highlight only the hovered band and clear under overlays", () => {
  const row = sidebar.workspaceEntry({
    id: viewerRef.workspace(1, 1),
    name: "project",
    cwd: "/tmp",
    active: false,
    machine: "atlas",
  });
  const u = ui({ message: "", workspaces: [row], sidebar_open: true, copy_mode: false });
  const terminal = new Terminal(120, 40);
  const draw = () => {
    terminal.feed(frame(null, [], 120, 40, u));
    return terminal.surface(0).surface.lines;
  };
  try {
    const normal = draw();
    u.pointer = { x: 10, y: 2 };
    const hovered = draw();
    expect(hovered[2]).toContain(`48;2;${palette.colors.selected.join(";")}`);
    expect(hovered.filter((line, i) => line !== normal[i])).toHaveLength(1);
    u.pointer.y = 3;
    expect(draw()[2]).toBe(normal[2]);
    u.pointer.y = 2;
    u.scope_menu = new sidebar.ScopeMenu();
    expect(draw()[2]).toBe(normal[2]);
  } finally {
    terminal.destroy();
  }
});

test("trick brand icons share the image cache and stay beneath later overlays", () => {
  const view = emptyView(),
    store = new hostImages.Store(),
    brand = trickStyle.brand.of("claude");
  const u = ui({
    message: "",
    copy_mode: false,
    sidebar_open: true,
    cell_pixels: { width: 9, height: 18 },
    agents: [
      sidebar.entry({
        target: viewerRef.pane(1, 1),
        name: "Brand",
        provider: "claude",
        decoration: { suffix: markup.parse(`!(${brand.icon})`) },
      }),
    ],
    tricks: tricks.views([{ kind: "overlay", anchor: "top-right", lines: [markup.parse(`!(${brand.icon})`)] }]),
  });
  const draw = () => {
    u.pictures = store.frame(u.cell_pixels!);
    frame(view, [], 100, 30, u);
    return u.pictures.placements();
  };
  const shown = draw();
  expect(shown).toHaveLength(2);
  expect(shown[0].image).toBe(shown[1].image);
  expect(store.present().send).not.toBe("");
  draw();
  expect(store.present().send).toBe("");
  u.copy_feedback = true;
  expect(draw()).toHaveLength(1);
  u.agent_launcher = new LauncherMenu({ workspace: 1, selected: "claude", last: "claude", pinned: true });
  const launcher = draw();
  u.tricks = [];
  u.agents[0].decoration = { suffix: [] };
  expect(draw()).toEqual(launcher);
});

test("rich sidebar buttons align with their rendered cells and dialogs mask their hit areas", () => {
  const view = new View(new Model(), new Selection());
  const views = tricks.views([
    { kind: "decorate", content: { kind: "button", spans: [{ text: "+" }], action: "test.1" } },
  ]);
  const entries = [
    sidebar.entry({
      target: viewerRef.pane(1, 1),
      name: "Agent",
      provider: "claude",
      decoration: trickUi.decoration(views, {}),
    }),
  ];
  const controls: trickUi.Controls = { hits: [], focus: null };
  const state = ui({
    sidebar_open: true,
    agents: entries,
    tricks: views,
    trick_controls: controls,
    message: "",
    copy_mode: false,
  });
  const screen = new Terminal(100, 30);
  try {
    screen.feed(frame(view, [], 100, 30, state));
    const lines = screen.text().split("\n"),
      y = lines.findIndex((line, index) => index > 0 && line.includes("[ + ]"));
    expect(y).toBeGreaterThan(0);
    expect(controls.hits).toHaveLength(1);
    expect(controls.hits[0].rect.x).toBe(lines[y].indexOf("[ + ]"));
    expect(controls.hits[0].rect.y).toBe(y);
    state.agent_launcher = new LauncherMenu({ workspace: 1, selected: "claude", last: "claude", pinned: true });
    frame(view, [], 100, 30, state);
    expect(controls.hits).toEqual([]);
  } finally {
    screen.destroy();
  }
});

test("agent drawing hooks target their own pane and popover and keep logos above their own cards", () => {
  const model = new Model(),
    selection = new Selection(),
    view = new View(model, selection);
  const left = model.newTab(""),
    right = model.split(left, "horizontal");
  selection.reconcile(model);
  const terminal = {
    updateRender() {},
    hyperlinks: () => [],
    cursor: () => null,
    cursorStyle: () => "default",
    rows: () => "",
  };
  const panes = [left, right].map(
    id =>
      ({
        id,
        label: "",
        cwd: "/tmp",
        command: "",
        brand: null,
        account: "",
        agent: agent({ provider: "claude", name: "Brand" }),
        restoring: "",
        terminal,
      }) as unknown as Pane,
  );
  const views = tricks.views([
    { kind: "decorate", surface: "sidebar", where: { id: `pane:${left}` }, suffix: markup.parse("Row") },
    {
      kind: "decorate",
      surface: "popover",
      where: { id: `pane:${left}` },
      color: "warm",
      marker: "accent",
      suffix: markup.parse("**Card** !(brand:claude)"),
    },
    {
      kind: "decorate",
      surface: "pane",
      where: { id: `pane:${left}` },
      color: "hot",
      suffix: markup.parse("Pane !(brand:claude)"),
    },
    { kind: "decorate", surface: "pane", where: { id: "pane:9999" }, suffix: markup.parse("Hidden agent") },
  ]);
  const entries = [left, right].map(id =>
    sidebar.entry({
      target: viewerRef.pane(1, id),
      name: "Brand",
      provider: "claude",
      decoration: trickUi.decoration(views, { id: `pane:${id}` }),
      trick: { id: `pane:${id}` },
    }),
  );
  const top = sidebar.View.init(120, 40, true, 0, entries.length).middle() + 2;
  const state = ui({ sidebar_open: true, agents: entries, tricks: views, message: "", copy_mode: false });
  const screen = new Terminal(120, 40);
  try {
    screen.feed(frame(view, panes, 120, 40, state));
    expect(screen.text()).toContain("Brand Row");
    expect(screen.text()).toContain("Pane *");
    expect(screen.text()).not.toContain("Card");
    expect(screen.text()).not.toContain("Hidden agent");
    const row = screen
      .text()
      .split("\n")
      .find(line => line.includes("Pane *"))!;
    const leftRect = view.placements(sidebar.View.init(120, 40, true, 0, entries.length).area())[0].rect;
    expect(row.indexOf("Pane")).toBeGreaterThanOrEqual(leftRect.x);
    expect(row.indexOf("Pane") + 6).toBeLessThanOrEqual(leftRect.x + leftRect.w);
    state.pointer = { x: 5, y: top };
    state.link_tooltip = true;
    screen.feed(frame(view, panes, 120, 40, state));
    expect(screen.text()).toContain("Card *");
    state.cell_pixels = { width: 9, height: 18 };
    state.pictures = new hostImages.FrameImages(state.cell_pixels);
    frame(view, panes, 120, 40, state);
    // Pane and popover marks survive their backing rectangles, beside the tab's mark.
    const marks = state.pictures.placements();
    expect(marks).toHaveLength(3);
    expect(new Set(marks.map(mark => mark.image)).size).toBe(1);
    state.pointer = { x: 5, y: top + 2 };
    state.pictures = null;
    screen.feed(frame(view, panes, 120, 40, state));
    expect(screen.text()).not.toContain("Card");
    entries[0].target = viewerRef.pane(2, left);
    state.pointer = { x: 5, y: top };
    state.agent_tricks = target => {
      expect(target).toBe(viewerRef.pane(2, left));
      return tricks.views([
        { kind: "decorate", surface: "popover", where: { id: `pane:${left}` }, suffix: markup.parse("Remote card") },
      ]);
    };
    screen.feed(frame(view, panes, 120, 40, state));
    expect(screen.text()).toContain("Remote card");
    expect(screen.text()).not.toContain("Card *");
    state.agent_launcher = new LauncherMenu({ workspace: 1, selected: "claude", last: "claude", pinned: true });
    expect(frame(view, panes, 120, 40, state)).not.toContain("Pane");
  } finally {
    screen.destroy();
  }
});

test("pane and popover patches select an agent by account and workspace, as its row does", () => {
  const model = new Model(),
    selection = new Selection(),
    view = new View(model, selection);
  const id = model.newTab("");
  selection.reconcile(model);
  const pane = {
    id,
    label: "",
    cwd: "/tmp",
    command: "",
    brand: null,
    account: "",
    agent: agent({
      provider: "claude",
      name: "Brand",
      account: { id: "claude:work", name: "Work", directory: null },
    }),
    restoring: "",
    terminal: {
      updateRender() {},
      hyperlinks: () => [],
      cursor: () => null,
      cursorStyle: () => "default",
      rows: () => "",
    },
  } as unknown as Pane;
  const where = { account: "claude:work", workspace: 7 };
  const views = tricks.views([
    { kind: "decorate", surface: "popover", where, suffix: markup.parse("Card") },
    { kind: "decorate", surface: "pane", where, suffix: markup.parse("Pane") },
    { kind: "decorate", surface: "pane", where: { workspace: 8 }, suffix: markup.parse("Elsewhere") },
  ]);
  const trick = agentRows.paneTrick(pane, 7);
  const entries = [
    sidebar.entry({
      target: viewerRef.pane(1, id),
      name: "Brand",
      provider: "claude",
      trick,
      decoration: { suffix: [] },
    }),
  ];
  const top = sidebar.View.init(120, 40, true, 0, entries.length).middle() + 2;
  const state = ui({
    sidebar_open: true,
    agents: entries,
    tricks: views,
    workspace_id: 7,
    message: "",
    copy_mode: false,
  });
  const screen = new Terminal(120, 40);
  try {
    screen.feed(frame(view, [pane], 120, 40, state));
    expect(screen.text()).toContain("Pane");
    expect(screen.text()).not.toContain("Elsewhere");
    state.pointer = { x: 5, y: top };
    state.link_tooltip = true;
    screen.feed(frame(view, [pane], 120, 40, state));
    expect(screen.text()).toContain("Card");
  } finally {
    screen.destroy();
  }
});

test("unread pointer follows the clickable workspace and respects overlays", () => {
  const view = emptyView();
  const workspaces = [
    sidebar.workspaceEntry({ id: viewerRef.workspace(1, 1), name: "Read", cwd: "/tmp", active: true }),
    sidebar.workspaceEntry({ id: viewerRef.workspace(1, 2), name: "Unread", cwd: "/tmp", active: false, unread: 2 }),
  ];
  const side = sidebar.View.init(100, 30, true, 0, 0).withWorkspaces(workspaces.length, 0);
  const range = side.unreadRange(workspaces[1]);
  for (const c of [
    { x: range.start, y: 6, open: true, hand: true },
    { x: range.end - 1, y: 6, open: true, hand: true },
    { x: range.end, y: 6, open: true, hand: false },
    { x: range.start, y: 3, open: true, hand: false },
    { x: range.start, y: 6, open: false, hand: false },
  ]) {
    const output = frame(
      view,
      [],
      100,
      30,
      ui({ pointer: { x: c.x, y: c.y }, message: "", copy_mode: false, workspaces, sidebar_open: c.open }),
    );
    expect(output).toContain(c.hand ? "\x1b]22;pointer\x1b\\" : "\x1b]22;default\x1b\\");
  }
});

test("the agent under the pointer takes the hover tint until the pointer leaves it", () => {
  const view = emptyView();
  const entries = [
    sidebar.entry({
      target: viewerRef.pane(0, 1),
      name: "api refactor",
      provider: "codex",
      state: "idle",
      attention: "none",
    }),
    sidebar.entry({
      target: viewerRef.pane(0, 2),
      name: "release notes",
      provider: "claude",
      state: "idle",
      attention: "none",
    }),
  ];
  const tint = palette.bgRgb(palette.mix(palette.colors.bg, palette.colors.selected, 50));
  const top = sidebar.View.init(100, 30, true, 0, entries.length).middle() + 2;
  const cases: { pointer: Pointer | null; tinted?: number; scope_menu?: boolean; drag?: boolean }[] = [
    { pointer: { x: 5, y: top }, tinted: top },
    { pointer: { x: 20, y: top + 3 }, tinted: top + 2 },
    { pointer: { x: 0, y: top } },
    { pointer: { x: 60, y: top } },
    { pointer: null },
    { pointer: { x: 5, y: top }, scope_menu: true },
    { pointer: { x: 5, y: top + 2 }, drag: true },
  ];
  for (const c of cases) {
    const output = frame(
      view,
      [],
      100,
      30,
      ui({
        pointer: c.pointer,
        message: "",
        copy_mode: false,
        agents: entries,
        scope_menu: c.scope_menu ? new sidebar.ScopeMenu() : null,
        dragged_agent: c.drag ? new sidebar.Preview(0, 0) : null,
      }),
    );
    if (c.tinted !== undefined) {
      expect(count(output, tint)).toBe(2);
      for (const row of [0, 1]) expect(output).toContain(`\x1b[${c.tinted + row + 1};2H\x1b[0m${tint}`);
    } else expect(output).not.toContain(tint);
  }
});

test("resource card points only at its sortable column headers", () => {
  const view = emptyView();
  const workspaces = [
    sidebar.workspaceEntry({ id: viewerRef.workspace(1, 1), name: "Busy", cwd: "/tmp", active: true }),
  ];
  const side = sidebar.View.init(100, 30, true, 0, 0).withWorkspaces(workspaces.length, 0);
  const rect = resourceTooltip.geometry(100, 30, side.width, 2)!;
  const header = rect.y + 14;
  for (const c of [
    { x: rect.x + rect.w - 32, y: header, hand: true },
    { x: rect.x + rect.w - 20, y: header, hand: true },
    { x: rect.x + rect.w - 3, y: header, hand: true },
    { x: rect.x + rect.w - 33, y: header, hand: false },
    { x: rect.x + rect.w - 2, y: header, hand: false },
    { x: rect.x + rect.w - 20, y: header + 1, hand: false },
  ]) {
    const output = frame(
      view,
      [],
      100,
      30,
      ui({
        pointer: { x: c.x, y: c.y },
        link_tooltip: true,
        resource_card: new resourceTooltip.State({ workspace: workspaces[0].id, anchor: 2 }),
        message: "",
        copy_mode: false,
        workspaces,
      }),
    );
    expect(output).toContain("TOP PROCESSES");
    expect(output).toContain(c.hand ? "\x1b]22;pointer\x1b\\" : "\x1b]22;default\x1b\\");
  }
});

test("dividers and the sidebar edge show resize pointers", () => {
  const m = new Model();
  const selection = new Selection();
  const view = new View(m, selection);
  const left = m.newTab("");
  m.split(left, "horizontal");
  m.split(left, "vertical");
  selection.reconcile(m);
  const cases: { x: number; y: number; shape: string; resizing?: Axis; menu?: boolean; iterm2?: boolean }[] = [
    { x: 63, y: 5, shape: "ew-resize" },
    { x: 40, y: 15, shape: "ns-resize" },
    { x: 27, y: 12, shape: "ew-resize" },
    { x: 50, y: 5, shape: "default" },
    // A frame edge is not a divider.
    { x: 99, y: 5, shape: "default" },
    // A drag keeps its pointer after leaving the one-cell divider.
    { x: 50, y: 5, resizing: "vertical", shape: "ns-resize" },
    { x: 63, y: 5, menu: true, shape: "default" },
    { x: 40, y: 15, iterm2: true, shape: "sb_v_double_arrow" },
  ];
  for (const c of cases) {
    const output = frame(
      view,
      [],
      100,
      30,
      ui({
        pointer: { x: c.x, y: c.y },
        iterm2_pointer: c.iterm2 === true,
        resizing: c.resizing ?? null,
        tab_menu: c.menu ? new TabMenu({ tab: m.tabs[0].id, anchor_x: 0 }) : null,
        message: "",
        copy_mode: false,
      }),
    );
    expect(output).toContain(`\x1b]22;${c.shape}\x1b\\`);
  }
});

test("tabs show each number in a badge before the title, the active one's in the accent", () => {
  const m = new Model();
  const selection = new Selection();
  const view = new View(m, selection);
  m.newTab("one");
  m.newTab("a sixteen letter");
  m.newTab("");
  selection.reconcile(m);
  selection.active = 2;
  const tabs = (panes: Pane[]) => {
    const out = frame(view, panes, 60, 10, ui({ sidebar_open: false, message: "", copy_mode: false }));
    return out.slice(0, out.indexOf("\x1b[2;")).replace(/\x1b\[[?0-9;:]*[a-zA-Z]/g, "");
  };
  // Tabs are at least 12 columns, and a renamed one fits its whole title: 12, 20 and 12.
  expect(tabs([])).toContain("▐1▌one      ▐2▌a sixteen letter ▐3▌         ▐+▌");
  const out = frame(view, [], 60, 10, ui({ sidebar_open: false, message: "", copy_mode: false }));
  const accent = palette.colors.accent.join(";");
  expect(out).toMatch(new RegExp(`48;2;${accent}m3`));
  expect(out).not.toMatch(new RegExp(`48;2;${accent}m1`));
  // An untitled tab shows its focused pane's label.
  selection.active = 0;
  const pane = { id: m.firstPane(m.tabs[2].root), label: "", cwd: "/w/claude", command: "", agent: agent() } as Pane;
  expect(tabs([pane])).toContain("▐3▌claude   ▐+▌");
  m.tabs[0].title = "past the usual sixteen";
  expect(tabs([pane])).toContain("▐1▌past the usual sixteen ▐2▌");
  // A name the tab cuts trails off: its last two letters fade into the tab.
  m.tabs[0].title = "one";
  const fade = (share: number) => palette.fgRgb(palette.mix(palette.colors.surface, palette.colors.faint, share));
  const long = { ...pane, label: "subagent sidebar study" };
  expect(tabs([long])).toContain("▐3▌subagent ▐+▌");
  const cut = frame(view, [long], 60, 10, ui({ sidebar_open: false, message: "", copy_mode: false }));
  expect(cut).toContain(`${fade(65)}n`);
  expect(cut).toContain(`${fade(35)}t`);
  expect(out).not.toContain(fade(35));
});

test("agent tab names preserve Unicode and clip by cells without shifting the next tab", () => {
  const m = new Model();
  const selection = new Selection();
  const view = new View(m, selection);
  const id = m.newTab("");
  m.newTab("next");
  selection.reconcile(m);
  const pane = stubPane({ id, cwd: "/tmp", agent: agent({ provider: "claude" }) });
  const screen = new Terminal(40, 10);
  try {
    for (const [name, label] of [
      ["🐶 fix tabs", "🐶 fix t"],
      ["🐶🐱🐭🐹🐰", "🐶🐱🐭🐹"],
      ["cafe\u0301 fixes", "cafe\u0301 fix"],
      ["🐶\ufe0f fixes", "🐶\ufe0f fixes"],
      ["abcdefg🐶", "abcdefg"],
      ["🐶\x1b\x07\u009bfix", "🐶???fix"],
    ]) {
      pane.agent.name = name;
      screen.feed(frame(view, [pane], 40, 10, ui({ sidebar_open: false, message: "", copy_mode: false })));
      const row = screen.text().split("\n")[0];
      const padding = name === "abcdefg🐶" ? "  " : " ";
      expect(row).toStartWith(`▐1▌${label}${padding}▐2▌next     ▐+▌`);
    }
  } finally {
    screen.destroy();
  }
});

test("a tab wears its program's mark after its number, once the host holds it, and not under a menu", () => {
  const m = new Model();
  const selection = new Selection();
  const view = new View(m, selection);
  m.newTab("");
  m.newTab("");
  selection.reconcile(m);
  const pane = (id: number, command: string, brand: Pane["brand"]) => stubPane({ id, command, brand });
  const panes = [pane(m.firstPane(m.tabs[0].root), "node", "node"), pane(m.firstPane(m.tabs[1].root), "htop", null)];
  const store = new hostImages.Store();
  const shown = (fields: Partial<Ui> = {}) =>
    frame(view, panes, 60, 10, ui({ sidebar_open: false, message: "", copy_mode: false, ...fields }));
  const row = (out: string) => out.slice(0, out.indexOf("\x1b[2;")).replace(/\x1b\[[?0-9;:]*[a-zA-Z]/g, "");
  // Without Kitty images or the cell's size, nothing makes room for it.
  expect(row(shown())).toContain("▐1▌node     ▐2▌htop     ▐+▌");
  const cell = { width: 9, height: 18 };
  let pictures = store.frame(cell);
  const graphics = () => ({ pictures: (pictures = store.frame(cell)), cell_pixels: cell });
  // The first frame places the mark; its picture goes ahead of the frame.
  const first = shown(graphics()),
    node = /\x1b\[1;4H\x1b_Ga=p,(i=\d+,)/.exec(pictures.commands())![1];
  expect(row(first)).toContain("▐1▌  node   ▐2▌htop     ▐+▌");
  expect(pictures.commands()).toContain(`\x1b[1;4H\x1b_Ga=p,${node}p=1,`);
  expect(store.present().send).toContain(node);
  shown({ ...graphics(), tab_menu: new TabMenu({ tab: m.tabs[0].id, anchor_x: 0 }) });
  expect(pictures.commands()).toBe("");
  shown({
    ...graphics(),
    agent_launcher: new LauncherMenu({ workspace: 1, selected: "codex", last: "codex", pinned: true }),
  });
  expect(pictures.commands()).not.toContain(node);
});

test("an agent's tab wears its provider's mark", () => {
  const pane = (fields: Partial<Pane>) =>
    ({ label: "", cwd: "/w/corgi", command: "", brand: null, agent: agent(), ...fields }) as Pane;
  expect(tabBrand(pane({ agent: agent({ provider: "codex" }) }))).toBe("openai");
  expect(tabBrand(pane({ agent: agent({ provider: "claude" }), brand: "node" }))).toBe("claude");
  expect(tabBrand(pane({ agent: agent({ provider: "omp" }), brand: "bun" }))).toBe("omp");
  expect(tabBrand(pane({ agent: agent({ provider: "opencode2" }), brand: "bun" }))).toBe("opencode");
  expect(tabBrand(pane({ agent: agent({ provider: "pi" }), brand: "node" }))).toBe("node");
  expect(tabBrand(pane({ brand: "bun" }))).toBe("bun");
});

test("an untitled tab shows its pane's name, its agent's, its program or its folder", () => {
  const pane = (fields: Partial<Pane>) =>
    ({ label: "", cwd: "/w/corgi", command: "", agent: agent(), ...fields }) as Pane;
  expect(untitledTab(pane({ label: "build" }))).toBe("build");
  expect(untitledTab(pane({ agent: agent({ provider: "claude", name: "fix tabs" }) }))).toBe("fix tabs");
  expect(untitledTab(pane({ agent: agent({ provider: "codex" }) }))).toBe("Codex");
  expect(untitledTab(pane({ command: "vim" }))).toBe("vim");
  expect(untitledTab(pane({ command: "codex", agent: agent({ provider: "codex", name: "fix tabs" }) }))).toBe(
    "fix tabs",
  );
  expect(untitledTab(pane({}))).toBe("corgi");
  expect(untitledTab(pane({ cwd: "/" }))).toBe("/");
});

test("tab drop slots follow midpoints and clipped visible tabs", () => {
  const m = new Model();
  const selection = new Selection();
  const view = new View(m, selection);
  m.newTab("one");
  m.newTab("two");
  m.newTab("three");
  selection.reconcile(m);
  selection.active = 2;
  selection.offset = 2;
  expect(tabDrop(view, 40, 5)!.index).toBe(0);
  expect(tabDrop(view, 40, 6)!.index).toBe(1);
  expect(tabDrop(view, 40, 35)!.index).toBe(3);
  // Scrolled to the end, only tab three fits: the left gap is before it, not tab one.
  expect(tabDrop(view, 13, 0)!.index).toBe(2);
  expect(tabDrop(view, 13, 12)!.index).toBe(3);
  expect(tabDrop(view, 13, 12)!.x).toBe(9);
  expect(tabDrop(view, 13, 13)).toBeNull();
  expect(tabDrop(view, 3, 0)).toBeNull();
});

test("the tab bar scrolls by whole tabs and reveals a tab with the smallest change", () => {
  const m = new Model();
  const selection = new Selection();
  const view = new View(m, selection);
  for (let i = 0; i < 6; i++) m.newTab("");
  selection.reconcile(m);
  // Forty-eight columns fit four twelve-column tabs.
  expect(maxTabStart(view, 48)).toBe(2);
  expect(tabStart(view, 48)).toBe(0);
  expect(revealTab(view, 48, 3)).toBe(0);
  expect(revealTab(view, 48, 4)).toBe(1);
  expect(revealTab(view, 48, 5)).toBe(2);
  selection.offset = 9;
  expect(tabStart(view, 48)).toBe(2);
  expect(revealTab(view, 48, 3)).toBe(2);
  expect(revealTab(view, 48, 1)).toBe(1);
  expect(maxTabStart(view, 72)).toBe(0);
  // A tab wider than the bar shows alone.
  expect(maxTabStart(view, 5)).toBe(5);
  expect(revealTab(view, 5, 4)).toBe(4);
});

test("the tab bar underlines its scrollbar only while hovered and overflowing", () => {
  const m = new Model();
  const selection = new Selection();
  const view = new View(m, selection);
  for (let i = 0; i < 4; i++) m.newTab("");
  selection.reconcile(m);
  expect(tabThumb(view, 51)).toBeNull();
  const hover = () => ui({ sidebar_open: false, pointer: { x: 5, y: 0 }, message: "", copy_mode: false });
  const fits = frame(view, [], 51, 10, hover());
  expect(fits).not.toContain(track_rule);
  expect(fits).not.toContain(thumb_rule);
  for (let i = 0; i < 2; i++) m.newTab("");
  selection.reconcile(m);
  expect(tabThumb(view, 51)).toEqual({ start: 0, len: 6 });
  selection.offset = 1;
  expect(tabThumb(view, 51)).toEqual({ start: 21, len: 6 });
  selection.offset = 2;
  expect(tabThumb(view, 51)).toEqual({ start: 42, len: 6 });
  selection.offset = 0;
  // The knob starts the first tab; the dotted track runs on under all four. Each
  // style change repeats the rule: the knob spans the first tab's edge, badge,
  // badge end and label, then the track takes over.
  const hovered = frame(view, [], 51, 10, hover());
  expect(count(hovered, thumb_rule)).toBe(4);
  expect(count(hovered, track_rule)).toBe(13);
  // Off the tab row, with no pointer, or under a menu, it hides.
  for (const c of [
    ui({ sidebar_open: false, pointer: { x: 5, y: 1 }, message: "", copy_mode: false }),
    ui({ sidebar_open: false, message: "", copy_mode: false }),
    ui({
      sidebar_open: false,
      pointer: { x: 5, y: 0 },
      tab_menu: new TabMenu({ tab: m.tabs[0].id, anchor_x: 0 }),
      message: "",
      copy_mode: false,
    }),
  ]) {
    const plain = frame(view, [], 51, 10, c);
    expect(plain).not.toContain(track_rule);
    expect(plain).not.toContain(thumb_rule);
  }
});

interface TestCell {
  glyph: string | null;
  highlighted: boolean;
}
/** The cells drawDividers paints on a 100x30 screen. */
function testDividerCells(view: View, area: Rect): TestCell[][] {
  const out = new Writer();
  drawDividers(out, view, area);
  const cells: TestCell[][] = Array.from({ length: 30 }, () =>
    Array.from({ length: 100 }, () => ({ glyph: null, highlighted: false })),
  );
  let x = 0;
  let y = 0;
  let highlighted = false;
  let rest = out.buffered();
  while (rest.length > 0) {
    if (rest[0] === "\x1b") {
      const end = rest.search(/[Hm]/);
      const params = rest.slice(2, end);
      if (rest[end] === "H") {
        const [row, col] = params.split(";");
        y = Number(row) - 1;
        x = Number(col) - 1;
      } else highlighted = params === divider_focused.slice(2, -1);
      rest = rest.slice(end + 1);
      continue;
    }
    const ch = String.fromCodePoint(rest.codePointAt(0)!);
    cells[y][x] = { glyph: ch, highlighted };
    x += 1;
    rest = rest.slice(ch.length);
  }
  return cells;
}
function expectOutline(cells: TestCell[][], highlighted: [number, number][], plain: [number, number][]) {
  for (const [points, expected] of [
    [highlighted, true],
    [plain, false],
  ] as const)
    for (const [x, y] of points) {
      expect(cells[y][x].glyph).not.toBeNull();
      expect(cells[y][x].highlighted).toBe(expected);
    }
}

test("focus outline includes the outer edges and corners of the focused pane", () => {
  const area = new Rect(28, 1, 72, 29);
  const m = new Model();
  const selection = new Selection();
  const view = new View(m, selection);
  const left = m.newTab("");
  const right = m.split(left, "horizontal");
  selection.reconcile(m);
  selection.focus(m, left);
  let cells = testDividerCells(view, area);
  expectOutline(
    cells,
    [
      [28, 1],
      [40, 1],
      [40, 29],
      [28, 10],
      [63, 10],
      [63, 1],
      [63, 29],
    ],
    [
      [90, 1],
      [99, 10],
    ],
  );
  expect(cells[1][28].glyph).toBe("┌");
  expect(cells[29][28].glyph).toBe("└");
  expect(cells[1][63].glyph).toBe("┐");
  const split = view.placements(area);
  expect(split[0].rect).toEqual(new Rect(29, 2, 34, 27));
  expect(split[1].rect).toEqual(new Rect(64, 2, 35, 27));

  selection.focus(m, right);
  cells = testDividerCells(view, area);
  expectOutline(
    cells,
    [
      [99, 1],
      [90, 1],
      [90, 29],
      [99, 10],
      [63, 10],
    ],
    [[28, 10]],
  );
  // The outer frame is not a divider, so pressing it starts no drag.
  expect(view.dividerAt(area, 89, 1)).toBeNull();
  selection.tab().zoom = true;
  expect(view.placements(area)[0].rect).toEqual(area);
  cells = testDividerCells(view, area);
  expect(cells[1][99].glyph).toBeNull();
});

test("focus outline follows stacked and nested splits", () => {
  const area = new Rect(28, 1, 72, 29);
  const m = new Model();
  const selection = new Selection();
  const view = new View(m, selection);
  const top = m.newTab("");
  const bottom = m.split(top, "vertical");
  selection.reconcile(m);
  selection.focus(m, bottom);
  let cells = testDividerCells(view, area);
  expectOutline(
    cells,
    [
      [28, 20],
      [99, 20],
      [50, 29],
      [50, 15],
    ],
    [
      [50, 1],
      [28, 5],
    ],
  );
  const right = m.split(bottom, "horizontal");
  selection.reconcile(m);
  selection.focus(m, right);
  cells = testDividerCells(view, area);
  expectOutline(
    cells,
    [
      [99, 20],
      [90, 29],
      [90, 15],
      [63, 20],
      [63, 15],
    ],
    [
      [40, 29],
      [28, 20],
    ],
  );
});

/** Whether `bytes` moves the cursor to `position` and writes `text` there,
 * after any styles. */
function testDrawsAt(bytes: string, position: string, text: string): boolean {
  let from = 0;
  while (true) {
    const at = bytes.indexOf(position, from);
    if (at < 0) return false;
    const rest = bytes.slice(at + position.length).replace(/^(?:\x1b\[[0-9;:]*m)*/, "");
    if (rest.startsWith(text)) return true;
    from = at + 1;
  }
}

test("badge redraw preserves cached pixels and shifts only the workspace heading", () => {
  const view = emptyView();
  const u = ui({ message: "", copy_mode: false, corgi_badge: "pending" });
  const pending = frame(view, [], 100, 30, u);
  expect(pending).not.toContain(corgiBadge.emoji);
  expect(pending).not.toContain("\x1b_G");
  expect(testDrawsAt(pending, "\x1b[1;7H", "workspaces")).toBe(true);
  u.corgi_badge = "image";
  const shown = frame(view, [], 100, 30, u);
  expect(shown).not.toContain("\x1b[2J");
  expect(shown).toContain("\x1b[H\x1b[J");
  expect(shown).toContain("a=p,i=730031");
  expect(shown).not.toContain(corgiBadge.hide);
  expect(shown).not.toContain("a=t,");
  u.cell_pixels = { width: 9, height: 18 };
  expect(frame(view, [], 100, 30, u)).toContain("p=1,z=1,C=1");
  expect(frame(view, [], 100, 30, u)).not.toMatch(/[,;][cr]=/);
  expect(testDrawsAt(shown, "\x1b[1;7H", "workspaces")).toBe(true);
  u.pointer = { x: 2, y: 0 };
  u.link_tooltip = true;
  const usage_popup = frame(view, [], 100, 30, u);
  expect(usage_popup).toContain("Observed tokens");
  expect(usage_popup).not.toContain("Since Corgi started");
  expect(usage_popup).toContain("— tokens");
  u.link_tooltip = false;
  u.agent_launcher = new LauncherMenu({ workspace: 1, selected: "codex", last: "codex", pinned: true });
  const popup = frame(view, [], 100, 30, u);
  expect(popup).toContain("New agent");
  expect(popup).toContain("a=p,i=730031");
  expect(popup).not.toContain(corgiBadge.hide);
  expect(popup).not.toContain("a=t,");
  u.agent_launcher = null;
  // The scope menu opens below the workspaces, clear of the badge.
  u.scope_menu = new sidebar.ScopeMenu();
  const scope = frame(view, [], 100, 30, u);
  expect(scope).toContain("Unified View");
  expect(scope).toContain("a=p,i=730031");
  u.scope_menu = null;
  // A context menu leaves the badge up unless it opens over it.
  u.tab_menu = new TabMenu({ pane: true, tab: 1, anchor_x: 50, anchor_y: 10 });
  expect(frame(view, [], 100, 30, u)).toContain("a=p,i=730031");
  u.tab_menu = new TabMenu({ workspace: true, tab: 1, anchor_x: 2, anchor_y: 1 });
  const covered = frame(view, [], 100, 30, u);
  expect(covered).toContain(corgiBadge.hide);
  expect(covered).not.toContain("a=p,i=730031");
  u.tab_menu = null;
  // The prompt leaves it up unless what it drew reaches it.
  u.prompt_draw = () => [new Rect(30, 5, 60, 12)];
  expect(frame(view, [], 100, 30, u)).toContain("a=p,i=730031");
  u.prompt_draw = () => [new Rect(30, 5, 60, 12), new Rect(1, 0, 40, 4)];
  const under_prompt = frame(view, [], 100, 30, u);
  expect(under_prompt).toContain(corgiBadge.hide);
  expect(under_prompt).not.toContain("a=p,i=730031");
  u.prompt_draw = null;
  u.sidebar_open = false;
  const hidden = frame(view, [], 100, 30, u);
  expect(hidden).toContain(corgiBadge.hide);
  expect(hidden).not.toContain("a=p,i=730031");
  u.sidebar_open = true;
  u.corgi_badge = "emoji";
  const emoji = frame(view, [], 100, 30, u);
  expect(emoji).toContain(corgiBadge.emoji);
  expect(emoji).not.toContain("\x1b_G");
  expect(testDrawsAt(emoji, "\x1b[1;7H", "workspaces")).toBe(true);
});

test("before a machine shows its screen, the frame keeps the badge and drops the tabs", () => {
  const u = ui({
    message: "",
    copy_mode: false,
    corgi_badge: "image",
    workspaces: [
      sidebar.workspaceEntry({
        id: viewerRef.workspace(1, -1),
        name: "work",
        cwd: "",
        active: false,
        connecting: true,
      }),
    ],
  });
  const shown = frame(null, [], 100, 30, u);
  expect(shown).toContain("a=p,i=730031");
  expect(testDrawsAt(shown, "\x1b[1;7H", "workspaces")).toBe(true);
  expect(shown).toContain("work");
  expect(shown).not.toContain(`\x1b[1;${sidebarView(u, 100, 30).tabX() + 1}H`);
  expect(shown).not.toContain("No panes");
});

test("a reopened agent's card sits mid-pane: title centered, details left, command wrapped", () => {
  const band: Restoring = {
    command: "claude --dangerously-skip-permissions --resume '4ee5c02d-691c-4045-8744-930f330494fd'",
    name: "corgi menu work",
    meta: "claude · Opus 4.7 · ~/dev/corgi",
    dig: "restoring",
  };
  let out = new Writer();
  drawRestoring(out, new Rect(0, 0, 80, 24), band, 3000);
  const drawn = out.buffered();
  const border = new palette.Style({ fg: "line", bg: "surface" }).sgr();
  // A 64-column box, ten rows tall, in the middle of the pane.
  expect(drawn).toContain("\x1b[8;9H" + border + "╭");
  expect(drawn).toContain("\x1b[17;9H" + border + "╰");
  // The title centered, the corgi's scene before it.
  expect(drawn).toContain("\x1b[10;19H");
  expect(drawn).toContain(palette.fg("accent") + "Restoring…");
  // The details from the box's left padding.
  expect(drawn).toContain(
    "\x1b[12;12H" + new palette.Style({ fg: "strong", bg: "surface", bold: true }).sgr() + "corgi menu work",
  );
  expect(drawn).toContain(
    "\x1b[13;12H" + new palette.Style({ fg: "muted", bg: "surface" }).sgr() + "claude · Opus 4.7 · ~/dev/corgi",
  );
  expect(drawn).toContain(
    "$ " + new palette.Style({ fg: "faint", bg: "surface" }).sgr() + "claude --dangerously-skip-permissions \\",
  );
  expect(drawn).toContain(
    "\x1b[15;12H" +
      new palette.Style({ fg: "faint", bg: "surface" }).sgr() +
      "    --resume '4ee5c02d-691c-4045-8744-930f330494fd'",
  );

  // A small pane keeps the title, alone, and drops the details.
  out = new Writer();
  drawRestoring(out, new Rect(0, 0, 40, 6), band, 3000);
  expect(out.buffered()).toContain("Restoring…");
  expect(out.buffered()).not.toContain("corgi menu work");
  expect(out.buffered()).not.toContain("o›");

  // A fork's card says so.
  out = new Writer();
  drawRestoring(out, new Rect(0, 0, 80, 24), { ...band, dig: "forking" }, 3000);
  expect(out.buffered()).toContain(palette.fg("accent") + "Forking…");

  // A dormant agent keeps the same card, with its corgi asleep.
  out = new Writer();
  drawRestoring(out, new Rect(0, 0, 80, 24), { ...band, dig: "asleep" }, 3000);
  const asleep = out.buffered();
  expect(asleep).toContain("\x1b[17;9H" + border + "╰");
  expect(asleep).toContain("~ᐯ◡ᴥ◡ᐯ");
  expect(asleep).toContain(palette.fg("accent") + "Hibernated");
  expect(asleep).not.toContain("Restoring…");
});

test("a command wraps between its words, each flag kept with its value", () => {
  const units = shellUnits("CLAUDE_CONFIG_DIR=~/.w claude --model opus --resume 'it'\\''s' --fork-session");
  expect(units).toEqual(["CLAUDE_CONFIG_DIR=~/.w", "claude", "--model opus", "--resume 'it'\\''s'", "--fork-session"]);
  // "$ CLAUDE_CONFIG_DIR=~/.w claude --model opus \\", then indented lines.
  const lines = commandLines(units, 46);
  expect(lines).toEqual([
    { first: 0, count: 3 },
    { first: 3, count: 2 },
  ]);
  expect(commandLines(units, 200).length).toBe(1);
});

/** The text `bytes` shows, without its escape sequences. */
function testVisible(bytes: string): string {
  return bytes.replace(/\x1b\][^\x1b]*\x1b\\|\x1b[^\]][\x20-\x3f]*[\x40-\x7e]/g, "");
}

test("the prefix bar spans the pane area's bottom row and drops hints that do not fit", () => {
  const cases: { width: number; prefix?: Prefix; text: string }[] = [
    { width: 60, text: " PREFIX  Esc cancel  Ctrl+B send prefix  ? shortcuts        " },
    { width: 60, prefix: "ctrl+a", text: " PREFIX  Esc cancel  Ctrl+A send prefix  ? shortcuts        " },
    { width: 40, text: " PREFIX  Esc cancel  ? shortcuts        " },
    { width: 25, text: " PREFIX  ? shortcuts     " },
    { width: 12, text: " PREFIX     " },
    { width: 5, text: " PREF" },
  ];
  for (const c of cases) {
    const out = new Writer();
    drawPrefixBar(out, new Rect(30, 1, c.width, 20), "corgi", c.prefix ?? "ctrl+b");
    expect(out.buffered().startsWith("\x1b[21;31H")).toBe(true);
    expect(testVisible(out.buffered())).toBe(c.text);
  }
});

test("the launcher dims the panes behind it", () => {
  const m = new Model();
  const selection = new Selection();
  const id = m.newTab("");
  selection.reconcile(m);
  const pane = stubPane({ id }, stubTerminal(marked));
  const u = ui({ pointer: null, message: "", copy_mode: false });
  expect(frame(new View(m, selection), [pane], 100, 30, u)).toContain("plain");
  u.agent_launcher = new LauncherMenu({ workspace: 1, selected: "codex", last: "codex", pinned: true });
  expect(frame(new View(m, selection), [pane], 100, 30, u)).toContain("dimmed");
});

test("a swap preview on a single-pane tab stays below the tabs and inside the pane area", () => {
  const model = new Model(),
    source = model.newTab("Source");
  model.split(source, "horizontal");
  const target = model.newTab("Target"),
    selection = new Selection();
  selection.reconcile(model);
  selection.focus(model, target);
  const view = new View(model, selection),
    drop = { kind: "swap" as const, pane: target },
    plan = docking.arrange(model, { pane: source }, drop, source, model.next_id),
    screen = new Terminal(120, 36);
  try {
    for (const open of [false, true]) {
      const options = ui({ sidebar_open: open, message: "", copy_mode: false });
      options.prefs.corgi_intensity = 0;
      options.prefs.resources.enabled = false;
      screen.feed(frame(view, [], 120, 36, options));
      const before = screen.text().split("\n"),
        area = sidebar.View.init(120, 36, open, 0, 0).area();
      screen.feed(
        frame(view, [], 120, 36, {
          ...options,
          docking: { plan, drop, dragging: true, cwd: null, reason: null },
        }),
      );
      const after = screen.text().split("\n");
      expect(after[0]).toBe(before[0]);
      expect(after[area.y][area.x]).toBe("╭");
      expect(after[area.y][area.x + area.w - 1]).toBe("╮");
      expect(after[area.y + area.h - 1][area.x]).toBe("╰");
      expect(after[area.y + area.h - 1][area.x + area.w - 1]).toBe("╯");
      for (let y = area.y; y < area.y + area.h; y++) expect(after[y].slice(0, area.x)).toBe(before[y].slice(0, area.x));
    }
  } finally {
    screen.destroy();
  }
});

test("a ghost dims the bottom half of the pane area, each row where entering leaves it", () => {
  const area = new Rect(28, 1, 72, 20),
    rect = new Rect(29, 2, 70, 18);
  const pane = stubPane({ id: 3, agent: agent({ name: "release notes", provider: "claude" }) }, stubTerminal(numbered));
  const out = new Writer();
  drawGhost(out, { pane, rect, area });
  const text = out.buffered();
  // The cut is row 11: rows above it stay as they were.
  expect(text).not.toContain("row8");
  expect(text).toContain("\x1b[12;30Hdimrow9");
  expect(text).toContain("\x1b[20;30Hdimrow17");
  expect(text).toContain("\x1b[11;29H");
  expect(testVisible(text)).toContain("┄┄ ↓ release notes ↓ ┄");
});

test("under a sidebar on top, a ghost dims the top half instead", () => {
  const area = new Rect(0, 15, 100, 20),
    rect = new Rect(0, 15, 100, 20);
  const pane = stubPane({ id: 3, agent: agent({ name: "release notes", provider: "claude" }) }, stubTerminal(numbered));
  const out = new Writer();
  const covered = drawGhost(out, { pane, rect, area }, 0, "top");
  const text = out.buffered();
  // The cut is row 25: rows from it on stay as they were.
  expect(text).toContain("\x1b[16;1Hdimrow0");
  expect(text).toContain("\x1b[25;1Hdimrow9");
  expect(text).not.toContain("row10");
  expect(text).toContain("\x1b[26;1H");
  expect(testVisible(text)).toContain("┄┄ ↑ release notes ↑ ┄");
  expect(covered).toEqual(new Rect(0, 15, 100, 11));
});

test("a workspace ghost dims the top half with its tabs, each row where switching leaves it", () => {
  const m = new Model();
  const selection = new Selection();
  const id = m.newTab("notes");
  selection.reconcile(m);
  const pane = stubPane({ id }, stubTerminal(numbered));
  const side = sidebar.View.init(100, 21, true, 0, 0);
  const out = new Writer();
  const covered = drawWorkspaceGhost(out, { name: "alpha", view: new View(m, selection) }, [pane], side, 100, "corgi");
  const text = out.buffered();
  // The cut is row 11: rows from it on stay as they were.
  expect(text).toContain("\x1b[2;29Hdimrow0");
  expect(text).toContain("\x1b[11;29Hdimrow9");
  expect(text).not.toContain("row10");
  expect(testVisible(text)).toContain("notes");
  expect(text).toContain("\x1b[12;29H");
  expect(testVisible(text)).toContain("┄┄ ↑ alpha ↑ ┄");
  expect(covered).toEqual(new Rect(28, 0, 72, 12));
  // On top, it covers from the tabs down, leaving the sidebar's images.
  const band = sidebar.View.init(100, 40, true, 0, 0, null, 12);
  const top = drawWorkspaceGhost(
    new Writer(),
    { name: "alpha", view: new View(m, selection) },
    [pane],
    band,
    100,
    "corgi",
  );
  expect(top).toEqual(new Rect(0, 12, 100, band.area().y + Math.floor(band.area().h / 2) - 11));
});

test("Manage rows advertise grab, model-pointer and search-text cursors without moving keyboard focus", () => {
  const view = emptyView(),
    launch = new LauncherMenu({ workspace: 1, selected: "codex", last: "codex", pinned: true });
  launch.preview.installed.codex = true;
  launch.preview.pending = false;
  launch.manage();
  launch.transition.tick(Date.now() + 1000);
  const u = ui({ agent_launcher: launch, message: "", copy_mode: false, pointer: null });
  frame(view, [], 120, 34, u);
  const box = launch.manager.last_box!,
    selected = launch.manager.at;
  for (const [x, y, shape] of [
    [box.x + 10, box.y + 7, "grab"],
    [box.x + box.w - 8, box.y + 7, "pointer"],
    [box.x + 8, box.y + 2, "text"],
  ] as const) {
    u.pointer = { x, y };
    expect(frame(view, [], 120, 34, u)).toContain(`\x1b]22;${shape}\x1b\\`);
    expect(launch.manager.at).toBe(selected);
  }
  u.iterm2_pointer = true;
  u.pointer = { x: box.x + 10, y: box.y + 7 };
  expect(frame(view, [], 120, 34, u)).toContain("\x1b]22;fleur\x1b\\");
});

test("the launcher places provider marks with host images and falls back to glyphs", () => {
  const launch = new LauncherMenu({ workspace: 1, selected: "codex", last: "codex", pinned: true }),
    store = new hostImages.Store(),
    shown = (fields: Partial<Ui> = {}) =>
      frame(emptyView(), [], 120, 40, ui({ message: "", copy_mode: false, agent_launcher: launch, ...fields }));
  // Codex's glyph stands in for its mark.
  launch.preview.pending = false;
  expect(shown()).toContain("†");
  expect(launch.marks).toBeNull();
  const cell = { width: 9, height: 18 };
  let pictures = store.frame(cell);
  const graphics = () => ({ pictures: (pictures = store.frame(cell)), cell_pixels: cell });
  launch.preview.installed.opencode2 = true;
  shown(graphics());
  const placed = pictures.commands();
  expect(placed).toContain("\x1b_Ga=p,");
  expect(placed).not.toMatch(/\x1b\[1;\d+H\x1b_Ga=p/);
  const uploaded = store.present().send;
  expect(uploaded).toContain("\x1b_Ga=t");
  for (const [, id] of placed.matchAll(/a=p,(i=\d+,)/g)) expect(uploaded).toContain(id);
  // A sign-in over the launcher leaves its marks as glyphs.
  const signin = shown({ ...graphics(), signin_draw: () => null });
  expect(pictures.commands()).toBe("");
  expect(signin).toContain("†");
  shown();
  expect(launch.marks).toBeNull();
});

test("settings' Manage agents places the same provider marks as the launcher's", () => {
  const setup = SetupMenu.open(),
    launch = new LauncherMenu({ workspace: 1 }),
    store = new hostImages.Store(),
    shown = (fields: Partial<Ui> = {}) =>
      frame(emptyView(), [], 160, 44, ui({ message: "", copy_mode: false, corgi_setup: setup, ...fields }));
  Object.assign(setup, { agents: launch, item: "agents", focus: "options" });
  expect(setup.managing()).toBe(true);
  shown();
  expect(launch.manager.marks).toBeNull();
  const cell = { width: 9, height: 18 },
    pictures = store.frame(cell);
  shown({ pictures, cell_pixels: cell });
  expect(pictures.commands()).toContain("\x1b_Ga=p");
  expect(store.present().send).toContain("\x1b_Ga=t");
  expect(launch.manager.marks).not.toBeNull();
});

test("the prompt draws over dimmed panes, with no pane cursor, and places brand marks", () => {
  const m = new Model();
  const selection = new Selection();
  const id = m.newTab("");
  selection.reconcile(m);
  const pane = stubPane({ id, agent: agent({ provider: "claude" }) }, stubTerminal(marked, { x: 0, y: 0 }));
  const store = new hostImages.Store(),
    cell = { width: 9, height: 18 },
    view = new View(m, selection),
    placed: boolean[] = [];
  const u = ui({ message: "", copy_mode: false, sidebar_open: false, cell_pixels: cell });
  let pictures = store.frame(cell);
  const draw = () => frame(view, [pane], 100, 30, { ...u, pictures: (pictures = store.frame(cell)) });
  const plain = draw();
  expect(plain).toContain("plain");
  expect(plain).toContain("\x1b[?25h");
  expect(pictures.commands()).toMatch(/\x1b\[1;\d+H\x1b_Ga=p/);
  u.prompt_draw = (w, marks) => {
    w.write("\x1b[10;20HPROMPT");
    placed.push(marks!("claude", 30, 12), marks!("pi", 30, 13));
    return [new Rect(19, 9, 40, 6)];
  };
  const out = draw();
  expect(out).toContain("dimmed");
  expect(out.indexOf("PROMPT")).toBeGreaterThan(out.indexOf("dimmed"));
  expect(out).not.toContain("\x1b[?25h");
  // Tab marks stay up unless what the prompt drew reaches them.
  expect(pictures.commands()).toMatch(/\x1b\[1;\d+H\x1b_Ga=p/);
  expect(pictures.commands()).toContain("\x1b[13;31H\x1b_Ga=p");
  // Pi has no mark: the prompt writes its glyph.
  expect(placed).toEqual([true, false]);
  u.prompt_draw = () => [new Rect(0, 0, 100, 30)];
  draw();
  expect(pictures.commands()).not.toMatch(/\x1b\[1;\d+H\x1b_Ga=p/);
});

test("put away, the prompt's cue takes the status line unless something else needs it", () => {
  const shown = (fields: Partial<Ui>) =>
    testVisible(frame(emptyView(), [], 60, 10, ui({ sidebar_open: false, copy_mode: false, message: "", ...fields })));
  const cue = { text: "Corgi needs you · Ctrl+B Space", tone: "warm" as const };
  expect(shown({ prompt_cue: cue })).toContain(" ● Corgi needs you · Ctrl+B Space ");
  expect(shown({ prompt_cue: cue, message: " Copied" })).not.toContain("Corgi needs you");
  const waiting = shown({
    prompt_cue: cue,
    startup_waits: [
      {
        id: "install",
        pane: 1,
        provider: "opencode2",
        phase: "installing",
        detail: "Downloading",
        started_at: Date.now() - 12000,
        cancelled: false,
      },
    ],
  });
  expect(waiting).toContain("Corgi needs you");
  expect(waiting).toContain("1 waiting");
});

test("setup's model picker places the same brand marks, only where the host shows images", () => {
  const setup = SetupMenu.open(),
    shown = (fields: Partial<Ui>) =>
      frame(emptyView(), [], 100, 30, ui({ message: "", copy_mode: false, corgi_setup: setup, ...fields }));
  shown({});
  expect(setup.marks).toBeNull();
  const cell = { width: 9, height: 18 },
    pictures = new hostImages.FrameImages(cell);
  shown({ pictures, cell_pixels: cell });
  expect(setup.marks!("claude", 4, 4)).toBe(true);
  expect(pictures.commands()).toContain("\x1b[5;5H\x1b_Ga=p");
});

test("sidebar preview keeps Kitty brand marks on uncovered rows while clipping under the scope menu", () => {
  const cell = { width: 9, height: 18 },
    ws = viewerRef.workspace(0, 1),
    entries = Array.from({ length: 12 }, (_, i) =>
      sidebar.entry({
        target: viewerRef.pane(0, i + 1),
        name: `agent-${i}`,
        provider: "claude",
        compact: true,
      }),
    ),
    workspaces = [sidebar.workspaceEntry({ id: ws, name: "dev", cwd: "", active: true })],
    scope_menu = new sidebar.ScopeMenu({ editing: "unified_workspace", edit_hovered: "manual", pinned: true }),
    store = new hostImages.Store();
  let pictures = store.frame(cell);
  frame(
    emptyView(),
    [],
    100,
    30,
    ui({
      message: "",
      copy_mode: false,
      supports_kitty_graphics: true,
      sidebar_compact: true,
      workspaces,
      agents: entries,
      scope_menu,
      sidebar_preview: {
        agents: entries,
        sidebar_compact: true,
        sidebar_offset: 0,
        scope_label: "Unified",
      },
      pictures,
      cell_pixels: cell,
    }),
  );
  const commands = pictures.commands();
  // Rows below the 5-row Agent sort options menu keep their brand marks, while covered rows above them are cut.
  expect(commands).toContain("\x1b[10;5H\x1b_Ga=p");
  expect(commands).not.toContain("\x1b[5;5H\x1b_Ga=p");
});

test("active download progress draws its mini-UI card, schedules refresh, and yields to explicit notices", () => {
  const tracker = new downloadProgress.Tracker();
  const now = Date.now();
  const id = tracker.start("Bullet-Ballet.mp4", now - 2000);
  tracker.update(id, 0, 100 * 1024 * 1024, now - 2000);
  tracker.update(id, 40 * 1024 * 1024, 100 * 1024 * 1024, now);

  let next = Infinity;
  const shown = (fields: Partial<Ui>) =>
    testVisible(
      frame(
        emptyView(),
        [],
        110,
        16,
        ui({
          sidebar_open: false,
          copy_mode: false,
          message: "",
          download_progress: tracker,
          animate: at => (next = Math.min(next, at)),
          ...fields,
        }),
      ),
    );
  const progress = shown({});
  expect(progress).toContain("↓  40%");
  expect(progress).toContain("Bullet-Ballet.mp4");
  expect(progress).toContain("M/s");
  expect(progress).toContain("00:");
  expect(next).toBeLessThan(Infinity);

  // An explicit notice or copy-mode hint takes precedence over the download chip while active.
  const notice = shown({ message: " Downloaded ~/Downloads/Bullet-Ballet.mp4", message_mark: "ok" });
  expect(notice).toContain(" ✓ Downloaded ~/Downloads/Bullet-Ballet.mp4 ");
  expect(notice).not.toContain("40%");

  const copy = shown({ copy_mode: true });
  expect(copy).toContain("SCROLL");
  expect(copy).not.toContain("Bullet-Ballet.mp4");
});

test("the home daemon's title items draw in the sidebar's title row; overlays leave it alone", () => {
  const view = new View(new Model(), new Selection());
  const titleLine = (state: Ui) => {
    const screen = new Terminal(100, 30);
    try {
      screen.feed(frame(view, [], 100, 30, state));
      return screen.text().split("\n")[0];
    } finally {
      screen.destroy();
    }
  };
  const plain = titleLine(ui({ sidebar_open: true, message: "", copy_mode: false }));
  const overlay = tricks.views([{ kind: "overlay", anchor: "top-right", lines: [[{ text: "Card" }]] }]);
  expect(titleLine(ui({ sidebar_open: true, tricks: overlay, message: "", copy_mode: false }))).toBe(plain);
  const item = titleLine(
    ui({
      sidebar_open: true,
      title_tricks: tricks.views([{ kind: "title", spans: [{ text: "●" }] }]),
      message: "",
      copy_mode: false,
    }),
  );
  const plus = item.indexOf("[ + ]");
  expect(plus).toBe(plain.indexOf("[ + ]"));
  expect(item.slice(plus - 3, plus)).toBe(" ● ");
});

test("a pressable title item is the first trick control, ahead of a pane's button", () => {
  const model = new Model(),
    selection = new Selection(),
    view = new View(model, selection);
  const id = model.newTab("");
  selection.reconcile(model);
  const terminal = {
    updateRender() {},
    hyperlinks: () => [],
    cursor: () => null,
    cursorStyle: () => "default",
    rows: () => "",
  };
  const pane = {
    id,
    label: "",
    cwd: "/tmp",
    command: "",
    brand: null,
    account: "",
    agent: agent({ provider: "claude", name: "Brand" }),
    restoring: "",
    terminal,
  } as unknown as Pane;
  const views = tricks.views([
    {
      kind: "decorate",
      surface: "pane",
      where: { id: `pane:${id}` },
      content: { kind: "button", spans: [{ text: "Go" }], action: "pane.go" },
    },
  ]);
  const controls: trickUi.Controls = { hits: [], focus: null };
  const state = ui({
    sidebar_open: true,
    tricks: views,
    title_tricks: tricks.views([{ kind: "title", spans: [{ text: "●" }], action: "home.dot" }]),
    trick_controls: controls,
    message: "",
    copy_mode: false,
  });
  frame(view, [pane], 120, 40, state);
  expect(controls.hits.map(hit => hit.action)).toEqual(["home.dot", "pane.go"]);
  expect(controls.hits[0].rect.y).toBe(0);
});

test("a title card covers overlays, panes and the sidebar, and stays below dialogs", () => {
  const view = new View(new Model(), new Selection()),
    card = tricks.view({
      kind: "title",
      spans: [{ text: "⇄" }],
      trick: "ask",
      card: {
        title: [{ text: "First contact" }],
        content: { kind: "button", spans: [{ text: "Refuse" }], action: "home.no", slot: "home.no" },
      },
    }) as tricks.Title;
  const area = new Rect(30, 1, 70, 29),
    placed = trickCard.place("ask", card.card!, new Rect(20, 0, 1, 1), area, 100, 30)!;
  const drawn = (extra: Partial<Ui>) => {
    const screen = new Terminal(100, 30),
      state = ui({
        sidebar_open: true,
        message: "",
        copy_mode: false,
        tricks: tricks.views([{ kind: "overlay", anchor: "top-left", lines: [[{ text: "x".repeat(60) }]] }]),
        title_tricks: [card],
        title_card: placed,
        ...extra,
      });
    try {
      const out = frame(view, [], 100, 30, state);
      screen.feed(out);
      return { rows: screen.text().split("\n"), out };
    } finally {
      screen.destroy();
    }
  };
  const { rows } = drawn({});
  expect(rows[1].slice(20, 22)).toBe("╭─");
  expect(rows[2].slice(20)).toStartWith("│ First contact");
  expect(rows[3].slice(20)).toStartWith("│ [ Refuse ]");
  expect(rows[2].slice(20 + placed.rect.w)).toContain("xxx");
  expect(drawn({ dialog: Dialog.init({ rename: 1 }, "Tab") }).rows.join("\n")).not.toContain("First contact");
  // A worktree card that merely hovers lies above it.
  expect(drawn({ worktree_card: { workspace: null, pinned: false } as any }).rows[2]).toContain("First contact");
  // Its button and × are for clicking, the rest of it isn't.
  const shape = (x: number, y: number) => drawn({ pointer: { x, y } }).out.match(/\x1b\]22;([^\x1b]*)/)![1],
    { x, y, w } = placed.rect;
  expect(shape(x + 3, y + 2)).toBe("pointer");
  expect(shape(x + w - 3, y + 1)).toBe("pointer");
  expect(shape(x + 3, y + 1)).toBe("default");
});

test("a card that is held or on top of it hides the pane's cursor", () => {
  const model = new Model(),
    selection = new Selection(),
    view = new View(model, selection),
    id = model.newTab("");
  selection.reconcile(model);
  const terminal = {
    updateRender() {},
    hyperlinks: () => [],
    cursor: () => ({ x: 0, y: 0 }),
    cursorStyle: () => "default",
    rows: () => "",
  };
  const pane = {
    id,
    label: "",
    cwd: "/tmp",
    command: "",
    brand: null,
    account: "",
    agent: agent({ provider: "claude", name: "Brand" }),
    restoring: "",
    terminal,
  } as unknown as Pane;
  const content: tricks.Card = { title: [{ text: "Ask" }], content: { kind: "text", spans: [{ text: "?" }] } };
  const at = (rect: Rect, held: boolean) => {
    const placed = trickCard.place("ask", content, null, new Rect(30, 1, 70, 29), 100, 30)!;
    const state = ui({ sidebar_open: true, message: "", copy_mode: false, title_card: { ...placed, rect, held } });
    return frame(view, [pane], 100, 30, state).lastIndexOf("\x1b[?25h") > 0;
  };
  expect(at(new Rect(60, 20, 10, 4), false)).toBe(true);
  expect(at(new Rect(60, 20, 10, 4), true)).toBe(false);
  expect(at(new Rect(0, 0, 60, 10), false)).toBe(false);
});

test("title items stay drawn but take no input over a dimmed sidebar or under a dialog", () => {
  const view = new View(new Model(), new Selection());
  const title = tricks.views([{ kind: "title", spans: [{ text: "●" }], action: "home.dot" }]);
  const drawn = (extra: Partial<Ui>) => {
    const controls: trickUi.Controls = { hits: [], focus: null },
      screen = new Terminal(100, 30);
    try {
      const state = ui({
        sidebar_open: true,
        title_tricks: title,
        trick_controls: controls,
        message: "",
        copy_mode: false,
        ...extra,
      });
      screen.feed(frame(view, [], 100, 30, state));
      return { row: screen.text().split("\n")[0], actions: controls.hits.map(hit => hit.action) };
    } finally {
      screen.destroy();
    }
  };
  expect(drawn({}).actions).toEqual(["home.dot"]);
  for (const extra of [{ no_workspace: { focused: false } }, { dialog: Dialog.init({ rename: 1 }, "Tab") }]) {
    const { row, actions } = drawn(extra);
    expect(row).toContain("● [ + ]");
    expect(actions).toEqual([]);
  }
});
