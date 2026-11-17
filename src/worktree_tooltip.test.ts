import { bind } from "./action";
import * as viewerRef from "./viewer_ref";
import { transport } from "./fixtures/transport";
import { expect, spyOn, test } from "bun:test";
import { SplitController as Controller } from "./fixtures/input";
import { Machine } from "./machine";
import { worktreeSnapshot } from "./mirror";
import { State, between, columnsFor, displayPath, draw, geometry, listing, sortAt } from "./worktree_tooltip";
import * as worktreeRemoval from "./worktree_removal";
import {
  isAgent,
  View,
  workspaceEntry,
  worktreeAt,
  worktreeLabel,
  worktreeBadge,
  writeExit,
  spotlight_dim,
} from "./sidebar";
import { Style, bgRgb, colors, fg, fgRgb } from "./palette";
import { Rect } from "./layout";
import * as launcherResume from "./launcher_resume";
import { Writer, ellipsis } from "./text";
import * as screen from "./fixtures/screen";
import { parseInventory } from "./trackers/worktrees";
import * as clock from "./clock";
import * as i18n from "./i18n";
import * as worktrees from "./worktrees";
import * as viewer from "./viewer";
import * as webLinks from "./web_links";
import type { Brief, Snapshot } from "./worktrees";
import type { Entry as HistoryEntry } from "./launch/history";
import type { Event } from "./protocol";
import type { WorkspaceEntry } from "./sidebar";
import { realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

function snapshot(count = 4): Snapshot {
  return {
    common_dir: "/repo/.git",
    base: { name: "main", ref: "refs/heads/main", head: "base" },
    stale: false,
    agents: [],
    entries: parseInventory(
      `worktree /repo\0branch refs/heads/main\0\0` +
        Array.from(
          { length: count },
          (_, i) => `worktree /repo/.worktrees/${i}\0branch refs/heads/topic-${i}\0\0`,
        ).join(""),
    ),
  };
}
test("the count includes empty linked worktrees and has its own hit area", () => {
  const worktrees = snapshot(),
    ws = workspaceEntry({ id: viewerRef.workspace(1, 1), name: "repo", cwd: "/repo", active: true, worktrees });
  const view = View.init(120, 40, true, 0, 0).withWorkspaces(1, 0);
  expect(worktreeLabel(ws)).toBe("⑂4");
  expect(worktreeAt(view, [ws], 24, 3)).toBe(ws);
  expect(worktreeAt(view, [ws], 20, 3)).toBeNull();
  expect(worktreeAt(view, [ws], 20, 2)).toBeNull();
  expect(worktreeAt(view, [ws], 2, 3)).toBeNull();
  expect(worktreeLabel({ ...ws, worktrees: snapshot(0) })).toBe("");
});
const statusRow = (ws: WorkspaceEntry, width: number): string => {
  const view = View.init(100, 30, true, 0, 0).withWidth(width).withWorkspaces(1, 0),
    w = new Writer();
  view.draw(w, [], [ws]);
  return screen.lines(w.buffered(), 100, 30)[3].slice(0, width);
};
test("the worktree count yields so the activity indicator stays", () => {
  const ws = workspaceEntry({
    id: viewerRef.workspace(1, 1),
    name: "repo",
    cwd: "/repo",
    active: true,
    working: 1,
    worktrees: snapshot(18),
  });
  const narrow = View.init(100, 30, true, 0, 0).withWidth(27).withWorkspaces(1, 0);
  for (const unread of [0, 2]) {
    ws.unread = unread;
    expect(statusRow(ws, 27)).toContain("▶1");
    expect(statusRow(ws, 27)).toContain("⑂18");
    const badge = worktreeBadge(narrow, [ws], ws.id)!;
    expect(badge.w).toBe(3);
    expect(worktreeAt(narrow, [ws], badge.x, badge.y)).toBe(ws);
    expect(worktreeAt(narrow, [ws], badge.x - 1, badge.y)).toBeNull();
  }
  expect(statusRow(ws, 27)).toContain("2 unread →");
  const tiny = View.init(100, 30, true, 0, 0).withWidth(18).withWorkspaces(1, 0);
  expect(statusRow(ws, 18)).toContain("▶1");
  expect(statusRow(ws, 18)).not.toContain("⑂");
  expect(worktreeBadge(tiny, [ws], ws.id)).toBeNull();
  // The framed sidebar draws in its lists' view, a column narrower.
  ws.unread = 1;
  expect(statusRow(ws, 22)).not.toContain("⑂");
  expect(worktreeBadge(View.init(100, 30, true, 0, 0).withWidth(22).withWorkspaces(1, 0), [ws], ws.id)).toBeNull();
});
test("the tool count yields to the activity indicator", () => {
  const stats = { tools: 999_000, input: 0, output: 0, tokens_known: true };
  const ws = workspaceEntry({
    id: viewerRef.workspace(1, 1),
    name: "repo",
    cwd: "/repo",
    active: true,
    working: 1,
    unread: 1,
    stats,
  });
  expect(statusRow(ws, 19)).toContain("▶1");
  expect(statusRow(ws, 19)).not.toContain("⚒");
});
test("the count and table hide dead worktrees but retain locked and temporarily unavailable checkouts", () => {
  const data = snapshot(6);
  data.entries[1].prunable = "";
  data.entries[2].prunable = "gitdir file points to non-existent location";
  data.entries[3].prunable = "unavailable";
  data.entries[3].locked = "";
  data.entries[5].prunable = "stale metadata";
  data.entries[5].available = true;
  data.entries[6].available = true;
  const ws = workspaceEntry({
    id: viewerRef.workspace(1, 1),
    name: "repo",
    cwd: "/repo",
    active: true,
    worktrees: data,
  });
  expect(worktreeLabel(ws)).toBe("⑂4");
  const state = new State(),
    w = new Writer();
  state.selected = data.entries[1].path;
  draw(w, geometry(100, 30, 28, 3, 4)!, "repo", "/repo", data, state);
  const text = screen.text(w.buffered(), 100, 30);
  expect(text).toContain("4 worktrees");
  expect(text).not.toContain("topic-0");
  expect(text).not.toContain("topic-1");
  for (const label of ["topic-2", "topic-3", "topic-4", "topic-5"]) expect(text).toContain(label);
  expect(data.entries).toHaveLength(7);
});
test("a locked worktree with a long name gives up room for its lock", () => {
  const data = parseInventory(
      "worktree /repo\0branch refs/heads/main\0\0" +
        "worktree /repo/.worktrees/long\0branch refs/heads/worktree-a-very-long-branch-name-for-locks\0\0",
    ),
    state = new State(),
    w = new Writer();
  data[1].locked = "on a USB disk";
  draw(w, geometry(100, 30, 28, 3, 1)!, "repo", "/repo", { ...snapshot(0), entries: data }, state);
  expect(screen.text(w.buffered(), 100, 30)).toContain("› worktree-a-ver…  locked  0");
});
test("rows show agents at work, the comparison, age, last edit and line counts", () => {
  const data = snapshot(2),
    now = Date.UTC(2026, 9, 11),
    [topic, quiet] = data.entries.slice(1);
  Object.assign(topic, {
    available: true,
    comparison: { ahead: 6n, behind: 12n },
    changes: { total: 3, staged: 0, modified: 2, untracked: 1, conflicted: 0, added: 142, removed: 38 },
    created: now - 3 * 86400000,
    edited: now - 12 * 60000,
  });
  Object.assign(quiet, {
    available: true,
    comparison: { ahead: 0n, behind: 5n },
    changes: { total: 0, staged: 0, modified: 0, untracked: 0, conflicted: 0, added: 0, removed: 0 },
  });
  const state = new State();
  state.agents = new Map([[topic.path, { agents: 4, working: 1, attention: 1 }]]);
  const w = new Writer();
  draw(w, geometry(140, 30, 28, 3, 2)!, "repo", "/repo", data, state, null, now);
  const text = screen.text(w.buffered(), 140, 30);
  for (const header of ["AGENTS", "VS MAIN", "AGE", "EDITED", "UNCOMMITTED CHANGES"]) expect(text).toContain(header);
  const row = (label: string) => text.split("\n").find(l => l.includes(label));
  expect(row("topic-0")).toMatch(/1▶ 1● 2○ +↑6 ↓12 +3d +12m ago +3 files {2}\+142 −38/);
  expect(row("topic-1")).toMatch(/0 +↑0 ↓5 +— +— +Clean/);
  // Working agents as the sidebar marks them; lines added and removed as a diff colors them.
  expect(w.buffered()).toContain(`\x1b[1m${fgRgb(colors.accent)}1▶`);
  // The selected worktree is filled.
  expect(w.buffered()).toContain(bgRgb(colors.selected));
  expect(w.buffered()).toContain(`${fgRgb(colors.accent)}+142`);
  expect(w.buffered()).toContain(`${fgRgb(colors.hot)}−38`);
  // Commits main doesn't have are warm.
  expect(w.buffered()).toContain(`${fgRgb(colors.warm)}↑6`);
  expect(w.buffered()).not.toContain(`${fgRgb(colors.warm)}↑0`);
});
test("headings sort the rows, the sorted one marked and turned around by a second click", () => {
  const data = snapshot(3),
    now = Date.UTC(2026, 9, 11),
    [a, b, c] = data.entries.slice(1);
  Object.assign(a, { comparison: { ahead: 2n, behind: 0n }, created: now - 3600000, edited: now - 60000 });
  Object.assign(b, { comparison: { ahead: 9n, behind: 1n }, created: now - 86400000, edited: null });
  Object.assign(c, { comparison: null, created: now - 60000, edited: now - 7200000 });
  const state = new State(),
    rect = geometry(140, 30, 28, 3, 3)!,
    x = columnsFor(rect.w).x,
    order = () => state.entries(data).map(worktrees.label),
    heading = () => {
      const w = new Writer();
      draw(w, rect, "repo", "/repo", data, state, null, now);
      return screen.lines(w.buffered(), 140, 30)[rect.y + 4];
    };
  // The latest edit first, worktrees without one last.
  expect(order()).toEqual(["topic-0", "topic-2", "topic-1"]);
  expect(heading()).toContain("↓EDITED");
  // Counts run down first; worktrees without one stay last both ways.
  expect(state.click(rect, rect.x + x.main! + 2, rect.y + 4)).toBe(true);
  expect(order()).toEqual(["topic-1", "topic-0", "topic-2"]);
  expect(heading()).toMatch(/ WORKTREE .*↓VS MAIN/);
  state.click(rect, rect.x + x.main! + 2, rect.y + 4);
  expect(order()).toEqual(["topic-0", "topic-1", "topic-2"]);
  expect(heading()).toContain("↑VS MAIN");
  // Times run from the newest, and a heading's mark is part of it.
  state.click(rect, rect.x + x.age! - 1, rect.y + 4);
  expect(order()).toEqual(["topic-2", "topic-0", "topic-1"]);
  expect(heading()).toContain("↓AGE");
  // Names run from A.
  state.click(rect, rect.x + 3, rect.y + 4);
  expect(order()).toEqual(["topic-0", "topic-1", "topic-2"]);
  expect(heading()).toContain("↑WORKTREE");
  state.click(rect, rect.x + 3, rect.y + 4);
  expect(order()).toEqual(["topic-2", "topic-1", "topic-0"]);
  expect(heading()).toContain("↓WORKTREE");
  // Only the heading row sorts, and the sort outlasts the overview.
  expect(sortAt(rect, rect.x + x.main!, rect.y + 5)).toBeNull();
  expect(state.click(rect, rect.x + x.main!, rect.y + 3)).toBe(false);
  state.clear();
  expect(order()).toEqual(["topic-2", "topic-1", "topic-0"]);
  // Browsing follows the order shown.
  state.select("/repo/.worktrees/1");
  state.move(data, 1);
  expect(state.selected).toBe("/repo/.worktrees/0");
});
test("the overview counts each worktree's agents, and those working, as the sidebar does", () => {
  const data = snapshot(2);
  data.agents = [{ target: { headless: 7 }, path: data.entries[2].path, source: "write", stale: false }];
  const row = (state: string) => {
    const view = new Controller({ request: (async () => ({})) as any });
    view.width = 140;
    view.height = 30;
    view.receiveSnapshot({
      workspaces: [
        {
          id: 1,
          name: "repo",
          cwd: "/repo",
          worktrees: data,
          model: { nodes: [{ pane: 1 }], tabs: [{ id: 1, root: 0 }], revision: 0 },
        },
      ],
      panes: [{ id: 1, workspace: 1, tab: 1, cols: 80, rows: 24, cwd: "/repo" }],
      headless_sessions: [
        {
          id: 7,
          workspace: 1,
          provider: "codex",
          cwd: "/repo",
          state,
          agent: { provider: "codex", session: "s", cwd: "/repo", state },
        },
      ],
    });
    view.input_state.attached = true;
    view.worktree_card.workspace = view.workspaceRef(1);
    view.worktree_card.pinned = true;
    return screen.lines(view.frame(), 140, 30).find(l => l.includes("topic-1"))!;
  };
  expect(row("idle")).toMatch(/\.\/\.worktrees\/1 +1○ +—/);
  expect(row("working")).toMatch(/\.\/\.worktrees\/1 +1▶ +—/);
});
test("with briefs on, each worktree's second line holds its brief in the state it's in", () => {
  const data = snapshot(5),
    now = Date.UTC(2026, 9, 11),
    linked = data.entries.slice(1);
  for (const [i, e] of linked.entries())
    Object.assign(e, {
      available: true,
      comparison: { ahead: i === 4 ? 0n : 1n, behind: 0n },
      changes: { total: 0, staged: 0, modified: 0, untracked: 0, conflicted: 0, added: 0, removed: 0 },
    });
  const state = new State();
  state.briefs = new Map(
    [
      { path: linked[0].path, label: "Search queries", phase: "ready" },
      { path: linked[1].path, label: "Fuzzy search", phase: "ready" },
      { path: linked[2].path, label: null, phase: "writing" },
      { path: linked[3].path, label: null, phase: "failed" },
    ].map(b => [b.path, b as Brief]),
  );
  const w = new Writer(),
    rect = geometry(140, 30, 28, 3, 5, 0, state.lines())!;
  expect(rect.h).toBe(8 + 5 * 2);
  draw(w, rect, "repo", "/repo", data, state, null, now);
  const lines = screen.lines(w.buffered(), 140, 30);
  const under = (label: string) => lines[lines.findIndex(l => l.includes(label)) + 1];
  expect(under("topic-0")).toContain("╰ Search queries");
  expect(under("topic-1")).toMatch(/╰ Fuzzy search +│/);
  expect(under("topic-2")).toContain("...");
  expect(under("topic-3")).toContain("Brief failed");
  expect(under("topic-4")).toContain("Nothing beyond main");
  expect(lines.join("\n")).toContain("hold ⌫ remove · r refresh · Esc close");
  // The selected row's hit area covers both its lines.
  state.select(linked[0].path);
  expect(state.hit(data, rect, rect.x + 4, rect.y + 6)).toBe(linked[0].path);
  expect(state.hit(data, rect, rect.x + 4, rect.y + 7)).toBe(linked[1].path);
});
test("r asks the daemon to brief the overview's worktrees again", async () => {
  const requests: any[] = [];
  const view = new Controller({
    request: (async (op: string, fields: any) => {
      requests.push({ op, ...Object(fields) });
      return { ok: true };
    }) as any,
  });
  view.receiveSnapshot({
    workspaces: [
      { id: 1, name: "repo", cwd: "/repo", worktrees: snapshot(2), model: { nodes: [], tabs: [], revision: 0 } },
    ],
    panes: [],
    headless_sessions: [],
  });
  view.input_state.attached = true;
  view.worktree_card.workspace = view.workspaceRef(1);
  view.worktree_card.pinned = true;
  await view.input(Buffer.from("r"));
  expect(requests.filter(r => r.op === "worktree.brief")).toEqual([{ op: "worktree.brief", workspace: 1 }]);
});
test("a narrow card drops age, then the comparison, then the last edit", () => {
  const names = (width: number) => Object.keys(columnsFor(width).x).sort();
  expect(names(100)).toEqual(["age", "agents", "changes", "edited", "main"]);
  expect(names(88)).toEqual(["age", "agents", "changes", "edited", "main"]);
  expect(names(80)).toEqual(["agents", "changes", "edited", "main"]);
  expect(names(70)).toEqual(["agents", "changes", "edited"]);
  expect(names(60)).toEqual(["agents", "changes"]);
  for (const width of [100, 88, 80, 70, 60]) expect(columnsFor(width).room).toBeGreaterThanOrEqual(24);
});

test("translated worktree columns keep name room and never overwrite their neighboring heading", () => {
  const previous = i18n.language();
  try {
    for (const language of ["en", "zh", "ja", "ko", "ru"] as const) {
      i18n.setLanguage(language);
      for (const width of [52, 60, 80, 100]) {
        const rect = geometry(width + 3, 30, 0, 3, 1)!,
          layout = columnsFor(rect.w);
        const w = new Writer();
        draw(w, rect, "repo", "/repo", snapshot(1), new State());
        const heading = screen.lines(w.buffered(), width + 3, 30)[rect.y + 4];
        expect(layout.room).toBeGreaterThanOrEqual(24);
        for (const [name, label] of [
          ["agents", i18n.t`AGENTS`],
          ["main", i18n.t`VS MAIN`],
          ["age", i18n.t`AGE`],
          ["edited", i18n.t`EDITED`],
          ["changes", i18n.t`UNCOMMITTED CHANGES`],
        ] as const) {
          if (layout.x[name] === undefined) continue;
          expect(heading).toContain(ellipsis(label, layout.widths[name]! - Number(name !== "changes")));
          expect(sortAt(rect, rect.x + layout.x[name]!, rect.y + 4)).toBe(name);
        }
        expect(heading.trimEnd().endsWith("│")).toBe(true);
      }
    }
  } finally {
    i18n.setLanguage(previous);
  }
});

test("animated and settled worktree briefs preserve wide glyphs and combining marks", () => {
  for (const phase of ["writing", "ready"] as const) {
    const data = snapshot(1),
      state = new State(),
      entry = data.entries[1];
    entry.comparison = { ahead: 1n, behind: 0n };
    state.briefs = new Map([[entry.path, { path: entry.path, label: "Cafe\u0301 中文 か\u3099完了", phase }]]);
    const w = new Writer();
    draw(w, geometry(140, 30, 28, 3, 1, 0, 2)!, "repo", "/repo", data, state);
    expect(screen.text(w.buffered(), 140, 30).normalize("NFC")).toContain("╰ Café 中文 が完了");
  }
});
test("paths read from the main checkout, a temporary directory or home", () => {
  expect(displayPath("/repo/.claude/worktrees/a", "/repo")).toBe("./.claude/worktrees/a");
  expect(displayPath("/dev/repo-topic", "/dev/repo")).toBe("../repo-topic");
  const tmp = tmpdir().replace(/\/+$/, "");
  expect(displayPath(join(realpathSync(tmp), "wt", "a"), "/repo")).toBe(`${tmp === "/tmp" ? "/tmp" : "$TMPDIR"}/wt/a`);
  expect(displayPath(join(realpathSync("/tmp"), "x", "a"), "/repo")).toBe("/tmp/x/a");
  expect(displayPath(join(homedir(), "src", "a"), "/repo")).toBe("~/src/a");
});
test("the table renders unknown values distinctly and retains selection by checkout path", () => {
  const data = snapshot(20),
    state = new State(),
    rect = geometry(100, 30, 28, 3, 20)!;
  data.entries[1].available = true;
  data.entries[1].comparison = { ahead: 0n, behind: 2n };
  data.entries[1].changes = { total: 0, staged: 0, modified: 0, untracked: 0, conflicted: 0, added: 0, removed: 0 };
  const w = new Writer();
  draw(w, rect, "repo", "/repo", data, state);
  const text = screen.text(w.buffered(), 100, 30);
  for (const label of ["20 worktrees", "AGENTS", "EDITED", "UNCOMMITTED CHANGES", "Clean", "Missing", "./.worktrees/0"])
    expect(text).toContain(label);
  expect(text).not.toContain("merged");
  expect(text).not.toContain("Summary");
  expect(text).not.toContain("staged");
  expect(text).not.toContain("/repo/.worktrees/");
  state.move(data, 15);
  expect(state.hit(data, rect, rect.x + 4, rect.y + 5)).toBe(
    data.entries[state.offset(data.entries.slice(1), rect) + 1].path,
  );
  const selected = state.selected;
  data.entries.splice(2, 1);
  expect(data.entries.slice(1)[state.index(data.entries.slice(1))].path).toBe(selected!);
  expect(geometry(50, 30, 28, 3, 4)).toBeNull();
  expect(geometry(100, 11, 28, 3, 4)).toBeNull();
});
test("moving past the last shown worktree scrolls the list a row, with a thumb on its edge", () => {
  const data = snapshot(30),
    state = new State(),
    rect = geometry(100, 20, 28, 3, 30)!,
    shown = () => {
      const w = new Writer();
      draw(w, rect, "repo", "/repo", data, state);
      return screen.lines(w.buffered(), 100, 20).slice(rect.y + 5, rect.y + 5 + state.capacity(rect));
    };
  expect(state.capacity(rect)).toBe(10);
  state.move(data, 10);
  let rows = shown();
  expect(rows[0]).toContain("topic-1 ");
  expect(rows[9]).toContain("› topic-10 ");
  expect(rows[0]).toContain("┃");
  expect(rows[9]).not.toContain("┃");
  // Back up the list, the rows stay put until the selection reaches the top.
  state.move(data, -9);
  expect(shown()[0]).toContain("› topic-1 ");
  state.move(data, -1);
  expect(shown()[0]).toContain("› topic-0 ");
  state.move(data, 29);
  rows = shown();
  expect(rows[0]).toContain("topic-20 ");
  expect(rows[9]).toContain("› topic-29 ");
  expect(rows[9]).toContain("┃");
  // A list that fits has no thumb.
  const few = snapshot(4),
    small = geometry(100, 20, 28, 3, 4)!,
    w = new Writer();
  draw(w, small, "repo", "/repo", few, new State());
  expect(screen.text(w.buffered(), 100, 20)).not.toContain("┃");
});
test("wire decoding defaults older snapshots and retains wide comparison counts", () => {
  expect(worktreeSnapshot(undefined)).toBeNull();
  const value = {
    ...snapshot(1),
    entries: [{ ...snapshot(1).entries[1], comparison: { ahead: "9007199254740993", behind: 0 } }],
  };
  expect(worktreeSnapshot(value)?.entries[0].comparison?.ahead).toBe(9007199254740993n);
});
test("pinned worktrees own keys and paste; Escape closes the table without reaching the pane", async () => {
  const view = new Controller({
    request: transport(async () => {
      throw Error("UnexpectedRequest");
    }).request,
  });
  view.receiveSnapshot({
    workspaces: [
      { id: 1, name: "repo", cwd: "/repo", worktrees: snapshot(), model: { nodes: [], tabs: [], revision: 0 } },
    ],
    panes: [],
  });
  await view.perform({ name: "worktrees", value: view.workspaceRef(1) });
  expect(view.worktreeDetail()).toEqual(view.workspaceRef(1));
  expect((view as any).pasteTarget()).toBe("discard");
  await (view as any).key(106);
  expect(view.worktree_card.selected).toBe("/repo/.worktrees/1");
  await (view as any).key(27);
  expect(view.worktreeDetail()).toBeNull();
});

/** A viewer with the overview open on two worktrees, and the daemon's requests. */
async function removing() {
  const requests: any[] = [];
  const view = new Controller({
    request: transport(async (op, fields) => {
      requests.push({ op, ...Object(fields) });
      return op === "worktree.remove" ? { ok: true, removal: 7 } : { ok: true };
    }).request,
  });
  const report = (worktrees: Snapshot, worktree_removal: unknown) =>
    view.receiveSnapshot({
      workspaces: [
        { id: 1, name: "repo", cwd: "/repo", worktrees, worktree_removal, model: { nodes: [], tabs: [], revision: 0 } },
      ],
      panes: [],
    });
  report(snapshot(2), null);
  await view.perform({ name: "worktrees", value: view.workspaceRef(1) });
  const shown = () => screen.text(view.frame(), 100, 30);
  /** Holds ⌫ until the hold completes, as key repeat would. */
  const hold = async () => {
    await (view as any).key(127);
    clock.advance(300);
    for (let i = 0; i < 60 && view.worktree_card.removal.phase === "held"; i++) {
      await (view as any).key(127);
      if (i === 10) expect(shown()).toContain("Removing topic-0 · branch kept");
      clock.advance(50);
    }
    await view.tasks.idle();
  };
  return { view, requests, report, shown, hold };
}
test("holding ⌫ removes the selected worktree; the footer says what goes", async () => {
  const { view, requests, report, shown, hold } = await removing();
  try {
    expect(shown()).toContain("hold ⌫ remove");
    await hold();
    expect(requests.filter(r => r.op === "worktree.remove")).toEqual([
      { op: "worktree.remove", workspace: 1, path: "/repo/.worktrees/0" },
    ]);
    expect(view.worktree_card.removal.phase).toBe("removing");
    // A report from an earlier removal is not this one's.
    report(snapshot(2), { id: 6, path: "/repo/.worktrees/0", phase: "stopped", error: "" });
    await view.expireInput();
    expect(view.worktree_card.removal.phase).toBe("removing");
    const gone = snapshot(2);
    gone.entries.splice(1, 1);
    report(gone, { id: 7, path: "/repo/.worktrees/0", phase: "done", error: "" });
    await view.expireInput();
    expect(view.worktree_card.removal.phase).toBe("removed");
    expect(view.worktree_card.selected).toBe("/repo/.worktrees/1");
    // The key still down doesn't start on the next worktree.
    for (let i = 0; i < 20; i++) {
      await (view as any).key(127);
      clock.advance(50);
    }
    expect(view.worktree_card.removal.target?.path).toBe("/repo/.worktrees/0");
  } finally {
    clock.reset();
  }
});
test("a big worktree shows Git still deleting it once the ending has played, and Esc stops it", async () => {
  const { view, requests, report, shown, hold } = await removing();
  try {
    await hold();
    report(snapshot(2), { id: 7, path: "/repo/.worktrees/0", phase: "deleting", error: "" });
    // During the ending, the row comes apart; after it, Git is still at work.
    expect(shown()).not.toContain("Deleting...");
    clock.advance(3000);
    await view.expireInput();
    const text = shown();
    expect(text).toContain("Deleting...");
    expect(text).toContain("━━━━━━━━");
    expect(text).toContain("Removing topic-0 · Esc stop");
    // Esc stops the deletion rather than closing the overview.
    await (view as any).key(27);
    expect(requests.at(-1)).toEqual({ op: "worktree.stop", workspace: 1 });
    expect(view.worktreeDetail()).toEqual(view.workspaceRef(1));
    report(snapshot(2), { id: 7, path: "/repo/.worktrees/0", phase: "stopped", error: "" });
    await view.expireInput();
    expect(view.worktree_card.removal.phase).toBe("stopped");
    expect(shown()).toContain("Stopped removing topic-0 · some of its files may be gone");
    expect(shown()).toContain("topic-0");
    // Esc again closes it.
    await (view as any).key(27);
    expect(view.worktreeDetail()).toBeNull();
  } finally {
    clock.reset();
  }
});
test("holding ⌫ on a locked worktree ends on its band; Esc keeps it and Enter removes it", async () => {
  const { view, requests, report, shown } = await removing();
  const lock = "claude session topic-0 (pid 20579 start Sat Oct 31 20:02:56 2026)";
  try {
    const data = snapshot(2);
    data.entries[1].locked = lock;
    data.entries[1].holder = "exited";
    report(data, null);
    expect(shown()).toContain("› topic-0  locked  ./…/0");
    const hold = async () => {
      await (view as any).key(127);
      clock.advance(300);
      for (let i = 0; i < 60 && view.worktree_card.removal.phase === "held"; i++) {
        await (view as any).key(127);
        if (i === 10) expect(shown()).toContain("Removing topic-0 · locked · branch kept");
        clock.advance(50);
      }
    };
    await hold();
    expect(view.worktree_card.removal.phase).toBe("confirm");
    clock.advance(1000);
    const text = shown();
    expect(text).toContain("› topic-0  locked");
    expect(text).toMatch(/▎  LOCKED .* Enter  remove/);
    expect(text).toContain("▎  claude session topic-0 · exited");
    expect(text).toContain("Removing topic-0 · locked · branch kept");
    expect(requests.some(r => r.op === "worktree.remove")).toBe(false);
    // Esc keeps it: the row comes back, and the overview stays open.
    await (view as any).key(27);
    expect(view.worktreeDetail()).toEqual(view.workspaceRef(1));
    clock.advance(1000);
    await view.expireInput();
    expect(view.worktree_card.removal.phase).toBe("idle");
    expect(shown()).toContain("› topic-0  locked");
    expect(shown()).not.toContain("LOCKED");
    // A lock that changed while its band showed isn't the one Enter confirms.
    await hold();
    const relocked = snapshot(2);
    relocked.entries[1].locked = "on a USB disk";
    report(relocked, null);
    await (view as any).key(13);
    expect(requests.some(r => r.op === "worktree.remove")).toBe(false);
    expect(view.worktree_card.removal.phase).toBe("failed");
    expect(shown()).toContain("Couldn't remove topic-0 · its lock changed");
    report(data, null);
    clock.advance(worktreeRemoval.message_ms + 100);
    await view.expireInput();
    // Held again, Enter removes it, naming the lock it showed.
    await hold();
    await (view as any).key(13);
    expect(requests.filter(r => r.op === "worktree.remove")).toEqual([
      { op: "worktree.remove", workspace: 1, path: "/repo/.worktrees/0", locked: lock },
    ]);
    expect(view.worktree_card.removal.phase).toBe("removing");
  } finally {
    clock.reset();
  }
});
test("after a removal the cursor stays on its line while the row below moves up to it", () => {
  const before = snapshot(3),
    after = { ...before, entries: before.entries.filter(e => e.path !== "/repo/.worktrees/1") },
    state = new State(),
    hold = state.removal,
    linked = before.entries.slice(1),
    t = worktreeRemoval.target(1, linked[1], 1, 0);
  state.selected = linked[1].path;
  let now = 0;
  hold.press(now, t, "dust");
  for (now = 250; !hold.press(now, t, "dust"); now += 50);
  const end = now + worktreeRemoval.finale_ms.dust;
  hold.settle(now + 100, null);
  state.select(linked[2].path);
  const frame = (at: number) => {
    const shown = listing(after, state, at),
      rect = geometry(100, 30, 28, 3, shown.entries.length, shown.closed)!,
      w = new Writer();
    draw(w, rect, "repo", "/repo", after, state, null, at);
    return { lines: screen.lines(w.buffered(), 100, 30), row: rect.y + 6, h: rect.h };
  };
  // While the ending plays, no row has the cursor; the row before has its own.
  const playing = frame(end - 10);
  expect(playing.lines.some(l => l.includes("›"))).toBe(false);
  expect(playing.lines[playing.row - 1]).toContain("topic-0");
  // Then the one-line row closes, and topic-2 moves up to the cursor on its line.
  const closed = frame(end);
  expect(closed.lines[closed.row]).toContain("› topic-2");
  expect(closed.h).toBe(playing.h - 1);
});

function browsing() {
  const requests: any[] = [];
  const data = snapshot(2);
  data.agents = [{ target: { headless: 7 }, path: data.entries[2].path, source: "write", stale: false }];
  // A shell in the only tab, and a daemon that opens resumed agents asleep in new tabs.
  const model = { nodes: [{ pane: 1 }] as any[], tabs: [{ id: 1, root: 0 }], revision: 0 },
    state = {
      workspaces: [{ id: 1, name: "repo", cwd: "/repo", worktrees: data, model }],
      panes: [{ id: 1, workspace: 1, tab: 1, cols: 80, rows: 24, cwd: "/repo" }] as any[],
      headless_sessions: [
        {
          id: 7,
          workspace: 1,
          provider: "codex",
          cwd: "/repo",
          state: "idle",
          agent: { provider: "codex", name: "Search agent", session: "running", cwd: "/repo" },
        },
      ],
    };
  const view = new Controller({
    request: transport(async (op, fields: any) => {
      requests.push({ op, ...Object(fields) });
      if (op === "session.snapshot") return state;
      // A new agent opens awake in a new tab; renames are taken as asked.
      const create = fields?.command?.["agent.create"];
      if (create) {
        const id = state.panes.length + 1;
        model.nodes.push({ pane: id });
        model.tabs.push({ id, root: model.nodes.length - 1 });
        model.revision += 1;
        state.panes.push({ id, workspace: 1, tab: id, cols: 80, rows: 24, cwd: create.cwd });
        return { result: { pane: id, workspace: 1 } };
      }
      if (fields?.command?.["pane.rename"]) return { result: {} };
      const resume = fields?.command?.["agent.resume"];
      if (!resume?.asleep) throw Error("TestResume");
      const id = state.panes.length + 1,
        agent = { provider: resume.provider, session: resume.session, name: resume.name, cwd: resume.cwd };
      model.nodes.push({ pane: id });
      model.tabs.push({ id, root: model.nodes.length - 1 });
      model.revision += 1;
      state.panes.push({ id, workspace: 1, tab: id, cols: 80, rows: 24, cwd: resume.cwd, dormant: true, agent });
      return { result: { pane: id, workspace: 1 } };
    }).request,
  });
  view.receiveSnapshot(state);
  view.launch_previews.history = {
    pending: false,
    entries: Array.from({ length: 5 }, (_, i) =>
      launcherResume.historyEntry({
        provider: "claude",
        session: `session-${i}`,
        title: `Recent ${i}`,
        cwd: data.entries[1].path,
        updated_at: 1000 - i,
      }),
    ),
  };
  view.input_state.attached = true;
  view.worktree_card.workspace = view.workspaceRef(1);
  view.link_tooltip.shown = true;
  view.link_tooltip.suppressed = false;
  view.link_tooltip.target = { worktree: view.workspaceRef(1) };
  view.pointer = { x: 24, y: 3 };
  return { view, requests };
}
test("hovered worktrees own legacy, application and Kitty arrows before hover cancellation", async () => {
  for (const down of ["\x1b[B", "\x1bOB", "\x1b[57353u", "j"]) {
    const { view, requests } = browsing();
    await view.input(Buffer.from(down));
    expect(view.worktreeDetail()).toEqual(view.workspaceRef(1));
    expect(view.worktree_card.pinned).toBe(true);
    expect(view.worktree_card.selected).toBe("/repo/.worktrees/1");
    expect(view.agentEntries().some(e => e.name === "Search agent")).toBe(true);
    expect((view as any).sidebarEntries().some((e: any) => e.worktree?.ghost)).toBe(false);
    expect(requests).toHaveLength(0);
    await view.input(Buffer.from("\x1b[A"));
    const entries = (view as any).sidebarEntries();
    expect(entries.filter((e: any) => !isAgent(e.target) && "asleep" in e.target)).toHaveLength(3);
    expect(entries.some((e: any) => e.name === "Search agent")).toBe(true);
    await view.input(Buffer.from("\x1b[27u"));
    expect(view.worktreeDetail()).toBeNull();
  }
  const { view } = browsing();
  await view.input(Buffer.from("\x1b"));
  await view.input(Buffer.from("[B"));
  expect(view.worktree_card.selected).toBe("/repo/.worktrees/1");
});
test("pasting over a hovered overview pins it and keeps later typing out of the pane", async () => {
  const { view, requests } = browsing();
  await view.input(Buffer.from("\x1b[200~a\x1b[201~x"));
  expect(view.worktree_card.pinned).toBe(true);
  expect(view.worktreeDetail()).toBe(view.workspaceRef(1));
  expect(view.runtime.pane(1)!.terminal.pending).toEqual([]);
  expect(requests).toHaveLength(0);
});
test("⌫ or Delete on a hovered overview starts removing rather than closing it", async () => {
  for (const key of ["\x7f", "\x08", "\x1b[3~"]) {
    const { view, requests } = browsing();
    await view.input(Buffer.from(key));
    expect(view.worktreeDetail()).toEqual(view.workspaceRef(1));
    expect(view.worktree_card.pinned).toBe(true);
    expect(view.worktree_card.removal.phase).toBe("held");
    expect(view.worktree_card.removal.target?.path).toBe("/repo/.worktrees/0");
    expect(requests).toHaveLength(0);
  }
});
test("Enter on a worktree with no agent opens the agent picker there", async () => {
  const view = new Controller({ request: transport(async () => ({})).request });
  view.receiveSnapshot({
    workspaces: [
      { id: 1, name: "repo", cwd: "/repo", worktrees: snapshot(2), model: { nodes: [], tabs: [], revision: 0 } },
    ],
    panes: [],
  });
  view.launch_previews.history = { pending: false, entries: [] };
  await view.perform({ name: "worktrees", value: view.workspaceRef(1) });
  expect(screen.text(view.frame(), 100, 30)).toContain("Enter new agent");
  await (view as any).key(13);
  expect(view.worktreeDetail()).toBeNull();
  expect(view.agent_launcher?.cwd).toBe("/repo/.worktrees/0");
});
test("a ghost previews a worktree's newest conversations as agents; Enter brings them back asleep", async () => {
  const { view, requests } = browsing(),
    path = "/repo/.worktrees/0";
  let entries = (view as any).sidebarEntries();
  expect(entries[0].worktree.ghost).toBe(true);
  expect(entries[0].enter).toBe(0);
  view.worktree_agents.appeared_at -= 300;
  expect((view as any).sidebarEntries()[0].enter).toBeNull();
  expect(entries.filter((e: any) => !isAgent(e.target) && "asleep" in e.target).map((e: any) => e.name)).toEqual([
    "Recent 0",
    "Recent 1",
    "Recent 2",
  ]);
  expect(entries.some((e: any) => e.name === "Search agent")).toBe(true);
  const text = screen.text(view.frame(), 100, 30);
  expect(text).toContain("Recent 0");
  expect(text).not.toContain("Recent 3");
  expect(text).not.toContain("more");
  expect(text).toContain("Search agent");
  expect(text).toContain("╭┄┄┄");
  expect(text).toContain("Enter resume agents");
  expect(text).toContain("⌥ topic-0");
  await view.input(Buffer.from("\r"));
  await view.tasks.idle();
  expect(view.worktreeDetail()).toBeNull();
  expect(requests.filter(r => r.op === "session.command").map(r => r.command)).toEqual(
    [0, 1, 2].map(i => ({
      "agent.resume": {
        workspace: 1,
        cwd: path,
        provider: "claude",
        session: `session-${i}`,
        asleep: true,
        name: `Recent ${i}`,
      },
    })),
  );
  entries = (view as any).sidebarEntries();
  expect(entries.some((e: any) => e.worktree?.ghost || (!isAgent(e.target) && "asleep" in e.target))).toBe(false);
  const group = entries.findIndex((e: any) => e.target.checkout === path);
  expect(entries.slice(group + 1, group + 4).map((e: any) => [e.target, e.name])).toEqual([
    [viewerRef.pane(view.machine.id, 2), "Recent 0"],
    [viewerRef.pane(view.machine.id, 3), "Recent 1"],
    [viewerRef.pane(view.machine.id, 4), "Recent 2"],
  ]);
  // They stay asleep: focus stays on the shell.
  expect(view.focused()?.id).toBe(1);
});
test("clicking a ghost's agent brings its group back and wakes it; entering a live group focuses its agent", async () => {
  const { view, requests } = browsing();
  const entries = (view as any).sidebarEntries();
  await view.perform({ name: "worktree-agent", value: entries.findIndex((e: any) => e.target.asleep === "session-1") });
  await view.tasks.idle();
  expect(requests.filter(r => r.command?.["agent.resume"]?.asleep)).toHaveLength(3);
  expect(view.focused()?.id).toBe(3);
  const { view: live } = browsing();
  await live.input(Buffer.from("\x1b[B\r"));
  expect(live.headless_notice).toBe(7);
  expect(live.worktreeDetail()).toBeNull();
  expect(live.agentEntries().filter(e => e.name === "Search agent")).toHaveLength(1);
});
test("Escape removes an uncommitted ghost without changing normal agents", async () => {
  const { view } = browsing();
  expect((view as any).sidebarEntries().some((e: any) => e.worktree?.ghost)).toBe(true);
  await view.input(Buffer.from("\x1b[27u"));
  const entries = (view as any).sidebarEntries();
  expect(entries.some((e: any) => e.worktree?.ghost)).toBe(false);
  expect(entries.some((e: any) => !isAgent(e.target) && "asleep" in e.target)).toBe(false);
  expect(entries.some((e: any) => e.name === "Search agent")).toBe(true);
});
test("browsing an offscreen group scrolls the existing sidebar without a duplicate", async () => {
  const { view } = browsing(),
    original = view.runtime.snapshot;
  view.receiveSnapshot({
    ...original,
    headless_sessions: [
      ...Array.from({ length: 15 }, (_, i) => ({
        id: i + 20,
        workspace: 1,
        provider: "claude",
        cwd: "/repo",
        state: "idle",
        agent: { provider: "claude", name: `Root ${i}`, session: `root-${i}` },
      })),
      ...original.headless_sessions,
    ],
  });
  await view.input(Buffer.from("\x1b[B"));
  const entries = (view as any).sidebarEntries();
  const index = entries.findIndex(
    (e: any) => viewerRef.isHeadless(e.target) && e.worktree?.path === "/repo/.worktrees/1",
  );
  const side = view.sidebarView(entries);
  expect(side.offset).toBeGreaterThan(0);
  expect(index).toBeGreaterThanOrEqual(side.offset);
  expect(index).toBeLessThan(side.offset + side.capacity);
  expect(entries.filter((e: any) => e.name === "Search agent")).toHaveLength(1);
  expect(entries.filter((e: any) => e.name.startsWith("Root "))).toHaveLength(15);
  expect(entries.some((e: any) => e.worktree?.ghost)).toBe(false);
});
test("a section header folds its agents on click; a worktree's subhead opens its first agent", async () => {
  const { view } = browsing(),
    path = "/repo/.worktrees/1";
  view.prefs.sidebar_render = "dual_workspace";
  view.prefs.sidebar_sorts = { dual_workspace: "activity" };
  await view.input(Buffer.from("\x1b[27u"));
  const rows = () => (view as any).sidebarEntries();
  const header = rows().findIndex((e: any) => e.target.section === "idle" && !("workspace" in e.target));
  expect(rows()[header]).toMatchObject({ name: "idle", focused: false });
  await (view as any).selectAgent(rows()[header].target);
  expect(rows()[header].group.folded).toBe(true);
  // Its rows fade out rather than vanish.
  expect(rows().find((e: any) => e.name === "Search agent")?.exit).not.toBeNull();
  await (view as any).selectAgent(rows()[header].target);
  const subhead = rows().find((e: any) => e.target.checkout === path);
  expect(subhead.name).toBe("topic-1");
  await (view as any).selectAgent(subhead.target);
  expect(view.headless_notice).toBe(7);
});
test("entering a worktree in manual sorting preserves activity section folds", async () => {
  const { view } = browsing();
  view.prefs.sidebar_render = "dual_all";
  view.prefs.sidebar_sorts = { dual_all: "manual" };
  view.folded_sections.add("idle");
  await view.perform({ name: "worktree-select", value: "/repo/.worktrees/1" });
  await view.perform({ name: "worktree-enter" });
  expect(view.headless_notice).toBe(7);
  view.prefs.sidebar_render = "dual_workspace";
  view.prefs.sidebar_sorts = { dual_workspace: "activity" };
  expect(view.folded_sections.has("idle")).toBe(true);
});
test("entering a worktree whose agents are in a folded section opens it and focuses them", async () => {
  const { view } = browsing(),
    path = "/repo/.worktrees/1";
  view.prefs.sidebar_render = "dual_workspace";
  view.prefs.sidebar_sorts = { dual_workspace: "activity" };
  await view.input(Buffer.from("\x1b[27u"));
  await (view as any).selectAgent({ section: "idle" });
  expect((view as any).sidebarEntries().some((e: any) => e.name === "Search agent" && e.exit === null)).toBe(false);
  (view as any).revealWorktree({ workspace: 1, path }, true);
  expect(view.folded_sections.has("idle")).toBe(false);
  expect(view.headless_notice).toBe(7);
});
/** Two claude panes in the first worktree and one in the primary checkout,
 * with a daemon that records closed panes. */
function paneWorktrees() {
  const data = snapshot(2);
  data.agents = [1, 2].map(pane => ({ target: { pane }, path: data.entries[1].path, source: "write", stale: false }));
  const pane = (id: number, name: string) => ({
    id,
    workspace: 1,
    tab: id,
    cols: 80,
    rows: 24,
    agent: { provider: "claude", name, state: "idle", attention: "none", observation: { completed: 0, read: 0 } },
  });
  const state = {
    workspaces: [
      {
        id: 1,
        name: "repo",
        cwd: "/repo",
        worktrees: data,
        model: {
          nodes: [1, 2, 3].map(pane => ({ pane })),
          tabs: [1, 2, 3].map((id, root) => ({ id, root })),
          revision: 0,
        },
      },
    ],
    panes: [pane(1, "one"), pane(2, "two"), pane(3, "main")],
    conversations: [],
    headless_sessions: [],
  };
  const closed: number[] = [],
    view = new Controller({
      request: transport(async (op, fields: any) => {
        if (fields?.command?.["pane.close"]) closed.push(fields.command["pane.close"].target);
        // Each folder is a checkout of its own, with nothing changed.
        if (op === "review.summary") return { root: fields.cwd, base: null, totals: { files: 0, adds: 0, dels: 0 } };
        return op === "session.snapshot" ? state : {};
      }).request,
    });
  view.receiveSnapshot(state);
  view.input_state.attached = true;
  const rows = (): any[] => (view as any).sidebarEntries();
  /** The screen row where the entry `matches` picks starts, 1-based as mouse reports count. */
  const row = (matches: (e: any) => boolean) => {
    const entries = rows(),
      side = view.sidebarView(entries),
      index = entries.findIndex(matches);
    const y = Array.from({ length: side.rows }, (_, y) => y).find(y => {
      const hit = side.hit(5, y);
      return hit.tag === "entry" && hit.entry === index;
    })!;
    return y + 1;
  };
  const heading = (e: any) => e.target.checkout === data.entries[1].path;
  return { view, data, closed, rows, row, heading };
}
test("e in the overview starts a reviewer in the browsed worktree and pins the review to it", async () => {
  const { view, requests } = browsing();
  view.width = 200;
  await view.input(Buffer.from("e"));
  await view.tasks.idle();
  expect(view.worktreeDetail()).toBeNull();
  const commands = requests.filter(r => r.op === "session.command").map(r => r.command);
  expect(commands[0]).toEqual({ "agent.create": { workspace: 1, cwd: "/repo/.worktrees/0", provider: null } });
  expect(commands[1]).toEqual({ "pane.rename": { target: 2, name: "Reviewer" } });
  expect(view.focused()?.id).toBe(2);
  expect(view.review.open).toBe(true);
  expect(view.review.pinned).toBe(true);
  expect(view.review.pane).toBe(2);
  view.review.hide();
});
test("a worktree heading's right-click menu closes only the agents listed under it", async () => {
  const { view, closed, row, heading } = paneWorktrees();
  await view.input(Buffer.from(`\x1b[<2;6;${row(heading)}M`));
  expect(view.tab_menu!.entries().map(e => e.label)).toEqual([
    "Review changes",
    "Open folder",
    "Copy full path",
    "Close all agents for topic-0",
  ]);
  await view.input(Buffer.from("x"));
  expect(view.tab_menu).toBeNull();
  expect(closed).toEqual([1, 2]);
});
test("browsing a worktree in the overview dims the rest and lights its agents where they are", async () => {
  const { view, data, rows, row, heading } = paneWorktrees(),
    path = data.entries[1].path,
    dim = new Writer();
  writeExit(dim, fg("text"), spotlight_dim);
  const faded = "\x1b[22m" + dim.buffered() + "main";
  // Hovering the subhead in the sidebar lights nothing.
  await view.input(Buffer.from(`\x1b[<35;6;${row(heading)}M`));
  expect(view.frame()).not.toContain(faded);
  const before = rows().map(e => e.target);
  await view.perform({ name: "worktrees", value: view.workspaceRef(1) });
  await view.perform({ name: "worktree-select", value: path });
  expect(rows().map(e => e.target)).toEqual(before);
  expect(rows().some(e => e.worktree?.ghost)).toBe(false);
  expect(view.frame()).toContain(faded);
  await view.input(Buffer.from("\x1b[27u"));
  expect(view.frame()).not.toContain(faded);
});
test("the wheel scrolls the overview a row, and the worktree under the pointer takes the selection", async () => {
  const { view } = browsing(),
    original = view.runtime.snapshot;
  view.receiveSnapshot({
    ...original,
    workspaces: original.workspaces.map((ws: any) => ({ ...ws, worktrees: snapshot(30) })),
  });
  await view.perform({ name: "worktrees", value: view.workspaceRef(1) });
  const rect = (view as any).worktreeRect(),
    wheel = (button: number) => view.input(Buffer.from(`\x1b[<${button};${rect.x + 5};${rect.y + 9}M`));
  expect(view.worktree_card.capacity(rect)).toBeLessThan(30);
  await wheel(65);
  await wheel(65);
  expect(view.worktree_card.first).toBe(2);
  expect(view.worktree_card.selected).toBe("/repo/.worktrees/5");
  for (let i = 0; i < 5; i++) await wheel(64);
  expect(view.worktree_card.first).toBe(0);
  expect(view.worktree_card.selected).toBe("/repo/.worktrees/3");
});
test("the card closes once the pointer leaves it, its badge and the triangle between, pinned or not", async () => {
  const { view } = browsing(),
    side = view.sidebarView([]),
    badge = worktreeBadge(side, view.workspaceRows(), view.workspaceRef(1))!,
    rect = (view as any).worktreeRect(),
    move = (x: number, y: number) => view.input(Buffer.from(`\x1b[<35;${x + 1};${y + 1}M`));
  expect(rect.x).toBe(side.width + 2);
  expect(between(rect, badge, badge.x, badge.y)).toBe(true);
  expect(between(rect, badge, badge.x, badge.y + 1)).toBe(false);
  expect(between(rect, badge, rect.x - 1, rect.y + rect.h / 2)).toBe(true);
  await view.perform({ name: "worktrees", value: view.workspaceRef(1) });
  expect(view.worktree_card.pinned).toBe(true);
  await move(badge.x + badge.w, badge.y + 1);
  await move(rect.x + 2, rect.y + 3);
  expect(view.worktreeDetail()).toEqual(view.workspaceRef(1));
  await move(5, side.middle() + 3);
  expect(view.worktreeDetail()).toBeNull();
  expect(view.worktree_card.pinned).toBe(false);
});
test("callout geometry keeps the agent pane and source badge uncovered", () => {
  const ws = workspaceEntry({
    id: viewerRef.workspace(1, 1),
    name: "repo",
    cwd: "/repo",
    active: true,
    worktrees: snapshot(2),
  });
  const side = View.init(120, 38, true, 0, 0).withWorkspaces(1, 0),
    badge = worktreeBadge(side, [ws], ws.id)!,
    rect = geometry(120, 38, side.width, badge.y, 2)!;
  expect(rect.x).toBeGreaterThan(side.width);
  expect(rect.contains(badge.x, badge.y)).toBe(false);
  expect(rect.h).toBe(10);
  const top = View.init(120, 38, true, 0, 0, null, 12, true);
  const below = geometry(120, 38, top.width, badge.y, 2)!;
  expect(below.y).toBe(badge.y + 1);
  expect(below.x + below.w).toBe(119);
  // On wide terminals (>103 cols) a column-0 badge sits left of the top-band card:
  // moving horizontally right from the badge keeps the card open, and no side ├ stem draws.
  const wide = geometry(200, 38, 200, 5, 2)!;
  const col0Badge = new Rect(60, 5, 5, 1);
  expect(col0Badge.x + col0Badge.w).toBeLessThan(wide.x);
  expect(between(wide, col0Badge, 80, 5)).toBe(true);
  const w = new Writer();
  draw(w, wide, "repo", "/repo", snapshot(2), new State(), col0Badge);
  expect(w.buffered()).not.toContain("├");
});
test("callout stem matches the selected card background only over a highlighted workspace", () => {
  const view = new Controller(transport(async () => ({})));
  view.width = 120;
  view.height = 38;
  view.receiveSnapshot({
    workspaces: [
      {
        id: 1,
        name: "active-repo",
        cwd: "/a",
        worktrees: snapshot(2),
        model: { nodes: [{ pane: 1 }], tabs: [{ id: 1, root: 0 }], revision: 0 },
      },
      {
        id: 2,
        name: "other-repo",
        cwd: "/b",
        worktrees: snapshot(2),
        model: { nodes: [{ pane: 2 }], tabs: [{ id: 2, root: 0 }], revision: 0 },
      },
    ],
    panes: [
      { id: 1, workspace: 1, tab: 1, cols: 80, rows: 24, cwd: "/a" },
      { id: 2, workspace: 2, tab: 2, cols: 80, rows: 24, cwd: "/b" },
    ],
  });
  view.input_state.attached = true;
  const selected_stem = new Style({ fg: "muted", bg: "selected" }).sgr(),
    plain_stem = new Style({ fg: "muted", bg: "bg" }).sgr();
  const at = (x: number, y: number) => `\x1b[${y + 1};${x + 1}H`;
  try {
    const side = view.sidebarView([]),
      rows = view.workspaceRows();
    const active_badge = worktreeBadge(side, rows, view.workspaceRef(1))!;
    view.worktree_card.workspace = view.workspaceRef(1);
    view.worktree_card.pinned = true;
    const active_frame = view.frame();
    expect(active_frame).toContain(at(active_badge.x + active_badge.w, active_badge.y) + selected_stem + "╶");
    expect(active_frame).toContain(at(active_badge.x + active_badge.w + 1, active_badge.y) + plain_stem + "─");

    const inactive_badge = worktreeBadge(side, rows, view.workspaceRef(2))!;
    view.worktree_card.workspace = view.workspaceRef(2);
    const inactive_frame = view.frame();
    expect(inactive_frame).toContain(at(inactive_badge.x + inactive_badge.w, inactive_badge.y) + plain_stem + "╶─");
    expect(inactive_frame).not.toContain(at(inactive_badge.x + inactive_badge.w, inactive_badge.y) + selected_stem);
  } finally {
    view.runtime.destroy();
  }
});
test("a remote machine's overview shows its own workspace, not this computer's with the same id", () => {
  const view = new Controller(transport(async () => ({})));
  const other = new Machine({ request: transport(async () => ({})).request }, "work", true);
  view.adopt(other);
  const workspace = (name: string, cwd: string, data?: Snapshot) => ({
    workspaces: [
      { id: 1, name, cwd, worktrees: data, model: { nodes: [{ pane: 1 }], tabs: [{ id: 1, root: 0 }], revision: 0 } },
    ],
    panes: [{ id: 1, workspace: 1, tab: 1, cols: 80, rows: 24, cwd }],
  });
  view.width = 140;
  view.height = 30;
  view.receiveSnapshot(workspace("here", "/here"));
  view.receiveSnapshot(workspace("repo", "/repo", snapshot(2)), other);
  view.switchMachine(other);
  view.input_state.attached = true;
  view.worktree_card.workspace = view.workspaceRef(1);
  view.worktree_card.pinned = true;
  try {
    expect(screen.text(view.frame(), 140, 30)).toContain("topic-1");
  } finally {
    view.runtime.destroy();
  }
});

function remoteWorktrees(remoteHost = true) {
  const localRequests: any[] = [],
    remoteRequests: any[] = [];
  let historyEvent: (event: Event) => void = () => {};
  const data = snapshot(2),
    localData = snapshot(1);
  localData.entries[1].branch = "local-only";
  const state = (name: string, worktrees: Snapshot) => ({
    workspaces: [
      {
        id: 1,
        name,
        cwd: "/repo",
        worktrees,
        model: { nodes: [{ pane: 1 }], tabs: [{ id: 1, root: 0 }], revision: 0 },
      },
    ],
    panes: [{ id: 1, workspace: 1, tab: 1, cols: 80, rows: 24, cwd: "/repo" }],
  });
  const remoteState = state("remote repo", data);
  const view = new Controller(
    transport(async (op, fields) => {
      localRequests.push({ op, ...Object(fields) });
      return { ok: true };
    }),
  );
  const local = view.machine,
    remote = new Machine(
      transport(async (op, fields) => {
        remoteRequests.push({ op, ...Object(fields) });
        if (op === "session.snapshot") return remoteState;
        return op === "worktree.remove" ? { ok: true, removal: 7 } : { ok: true };
      }),
      "work",
      remoteHost,
    );
  remote.connection.onEvent = listener => {
    historyEvent = listener;
    return () => {};
  };
  remote.viewer_id = 1;
  view.adopt(remote);
  view.width = 140;
  view.height = 30;
  view.sidebar_open = true;
  view.input_state.attached = true;
  view.receiveSnapshot(state("local repo", localData));
  view.receiveSnapshot(remoteState, remote);
  view.onMachine = (machine, target) => {
    view.switchMachine(machine);
    if (target && "workspace" in target) view.switchWorkspace(target.workspace);
    if (target && "pane" in target) view.focusPane(target.pane);
  };
  const badge = () =>
    worktreeBadge(view.sidebarView([]), Reflect.get(view, "workspaceRows").call(view), view.workspaceRef(1, remote))!;
  const mouse = (button: number) => {
    const b = badge();
    expect(b).not.toBeNull();
    return view.input(Buffer.from(`\x1b[<${button};${b.x + 1};${b.y + 1}M`));
  };
  return {
    view,
    local,
    remote,
    data,
    remoteState,
    localRequests,
    remoteRequests,
    mouse,
    history(entries: HistoryEntry[] = [], full = true) {
      historyEvent({ type: "agent.history", update: { epoch: 1n, revision: 1n, full, entries, removed: [] } });
      view.updateLaunchPreview();
    },
    close() {
      view.launch_previews.disconnect();
      local.runtime.destroy();
      remote.runtime.destroy();
      clock.reset();
    },
  };
}

test("workspace actions resolve local ids on the selected machine and refs on their owner", async () => {
  const f = remoteWorktrees(),
    { view, local, remote } = f;
  try {
    for (const selected of [local, remote]) {
      view.switchMachine(selected);
      for (const value of [undefined, 0, 1, view.workspaceRef(1, local), view.workspaceRef(1, remote)]) {
        const owner = typeof value === "string" ? value : view.workspaceRef(1, selected);
        const copied = structuredClone(value);
        if (typeof copied === "string") expect(JSON.parse(JSON.stringify(copied))).toEqual(owner);
        if (typeof copied === "string") await view.perform({ name: "worktrees", value: copied });
        else await view.invoke({ name: "worktrees", value: copied });
        expect(view.worktree_card.workspace).toEqual(owner);
        expect(view.worktree_card.pinned).toBe(true);
        if (typeof copied === "string") await view.perform({ name: "resources", value: copied });
        else await view.invoke({ name: "resources", value: copied });
        expect(view.resource_card.workspace).toBe(owner);
        expect(view.resource_card.pinned).toBe(true);
        expect(view.machine).toBe(selected);
      }
    }
  } finally {
    f.close();
  }
});

test("hover and click keep a background worktree's owner without selecting its machine", async () => {
  const f = remoteWorktrees(),
    { view, local, remote } = f;
  try {
    await f.mouse(35);
    await view.expireInput();
    view.frame();
    clock.advance(600);
    await view.expireInput();
    const shown = screen.text(view.frame(), 140, 30);
    expect(view.worktreeDetail()).toEqual(view.workspaceRef(1, remote));
    expect(shown).toContain("topic-1");
    expect(shown).not.toContain("local-only");
    expect(view.machine).toBe(local);
    const background = viewer.syncRequest(view, false, remote);
    expect(background.worktree_detail).toBe(1);
    expect(background.interests).toEqual([]);
    expect(background.watched).toBe(false);
    expect(background.focus).toBeNull();
    expect(viewer.syncRequest(view, true, local).worktree_detail).toBeNull();
    // Only another machine's panes hand this viewer their links to open.
    expect(viewer.syncRequest(view, true, local).links).toBe(false);
    expect(background.links).toBe(webLinks.opensLinks());
    await f.mouse(0);
    expect(view.worktree_card.pinned).toBe(true);
    expect(view.machine).toBe(local);
    await view.perform({ name: "worktree-refresh" });
    await remote.tasks.idle();
    expect(f.remoteRequests).toContainEqual({ op: "worktree.brief", workspace: 1 });
    expect(f.localRequests).toEqual([]);
    await view.perform({ name: "worktree-enter" });
    expect(view.machine).toBe(remote);
    f.history();
    expect(view.agent_launcher?.cwd).toBe("/repo/.worktrees/0");
  } finally {
    f.close();
  }
});

test("entering a background worktree waits for its owner's history and never resumes local sessions", async () => {
  for (const remoteHistory of [false, true]) {
    const f = remoteWorktrees();
    const entry = (session: string) =>
      launcherResume.historyEntry({
        provider: "claude",
        session,
        title: session,
        cwd: "/repo/.worktrees/0",
        updated_at: 100,
      });
    try {
      f.view.launch_previews.applyHistory({ full: true, entries: [entry("only-on-local")] });
      await f.mouse(0);
      await f.view.perform({ name: "worktree-enter" });
      expect(f.view.machine).toBe(f.remote);
      expect(f.view.agent_launcher).toBeNull();
      expect(f.remoteRequests).toEqual([]);
      f.history([], false);
      expect(f.view.launch_previews.history.pending).toBe(true);
      expect(f.view.agent_launcher).toBeNull();
      f.history(remoteHistory ? [entry("only-on-remote")] : []);
      await f.remote.tasks.idle();
      const resumed = f.remoteRequests.flatMap(r => r.command?.["agent.resume"] ?? []);
      expect(resumed.map(r => r.session)).toEqual(remoteHistory ? ["only-on-remote"] : []);
      expect(f.localRequests).toEqual([]);
      if (!remoteHistory) expect(f.view.agent_launcher?.cwd).toBe("/repo/.worktrees/0");
    } finally {
      f.close();
    }
  }
});

test.each([
  "focus",
  "waiting-focus",
  "review",
  "review-focus",
  "review-close",
  "pane-focus",
  "pane-selection",
  "next",
  "prev",
  "tab",
  "next-pane",
  "prev-pane",
])("a %s control cancels worktree entry waiting for history", async kind => {
  for (const hovered of [false, true]) {
    const actions: Record<string, { name: string; value?: string }> = {
      review: { name: "review" },
      "review-close": { name: "review" },
      "review-focus": { name: "focus", value: "right" },
      "pane-focus": { name: "focus", value: "left" },
      next: { name: "next" },
      prev: { name: "prev" },
      tab: { name: "tab", value: "2" },
      "next-pane": { name: "next-pane" },
      "prev-pane": { name: "prev-pane" },
    };
    const f = remoteWorktrees(false),
      addPane = () => {
        f.remoteState.workspaces[0].model.nodes.push({ pane: 2 });
        f.remoteState.workspaces[0].model.tabs.push({ id: 2, root: 1 });
        f.remoteState.panes.push({ ...f.remoteState.panes[0], id: 2, tab: 2 });
        f.view.receiveSnapshot(f.remoteState, f.remote);
      },
      control = () =>
        viewer.receive(
          f.view,
          {
            type: "view",
            viewer: 1,
            viewer_protocol: 4,
            session: null,
            session_hash: 0n,
            resources: null,
            resources_hash: 0n,
            surfaces: [],
            controls: [
              actions[kind] ? { seq: 1n, kind: "action", ...actions[kind] } : { seq: 1n, kind: "focus", id: 2 },
            ],
            bell_seq: 0n,
            bell_kind: "none",
            detach: false,
          },
          { seq: 0n },
          false,
        );
    try {
      if (kind !== "waiting-focus") addPane();
      f.view.switchMachine(f.remote);
      if (kind === "review-focus" || kind === "pane-focus" || kind === "review-close") {
        await f.view.perform({ name: "review" });
        if (kind === "review-focus") await f.view.perform({ name: "focus", value: "left" });
      }
      if (hovered) {
        await f.mouse(35);
        await f.view.expireInput();
        f.view.frame();
        clock.advance(600);
        await f.view.expireInput();
        f.view.frame();
      } else if (kind === "pane-focus" || kind === "review-close")
        await f.view.perform({ name: "worktrees", value: f.view.workspaceRef(1) });
      else await f.mouse(0);
      await f.view.perform({ name: "worktree-enter" });
      expect(f.view.worktree_card.pending_enter).not.toBeNull();
      if (kind === "pane-selection") f.view.selectPane(viewerRef.pane(f.remote.id, 2));
      else await control();
      expect(f.view.worktreeDetail()).toBeNull();
      expect(f.view.worktree_card.pending_enter).toBeNull();
      f.view.frame();
      clock.advance(600);
      await f.view.expireInput();
      f.view.frame();
      expect(f.view.worktreeDetail()).toBeNull();
      f.history();
      if (kind === "waiting-focus") {
        addPane();
        await control();
      }
      if (kind === "review-close") expect(f.view.review.open).toBe(false);
      else if (kind.startsWith("review")) expect(Reflect.get(f.view, "keyboard")).toBe("review");
      else if (["pane-focus", "next-pane", "prev-pane"].includes(kind))
        expect(Reflect.get(f.view, "keyboard")).toBe("pane");
      else expect(f.view.focused()?.id).toBe(2);
      await f.view.input(Buffer.from("\r"));
      expect(f.view.agent_launcher).toBeNull();
    } finally {
      f.view.review.hide();
      f.close();
    }
  }
});

test.each(["select", "next-agent", "attention"] as const)(
  "headless navigation through %s cancels worktree entry waiting for history",
  async action => {
    const f = remoteWorktrees();
    try {
      f.view.receiveSnapshot(
        {
          ...f.remoteState,
          headless_sessions: [
            { id: 3, workspace: 1, provider: "claude", cwd: "/repo", state: "blocked", attention: "needs_input" },
          ],
        },
        f.remote,
      );
      f.view.switchMachine(f.remote);
      await f.view.perform({ name: "worktrees", value: f.view.workspaceRef(1) });
      await f.view.perform({ name: "worktree-enter" });
      expect(f.view.worktree_card.pending_enter).not.toBeNull();
      if (action === "select") f.view.selectAgent(viewerRef.headless(f.remote.id, 3));
      else await f.view.perform({ name: action });
      expect(f.view.headless_notice).toBe(3);
      expect(f.view.worktree_card.pending_enter).toBeNull();
      expect(f.view.worktreeDetail()).toBeNull();
      f.history();
      expect(f.view.agent_launcher).toBeNull();
      expect(f.view.headless_notice).toBe(3);
    } finally {
      f.close();
    }
  },
);

test.each(["open", "snapshot"])("worktree entry overrides attachment defaults while %s is pending", async stage => {
  const f = remoteWorktrees(),
    reading = Promise.withResolvers<void>(),
    snapshot = Promise.withResolvers<typeof f.remoteState>(),
    defaults = { viewer_protocol: 4, workspace: 2, focus: 2, bell_seq: 0 },
    opened = Promise.withResolvers<typeof defaults>();
  f.remoteState.workspaces.push({
    ...f.remoteState.workspaces[0],
    id: 2,
    name: "default workspace",
    cwd: "/other",
    worktrees: { ...f.data, entries: [] },
    model: { nodes: [{ pane: 2 }], tabs: [{ id: 2, root: 0 }], revision: 0 },
  });
  f.remoteState.panes.push({ ...f.remoteState.panes[0], id: 2, workspace: 2, tab: 2, cwd: "/other" });
  f.view.receiveSnapshot(f.remoteState, f.remote);
  f.remote.connection.request = transport(async op => {
    if (op === "viewer.open") {
      if (stage !== "open") return defaults;
      reading.resolve();
      return opened.promise;
    }
    if (op === "session.snapshot") {
      if (stage !== "snapshot") return f.remoteState;
      reading.resolve();
      return snapshot.promise;
    }
    return { ok: true };
  }).request;
  f.remote.viewer_id = 0;
  f.view.switchMachine(f.remote);
  f.view.host.prefs.onboarding_complete = true;
  const opening = viewer.open(f.view, "/repo", {});
  try {
    await reading.promise;
    await f.mouse(0);
    await f.view.perform({ name: "worktree-enter" });
    expect(f.view.current().id).toBe(1);
    expect(f.view.worktree_card.pending_enter).not.toBeNull();
    opened.resolve(defaults);
    snapshot.resolve(f.remoteState);
    await opening;
    expect(f.view.current().id).toBe(1);
    expect(f.view.worktree_card.pending_enter).not.toBeNull();
    f.history();
    expect(f.view.agent_launcher?.cwd).toBe("/repo/.worktrees/0");
  } finally {
    opened.resolve(defaults);
    snapshot.resolve(f.remoteState);
    await opening;
    f.close();
  }
});

test("scrolling a pane preserves its pinned worktree card and pending entry", async () => {
  const f = remoteWorktrees();
  try {
    f.view.switchMachine(f.remote);
    await f.mouse(0);
    await f.view.perform({ name: "worktree-enter" });
    const area = f.view.area();
    await f.view.input(Buffer.from(`\x1b[<64;${area.x + 1};${area.y + area.h}M`));
    expect(f.view.worktreeDetail()).toBe(f.view.workspaceRef(1));
    expect(f.view.worktree_card.pending_enter).not.toBeNull();
    f.history();
    expect(f.view.agent_launcher?.cwd).toBe("/repo/.worktrees/0");
  } finally {
    f.close();
  }
});

test("a background worktree's Enter hint stays unknown until its own history arrives", async () => {
  for (const resumable of [false, true]) {
    const f = remoteWorktrees(),
      entry = launcherResume.historyEntry({
        provider: "claude",
        session: "local-conversation",
        cwd: "/repo/.worktrees/0",
        updated_at: 100,
      });
    try {
      f.view.launch_previews.applyHistory({ full: true, entries: [entry] });
      await f.view.perform({ name: "worktrees", value: f.view.workspaceRef(1) });
      expect(screen.text(f.view.frame(), 140, 30)).toContain("Enter resume agents");
      await f.view.perform({ name: "worktrees", value: f.view.workspaceRef(1, f.remote) });
      const background = screen.text(f.view.frame(), 140, 30);
      expect(background).toContain("Enter open");
      expect(background).not.toContain("Enter resume agents");
      expect(f.view.worktree_card.asleep).toBeNull();
      f.view.switchMachine(f.remote);
      await f.view.perform({ name: "worktrees", value: f.view.workspaceRef(1) });
      expect(screen.text(f.view.frame(), 140, 30)).toContain("Enter open");
      f.history(resumable ? [{ ...entry, session: "remote-conversation" }] : []);
      expect(screen.text(f.view.frame(), 140, 30)).toContain(resumable ? "Enter resume agents" : "Enter new agent");
    } finally {
      f.close();
    }
  }
});

test("leaving a pending worktree entry cancels it before history arrives", async () => {
  for (const selected of [false, true]) {
    for (const cancel of ["escape", "menu", "pane", "worktree", "remove"] as const) {
      const f = remoteWorktrees();
      try {
        if (selected) f.view.switchMachine(f.remote);
        await f.mouse(0);
        await f.view.perform({ name: "worktree-enter" });
        expect(f.view.worktreeDetail()).toBe(f.view.workspaceRef(1, f.remote));
        expect(f.view.worktree_card.pinned).toBe(true);
        switch (cancel) {
          case "escape":
            await f.view.input(Buffer.from("\x1b[27u"));
            break;
          case "menu":
            await f.view.perform({ name: "resources", value: f.view.workspaceRef(1) });
            break;
          case "pane": {
            const area = f.view.area();
            await f.view.input(Buffer.from(`\x1b[<0;${area.x + area.w};${area.y + area.h}M`));
            await f.view.input(Buffer.from("x"));
            break;
          }
          case "worktree":
            await f.view.perform({ name: "worktree-next" });
            await f.view.perform({ name: "worktree-prev" });
            break;
          case "remove":
            await f.view.input(Buffer.from("\x7f"));
            expect(f.view.worktree_card.removal.phase).toBe("held");
            break;
        }
        f.history([
          launcherResume.historyEntry({
            provider: "claude",
            session: "only-on-remote",
            cwd: "/repo/.worktrees/0",
            updated_at: 100,
          }),
        ]);
        await f.remote.tasks.idle();
        expect(f.view.agent_launcher).toBeNull();
        expect(
          f.remoteRequests.some(r => r.command?.["agent.resume"]),
          `${selected}: ${cancel}`,
        ).toBe(false);
        if (cancel === "remove") expect(f.view.worktree_card.removal.phase).toBe("held");
      } finally {
        f.close();
      }
    }
  }
});

test("a worktree click and release before rendering keep the clicked row while history loads", async () => {
  for (const selected of [false, true]) {
    const f = remoteWorktrees();
    try {
      f.data.entries = snapshot(4).entries;
      f.view.receiveSnapshot(f.remoteState, f.remote);
      f.remote.runtime.inference.uses.worktrees = true;
      if (selected) f.view.switchMachine(f.remote);
      await f.mouse(0);
      f.view.frame();
      expect(f.view.worktree_card.lines()).toBe(2);
      const rect = Reflect.get(f.view, "worktreeRect").call(f.view),
        path = f.view.worktree_card.entries(f.data)[1].path,
        x = rect.x + 4,
        y = rect.y + 7;
      await f.view.input(Buffer.from(`\x1b[<0;${x + 1};${y + 1}M\x1b[<0;${x + 1};${y + 1}m`));
      expect(f.view.worktree_card.selected).toBe(path);
      expect(f.view.worktree_card.lines()).toBe(2);
      f.history();
      expect(f.view.agent_launcher?.cwd).toBe(path);
    } finally {
      f.close();
    }
  }
});

test("worktree history arriving after a machine switch does not open a picker on the other machine", async () => {
  const f = remoteWorktrees();
  try {
    await f.mouse(0);
    await f.view.perform({ name: "worktree-enter" });
    f.view.switchMachine(f.local);
    f.history();
    await f.remote.tasks.idle();
    expect(f.view.machine).toBe(f.local);
    expect(f.view.agent_launcher).toBeNull();
    expect(f.remoteRequests).toEqual([]);
    expect(f.localRequests).toEqual([]);
  } finally {
    f.close();
  }
});

test("a background worktree removal and stop use its owner and ignore another daemon's report", async () => {
  const f = remoteWorktrees(),
    { view, local, remote } = f;
  try {
    Object.assign(f.remoteState.panes[0], { agent: { provider: "codex", name: "Remote worker", session: "remote" } });
    f.data.agents = [{ target: { pane: 1 }, path: "/repo/.worktrees/0", source: "write", stale: false }];
    view.receiveSnapshot(f.remoteState, remote);
    await f.mouse(0);
    view.frame();
    expect(view.worktree_card.agents?.get("/repo/.worktrees/0")).toEqual({ agents: 1, attention: 0, working: 0 });
    for (let i = 0; i < 50 && view.worktree_card.removal.phase !== "removing"; i++) {
      await view.perform({ name: "worktree-remove" });
      clock.advance(50);
    }
    await remote.tasks.idle();
    expect(f.remoteRequests).toContainEqual({ op: "worktree.remove", workspace: 1, path: "/repo/.worktrees/0" });
    expect(f.remoteRequests).toContainEqual({ op: "session.command", command: { "pane.close": { target: 1 } } });
    expect(view.machine).toBe(local);
    expect(view.worktree_card.removal.phase).toBe("removing");
    local.runtime.workspaces.items[0].worktree_removal = {
      id: 7,
      path: "/repo/.worktrees/0",
      phase: "done",
      error: "",
    };
    await view.expireInput();
    expect(view.worktree_card.removal.phase).toBe("removing");
    await view.perform({ name: "worktree-stop" });
    await remote.tasks.idle();
    expect(f.remoteRequests.at(-1)).toEqual({ op: "worktree.stop", workspace: 1 });
    const removal = view.worktree_card.removal;
    await view.perform({ name: "worktrees", value: view.workspaceRef(1) });
    expect(view.worktree_card.removal).not.toBe(removal);
    expect(view.worktree_card.removal.phase).toBe("idle");
    remote.runtime.workspaces.items[0].worktree_removal = {
      id: 7,
      path: "/repo/.worktrees/0",
      phase: "stopped",
      error: "",
    };
    await view.expireInput();
    expect(removal.phase).toBe("stopped");
    expect(view.worktree_card.removal.phase).toBe("idle");
    expect(f.localRequests).toEqual([]);
  } finally {
    f.close();
  }
});

test("a cloned pane ref selects its owner when another machine has the same pane id", () => {
  const f = remoteWorktrees();
  try {
    f.view.selectPane(structuredClone(viewerRef.pane(f.remote.id, 1)));
    expect(f.view.machine).toBe(f.remote);
    expect(f.view.focused()).toBe(f.remote.runtime.pane(1));
    f.view.selectPane(structuredClone(viewerRef.pane(f.local.id, 1)));
    expect(f.view.machine).toBe(f.local);
    expect(f.view.focused()).toBe(f.local.runtime.pane(1));
  } finally {
    f.close();
  }
});
test("unknown machine ids cannot target the selected machine's workspace or pane", async () => {
  const f = remoteWorktrees(),
    foreign = new Machine(
      transport(async () => ({})),
      "work",
      true,
    );
  const focus = spyOn(f.view, "focusPane");
  try {
    const value = f.view.workspaceRef(1, foreign);
    expect(value).toBe(viewerRef.workspace(foreign.id, 1));
    await f.view.perform({ name: "worktrees", value });
    await f.view.perform({ name: "resources", value });
    f.view.selectPane(viewerRef.pane(foreign.id, 1));
    expect(focus).not.toHaveBeenCalled();
    expect(f.view.worktree_card.workspace).toBeNull();
    expect(f.view.resource_card.pinned).toBe(false);
    expect(f.view.machine).toBe(f.local);
    expect(f.localRequests).toEqual([]);
    expect(f.remoteRequests).toEqual([]);
  } finally {
    focus.mockRestore();
    foreign.runtime.destroy();
    f.close();
  }
});

test("bound workspace actions retain their owner after selection changes", async () => {
  const f = remoteWorktrees();
  const { view, local, remote } = f;
  try {
    const target = view.workspaceRef(1, remote);
    const action = bind({ name: "worktrees" }, target);
    view.switchMachine(local);
    await view.perform(structuredClone(action));
    expect(view.worktree_card.workspace).toBe(target);
    expect(view.worktreeDetailWanted(remote)).toBe(1);
    expect(view.worktreeDetailWanted(local)).toBeNull();
    expect(view.machine).toBe(local);
    await view.invoke({ name: "resources", value: 1 }, remote);
    expect(view.resource_card.workspace).toBe(target);
    expect(view.machine).toBe(local);
    const rows = view.workspaceRows();
    expect(rows[0].id).not.toBe(rows[1].id);
    expect(view.workspaceRows().map(row => row.id)).toEqual(rows.map(row => row.id));
  } finally {
    f.close();
  }
});
