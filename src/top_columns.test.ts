import { expect, test } from "bun:test";
import * as viewerRef from "./viewer_ref";
import { Drag as AgentDrag } from "./agent_drag";
import { Drag as WorkspaceDrag } from "./workspace_drag";
import { View, entry, workspaceEntry, type AgentListMode, type Entry } from "./sidebar";
import { State as SidebarRows } from "./sidebar_rows";
import { Writer } from "./text";
import * as topColumns from "./top_columns";

const activity_mode: AgentListMode = { render: "dual_workspace", sort: "activity" };
const unified_mode: AgentListMode = { render: "unified_workspace", sort: "activity" };
const workspace_manual_mode: AgentListMode = { render: "dual_workspace", sort: "manual" };

const pane = (id: number, fields: Partial<Entry> = {}) =>
  entry({ target: viewerRef.pane(0, id), name: `agent-${id}`, compact: true, ...fields });

const ws = (id: number, name = `ws-${id}`) =>
  entry({ target: { group: viewerRef.workspace(0, id) }, name, compact: true });

function switches(prev: topColumns.Plan, prevEntries: Entry[], next: topColumns.Plan, nextEntries: Entry[]): string[] {
  const prevCol = new Map<string, 0 | 1>();
  prevEntries.forEach((e, i) => prevCol.set(topColumns.entryKey(e), prev.column[i]));
  const changed: string[] = [];
  nextEntries.forEach((e, i) => {
    const key = topColumns.entryKey(e);
    if (prevCol.has(key) && prevCol.get(key) !== next.column[i]) changed.push(e.name);
  });
  return changed;
}

test("activity mode partitions starred/working on the left and ready/idle/done on the right", () => {
  const planner = new topColumns.Planner();
  const initial = [
    entry({ target: { section: "working" }, name: "working" }),
    pane(1, { compact: false, section: "working", state: "working" }),
    pane(2, { compact: false, section: "working", state: "working" }),
    entry({ target: { section: "ready" }, name: "ready" }),
    pane(3, { compact: false, section: "ready", attention: "finished" }),
    entry({ target: { section: "idle" }, name: "idle" }),
    pane(4, { compact: false, section: "idle", state: "idle" }),
    pane(5, { compact: false, section: "idle", state: "idle" }),
  ];
  const p1 = planner.plan(initial, activity_mode, 14);
  expect(p1.strategy).toBe("activity");
  expect(p1.left.map(i => initial[i].name)).toEqual(["working", "agent-1", "agent-2"]);
  expect(p1.right.map(i => initial[i].name)).toEqual(["ready", "agent-3", "idle", "agent-4", "agent-5"]);

  // agent-3 transitions ready -> idle after being read: stays in col 1, zero changes to col 0.
  const moved = [
    entry({ target: { section: "working" }, name: "working" }),
    pane(1, { compact: false, section: "working", state: "working" }),
    pane(2, { compact: false, section: "working", state: "working" }),
    entry({ target: { section: "idle" }, name: "idle" }),
    pane(3, { compact: false, section: "idle", state: "idle" }),
    pane(4, { compact: false, section: "idle", state: "idle" }),
    pane(5, { compact: false, section: "idle", state: "idle" }),
  ];
  const p2 = planner.plan(moved, activity_mode, 14);
  expect(switches(p1, initial, p2, moved)).toEqual([]);
  expect(p2.left.map(i => moved[i].name)).toEqual(["working", "agent-1", "agent-2"]);
});

test("activity mode supplies empty placeholders when one bucket is empty", () => {
  const planner = new topColumns.Planner();
  const allWorking = [
    entry({ target: { section: "working" }, name: "working" }),
    pane(1, { compact: false, section: "working", state: "working" }),
  ];
  const p = planner.plan(allWorking, activity_mode, 12);
  expect(p.left.length).toBe(2);
  expect(p.right.length).toBe(0);
  expect(p.left_empty).toBeUndefined();
  expect(p.right_empty).toBe("No ready or idle agents");
});

