import { expect, test } from "bun:test";
import { Preferences } from "./preferences";
import type * as workspaceActivity from "./workspace_activity";
import type { Line } from "./corgi_setup";
import { lines, type PageInput } from "./workspaces_page";

/** The page for this machine's `order`, no other machine, and `prefs`. */
function page(order: PageInput["auto_order"], prefs = new Preferences()): Line[] {
  return lines({ auto_order: order, others: [], prefs, preview: id => prefs[id] });
}
/** A line as its tag and the words that tell it apart. */
function outline(line: Line): string {
  switch (line.tag) {
    case "option":
      return `option ${line.option.label}`;
    case "title":
    case "section":
    case "lead":
    case "note":
      return line.tag;
    case "intensity":
    case "intensity_ends":
      return `${line.tag} ${line.slider}`;
    default:
      return line.tag;
  }
}
const on: workspaceActivity.Settings = { enabled: true, pause_after: 5, stale_after: 10, archive_after: 480 };

test("the page holds auto-order's settings under one lead, then both tints, the whole list's first", () => {
  const shown = page(on).filter(line => line.tag !== "blank");
  const text = (tag: Line["tag"]) => shown.flatMap(line => (line.tag === tag && "text" in line ? [line.text] : []));
  expect(text("title")).toEqual(["Workspaces"]);
  expect(text("section")).toEqual([]);
  expect(shown.map(outline)).toEqual([
    "title",
    "lead",
    "option Auto-order workspaces",
    "option Combine active workspaces",
    "caption",
    "option 10 min",
    "option 15 min",
    "option 30 min",
    "option 1 h",
    "caption",
    "option 1 h",
    "option 2 h",
    "option 4 h",
    "option 8 h",
    "option 12 h",
    "option 24 h",
    "option Off",
    "note",
    "option Workspace tint",
    "intensity workspace_tint",
    "intensity_ends workspace_tint",
    "option Active workspaces tint",
    "intensity workspace_active_tint",
    "intensity_ends workspace_active_tint",
  ]);
  // The switch and Combine start in the marks' column, as the sliders' names do.
  for (const line of shown)
    if (line.tag === "option" && line.option.toggle !== undefined)
      expect(line.option.flush, line.option.label).toBe(true);
  // Blank lines set the idle note apart from the tints.
  const all = page(on),
    note = all.findIndex(line => line.tag === "note");
  expect(all[note + 1]).toEqual({ tag: "blank" });
});
test("each tint slider shows its saved tint", () => {
  const prefs = new Preferences();
  prefs.workspace_tint = 45;
  prefs.workspace_active_tint = 70;
  const value = (id: string) => {
    const slider = page(on, prefs).find(line => line.tag === "option" && line.option.slider_id === id);
    return slider?.tag === "option" ? slider.option.slider : undefined;
  };
  expect(value("workspace_tint")).toBe(45);
  expect(value("workspace_active_tint")).toBe(70);
});
const off = { ...on, enabled: false };
/** Whether the option labelled `label` is dimmed; undefined when it isn't shown. */
const dimmed = (shown: Line[], label: string) => {
  const line = shown.find(line => line.tag === "option" && line.option.label === label);
  return line?.tag === "option" ? line.option.disabled === true : undefined;
};
const notes = (shown: Line[]) => shown.flatMap(line => (line.tag === "note" ? [line.text] : []));

