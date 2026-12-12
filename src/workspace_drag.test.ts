import * as viewerRef from "./viewer_ref";
import { test, expect } from "bun:test";
import { Drag } from "./workspace_drag";
import { View, entry as sidebarEntry, type Entry, type Target } from "./sidebar";

test("workspace drop follows row midpoints, scrolling, and stale lists", () => {
  const ids = [1, 2, 3, 4].map(id => viewerRef.workspace(1, id)),
    view = View.init(100, 30, true, 0, 0, 12).withWorkspaces(ids.length, 0),
    drag = Drag.init(view, ids, 0, 5, 2);
  drag.update(view, ids, 5, 9);
  expect(drag.drop).toBeNull();
  drag.dragging = true;
  drag.update(view, ids, 5, 9);
  expect(drag.drop?.index).toBe(2);
  expect(drag.preview).toBe(1);
  expect(drag.before()).toBe(ids[2]);
  drag.update(view, ids, 5, 10);
  expect(drag.drop?.index).toBe(3);
  drag.update(view, ids, 5, 3);
  expect(drag.drop).toBeNull();
  drag.update(view, ids, 80, 9);
  expect(drag.drop).toBeNull();
  const scrolled = view.withWorkspaces(ids.length, 1);
  drag.update(scrolled, ids, 5, 10);
  expect(drag.drop?.index).toBe(4);
  expect(drag.before()).toBe(ids[0]);
  expect(drag.valid(view, ids.slice(0, 3))).toBe(false);
});

test("workspace drag edge-scrolls the workspace list with a pause and steady steps", () => {
  const ids = Array.from({ length: 10 }, (_, i) => viewerRef.workspace(1, i + 1));
  const at = (offset: number) => View.init(100, 30, true, 0, 0, 12).withWorkspaces(ids.length, offset);
  const view = at(3),
    drag = Drag.init(view, ids, 4, 5, view.workspaceY(4));
  drag.dragging = true;

  // Inside the workspace rows, no edge scrolling starts.
  drag.update(view, ids, 5, 2, 1000);
  expect(drag.scrolling()).toBe(false);
  expect(drag.scroll(view, ids, 10_000)).toBeNull();

  // Resting on the rule below the workspace list scrolls down after the pause.
  const bottom = view.workspaceEnd();
  drag.update(view, ids, 5, bottom, 1000);
  expect(drag.scrolling()).toBe(true);
  expect(drag.drop?.index).toBe(view.workspace_offset + view.workspaceCapacity());
  expect(drag.scroll(view, ids, 1399)).toBeNull();
  const next = drag.scroll(view, ids, 1400);
  expect(next).toBe(4);
  const moved = at(next!);
  drag.scrolled(moved, ids, 1400);
  expect(drag.scroll(moved, ids, 1579)).toBeNull();
  expect(drag.scroll(moved, ids, 1580)).toBe(5);

  // Moving to the title above resets the pause and scrolls up.
  drag.update(moved, ids, 5, 1, 2000);
  expect(drag.preview).toBe(4);
  expect(drag.scroll(moved, ids, 2399)).toBeNull();
  const up = drag.scroll(moved, ids, 2400);
  expect(up).toBe(3);
  drag.scrolled(at(up!), ids, 2400);
  expect(drag.drop?.index).toBe(3);

  // Outside the sidebar or cancelling stops scrolling.
  drag.update(moved, ids, 80, 1, 2500);
  expect(drag.scrolling()).toBe(false);
  expect(drag.scroll(moved, ids, 4000)).toBeNull();
  drag.update(moved, ids, 5, 1, 2600);
  drag.cancel();
  expect(drag.scrolling()).toBe(false);
  expect(drag.scroll(moved, ids, 4000)).toBeNull();
});

