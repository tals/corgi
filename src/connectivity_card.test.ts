import { expect, test } from "bun:test";
import {
  Hover,
  AddPort,
  draw,
  portAt,
  buttonAt,
  addHit,
  pointerShape,
  probe_debounce_ms,
  type Card,
} from "./connectivity_card";
import type { Forward } from "./port_forwards";
import { aim_ms } from "./menu_aim";
import { Stats } from "./connection_stats";
import { Rect } from "./layout";
import { Terminal } from "./pane/terminal";
import { Writer } from "./text";
import * as sidebar from "./sidebar";
import * as builds from "./machine_build";

const connection = (name: string) => ({ name, stats: new Stats(), description: () => "online" });

test("connection hover waits one second, follows its machine, and stays open over the card", () => {
  const hover = new Hover(),
    atlas = connection("atlas"),
    borealis = connection("borealis");
  const header = { machine: "atlas", rect: new Rect(2, 2, 34, 1) };
  atlas.stats.answer(20, false, 1000);
  atlas.stats.answer(40, false, 1000);
  hover.move(header, 20, 2, 1000);
  hover.move(header, 25, 2, 1500);
  expect(hover.update(atlas, 120, 40, 1999)).toBeNull();
  expect(hover.due()).toBe(2000);
  const card = hover.update(atlas, 120, 40, 2000)!;
  expect(card.lines[0].text).toBe("atlas · online");
  expect(card.lines.some(line => line.text === "Response  30 ms ± 10 ms (peak 40 ms)")).toBe(true);
  hover.move(null, card.rect.x + 3, card.rect.y + 2, 2100);
  expect(hover.machine).toBe("atlas");
  hover.move({ machine: "borealis", rect: new Rect(2, 7, 34, 1) }, 20, 7, 2200);
  expect(hover.update(borealis, 120, 40, 3199)).toBeNull();
  expect(hover.update(borealis, 120, 40, 3200)?.lines[0].text).toBe("borealis · online");
  hover.move(null, 0, 0, 3300);
  expect(hover.card).toBeNull();
  expect(hover.due()).toBe(Infinity);
  hover.clear();
  expect(hover.update(borealis, 120, 40, 5000)).toBeNull();
});

test("connection card stays on screen and omits the developer controls and noisy footer", () => {
  for (const [cols, rows] of [
    [120, 40],
    [80, 24],
    [40, 12],
  ]) {
    const hover = new Hover(),
      endpoint = connection("atlas");
    hover.move({ machine: "atlas", rect: new Rect(2, rows - 3, 34, 1) }, 20, rows - 3, 0);
    const card = hover.update(endpoint, cols, rows, 1000)!;
    expect(card.rect.x + card.rect.w).toBeLessThanOrEqual(cols);
    expect(card.rect.y + card.rect.h).toBeLessThanOrEqual(rows);
    const w = new Writer(),
      terminal = new Terminal(cols, rows);
    try {
      draw(w, card);
      terminal.feed(w.buffered());
      expect(terminal.text()).toContain("atlas · online");
      expect(terminal.text()).toContain("Response  —");
      expect(terminal.text()).not.toMatch(/Last data|s \/ cell|Stall after|network policy|Network policy|Developer/);
    } finally {
      terminal.destroy();
    }
  }
});

test("machine header hover follows repeated groups, scrolling, and resources layout", () => {
  const names = ["atlas", "local", "atlas", "borealis"];
  for (const resources of [true, false])
    for (const offset of [0, 1, 2]) {
      const side = sidebar.View.init(120, 50, true, 0, 0).withWidth(40).withWorkspaces(4, offset, names);
      side.resources.enabled = resources;
      for (let i = offset; i < offset + side.workspaceCapacity(); i++) {
        const y = side.workspaceY(i) - 1;
        expect(sidebar.machineHeaderAt(side, 10, y)?.machine).toBe(names[i]);
        expect(sidebar.machineHeaderAt(side, 10, y + 1)).toBeNull();
        expect(sidebar.machineHeaderAt(side, 45, y)).toBeNull();
      }
    }
});