test("workspace mode keeps workspace column assignments sticky across agent moves and height changes", () => {
  const planner = new topColumns.Planner();
  const entries1 = [ws(1), pane(1), pane(2), ws(2), pane(3), ws(3), pane(4), pane(5)];
  const p1 = planner.plan(entries1, unified_mode, 14);
  expect(p1.strategy).toBe("workspace");
  // ws-1 (4 rows) + ws-2 (3 rows) vs ws-3 (4 rows), or ws-1 (4 rows) vs ws-2+ws-3 (7 rows) -> balanced at ws-3 or ws-2.
  const rightFirst = entries1[p1.right[0]].name;
  expect(["ws-2", "ws-3"]).toContain(rightFirst);

  // Automatic recent_order raise inside ws-1, plus adding 4 new agents to ws-1 (dramatically changing heights):
  // Sticky anchor prevents ANY existing workspace from jumping across columns.
  const entries2 = [
    ws(1),
    pane(2),
    pane(1),
    pane(10),
    pane(11),
    pane(12),
    pane(13),
    ws(2),
    pane(3),
    ws(3),
    pane(5),
    pane(4),
  ];
  const p2 = planner.plan(entries2, unified_mode, 14);
  expect(switches(p1, entries1, p2, entries2)).toEqual([]);
  expect(entries2[p2.right[0]].name).toBe(rightFirst);

  // Closing the anchor workspace falls back to the next right-column workspace, never pulling ws-1 across.
  const entries3 = entries2.filter(e => e.name !== rightFirst && e.name !== "agent-3");
  const p3 = planner.plan(entries3, unified_mode, 14);
  expect(p3.left.map(i => entries3[i].name)).toContain("ws-1");
  expect(p3.right.length).toBeGreaterThan(0);
});

test("flat mode absorbs col 1 -> col 0 promotion via slack with zero cascading ejections", () => {
  const planner = new topColumns.Planner();
  // 1 workspace header (2 rows) + 8 compact agents (8 rows) = 10 rows total, band height 12.
  const initial = [ws(1), pane(1), pane(2), pane(3), pane(4), pane(5), pane(6), pane(7), pane(8)];
  const p1 = planner.plan(initial, unified_mode, 12);
  expect(p1.strategy).toBe("flat");
  expect(p1.left.map(i => initial[i].name)).toEqual(["ws-1", "agent-1", "agent-2", "agent-3"]);
  expect(p1.right.map(i => initial[i].name)).toEqual(["agent-4", "agent-5", "agent-6", "agent-7", "agent-8"]);

  // Move within col 0: zero column switches.
  const withinLeft = [ws(1), pane(3), pane(1), pane(2), pane(4), pane(5), pane(6), pane(7), pane(8)];
  const p2 = planner.plan(withinLeft, unified_mode, 12);
  expect(switches(p1, initial, p2, withinLeft)).toEqual([]);

  // Promote agent-7 from col 1 to top of list: col 0 absorbs it into slack!
  // ONLY agent-7 switches columns; agent-2 is NOT ejected into col 1.
  const promoted = [ws(1), pane(7), pane(3), pane(1), pane(2), pane(4), pane(5), pane(6), pane(8)];
  const p3 = planner.plan(promoted, unified_mode, 12);
  expect(switches(p2, withinLeft, p3, promoted)).toEqual(["agent-7"]);
  expect(p3.left.map(i => promoted[i].name)).toEqual(["ws-1", "agent-7", "agent-3", "agent-1", "agent-2"]);
  expect(p3.right.map(i => promoted[i].name)).toEqual(["agent-4", "agent-5", "agent-6", "agent-8"]);

  // Promote the very first item of col 1 (agent-4) to top of list: STILL only agent-4 switches!
  const promotedTop = [ws(1), pane(4), pane(7), pane(3), pane(1), pane(2), pane(5), pane(6), pane(8)];
  const p4 = planner.plan(promotedTop, unified_mode, 12);
  expect(switches(p3, promoted, p4, promotedTop)).toEqual(["agent-4"]);
  expect(p4.right.map(i => promotedTop[i].name)).toEqual(["agent-5", "agent-6", "agent-8"]);

  // Drop agent-3 from col 0 to bottom of col 1: ONLY agent-3 switches; agent-5 is NOT pulled into col 0.
  const demoted = [ws(1), pane(4), pane(7), pane(1), pane(2), pane(5), pane(6), pane(8), pane(3)];
  const p5 = planner.plan(demoted, unified_mode, 12);
  expect(switches(p4, promotedTop, p5, demoted)).toEqual(["agent-3"]);
  expect(p5.right.map(i => demoted[i].name)).toEqual(["agent-5", "agent-6", "agent-8", "agent-3"]);
});

