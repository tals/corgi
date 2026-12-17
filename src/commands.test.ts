import { expect, test } from "bun:test";
import type * as dropdown from "./dropdown";
import * as palette from "./palette";
import { Style, keycap } from "./palette";
import { TabMenu, fade_ms } from "./commands";
import { Terminal } from "./pane/terminal";
import { Writer } from "./text";

const c = (s: string) => s.charCodeAt(0);
/** The rows `menu` draws on a `cols` × `rows` screen. */
function screen(menu: TabMenu, cols: number, rows: number): string[] {
  const w = new Writer(),
    terminal = new Terminal(cols, rows);
  try {
    menu.draw(w, cols, rows);
    terminal.feed(w.buffered());
    return terminal.text().split("\n");
  } finally {
    terminal.destroy();
  }
}

test("menu keys pick the rows each menu shows", () => {
  const tab = new TabMenu({ tab: 1, anchor_x: 0 });
  expect(tab.itemFor(c("n"))).toBe("new");
  expect(tab.itemFor(c("r"))).toBe("rename");
  expect(tab.itemFor(c("x"))).toBe("close");
  // Shift picks the same row.
  expect(tab.itemFor(c("R"))).toBe("rename");
  expect(tab.itemFor(c("X"))).toBe("close");
  expect(tab.itemFor(c("v"))).toBeNull();
  const workspace = new TabMenu({ tab: 1, anchor_x: 0, workspace: true });
  expect(workspace.itemFor(c("n"))).toBeNull();
  const pane = new TabMenu({ tab: 1, anchor_x: 0, pane: true });
  expect(pane.itemFor(c("d"))).toBe("split-down");
  expect(pane.itemFor(c("c"))).toBe("clear-name");
  expect(pane.itemFor(c("!"))).toBe("break");
  expect(pane.itemFor(c("-"))).toBeNull();
  expect(pane.itemFor(c("s"))).toBeNull();
  expect(pane.itemFor(c("h"))).toBeNull();
  const swap = new TabMenu({ tab: 1, anchor_x: 0, pane: true, source: 2 });
  expect(swap.itemFor(c("s"))).toBe("swap");
  const agent = new TabMenu({ tab: 1, anchor_x: 0, agent: true });
  expect(agent.itemFor(c("r"))).toBe("rename");
  expect(agent.itemFor(c("f"))).toBe("fork");
  expect(agent.itemFor(c("a"))).toBe("resume-as");
  expect(agent.itemFor(c("c"))).toBe("copy-details");
  expect(agent.itemFor(c("u"))).toBe("mark-unread");
  expect(agent.itemFor(c("s"))).toBe("star");
  expect(agent.itemFor(c("x"))).toBe("close");
  expect(agent.itemFor(c("n"))).toBeNull();
  expect(agent.itemFor(c("h"))).toBeNull();
});

test("the pane menu groups naming, layout and moves, with Close apart", () => {
  const groups = (menu: TabMenu) => menu.entries().map(entry => (entry.rule ? `— ${entry.item}` : entry.item));
  expect(groups(new TabMenu({ tab: 1, anchor_x: 0, pane: true, source: 2 }))).toEqual([
    "rename",
    "clear-name",
    "— split-right",
    "split-down",
    "zoom",
    "— swap",
    "break",
    "— close",
  ]);
  // On the focused pane, Move to new tab starts the group alone.
  const focused = new TabMenu({ tab: 1, anchor_x: 0, pane: true });
  expect(groups(focused)).toEqual([
    "rename",
    "clear-name",
    "— split-right",
    "split-down",
    "zoom",
    "— break",
    "— close",
  ]);
  focused.highlightFirst();
  expect(focused.highlightedItem()).toBe("rename");
});

