import * as viewerRef from "./viewer_ref";
import { test, expect } from "bun:test";
import { State, outOfOrder } from "./sidebar_rows";
import { entry as sidebarEntry, type Entry } from "./sidebar";
import * as rowGlide from "./row_glide";
import type { Provider } from "./providers";
const entry = (pane: number, provider: Provider = "codex", state = "idle"): Entry =>
  sidebarEntry({ name: "", target: viewerRef.pane(0, pane), provider, state, attention: "none" });
const paneOf = (e: Entry) => (viewerRef.isPane(e.target) ? viewerRef.parts(e.target).id : null);
const checkout = (path: string) => ({ workspace: viewerRef.workspace(0, 1), path, ghost: false });
const header = (path: string) =>
  sidebarEntry({
    name: path,
    target: { worktree: path, workspace: viewerRef.workspace(0, 1) },
    worktree: checkout(path),
  });
const under = (e: Entry, path: string): Entry => ({ ...e, worktree: checkout(path) });
test("an ended agent's row stays live until it goes, then fades once without changing adjacent rows", () => {
  const rows = new State(),
    out: Entry[] = [],
    live = [{ ...entry(1, "codex", "working"), name: "Dog" }, entry(2, "claude")];
  rows.update(1, live, out, 0);
  live[0].name = "Xog";
  live[0].state = "done";
  let shown = rows.update(1, live, out, 10);
  expect(shown[0].name).toBe("Xog");
  expect(shown[0].state).toBe("done");
  expect(shown[0].exit ?? null).toBeNull();
  shown = rows.update(1, live.slice(1), out, 130);
  expect(shown.length).toBe(2);
  expect(paneOf(shown[1])).toBe(2);
  expect(shown[0].name).toBe("Xog");
  expect(shown[0].exit?.progress).toBe(0);
  shown = rows.update(1, live.slice(1), out, 250);
  expect(shown[0].exit?.progress).toBe(0.5);
  expect(rows.fading(250)).toBe(true);
  expect(rows.fading(370)).toBe(false);
  shown = rows.update(1, live.slice(1), out, 370);
  expect(shown.length).toBe(1);
  expect(paneOf(shown[0])).toBe(2);
  expect(rows.update(2, [], out, 380)).toHaveLength(0);
});
test("an agent that ends and goes on, as Codex does to revert, keeps its row in its group", () => {
  const rows = new State(),
    out: Entry[] = [],
    row = under(entry(1), "/wt");
  rows.update(1, [header("/wt"), row], out, 0);
  for (const [state, at] of [
    ["done", 100],
    ["done", 400],
    ["idle", 1600],
  ] as const) {
    const shown = rows.update(1, [header("/wt"), { ...row, state }], out, at);
    expect(shown.map(paneOf)).toEqual([null, 1]);
    expect(shown[1]).toMatchObject({ state, exit: null, moved: null });
  }
});
test("a reopened row fades in as long as a closing one fades out; other new rows just appear", () => {
  const rows = new State(),
    out: Entry[] = [],
    before = entry(1, "claude"),
    reopened = { ...entry(2, "claude"), reopened: true },
    launched = entry(3);
  rows.update(1, [before], out, 0);
  let shown = rows.update(1, [before, reopened, launched], out, 10);
  expect(shown[0].enter).toBeNull();
  expect(shown[1].enter).toBe(0);
  expect(shown[2].enter).toBeNull();
  expect(rows.fading(130)).toBe(true);
  expect(rows.fading(250)).toBe(false);
  reopened.reopened = false;
  shown = rows.update(1, [before, reopened, launched], out, 130);
  expect(shown[1].enter).toBe(0.5);
  shown = rows.update(1, [before, reopened, launched], out, 250);
  expect(shown[1].enter).toBeNull();
});
test("lost terminal binding holds the label until exit or a real replacement", () => {
  const rows = new State(),
    out: Entry[] = [],
    e = { ...entry(1), conversation: 42, name: "Stable name" };
  rows.update(1, [e], out, 0);
  e.conversation = 0;
  e.name = "";
  e.state = "initializing";
  let shown = rows.update(1, [e], out, 10);
  expect(shown[0].name).toBe("Stable name");
  shown = rows.update(1, [], out, 510);
  expect(shown[0].name).toBe("Stable name");
  expect(shown[0].exit).not.toBeNull();
  e.conversation = 43;
  e.name = "New session";
  shown = rows.update(1, [e], out, 520);
  expect(shown[0].exit ?? null).toBeNull();
  expect(shown[0].name).toBe("New session");
  e.conversation = 0;
  rows.update(1, [e], out, 530);
  shown = rows.update(1, [e], out, 1180);
  expect(shown[0].conversation).toBe(0);
});
test("pane removal fades once while ended headless sessions stay visible and same-workspace reordering stays live", () => {
  const rows = new State(),
    out: Entry[] = [],
    pane = entry(1),
    headless: Entry = { ...entry(1, "claude", "working"), target: viewerRef.headless(0, 1) };
  rows.update(1, [pane, headless], out, 0);
  let shown = rows.update(1, [headless, pane], out, 10);
  expect(shown[0].target).toEqual(viewerRef.headless(0, 1));
  headless.state = "done";
  shown = rows.update(1, [headless], out, 20);
  expect(shown).toHaveLength(2);
  expect(shown[0].exit ?? null).toBeNull();
  expect(shown[1].exit).not.toBeNull();
  shown = rows.update(1, [headless], out, 260);
  expect(shown).toHaveLength(1);
  expect(shown[0].state).toBe("done");
});
test("an agent moving into a worktree keeps its row, and rows it passes step up after it", () => {
  const rows = new State(),
    out: Entry[] = [],
    [a, b, c] = [entry(1), entry(2), entry(3)];
  rows.update(1, [a, b, c], out, 0);
  const inside = [b, c, header("/wt"), under(a, "/wt")];
  let shown = rows.update(1, inside, out, 10);
  expect(shown.map(paneOf)).toEqual([2, 3, null, 1]);
  expect(shown[3].exit).toBeNull();
  expect(shown[3].moved).toEqual({ from: 0, ms: 0 });
  // Two rows up, they show where they were and step there a row at a time.
  expect(shown.map(e => e.slide)).toEqual([2, 2, 0, 0]);
  expect(shown[2].enter).toBe(0);
  shown = rows.update(1, inside, out, 10 + State.slide_ms / 2);
  expect(shown.map(e => e.slide)).toEqual([1, 1, 0, 0]);
  expect(rows.moving(110)).toBe(true);
  shown = rows.update(1, inside, out, 10 + rowGlide.total_ms);
  expect(shown[3].moved).toBeNull();
  expect(shown.map(e => e.enter)).toEqual([null, null, null, null]);
  expect(shown.map(e => e.slide)).toEqual([0, 0, 0, 0]);
  expect(rows.moving(10 + rowGlide.total_ms)).toBe(false);
});
test("an agent leaving its worktree takes the emptied header with it at once", () => {
  const rows = new State(),
    out: Entry[] = [],
    [a, b] = [entry(1), entry(2)];
  rows.update(1, [b, header("/wt"), under(a, "/wt")], out, 0);
  const shown = rows.update(1, [a, b], out, 10);
  expect(shown.map(paneOf)).toEqual([1, 2]);
  expect(shown.map(e => e.exit)).toEqual([null, null]);
  expect(shown[0].moved).toEqual({ from: 3, ms: 0 });
  expect(shown[1].slide).toBe(-2);
});
test("a drop that empties a group takes its header at once, leaving rows where they land", () => {
  const rows = new State(),
    out: Entry[] = [],
    [a, b] = [entry(1), entry(2)];
  rows.update(1, [b, header("/wt"), under(a, "/wt")], out, 0);
  rows.place();
  const shown = rows.update(1, [a, b], out, 10);
  expect(shown.map(paneOf)).toEqual([1, 2]);
  expect(shown.map(e => [e.moved, e.slide])).toEqual([
    [null, 0],
    [null, 0],
  ]);
});
test("an agent listed under two checkouts keeps a row under each", () => {
  const rows = new State(),
    out: Entry[] = [],
    a = entry(1);
  const both = [header("/one"), under(a, "/one"), header("/two"), under(a, "/two")];
  rows.update(1, both, out, 0);
  let shown = rows.update(1, both, out, 10);
  expect(shown.map(e => e.worktree?.path)).toEqual(["/one", "/one", "/two", "/two"]);
  expect(shown.map(e => e.moved)).toEqual([null, null, null, null]);
  // Out of one of them, that row closes where it was and the other stays.
  shown = rows.update(1, [header("/two"), under(a, "/two")], out, 20);
  expect(shown.map(e => e.worktree?.path)).toEqual(["/one", "/one", "/two", "/two"]);
  expect(shown[1].exit).not.toBeNull();
  expect(shown[3].exit).toBeNull();
  expect(shown[3].moved).toBeNull();
});
test("the rows that moved are those outside the longest run that kept its order", () => {
  expect(outOfOrder([0, 1, 2, 3])).toEqual([]);
  // One row dragged from the bottom to the top.
  expect(outOfOrder([3, 0, 1, 2])).toEqual([0]);
  // One from the top to the bottom.
  expect(outOfOrder([1, 2, 3, 0])).toEqual([3]);
  expect(outOfOrder([])).toEqual([]);
});
test("a row reordered within its group glides there, and rows it passes step aside", () => {
  const rows = new State(),
    out: Entry[] = [],
    [a, b, c] = [entry(1), entry(2), entry(3)];
  rows.update(1, [a, b, c], out, 0);
  const shown = rows.update(1, [c, a, b], out, 10);
  expect(shown.map(paneOf)).toEqual([3, 1, 2]);
  expect(shown[0].moved).toEqual({ from: 4, ms: 0 });
  expect(shown[1].moved).toBeNull();
  expect(shown.map(e => e.slide)).toEqual([0, -2, -2]);
});
test.each([1, 2, 4])("starting work moves an agent up by %i and slides its neighbours down one place", count => {
  for (const compact of [true, false]) {
    const rows = new State(),
      height = compact ? 1 : 2,
      idleAgent = (pane: number): Entry => ({ ...entry(pane), compact, section: "idle" }),
      idle = Array.from({ length: count }, (_, i) => idleAgent(i + 1)),
      agent = idleAgent(count + 1);
    rows.update(1, [...idle, agent], [], 0);
    const working: Entry[] = [{ ...agent, state: "working", section: "working" }, ...idle];
    const shown = rows.update(1, working, [], 10);
    expect(shown[0].moved).toEqual({ from: count * height, ms: 0 });
    expect(shown.slice(1).map(e => e.slide)).toEqual(idle.map(() => -height));
    const landed = rows.update(1, working, [], 10 + State.slide_ms);
    expect(landed.every(e => e.slide === 0)).toBe(true);
  }
});
test("rows the user dropped land without gliding; a later move glides again", () => {
  const rows = new State(),
    out: Entry[] = [],
    [a, b, c] = [entry(1), entry(2), entry(3)];
  rows.update(1, [a, b, c], out, 0);
  rows.place();
  let shown = rows.update(1, [c, a, b], out, 10);
  expect(shown.map(paneOf)).toEqual([3, 1, 2]);
  expect(shown.map(e => e.moved)).toEqual([null, null, null]);
  expect(shown.map(e => e.slide)).toEqual([0, 0, 0]);
  expect(rows.moving(10)).toBe(false);
  shown = rows.update(1, [a, b, c], out, 20);
  expect(shown[2].moved).toEqual({ from: 0, ms: 0 });
});
test("a drop stops rows still gliding from an earlier move", () => {
  const rows = new State(),
    out: Entry[] = [],
    [a, b, c] = [entry(1), entry(2), entry(3)];
  rows.update(1, [a, b, c], out, 0);
  rows.update(1, [c, a, b], out, 10);
  expect(rows.moving(20)).toBe(true);
  rows.place();
  const shown = rows.update(1, [c, b, a], out, 20);
  expect(shown.map(paneOf)).toEqual([3, 2, 1]);
  expect(shown.map(e => e.moved)).toEqual([null, null, null]);
  expect(shown.map(e => e.slide)).toEqual([0, 0, 0]);
  expect(rows.moving(20)).toBe(false);
});
test("a one-line gap in Dual doesn't make the agents slide", () => {
  const rows = new State(),
    out: Entry[] = [],
    [a, b] = [entry(1), entry(2)],
    gap = { ...header("/wt"), group: { ...header("/wt").group, gap: true } };
  rows.update(1, [header("/wt"), a, b], out, 0);
  // The header gains a blank row above it: one row down for each agent.
  const shown = rows.update(1, [gap, a, b], out, 10);
  expect(shown.map(e => e.slide)).toEqual([0, 0, 0]);
  expect(rows.moving(10)).toBe(false);
});
test("an unfolding group's rows fade in; folding, they fade out", () => {
  const rows = new State(),
    out: Entry[] = [],
    [a, b] = [entry(1), entry(2)];
  rows.update(1, [a], out, 0);
  rows.reveal = true;
  let shown = rows.update(1, [a, b], out, 10);
  expect(shown[1].enter).toBe(0);
  expect(rows.reveal).toBe(false);
  shown = rows.update(1, [a], out, 300);
  expect(shown.map(paneOf)).toEqual([1, 2]);
  expect(shown[1].exit).not.toBeNull();
});
test.each([true, false])("a row that changes groups in place doesn't glide (compact %p)", compact => {
  const rows = new State(),
    out: Entry[] = [],
    a = { ...entry(1), compact };
  // One agent at work becomes the one idle: its header changes, its row stays put.
  rows.update(1, [{ ...a, section: "working" }], out, 0);
  const shown = rows.update(1, [{ ...a, section: "idle" }], out, 10);
  expect(shown[0].moved).toBeNull();
  expect(rows.moving(10)).toBe(false);
});