test("machine hover includes the actual daemon release and update detail beside a mismatch", () => {
  const hover = new Hover();
  const endpoint = {
    ...connection("work"),
    daemonVersion: { version: "0.0.1", commit: "12345678", source_hash: "" },
    updateProgress: { message: "Installing…", detail: "Handing off the running daemon" },
  };
  hover.move({ machine: "work", rect: new Rect(2, 2, 24, 1) }, 5, 2, 0);
  const lines = hover.update(endpoint, 100, 40, 1000)!.lines.map(line => line.text);
  expect(lines).toContain("Version mismatch");
  expect(lines).toContain("Daemon   0.0.1 · 1234567");
  expect(lines).toContain("Viewer   " + builds.label(builds.viewer));
  expect(lines).toContain("Handing off the running daemon");
});

const forward = (port: number, local = port, open = 0): Forward => ({
  host: "localhost",
  port,
  local,
  url: `http://localhost:${local}/`,
  open,
  failure: null,
  realized: true,
});
function screen(card: Card, cols = 120, rows = 40): string {
  const w = new Writer(),
    terminal = new Terminal(cols, rows);
  try {
    draw(w, card);
    terminal.feed(w.buffered());
    return terminal.text();
  } finally {
    terminal.destroy();
  }
}

test("an SSH machine's card lists its forwarded ports, or says how one comes", () => {
  const hover = new Hover(),
    atlas = connection("atlas");
  hover.move({ machine: "atlas", rect: new Rect(2, 2, 34, 1) }, 20, 2, 0);
  const empty = hover.update(atlas, 120, 40, 1000, [])!;
  expect(screen(empty)).toContain("Forwarded ports");
  expect(screen(empty)).toContain("+ Forward port");
  expect(screen(empty)).toContain("Open a localhost link from this machine, or forward a port");
  hover.clear();
  hover.move({ machine: "atlas", rect: new Rect(2, 2, 34, 1) }, 20, 2, 0);
  const refused = { ...forward(3000, 49152), failure: "refused" as const };
  const card = hover.update(atlas, 120, 40, 1000, [
    { forward: forward(5173, 5173, 2), name: "vite" },
    { forward: refused, name: "" },
  ])!;
  const text = screen(card);
  expect(text).toMatch(/5173 {2}vite +→ localhost:5173 +2 open/);
  expect(text).toMatch(/3000 +→ localhost:49152 +nothing listening/);
  expect(text).toContain("↑↓ or click to select");
  // The details lose nothing to the ports.
  expect(text).toContain("Response  —");
  expect(card.rect.y + card.rect.h).toBeLessThanOrEqual(40);
});

test("the machine card holds open as the resource card does: hover selects, a click or arrow holds it", () => {
  const hover = new Hover(),
    atlas = connection("atlas"),
    header = { machine: "atlas", rect: new Rect(1, 2, 30, 1) };
  const ports = [5173, 3000, 8080].map(port => ({ forward: forward(port), name: "" }));
  hover.move(header, 20, 2, 0);
  let card = hover.update(atlas, 120, 40, 1000, ports)!;
  const rowY = (i: number) => card.rect.y + card.rect.h - 4 - card.ports!.room + i;
  expect(card.ports!.room).toBe(3);
  // Hovering a port selects it, held or not.
  hover.move(null, card.rect.x + 5, rowY(1), 1100);
  expect(hover.selected).toBe(ports[1].forward);
  expect(portAt(card, card.rect.x + 5, rowY(1))).toBe(ports[1].forward);
  expect(portAt(card, card.rect.x, rowY(1))).toBeNull();
  expect(buttonAt(card, card.rect.x + card.rect.w - 5, card.rect.y + card.rect.h - 3)).toBeNull();
  hover.pin();
  expect(hover.pinned).toBe(true);
  expect(hover.selected).toBe(ports[1].forward);
  hover.step(1);
  hover.step(1);
  expect(hover.selected).toBe(ports[2].forward);
  // Held, the pointer leaving doesn't close it.
  hover.move(null, 100, 30, 1200);
  card = hover.update(atlas, 120, 40, 1300, ports)!;
  expect(card.ports!.pinned).toBe(true);
  const bar = card.rect.y + card.rect.h - 3,
    text = screen(card);
  expect(text).toContain("http://localhost:8080/");
  expect(text).toContain("›  8080");
  expect(text).not.toContain("›  5173");
  expect(text).toContain("↵ edit   o open   x stop");
  expect(text).toContain("↑↓ select   ↵ edit   o open   x stop   f forward   esc close");
  expect(text).toContain(" f   + Forward port ");
  expect(buttonAt(card, card.rect.x + card.rect.w - 4, bar)).toBe("stop");
  expect(buttonAt(card, card.rect.x + card.rect.w - 13, bar)).toBe("open");
  expect(buttonAt(card, card.rect.x + card.rect.w - 22, bar)).toBe("edit");
  // Clicking the `f` keycap beside `+ Forward port` also hits "add".
  const headingY = card.rect.y + card.rect.h - 7 - card.ports!.room + 1;
  expect(buttonAt(card, card.rect.x + card.rect.w - 21, headingY)).toBe("add");
  // A stopped port leaves its row empty: the card keeps its size and place.
  const rect = card.rect;
  card = hover.update(atlas, 120, 40, 1400, ports.slice(0, 2))!;
  expect(card.rect).toEqual(rect);
  expect(hover.selected).toBe(ports[0].forward);
  // The last one stopped lets it go, in the same box.
  card = hover.update(atlas, 120, 40, 1500, [])!;
  expect(card.rect).toEqual(rect);
  expect(hover.pinned).toBe(false);
  expect(screen(card)).toContain("Open a localhost link");
});