test("flat mode respects hard band height cap and never strands a worktree subhead", () => {
  const planner = new topColumns.Planner();
  const subhead = entry({
    target: { section: null, workspace: viewerRef.workspace(0, 1), checkout: "/wt", run: 0 },
    name: "feat/branch",
    compact: true,
  });
  const list = [ws(1), pane(1), pane(2), subhead, pane(3), pane(4), pane(5)];
  const p = planner.plan(list, unified_mode, 6);
  // Last entry in col 0 must not be the worktree subhead.
  expect(list[p.left[p.left.length - 1]].name).not.toBe("feat/branch");
});

test("stabilize freezes automatic order while hovered but updates row states in place", () => {
  const planner = new topColumns.Planner();
  const frame1 = [ws(1), pane(1, { state: "idle" }), pane(2, { state: "idle" }), pane(3, { state: "idle" })];
  expect(planner.stabilize(frame1, false).map(e => e.name)).toEqual(["ws-1", "agent-1", "agent-2", "agent-3"]);

  // Pointer enters top band; agent-3 starts working and jumps to top in live order.
  const frame2 = [ws(1), pane(3, { state: "working" }), pane(1, { state: "idle" }), pane(2, { state: "idle" })];
  const frozen = planner.stabilize(frame2, true);
  // Order stays stable while hovered...
  expect(frozen.map(e => e.name)).toEqual(["ws-1", "agent-1", "agent-2", "agent-3"]);
  // ...but agent-3's live state updates in place!
  expect(frozen[3].state).toBe("working");

  // Pointer leaves top band: live order takes effect immediately.
  const unfrozen = planner.stabilize(frame2, false);
  expect(unfrozen.map(e => e.name)).toEqual(["ws-1", "agent-3", "agent-1", "agent-2"]);
});

test("sidebar.View renders two columns on top, routes hits and drops per column, and joins band rule", () => {
  const entries = [ws(1, "alpha"), pane(1), pane(2), ws(2, "beta"), pane(3), pane(4)];
  const workspaces = [
    workspaceEntry({ id: viewerRef.workspace(0, 1), name: "alpha", cwd: "/alpha", active: true }),
    workspaceEntry({ id: viewerRef.workspace(0, 2), name: "beta", cwd: "/beta", active: false }),
  ];
  const planner = new topColumns.Planner();
  const plan = planner.plan(entries, unified_mode, 8);
  const view = View.init(100, 36, true, 0, entries.length, null, 12, true)
    .withEntries(entries)
    .withColumns({ left: plan.left, right: plan.right, right_offset: 0, right_push: null });

  expect(view.hasColumns()).toBe(true);
  expect(view.agentColumnAt(10)).toBe(0);
  expect(view.agentColumnAt(70)).toBe(1);

  const top = view.middle() + 2;
  // Left column hits alpha (0) and agent-1 (1).
  expect(view.hit(5, top)).toEqual({ tag: "entry", entry: 0 });
  expect(view.hit(5, top + 2)).toEqual({ tag: "entry", entry: 1 });
  // Right column hits beta (3) and agent-3 (4).
  expect(view.hit(60, top)).toEqual({ tag: "entry", entry: 3 });
  expect(view.hit(60, top + 2)).toEqual({ tag: "entry", entry: 4 });

  // Agent drops map back to global entry indices with column metadata.
  expect(view.agentDrop(5, top + 2)).toMatchObject({ index: 1, column: 0 });
  expect(view.agentDrop(60, top + 2)).toMatchObject({ index: 4, column: 1 });

  // Rendering draws both workspaces and a bottom band divider joint.
  const out = new Writer();
  view.draw(out, entries, workspaces);
  const frame = out.buffered();
  expect(frame).toContain("alpha");
  expect(frame).toContain("beta");
  expect(frame).toContain("agent-1");
  expect(frame).toContain("agent-3");
  expect(frame).toContain("┷");
});

