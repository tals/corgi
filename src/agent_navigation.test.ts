import * as viewerRef from "./viewer_ref";
import { test, expect } from "bun:test";
import { relative, sameTarget, History, Picker } from "./agent_navigation";
import { entry, View, type Entry, type Target } from "./sidebar";
test("navigation distinguishes agents and headings with overlapping identities", () => {
  const targets: (Target | null)[] = [
    null,
    viewerRef.pane(0, 1),
    viewerRef.headless(0, 1),
    { group: viewerRef.workspace(0, 1) },
    { worktree: "/wt", workspace: viewerRef.workspace(0, 1) },
    { worktree: "/wt", workspace: viewerRef.workspace(0, 2) },
    { asleep: "session", provider: "claude" },
    { asleep: "session", provider: "codex" },
    { section: "working" },
    { section: "working", workspace: viewerRef.workspace(0, 1), checkout: null, run: 0 },
    { section: "working", workspace: viewerRef.workspace(0, 1), checkout: null, run: 1 },
  ];
  targets.forEach((a, i) => targets.forEach((b, j) => expect(sameTarget(a, structuredClone(b))).toBe(i === j)));
});
test("agent navigation wraps, excludes shells, and validates history against the current list", () => {
  const entries: Entry[] = [
    entry({
      name: "",
      target: viewerRef.pane(0, 2),
      provider: "codex",
      state: "idle",
      attention: "none",
    }),
    entry({
      name: "",
      target: viewerRef.headless(0, 2),
      provider: "claude",
      state: "blocked",
      attention: "needs_input",
    }),
  ];
  expect(relative(entries, entries[0].target, false)).toEqual(entries[1].target);
  expect(relative(entries, entries[1].target, true)).toEqual(entries[0].target);
  expect(relative([], null, true)).toBeNull();
  const h = new History();
  h.observe(entries[0].target);
  h.observe(entries[1].target);
  expect(h.destination(entries, entries[1].target)).toEqual(entries[0].target);
  expect(h.destination(entries.slice(1), entries[1].target)).toBeNull();
});
test("picker preserves target identity across reordering and removes filtered or deleted selections", () => {
  const entries: Entry[] = [
    entry({
      name: "Alpha",
      target: viewerRef.pane(0, 1),
      provider: "codex",
      state: "idle",
      attention: "none",
    }),
    entry({
      name: "Beta",
      target: viewerRef.headless(0, 1),
      provider: "claude",
      state: "blocked",
      attention: "needs_input",
    }),
  ];
  const p = new Picker(1);
  const view = (rows: Entry[]) => View.init(100, 13, true, p.offset, rows.length, 8).withEntries(rows);
  p.selected = entries[1].target;
  p.reconcile(view(entries));
  expect(p.offset).toBe(1);
  entries.reverse();
  p.reconcile(view(entries));
  expect(p.offset).toBe(0);
  p.query.key(65);
  p.query.key(76);
  const filtered = p.list(entries);
  p.reconcile(view(filtered));
  expect(p.selected).toEqual(entries[1].target);
  p.reconcile(view([]));
  expect(p.selected).toBeNull();
});

test("search reveals a working agent in one pass when the rows above it are shorter", () => {
  const entries = Array.from({ length: 16 }, (_, i) =>
    entry({
      target: viewerRef.pane(0, i + 1),
      compact: true,
      state: i < 8 ? "idle" : "working",
      turn_status: i >= 8,
    }),
  );
  const picker = new Picker(1);
  const view = () =>
    View.init(100, 13, true, picker.offset, entries.length, null, 0, true)
      .withSearch({ text: "", cursor: 0, selection: null })
      .withEntries(entries);
  picker.selected = entries[15].target;
  picker.reconcile(view());
  expect(picker.offset).toBe(12);
  picker.reconcile(view());
  expect(picker.offset).toBe(12);
  picker.move(view(), true);
  expect(picker.offset).toBe(0);
  picker.move(view(), false);
  expect(picker.offset).toBe(12);
});