test("more ports than the card has room for scroll with the selection", () => {
  const hover = new Hover(),
    atlas = connection("atlas");
  const ports = Array.from({ length: 9 }, (_, i) => ({ forward: forward(3000 + i), name: "" }));
  hover.move({ machine: "atlas", rect: new Rect(1, 2, 30, 1) }, 20, 2, 0);
  hover.update(atlas, 120, 40, 1000, ports);
  hover.pin();
  for (let i = 0; i < 8; i++) hover.step(1);
  const card = hover.update(atlas, 120, 40, 1100, ports)!;
  expect(card.ports!.room).toBe(6);
  expect(card.ports!.offset).toBe(3);
  expect(screen(card)).toContain("3008");
  expect(screen(card)).not.toContain(" 3002 ");
});

test("the pointer heading from the header to the card keeps it a moment", () => {
  const hover = new Hover(),
    atlas = connection("atlas"),
    header = { machine: "atlas", rect: new Rect(1, 2, 30, 1) };
  hover.move(header, 28, 2, 0);
  const card = hover.update(atlas, 120, 40, 1000, [])!;
  expect(card.rect.x).toBe(31);
  // Down and right, toward the card, over rows that aren't the header.
  hover.move(null, 29, 3, 1100);
  expect(hover.card).not.toBeNull();
  expect(hover.expire(1100 + aim_ms - 1)).toBe(false);
  // Resting short of it, the card goes.
  expect(hover.expire(1100 + aim_ms)).toBe(true);
  expect(hover.card).toBeNull();
  // Straight down isn't toward it.
  hover.move(header, 10, 2, 2000);
  hover.update(atlas, 120, 40, 3000, []);
  hover.move(null, 10, 5, 3100);
  expect(hover.card).toBeNull();
});

test("a detail line that comes while the card is open keeps its box, the details cut short instead", () => {
  const hover = new Hover(),
    atlas: any = connection("atlas");
  hover.move({ machine: "atlas", rect: new Rect(1, 2, 30, 1) }, 20, 2, 0);
  const before = hover.update(atlas, 120, 40, 1000, [])!;
  atlas.updateError = "disk full";
  const after = hover.update(atlas, 120, 40, 2500, [])!;
  expect(after.lines.length).toBe(before.lines.length + 1);
  expect(after.rect).toEqual(before.rect);
  expect(screen(after)).toContain("Update failed · disk full");
  expect(screen(after)).toContain("Forwarded ports");
  // A first port fits in the reserved empty row without shrinking details above,
  // and additional ports added while open stay visible together inside the same box.
  const first = forward(5173),
    second = forward(4321, 8080);
  const ported = hover.update(atlas, 120, 40, 2600, [{ forward: first, name: "vite" }])!;
  expect(ported.rect).toEqual(before.rect);
  expect(screen(ported)).toMatch(/5173 {2}vite/);
  const two = hover.update(atlas, 120, 40, 2700, [
    { forward: first, name: "vite" },
    { forward: second, name: "" },
  ])!;
  expect(two.rect).toEqual(before.rect);
  expect(two.ports!.room).toBe(2);
  expect(screen(two)).toContain("5173");
  expect(screen(two)).toContain("4321");
});