test("sidebar_rows scopes glides and slides independently per column and fades cross-column moves", () => {
  const rows = new SidebarRows();
  const initial = [ws(1), pane(1), pane(2), pane(3), ws(2), pane(4), pane(5)];
  const cols: (0 | 1)[] = [0, 0, 0, 0, 1, 1, 1];
  rows.update(1, initial, [], 100, cols);

  // Reorder inside col 0 (pane 3 bubbles above pane 1): col 1 entries get zero moved/slide animations.
  const reordered = [ws(1), pane(3), pane(1), pane(2), ws(2), pane(4), pane(5)];
  const shown = rows.update(1, reordered, [], 200, cols);
  expect(shown[1].moved).not.toBeNull();
  expect(shown[5].moved).toBeNull();
  expect(shown[5].slide).toBe(0);
  expect(shown[6].moved).toBeNull();
  expect(shown[6].slide).toBe(0);

  // Move pane 5 from col 1 to col 0: fades in calmly instead of gliding vertically from the wrong column.
  const crossed = [ws(1), pane(5), pane(3), pane(1), pane(2), ws(2), pane(4)];
  const cols2: (0 | 1)[] = [0, 0, 0, 0, 0, 1, 1];
  const shown2 = rows.update(1, crossed, [], 1500, cols2);
  expect(shown2[1].moved).toBeNull();
  expect(shown2[1].enter).not.toBeNull();
});

test("dragging near the bottom edge of the right column scrolls column 1 instead of column 0", () => {
  const w1 = viewerRef.workspace(0, 1),
    w2 = viewerRef.workspace(0, 2);
  // Left column has 3 rows; right column overflows a 10-row band (2 + 12 = 14 rows).
  const entries = [ws(1, "alpha"), pane(1), ws(2, "beta"), ...Array.from({ length: 12 }, (_, i) => pane(i + 2))];
  const planner = new topColumns.Planner();
  const plan = planner.plan(entries, unified_mode, 6);
  expect(plan.right.length).toBeGreaterThan(6);

  const view = View.init(100, 36, true, 0, entries.length, null, 10, true)
    .withEntries(entries)
    .withColumns({ left: plan.left, right: plan.right, right_offset: 0, right_push: null });

  // Agent drag in right column (x = 70) at the bottom row (y = view.rows - 1).
  const agentDrag = AgentDrag.init(view, 3, 70, view.middle() + 4, w2, 1, unified_mode);
  agentDrag.dragging = true;
  agentDrag.update(view, 1, 70, view.rows - 1, 0);
  expect(agentDrag.scrolling()).toBe(true);
  const nextAgentOffset = agentDrag.scroll(view, 1, 500);
  expect(nextAgentOffset).toBe(1);
  expect(agentDrag.scroll_column).toBe(1);

  // Compact workspace drag in right column also scrolls column 1.
  const wsDrag = WorkspaceDrag.init(view, [w1, w2], 1, 70, view.middle() + 2);
  wsDrag.dragging = true;
  wsDrag.update(view, [w1, w2], 70, view.rows - 1, 0);
  expect(wsDrag.scrolling()).toBe(true);
  const nextWsOffset = wsDrag.scroll(view, [w1, w2], 500);
  expect(nextWsOffset).toBe(1);
  expect(wsDrag.scroll_column).toBe(1);
});

