import * as viewerRef from "./viewer_ref";
import { expect, spyOn, test } from "bun:test";
import { Controller } from "./controller";
import { Picker } from "./agent_navigation";
import { transport } from "./fixtures/transport";
import { Rect } from "./layout";
import { View, entry, workspaceEntry, resourceAt, type Section } from "./sidebar";
import { Writer } from "./text";
import * as sidebarFocus from "./sidebar_focus";

test("archived workspaces fold at the bottom, scroll independently, and do not overlap active rows", () => {
  const active = Array.from({ length: 20 }, (_, i) =>
    workspaceEntry({ id: viewerRef.workspace(1, i + 1), name: `Active ${i}`, cwd: "", active: i === 0 }),
  );
  const archived = Array.from({ length: 32 }, (_, i) => ({
    id: viewerRef.workspace(1, i + 100),
    name: `Archive ${i}`,
    active: false,
  }));
  for (const rows of [13, 16, 24, 50])
    for (const enabled of [true, false]) {
      let v = View.init(100, rows, true, 0, 0);
      v.resources = { enabled };
      v = v.withArchives(archived.length, false, 0).withWorkspaces(active.length, 0);
      expect(v.archivedHeader()).toBe(v.middle() - 2);
      expect(v.hit(3, v.archivedHeader()!)).toEqual({ tag: "archives" });
      const closed = new Writer();
      v.draw(closed, [], active, archived);
      expect(closed.buffered()).toContain("▸ 32 archived");
      expect(closed.buffered()).not.toContain("Archive 0");
      v = v.withArchives(archived.length, true, 100).withWorkspaces(active.length, 0);
      const header = v.archivedHeader()!;
      for (let slot = 0; slot < v.workspaceCapacity(); slot++)
        expect(2 + slot * v.workspaceRows() + 1).toBeLessThan(header);
      for (let row = 0; row < v.archivedCapacity() * 3; row++) {
        const y = header + 1 + row;
        expect(v.hit(3, y)).toEqual({ tag: "archived_workspace", workspace: v.archived_offset + Math.floor(row / 3) });
        expect(resourceAt(v, active, 3, y)).toBeNull();
        expect(v.workspaceDrop(3, y)).toBeNull();
        expect(y).toBeLessThan(v.middle() - 1);
      }
      const expanded = new Writer();
      v.draw(expanded, [], active, archived);
      expect(expanded.buffered()).toContain("▾ 32 archived");
      expect(expanded.buffered()).toContain("Archive 31");
    }
});

test("sidebar geometry preserves compact, search, width, panel and drawer boundaries", () => {
  // The controller computes the geometry without a view.
  const width = (cols: number, rows: number, open: boolean, searching: boolean, preferred: number) =>
    View.fitWidth(cols, View.widthFor(cols, open, rows, searching), preferred);
  // Open from 64 columns, or 40 while searching, on 13 rows or more.
  expect(width(63, 13, true, false, 28)).toBe(0);
  expect(width(64, 13, true, false, 28)).toBe(28);
  expect(width(64, 12, true, true, 28)).toBe(0);
  expect(width(39, 13, false, true, 28)).toBe(0);
  expect(width(40, 13, false, true, 28)).toBe(20);
  // At least 20 wide, and at least 20 columns left for the panes.
  expect(width(47, 13, true, true, 28)).toBe(27);
  expect(width(160, 48, true, false, 300)).toBe(140);
  expect(width(160, 48, true, false, 0)).toBe(20);
  // Panes start past the sidebar, or at the edge under a drawer, and leave a panel its columns.
  expect(View.paneArea(80, 24, 28, 40, null)).toEqual(new Rect(28, 1, 12, 23));
  expect(View.paneArea(80, 24, 28, 40, "agents")).toEqual(new Rect(0, 1, 40, 23));
  expect(View.paneArea(80, 0, 28, 200, null)).toEqual(new Rect(28, 1, 0, 0));
  // A view agrees at every boundary.
  for (const cols of [0, 19, 39, 40, 47, 63, 64, 80, 160])
    for (const rows of [0, 12, 13, 48])
      for (const open of [false, true])
        for (const searching of [false, true])
          for (const preferred of [0, 19, 20, 28, 300]) {
            const expected = width(cols, rows, open, searching, preferred);
            const view = View.init(cols, rows, open, 0, 0)
              .withSearch(searching ? { text: "", cursor: 0, selection: null } : null)
              .withWidth(preferred);
            expect(view.width).toBe(expected);
            for (const drawer of [null, "agents", "workspaces"] as const)
              for (const panel of [0, 40, 200]) {
                view.drawer = drawer;
                expect(view.withPanel(panel).area()).toEqual(View.paneArea(cols, rows, expected, panel, drawer));
              }
          }
});