test("manual port forward button opens an inline form with default local port preview and editable override", () => {
  const hover = new Hover(),
    atlas = connection("atlas"),
    header = { machine: "atlas", rect: new Rect(1, 2, 30, 1) };
  hover.move(header, 20, 2, 0);
  const before = hover.update(atlas, 120, 40, 1000, [])!;
  const headingY = before.rect.y + before.rect.h - 7;
  const btnX = before.rect.x + before.rect.w - 4;
  expect(buttonAt(before, btnX, headingY)).toBe("add");
  expect(pointerShape(before, btnX, headingY)).toBe("pointer");

  // Opening the inline form pins the card and keeps its exact box.
  expect(hover.beginAdd()).toBe(true);
  let card = hover.update(atlas, 120, 40, 1010, [])!;
  expect(card.rect).toEqual(before.rect);
  expect(card.ports!.pinned).toBe(true);
  expect(screen(card)).toContain("▸ localhost:…");
  expect(buttonAt(card, btnX, headingY)).toBeNull();

  // Typing one port shows it as the default local port right away and schedules a debounced probe.
  const adding = hover.adding!;
  for (const digit of "4321") adding.key(null, digit, 1020);
  expect(adding.due()).toBe(1020 + probe_debounce_ms);
  expect(adding.takeProbe(1020 + probe_debounce_ms - 1)).toBeNull();
  expect(adding.takeProbe(1020 + probe_debounce_ms)).toEqual({ key: "4321:", port: 4321, local: null });
  card = hover.update(atlas, 120, 40, 1050, [])!;
  expect(screen(card)).toContain("▸ localhost:4321");

  // When the probe finds 4321 taken locally, the preview updates to the port we will actually use.
  expect(
    adding.applySuggestion("4321:", {
      port: 4321,
      local: 4322,
      state: "busy",
      exists: false,
      existing_local: null,
    }),
  ).toBe(true);
  card = hover.update(atlas, 120, 40, 1130, [])!;
  const busyText = screen(card);
  expect(busyText).toContain("▸ localhost:4322");
  expect(busyText).toContain("(4321 in use)");
  expect(adding.validate()).toEqual({ port: 4321, local: null, preferred: 4322 });

  // Tab opens the local port field prefilled and selected so typing immediately replaces it.
  adding.key("tab", "", 1140);
  expect(adding.local_open).toBe(true);
  expect(adding.focus).toBe("local");
  expect(adding.local).toBe("4322");
  expect(adding.local_selected).toBe(true);
  expect(adding.custom).toBe(false);
  card = hover.update(atlas, 120, 40, 1150, [])!;
  expect(screen(card)).toContain("▾ localhost:[4322");

  // Typing a custom local port replaces the selected default and marks it custom.
  for (const digit of "8080") adding.key(null, digit, 1160);
  expect(adding.local).toBe("8080");
  expect(adding.custom).toBe(true);
  expect(adding.validate()).toEqual({ port: 4321, local: 8080, preferred: null });

  // A conflict on an explicit custom local port surfaces "in use" and disables submit button styling.
  expect(adding.takeProbe(1160 + probe_debounce_ms)).toEqual({ key: "4321:8080", port: 4321, local: 8080 });
  adding.applySuggestion("4321:8080", {
    port: 4321,
    local: null,
    state: "conflict",
    exists: false,
    existing_local: null,
  });
  expect(adding.canSubmit()).toBe(false);
  card = hover.update(atlas, 120, 40, 1270, [])!;
  expect(screen(card)).toContain("in use");

  // Clearing the custom local port reverts to automatic default, and Shift+Tab collapses back.
  adding.key("clear", "", 1280);
  expect(adding.custom).toBe(false);
  adding.key("backtab", "", 1290);
  expect(adding.focus).toBe("remote");
  expect(adding.local_open).toBe(false);

  // Cursor placement and mouse hit-testing on the add bar.
  card = hover.update(atlas, 120, 40, 1300, [])!;
  const w = new Writer();
  const cursor = draw(w, card);
  expect(cursor).not.toBeNull();
  const bar = card.rect.y + card.rect.h - 3;
  expect(cursor!.y).toBe(bar);
  expect(addHit(card, cursor!.x, bar)?.kind).toBe("remote");
  expect(pointerShape(card, cursor!.x, bar)).toBe("text");
  expect(addHit(card, card.rect.x + card.rect.w - 4, bar)?.kind).toBe("submit");
  expect(pointerShape(card, card.rect.x + card.rect.w - 4, bar)).toBe("pointer");
});