test("a worktree group's menu opens on Review changes and keeps Close all below a rule", () => {
  const menu = new TabMenu({ tab: 1, anchor_x: 0, worktree: "/repo/.worktrees/one", title: "one" });
  expect(menu.entries().map(entry => entry.label)).toEqual([
    "Review changes",
    "Open folder",
    "Copy full path",
    "Fold",
    "Close all agents for one",
  ]);
  expect(menu.itemFor(c("e"))).toBe("review");
  expect(menu.itemFor(c("o"))).toBe("open-folder");
  expect(menu.itemFor(c("c"))).toBe("copy-path");
  expect(menu.itemFor(c("f"))).toBe("fold");
  expect(menu.itemFor(c("x"))).toBe("close-all");
  menu.highlightFirst();
  expect(menu.highlightedItem()).toBe("review");
  menu.folded = true;
  expect(menu.entries()[3].label).toBe("Unfold");
  menu.off.add("close-all");
  expect(menu.itemFor(c("x"))).toBeNull();
});

test("a hidden Review changes leaves the menu without a rule on top", () => {
  const menu = new TabMenu({ tab: 1, anchor_x: 0, worktree: "/repo/.worktrees/one", title: "one" });
  menu.hidden.add("review");
  menu.setDetail("review", null);
  const entries = menu.entries();
  expect(entries.map(entry => entry.item)).toEqual(["open-folder", "copy-path", "fold", "close-all"]);
  expect(entries[0].rule).toBe(false);
  expect(menu.itemFor(c("e"))).toBeNull();
  menu.highlightFirst();
  expect(menu.highlightedItem()).toBe("open-folder");
  const rows = screen(menu, 80, 24);
  expect(rows.some(row => row.includes("Review changes"))).toBe(false);
  expect(rows[1]).toContain("Open folder");
  const agent = new TabMenu({ tab: 1, anchor_x: 0, agent: true });
  agent.hidden.add("review");
  agent.highlightFirst();
  expect(agent.highlightedItem()).toBe("copy-details");
});

test("hiding a row while the menu is open keeps the highlight on its row", () => {
  const menu = new TabMenu({ tab: 1, anchor_x: 0, agent: true });
  menu.highlightFirst();
  menu.move(true);
  expect(menu.highlightedItem()).toBe("copy-details");
  menu.setHidden("review", true);
  expect(menu.highlightedItem()).toBe("copy-details");
  // The highlighted row itself moves the highlight to the first that runs.
  const first = new TabMenu({ tab: 1, anchor_x: 0, agent: true });
  first.highlightFirst();
  first.setHidden("review", true);
  expect(first.highlightedItem()).toBe("copy-details");
  // Shown again, it leaves the highlight where it is.
  first.setHidden("review", false);
  expect(first.entries()[0].item).toBe("review");
  expect(first.highlightedItem()).toBe("copy-details");
});

test("Copy full path keeps the checkout name in a narrow preview and its second line is clickable", () => {
  const menu = new TabMenu({ tab: 1, anchor_x: 0, worktree: "/repo/.worktrees/topic", title: "topic" });
  menu.setDetail("copy-path", [["./.claude/worktrees/a-long-parent/topic", "faint"]]);
  for (const width of [80, 32]) {
    const rows = screen(menu, width, 24),
      at = rows.findIndex(row => row.includes("Copy full path"));
    expect(rows[at + 1]).toContain(width === 80 ? "./.claude/worktrees/a-long-parent/topic" : "./.claude/…/topic");
    expect(menu.hit(width, 24, menu.bounds(width, 24).x + 3, at + 1)).toBe(2);
  }
});

