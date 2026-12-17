import { expect, test } from "bun:test";
import * as viewerRef from "./viewer_ref";
import { Selection } from "./agent_selection";
import { badgeCounts, entry } from "./sidebar";

const rows = [1, 2, 3, 4, 5].map(pane => entry({ target: viewerRef.pane(1, pane) }));

test("independent marks survive a shrinking range, and Space toggles without moving", () => {
  const s = new Selection();
  s.toggle(viewerRef.pane(1, 5));
  s.point(viewerRef.pane(1, 1));
  s.extend(rows, viewerRef.pane(1, 4));
  expect(s.targets).toEqual([5, 1, 2, 3, 4].map(pane => viewerRef.pane(1, pane)));
  s.extend(rows, viewerRef.pane(1, 2));
  expect(s.targets).toEqual([5, 1, 2].map(pane => viewerRef.pane(1, pane)));
  s.toggle(viewerRef.pane(1, 2));
  expect(s.targets).toEqual([viewerRef.pane(1, 5), viewerRef.pane(1, 1)]);
  expect(s.anchor).toEqual(viewerRef.pane(1, 2));
});

test("visual ranges cancel to the earlier marks and commit with a new anchor", () => {
  const s = new Selection();
  s.toggle(viewerRef.pane(1, 5));
  s.start(rows, viewerRef.pane(1, 3));
  s.move(rows, viewerRef.pane(1, 3), false);
  expect(s.targets).toEqual([5, 2, 3].map(pane => viewerRef.pane(1, pane)));
  expect(s.escape()).toBe(true);
  expect(s.targets).toEqual([viewerRef.pane(1, 5)]);
  s.start(rows, viewerRef.pane(1, 1));
  s.move(rows, viewerRef.pane(1, 1), true);
  s.start(rows, viewerRef.pane(1, 2));
  expect(s.visual).toBe(false);
  expect(s.targets).toEqual([5, 1, 2].map(pane => viewerRef.pane(1, pane)));
  expect(s.escape()).toBe(true);
  expect(s.escape()).toBe(false);
});

test("ranges skip headings, ghosts and exiting agents, and clamp instead of wrapping", () => {
  const list = [
    entry({ target: { section: "working" } }),
    rows[0],
    entry({ target: viewerRef.pane(1, 6), exit: { frame_ms: 0, progress: 0 } }),
    entry({
      target: viewerRef.pane(1, 7),
      worktree: { workspace: viewerRef.workspace(1, 1), path: "/ghost", ghost: true },
    }),
    entry({ target: viewerRef.headless(1, 8) }),
  ];
  const s = new Selection();
  const first = s.move(list, { section: "working" }, true)!;
  expect(first).toEqual(viewerRef.pane(1, 1));
  expect(s.move(list, first, true)).toEqual(viewerRef.headless(1, 8));
  expect(s.move(list, viewerRef.headless(1, 8), true)).toEqual(viewerRef.headless(1, 8));
  expect(s.targets).toEqual([viewerRef.pane(1, 1), viewerRef.headless(1, 8)]);
});

test("selection holds ordering and grouping while refreshing statuses and removing departed agents", () => {
  const s = new Selection(),
    header = entry({ target: { section: "idle" } });
  s.toggle(viewerRef.pane(1, 1));
  s.ordered([header, ...rows], new Set());
  const reordered = [
    rows[4],
    { ...rows[0], state: "working" as const },
    rows[1],
    rows[3],
    entry({ target: viewerRef.pane(1, 9) }),
  ];
  const held = s.ordered(reordered, new Set());
  expect(held.map(e => e.target)).toEqual([header.target, ...[1, 2, 4, 5].map(pane => viewerRef.pane(1, pane))]);
  expect(held[1].state).toBe("working");
  expect(held[0].group).toMatchObject({ agents: 4, working: 1 });
  s.clear();
  expect(s.ordered(reordered, new Set())).toBe(reordered);
});

test("folded badges track results that finish or are read during selection", () => {
  const s = new Selection();
  const header = entry({ target: { section: "working" } });
  const agent = rows[0];
  const finished = { ...agent, attention: "finished" as const };
  s.toggle(agent.target);
  s.ordered([header, { ...agent, state: "working" }], new Set());
  const [folded] = s.ordered([finished], new Set(["working"]));
  expect(badgeCounts(folded)).toEqual({ working: 0, attention: 0, unread: 1 });

  s.clear();
  s.toggle(agent.target);
  const unread = entry({ target: { section: "ready" } });
  unread.group.unread = 1;
  s.ordered([unread, finished], new Set());
  const [read] = s.ordered([agent], new Set(["ready"]));
  expect(badgeCounts(read)).toBeNull();
});

test("unified selection retains empty workspaces and live machine folds and skips links", () => {
  const s = new Selection();
  const machine = entry({ target: { machine: "work" } });
  const workspace = viewerRef.workspace(1, 1);
  const group = entry({ target: { group: workspace }, compact: true });
  const link = entry({ target: { workspace, url: "http://localhost:8080" }, compact: true });
  const empty = entry({ target: { group: viewerRef.workspace(1, 2) }, compact: true });
  const tree = [machine, group, link, rows[0], empty];
  s.all(tree);
  expect(s.targets).toEqual([rows[0].target]);
  const shown = () => s.ordered(tree, new Set()).map(e => e.target);
  expect(shown()).toEqual(tree.map(e => e.target));
  machine.group.folded = true;
  expect(shown()).toEqual([machine.target]);
  machine.group.folded = false;
  group.group.folded = true;
  expect(shown()).toEqual([machine.target, group.target, empty.target]);
  group.group.folded = false;
  tree.splice(2, 1);
  expect(shown()).toEqual(tree.map(e => e.target));
  expect(s.targets).toEqual([rows[0].target]);
});

test("a disappearing range anchor cannot select a replacement", () => {
  const s = new Selection();
  s.start(rows, viewerRef.pane(1, 1));
  s.extend(rows, viewerRef.pane(1, 3));
  expect(s.keep(t => t !== viewerRef.pane(1, 1))).toBe(1);
  expect(s.visual).toBe(false);
  expect(s.anchor).toBeNull();
  expect(s.targets).toEqual([viewerRef.pane(1, 2), viewerRef.pane(1, 3)]);
});

test("extending a range follows folds without marking hidden agents or losing earlier marks", () => {
  const s = new Selection();
  s.toggle(rows[4].target);
  s.start(rows, rows[0].target);
  s.extend(rows, rows[1].target);
  s.extend([rows[0], rows[3]], rows[3].target);
  expect(new Set(s.targets)).toEqual(new Set([rows[0].target, rows[1].target, rows[3].target, rows[4].target]));
  s.escape();
  expect(s.targets).toEqual([rows[4].target]);
});

test("a range can reach an agent revealed after it began", () => {
  const s = new Selection();
  s.start(rows.slice(0, 2), rows[0].target);
  s.extend(rows, rows[3].target);
  expect(s.targets).toEqual(rows.slice(0, 4).map(e => e.target));
});

test("extending past a replacement conversation leaves it unmarked", () => {
  const s = new Selection();
  s.start(rows, rows[0].target);
  s.ordered(rows, new Set());
  s.keep(t => t !== rows[1].target);
  s.extend(rows, rows[2].target);
  expect(s.targets).toEqual([rows[0].target, rows[2].target]);
});