test("AddPort supports colon jump, paste formats, validation errors, and immediate openForAdd", () => {
  const adding = new AddPort();
  expect(adding.validate()).toBeNull();
  expect(adding.error).toContain("1–65535");

  // Typing remote:local jumps straight to the local field on ":", both one key at a time and grouped.
  for (const ch of "3000:9000") adding.key(null, ch, 10);
  expect(adding.remote).toBe("3000");
  expect(adding.local).toBe("9000");
  expect(adding.local_open).toBe(true);
  expect(adding.custom).toBe(true);
  expect(adding.validate()).toEqual({ port: 3000, local: 9000, preferred: null });

  const grouped = new AddPort();
  grouped.key(null, "3000:9000", 10);
  expect([grouped.remote, grouped.local, grouped.custom]).toEqual(["3000", "9000", true]);

  // Out-of-range port produces a validation error.
  const bad = new AddPort();
  for (const ch of "99999") bad.key(null, ch, 10);
  expect(bad.validate()).toBeNull();
  expect(bad.error).toContain("65535");

  // Pasting pairs and URLs fills the form cleanly.
  const pair = new AddPort();
  pair.paste("5173:8081", 20);
  expect([pair.remote, pair.local, pair.custom]).toEqual(["5173", "8081", true]);

  const fromUrl = new AddPort();
  fromUrl.paste("http://localhost:4317/dashboard", 30);
  expect([fromUrl.remote, fromUrl.custom]).toEqual(["4317", false]);

  // openForAdd skips the 1-second hover delay and opens pinned in add mode.
  const hover = new Hover(),
    atlas = connection("atlas");
  hover.openForAdd({ machine: "atlas", rect: new Rect(1, 2, 30, 1) }, 500);
  const card = hover.update(atlas, 120, 40, 500, [])!;
  expect(card.ports?.pinned).toBe(true);
  expect(card.ports?.adding).not.toBeNull();
  // Cancelling with pointer outside closes the card when empty.
  hover.cancelAdd();
  expect(hover.card).toBeNull();
});

test("card draws rounded popover chrome and keeps its divider inside on short 12-row screens", () => {
  const hover = new Hover(),
    atlas = connection("atlas"),
    ports = Array.from({ length: 6 }, (_, i) => ({ forward: forward(3000 + i), name: "" }));
  hover.move({ machine: "atlas", rect: new Rect(1, 2, 24, 1) }, 10, 2, 0);
  const card = hover.update(atlas, 80, 12, 1000, ports)!;
  expect(card.rect.h).toBe(10);
  expect(card.ports!.room).toBeLessThanOrEqual(2);
  const rows = screen(card, 80, 12).split("\n");
  // Nothing draws above or below the card's rect.
  for (let y = 0; y < card.rect.y; y++) expect(rows[y].trim()).toBe("");
  for (let y = card.rect.y + card.rect.h; y < rows.length; y++) expect(rows[y].trim()).toBe("");
  const top = rows[card.rect.y].slice(card.rect.x, card.rect.x + card.rect.w);
  const bottom = rows[card.rect.y + card.rect.h - 1].slice(card.rect.x, card.rect.x + card.rect.w);
  expect(top).toBe(`╭${"─".repeat(card.rect.w - 2)}╮`);
  expect(bottom).toBe(`╰${"─".repeat(card.rect.w - 2)}╯`);
  // Interior rows keep vertical borders intact, including pinned bars and the joined section divider.
  hover.pin();
  const pinned = hover.update(atlas, 80, 12, 1010, ports)!;
  const pinnedRows = screen(pinned, 80, 12).split("\n");
  const divider = pinnedRows.find(row => row.includes("├"));
  expect(divider?.slice(pinned.rect.x, pinned.rect.x + pinned.rect.w)).toBe(`├${"─".repeat(pinned.rect.w - 2)}┤`);
  const barRow = pinnedRows[pinned.rect.y + pinned.rect.h - 3];
  expect(barRow[pinned.rect.x]).toBe("│");
  expect(barRow[pinned.rect.x + pinned.rect.w - 1]).toBe("│");
});