test("compact workspace drag follows group spans, pinned headers, and edge scrolling", () => {
  const compactRow = (target: Target, name = ""): Entry =>
    sidebarEntry({
      target,
      name,
      provider: "claude",
      state: "idle",
      compact: true,
      group: { agents: 0, working: 0, attention: 0, folded: false, current: false },
    });
  const ids = [1, 2, 3, 4, 5].map(id => viewerRef.workspace(1, id));
  const entries: Entry[] = [
    compactRow({ group: ids[0] }, "ws-1"),
    compactRow(viewerRef.pane(1, 1), "a1"),
    compactRow(viewerRef.pane(1, 2), "a2"),
    compactRow({ group: ids[1] }, "ws-2"),
    compactRow(viewerRef.pane(1, 3), "a3"),
    compactRow({ group: ids[2] }, "ws-3"),
    compactRow(viewerRef.pane(1, 4), "a4"),
    compactRow({ group: ids[3] }, "ws-4"),
    compactRow(viewerRef.pane(1, 5), "a5"),
    compactRow({ group: ids[4] }, "ws-5"),
  ];
  const make = (offset: number, rows = 20) =>
    View.init(100, rows, true, offset, entries.length, null, 0, true).withEntries(entries);

  // Full spans: ws-1 (y=4..7), ws-2 (y=8..10), ws-3 (y=11..13), ws-4 (y=14..16), ws-5 (y=17..18).
  const view = make(0),
    drag = Drag.init(view, ids, 0, 5, 4);
  drag.dragging = true;
  drag.update(view, ids, 5, 8, 1000);
  expect(drag.drop).toBeNull();
  expect(drag.preview).toBe(0);
  // Crossing ws-2's midpoint drops after ws-2 (before ws-3).
  drag.update(view, ids, 5, 10, 1000);
  expect(drag.drop?.index).toBe(2);
  expect(drag.preview).toBe(1);
  expect(drag.before()).toBe(ids[2]);
  // Past the last workspace drops at the end.
  drag.update(view, ids, 5, 18, 1000);
  expect(drag.drop?.index).toBe(5);
  expect(drag.preview).toBe(4);
  expect(drag.before()).toBe(ids[0]);

  // Scrolled into a short viewport: edge scrolling steps through entries cleanly.
  const short = make(2, 13),
    edgeDrag = Drag.init(short, ids, 1, 5, 6);
  edgeDrag.dragging = true;
  // Bottom row (rows - 1 = 12) scrolls down after the 400ms pause.
  edgeDrag.update(short, ids, 5, 12, 1000);
  expect(edgeDrag.scrolling()).toBe(true);
  expect(edgeDrag.scroll(short, ids, 1399)).toBeNull();
  const down = edgeDrag.scroll(short, ids, 1400);
  expect(down).toBe(3);
  const movedDown = make(down!, 13);
  edgeDrag.scrolled(movedDown, ids, 1400);
  expect(edgeDrag.scroll(movedDown, ids, 1580)).toBe(4);
  // Rows above the tree (0..3) scroll up after the pause.
  edgeDrag.update(movedDown, ids, 5, 2, 2000);
  expect(edgeDrag.scrolling()).toBe(true);
  expect(edgeDrag.scroll(movedDown, ids, 2399)).toBeNull();
  expect(edgeDrag.scroll(movedDown, ids, 2400)).toBe(2);
});

test("compact two-column workspace drags across the column boundary are accepted even when list index is unchanged", () => {
  const ids = [1, 2, 3, 4].map(id => viewerRef.workspace(1, id));
  const compactRow = (target: Entry["target"], name: string): Entry =>
    sidebarEntry({
      target,
      name,
      compact: true,
      group: { agents: 1, working: 0, attention: 0, folded: false, current: false },
    });
  const entries: Entry[] = [
    compactRow({ group: ids[0] }, "ws-1"),
    compactRow(viewerRef.pane(1, 1), "a1"),
    compactRow({ group: ids[1] }, "ws-2"),
    compactRow(viewerRef.pane(1, 2), "a2"),
    compactRow({ group: ids[2] }, "ws-3"),
    compactRow(viewerRef.pane(1, 3), "a3"),
    compactRow({ group: ids[3] }, "ws-4"),
    compactRow(viewerRef.pane(1, 4), "a4"),
  ];
  const view = View.init(140, 40, true, 0, entries.length, null, 12, true)
    .withEntries(entries)
    .withColumns({ left: [0, 1, 2, 3], right: [4, 5, 6, 7], right_offset: 0, right_push: null });
  const split = view.lists().columnSplit();

  // Drag ws-2 (bottom of col 0, source=1) to the top of col 1 (above ws-3): index=2, preview=1 === source, column=1.
  const toRight = Drag.init(view, ids, 1, 5, 7);
  toRight.dragging = true;
  toRight.update(view, ids, split + 6, 4, 1000);
  expect(toRight.preview).toBe(1);
  expect(toRight.drop?.column).toBe(1);

  // Drag ws-3 (top of col 1, source=2) to the bottom of col 0 (below ws-2): index=2, preview=2 === source, column=0.
  const toLeft = Drag.init(view, ids, 2, split + 6, 4);
  toLeft.dragging = true;
  toLeft.update(view, ids, 5, 10, 1000);
  expect(toLeft.preview).toBe(2);
  expect(toLeft.drop?.column).toBe(0);
});

test("a drop the predicate refuses shows nowhere", () => {
  const ids = [1, 2, 3, 4].map(id => viewerRef.workspace(1, id)),
    view = View.init(100, 30, true, 0, 0, 12).withWorkspaces(ids.length, 0),
    drag = Drag.init(view, ids, 0, 5, 2),
    asked: [viewerRef.Workspace, viewerRef.Workspace][] = [];
  // Rows 3 and 4 are stale: nothing lands past row 3.
  const allowed = (source: viewerRef.Workspace, before: viewerRef.Workspace) => {
    asked.push([source, before]);
    return before === ids[1] || before === ids[2];
  };
  drag.dragging = true;
  drag.update(view, ids, 5, 9, 0, allowed);
  expect([drag.drop?.index, drag.preview]).toEqual([2, 1]);
  drag.update(view, ids, 5, 10, 0, allowed);
  expect([drag.drop, drag.preview]).toEqual([null, null]);
  expect(drag.before()).toBeNull();
  const scrolled = view.withWorkspaces(ids.length, 1);
  drag.update(scrolled, ids, 5, 10, 0, allowed);
  expect(drag.drop).toBeNull();
  expect(asked).toEqual([
    [ids[0], ids[2]],
    [ids[0], ids[3]],
    [ids[0], ids[0]],
  ]);
});