test("Combine and the active tint dim while auto-order is off, with one note after the active tint", () => {
  const plain = page(on);
  expect(dimmed(plain, "Combine active workspaces")).toBe(false);
  expect(dimmed(plain, "Active workspaces tint")).toBe(false);
  expect(notes(plain)).not.toContain("Applies while auto-order is on.");
  const shown = page(off);
  expect(dimmed(shown, "Combine active workspaces")).toBe(true);
  expect(dimmed(shown, "Active workspaces tint")).toBe(true);
  expect(dimmed(shown, "Auto-order workspaces")).toBe(false);
  expect(dimmed(shown, "Workspace tint")).toBe(false);
  expect(notes(shown).filter(text => text === "Applies while auto-order is on.")).toHaveLength(1);
  const at = shown.findIndex(line => line.tag === "note" && line.text === "Applies while auto-order is on.");
  expect(shown.slice(at - 3, at).map(outline)).toEqual([
    "option Active workspaces tint",
    "intensity workspace_active_tint",
    "intensity_ends workspace_active_tint",
  ]);
});
test("a machine too old for auto-order shows Combine and the active tint dimmed, and both tints", () => {
  const shown = page(null).filter(line => line.tag !== "blank");
  expect(shown.map(outline)).toEqual([
    "title",
    "lead",
    "option Combine active workspaces",
    "option Workspace tint",
    "intensity workspace_tint",
    "intensity_ends workspace_tint",
    "option Active workspaces tint",
    "intensity workspace_active_tint",
    "intensity_ends workspace_active_tint",
    "note",
  ]);
  expect(shown.find(line => line.tag === "lead")).toEqual({
    tag: "lead",
    text: "This machine's Corgi is too old to order workspaces by activity.",
  });
  expect(dimmed(shown, "Combine active workspaces")).toBe(true);
  expect(dimmed(shown, "Active workspaces tint")).toBe(true);
  expect(notes(shown)).toEqual(["Applies while auto-order is on."]);
  // Other machines' notes stay out: this one has no values to compare.
  const others = lines({
    auto_order: null,
    others: [{ name: "pi", order: null, rejected: true }],
    prefs: new Preferences(),
    preview: () => 0,
  });
  expect(notes(others)).toEqual(["Applies while auto-order is on."]);
});
/** Sentence ends in English text. */
const sentences = (text: string) => text.match(/[.!?](\s|$)/g)?.length ?? 0;
const idle = (shown: Line[]) => notes(shown).find(text => text.startsWith("Idle time"))!;

test("the page opens with one lead and explains itself in at most three sentences", () => {
  for (const order of [on, off]) {
    const shown = page(order),
      leads = shown.flatMap(line => (line.tag === "lead" ? [line.text] : []));
    expect(leads).toHaveLength(1);
    expect(sentences(leads[0])).toBe(1);
    expect(sentences(idle(shown))).toBeLessThanOrEqual(2);
    expect(leads.concat(idle(shown)).reduce((sum, text) => sum + sentences(text), 0)).toBeLessThanOrEqual(3);
  }
  // Too old for auto-order, the one lead says so.
  expect(page(null).filter(line => line.tag === "lead")).toHaveLength(1);
});
test("the page tells what reaches every connected machine and what stays on this computer", () => {
  const shown = page(on),
    lead = shown.find(line => line.tag === "lead");
  expect(lead?.tag === "lead" && lead.text).toContain("every connected machine");
  for (const label of ["Combine active workspaces", "Active workspaces tint", "Workspace tint"]) {
    const line = shown.find(line => line.tag === "option" && line.option.label === label);
    expect(line?.tag === "option" && line.option.detail, label).toBe("this computer");
  }
  for (const label of ["Auto-order workspaces", "10 min", "8 h"]) {
    const line = shown.find(line => line.tag === "option" && line.option.label === label);
    expect(line?.tag === "option" && line.option.detail, label).toBe("");
  }
});
test("other machines take one note per setting, naming each with its value", () => {
  const theirs = (name: string, order: Partial<typeof on> | null, rejected = false) => ({
    name,
    order: order && { ...on, ...order },
    rejected,
  });
  const notesFor = (others: ReturnType<typeof theirs>[]) =>
    notes(lines({ auto_order: on, others, prefs: new Preferences(), preview: () => 0 })).filter(
      text => !text.startsWith("Idle time"),
    );
  // Two machines apart on the stale time share one note.
  expect(notesFor([theirs("buildbox", { stale_after: 30 }), theirs("pi", { stale_after: 15 })])).toEqual([
    "30 min on buildbox and 15 min on pi",
  ]);
  // Apart on every setting: one note each for the switch, stale and archive.
  const all = notesFor([
    theirs("buildbox", { enabled: false, stale_after: 30, archive_after: null }),
    theirs("pi", { enabled: false, stale_after: 15, archive_after: 120 }),
  ]);
  expect(all).toEqual([
    "off on buildbox and pi",
    "30 min on buildbox and 15 min on pi",
    "Off on buildbox and 2 h on pi",
  ]);
  // Machines too old for auto-order, and those that turned the change down, one note each.
  expect(
    notesFor([theirs("oldbox", null), theirs("attic", null), theirs("pi", {}, true), theirs("nas", {}, true)]),
  ).toEqual(["Too old to order workspaces by activity: oldbox and attic", "pi and nas did not accept the change"]);
  // A machine with the same values goes unnamed.
  expect(notesFor([theirs("twin", {})])).toEqual([]);
  // With it off here, the switch's note names those where it's on.
  expect(
    notes(
      lines({
        auto_order: off,
        others: [theirs("buildbox", {}), theirs("pi", {})],
        prefs: new Preferences(),
        preview: () => 0,
      }),
    ).filter(text => text.startsWith("on on")),
  ).toEqual(["on on buildbox and pi"]);
});