test("card still exposes manual port forwarding without a desktop browser and omits the open action", () => {
  const hover = new Hover(),
    atlas = connection("atlas"),
    header = { machine: "atlas", rect: new Rect(1, 2, 30, 1) };
  hover.move(header, 10, 2, 0);
  const empty = hover.update(atlas, 120, 40, 1000, [], false)!;
  const emptyText = screen(empty);
  expect(emptyText).toContain("Forwarded ports");
  expect(emptyText).toContain("+ Forward port");
  expect(emptyText).toContain("Forward a remote port to localhost on this computer");

  const ports = [{ forward: forward(5173, 5173), name: "vite" }];
  hover.update(atlas, 120, 40, 1010, ports, false);
  hover.pin();
  const pinned = hover.update(atlas, 120, 40, 1020, ports, false)!;
  const pinnedText = screen(pinned);
  expect(pinnedText).toContain("localhost:5173");
  expect(pinnedText).toContain("›  5173");
  expect(pinnedText).toContain("↵ edit   x stop");
  expect(pinnedText).not.toContain("o open");
  const bar = pinned.rect.y + pinned.rect.h - 3;
  expect(buttonAt(pinned, pinned.rect.x + pinned.rect.w - 4, bar)).toBe("stop");
  expect(buttonAt(pinned, pinned.rect.x + pinned.rect.w - 13, bar)).toBe("edit");
  expect(buttonAt(pinned, pinned.rect.x + pinned.rect.w - 22, bar)).toBeNull();
});

test("card shows jump-to-pane when a forwarded port belongs to a live pane and separates status bar with an underline", () => {
  const hover = new Hover(),
    atlas = connection("atlas"),
    header = { machine: "atlas", rect: new Rect(1, 2, 30, 1) };
  const ports = [
    { forward: forward(5173, 5173), name: "vite", pane: 7, place: "webapp › dev server" },
    { forward: forward(4321, 8080), name: "docs", pane: null, place: null },
  ];
  hover.move(header, 10, 2, 0);
  hover.update(atlas, 120, 40, 1000, ports, true);
  hover.pin();
  const withPane = hover.update(atlas, 120, 40, 1010, ports, true)!;
  const w = new Writer();
  draw(w, withPane);
  const raw = w.buffered();
  const bar = withPane.rect.y + withPane.rect.h - 3;
  // Status bar gets an underline separator on the spacer row directly above it.
  expect(raw).toContain(`\x1b[${bar};${withPane.rect.x + 2}H`);
  expect(raw).toContain("\x1b[4m");

  const withPaneText = screen(withPane);
  expect(withPaneText).toContain("›  5173");
  expect(withPaneText).toContain("http://localhost:5173/ · webapp › dev");
  expect(withPaneText).toContain("↵ edit  o open  g pane  x stop");
  expect(withPaneText).toContain("↑↓ select  ↵ edit  o open  g pane  x stop  f forward  esc close");
  expect(buttonAt(withPane, withPane.rect.x + withPane.rect.w - 4, bar)).toBe("stop");
  expect(buttonAt(withPane, withPane.rect.x + withPane.rect.w - 12, bar)).toBe("go");
  expect(buttonAt(withPane, withPane.rect.x + withPane.rect.w - 20, bar)).toBe("open");
  expect(buttonAt(withPane, withPane.rect.x + withPane.rect.w - 28, bar)).toBe("edit");

  // Without a desktop browser, Enter still edits and g jumps to the serving pane.
  const headless = hover.update(atlas, 120, 40, 1020, ports, false)!;
  const headlessText = screen(headless);
  expect(headlessText).toContain("localhost:5173 · webapp › dev server");
  expect(headlessText).toContain("↵ edit   g pane   x stop");
  expect(headlessText).toContain("↑↓ select   ↵ edit   g pane   x stop   f forward   esc close");
  expect(buttonAt(headless, headless.rect.x + headless.rect.w - 13, bar)).toBe("go");
  expect(buttonAt(headless, headless.rect.x + headless.rect.w - 22, bar)).toBe("edit");

  // Stepping to a port without a pane hides the jump-to-pane action.
  hover.step(1);
  const withoutPane = hover.update(atlas, 120, 40, 1030, ports, true)!;
  const withoutPaneText = screen(withoutPane);
  expect(withoutPaneText).not.toContain("g pane");
  expect(withoutPaneText).toContain("↵ edit   o open   x stop");
});