test("crossed-out rows take no key, click or highlight", () => {
  const menu = new TabMenu({
    tab: 1,
    anchor_x: 0,
    agent: true,
    off: new Set(["rename", "fork", "resume-as", "copy-details", "mark-unread", "star", "review"]),
  });
  expect(menu.itemFor(c("r"))).toBeNull();
  expect(menu.itemFor(c("f"))).toBeNull();
  expect(menu.itemFor(c("c"))).toBeNull();
  expect(menu.itemFor(c("u"))).toBeNull();
  expect(menu.highlightedItem()).toBeNull();
  // Close sits apart below a rule; the menu never opens on it.
  menu.highlightFirst();
  expect(menu.highlightedItem()).toBeNull();
  expect(menu.hit(80, 24, 5, 6)).toBeNull();
  expect(menu.hit(80, 24, 5, 10)).toBeNull();
  expect(menu.hit(80, 24, 5, 11)).toBe(7);
  menu.move(true);
  expect(menu.highlightedItem()).toBe("close");
  menu.move(true);
  expect(menu.highlightedItem()).toBe("close");
  menu.off = new Set(["fork", "resume-as", "copy-details", "mark-unread", "star", "review"]);
  menu.move(false);
  expect(menu.highlightedItem()).toBe("rename");
  menu.move(false);
  expect(menu.highlightedItem()).toBe("close");
  const w = new Writer();
  menu.draw(w, 80, 24);
  const struck = new Style({ fg: "faint", bg: "surface", strike: true }).sgr();
  expect(w.s).toContain(struck + "Fork");
  expect(w.s).not.toContain(struck + "Rename");
  expect(w.s).toContain(struck + "Mark as unread");
  expect(w.s).toContain("│  " + "─".repeat(18) + "  │");
  // Rows that run show their key as a cap; crossed-out ones show it flat.
  expect(w.s).toContain(keycap + " r ");
  expect(w.s).toContain(new Style({ fg: "faint", bg: "surface" }).sgr() + " f ");
  expect(w.s).toContain("╭" + "─".repeat(22) + "╮");
});

test("Resume as… follows Fork on an agent's menu and is skipped while crossed out", () => {
  const items = (menu: TabMenu) => menu.entries().map(entry => (entry.rule ? `— ${entry.item}` : entry.item));
  const menu = new TabMenu({ tab: 1, anchor_x: 0, agent: true });
  expect(items(menu).slice(-3)).toEqual(["fork", "resume-as", "— close"]);
  expect(menu.entries().find(entry => entry.item === "resume-as")!.label).toBe("Resume as…");
  expect(menu.itemFor(97)).toBe("resume-as");
  expect(menu.itemFor(c("A"))).toBe("resume-as");
  menu.off.add("resume-as");
  expect(menu.itemFor(97)).toBeNull();
  const fork = menu.entries().findIndex(entry => entry.item === "fork");
  menu.highlighted = fork;
  menu.move(true);
  expect(menu.highlightedItem()).toBe("close");
  menu.move(false);
  expect(menu.highlightedItem()).toBe("fork");
  // A headless agent's menu offers only Star.
  const headless = new TabMenu({ tab: 1, anchor_x: 0, headless: true });
  expect(items(headless)).toEqual(["star"]);
  expect(headless.itemFor(97)).toBeNull();
});

test("a row with a detail takes two lines, both of them its own", () => {
  const menu = new TabMenu({ tab: 1, anchor_x: 0, agent: true });
  const plain = menu.lines();
  menu.setDetail("review", [
    ["2 files  ", "faint"],
    ["+3", "accent"],
    [" −1", "hot"],
  ]);
  expect(menu.lines()).toBe(plain + 1);
  const review = menu.entries().findIndex(entry => entry.item === "review"),
    b = menu.bounds(80, 30),
    first = b.y + b.padding + review;
  expect(menu.hit(80, 30, b.x + 3, first)).toBe(review);
  expect(menu.hit(80, 30, b.x + 3, first + 1)).toBe(review);
  // Copy details sits right under it, then a rule.
  expect(menu.hit(80, 30, b.x + 3, first + 2)).toBe(review + 1);
  expect(menu.hit(80, 30, b.x + 3, first + 3)).toBeNull();
  const rows = screen(menu, 80, 30),
    at = rows.findIndex(row => row.includes("Review changes"));
  expect(rows[at + 1]).toContain("2 files  +3 −1");
  expect(rows[at + 1].indexOf("2 files")).toBe(rows[at].indexOf("Review changes"));
});