test("revealInColumn scrolls only the column containing an offscreen entry", () => {
  const entries = [ws(1, "alpha"), pane(1), ws(2, "beta"), ...Array.from({ length: 12 }, (_, i) => pane(i + 2))];
  const planner = new topColumns.Planner();
  const plan = planner.plan(entries, unified_mode, 6);
  const view = View.init(100, 36, true, 0, entries.length, null, 10, true)
    .withEntries(entries)
    .withColumns({ left: plan.left, right: plan.right, right_offset: 0, right_push: null });

  // Revealing the last entry (in col 1) returns column 1 with a positive right-column offset.
  const shown = view.revealInColumn(entries.length - 1);
  expect(shown.column).toBe(1);
  expect(shown.offset).toBeGreaterThan(0);
  expect(view.entryVisible(entries.length - 1)).toBe(false);
  expect(view.entryVisible(1)).toBe(true);
});

test("dual_workspace manual top band uses flat two-column planning with slack hysteresis", () => {
  const planner = new topColumns.Planner();
  const list = [1, 2, 3, 4, 5, 6].map(id => pane(id));
  const p1 = planner.plan(list, workspace_manual_mode, 10);
  expect(p1.strategy).toBe("flat");
  expect(p1.left).toEqual([0, 1, 2]);
  expect(p1.right).toEqual([3, 4, 5]);
  // Moving pane 4 to the top uses slack in col 0 instead of pushing pane 3 into col 1.
  const moved = [4, 1, 2, 3, 5, 6].map(id => pane(id));
  const p2 = planner.plan(moved, workspace_manual_mode, 10);
  expect(p2.strategy).toBe("flat");
  expect(p2.left).toEqual([0, 1, 2, 3]);
  expect(p2.right).toEqual([4, 5]);
});

test("switching workspaces or machines resets flat split history even while the top band is frozen", () => {
  const planner = new topColumns.Planner();
  const wsA = [1, 2, 3, 4, 5, 6, 7, 8].map(id => pane(id));
  const pA = planner.plan(wsA, workspace_manual_mode, 12, false, viewerRef.workspace(0, 1));
  expect(pA.left).toEqual([0, 1, 2, 3]);
  expect(pA.right).toEqual([4, 5, 6, 7]);
  // Switching to another machine's workspace 1 (same numeric ID, different machine ref) while hovered must rebalance cleanly.
  const wsB = [11, 12, 13, 14].map(id => pane(id));
  const pB = planner.plan(wsB, workspace_manual_mode, 12, true, viewerRef.workspace(1, 1));
  expect(pB.strategy).toBe("flat");
  expect(pB.left).toEqual([0, 1]);
  expect(pB.right).toEqual([2, 3]);
});