test("AddPort toggleLocal collapses custom overrides and paste handles queries and portless URLs", () => {
  const a = new AddPort();
  a.paste("3000:8080", 0);
  expect(a.local_open).toBe(true);
  expect(a.custom).toBe(true);
  // Clicking the collapse triangle reverts custom local back to auto and focuses remote.
  a.toggleLocal(10);
  expect(a.local_open).toBe(false);
  expect(a.custom).toBe(false);
  expect(a.focus).toBe("remote");
  expect(a.validate()).toEqual({ port: 3000, local: null, preferred: null });

  const b = new AddPort();
  b.paste("localhost:3000?tab=1", 0);
  expect(b.remote).toBe("3000");

  const c = new AddPort();
  c.paste("http://127.0.0.1/", 0);
  expect(c.remote).toBe("80");

  const d = new AddPort();
  d.paste("https://[::1]/login", 0);
  expect(d.remote).toBe("443");

  const e = new AddPort();
  e.paste("http://[::1]:5173/app", 0);
  expect(e.remote).toBe("5173");
});

test("editing a forwarded port prefills local and remote, keeps the row highlighted, and validates conflicts", () => {
  const hover = new Hover(),
    atlas = connection("atlas"),
    header = { machine: "atlas", rect: new Rect(1, 2, 30, 1) };
  const ports = [
    { forward: forward(5173, 5173), name: "vite" },
    { forward: forward(4321, 8080), name: "docs" },
  ];
  hover.move(header, 10, 2, 0);
  hover.update(atlas, 120, 40, 1000, ports);
  hover.pin(ports[1].forward);

  // Opening edit prefills remote and selects local, keeping the edited row marked with ›.
  expect(hover.beginEdit(hover.selected, 1010)).toBe(true);
  const editing = hover.adding!;
  expect(editing.editing).toBe(ports[1].forward);
  expect(editing.dirty).toBe(false);
  expect(editing.remote).toBe("4321");
  expect(editing.local).toBe("8080");
  expect(editing.local_open).toBe(true);
  expect(editing.local_selected).toBe(true);
  expect(editing.custom).toBe(true);
  expect(editing.focus).toBe("local");
  expect(editing.actionLabel()).toBe("save");

  let card = hover.update(atlas, 120, 40, 1020, ports)!;
  let rendered = screen(card);
  expect(rendered).toContain("›  4321");
  expect(rendered).not.toContain("›  5173");
  expect(rendered).toContain("▾ localhost:[8080");
  expect(rendered).toContain("↵ save");

  // Clearing local reverts to auto and stays empty even when a suggestion returns.
  editing.key("backspace", "", 1030);
  expect(editing.dirty).toBe(true);
  expect(editing.local).toBe("");
  expect(editing.custom).toBe(false);
  expect(editing.takeProbe(1030 + probe_debounce_ms)).toEqual({ key: "4321:", port: 4321, local: null });
  editing.applySuggestion("4321:", { port: 4321, local: 4321, state: "same", exists: false, existing_local: null });
  expect(editing.local).toBe("");
  expect(editing.validate()).toEqual({ port: 4321, local: null, preferred: 4321 });

  // Switching to remote and colliding with another existing forward disables submit with "already forwarded".
  editing.key("tab", "", 1150);
  expect(editing.focus).toBe("remote");
  editing.key("clear", "", 1160);
  for (const ch of "5173") editing.key(null, ch, 1170);
  expect(editing.takeProbe(1170 + probe_debounce_ms)).toEqual({ key: "5173:", port: 5173, local: null });
  editing.applySuggestion("5173:", { port: 5173, local: null, state: "conflict", exists: true, existing_local: 5173 });
  expect(editing.canSubmit()).toBe(false);
  card = hover.update(atlas, 120, 40, 1250, ports)!;
  rendered = screen(card);
  expect(rendered).toContain("already forwarded");

  // Cancelling edit keeps the edited port selected in pinned mode.
  hover.cancelAdd();
  expect(hover.adding).toBeNull();
  expect(hover.pinned).toBe(true);
  expect(hover.selected).toBe(ports[1].forward);

  // Editing an auto (same-port) forward: deselecting + no-op Delete/Backspace stays clean,
  // and a late probe reply does not clobber the user's deselected caret.
  hover.pin(ports[0].forward);
  expect(hover.beginEdit(hover.selected, 2000)).toBe(true);
  const autoEdit = hover.adding!;
  expect(autoEdit.custom).toBe(false);
  expect(autoEdit.dirty).toBe(false);
  autoEdit.key("right", "", 2010);
  expect(autoEdit.local_selected).toBe(false);
  expect(autoEdit.local_caret).toBe(4);
  autoEdit.key("delete", "", 2020);
  expect(autoEdit.dirty).toBe(false);
  expect(autoEdit.custom).toBe(false);
  autoEdit.key("home", "", 2025);
  autoEdit.key("backspace", "", 2030);
  expect(autoEdit.dirty).toBe(false);
  expect(autoEdit.custom).toBe(false);
  expect(autoEdit.takeProbe(2030 + probe_debounce_ms)).toEqual({ key: "5173:", port: 5173, local: null });
  autoEdit.applySuggestion("5173:", { port: 5173, local: 5173, state: "same", exists: false, existing_local: null });
  expect(autoEdit.local_selected).toBe(false);
  expect(autoEdit.local_caret).toBe(0);

  // If the probe resolves to a different fallback port while deselected, the displayed local
  // value updates to stay in sync with validate() while keeping the user's deselected caret.
  const busyAdd = new AddPort();
  for (const ch of "4321") busyAdd.key(null, ch, 10);
  busyAdd.key("tab", "", 20);
  busyAdd.key("right", "", 30);
  expect(busyAdd.local).toBe("4321");
  expect(busyAdd.local_selected).toBe(false);
  expect(busyAdd.local_caret).toBe(4);
  busyAdd.applySuggestion("4321:", { port: 4321, local: 4322, state: "busy", exists: false, existing_local: null });
  expect(busyAdd.local).toBe("4322");
  expect(busyAdd.local_selected).toBe(false);
  expect(busyAdd.local_caret).toBe(4);
  expect(busyAdd.validate()).toEqual({ port: 4321, local: null, preferred: 4322 });
});