test("Unified on top uses the whole band for agent hits, drag, and search while Dual retains its column width", () => {
  const workspace = viewerRef.workspace(0, 1),
    entries = [
      entry({ target: { group: workspace }, compact: true }),
      ...Array.from({ length: 20 }, (_, i) => entry({ target: viewerRef.pane(0, i + 1), compact: true })),
    ];
  const view = View.init(100, 40, true, 2, entries.length, null, 12, true).withWidth(35).withEntries(entries);
  const top = view.middle() + 2;
  expect(view.width).toBe(100);
  expect(view.agentsX()).toBe(0);
  expect(view.area()).toEqual(new Rect(0, 13, 100, 27));
  for (const x of [5, 75]) {
    expect(view.sectionAt(x, top)).toBe("agents");
    expect(view.hit(x, top)).toEqual({ tag: "entry", entry: 0 });
    expect(view.hit(x, top + 2)).toEqual({ tag: "entry", entry: 2 });
    expect(view.agentDrop(x, top + 2)?.index).toBe(2);
    expect(view.workspaceDrop(x, top)).not.toBeNull();
  }
  expect(view.withSearch({ text: "hello", cursor: 5, selection: null }).width).toBe(100);
  expect(view.grip(34, top)).toBeNull();
  expect(view.grip(99, top)).toBeNull();
  expect(view.grip(50, 11)).toBe("height");
  const dual = View.init(100, 40, true, 0, entries.length, null, 12).withWidth(35);
  expect(dual.agentsX()).toBe(35);
  expect(dual.grip(34, top)).toBe("width");
  expect(dual.area()).toEqual(view.area());
});

test("controller pane geometry agrees with its complete sidebar without constructing it", () => {
  const view = new Controller(
    transport(async () => {
      throw Error("UnexpectedRequest");
    }),
  );
  // This geometry does not depend on workspace or list contents.
  view.prefs.sidebar_render = "dual_all";
  view.prefs.sidebar_sorts = { dual_all: "manual" };
  const picker = new Picker(1);
  const focus = new sidebarFocus.State({ workspace: view.workspaceRef(1) });
  try {
    for (const cols of [39, 40, 63, 64, 80, 160])
      for (const rows of [12, 13, 48])
        for (const open of [false, true])
          for (const searching of [false, true])
            for (const preferred of [20, 28, 300])
              for (const review of [false, true])
                for (const drawer of [null, "agents", "workspaces"] as (Section | null)[]) {
                  view.width = cols;
                  view.height = rows;
                  view.sidebar_open = open;
                  view.agent_picker = searching ? picker : null;
                  view.prefs.sidebar_width = preferred;
                  view.prefs.review_width = preferred;
                  view.review.open = review;
                  focus.drawer = drawer;
                  view.keyboard = { sidebar: focus };
                  expect(view.area()).toEqual(view.sidebarView([]).area());
                }
    const expected = view.sidebarView([]).area();
    const sidebar = spyOn(view, "sidebarView").mockImplementation(() => {
      throw Error("UnexpectedSidebarConstruction");
    });
    try {
      expect(view.area()).toEqual(expected);
    } finally {
      sidebar.mockRestore();
    }
  } finally {
    view.runtime.destroy();
  }
});

test("machine headers share geometry with workspace hits, drops and scrolling", () => {
  const machines = ["local", "local", "work", "local", "work"];
  const view = View.init(100, 50, true, 0, 0, 24).withWorkspaces(5, 0, machines);
  expect(machines.map((_, i) => view.workspaceY(i))).toEqual([3, 6, 10, 14, 18]);
  for (let i = 0; i < machines.length; i++) {
    const y = view.workspaceY(i);
    expect(view.hit(3, y)).toEqual({ tag: "workspace", workspace: i });
    expect(view.workspaceAt(y + 2, 2)).toBe(i);
    if (view.workspaceHeader(i)) expect(view.hit(3, y - 1)).toEqual({ tag: "none" });
    expect(view.workspaceDrop(3, y)?.index).toBe(i);
  }
  const scrolled = View.init(100, 24, true, 0, 0, 24).withWorkspaces(5, 1, machines);
  expect(scrolled.workspaceHeader(1)).toBe(true);
  expect(scrolled.workspaceY(1)).toBe(3);
  expect(scrolled.hit(3, 3)).toEqual({ tag: "workspace", workspace: 1 });
});

test("workspace reveal and scroll limits account for each machine header", () => {
  const machines = ["local", "local", "local", "work", "local", "work", "work"];
  for (const rows of [13, 16, 24, 30, 50]) {
    const view = View.init(100, rows, true, 0, 0, 24).withWorkspaces(machines.length, 0, machines);
    const end = view.withWorkspaces(machines.length, 999, machines);
    expect(end.workspace_offset + end.workspaceCapacity()).toBe(machines.length);
    for (let i = 0; i < machines.length; i++) {
      const shown = view.withWorkspaces(machines.length, view.workspaceReveal(i), machines);
      expect(i).toBeGreaterThanOrEqual(shown.workspace_offset);
      expect(i).toBeLessThan(shown.workspace_offset + shown.workspaceCapacity());
    }
  }
});