test("a detail shows placeholder bars until it arrives, then fades in over them", () => {
  const menu = new TabMenu({ tab: 1, anchor_x: 0, agent: true });
  // The menu opens on Review, so its line sits on the highlight.
  const selected = palette.colors.selected,
    bar = palette.bgRgb(palette.mix(selected, palette.colors.faint, 30)),
    runs: dropdown.Run[] = [
      ["2 files  ", "faint"],
      ["+3", "accent"],
    ];
  const drawn = (now: number) => {
    const w = new Writer();
    menu.draw(w, 80, 30, now);
    return w.s;
  };
  menu.setDetail("review", null);
  const lines = menu.lines();
  expect(drawn(0)).toContain(bar + " ");
  // The menu keeps its size when the line arrives, and nothing shows at first.
  menu.setDetail("review", runs, 1000);
  expect(menu.lines()).toBe(lines);
  expect(drawn(1000)).toContain(palette.fgRgb(selected) + "+");
  expect(drawn(1000)).toContain(bar);
  const done = drawn(1000 + fade_ms);
  expect(done).toContain(palette.fgRgb(palette.colors.accent) + "+");
  expect(done).not.toContain(bar);
  // The same line again changes nothing; a different one fades in, with no bars.
  menu.setDetail("review", runs, 5000);
  expect(menu.details.get("review")!.since).toBe(1000);
  menu.setDetail("review", [["No changes", "faint"]], 5000);
  expect(drawn(5000)).toContain(palette.fgRgb(selected) + "N");
  expect(drawn(5000)).not.toContain(bar);
});

test("a workspace's menu shows its folder under Change folder, shortened rather than widening the menu", () => {
  const menu = new TabMenu({ tab: 1, anchor_x: 0, workspace: true });
  expect(menu.entries().map(entry => entry.label)).toEqual(["Rename", "Change folder", "Archive workspace", "Close"]);
  expect(menu.itemFor(c("f"))).toBe("change-folder");
  expect(menu.entries().map(entry => entry.rule)).toEqual([false, false, false, true]);
  menu.setDetail("change-folder", [["/private/var/folders/07/mt7yltxj1gz0pdpmw4nnz9pc0000gn/T/project", "faint"]]);
  expect(menu.bounds(120, 24).width).toBe(50);
  const rows = screen(menu, 120, 24),
    at = rows.findIndex(row => row.includes("Change folder"));
  expect(rows[at + 1]).toContain("/private/var/…/T/project");
});

test("the selection menu uses plain action labels without counts", () => {
  const star = new TabMenu({ tab: 0, anchor_x: 0, selection: { confirm: false } });
  expect(star.entries().map(entry => entry.label)).toEqual(["Star", "Mark as unread", "Close"]);
  expect(star.entries().map(entry => entry.rule)).toEqual([false, false, true]);
  const unstar = new TabMenu({ tab: 0, anchor_x: 0, starred: true, selection: { confirm: false } });
  expect(unstar.entries().map(entry => entry.label)).toEqual(["Unstar", "Mark as unread", "Close"]);
  const confirm = new TabMenu({ tab: 0, anchor_x: 0, selection: { confirm: true } });
  expect(confirm.entries().map(entry => entry.label)).toEqual(["Cancel", "Close"]);
  expect(confirm.entries().map(entry => entry.rule)).toEqual([false, true]);
});

test("a pane's menu offers Resume as… before Close only once it has entries", () => {
  const menu = new TabMenu({ tab: 1, anchor_x: 0, pane: true });
  expect(menu.entries().map(entry => entry.item)).not.toContain("resume-as");
  expect(menu.itemFor(c("a"))).toBeNull();
  // The entries arrive while Close pane is highlighted: it stays so.
  menu.highlighted = menu.entries().findIndex(entry => entry.item === "close");
  menu.offer([{ row: "claude", name: "Claude", account: "Claude", model: "", yolo: false }]);
  expect(
    menu
      .entries()
      .map(entry => entry.item)
      .slice(-2),
  ).toEqual(["resume-as", "close"]);
  expect(menu.highlightedItem()).toBe("close");
  expect(menu.itemFor(c("a"))).toBe("resume-as");
  menu.offer([]);
  expect(menu.entries().map(entry => entry.item)).not.toContain("resume-as");
  expect(menu.highlightedItem()).toBe("close");
});