test("pinned card buttons and rows stay strictly inside the border on minimum 32-column screens", () => {
  const hover = new Hover(),
    atlas = connection("atlas"),
    ports = [{ forward: forward(15432, 25432), name: "postgres", pane: 7, place: "db › server" }];
  hover.move({ machine: "atlas", rect: new Rect(1, 2, 16, 1) }, 5, 2, 0);
  hover.update(atlas, 32, 24, 1000, ports, true);
  hover.pin();
  const card = hover.update(atlas, 32, 24, 1010, ports, true)!;
  expect(card.rect.w).toBe(30);
  const rows = screen(card, 32, 24).split("\n");
  // Nothing draws outside the card's left or right border on any row.
  for (let y = card.rect.y; y < card.rect.y + card.rect.h; y++) {
    expect(rows[y].slice(0, card.rect.x).trim()).toBe("");
    expect(rows[y].slice(card.rect.x + card.rect.w).trim()).toBe("");
    if (y > card.rect.y && y < card.rect.y + card.rect.h - 1 && !rows[y].includes("├")) {
      expect(rows[y][card.rect.x]).toBe("│");
      expect(rows[y][card.rect.x + card.rect.w - 1]).toBe("│");
    }
  }
  const bar = card.rect.y + card.rect.h - 3;
  // Every cell outside the card's rect returns null for buttonAt.
  expect(buttonAt(card, card.rect.x - 1, bar)).toBeNull();
  expect(buttonAt(card, card.rect.x, bar)).toBeNull();
  expect(buttonAt(card, card.rect.x + card.rect.w - 4, bar)).toBe("stop");
});