test("hovered activity mode keeps an agent that turns ready in its previous column until unhovered", () => {
  const planner = new topColumns.Planner();
  const frame1 = [
    entry({ target: { section: "working" }, name: "working" }),
    pane(1, { compact: false, section: "working", state: "working" }),
    pane(2, { compact: false, section: "working", state: "working" }),
    entry({ target: { section: "ready" }, name: "ready" }),
    pane(3, { compact: false, section: "ready", attention: "finished" }),
  ];
  const s1 = planner.stabilize(frame1, false);
  const p1 = planner.plan(s1, activity_mode, 14, false, viewerRef.workspace(0, 1));
  expect(p1.left.map(i => s1[i].name)).toEqual(["working", "agent-1", "agent-2"]);
  expect(p1.right.map(i => s1[i].name)).toEqual(["ready", "agent-3"]);

  // While hovered, agent-1 becomes ready: it stays in col 0 in place instead of jumping above the Ready heading.
  const frame2 = [
    entry({ target: { section: "working" }, name: "working" }),
    pane(2, { compact: false, section: "working", state: "working" }),
    entry({ target: { section: "ready" }, name: "ready" }),
    pane(1, { compact: false, section: "ready", attention: "finished" }),
    pane(3, { compact: false, section: "ready", attention: "finished" }),
  ];
  const s2 = planner.stabilize(frame2, true);
  const p2 = planner.plan(s2, activity_mode, 14, true, viewerRef.workspace(0, 1));
  expect(p2.left.map(i => s2[i].name)).toEqual(["working", "agent-1", "agent-2"]);
  expect(p2.right.map(i => s2[i].name)).toEqual(["ready", "agent-3"]);

  // Once unhovered, agent-1 moves cleanly below the Ready heading in col 1.
  const s3 = planner.stabilize(frame2, false);
  const p3 = planner.plan(s3, activity_mode, 14, false, viewerRef.workspace(0, 1));
  expect(p3.left.map(i => s3[i].name)).toEqual(["working", "agent-2"]);
  expect(p3.right.map(i => s3[i].name)).toEqual(["ready", "agent-1", "agent-3"]);
});

test("planFlat never strands a leading worktree subhead alone in column 0 under tight list_rows", () => {
  const planner = new topColumns.Planner();
  const ref = viewerRef.workspace(0, 1);
  const entries = [
    ws(1, "repo"),
    entry({ target: { workspace: ref, url: "http://localhost:3000" }, name: "http://localhost:3000", compact: true }),
    entry({
      target: { workspace: ref, worktree: "/repo/wt" },
      name: "wt",
      compact: true,
      worktree: { workspace: ref, path: "/repo/wt", ghost: false },
    }),
    pane(1, { worktree: { workspace: ref, path: "/repo/wt", ghost: false } }),
    pane(2, { worktree: { workspace: ref, path: "/repo/wt", ghost: false } }),
  ];
  const p = planner.plan(entries, unified_mode, 4, false, ref);
  expect(p.strategy).toBe("flat");
  // Column 0 must keep the worktree subhead together with at least its first agent.
  expect(p.left.map(i => entries[i].name)).toEqual(["repo", "http://localhost:3000", "wt", "agent-1"]);
  expect(p.right.map(i => entries[i].name)).toEqual(["agent-2"]);
});

test("closing the last agent in column 0 keeps its exiting row in column 0 while fading out", () => {
  const planner = new topColumns.Planner();
  const ref = viewerRef.workspace(0, 1);
  const base = [ws(1, "repo"), pane(1), pane(2), pane(3), pane(4), pane(5), pane(6)];
  const p1 = planner.plan(base, unified_mode, 10, false, ref);
  const last_left_idx = p1.left[p1.left.length - 1];
  const closing = base[last_left_idx];

  // Live pass runs without the closed agent.
  const without = base.filter((_, i) => i !== last_left_idx);
  planner.plan(without, unified_mode, 10, false, ref);

  // Render pass splices the exiting row back at its old index; it must stay in column 0.
  const with_exit = base.map((e, i) =>
    i === last_left_idx ? { ...closing, exit: { progress: 0.4, frame_ms: 1 } } : e,
  );
  const p2 = planner.plan(with_exit, unified_mode, 10, false, ref);
  expect(p2.column[last_left_idx]).toBe(0);
});

test("leading ghost worktree rows above a single workspace keep flat strategy", () => {
  const planner = new topColumns.Planner();
  const ref = viewerRef.workspace(0, 1);
  const entries = [
    entry({
      target: { workspace: ref, worktree: "/repo/ghost" },
      name: "ghost",
      compact: true,
      worktree: { workspace: ref, path: "/repo/ghost", ghost: true },
    }),
    ws(1, "repo"),
    pane(1),
    pane(2),
    pane(3),
  ];
  const p = planner.plan(entries, unified_mode, 10, false, ref);
  expect(p.strategy).toBe("flat");
});
