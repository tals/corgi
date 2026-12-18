import * as viewerRef from "./viewer_ref";
//! The sidebar: workspaces above, agents below. Mirrors sidebar.zig.
import * as i18n from "./i18n";
import type { Quality } from "./connection_stats";
import * as signalBars from "./signal_bars";
import * as palette from "./palette";
import * as workspaceTint from "./workspace_tint";
import { Provider, adapter } from "./providers";
import { Style, colors, fg, bg, fgRgb, bgRgb, mix, underline } from "./palette";
import * as corgiAnimation from "./corgi_animation";
import * as corgiBadge from "./corgi_badge";
import * as resourceTooltip from "./resource_tooltip";
import * as gitTooltip from "./git_tooltip";
import * as dropdown from "./dropdown";
import * as settingRow from "./setting_row";
import { writeMark, type Marks } from "./provider_mark";
import { Slide, slideMarks } from "./card_transition";
import { milliTimestamp } from "./clock";
import * as worktrees from "./worktrees";
import type * as hostImages from "./host_images";
import * as rowGlide from "./row_glide";
import type { Summary as ArchiveSummary } from "./archive_summary";
import { brandOf, type Brand } from "./process_name";
import * as tabIcons from "./tab_icons";
import type { Cell } from "./fork_hero";
import { url as portUrl } from "./trackers/ports";
import type { Forwards } from "./port_forwards";
import { cpuText, memoryText } from "./trackers/resources";
import { View as ContextView } from "./usage/context_window";

import type { Section as SectionKind } from "./agent_order";
import { writeField, View as NameView, type Dialog } from "./name_dialog";
import { type RenameTarget } from "./inline_rename";
import { Rect } from "./layout";
import {
  Writer,
  displayWidth,
  clipped,
  writeClipped,
  writeEllipsis,
  ellipsis,
  directoryLabel,
  compactCount,
  codepointWidth,
  sat,
  clamp,
  byteLength,
  zigRound,
} from "./text";
export { displayWidth, writeClipped, writeEllipsis, directoryLabel, compactCount, zigRound } from "./text";

/** How far rows outside a lit checkout fade, as `writeExit` progress. */
export const spotlight_dim = 0.55;
/** A checkout whose rows stay lit: a linked worktree's group, or with no
 * path, the workspace's own rows, those outside its worktree groups. */
export interface Spotlight {
  workspace: viewerRef.Workspace;
  path: string | null;
}
/** Canonical key for a sidebar row target, matching `sameTarget`. */
export function targetKey(t: Target): string {
  if (typeof t === "string") return `a:${t}`;
  if ("asleep" in t) return `z:${t.provider}\0${t.asleep}`;
  if ("group" in t) return `g:${t.group}`;
  if ("machine" in t) return t.run ? `m:${t.machine}\0${t.run}` : `m:${t.machine}`;
  if ("worktree" in t) return `w:${t.workspace}\0${t.worktree}`;
  if ("url" in t) return `l:${t.workspace}\0${t.url}`;
  if ("section" in t && "workspace" in t) return `u:${t.section ?? ""}\0${t.workspace}\0${t.checkout ?? ""}\0${t.run}`;
  if ("section" in t) return `s:${t.section}`;
  return `h:${JSON.stringify(t)}`;
}
/** Canonical identity key for a sidebar entry, including its worktree path. */
export function entryKey(e: Entry): string {
  return `${targetKey(e.target)}\0${e.worktree?.path ?? ""}`;
}
/** Which rows fade around `spot`. In All, a row belongs to the workspace
 * whose header it follows; a one-workspace list is the spotlight's. */
export function unlit(entries: Entry[], spot: Spotlight | null): boolean[] {
  let workspace: viewerRef.Workspace | null = null;
  return entries.map(e => {
    if (isMachine(e.target)) workspace = null;
    if (isGroup(e.target)) workspace = e.target.group;
    if (spot === null) return false;
    if (e.compact && isGroup(e.target) && e.target.group === spot.workspace) return false;
    if (e.worktree) return e.worktree.workspace !== spot.workspace || e.worktree.path !== spot.path;
    return spot.path !== null || (workspace ?? spot.workspace) !== spot.workspace;
  });
}
/** The lists draw one column in: column 0 stays free for the focused list's box. */
export const lists_x = 1;
/** The drag grip in the middle of the rule between the lists. */
const split_grip = " ⠶⠶⠶ ";
/** Drops what `bytes` writes from row `end` (0-based) down and above row
 * `start`, keeping its colors so the writes after it start in the same style. */
function clipRows(bytes: string, end: number, start = 0): string {
  return bytes
    .split(/(?=\x1b\[\d+;\d+H)/)
    .map(part => {
      const row = /^\x1b\[(\d+);\d+H/.exec(part);
      return row && (Number(row[1]) > end || Number(row[1]) <= start)
        ? (part.match(/\x1b\[[\d;:]*m/g) ?? []).join("")
        : part;
    })
    .join("");
}
// Styles that code or tests concatenate.
export let panel: string,
  active_name: string,
  active_meta: string,
  active_bar: string,
  ghost_bar: string,
  rule_underline: string,
  dotted_underline: string,
  /** The divider under the last active workspace, above the stale ones. */
  dashed_underline: string,
  /** A seen agent's nap "z" on a plain row, dimmer than faint. */
  nap_fg: string,
  /** The agent row under the pointer, halfway from the panel to `selected`. */
  hover_rgb: palette.Rgb,
  hover_bg: string,
  /** Gold a quarter of the way into the panel: the starred heading's rules,
   * count and chevron, and the edge beside starred rows. */
  star_trim: string,
  star_underline: string,
  workspace_card_bg: string,
  workspace_active_bg: string;
let selected_bg: string,
  workspace_underline: string,
  workspace_active_underline: string,
  workspace_chevron: string,
  workspace_active_chevron: string,
  workspace_rail: string,
  button: string,
  button_glyph: string,
  button_warm: string,
  ghost_underline: string,
  machine_header: string,
  machine_header_hover: string,
  outline: string,
  /** The inline rename field's fill, as the agent search's, so it stands out
   * on a selected row too, and its hint. */
  rename_field: string,
  rename_hint: string;
palette.derived(() => {
  selected_bg = bg("selected");
  workspace_card_bg = bgRgb(mix(mix(colors.bg, colors.surface, 65), palette.workspace, 7));
  workspace_active_bg = bgRgb(mix(colors.selected, palette.workspace, 10));
  workspace_underline = "\x1b[4m" + palette.underlineRgb(mix(colors.bg, palette.workspace, 32));
  workspace_active_underline = "\x1b[4m" + palette.underlineRgb(mix(colors.line, palette.workspace, 55));
  workspace_chevron = fgRgb(mix(colors.muted, palette.workspace, 45));
  workspace_active_chevron = fgRgb(palette.workspace);
  workspace_rail = fgRgb(mix(colors.line, palette.workspace, 35));
  rename_field = new Style({ fg: "text", bg: "surface" }).sgr();
  rename_hint = new Style({ fg: "muted", bg: "surface" }).sgr();
  machine_header = new Style({ fg: "text", bg: "surface", bold: true }).sgr();
  machine_header_hover = new Style({ fg: "strong", bg: "selected", bold: true }).sgr();
  panel = new Style({ fg: "muted", bg: "bg" }).sgr();
  outline = new Style({ bg: "bg" }).sgr() + fgRgb(palette.outline);
  button = new Style({ fg: "strong", bg: "surface", bold: true }).sgr();
  button_glyph = new Style({ fg: "accent", bg: "surface", bold: true }).sgr();
  button_warm = new Style({ fg: "warm", bg: "surface", bold: true }).sgr();
  active_name = new Style({ fg: "strong", bg: "selected", bold: true }).sgr();
  active_meta = new Style({ fg: "muted", bg: "selected" }).sgr();
  // Stacked half blocks join into one bar on hosts that draw block elements
  // themselves; one that takes the glyph from the font may leave gaps between rows.
  active_bar = new Style({ fg: "accent", bg: "selected" }).sgr() + "▌";
  ghost_bar = new Style({ fg: "strong", bg: "selected" }).sgr() + "▌";
  rule_underline = "\x1b[4m" + underline("line");
  dotted_underline = "\x1b[4:4m" + underline("line");
  dashed_underline = "\x1b[4:5m" + underline("line");
  ghost_underline = "\x1b[4m" + underline("strong");
  const nap = mix(colors.faint, colors.bg, 50);
  nap_fg = fgRgb(nap);
  hover_rgb = mix(colors.bg, colors.selected, 50);
  hover_bg = bgRgb(hover_rgb);
  star_trim = fgRgb(mix(colors.gold, colors.bg, 25));
  star_underline = "\x1b[4m" + palette.underlineRgb(mix(colors.gold, colors.bg, 55));
});

export type State = "initializing" | "idle" | "working" | "blocked" | "done" | string;
export type Attention = "none" | "finished" | "needs_input";
/** `group` is a workspace header row in the grouped "All" list, not an agent. */
export type Heading<Workspace = viewerRef.Workspace> =
  | { group: Workspace }
  | { worktree: string; workspace: Workspace }
  /** An activity section's header in the agent list. */
  | { section: SectionKind }
  /** Neighbouring rows in one checkout: a linked worktree's, or in "all", a
   * workspace's own; in a section, or a hand-sorted list's null. `run` tells
   * apart two runs of one checkout. */
  | { section: SectionKind | null; workspace: Workspace; checkout: string | null; run: number }
  /** A machine's line above its workspaces in the compact tree. `run` tells
   * apart repeated runs when workspaces from different machines interleave. */
  | { machine: string; run?: number };
export interface Asleep {
  asleep: string;
  provider: Provider;
}
export interface LinkTarget {
  workspace: viewerRef.Workspace;
  url: string;
}
export type Target = viewerRef.Agent | Heading | Asleep | LinkTarget;
export const isLink = (t: Target): t is LinkTarget => typeof t !== "string" && "url" in t;
export const isAgent = (t: Target): t is viewerRef.Agent => typeof t === "string";
export const isHeading = (t: Target): t is Heading => typeof t !== "string" && !("asleep" in t) && !("url" in t);
export const isSection = (t: Target): t is { section: SectionKind } =>
  isHeading(t) && "section" in t && !("workspace" in t);
export const isSubhead = (
  t: Target,
): t is { section: SectionKind | null; workspace: viewerRef.Workspace; checkout: string | null; run: number } =>
  isHeading(t) && "section" in t && "workspace" in t;
/** A header that starts a run of rows: a workspace group, a section, or a machine. */
const isOuter = (t: Target): boolean => isGroup(t) || isSection(t) || isMachine(t);
export function sameTarget(a: Target | null | undefined, b: Target | null | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || isAgent(a) || isAgent(b)) return false;
  return (
    Object.keys(a).length === Object.keys(b).length &&
    Object.entries(a).every(([key, value]) => value === (b as Record<string, unknown>)[key])
  );
}
export const isGroup = (t: Target): t is { group: viewerRef.Workspace } => isHeading(t) && "group" in t;
export const isMachine = (t: Target): t is { machine: string; run?: number } => isHeading(t) && "machine" in t;
/** The entity whose machine owns this target; activity headings have none. */
export function owner(target: Target): viewerRef.Entity | null {
  if (isAgent(target)) return target;
  if ("group" in target) return target.group;
  return "workspace" in target ? target.workspace : null;
}
/** Just past the rows header `index` holds: a workspace group's run to the
 * next workspace, a worktree's are its checkout's. */
export function groupEnd(entries: Entry[], index: number): number {
  const header = entries[index]?.target;
  let end = index + 1;
  if (header && isOuter(header)) while (end < entries.length && !isOuter(entries[end].target)) end += 1;
  else if (header && isSubhead(header)) while (end < entries.length && !isHeading(entries[end].target)) end += 1;
  else if (header && isHeading(header) && "worktree" in header)
    while (
      end < entries.length &&
      !isHeading(entries[end].target) &&
      entries[end].worktree?.path === header.worktree &&
      entries[end].worktree?.workspace === header.workspace
    )
      end += 1;
  return end;
}
export interface Search {
  text: string;
  /** An index into `text`, which is ASCII, so also a column. */
  cursor: number;
  /** The selected part of `text`, by the same indexes. */
  selection: [number, number] | null;
}
/** How the sidebar renders workspaces and agents: one compact tree or two lists,
 * scoped to each workspace or all agents. */
export const render_methods = ["unified_workspace", "unified_all", "dual_workspace", "dual_all"] as const;
export type RenderMethod = (typeof render_methods)[number];
/** How the agent list orders agents: adaptively by activity, or as dragged. */
export const sidebar_sorts = ["activity", "manual"] as const;
export type Sort = (typeof sidebar_sorts)[number];
/** A sidebar layout choice: how workspaces and agents render, and how agents sort. */
export interface AgentListMode {
  readonly render: RenderMethod;
  readonly sort: Sort;
}
export function sameMode(a: AgentListMode | null, b: AgentListMode | null): boolean {
  return a !== null && b !== null && a.render === b.render && a.sort === b.sort;
}
/** Per-view sticky agent sort preferences; omitted views default to adaptive activity sorting. */
export type SidebarSorts = Partial<Record<RenderMethod, Sort>>;
/** The effective sort for `render`, defaulting to adaptive activity sorting. */
export function sortFor(sorts: SidebarSorts | undefined, render: RenderMethod): Sort {
  return sorts?.[render] ?? "activity";
}
/** A single pick from the sidebar style menu: either a view layout (using its sticky sort)
 * or an update to a specific view's sticky sort order. */
export type ScopeChoice = RenderMethod | { render: RenderMethod; sort: Sort };
export function isSortChoice(choice: ScopeChoice): choice is { render: RenderMethod; sort: Sort } {
  return typeof choice !== "string";
}
/** Applies a view or per-view sort pick on top of `mode` and `sorts`. */
export function applyChoice(mode: AgentListMode, choice: ScopeChoice, sorts?: SidebarSorts): AgentListMode {
  return isSortChoice(choice)
    ? { render: choice.render, sort: choice.sort }
    : { render: choice, sort: sortFor(sorts, choice) };
}
/** Display subtitle for a specific view, e.g. "Dual View · By Workspace". */
export function renderTitle(render: RenderMethod): string {
  const group = isCompact(render) ? i18n.t`Unified View` : i18n.t`Dual View`;
  const scope = isAllScope(render) ? i18n.t`All agents` : i18n.t`By Workspace`;
  return `${group} · ${scope}`;
}
export function isCompact(render: RenderMethod): boolean {
  return render === "unified_workspace" || render === "unified_all";
}
export function isAllScope(render: RenderMethod): boolean {
  return render === "unified_all" || render === "dual_all";
}
/** Whether this mode groups agents into activity sections (starred/working/ready/idle/done). */
export function hasSections(mode: AgentListMode): boolean {
  return mode.sort === "activity" && (mode.render === "dual_workspace" || mode.render === "unified_all");
}
/** Whether this mode orders agents adaptively inside workspace groups without activity section headers. */
export function hasFlatActivity(mode: AgentListMode): boolean {
  return mode.sort === "activity" && !hasSections(mode);
}
/** One of the sidebar's two lists. */
export type Section = "workspaces" | "agents";
export type Grip = "width" | "split" | "height";
type Band = { rows: number };
const band_min = 10;
const band_default = 24;
const band_pane_rows = 12;
const scope_menu_width = 42;
/** Header totals for a group entry; `current` marks the selected workspace. */
export interface Group {
  agents: number;
  working: number;
  attention: number;
  unread?: number;
  folded: boolean;
  current: boolean;
  /** A workspace's auto-order fade step, 0 or missing while it's active. */
  stale_step?: number;
  /** This heading has a blank row above it. */
  gap?: boolean;
  /** A subhead names a branch, under ⌥, rather than a workspace. */
  branch?: boolean;
  /** The machine it's on, while rows name their machines. */
  machine?: string;
  /** A machine line's link: its reception, or what its connection is doing. */
  link?: { quality: Quality | null; status: ConnectionStatus | null };
}
export interface Subagents {
  running: number;
  blocked: number;
  waiting: boolean;
}
export interface Entry<T = Target, Workspace = viewerRef.Workspace> {
  worktree: { workspace: Workspace; path: string; ghost: boolean; end?: boolean } | null;
  conversation: number;
  children: number;
  exit: { frame_ms: number; progress: number } | null;
  /** A reopened agent's row, which fades in as a closing one fades out. */
  reopened: boolean;
  /** How far a reopened row, or one a move pushed aside, has faded in,
   * until it has. */
  enter: number | null;
  /** A row that just moved to another group: the rows above it in the list
   * it left, and how long ago it moved. */
  moved: { from: number; ms: number } | null;
  /** Rows below where it lands (above, when negative) a row pushed aside
   * shows while it steps there. */
  slide: number;
  name: string;
  target: T;
  /** Null for workspace group headers. */
  provider: Provider | null;
  state: State;
  attention: Attention;
  focused: boolean;
  /** A viewer's multiselection, independent of keyboard or pane focus. */
  marked?: boolean;
  cwd: string;
  tool_active: boolean;
  compacting: boolean;
  /** When its current compaction began, in µs. */
  compacting_since: number;
  /** Idle until its background shells or a wakeup it scheduled wake it. */
  paused: boolean;
  /** When Corgi starts its failed turn again, in ms; 0 when it won't. */
  retry_at: number;
  unread: boolean;
  activity: string;
  group: Group;
  subagents: Subagents;
  context: ContextView;
  /** Review notes written on its pane and not sent yet. */
  notes: number;
  /** The activity section listing it, or null in a list without them. */
  section: SectionKind | null;
  /** A new agent waiting for its first prompt, held in working. */
  starting: boolean;
  starred: boolean;
  /** The server pane behind a compact link, labelled as its tab appears in the tab bar. */
  link_pane?: { pane: viewerRef.Pane; label: string };
  /** One row instead of two: the compact sidebar's name line alone. */
  compact: boolean;
}
export type Data = Omit<Entry, "target" | "worktree">;
export function entry<const T = Target, Workspace = viewerRef.Workspace>(
  fields: Partial<Entry<T, Workspace>> & { target: T },
): Entry<T, Workspace> {
  return {
    worktree: null,
    conversation: 0,
    children: 0,
    exit: null,
    reopened: false,
    enter: null,
    moved: null,
    slide: 0,
    name: "",
    provider: null,
    state: "idle",
    attention: "none",
    focused: false,
    cwd: "",
    tool_active: false,
    compacting: false,
    compacting_since: 0,
    paused: false,
    retry_at: 0,
    unread: false,
    activity: "",
    group: { agents: 0, working: 0, attention: 0, folded: false, current: false },
    subagents: { running: 0, blocked: 0, waiting: false },
    context: new ContextView(),
    notes: 0,
    section: null,
    starting: false,
    starred: false,
    compact: false,
    ...fields,
  };
}
export function agentId(e: Entry): viewerRef.Agent | null {
  return isAgent(e.target) ? e.target : null;
}
/** An agent row's name: its own, or else its provider's. */
export function rowTitle(e: Pick<Entry, "name" | "provider">): string {
  return e.name.length > 0 ? directoryLabel(e.name, null, 160) : e.provider ? adapter(e.provider).name : "";
}
/** The line under an agent's name: what it's doing, or why it isn't. With
 * `now_ms` null, a retry leaves out its countdown. */
export function rowDetail(e: Data, now_ms: number | null = Date.now()): string {
  const compacting = e.state === "working" && e.compacting,
    waiting = e.state === "working" && e.subagents.waiting && !compacting;
  if (retrying(e)) {
    if (now_ms === null || e.retry_at <= now_ms) return i18n.t`Retrying…`;
    const wait = elapsed(e.retry_at - now_ms + 999);
    return i18n.t`Retrying in ${wait}`;
  }
  if (compacting) return i18n.t`Compacting…`;
  if (waiting) return i18n.t`Waiting on agents`;
  switch (e.state) {
    case "working":
      return e.activity;
    case "blocked":
      return i18n.t`Needs input`;
    case "initializing":
      return i18n.t`Starting session`;
    case "done":
      return i18n.t`Session ended`;
    default:
      return "";
  }
}
/** The corgi on an agent row's second line, at the sidebar's corgi
 * `intensity`, in a row with `room` columns for it. */
export function corgiMode(e: Data, intensity: number, room = Infinity): corgiAnimation.Mode {
  const compacting = e.state === "working" && e.compacting,
    waiting = e.state === "working" && e.subagents.waiting && !compacting;
  // Narrow rows keep the text; the pile beside it still moves.
  if (compacting && room >= corgiAnimation.herdWidth()) return "herding";
  if (intensity === 0) return "content";
  if (e.state === "working" && !compacting && !waiting && !retrying(e) && e.activity.length === 0) return "awake";
  return e.state === "idle" ? "asleep" : "content";
}
/** The glyph before an agent row's second line; `corgi watch --json` reports it. */
export function activityKind(e: Data, intensity: number): corgiAnimation.Activity {
  const compacting = e.state === "working" && e.compacting;
  if ((e.state === "working" && e.subagents.waiting && !compacting) || retrying(e)) return "waiting";
  if (e.tool_active && (e.state === "working" || e.state === "blocked")) return "tool";
  if (e.state === "working") return compacting ? "compacting" : "thinking";
  return e.state === "idle" && intensity === 0 ? "napping" : "none";
}
/** At work, held until Corgi starts its failed turn again. */
function retrying(e: Pick<Entry, "state"> & Partial<Pick<Entry, "retry_at">>): boolean {
  return e.state === "working" && (e.retry_at ?? 0) > 0;
}
/** What an agent row's glyph says; `corgi watch --json` reports it too. */
export type Status =
  "done" | "needs_input" | "retrying" | "working" | "paused" | "ready" | "starting" | "idle" | "other";
export function status(e: Pick<Entry, "state" | "attention" | "paused"> & Partial<Pick<Entry, "retry_at">>): Status {
  if (e.state === "done") return "done";
  if (e.state === "blocked" || e.attention === "needs_input") return "needs_input";
  if (retrying(e)) return "retrying";
  if (e.state === "working") return "working";
  if (e.state === "idle" && e.paused) return "paused";
  if (e.attention === "finished") return "ready";
  if (e.state === "initializing") return "starting";
  if (e.state === "idle") return "idle";
  return "other";
}
// The style guide's status glyphs; finished attention is the unseen-idle
// state, and its name turns bold. Corgi also retains ended headless
// sessions. A `selected` row takes muted where the guide says faint.
export function indicator(
  e: Pick<Entry, "state" | "attention" | "paused"> & Partial<Pick<Entry, "retry_at">>,
  selected: boolean,
): { icon: string; color: string; unread: boolean } {
  const quiet = selected ? fg("muted") : fg("faint"),
    strong = "\x1b[1m" + fg("accent");
  switch (status(e)) {
    case "done":
      return { icon: "○", color: quiet, unread: false };
    case "needs_input":
      return { icon: "●", color: "\x1b[1m" + fg("warm"), unread: false };
    case "retrying":
      return { icon: "‖", color: "\x1b[1m" + fg("warm"), unread: false };
    case "working":
      return { icon: "▶", color: strong, unread: false };
    case "paused":
      return e.attention === "finished"
        ? { icon: "‖", color: strong, unread: true }
        : { icon: "‖", color: fg("muted"), unread: false };
    case "ready":
      return { icon: "●", color: strong, unread: true };
    case "starting":
      return { icon: "◌", color: fg("muted"), unread: false };
    case "idle":
      return { icon: "○", color: fg("muted"), unread: false };
    case "other":
      return { icon: "·", color: quiet, unread: false };
  }
}
/** A section heading's glyph, its color and its name. */
type SectionLook = { glyph: string; token: palette.Token; label: string };
/** A section heading's glyph, label and count between two rules, centered in
 * `room` columns from column `x`, a space apart from the middle:
 * "━━━━━ ▶ working 3 ━━━━━". A gold one trims its rules and count. */
function writeSectionTitle(
  w: Writer,
  y: number,
  x: number,
  room: number,
  look: SectionLook,
  rows: number,
  label_style: string,
  gold: boolean,
): void {
  const count = compactCount(rows),
    label_room = sat(room, displayWidth(count) + 8),
    label = Math.min(displayWidth(look.label), label_room),
    middle = 2 + label + 1 + displayWidth(count),
    left = Math.floor(sat(room, middle + 2) / 2),
    right = sat(room, middle + 2) - left,
    rule = gold ? star_trim : fg("line");
  w.write(`${w.cup(y + 1, x)}\x1b[22m${rule}${"━".repeat(left)} `);
  w.write(`\x1b[1m${fg(look.token)}${look.glyph} ${label_style}`);
  writeEllipsis(w, look.label, label_room);
  w.write(`\x1b[22m ${gold ? star_trim : fg("muted")}${count} ${rule}${"━".repeat(right)}`);
}
/** Each activity section's header: the glyph its rows would show, and its name. */
export const sections: Record<SectionKind, SectionLook> = {
  starred: {
    glyph: "★",
    token: "gold",
    get label() {
      return i18n.t`starred`;
    },
  },
  ready: {
    glyph: "●",
    token: "accent",
    get label() {
      return i18n.t`ready`;
    },
  },
  working: {
    glyph: "▶",
    token: "accent",
    get label() {
      return i18n.t`working`;
    },
  },
  idle: {
    glyph: "○",
    token: "muted",
    get label() {
      return i18n.t`idle`;
    },
  },
  done: {
    glyph: "○",
    token: "faint",
    get label() {
      return i18n.t`done`;
    },
  },
};
/** A group's agents: how many work, how many need input; the rest idle. */
export type Tally = Pick<Group, "agents" | "working" | "attention">;
/** Counts an agent under the glyph its row shows, returning its bucket. */
export function tally(
  into: Tally,
  state: State,
  attention: Attention,
  paused = false,
  unread = attention === "finished",
): "working" | "attention" | "unread" | "idle" {
  into.agents += 1;
  if (state === "done") return "idle";
  if (state === "blocked" || attention === "needs_input") {
    into.attention += 1;
    return "attention";
  }
  if (state === "working" || (state === "idle" && paused)) {
    into.working += 1;
    return "working";
  }
  return attention === "finished" || unread ? "unread" : "idle";
}
function formatBars(bars: [number, string, palette.Token, boolean][]): [string, palette.Token, boolean][] {
  return bars
    .filter(([n]) => n > 0)
    .map(([n, glyph, token, bold], i) => [`${i > 0 ? " " : ""}${compactCount(n)}${glyph}`, token, bold]);
}
/** A tally as its rows' glyphs, each after its count: "1▶ 1● 2○". */
export function histogram(t: Tally): [string, palette.Token, boolean][] {
  return formatBars([
    [t.working, "▶", "accent", true],
    [t.attention, "●", "warm", true],
    [t.agents - t.working - t.attention, "○", "muted", false],
  ]);
}
/** A workspace header's counts: working, needing input, and unread, without idle or completed agents. */
function workspaceHistogram(g: Group, flagged_links: number): [string, palette.Token, boolean][] {
  return formatBars([
    [g.working, "▶", "accent", true],
    [g.attention, "●", "warm", true],
    [g.unread ?? 0, "●", "accent", true],
    [flagged_links, "!", "warm", true],
  ]);
}

export interface GitPush {
  phase: "idle" | "pushing" | "succeeded" | "failed";
  message: string;
}
export interface GitCommit {
  hash: string;
  subject: string;
  author: string;
  date: string;
  timestamp: number;
  diff: GitDiff;
}
/** Files and lines a push would change. */
export interface GitDiff {
  files: number;
  insertions: number;
  deletions: number;
}
export interface Stats {
  tools: number;
  input: number;
  output: number;
  tokens_known: boolean;
  [key: string]: unknown;
}
/** A workspace's resource readings, as resources.zig's `Work`. */
export interface Work<Id = number> {
  id: Id;
  known: boolean;
  cpu: number | null;
  memory: bigint | null;
  read: bigint | null;
  written: bigint | null;
  cpu_pressure: boolean;
  gpu: number | null;
  gpu_shown: boolean;
  [key: string]: unknown;
}
export function work<Id>(fields: Partial<Work<Id>> & { id: Id }): Work<Id> {
  return {
    known: false,
    cpu: null,
    memory: null,
    read: null,
    written: null,
    cpu_pressure: false,
    gpu: null,
    gpu_shown: false,
    ...fields,
  };
}
/** The workspace's readings in a resources snapshot, or none. */
export function resourcesFor<Id>(snapshot: any, id: Id): Work<Id> {
  const found = (snapshot?.workspaces ?? []).find((w: any) => w.id === id);
  return work({ ...(found ?? {}), id });
}
export interface Endpoint {
  pane?: number;
  label?: string;
  label_pending?: boolean;
  needs_attention?: boolean;
  [key: string]: any;
}
export interface PortsSnapshot<Id = number> {
  processes_available?: boolean;
  ports_available?: boolean;
  workspaces: { id: Id; background?: number; endpoints: Endpoint[] }[];
}
function portEndpoints<Id>(ports: PortsSnapshot<Id>, id: Id): Endpoint[] {
  return (ports?.workspaces ?? []).find(w => w.id === id)?.endpoints ?? [];
}
function endpointUrl<Id>(ws: WorkspaceEntry<Id>, endpoint: Endpoint): string | null {
  return portUrl(endpoint as any, ws.remote_links, ws.link_forwards !== null);
}
/** Where the host terminal's Cmd+click on `url` goes. A remote machine's
 * loopback goes nowhere until the pointer on it reserves its port here. */
export function linkTarget<Id>(ws: WorkspaceEntry<Id>, url: string): string | null {
  return ws.link_forwards ? ws.link_forwards.opens(url) : url;
}
/** `url` as the status line shows it, with where it opens when a forward moved it. */
export function linkStatus<Id>(ws: WorkspaceEntry<Id>, url: string): string {
  const opens = linkTarget(ws, url);
  const destination = opens && opens !== url ? `${url}  →  ${opens}` : url;
  return workspaceLinks(ws).some(link => link.url === url && link.needs_attention)
    ? `${i18n.t`Stack trace in server output`} · ${destination}`
    : destination;
}
export interface ConnectionStatus {
  metrics?: string;
  compact?: string;
  diagnostic?: boolean;
  label: string;
  seconds: number | null;
  color: palette.Token;
}
/** Keep the machine name and progress on the same row, including in a narrow sidebar. */
function machineStatusLabel(status: ConnectionStatus, width: number, name: string): string {
  const metrics = status.metrics ?? (status.seconds === null ? "" : `${status.seconds}s`);
  const available = sat(width, 7);
  const nameRoom = Math.max(4, Math.min(Math.floor(width / 3), available - displayWidth(metrics)));
  const room = sat(available, Math.min(displayWidth(name), nameRoom));
  if (!metrics) return ellipsis(status.label, room);
  const label = displayWidth(status.label + " " + metrics) <= room ? status.label : (status.compact ?? status.label);
  if (displayWidth(metrics) >= room) return ellipsis(metrics, room);
  const prefix = ellipsis(label, sat(room, displayWidth(metrics) + 1));
  return [prefix, metrics].filter(Boolean).join(" ");
}
export interface WorkspaceEntry<Id = viewerRef.Workspace> {
  archived: boolean;
  collapsed: boolean;
  machine: string;
  /** The machine named on the card's name row, dimmed; empty for none. */
  tag: string;
  /** In the active section at the top of the combined layout. */
  section: boolean;
  /** A machine's header in the combined layout, with no card under it. */
  header: boolean;
  link_quality: Quality | null;
  unavailable: string;
  connecting: boolean;
  connection_status: ConnectionStatus | null;
  external: boolean;
  resources: Work;
  ports: PortsSnapshot<Id>;
  remote_links: boolean;
  /** A remote machine's forwards here, through which its loopback servers open. */
  link_forwards: Forwards | null;
  git_push: GitPush;
  git_ahead: number | null;
  git_commits: GitCommit[];
  git_diff: GitDiff;
  worktrees: worktrees.Snapshot | null;
  id: Id;
  name: string;
  cwd: string;
  active: boolean;
  agents: number;
  working: number;
  unread: number;
  attention: number;
  stats: Stats;
  /** The auto-order fade: 0 for the usual name color, 1 to 5 ever darker while stale. */
  stale_step: number;
  /** In auto-order's active group: its machine orders by activity and it is
   * neither stale nor archived, so its card sits on the active tint. */
  active_group: boolean;
  /** How far the card fades toward the background as auto-order moves it,
   * as `writeExit` takes it; null when it doesn't. */
  fade: number | null;
}
export type ArchivedWorkspace = Pick<WorkspaceEntry, "id" | "name" | "active"> & { summary?: ArchiveSummary | null };
export function workspaceEntry<Id>(
  fields: Partial<WorkspaceEntry<Id>> & { id: Id; name: string; cwd: string; active: boolean },
): WorkspaceEntry<Id> {
  return {
    archived: false,
    collapsed: false,
    machine: "",
    tag: "",
    section: false,
    header: false,
    link_quality: null,
    unavailable: "",
    connecting: false,
    connection_status: null,
    external: false,
    resources: work({ id: 0 }),
    ports: { workspaces: [] },
    remote_links: false,
    link_forwards: null,
    git_push: { phase: "idle", message: "" },
    git_ahead: null,
    git_commits: [],
    git_diff: { files: 0, insertions: 0, deletions: 0 },
    worktrees: null,
    agents: 0,
    working: 0,
    unread: 0,
    attention: 0,
    stats: { tools: 0, input: 0, output: 0, tokens_known: false },
    stale_step: 0,
    active_group: false,
    fade: null,
    ...fields,
  };
}
/** Running sums over the entries, each indexed by entry: rows and badge
 * counts before it, the group and worktree headers above it, and the
 * nearest counted agent before it and from it on; -1 for none. */
interface Index {
  rows: number[];
  group: number[];
  worktree: number[];
  counts: BadgeCounts[];
  prev: number[];
  next: number[];
}
type BadgeKind = "working" | "attention" | "unread";
type BadgeCounts = Record<BadgeKind, number>;
/** Active agents beyond one edge of the list and the nearest one to reveal. */
export interface Badge extends BadgeCounts {
  x: number;
  y: number;
  side: "above" | "below";
  nearest: number;
}
export type Reveal = "entry" | "group" | "section" | "center";
/** What an agent counts as in a badge, by the precedence `indicator` shows. */
export function badgeKind(e: Entry): BadgeKind | null {
  if (!isAgent(e.target) || e.exit !== null || e.state === "done") return null;
  if (e.state === "blocked" || e.attention === "needs_input") return "attention";
  if (e.state === "working" || (e.state === "idle" && e.paused)) return "working";
  return e.attention === "finished" ? "unread" : null;
}
/** Active agent counts an entry carries for overflow badges: one for a live
 * agent, or a folded heading's hidden active agents. */
export function badgeCounts(e: Entry): BadgeCounts | null {
  if (e.exit !== null) return null;
  if (isHeading(e.target)) {
    if (!e.group.folded) return null;
    const working = e.group.working,
      attention = e.group.attention,
      unread = e.group.unread ?? 0;
    return working > 0 || attention > 0 || unread > 0 ? { working, attention, unread } : null;
  }
  const kind = badgeKind(e);
  if (kind === null) return null;
  return {
    working: kind === "working" ? 1 : 0,
    attention: kind === "attention" ? 1 : 0,
    unread: kind === "unread" ? 1 : 0,
  };
}
export type Hit =
  | { tag: "none" }
  | { tag: "toggle" }
  | { tag: "agent_scope" }
  | { tag: "agent_new" }
  | { tag: "agent_options" }
  | { tag: "entry"; entry: number }
  | {
      tag: "agent_selection";
      action: "agent-select-menu" | "agent-select-clear";
    }
  | { tag: "link_pane"; pane: viewerRef.Pane }
  /** A badge counting agents scrolled out of sight, the nearest counted row,
   * which edge it sat past, and the scroll that centers it. */
  | { tag: "active"; offset: number; entry: number; side: Badge["side"]; column?: 0 | 1 }
  | { tag: "workspace_new" }
  | { tag: "archives" }
  | { tag: "archived_workspace"; workspace: number }
  | { tag: "workspace_scope" }
  | { tag: "workspace"; workspace: number };
const hit = <T extends Hit["tag"]>(tag: T): Hit => ({ tag }) as Hit;
/** A row renamed in place: its field drawn over the name, the notice from
 * its last try, and the name the row falls back to while the text is empty. */
export type RenameState = {
  target: RenameTarget;
  field: Dialog;
  message: string | null;
  fallback: string;
};
/** Where a row's rename field sits, in screen columns, and the line its message takes. */
export interface FieldRect {
  x: number;
  y: number;
  width: number;
  message_y: number;
}

/** The visible rows of a header being pushed out by the incoming group. */
export type HeaderPush = { incoming: Target; rows: number };

/** Two-column partition of the top-band agent list. */
export interface Columns {
  /** Indices into `entries` shown in column 0 and column 1. */
  left: number[];
  right: number[];
  /** Scroll offset in column 1 (column 0 uses `View.offset`). */
  right_offset: number;
  /** Header push state in column 1 (column 0 uses `View.header_push`). */
  right_push: HeaderPush | null;
  /** Subtle muted placeholders when a semantic column is empty. */
  left_empty?: string;
  right_empty?: string;
}

/** Render the prospective order without changing shared state or the stable
 * row geometry used by the captured gesture's hit testing. */
export class Preview {
  constructor(
    public source: number,
    public destination: number,
  ) {}
  apply<T>(entries: readonly T[]): T[] {
    const p = this;
    if (p.source >= entries.length || p.destination >= entries.length) return entries.slice();
    const out = entries.slice();
    const item = out[p.source];
    out.splice(p.source, 1);
    out.splice(p.destination, 0, item);
    return out;
  }
  /** Moves a compact workspace group (its header and children) to its previewed
   * workspace slot, keeping each machine header above its workspaces. */
  applyCompact(entries: readonly Entry[]): Entry[] {
    const groups: { machine: Entry | null; rows: Entry[] }[] = [];
    const lonely = new Map<number, Entry[]>();
    let machine: Entry | null = null;
    let pending: Entry | null = null;
    for (const e of entries) {
      if (isMachine(e.target)) {
        if (pending) {
          const list = lonely.get(groups.length) ?? [];
          list.push(pending);
          lonely.set(groups.length, list);
        }
        machine = e;
        pending = e;
      } else if (isGroup(e.target)) {
        pending = null;
        groups.push({ machine, rows: [e] });
      } else if (groups.length > 0) {
        groups[groups.length - 1].rows.push(e);
      }
    }
    if (pending) {
      const list = lonely.get(groups.length) ?? [];
      list.push(pending);
      lonely.set(groups.length, list);
    }
    if (this.source >= groups.length || this.destination >= groups.length) return entries.slice();
    const moved = this.apply(groups);
    const out: Entry[] = [];
    const runs = new Map<string, number>();
    let last_machine: string | null = null;
    const pushMachine = (m: Entry) => {
      const name = isMachine(m.target) ? m.target.machine : null;
      const run = name === null ? 0 : (runs.get(name) ?? 0);
      if (name !== null) runs.set(name, run + 1);
      const target = name !== null ? (run > 0 ? { machine: name, run } : { machine: name }) : m.target;
      out.push({ ...m, target, group: { ...m.group, gap: out.length > 0 } });
      last_machine = name;
    };
    for (let i = 0; i <= moved.length; i++) {
      for (const m of lonely.get(i) ?? []) pushMachine(m);
      if (i === moved.length) break;
      const g = moved[i];
      const name = g.machine && isMachine(g.machine.target) ? g.machine.target.machine : null;
      if (g.machine && name !== last_machine) pushMachine(g.machine);
      out.push(...g.rows);
    }
    return out;
  }
}

export class View {
  selection: {
    count: number;
    hidden: number;
    visual: boolean;
    toggle: string;
    menu: string;
    range: string;
    all: string;
  } | null = null;
  search: Search | null = null;
  /** Header scope: "all" or the workspace whose agents are listed. */
  scope_label = "";
  /** The current shortcut for the New agent picker, including its prefix. */
  new_shortcut: string | null = null;
  workspace_scope = "";
  corgi_badge: corgiBadge.Mode = "none";
  supports_kitty_graphics = false;
  show_brand_icons = true;
  /** The host's cell in pixels, for images placed by the pixel. */
  cell: Cell | null = null;
  /** The frame's pictures, where the host shows Kitty images. */
  pictures: hostImages.FrameImages | null = null;
  /** Places a brand mark `tabIcons.cols` wide at a cell, for archived
   * programs and compact agent rows. Without it, they show no mark. */
  brand_marks: ((brand: Brand, col: number, row: number) => void) | null = null;
  /** Places reception bars as an image `signalBars.cells` wide; without it they're blocks. */
  signal_marks: ((quality: Quality, col: number, row: number) => void) | null = null;
  /** Asks for a frame by `at_ms`, in `Date.now()` time, for what moves with time alone. */
  animate: ((at_ms: number) => void) | null = null;
  cols = 0;
  rows = 0;
  /** The terminal's rows; on top, `rows` are the band's. */
  screen = 0;
  width = 0;
  count = 0;
  offset = 0;
  private header_push: HeaderPush | null = null;
  capacity = 1;
  /** When set, rows are measured per entry: group headers take one row. */
  entries: Entry[] = [];
  /** Rows before each entry and the group and worktree headers above it. */
  private index: Index = View.index([]);
  dragged: number | null = null;
  /** The agent entry under the pointer. */
  hovered: number | null = null;
  /** The workspace under the pointer, by its index in the whole list. */
  workspace_hover: number | null = null;
  dragged_workspace: number | null = null;
  workspace_count = 0;
  workspace_machines: string[] = [];
  workspace_collapsed: boolean[] = [];
  /** Rows on top that form the active section, under its heading; null for no section. */
  workspace_section: number | null = null;
  machine_hover: number | null = null;
  workspace_offset = 0;
  archived_count = 0;
  archived_expanded = false;
  archived_offset = 0;
  archived_focused = false;
  resources: { enabled: boolean } = { enabled: true };
  /** Whether the host has GPUs: rows keep a GPU reading's place, used or not. */
  gpus = false;
  resource_hover: viewerRef.Workspace | null = null;
  /** Decorative corgis only; contextual compaction keeps its animation. */
  corgi_intensity = 50;
  /** The workspace section's background tint, 0 (off) to 100. */
  workspace_tint = 0;
  /** What the active workspaces' band adds to the section tint, 0 (off) to 100. */
  workspace_active_tint = 0;
  /** The agents header row as last dragged; null splits the sidebar in half. */
  split: number | null = null;
  /** One tree of workspaces and their agents under the title, without the
   * workspace list or a split to drag. */
  compact = false;
  /** A lit checkout: its rows keep their colors while the rest of the list dims. */
  spotlight: Spotlight | null = null;
  /** A folded sidebar's one list, drawn over the panes from top to bottom.
   * Panes and tabs keep their folded places. */
  drawer: Section | null = null;
  /** The list with the keyboard, boxed as the focused pane is. */
  focus: Section | null = null;
  /** The lists' own view, from `lists()`. */
  inner = false;
  /** Columns the review panel takes at the right edge. */
  panel = 0;
  /** The row being renamed in place, if any. */
  rename: RenameState | null = null;
  band: Band | null = null;
  part: Section | null = null;
  /** Preserved when `column()` clears `band` so top-band focus boxes keep the band rule as bottom edge. */
  private in_band = false;
  /** True inside a per-column subview produced by `colView`. */
  private in_column = false;
  /** True on column 1 when it continues a workspace group started in column 0 (flat split). */
  private col_grouped = false;
  /** True on column 0 when its trailing workspace group continues into column 1 (flat split). */
  private col_continues = false;
  /** Two-column partition of the agent list when shown in a wide top band. */
  columns: Columns | null = null;

  clone(): View {
    return Object.assign(Object.create(View.prototype), this) as View;
  }
  /** Whether this is the whole sidebar's view, whose lists sit `lists_x` in. */
  framed(): boolean {
    return !this.inner && this.width > 0;
  }
  /** The lists' view: `lists_x` columns in and as many narrower, in the
   * lists' own columns. Its border is still the sidebar's. */
  lists(): View {
    if (!this.framed()) return this;
    const v = this.clone();
    v.width -= lists_x;
    v.inner = true;
    return v;
  }
  /** The whole sidebar's width, from the lists' view too. */
  sidebarWidth(): number {
    return this.inner ? this.width + lists_x : this.width;
  }
  single(): Section | null {
    return this.drawer ?? this.part;
  }
  /** A top sidebar in Dual View has a separate column for each list. */
  private get splitBand(): boolean {
    return this.band !== null && !this.compact;
  }
  /** Divider column inside the agents `lists()` view: col 0 is [0, split), col 1 is [split, width). */
  columnSplit(): number {
    return Math.floor(this.width / 2);
  }
  /** Whether the top band splits its agent list into two columns. */
  hasColumns(): boolean {
    return this.band !== null && this.columns !== null;
  }
  /** Single-column view for column `col` inside `lists()`. */
  colView(col: 0 | 1): View {
    const cols = this.columns;
    if (!cols) return this;
    const split = this.columnSplit();
    const indices = col === 0 ? cols.left : cols.right;
    const subset = indices.map((entryIdx, pos) => {
      const e = this.entries[entryIdx];
      // A heading starting a column needs no blank separator row above it.
      return pos === 0 && e.group.gap ? { ...e, group: { ...e.group, gap: false } } : e;
    });
    const v = this.clone();
    v.columns = null;
    v.in_column = true;
    const first_right = cols.right.length > 0 ? this.entries[cols.right[0]] : null;
    const continues =
      first_right !== null &&
      !isGroup(first_right.target) &&
      !isMachine(first_right.target) &&
      cols.left.some(idx => isGroup(this.entries[idx].target));
    v.col_grouped = col === 1 && continues;
    v.col_continues = col === 0 && continues;
    v.width = col === 0 ? split : this.width - split;
    v.offset = col === 0 ? this.offset : cols.right_offset;
    v.header_push = col === 0 ? this.header_push : cols.right_push;
    v.hovered = this.hovered !== null ? (i => (i >= 0 ? i : null))(indices.indexOf(this.hovered)) : null;
    v.dragged = this.dragged !== null ? (i => (i >= 0 ? i : null))(indices.indexOf(this.dragged)) : null;
    if (this.compact && this.dragged_workspace !== null) {
      let seen = 0;
      let target_entry = -1;
      for (let i = 0; i < this.entries.length; i++)
        if (isGroup(this.entries[i].target) && seen++ === this.dragged_workspace) {
          target_entry = i;
          break;
        }
      let local_group = 0;
      let found = -1;
      for (const idx of indices) {
        if (isGroup(this.entries[idx].target)) {
          if (idx === target_entry) {
            found = local_group;
            break;
          }
          local_group++;
        }
      }
      v.dragged_workspace = found >= 0 ? found : null;
    }
    return v.withEntries(subset, v.header_push);
  }
  /** Which column of the agent list `(x, y)` sits over, in screen coordinates. */
  agentColumnAt(x: number): 0 | 1 {
    if (!this.columns) return 0;
    const agents = this.agents().lists();
    const lx = x - this.agentsX() - (this.agents().framed() ? lists_x : 0);
    return lx >= agents.columnSplit() ? 1 : 0;
  }
  /** Single-column view for column `col` of the agent list, from an outer View. */
  agentColumnView(col: 0 | 1): View {
    const agents = this.agents().lists();
    return agents.columns ? agents.colView(col) : agents;
  }
  /** Column index holding full-list entry `index`. */
  entryColumn(index: number): 0 | 1 {
    return this.columns && this.columns.right.includes(index) ? 1 : 0;
  }
  /** Reveal an entry within its assigned column. */
  revealInColumn(index: number, mode: Reveal = "entry", side?: Badge["side"]): { column: 0 | 1; offset: number } {
    const show = (view: View, pos: number) => {
      switch (mode) {
        case "center":
          return view.center(pos, side);
        case "group":
          return view.revealGroup(pos);
        case "section":
          return view.revealSection(pos);
        case "entry":
          return view.reveal(pos);
      }
    };
    const cols = this.columns;
    if (!cols) return { column: 0, offset: show(this, index) };
    const left_pos = cols.left.indexOf(index);
    if (left_pos >= 0) return { column: 0, offset: show(this.agentColumnView(0), left_pos) };
    const right_pos = cols.right.indexOf(index);
    if (right_pos >= 0) return { column: 1, offset: show(this.agentColumnView(1), right_pos) };
    return { column: 0, offset: this.offset };
  }
  /** Whether full-list entry `index` is already visible without scrolling its column. */
  entryVisible(index: number): boolean {
    const shown = this.revealInColumn(index);
    return shown.offset === (shown.column === 1 && this.columns ? this.columns.right_offset : this.offset);
  }
  withColumns(columns: Columns | null): View {
    const result = this.clone();
    if (!columns || !this.band) {
      result.columns = null;
      return result;
    }
    result.columns = { ...columns };
    // Clamp per-column scroll offsets and header pushes against each column's own entries.
    const left = result.agentColumnView(0);
    const right = result.agentColumnView(1);
    result.offset = left.offset;
    result.header_push = left.header_push;
    result.columns.right_offset = right.offset;
    result.columns.right_push = right.header_push;
    return result;
  }
  agents(): View {
    if (!this.splitBand) return this;
    const v = this.column();
    v.part = "agents";
    v.inner = false;
    v.width = this.cols - this.sidebarWidth();
    return v;
  }
  column(): View {
    if (!this.band) return this;
    const v = this.clone();
    v.band = null;
    return v;
  }
  agentsX(): number {
    return this.splitBand ? this.width : 0;
  }
  sectionAt(x: number, y: number): Section {
    if (this.band) return this.compact || x >= this.width ? "agents" : "workspaces";
    return y < this.middle() ? "workspaces" : "agents";
  }
  contains(x: number, y: number): boolean {
    if (this.band) return y >= 0 && y < this.band.rows && x >= 0 && x < this.cols;
    return this.width > 0 && x >= 0 && x < this.width;
  }
  grip(x: number, y: number): Grip | null {
    if (!this.contains(x, y)) return null;
    if (this.band && y === this.band.rows - 1) return "height";
    if (x === this.width - 1 && (!this.band || this.splitBand)) return "width";
    return this.splitHandle(x, y) ? "split" : null;
  }
  beside(): number {
    return this.band ? 0 : this.width;
  }
  tabY(): number {
    return this.band ? this.band.rows : 0;
  }
  static bandFor(cols: number, rows: number, open: boolean, preferred: number | null): number {
    const most = rows - band_pane_rows;
    if (!open || cols < 64 || most < band_min) return 0;
    return clamp(preferred ?? Math.min(band_default, Math.floor(rows / 4)), band_min, most);
  }
  middle(): number {
    // A drawer's list runs from its box's top edge to the bottom one. On
    // top, the band's rule closes the workspace list as the split rule does.
    if (this.single() === "workspaces") return this.drawer === null ? this.rows + 1 : this.rows;
    if (this.single() === "agents") return 1;
    // The title, then the rule over the tree.
    if (this.compact) return 2;
    const split = this.split === null ? Math.floor(sat(this.rows, 1) / 2) : View.splitFor(this.rows, this.split);
    // Even at the lowest split, leave room for an agent above the selection footer.
    return this.selection ? Math.min(split, sat(this.rows, 7)) : split;
  }
  /** Keeps one workspace above the divider and an agent below it. */
  static splitFor(rows: number, preferred: number): number {
    return clamp(preferred, 6, Math.max(6, sat(rows, 5)));
  }
  /** The rule between workspaces and agents drags the split. */
  splitHandle(x: number, y: number): boolean {
    if (this.part !== null) return false;
    if (this.framed()) return this.lists().splitHandle(x - lists_x, y);
    return this.width > 0 && !this.compact && x < this.width - 1 && y === this.middle() - 1;
  }
  workspaceHeader(index: number, offset = this.workspace_offset): boolean {
    return (
      !!this.workspace_machines[index] &&
      (index === offset || this.workspace_machines[index] !== this.workspace_machines[index - 1])
    );
  }
  /** Whether the active section's heading takes the line above row `index`:
   * above the first section row shown, or the first row while the section
   * is empty, unless it would leave no room for the first card under it. */
  workspaceHeading(index: number, offset = this.workspace_offset): boolean {
    const section = this.workspace_section;
    return section !== null && index === offset && (offset < section || offset === 0) && this.headingRoom(offset);
  }
  /** Whether the first card from row `offset` still fits below the heading. */
  private headingRoom(offset: number): boolean {
    // The list's first line, then the heading's.
    let y = 3;
    for (let i = offset; i < this.workspace_count; i++) {
      if (this.workspaceHeader(i, offset)) y++;
      if (!this.workspace_collapsed[i]) return y + 1 < this.workspaceEnd();
    }
    return true;
  }
  /** Lines above row `index`'s card: the section heading, then its machine header. */
  private workspaceLead(index: number, offset = this.workspace_offset): number {
    return (this.workspaceHeading(index, offset) ? 1 : 0) + (this.workspaceHeader(index, offset) ? 1 : 0);
  }
  /** Name row, after any heading and machine header; all workspace hit regions share this geometry. */
  workspaceY(index: number): number {
    let y = 2;
    for (let i = this.workspace_offset; i <= index; i++) {
      y += this.workspaceLead(i);
      if (i === index) return y;
      y += this.workspace_collapsed[i] ? 0 : this.workspaceRows();
    }
    return y;
  }
  workspaceAt(y: number, row: number): number | null {
    if (y >= this.workspaceEnd()) return null;
    for (
      let i = this.workspace_offset;
      i < Math.min(this.workspace_count, this.workspace_offset + this.workspaceCapacity());
      i++
    )
      if (!this.workspace_collapsed[i] && y === this.workspaceY(i) + row) return i;
    return null;
  }
  /** Whether row `y` is in the workspace section, above the rule or the
   * workspaces drawer's whole list. */
  workspaceSection(y: number): boolean {
    if (this.drawer === "agents") return false;
    return this.drawer === "workspaces" || y <= this.middle() - 2;
  }
  /** How the workspace section draws: on the tint, or the panel's own
   * background while the tint is off. */
  sectionStyle(): workspaceTint.AreaLook {
    return workspaceTint.look(this.workspace_tint, this.workspace_active_tint).section;
  }
  /** How the active workspaces draw on their band; null while it's off. */
  activeStyle(): workspaceTint.AreaLook | null {
    return workspaceTint.look(this.workspace_tint, this.workspace_active_tint).active;
  }
  /** Name and status rows, plus the resource row unless readings are off. */
  workspaceRows(): number {
    return this.resources.enabled ? 3 : 2;
  }
  /** Whether row `y` of the right border edges the focused list's box. The
   * rule between the lists edges both, as a divider does two panes. */
  outlines(y: number): boolean {
    const focus = this.focused();
    if (focus === null) return false;
    return focus === "workspaces" ? y >= 1 && y < this.middle() : y >= this.middle() - 1;
  }
  private focused(): Section | null {
    return this.part === null || this.focus === this.part ? this.focus : null;
  }
  /** The focused list's box: its top and bottom rows. On top, the band's
   * rule is its bottom edge. */
  box(): { top: number; bottom: number } | null {
    const focus = this.focused();
    if (focus === null || this.width === 0) return null;
    return focus === "workspaces"
      ? { top: 1, bottom: this.middle() - 1 }
      : { top: this.middle() - 1, bottom: this.in_band || this.part !== null ? this.rows : this.rows - 1 };
  }
  /** The rule row below the workspace list. */
  workspaceEnd(): number {
    return this.archivedHeader() ?? sat(this.middle(), 1);
  }
  archivedCapacity(): number {
    if (!this.archived_count || !this.archived_expanded) return 0;
    const room = sat(this.middle(), 3);
    return Math.min(this.archived_count, Math.floor(room / 3), Math.max(1, Math.floor(room / 6)));
  }
  archivedHeader(): number | null {
    return this.archived_count && this.single() !== "agents" && !this.compact
      ? Math.max(1, this.middle() - 2 - this.archivedCapacity() * 3)
      : null;
  }
  withArchives(count: number, expanded: boolean, offset: number, focused = false): View {
    const result = this.clone();
    result.archived_count = count;
    result.archived_expanded = expanded;
    result.archived_offset = Math.min(offset, sat(count, result.archivedCapacity()));
    result.archived_focused = focused;
    return result;
  }
  /** Name and status rows end above the rule; only a trailing resource row
   * may give way to it. */
  workspaceCapacity(offset = this.workspace_offset): number {
    if (this.workspaceLines()) {
      let n = 0,
        y = 2;
      for (let i = offset; i < this.workspace_count; i++) {
        y += this.workspaceLead(i, offset);
        if (this.workspace_collapsed[i] ? y > this.workspaceEnd() : y + 1 >= this.workspaceEnd()) break;
        n++;
        y += this.workspace_collapsed[i] ? 0 : this.workspaceRows();
      }
      return n;
    }
    return Math.max(
      this.archived_count ? 0 : 1,
      Math.floor((sat(this.workspaceEnd(), 2) + (this.workspaceRows() - 2)) / this.workspaceRows()),
    );
  }
  /** Whether rows take lines of their own above them, so the list is measured row by row. */
  private workspaceLines(): boolean {
    return this.workspace_section !== null || this.workspace_machines.some(Boolean);
  }
  workspaceMaxOffset(): number {
    if (!this.workspaceLines()) return sat(this.workspace_count, this.workspaceCapacity());
    let offset = sat(this.workspace_count, 1);
    while (offset > 0 && this.workspace_count - offset + 1 <= this.workspaceCapacity(offset - 1)) offset--;
    return offset;
  }
  workspaceReveal(index: number): number {
    let offset = Math.min(this.workspace_offset, index);
    while (offset < index && index >= offset + this.workspaceCapacity(offset)) offset++;
    return Math.min(offset, this.workspaceMaxOffset());
  }
  /** The workspace list's scrollbar thumb, like the agent list's. */
  workspaceThumb(): { start: number; len: number } | null {
    const track = sat(this.workspaceEnd(), 2);
    const last = this.workspaceMaxOffset();
    if (last === 0 || track < 2) return null;
    const len = clamp(Math.floor((track * this.workspaceCapacity()) / this.workspace_count), 1, track - 1);
    return { start: Math.round(((track - len) * this.workspace_offset) / last), len };
  }
  withWorkspaces(
    count: number,
    offset: number,
    machines: string[] = [],
    collapsed: boolean[] = [],
    section: number | null = null,
  ): View {
    const result = this.clone();
    result.workspace_count = count;
    result.workspace_machines = machines;
    result.workspace_collapsed = collapsed;
    result.workspace_section = section;
    result.workspace_offset = Math.max(0, Math.min(offset, result.workspaceMaxOffset()));
    return result;
  }
  /** `withWorkspaces` for `rows` as listed: in the combined layout, a
   * machine's header row takes its header line alone, and the rows in the
   * active section open the list under its heading. */
  withWorkspaceRows(rows: WorkspaceEntry[], offset: number): View {
    return this.withWorkspaces(
      rows.length,
      offset,
      rows.map(row => row.machine),
      rows.map(row => row.collapsed || row.header),
      rows.some(row => row.header) ? rows.filter(row => row.section).length : null,
    );
  }
  static widthFor(cols: number, open: boolean, rows = 13, searching = false): number {
    return rows >= 13 && ((open && cols >= 64) || (searching && cols >= 40)) ? Math.min(28, cols - 20) : 0;
  }
  static fitWidth(cols: number, width: number, preferred: number): number {
    return width > 0 ? clamp(preferred, 20, cols - 20) : width;
  }
  static paneArea(cols: number, rows: number, width: number, panel: number, drawer: Section | null, band = 0): Rect {
    if (band > 0) return new Rect(0, band + 1, sat(cols, panel), sat(rows, band + 1));
    const x = drawer !== null ? 0 : width;
    return new Rect(x, 1, sat(cols - x, panel), sat(rows, 1));
  }
  static init(
    cols: number,
    rows: number,
    open: boolean,
    offset: number,
    count: number,
    split: number | null = null,
    band = 0,
    compact = false,
  ): View {
    const v = new View();
    v.cols = cols;
    v.rows = rows;
    v.screen = rows;
    v.split = split;
    v.compact = compact;
    if (compact) v.scope_label = i18n.t`Unified`;
    v.width = View.widthFor(cols, open, rows);
    if (band > 0 && v.width > 0) {
      v.band = { rows: band };
      v.in_band = true;
      v.rows = band - 1;
      if (compact) v.width = cols;
      else v.part = "workspaces";
    }
    v.count = count;
    v.capacity = 1;
    v.offset = 0;
    v.capacity = Math.max(1, Math.floor(v.listRows() / v.agentRows()));
    // Focus and search change the list's end, so `withEntries` clamps the rest.
    v.offset = Math.min(offset, sat(count, 1));
    return v;
  }
  /** The list runs to the bottom row unless the search hint or a box's
   * edge takes it; a drawer is always boxed. */
  listEnd(): number {
    if (this.splitBand) return this.agents().listEnd();
    const boxed = this.drawer !== null || this.box()?.bottom === this.rows - 1;
    if (this.selection && !this.search && this.single() !== "workspaces") return sat(this.rows, 3);
    return this.search !== null || boxed ? sat(this.rows, 1) : this.rows;
  }
  listRows(): number {
    if (this.splitBand) return this.agents().listRows();
    return sat(this.listEnd(), this.middle() + 2);
  }
  /** Rows end here for drawing: above the bottom badge while it shows. */
  drawEnd(below: Badge | null): number {
    return below !== null ? Math.min(sat(this.rows, 1), this.listEnd()) : this.listEnd();
  }
  /** The row below entry `index` from the current scroll at `offset`. */
  private entryEnd(offset: number, index: number): number {
    return this.entryTop(offset, index + 1);
  }
  private entryTop(offset: number, index: number): number {
    return this.middle() + 2 + this.leadingRows(offset) + this.rowsBefore(index) - this.rowsBefore(offset);
  }
  /** Entries drawn from `offset`: those that fit, then any cut off at `drawEnd`. */
  shown(end: number): number {
    if (this.entries.length === 0) return Math.min(this.count - this.offset, this.capacity);
    let n = 0;
    while (this.offset + n < this.count && (n < this.capacity || this.entryEnd(this.offset, this.offset + n - 1) < end))
      n += 1;
    return n;
  }
  /** The badge counting agents scrolled out of sight `above` the list or
   * `below` it, on the blank row under the header or the bottom row. */
  badge(side: "above" | "below"): Badge | null {
    if (this.width === 0 || this.entries.length === 0 || this.search !== null || this.single() === "workspaces")
      return null;
    const { counts, prev, next } = this.index;
    // Rows end above the selection footer or bottom badge.
    const y = Math.min(this.listEnd(), sat(this.rows, 1));
    let found: BadgeCounts;
    let nearest: number;
    if (side === "above") {
      nearest = prev[this.offset];
      if (nearest < 0) return null;
      found = counts[this.offset];
    } else {
      // It shows for an agent past the list's end, then also counts one it covers.
      if (next[Math.min(this.offset + this.capacity, this.count)] < 0) return null;
      let covered = this.offset;
      while (covered < this.count && this.entryEnd(this.offset, covered) <= y) covered += 1;
      const total = counts[this.count];
      found = {
        working: total.working - counts[covered].working,
        attention: total.attention - counts[covered].attention,
        unread: total.unread - counts[covered].unread,
      };
      nearest = next[covered];
    }
    const badge: Badge = {
      x: 0,
      y: side === "above" ? this.middle() + 1 : this.rows - 1,
      side,
      ...found,
      nearest,
    };
    badge.x = Math.floor(sat(this.width - 1, displayWidth(View.badgeText(badge))) / 2);
    return badge;
  }
  /** A badge's text, its counts styled as `count` writes them. */
  static badgeText(b: Badge, count = (n: number, glyph: string, _warm: boolean) => `${n} ${glyph}`): string {
    const parts: [number, string, boolean][] = [
      [b.working, "▶", false],
      [b.attention, "●", true],
      [b.unread, "●", false],
    ];
    const counts = parts.filter(([n]) => n > 0).map(([n, glyph, warm]) => count(n, glyph, warm));
    return ` ${counts.join(" ")} ${b.side === "above" ? "↑" : "↓"} `;
  }
  drawBadges(w: Writer): void {
    if (this.columns !== null) {
      const split = this.columnSplit();
      this.colView(0).drawBadges(w);
      w.withColumns(split, () => this.colView(1).drawBadges(w));
      return;
    }
    for (const side of ["above", "below"] as const) {
      const b = this.badge(side);
      if (b === null) continue;
      const text = View.badgeText(b, (n, glyph, warm) => `${n} ${warm ? button_warm : button_glyph}${glyph}${button}`);
      w.write(`${w.cup(b.y + 1, b.x + 1)}${button}${text}\x1b[0m`);
    }
  }
  /** An agent's name line, then its activity line unless compact. */
  static agentHeight(compact: boolean): number {
    return compact ? 1 : 2;
  }
  static height(e: Entry): number {
    const content = isHeading(e.target)
      ? (e.compact && isGroup(e.target) ? 2 : 1) + Number(e.group.gap === true)
      : View.agentHeight(e.compact);
    return (
      content +
      (e.worktree?.ghost ? Number(isHeading(e.target) && "worktree" in e.target) + Number(e.worktree.end === true) : 0)
    );
  }
  private static pinnedHeight(e: Entry): number {
    return e.compact && isGroup(e.target) ? 2 : 1;
  }
  /** The headers of the groups the entry at `from` belongs to, which stay
   * pinned above it: its workspace's in the grouped list, then its
   * worktree's. Ghost groups scroll with the list. Single-line headers
   * give up rows near the end so the last entries fill it. */
  pinned(from: number): number[] {
    const first = this.entries[from];
    if (!first || isOuter(first.target)) return [];
    const index = this.index;
    const out: number[] = [];
    if (index.group[from] >= 0) out.push(index.group[from]);
    const checkout = first.worktree;
    if (
      checkout &&
      !checkout.ghost &&
      !(isHeading(first.target) && "worktree" in first.target) &&
      !isSubhead(first.target) &&
      index.worktree[from] >= 0
    )
      out.push(index.worktree[from]);
    // In a short top band, the footer and pinned workspace can otherwise hide the cursor.
    if (this.selection) {
      let used = out.reduce((n, i) => n + View.pinnedHeight(this.entries[i]), 0);
      while (out.length && used + View.height(first) > this.listRows())
        used -= View.pinnedHeight(this.entries[out.shift()!]);
    }
    if (this.entries[index.group[from]]?.compact) return out;
    const room = this.listRows() - (this.rowsBefore(this.entries.length) - this.rowsBefore(from));
    if (room >= 0) {
      let total = out.reduce((n, i) => n + View.pinnedHeight(this.entries[i]), 0);
      while (out.length > 0 && total > room) total -= View.pinnedHeight(this.entries[out.shift()!]);
    }
    return out;
  }
  /** Terminal rows occupied by the pinned headers above `from`. */
  private pinnedRows(from: number): number {
    return this.pinned(from).reduce((n, i) => n + View.pinnedHeight(this.entries[i]), 0);
  }
  private leadingRows(from: number): number {
    return from === this.offset && this.header_push ? this.header_push.rows : this.pinnedRows(from);
  }
  private outgoing(from: number): number[] {
    const group = this.index.group[from];
    const next = this.entries[from];
    const header = this.entries[group];
    if (!next || !isOuter(next.target) || !header?.compact || !isGroup(header.target)) return [];
    return group === from - 1 ? [group] : this.pinned(from - 1);
  }
  private pushRows(from: number): number {
    const headers = this.outgoing(from);
    const rows = headers.reduce((n, i) => n + View.pinnedHeight(this.entries[i]), 0);
    // With adjacent workspace headers, the first step already moves the first header up.
    return rows - Number(headers[0] === from - 1);
  }
  private pinnedSlots(): { index: number; y: number; height: number }[] {
    const headers = this.header_push ? this.outgoing(this.offset) : this.pinned(this.offset);
    let end = this.entryTop(this.offset, this.offset);
    const slots = [];
    for (const index of headers.reverse()) {
      const height = View.pinnedHeight(this.entries[index]);
      end -= height;
      if (end + height > this.middle() + 2) slots.push({ index, y: end, height });
    }
    return slots.reverse();
  }
  /** Wheel steps include the rows where a new group pushes out the previous header. */
  scrollBy(delta: number): { offset: number; push: HeaderPush | null } {
    const last = this.maxOffset();
    if (!this.compact || this.entries.length === 0) return { offset: clamp(this.offset + delta, 0, last), push: null };
    let { offset } = this;
    let rows = this.header_push?.rows ?? 0;
    for (let remaining = Math.abs(delta); remaining > 0; remaining--) {
      if (delta > 0) {
        if (rows > 0) rows--;
        else if (offset < last) rows = this.pushRows(++offset);
        else break;
      } else if (rows < this.pushRows(offset)) rows++;
      else if (offset > 0) {
        offset--;
        rows = 0;
      } else break;
    }
    return { offset, push: rows ? { incoming: this.entries[offset].target, rows } : null };
  }
  /** Entries that fit in the list starting at `from`, below its pinned headers. */
  fits(from: number): number {
    if (this.splitBand) return this.agents().fits(from);
    let used = this.leadingRows(from);
    let n = 0;
    for (const e of this.entries.slice(Math.min(from, this.entries.length))) {
      used += View.height(e);
      if (used > this.listRows()) break;
      n += 1;
    }
    return Math.max(1, n);
  }
  maxOffset(): number {
    if (this.splitBand) return this.agents().maxOffset();
    if (this.entries.length === 0) return sat(this.count, this.capacity);
    let used = 0;
    let start = this.entries.length;
    while (start > 0) {
      used += View.height(this.entries[start - 1]);
      if (used + this.pinnedRows(start - 1) > this.listRows()) break;
      start -= 1;
    }
    return start;
  }
  agentRows(): number {
    return View.agentHeight(this.compact);
  }
  rowsBefore(index: number): number {
    if (this.entries.length === 0) return index * this.agentRows();
    return this.index.rows[clamp(index, 0, this.entries.length)];
  }
  private static index(entries: Entry[]): Index {
    const rows = [0],
      group: number[] = [],
      worktree: number[] = [],
      counts: BadgeCounts[] = [{ working: 0, attention: 0, unread: 0 }],
      prev: number[] = [],
      next: number[] = [];
    let header = -1,
      checkouts = new Map<string, number>(),
      last = -1;
    entries.forEach((e, i) => {
      rows.push(rows[i] + View.height(e));
      group.push(header);
      worktree.push(e.worktree ? (checkouts.get(e.worktree.path) ?? -1) : -1);
      prev.push(last);
      const add = badgeCounts(e);
      counts.push(
        add === null
          ? counts[i]
          : {
              working: counts[i].working + add.working,
              attention: counts[i].attention + add.attention,
              unread: counts[i].unread + add.unread,
            },
      );
      if (add !== null) {
        while (next.length <= i) next.push(i);
        last = i;
      }
      if (isOuter(e.target)) {
        header = i;
        checkouts = new Map();
      } else if (isHeading(e.target) && "worktree" in e.target) checkouts.set(e.target.worktree, i);
      else if (isSubhead(e.target) && e.target.checkout !== null) checkouts.set(e.target.checkout, i);
    });
    prev.push(last);
    while (next.length <= entries.length) next.push(-1);
    return { rows, group, worktree, counts, prev, next };
  }
  /** The scrollbar thumb's rows within the list, drawn over the border;
   * null while every entry fits. */
  thumb(): { start: number; len: number } | null {
    const track = this.listRows();
    const total = this.rowsBefore(this.count);
    if (total <= track || track < 2) return null;
    const len = clamp(Math.floor((track * track + Math.floor(total / 2)) / total), 1, track - 1);
    const last = Math.max(1, this.rowsBefore(this.maxOffset()));
    const start = Math.floor(((track - len) * this.rowsBefore(this.offset) + Math.floor(last / 2)) / last);
    return { start: Math.min(start, track - len), len };
  }
  withEntries(entries: Entry[], push = this.header_push): View {
    const result = this.clone();
    result.entries = entries;
    result.index = View.index(entries);
    result.count = entries.length;
    result.offset = Math.min(this.offset, result.maxOffset());
    const incoming = entries[result.offset]?.target;
    const rows = push && sameTarget(push.incoming, incoming) ? Math.min(push.rows, result.pushRows(result.offset)) : 0;
    result.header_push = rows && push ? { incoming: push.incoming, rows } : null;
    result.capacity = result.fits(result.offset);
    return result;
  }
  /** The scroll that shows group `index` as it unfolds: as much of it as
   * fits, but never past its header on top. */
  revealGroup(index: number): number {
    return Math.min(this.reveal(Math.max(index, groupEnd(this.entries, index) - 1)), index);
  }
  /** The scroll that shows a section as it opens: all of it when it fits;
   * otherwise as little as shows its first agent, its header above it. */
  revealSection(index: number): number {
    const end = groupEnd(this.entries, index);
    if (this.rowsBefore(end) - this.rowsBefore(index) <= this.listRows()) return this.revealGroup(index);
    let first = index + 1;
    while (first < end && !isAgent(this.entries[first].target)) first += 1;
    return Math.min(this.reveal(Math.min(first, end - 1)), index);
  }
  /** The smallest scroll change that shows entry `index`. */
  reveal(index: number): number {
    if (this.splitBand) return this.agents().reveal(index);
    if (index < this.offset) return index;
    let offset = this.offset;
    while (offset < index && index >= offset + (this.entries.length > 0 ? this.fits(offset) : this.capacity))
      offset += 1;
    return offset;
  }
  /** Center an offscreen agent, or as many agents counted by a badge as fit together
   * with the nearest. Only offsets within one screen of the target can win. */
  private center(index: number, side?: Badge["side"]): number {
    if (this.splitBand) return this.agents().center(index, side);
    // A visible name is enough, even if the activity line is clipped.
    if (!side && index >= this.offset && this.entryTop(this.offset, index) < this.drawEnd(this.badge("below")))
      return this.offset;
    const { prev, next } = this.index;
    const height = this.listRows();
    const last_active = prev[this.count];
    let first = index,
      last = index;
    let best = Math.min(index, this.maxOffset()),
      best_top = -1,
      distance = Infinity;
    for (let from = best; from >= 0; from--) {
      if (this.rowsBefore(from) + height < this.rowsBefore(index + 1)) break;
      const top = this.rowsBefore(from) - this.leadingRows(from);
      let bottom = top + height;
      // A remaining down badge takes the last row unless the focus box already did.
      if (this.listEnd() === this.rows && this.rowsBefore(last_active + 1) > bottom) bottom--;
      if (this.rowsBefore(last + 1) > bottom) continue;

      if (side === "above" && next[from] >= 0 && next[from] < first) {
        first = next[from];
        distance = Infinity;
      }
      if (side === "below") {
        while (next[last + 1] >= 0 && this.rowsBefore(next[last + 1] + 1) <= bottom) {
          last = next[last + 1];
          distance = Infinity;
        }
      }
      const above = this.rowsBefore(first) - top,
        below = bottom - this.rowsBefore(last + 1),
        diff = Math.abs(above - below);
      if (
        diff < distance ||
        (diff === distance && top === best_top && this.leadingRows(from) < this.leadingRows(best))
      ) {
        best = from;
        best_top = top;
        distance = diff;
      }
    }
    return best;
  }
  withWidth(preferred: number): View {
    const result = this.clone();
    if (!this.band || this.splitBand) result.width = View.fitWidth(this.cols, result.width, preferred);
    return result;
  }
  withSearch(search: Search | null): View {
    const result = this.clone();
    result.search = search;
    // Search opens the same sidebar on compact terminals too, while
    // preserving at least twenty columns for the terminal pane.
    const width = View.widthFor(this.cols, false, this.rows, search !== null);
    if (width > 0 && !this.band) result.width = width;
    return result;
  }
  searchOffset(): number {
    if (this.splitBand) return this.agents().searchOffset();
    const search = this.search;
    if (!search) return 0;
    return sat(search.cursor, sat(this.width, 5));
  }
  searchCursor(w: Writer): void {
    if (this.splitBand) return w.withColumns(this.width, () => this.agents().searchCursor(w));
    const search = this.search;
    if (!search) return;
    if (this.width === 0) return;
    const x = lists_x + 4 + search.cursor - this.lists().searchOffset();
    w.write(`\x1b[0m${w.cup(this.middle() + 2, x)}\x1b[?25h`);
  }
  withPanel(width: number): View {
    const result = this.clone();
    result.panel = width;
    return result;
  }
  withRename(state: RenameState | null): View {
    const result = this.clone();
    result.rename = state;
    return result;
  }
  /** The rename open on `target`'s row, or null. */
  private renaming(target: RenameTarget): RenameState | null {
    return this.rename !== null && this.rename.target === target ? this.rename : null;
  }
  /** The columns `target`'s rename field takes on its name line, from the
   * name's start, and the line below it for a message, or the one above
   * when the row is the last visible line of its list. The field hugs the
   * name, or the text typed into it, rather than filling the room before
   * the row's right side. Null while the row is not on screen. */
  fieldRect(target: RenameTarget, workspaces: WorkspaceEntry[]): FieldRect | null {
    if (this.splitBand && !viewerRef.isWorkspace(target)) {
      const rect = this.agents().fieldRect(target, workspaces);
      return rect && { ...rect, x: rect.x + this.width };
    }
    if (this.framed()) {
      const rect = this.lists().fieldRect(target, workspaces);
      return rect && { ...rect, x: rect.x + lists_x };
    }
    const v = this;
    if (v.width === 0) return null;
    if (viewerRef.isWorkspace(target)) {
      if (v.single() === "agents" || v.compact) return null;
      const index = workspaces.findIndex(ws => ws.id === target);
      if (index < v.workspace_offset || index < 0 || v.workspace_collapsed[index]) return null;
      const y = v.workspaceY(index);
      if (y >= v.workspaceEnd()) return null;
      const ws = workspaces[index];
      const room = sat(linkRange(v, ws, workspaces).start, 2);
      const open = v.renaming(target);
      const name = displayWidth(workspaceName(ws)) + (ws.archived ? displayWidth(archivedSuffix()) : 0);
      return { x: 1, y, width: renameColumns(open ? renameTextWidth(open) : name, room), message_y: y + 1 };
    }
    if (v.single() === "workspaces") return null;
    if (v.columns !== null) {
      const left = v.colView(0).fieldRect(target, workspaces);
      if (left !== null) return left;
      const right = v.colView(1).fieldRect(target, workspaces);
      return right && { ...right, x: right.x + v.columnSplit() };
    }
    const index = v.entries.findIndex(e => viewerRef.isPane(e.target) && e.target === target);
    if (index < 0 || index < v.offset) return null;
    const end = v.drawEnd(v.badge("below"));
    const y = v.entryTop(v.offset, index);
    if (y >= end) return null;
    const e = v.entries[index];
    const open = v.renaming(target);
    const width = renameColumns(open ? renameTextWidth(open) : displayWidth(agentName(e)), v.nameRoom(e));
    return { x: v.nameLead(e), y, width, message_y: y + 1 < end ? y + 1 : y - 1 };
  }
  /** Whether `x`, `y` lands where `target`'s rename field opens: the name
   * and a little past it, never the row's other lines, the workspace
   * line's port link and Git figures, an agent's context figure and notes,
   * or the border. */
  onNameLine(target: RenameTarget, workspaces: WorkspaceEntry[], x: number, y: number): boolean {
    const rect = this.fieldRect(target, workspaces);
    return rect !== null && y === rect.y && x >= rect.x && x < rect.x + rect.width;
  }
  /** The columns an agent row's name has before its status and other details. */
  nameRoom(e: Entry): number {
    const compacting = e.compact && e.state === "working" && e.compacting;
    const figure = compacting ? null : contextFigure(e, false, colors.bg);
    const room = sat(this.width - 2 - this.nameLead(e), rowRight(e, figure));
    const compaction = compacting ? compactCompactionWidth(room) : 0;
    return sat(room, compaction > 0 ? compaction + 1 : 0);
  }
  /** The columns before an agent row's name: the rail and
   * status dot, then the agent's mark on a compact row where the host shows images. */
  nameLead(e: Entry): number {
    if (e.compact && !this.show_brand_icons) return 3;
    return 4 + (e.compact && this.supports_kitty_graphics ? tabIcons.cols : 0);
  }
  /** Shows the terminal caret in the rename field, as `searchCursor` does
   * for the search; nothing while no renamed row is on screen, or while
   * the whole name is selected, which shows as the highlight instead. */
  renameCursor(w: Writer, workspaces: WorkspaceEntry[]): void {
    const state = this.rename;
    if (state === null) return;
    const rect = this.fieldRect(state.target, workspaces);
    if (rect === null) return;
    if (state.field.len > 0 && state.field.selected) return;
    const column = writeField(new Writer(), state.field, NameView.scroll(state.field, rect.width), rect.width, "");
    w.write(`\x1b[0m${w.cup(rect.y + 1, rect.x + column + 1)}\x1b[?25h`);
  }
  /** The rename field on the name line from `x`, within `room` columns: its
   * text scrolled so the caret shows, or the fallback name, muted, while
   * the text is empty. */
  private drawField(w: Writer, state: RenameState, x: number, y: number, room: number): void {
    const field = state.field;
    const width = renameColumns(renameTextWidth(state), room);
    w.write(`${w.cup(y + 1, x + 1)}${rename_field}`);
    w.splat(" ", width);
    w.write(w.cup(y + 1, x + 1));
    if (field.len > 0) writeField(w, field, NameView.scroll(field, width), width, rename_field);
    else if (state.fallback.length > 0) {
      w.write(rename_hint);
      writeEllipsis(w, directoryLabel(state.fallback, null, 160), width);
    }
  }
  /** A rename's notice on line `y` over `fill`, in the error style and
   * clipped to the sidebar; it takes the line. */
  private drawMessage(w: Writer, message: string, y: number, fill: string): void {
    if (y < 0 || y >= this.rows) return;
    w.write(`${w.cup(y + 1, 2)}\x1b[0m${fill}`);
    w.splat(" ", this.width - 2);
    w.write(`${w.cup(y + 1, 2)}${fg("hot")}`);
    writeEllipsis(w, message, this.width - 3);
  }
  area(): Rect {
    if (this.band) return View.paneArea(this.cols, this.screen, this.width, this.panel, null, this.band.rows);
    return View.paneArea(this.cols, this.rows, this.width, this.panel, this.drawer);
  }
  tabX(): number {
    if (this.band) return 0;
    return this.width > 0 && this.drawer === null ? this.width : this.cols >= 64 ? 3 : 0;
  }
  private selectionButtons() {
    const menu = this.selection!.menu;
    const clear = i18n.t`[Clear]`;
    const x = Math.max(2, this.width - 1 - displayWidth(clear));
    const width = Math.max(0, x - 2);
    const actions = i18n.t`[${menu} Actions]`;
    return [
      {
        x: 1,
        width,
        text: menu !== "·" && displayWidth(actions) <= width ? actions : i18n.t`Actions`,
        action: "agent-select-menu" as const,
      },
      { x, width: this.width - 1 - x, text: clear, action: "agent-select-clear" as const },
    ];
  }
  hit(x: number, y: number): Hit {
    if (this.splitBand) return x >= this.width ? this.agents().hit(x - this.width, y) : this.column().hit(x, y);
    if (this.framed()) return this.lists().hit(x - lists_x, y);
    const v = this;
    if (v.width === 0) return v.cols >= 64 && x < 3 && y === 0 ? hit("toggle") : hit("none");
    if (x >= v.width - 1 || y >= v.rows) return hit("none");
    if (v.selection && !v.search && v.single() !== "workspaces" && y >= v.rows - 3 && y < v.rows - 1) {
      if (y === v.rows - 2 && v.selection.count > 0)
        for (const b of v.selectionButtons())
          if (x >= b.x && x < b.x + Math.min(b.width, displayWidth(b.text)))
            return { tag: "agent_selection", action: b.action };
      return hit("none");
    }
    if (y === 0 && v.single() !== "agents") {
      if (v.workspaceScope()?.contains(x, y)) return hit("workspace_scope");
      if (x >= v.width - (v.workspace_scope ? 2 : 5)) return hit("toggle");
      if (v.workspace_scope ? x >= v.width - 8 && x < v.width - 3 : x >= v.width - 11 && x < v.width - 6)
        return hit("workspace_new");
    }
    if (
      y === v.middle() &&
      v.drawer === null &&
      x >= v.width - displayWidth(newAgentLabel(v.width)) - 2 &&
      x < v.width - 2
    )
      return x >= v.width - 4 ? hit("agent_options") : hit("agent_new");
    if (y === v.middle() && x >= v.scopeStart()) {
      const qualifier = v.scopeQualifier();
      if (x < v.scopeStart() + displayWidth(qualifier) + displayWidth(v.scopeArrow())) return hit("agent_scope");
    }
    if (v.columns !== null && y >= v.middle() + 1) {
      const split = v.columnSplit();
      if (x === split - 1) return hit("none");
      const col: 0 | 1 = x >= split ? 1 : 0;
      const lx = col === 0 ? x : x - split;
      const sub = v.colView(col);
      const res = sub.hit(lx, y);
      const indices = col === 0 ? v.columns.left : v.columns.right;
      if (res.tag === "active")
        return res.entry < indices.length ? { ...res, entry: indices[res.entry], column: col } : hit("none");
      if (res.tag === "entry") {
        return res.entry < indices.length ? { tag: "entry", entry: indices[res.entry] } : hit("none");
      }
      return res;
    }
    const below = v.badge("below");
    for (const b of [v.badge("above"), below]) {
      if (b && y === b.y && x >= b.x && x < b.x + displayWidth(View.badgeText(b)))
        return { tag: "active", offset: v.center(b.nearest, b.side), entry: b.nearest, side: b.side };
    }
    if (y < v.middle()) {
      const header = v.archivedHeader();
      if (header !== null) {
        if (y === header) return hit("archives");
        const row = y - header - 1;
        if (row >= 0 && row < v.archivedCapacity() * 3)
          return { tag: "archived_workspace", workspace: v.archived_offset + Math.floor(row / 3) };
      }
      if (y < 2 || y >= v.workspaceEnd()) return hit("none");
      for (
        let index = v.workspace_offset;
        index < Math.min(v.workspace_count, v.workspace_offset + v.workspaceCapacity());
        index++
      )
        if (!v.workspace_collapsed[index] && y >= v.workspaceY(index) && y < v.workspaceY(index) + v.workspaceRows())
          return { tag: "workspace", workspace: index };
      return hit("none");
    }
    const end = v.drawEnd(below);
    if (y < v.middle() + 2 || y >= end) return hit("none");
    for (const slot of v.pinnedSlots())
      if (y >= slot.y && y < slot.y + slot.height) return { tag: "entry", entry: slot.index };
    // Where rows are drawn, the one on top: a row stepping aside isn't where it lands yet.
    const shown = Math.min(v.count, v.offset + v.shown(end));
    const list_top = v.entryTop(v.offset, v.offset);
    let top = list_top;
    let found: number | null = null,
      layer = -1;
    for (let index = v.offset; index < shown; index++) {
      const e = v.entries.length > 0 ? v.entries[index] : null,
        h = e ? View.height(e) : v.agentRows(),
        at = top + (e?.slide ?? 0),
        start = at + Number(e?.group.gap === true && isMachine(e.target));
      if (y >= list_top && y >= start && y < at + h && (e ? v.layer(e) : 2) >= layer) {
        found = index;
        layer = e ? v.layer(e) : 2;
      }
      top += h;
    }
    if (found === null) return hit("none");
    const entry = v.entries[found];
    if (entry?.link_pane && !entry.exit) {
      const badge = v.linkPaneBadge(entry.link_pane.label);
      if (x >= badge.start && x < v.width - 2) return { tag: "link_pane", pane: entry.link_pane.pane };
    }
    return { tag: "entry", entry: found };
  }
  /** Top row `y` (line 1) of a visible compact workspace entry (pinned or in-list)
   * whose second line is on screen, or null when off screen or clipped. */
  compactWorkspaceSlot(id: viewerRef.Workspace): { entry: Entry; y: number; underlined: boolean } | null {
    if (this.framed()) return this.lists().compactWorkspaceSlot(id);
    if (this.columns !== null) {
      for (const col of [0, 1] as const) {
        const found = this.colView(col).compactWorkspaceSlot(id);
        if (found) return found;
      }
      return null;
    }
    if (!this.compact || this.width === 0) return null;
    const end = this.drawEnd(this.badge("below"));
    for (const { index, y } of this.pinnedSlots()) {
      const e = this.entries[index];
      if (e.compact && isGroup(e.target) && e.target.group === id && e.exit === null)
        return y + 1 < end ? { entry: e, y, underlined: true } : null;
    }
    const index = this.entries.findIndex(
      e => e.compact && isGroup(e.target) && e.target.group === id && e.exit === null,
    );
    if (index < 0 || index < this.offset) return null;
    if (index >= this.offset + this.shown(end)) return null;
    const e = this.entries[index];
    const y = this.entryTop(this.offset, index) + e.slide;
    const next = this.entries[index + 1];
    const underlined = !next || !isLink(next.target);
    return y + 1 >= this.entryTop(this.offset, this.offset) && y + 1 < end ? { entry: e, y, underlined } : null;
  }
  /** The compact workspace entry whose visible second line (git/worktree) is at
   * `(x, y)` in list coordinates (pinned or in-list), or null. */
  compactMetaAt(x: number, y: number): { id: viewerRef.Workspace; entry: Entry } | null {
    if (this.framed()) return this.lists().compactMetaAt(x - lists_x, y);
    if (this.columns !== null) {
      const split = this.columnSplit();
      const col: 0 | 1 = x >= split ? 1 : 0;
      return this.colView(col).compactMetaAt(col === 0 ? x : x - split, y);
    }
    if (!this.compact || this.width === 0 || x < 0 || x >= this.width - 1) return null;
    const end = this.drawEnd(this.badge("below"));
    if (y < this.middle() + 2 || y >= end) return null;
    const found = this.hit(x, y);
    if (found.tag !== "entry" || found.entry >= this.entries.length) return null;
    const e = this.entries[found.entry];
    if (!e.compact || !isGroup(e.target) || e.exit !== null) return null;
    const at =
      found.entry < this.offset
        ? this.pinnedSlots().find(slot => slot.index === found.entry)?.y
        : this.entryTop(this.offset, found.entry) + e.slide;
    return at !== undefined && y === at + 1 ? { id: e.target.group, entry: e } : null;
  }
  /** Which rows draw over which: a moved row still hidden while its tint
   * glides in goes under rows stepping aside, and those under rows in place. */
  layer(e: Entry): number {
    const hidden =
      e.moved !== null && this.supports_kitty_graphics && this.cell !== null && (rowGlide.fade(e.moved.ms) ?? 0) > 0.5;
    return hidden ? 0 : e.slide !== 0 ? 1 : 2;
  }
  /** The header and spacer above the rows, and the terminal's last row.
   * Never scroll over workspaces or beside the list. */
  agentDragEdge(x: number, y: number): -1 | 0 | 1 {
    if (this.splitBand) return this.agents().agentDragEdge(x - this.width, y);
    if (this.framed()) return this.lists().agentDragEdge(x - lists_x, y);
    if (this.columns !== null) {
      const split = this.columnSplit();
      const col: 0 | 1 = x >= split ? 1 : 0;
      return this.colView(col).agentDragEdge(col === 0 ? x : x - split, y);
    }
    if (this.width === 0 || x < 0 || x >= this.width - 1 || this.listRows() === 0 || this.count === 0) return 0;
    if (y >= this.middle() && y < this.middle() + 2) return -1;
    return y === this.rows - 1 ? 1 : 0;
  }
  /** Use the same row heights and viewport as hit testing. The marker sits
   * just above the destination row, including the gap after the last row. */
  agentDrop(x: number, y: number): { index: number; y: number; column?: 0 | 1 } | null {
    if (this.splitBand) return x < this.width ? null : this.agents().agentDrop(x - this.width, y);
    if (this.framed()) return this.lists().agentDrop(x - lists_x, y);
    const v = this;
    if (v.columns !== null) {
      if (
        v.width === 0 ||
        x < 0 ||
        x >= v.width - 1 ||
        y < v.middle() + 2 ||
        y >= v.listEnd() ||
        v.entries.length === 0
      )
        return null;
      const split = v.columnSplit();
      if (x === split - 1) return null;
      const col: 0 | 1 = x >= split ? 1 : 0;
      const lx = col === 0 ? x : x - split;
      const indices = col === 0 ? v.columns.left : v.columns.right;
      if (indices.length === 0) return { index: col === 0 ? 0 : v.entries.length, y: v.middle() + 1, column: col };
      const drop = v.colView(col).agentDrop(lx, y);
      if (!drop) return null;
      const mapped = drop.index < indices.length ? indices[drop.index] : indices[indices.length - 1] + 1;
      return { index: mapped, y: drop.y, column: col };
    }
    if (v.width === 0 || x >= v.width - 1 || y < v.middle() + 2 || y >= v.listEnd() || v.entries.length === 0)
      return null;
    let top = v.entryTop(v.offset, v.offset);
    const end = Math.min(v.count, v.offset + v.capacity);
    for (let i = v.offset; i < end; i++) {
      const h = View.height(v.entries[i]);
      // A one-row header takes drops above it.
      if (y < top + Math.ceil(h / 2)) return { index: i, y: top - 1 };
      top += h;
    }
    return { index: end, y: top - 1 };
  }
  /** The title/spacer above workspaces and the rule/bottom row below them;
   * in the compact tree, the rows above the tree and the terminal's last row. */
  workspaceDragEdge(x: number, y: number): -1 | 0 | 1 {
    if (this.splitBand) return x >= this.width ? 0 : this.column().workspaceDragEdge(x, y);
    if (this.framed()) return this.lists().workspaceDragEdge(x - lists_x, y);
    if (this.compact && this.columns !== null) {
      const split = this.columnSplit();
      const col: 0 | 1 = x >= split ? 1 : 0;
      return this.colView(col).workspaceDragEdge(col === 0 ? x : x - split, y);
    }
    if (this.compact) {
      if (this.width === 0 || x < 0 || x >= this.width - 1 || this.listRows() === 0 || this.count === 0) return 0;
      if (y >= 0 && y < this.middle() + 2) return -1;
      return y === this.rows - 1 ? 1 : 0;
    }
    if (this.width === 0 || x < 0 || x >= this.width - 1 || this.workspace_count === 0 || this.workspaceEnd() <= 2)
      return 0;
    if (y >= 0 && y < 2) return -1;
    const bottom = this.workspaceEnd() >= this.rows ? this.rows - 1 : this.workspaceEnd();
    return y === bottom ? 1 : 0;
  }
  /** `agentDrop` over the workspace slots in the upper list, or over the
   * workspace groups in the compact tree. */
  workspaceDrop(x: number, y: number): { index: number; y: number; column?: 0 | 1 } | null {
    if (this.splitBand) return x >= this.width ? null : this.column().workspaceDrop(x, y);
    if (this.framed()) return this.lists().workspaceDrop(x - lists_x, y);
    const v = this;
    if (v.compact) return v.compactWorkspaceDrop(x, y);
    if (v.width === 0 || x < 0 || x >= v.width - 1 || y < 2 || y >= v.workspaceEnd() || v.workspace_count === 0)
      return null;
    let top = 2;
    const end = Math.min(v.workspace_count, v.workspace_offset + v.workspaceCapacity());
    for (let i = v.workspace_offset; i < end; i++) {
      top = v.workspaceY(i);
      if (y < top + Math.floor((v.workspaceRows() + 1) / 2)) return { index: i, y: top - 1 };
      top += v.workspace_collapsed[i] ? 0 : v.workspaceRows();
    }
    return { index: end, y: top - 1 };
  }
  /** Drop slot among visible workspace groups in the compact tree, using each
   * group's visible span (header plus its visible agents) for midpoints. */
  private compactWorkspaceDrop(x: number, y: number): { index: number; y: number; column?: 0 | 1 } | null {
    const v = this;
    if (v.columns !== null) {
      if (
        v.width === 0 ||
        x < 0 ||
        x >= v.width - 1 ||
        y < v.middle() + 2 ||
        y >= v.listEnd() ||
        v.entries.length === 0
      )
        return null;
      const split = v.columnSplit();
      if (x === split - 1) return null;
      const col: 0 | 1 = x >= split ? 1 : 0;
      const lx = col === 0 ? x : x - split;
      const left_groups = v.columns.left.reduce((n, idx) => n + Number(isGroup(v.entries[idx].target)), 0);
      const drop = v.colView(col).compactWorkspaceDrop(lx, y);
      if (!drop) return null;
      return { index: (col === 0 ? 0 : left_groups) + drop.index, y: drop.y, column: col };
    }
    if (v.width === 0 || x < 0 || x >= v.width - 1 || y < v.middle() + 2 || y >= v.listEnd() || v.entries.length === 0)
      return null;
    const group_of = new Map<number, number>();
    let total = 0;
    for (let i = 0; i < v.entries.length; i++) if (isGroup(v.entries[i].target)) group_of.set(i, total++);
    if (total === 0) return null;
    const spans: { group: number; top: number; bottom: number }[] = [];
    const addSpan = (group: number, top: number, bottom: number) => {
      const clamped_top = Math.max(v.middle() + 2, top),
        clamped_bottom = Math.min(v.listEnd(), bottom);
      if (clamped_bottom <= clamped_top) return;
      const last = spans[spans.length - 1];
      if (last && last.group === group) last.bottom = Math.max(last.bottom, clamped_bottom);
      else spans.push({ group, top: clamped_top, bottom: clamped_bottom });
    };
    for (const slot of v.pinnedSlots()) {
      const group = group_of.get(slot.index);
      if (group !== undefined) addSpan(group, slot.y, slot.y + slot.height);
    }
    let current_group: number | null = null;
    for (let i = v.offset - 1; i >= 0; i--) {
      if (isGroup(v.entries[i].target)) {
        current_group = group_of.get(i)!;
        break;
      }
      if (isMachine(v.entries[i].target)) break;
    }
    let top = v.entryTop(v.offset, v.offset);
    const end = Math.min(v.count, v.offset + v.shown(v.listEnd()));
    for (let i = v.offset; i < end; i++) {
      const e = v.entries[i],
        h = View.height(e);
      if (isGroup(e.target)) current_group = group_of.get(i)!;
      else if (isMachine(e.target)) current_group = null;
      if (current_group !== null) addSpan(current_group, top, top + h);
      top += h;
    }
    if (spans.length === 0) return null;
    for (const span of spans) {
      if (y < span.top + Math.floor((span.bottom - span.top + 1) / 2)) return { index: span.group, y: span.top - 1 };
    }
    const last = spans[spans.length - 1];
    return { index: last.group + 1, y: last.bottom - 1 };
  }
  unreadRange(ws: WorkspaceEntry): { start: number; end: number } {
    if (this.framed()) {
      const range = this.lists().unreadRange(ws);
      return { start: range.start + lists_x, end: range.end + lists_x };
    }
    const unread_width = View.unreadWidth(ws);
    const metadata_width = statusMetadataWidth(ws);
    const attention_width = ws.attention > 0 ? displayWidth(compactCount(ws.attention)) + 2 : 0;
    const working_width = ws.working > 0 ? displayWidth(compactCount(ws.working)) + 1 : 1;
    const room = sat(sat(sat(this.width, 3), metadata_width + 1), unread_width + 3);
    const working = working_width + attention_width <= room ? working_width : 0;
    const status_width = working + Math.min(attention_width, room - working);
    const start = 1 + status_width + (working > 0 || attention_width > 0 ? 3 : 0);
    return { start, end: start + unread_width };
  }
  /** The label is blank at zero, but its slot keeps the width of "1 unread →"
   * so the status row does not shift when the first unread arrives. */
  static unreadWidth(ws: WorkspaceEntry): number {
    const count = compactCount(Math.max(1, ws.unread));
    return displayWidth(i18n.t`${count} unread →`);
  }
  unreadHit(ws: WorkspaceEntry, x: number, y: number): boolean {
    if (this.framed()) return this.lists().unreadHit(ws, x - lists_x, y);
    if (ws.unread === 0 || this.workspaceAt(y, 1) === null) return false;
    const range = this.unreadRange(ws);
    return x >= range.start && x < range.end;
  }
  draw(w: Writer, entries: Entry[], workspaces: WorkspaceEntry[], archived: ArchivedWorkspace[] = []): void {
    return this.drawAt(w, entries, workspaces, Date.now(), archived);
  }
  drawAt(
    w: Writer,
    entries: Entry[],
    workspaces: WorkspaceEntry[],
    now_ms: number,
    archived: ArchivedWorkspace[] = [],
  ): void {
    corgiAnimation.beginFrame();
    try {
      this.drawFrame(w, entries, workspaces, now_ms, archived);
    } finally {
      corgiAnimation.endFrame();
    }
  }
  private drawFrame(
    w: Writer,
    entries: Entry[],
    workspaces: WorkspaceEntry[],
    now_ms: number,
    archived: ArchivedWorkspace[],
  ): void {
    const v = this;
    if (v.width === 0) {
      if (v.cols >= 64) w.write(`${w.cup(1, 1)}\x1b[1m` + fg("strong") + " > \x1b[0m");
      return;
    }
    if (v.band) {
      // First, so the focused list's box draws its bottom edge over it.
      v.drawBandRule(w);
      v.column().drawFrame(w, entries, workspaces, now_ms, archived);
      if (v.splitBand) w.withColumns(v.width, () => v.agents().drawFrame(w, entries, workspaces, now_ms, archived));
      return;
    }
    if (v.framed()) {
      for (let row = 0; row < v.rows; row++) w.write(`${w.cup(row + 1, 1)}${panel}` + " ".repeat(lists_x));
      w.withColumns(lists_x, () => v.lists().drawFrame(w, entries, workspaces, now_ms, archived));
      v.drawBox(w);
      w.withColumns(lists_x, () => v.lists().drawBadges(w));
      return;
    }
    const section = v.sectionStyle();
    for (let row = 0; row < v.rows; row++) {
      // The border keeps the panel's background beside the tint.
      const tinted = section.tinted && v.workspaceSection(row);
      w.write(`${w.cup(row + 1, 1)}${tinted ? section.panel : panel}`);
      w.splat(" ", v.width - 1);
      w.write((v.outlines(row) ? outline : (tinted ? panel : "") + fg("line")) + "│");
    }
    v.drawScope(w);
    const listed = v.single() !== "workspaces";
    if (listed && v.search) {
      const search = v.search;
      v.line(w, v.middle() + 1, "/ ", new Style({ fg: "strong", bg: "surface" }).sgr());
      w.splat(" ", v.width - 5);
      w.write(w.cup(v.middle() + 2, 4) + fg("text"));
      if (search.text.length === 0) writeClipped(w, i18n.t`type to search`, v.width - 5);
      else {
        // The selection as every text box shows it.
        const from = v.searchOffset(),
          shown = search.text.slice(from, from + v.width - 5),
          [a, b] = (search.selection ?? [0, 0]).map(end => Math.min(Math.max(end - from, 0), shown.length)),
          plain = new Style({ fg: "text", bg: "surface" }).sgr();
        w.write(shown.slice(0, a) + palette.selection + shown.slice(a, b) + plain + shown.slice(b));
      }
    } else if (listed && v.drawer === null) {
      const label = newAgentLabel(v.width);
      w.write(w.cup(v.middle() + 1, v.width - displayWidth(label) - 1) + button + label + panel);
      // The focused agent list shows where `/` opens its search.
      if (v.focus === "agents" && entries.length > 0) {
        v.line(w, v.middle() + 1, "/", new Style({ fg: "strong", bg: "bg", bold: true }).sgr());
        w.write(new Style({ fg: "faint", bg: "bg" }).sgr() + " " + i18n.t`search`);
      }
    }
    if (v.compact && v.drawer === null) v.drawTitle(w);
    else if (v.single() !== "agents") {
      v.drawWorkspaces(w, workspaces, now_ms);
      v.drawArchives(w, archived);
    }
    if (v.single() === "workspaces") {
      w.write("\x1b[0m");
      return;
    }
    if (v.drawer === null) {
      // The rule meets the border, so an outline turns the corner. Its grip
      // sets it apart from the section rules and the scrollbar thumb.
      const boxed = v.focused() !== null,
        stroke = boxed ? "─" : "━",
        run = Math.max(0, v.width - 2),
        grip = v.part === null && !v.compact && run >= split_grip.length + 4 ? split_grip : "",
        left = Math.floor((run - grip.length) / 2);
      w.write(w.cup(v.middle(), 2) + (boxed ? outline : panel + fg("line")) + stroke.repeat(left));
      if (grip) w.write(boxed ? grip : fg("faint") + grip + fg("line"));
      w.write(stroke.repeat(run - left - grip.length) + (!boxed ? "┥" : v.focused() === "agents" ? "┐" : "┘"));
    }
    v.drawAgents(w, entries, workspaces, now_ms);
    if (v.selection && !v.search) {
      const { count, hidden } = v.selection;
      const summary = hidden ? i18n.t`${count} · ${hidden} hidden` : i18n.t`${count} selected`;
      v.line(w, v.rows - 3, " ".repeat(v.width - 3), new Style({ fg: "strong", bg: "surface" }).sgr());
      w.write(w.cup(v.rows - 2, 2));
      writeClipped(w, summary, v.width - 3);
      v.line(w, v.rows - 2, " ".repeat(v.width - 3), new Style({ fg: "muted", bg: "surface" }).sgr());
      for (const b of v.selectionButtons()) {
        w.write(w.cup(v.rows - 1, b.x + 1) + fg(count > 0 ? "strong" : "faint"));
        writeEllipsis(w, b.text, b.width);
      }
    }
  }
  private drawBandRule(w: Writer): void {
    const joints: number[] = [];
    const corner = this.agentsX();
    if (corner > 0) joints.push(corner - 1);
    if (this.columns !== null && this.entries.length > 0) {
      const inner = this.agents().lists();
      const divider = corner + (this.agents().framed() ? lists_x : 0) + inner.columnSplit() - 1;
      if (divider > 0 && divider < this.cols - 1) joints.push(divider);
    }
    w.write(w.cup(this.rows + 1, 1) + panel + fg("line"));
    let pos = 0;
    for (const joint of joints) {
      w.write("━".repeat(sat(joint, pos)) + "┷");
      pos = joint + 1;
    }
    w.write("━".repeat(sat(this.cols - 1, pos)) + "┙\x1b[0m");
  }
  /** The focused list's box: the lists' view draws its right edge and the
   * rule; this closes it on the left and, off the rule, on top and bottom. */
  private drawBox(w: Writer): void {
    const box = this.box();
    if (box === null) return;
    const v = this,
      rule = v.drawer === null && v.part !== "workspaces" ? v.middle() - 1 : -1,
      section = v.sectionStyle();
    w.write(outline);
    for (let y = box.top; y <= box.bottom; y++)
      w.write(w.cup(y + 1, 1) + (y === box.top ? "┌" : y === box.bottom ? "└" : "│"));
    for (const y of [box.top, box.bottom]) {
      // The rule already runs to the border from the lists' first column.
      const end = y === rule ? 1 + lists_x : v.width - 1;
      // An edge across the workspace section sits on its tint; the margin and border keep theirs.
      const tinted = section.tinted && v.workspaceSection(y);
      w.write(
        w.cup(y + 1, 2) + (tinted ? bgRgb(section.ground) + fgRgb(palette.outline) : "") + "─".repeat(sat(end, 1)),
      );
      if (y !== rule) w.write((tinted ? outline : "") + (y === box.top ? "┐" : "┘"));
    }
    w.write("\x1b[0m");
  }
  /** A list's scrollbar thumb, heavier on its stretch of the border: the
   * outline's color while the list has focus. */
  private thumbStyle(section: Section): string {
    return this.focus === section ? outline : panel + fg("faint");
  }
  /** The title row again over a sidebar drawn dimmed, its border included,
   * with `[ + ]` lit as the call to action while `create` is. */
  drawTitleRow(w: Writer, create: boolean): void {
    if (!this.framed() || this.drawer === "agents") return;
    const lists = this.lists(),
      section = lists.sectionStyle();
    w.write(`${w.cup(1, 1)}${panel}`);
    w.splat(" ", this.width - 1);
    w.write(fg("line") + "│");
    w.withColumns(lists_x, () => {
      // The tint stops short of the border, as in the full draw.
      if (section.tinted) {
        w.write(w.cup(1, 1) + section.panel);
        w.splat(" ", lists.width - 1);
      }
      lists.drawTitle(w, create);
    });
    w.write("\x1b[0m");
  }
  /** The corgi, the title, and its buttons. */
  /** The title row and the workspace list above the agents. */
  workspaceScope(): Rect | null {
    if (this.framed()) {
      const box = this.lists().workspaceScope();
      return box ? new Rect(box.x + lists_x, box.y, box.w, box.h) : null;
    }
    if (!this.workspace_scope || !this.width || this.drawer === "agents") return null;
    const start = this.corgi_badge === "none" ? 1 : 5;
    const room = Math.max(0, this.width - 9 - start);
    const width = Math.min(Math.max(0, room - 2), 10, displayWidth(this.workspace_scope) + 2);
    const title = Math.min(10, room - width - 1);
    return width >= 3 ? new Rect(start + title + 1, 0, width, 1) : null;
  }
  private drawTitle(w: Writer, create = false): void {
    const v = this,
      plain = v.sectionStyle().panel;
    const scope = v.workspaceScope();
    w.write(`${w.cup(1, v.width - (scope ? 1 : 4))}${plain}` + (scope ? "<" : " < "));
    if (scope) {
      if (v.corgi_badge === "emoji") w.write(`${w.cup(1, 2)}${plain}${corgiBadge.emoji}`);
      const start = v.corgi_badge === "none" ? 1 : 5;
      w.write(`${w.cup(1, start + 1)}\x1b[1m` + fg("strong"));
      writeEllipsis(w, i18n.t`workspaces`, sat(scope.x - start, 1));
      w.write(`${w.cup(1, scope.x + 1)}\x1b[22m` + fg("muted"));
      writeEllipsis(w, v.workspace_scope, sat(scope.w, 2));
      w.write(" ▾");
    } else if (v.corgi_badge !== "none") {
      if (v.corgi_badge === "emoji") w.write(`${w.cup(1, 2)}${plain}${corgiBadge.emoji}`);
      w.write(`${w.cup(1, 6)}\x1b[1m` + fg("strong"));
      writeEllipsis(w, i18n.t`workspaces`, sat(v.width, 17));
    } else v.line(w, 0, i18n.t`workspaces`, "\x1b[1m" + fg("strong"));
    w.write(w.cup(1, v.width - (scope ? 7 : 10)) + (create ? palette.call_to_action : button) + `[ + ]${plain}`);
  }
  /** A machine's shaded header on row `y`: its fold chevron, its name, and
   * its reception bars or what its connection is doing. */
  private drawMachine(
    w: Writer,
    y: number,
    name: string,
    collapsed: boolean,
    hovered: boolean,
    link: { quality: Quality | null; status: ConnectionStatus | null },
    tree = false,
    focused = false,
    place_marks = true,
  ): void {
    const v = this;
    // The keyboard cursor takes the selected tint, as a workspace's line does.
    w.write(w.cup(y + 1, 1) + (focused ? selected_bg : hovered ? machine_header_hover : machine_header));
    w.splat(" ", sat(v.width, 1));
    // In the compact tree it starts at the same edge as its workspaces.
    const chevron = `${fg("muted")}${collapsed ? "▸" : "▾"}${tree ? " " : "  "}${fg(hovered || focused ? "strong" : "text")}`;
    w.write(w.cup(y + 1, tree ? 1 : 2) + chevron);
    const { quality, status } = link;
    const bars = v.signal_marks ? signalBars.cells : 4;
    const label = status ? machineStatusLabel(status, v.width, name) : "";
    const status_width = displayWidth(label);
    writeEllipsis(w, name, sat(v.width, status ? status_width + 7 : quality === null ? 6 : 8 + bars));
    if (status) {
      w.write(w.cup(y + 1, v.width - status_width - 1) + fg(status.color) + label);
    } else if (quality !== null) {
      w.write(w.cup(y + 1, v.width - 1 - bars));
      if (v.signal_marks) {
        if (place_marks) v.signal_marks(quality, w.column + v.width - 2 - bars, y);
        w.splat(" ", bars);
      } else {
        const color = quality >= 3 ? "accent" : "warm";
        for (const [i, bar] of [..."▂▄▆█"].entries()) w.write(fg(i < quality ? color : "line") + bar);
      }
    }
    w.write(panel);
  }
  /** The title row and the workspace list above the agents. */
  private drawWorkspaces(w: Writer, workspaces: WorkspaceEntry[], now_ms: number): void {
    const v = this,
      section = v.sectionStyle(),
      band = v.activeStyle(),
      plain = section.panel;
    v.drawTitle(w);
    const shown = workspaces.slice(
      v.workspace_offset,
      Math.min(workspaces.length, v.workspace_offset + v.workspaceCapacity()),
    );
    shown.forEach((ws, index) => {
      const absolute = index + v.workspace_offset;
      const y = v.workspaceY(absolute);
      const header = v.workspaceHeader(absolute);
      if (v.workspaceHeading(absolute)) v.drawWorkspaceHeading(w, y - (header ? 2 : 1));
      if (header) {
        v.drawMachine(w, y - 1, v.workspace_machines[absolute], ws.collapsed, v.machine_hover === y - 1, {
          quality: ws.link_quality,
          status: ws.connection_status,
        });
        // The header ends on the panel; the rows below it sit on the tint.
        if (section.tinted) w.write(plain);
      }
      // A collapsed machine's row, or a machine's header row in the combined
      // layout, takes its header alone.
      if (v.workspace_collapsed[absolute]) return;
      const out = w;
      // A disconnected machine's card dims by half, one auto-order moves
      // by its fade; the stronger wins.
      const dim = Math.max(ws.fade ?? 0, ws.unavailable ? 0.5 : 0);
      if (ws.unavailable || ws.fade !== null) w = new Writer(out.column);
      const ghost = v.dragged_workspace === v.workspace_offset + index;
      // A selected or dragged card takes the selected tint.
      const picked = ws.active || ghost;
      const hovered = !picked && v.workspace_hover === absolute;
      // An active workspace's card sits on the band, every row of it.
      const area = (ws.active_group && band) || section,
        filled = picked || hovered || area !== section;
      // On a tint or a hovered row, faint text would drop below the
      // styleguide's contrast, so the row's dim text takes muted as on the selected row.
      const lifted = picked || hovered || area.tinted;
      // A stale name fades with idle time; a selected, dragged or hovered one stays readable.
      const style = picked ? active_name : hovered ? area.hover : (area.stale_names[ws.stale_step - 1] ?? area.panel);
      const meta = picked ? active_meta : hovered ? area.hover : area.panel;
      // The dragged workspace takes the selected tint and a strong bar, like a dragged agent row.
      const bar = ghost ? ghost_bar : active_bar;
      w.write(`${w.cup(y + 1, 1)}${style}`);
      w.splat(" ", v.width - 1);
      const badge = gitLabel(ws, false);
      const badge_width = displayWidth(badge);
      const link = linkRange(v, ws, workspaces);
      const rename = v.renaming(ws.id);
      const name = workspaceName(ws);
      const name_room = sat(link.start, 2);
      w.write(`${w.cup(y + 1, 2)}${style}`);
      if (rename !== null) {
        v.drawField(w, rename, 1, y, name_room);
        w.write(style);
      } else {
        if (ws.archived) {
          const suffix = archivedSuffix();
          writeEllipsis(w, name, sat(name_room, displayWidth(suffix)));
          writeClipped(w, suffix, name_room);
        } else writeClipped(w, name, name_room);
        if (ws.tag) v.drawTag(w, ws, y, name_room, link, badge_width, lifted, style);
      }
      if (link.end > link.start) {
        w.write(w.cup(y + 1, link.start + 1));
        drawPorts(w, ws, link.end - link.start, false);
      }
      if (badge_width > 0) w.write(`${w.cup(y + 1, v.width - 1 - badge_width)}${gitColor(ws.git_push.phase)}${badge}`);
      if (filled) {
        w.write(`${w.cup(y + 2, 1)}${meta}`);
        w.splat(" ", v.width - 1);
      }
      const divider = index + 1 < Math.min(workspaces.length - v.workspace_offset, v.workspaceCapacity());
      // The last active workspace above a stale one on its machine gets a
      // dashed divider; with an active section, only the section's last row.
      const next = workspaces[absolute + 1],
        boundary =
          v.workspace_section !== null
            ? absolute === v.workspace_section - 1
            : ws.stale_step === 0 && next !== undefined && next.stale_step > 0 && next.machine === ws.machine,
        divider_rule = boundary ? dashed_underline : rule_underline;
      // Without a resource row, the separator underlines the status row,
      // text included, as between agents.
      const rule = divider && v.workspaceRows() === 2 ? divider_rule : "";
      w.write(`${w.cup(y + 2, 2)}${meta}${rule}`);
      if (rule.length > 0) {
        w.splat(" ", v.width - 3);
        w.write(w.cup(y + 2, 2));
      }
      const tools = compactCount(ws.stats.tools);
      const count = compactCount(ws.unread);
      const unread = ws.unread > 0 ? i18n.t`${count} unread →` : "";
      const attention = ws.attention > 0 ? ` ●${compactCount(ws.attention)}` : "";
      const unread_width = View.unreadWidth(ws);
      const attention_width = displayWidth(attention);
      const metadata = `⚒${tools}`;
      const metadata_width = displayWidth(metadata);
      const left_room = sat(v.width - 3, statusMetadataWidth(ws) + 1);
      const room = { value: sat(left_room, unread_width + 3) };
      let has_status = false;
      {
        const text = ws.working === 0 ? "○" : `▶${compactCount(ws.working)}`;
        if (displayWidth(text) + attention_width <= room.value) {
          statusPart(w, text, ws.working > 0 ? "\x1b[1m" + fg("accent") : fg("muted"), room);
          has_status = true;
        }
      }
      if (attention_width > 0) {
        statusPart(w, attention, "\x1b[1m" + fg("warm"), room);
        has_status = true;
      }
      if (ws.unread > 0) {
        if (has_status) w.write(lifted ? "\x1b[22m" + fg("muted") + " · " : "\x1b[22m" + fg("faint") + " · ");
        w.write(w.cup(y + 2, v.unreadRange(ws).start + 1));
        const unread_room = { value: unread_width };
        statusPart(w, unread, "\x1b[1m" + fg("accent"), unread_room);
      }
      const worktree_label = worktreeLabel(ws);
      if (worktree_label) {
        w.write(`${w.cup(y + 2, v.width - 1 - displayWidth(worktree_label))}${meta}${rule}${worktree_label}`);
      } else if (ws.stats.tools > 0) w.write(`${w.cup(y + 2, v.width - 1 - metadata_width)}${meta}${rule}${metadata}`);
      if (picked) for (const row of [y + 1, y + 2]) w.write(`${w.cup(row, 1)}${bar}`);
      w.write(area.panel);
      if (v.workspaceRows() === 3 && y + 2 < v.workspaceEnd()) {
        if (filled) {
          w.write(`${w.cup(y + 3, 1)}${meta}`);
          w.splat(" ", v.width - 1);
        }
        w.write(`${w.cup(y + 3, 2)}${meta}`);
        if (divider) w.write(divider_rule);
        drawResources(w, ws.resources, v, v.resource_hover === ws.id, lifted);
        w.write("\x1b[24;59m");
        w.write(area.panel);
        if (picked) w.write(`${w.cup(y + 3, 1)}${bar}${area.panel}`);
      }
      if (rename !== null && rename.message !== null)
        v.drawMessage(w, rename.message, y + 1, picked ? selected_bg : hovered ? area.hover : area.panel);
      if (ws.unavailable || ws.fade !== null) {
        writeExit(out, w.buffered(), dim, area.ground);
        w = out;
        if (ws.unavailable && ws.connecting && ws.fade === null) {
          // Keep the cached card dim; let the workspace name glimmer at full brightness.
          w.write(`${w.cup(y + 1, 2)}`);
          writeExit(w, style, 0.5, area.ground);
          if (!ws.archived) {
            writeConnectionGlimmer(w, clipped(name, name_room), now_ms);
            v.animate?.((Math.floor(now_ms / glimmer_step_ms) + 1) * glimmer_step_ms);
          }
          w.write(area.panel);
        }
      }
    });
    const ws_thumb = v.workspaceThumb();
    if (ws_thumb)
      for (let row = ws_thumb.start; row < ws_thumb.start + ws_thumb.len; row++)
        w.write(w.cup(3 + row, v.width) + v.thumbStyle("workspaces") + "┃");
  }
  /** The active section's heading on line `y`: Starred's gold look, without
   * a chevron since it never folds, on the band. An empty section's dashed
   * divider underlines it. */
  private drawWorkspaceHeading(w: Writer, y: number): void {
    const v = this,
      section = v.workspace_section ?? 0,
      plain = (v.activeStyle() ?? v.sectionStyle()).panel;
    w.write(`${w.cup(y + 1, 1)}${plain}`);
    w.splat(" ", sat(v.width, 1));
    if (section === 0) w.write(w.cup(y + 1, 2) + dashed_underline);
    const look: SectionLook = { glyph: "▶", token: "gold", label: i18n.t`active` };
    writeSectionTitle(w, y, 2, sat(v.width, 2), look, section, fg("gold"), true);
    w.write("\x1b[22;24;59m" + plain);
  }
  /** A card's machine tag, dimmed, in what its name leaves on name line `y`:
   * right-aligned a cell before the ports label, else the git badge, else at
   * the row's end. Shortened down to three characters and an ellipsis, then
   * left out, so the name is never cut further. */
  private drawTag(
    w: Writer,
    ws: WorkspaceEntry,
    y: number,
    name_room: number,
    link: { start: number; end: number },
    badge_width: number,
    lifted: boolean,
    style: string,
  ): void {
    const v = this,
      name = displayWidth(workspaceName(ws)) + (ws.archived ? displayWidth(archivedSuffix()) : 0),
      end = link.end > link.start ? link.start - 1 : badge_width > 0 ? v.width - 3 - badge_width : v.width - 2,
      room = sat(end, 2 + Math.min(name, name_room)),
      width = displayWidth(ws.tag);
    if (width > room && room < 4) return;
    const fit = Math.min(width, room);
    w.write(`${w.cup(y + 1, end - fit + 1)}\x1b[22m${fg(lifted ? "muted" : "faint")}`);
    writeEllipsis(w, ws.tag, fit);
    w.write(style);
  }
  private drawArchives(w: Writer, archived: ArchivedWorkspace[]): void {
    const header = this.archivedHeader();
    if (header === null) return;
    const row = (y: number, label: string, active: boolean, bold = false, rule = "") => {
      const style = new Style({ fg: active ? "strong" : "muted", bg: active ? "selected" : "surface", bold }).sgr();
      w.write(w.cup(y + 1, 1) + style);
      w.splat(" ", this.width - 1);
      w.write(w.cup(y + 1, 2));
      if (rule) {
        w.write(rule);
        w.splat(" ", sat(this.width, 3));
        w.write(w.cup(y + 1, 2));
      }
      writeEllipsis(w, label, sat(this.width, 3));
      w.write(panel);
    };
    const count = this.archived_count;
    row(header, (this.archived_expanded ? "▾ " : "▸ ") + i18n.t`${count} archived`, this.archived_focused);
    const capacity = this.archivedCapacity();
    const visible = archived.slice(this.archived_offset, this.archived_offset + capacity);
    visible.forEach((ws, i) => {
      const y = header + i * 3 + 1;
      const rule = i + 1 < visible.length ? rule_underline : "";
      row(y, directoryLabel(ws.name, null, 4097), ws.active, true);
      const s = ws.summary;
      row(y + 1, s ? "" : i18n.t`Agent states unavailable`, ws.active);
      if (s) {
        const count = s.agents;
        let x = 1;
        const part = (value: string, token: palette.Token) => {
          w.write(w.cup(y + 2, x + 1) + new Style({ fg: token, bg: ws.active ? "selected" : "surface" }).sgr());
          writeEllipsis(w, value, sat(this.width - 2, x));
          x += displayWidth(value);
        };
        part(i18n.t`${count} agents`, "muted");
        if (s.running) part(` ${compactCount(s.running)}▶`, "accent");
        if (s.waiting) part(` ${compactCount(s.waiting)}●`, "warm");
        if (s.unread) part(` ${compactCount(s.unread)}●`, "accent");
        if (s.idle) part(` ${compactCount(s.idle)}○`, "muted");
        if (s.unknown) part(` ${compactCount(s.unknown)}?`, "muted");
      }
      row(
        y + 2,
        s ? (s.programs.length ? "" : i18n.t`No processes`) : i18n.t`Process counts unavailable`,
        ws.active,
        false,
        rule,
      );
      let x = 1;
      for (const p of s?.programs ?? []) {
        const room = this.width - 2 - x;
        if (room <= 0) break;
        const prefix = `${x > 1 ? " " : ""}${compactCount(p.count)}× `;
        const icon = p.brand && this.brand_marks ? tabIcons.cols : 0;
        const name = p.name.replace(/[\x00-\x1f\x7f-\x9f]/g, " ");
        w.write(w.cup(y + 3, x + 1) + new Style({ fg: "muted", bg: ws.active ? "selected" : "surface" }).sgr() + rule);
        writeEllipsis(w, prefix + " ".repeat(icon) + name, room);
        if (p.brand && icon && displayWidth(prefix) + icon < room)
          this.brand_marks!(p.brand, w.column + x + displayWidth(prefix), y + 2);
        x += displayWidth(prefix) + icon + displayWidth(name);
      }
      w.write(panel);
    });
    const track = capacity * 3;
    if (capacity > 0 && count > capacity) {
      const len = Math.max(1, Math.floor((track * capacity) / count));
      const start = Math.round(((track - len) * this.archived_offset) / (count - capacity));
      for (let i = start; i < start + len; i++)
        w.write(w.cup(header + 2 + i, this.width) + this.thumbStyle("workspaces") + "┃");
    }
  }
  /** The agent list below its header. */
  private drawAgents(w: Writer, entries: Entry[], workspaces: WorkspaceEntry[], now_ms: number): void {
    const v = this;
    if (v.columns !== null && entries.length > 0) {
      const split = v.columnSplit();
      for (let row = v.middle() + 2; row < v.listEnd(); row++)
        w.write(`${w.cup(row + 1, split)}${panel}${fg("line")}│`);
      const left = v.colView(0);
      if (left.entries.length > 0) left.drawAgents(w, left.entries, workspaces, now_ms);
      else if (v.columns.left_empty) left.line(w, left.middle() + 2, v.columns.left_empty, panel + fg("faint"));
      const right = v.colView(1);
      w.withColumns(split, () => {
        if (right.entries.length > 0) right.drawAgents(w, right.entries, workspaces, now_ms);
        else if (v.columns!.right_empty) right.line(w, right.middle() + 2, v.columns!.right_empty, panel + fg("faint"));
      });
      if (v.search !== null) v.line(w, v.rows - 1, i18n.t`↑↓  ↵ jump  Esc back`, panel);
      w.write("\x1b[0m");
      return;
    }
    if (entries.length === 0) {
      if (v.search !== null) v.line(w, v.middle() + 2, i18n.t`No matching agents`, panel);
      else {
        const label = newAgentLabel(v.width),
          arrow = v.width - displayWidth(label) + Math.floor((displayWidth(label) - 5) / 2),
          cap = v.new_shortcut === null ? "" : ` ${v.new_shortcut} `,
          beside = v.drawer === null && displayWidth(cap) + 2 <= arrow;
        if (v.drawer === null) w.write(w.cup(v.middle() + 4, arrow) + panel + fg("muted") + "↑" + panel);
        if (cap) {
          const row = v.middle() + (beside ? 3 : 4);
          if (row < v.rows) {
            w.write(w.cup(row + 1, beside ? Math.max(2, arrow - displayWidth(cap) - 1) : 2) + palette.keycap);
            writeEllipsis(w, cap, v.width - 3);
            w.write(panel);
          }
        }
      }
    }
    const grouped = v.col_grouped || entries.some(e => isGroup(e.target));
    // In the grouped list a workspace's rail runs past its worktree headers
    // to the next workspace. Ghost groups sit above the first workspace.
    const first_group = v.col_grouped ? -1 : entries.findIndex(e => isGroup(e.target));
    const nested = (i: number) => v.col_grouped || (first_group >= 0 && i > first_group);
    const lastInGroup = (i: number) => {
      const next = entries[i + 1];
      if (!next) return !v.col_continues;
      if (nested(i)) return isGroup(next.target) || isMachine(next.target);
      return isHeading(next.target) || entries[i].worktree?.path !== next.worktree?.path;
    };
    const workspace_by_id = v.compact ? new Map(workspaces.map(ws => [ws.id, ws])) : null;
    const dragged_group_entry = (() => {
      if (!v.compact || v.dragged_workspace === null) return -1;
      let seen = 0;
      for (let i = 0; i < entries.length; i++)
        if (isGroup(entries[i].target) && seen++ === v.dragged_workspace) return i;
      return -1;
    })();
    const hasChildren = (i: number) => {
      const next = entries[i + 1];
      return !!next && !isGroup(next.target) && !isMachine(next.target);
    };
    const heading = (out: Writer, i: number, y: number, stuck: boolean, place_marks = true) => {
      const e = entries[i];
      if (isMachine(e.target))
        return v.drawMachine(
          out,
          y,
          e.name,
          e.group.folded,
          v.hovered === i,
          e.group.link ?? { quality: null, status: null },
          true,
          e.focused,
          place_marks,
        );
      if (isSection(e.target)) return v.drawSection(out, e, e.target.section, y, stuck);
      if (isSubhead(e.target)) return v.drawSubhead(out, e, y, stuck);
      const lead = isGroup(e.target) ? "" : e.worktree?.ghost ? " " : !nested(i) ? "" : lastInGroup(i) ? "╰" : "├";
      const ws = workspace_by_id && isGroup(e.target) ? workspace_by_id.get(e.target.group) : undefined;
      const links_follow = entries[i + 1] && isLink(entries[i + 1].target);
      v.drawHeader(out, e, y, lead, stuck, ws, hasChildren(i), i === dragged_group_entry, !links_follow || stuck);
    };
    // Outside a lit checkout, rows fade most of the way into the panel.
    const dimmed = unlit(entries, v.spotlight);
    const pinned = v.pinnedSlots();
    const top = v.middle() + 2;
    const end = v.drawEnd(v.badge("below"));
    pinned.forEach(({ index, y }, n) => {
      const cut = y < top || y + View.height(entries[index]) > end;
      const out = cut || dimmed[index] ? new Writer(w.column) : w;
      heading(out, index, y, n === pinned.length - 1, y >= top && y < end && !dimmed[index]);
      if (out !== w) {
        const bytes = cut ? clipRows(out.buffered(), end, top) : out.buffered();
        if (dimmed[index]) writeExit(w, bytes, spotlight_dim);
        else w.write(bytes);
      }
    });
    let next_y = v.entryTop(v.offset, v.offset);
    const list_top = next_y;
    const visible = entries.slice(v.offset, Math.min(entries.length, v.offset + v.shown(end)));
    const sleepers: string[] = [];
    for (const e of visible) {
      if (!isAgent(e.target) || e.state !== "idle" || e.exit !== null) continue;
      sleepers.push(animationKey(e));
    }
    const dream = v.corgi_intensity > 0 ? corgiAnimation.dreamer(sleepers, now_ms) : null;
    const lands: number[] = [];
    for (const e of visible) {
      lands.push(next_y);
      next_y += View.height(e);
    }
    const order = visible.map((_, i) => i).sort((a, b) => v.layer(visible[a]) - v.layer(visible[b]));
    order.forEach(index => {
      const e = visible[index];
      const absolute = v.offset + index;
      const exit_writer = new Writer(w.column);
      // A row that moved to another group rides a tint from where it was
      // and shows as the tint lands. Without Kitty graphics, the tint stays
      // where it lands.
      const moved = e.moved,
        gliding = moved !== null && v.supports_kitty_graphics && v.cell !== null;
      const fading = e.exit
        ? e.exit.progress
        : e.enter !== null
          ? 1 - e.enter
          : gliding
            ? rowGlide.fade(moved.ms)
            : null;
      // Startup and its first idle prompt share one ghost in working.
      const starting = e.section === "working" && e.starting;
      const fade =
        dimmed[absolute] || starting ? Math.max(fading ?? 0, dimmed[absolute] ? spotlight_dim : 0.5) : fading;
      const tint = moved !== null && !gliding && fade === null ? rowGlide.tint(moved.ms) : 0;
      // A row cut off at either end draws whole, then loses the rows outside.
      const top = lands[index] + e.slide;
      const cut = top + View.height(e) > end || top < list_top;
      const row_writer = fade !== null || tint > 0 || cut ? exit_writer : w;
      const finish = () => {
        const bytes = cut ? clipRows(exit_writer.buffered(), end, list_top) : exit_writer.buffered();
        if (fade !== null) writeExit(w, bytes, fade);
        else if (tint > 0) writeTint(w, bytes, tint);
        else if (cut) w.write(bytes);
      };
      const frame_ms = e.exit ? e.exit.frame_ms : now_ms;
      const y =
        top +
        Number(e.worktree?.ghost === true && isHeading(e.target) && "worktree" in e.target) +
        Number(e.group.gap === true);
      if (gliding && v.pictures) {
        const from = list_top + moved.from - v.rowsBefore(v.offset);
        rowGlide.place(
          v.pictures,
          w.column,
          rowGlide.position(from, top, moved.ms),
          v.width - 1,
          View.height(e),
          { top: list_top, bottom: end },
          rowGlide.opacity(moved.ms),
          v.cell!,
        );
      }
      if (isLink(e.target)) {
        const ws = workspace_by_id?.get(e.target.workspace);
        if (ws) {
          const next = entries[absolute + 1];
          v.drawWorkspaceLink(
            row_writer,
            y,
            e,
            e.target.url,
            ws,
            v.hovered === absolute,
            !next || !isLink(next.target),
          );
        }
        finish();
        return;
      }
      const mark_visible = y >= list_top && y < end && (fade === null || fade <= 0.5);
      if (isHeading(e.target)) {
        heading(row_writer, absolute, y, false, mark_visible);
        v.drawGhost(row_writer, e, top);
        finish();
        return;
      }
      // Rails run down a workspace in "all" and a browsed worktree's ghost;
      // worktree labels elsewhere need none, and a rule parts two agents in a row.
      const in_group = grouped ? e.section === null || e.compact : e.section === null && e.worktree?.ghost === true;
      const last_in_group = in_group && lastInGroup(absolute);
      const divider =
        !in_group && index + 1 < visible.length && (e.section === null || isAgent(visible[index + 1].target));
      v.drawAgent(
        row_writer,
        // Emoji keep their colors, so a mostly faded row shows the spinner.
        fading !== null && fading > 0.5 && e.tool_active ? { ...e, tool_active: false } : e,
        0,
        y,
        in_group,
        last_in_group,
        divider,
        v.dragged === absolute,
        v.hovered === absolute,
        frame_ms,
        dream,
        mark_visible,
      );
      v.drawGhost(row_writer, e, top);
      finish();
    });
    // A compact row's next line is the next row, so its rename message goes over it last.
    visible.forEach((e, index) => {
      if (e.compact && viewerRef.isPane(e.target))
        v.drawRenameMessage(w, v.renaming(e.target), lands[index] + e.slide, bg("bg"));
    });
    if (v.search !== null && !v.in_column) v.line(w, v.rows - 1, i18n.t`↑↓  ↵ jump  Esc back`, panel);
    const t = v.thumb();
    if (t)
      for (let row = t.start; row < t.start + t.len; row++)
        w.write(w.cup(v.middle() + 3 + row, v.width) + v.thumbStyle("agents") + "┃");
    w.write("\x1b[0m");
  }
  drawAgent(
    w: Writer,
    e: Entry,
    x: number,
    y: number,
    grouped: boolean,
    last_in_group: boolean,
    divider: boolean,
    ghost: boolean,
    hovered: boolean,
    now_ms: number,
    dream: corgiAnimation.Dream | null,
    mark_visible = true,
  ): void {
    const v = this;
    // In selection mode, color denotes marks; the bar or rail still shows focus.
    const selected = ghost || e.marked === true || (e.focused && v.selection === null);
    const background = selected ? colors.selected : hovered ? hover_rgb : colors.bg;
    const row_bg = selected ? selected_bg : hovered ? hover_bg : bg("bg");
    const rows = View.height(e);
    for (let row = 0; row < rows; row++) {
      if (y + row >= v.listEnd()) break;
      w.write(`${w.cup(y + row + 1, x + 1)}\x1b[0m${row_bg}`);
      w.splat(" ", v.width - 1);
    }
    if (grouped) {
      // The guide sits in the margin column, so agent text keeps its columns.
      // Beside the selected agent it turns heavy and accented, without a gap,
      // and spans both rows even at the end of a group.
      const rail = e.focused ? new Style({ fg: "accent" }).sgr() : new Style({ fg: "line" }).sgr();
      const branch = e.focused ? "┣" : last_in_group ? "╰" : "├";
      const through = e.focused || !last_in_group;
      w.write(`${w.cup(y + 1, x + 1)}${rail}${row_bg}${branch}`);
      if (through && rows > 1 && y + 1 < v.listEnd()) w.write(`${w.cup(y + 2, x + 1)}${e.focused ? "┃" : "│"}`);
      w.write(`\x1b[0m${row_bg}`);
    }
    const dot = indicator(e, selected);
    // At work but waiting on the user: its name takes the needs-input color.
    const waits = e.section !== null && (e.state === "blocked" || e.attention === "needs_input");
    w.write(`${w.cup(y + 1, x + 2)}\x1b[22m${dot.color}${dot.icon}`);
    const lead = v.nameLead(e);
    const room = v.width - 2 - lead;
    const brand = lead > 4 && e.provider ? brandOf(e.provider) : null;
    if (brand && v.brand_marks && mark_visible && y < v.listEnd()) v.brand_marks(brand, w.column + x + 3, y);
    // Within a group, a dotted line under the text separates agents. Only
    // Kitty-graphics hosts get it; elsewhere the style could degrade to a
    // solid underline, so those terminals get no separator at all.
    const dotted = grouped && !last_in_group && v.supports_kitty_graphics;
    // A starred row outside a group's rail takes a gold edge and divider.
    const gilded = e.starred && !grouped;
    const line = ghost
      ? ghost_underline
      : dotted
        ? dotted_underline
        : divider
          ? gilded
            ? star_underline
            : rule_underline
          : "";
    // Dotted lines start under the name, leaving the guide and activity clear.
    const underline_x = dotted ? 5 : 2;
    const compacting = e.state === "working" && e.compacting;
    // Without sleeping corgis, a dim Z marks an idle agent; unseen ones are
    // brighter. Selected rows take muted, as faint is too dim on them.
    const napping = e.state === "idle" && v.corgi_intensity === 0;
    const activity_color = selected
      ? "\x1b[22m" + fg("muted")
      : napping && e.attention !== "finished"
        ? "\x1b[22m" + nap_fg
        : "\x1b[22m" + fg("faint");
    const context = contextFigure(e, compacting && !e.compact, background);
    const notes = noteLabel(e);
    const badge = subagentBadge(e.subagents, e.children);
    const badge_width = displayWidth(badge);
    // A compact row has no activity line, so its subagents sit after the name.
    const inline_badge = e.compact && badge_width > 0;
    const compact_compaction = e.compact && compacting;
    const figure = compact_compaction ? null : context;
    const details = rowRight(e, figure);
    const compaction = compact_compaction ? compactCompactionWidth(sat(room, details)) : 0;
    const figure_width = figure ? displayWidth(figure.text) : 0;
    const rename = viewerRef.isPane(e.target) ? v.renaming(e.target) : null;
    const started = e.compacting_since > 0 ? e.compacting_since / 1000 : undefined;
    const compaction_presentation =
      compaction > 0 ? corgiAnimation.observe(animationKey(e), "herding", now_ms, started) : null;
    const compaction_age = now_ms - (compaction_presentation?.herd_started_ms ?? now_ms);
    const unpack =
      compaction_presentation && rename === null && compaction_age < corgiAnimation.unpack_ms
        ? corgiAnimation.unpack(compaction, Math.max(0, compaction_age), context, background)
        : null;
    const occupied = unpack?.width ?? compaction;
    const compaction_space = occupied > 0 ? occupied + 1 : 0;
    const notes_right = nameRight(e, figure) + compaction_space,
      right = details + compaction_space;
    const name_style = waits
      ? "\x1b[1m" + fg("warm")
      : dot.unread || (grouped && e.focused)
        ? "\x1b[1m" + fg("strong")
        : "\x1b[22m" + fg("text");
    // Outside the starred section, a star before the name marks it, in gold.
    const star = rename === null && showStar(e) && sat(room, right) > 3;
    w.write(`${w.cup(y + 1, x + lead + 1)}${star ? "\x1b[1m" + fg("gold") + "★ " : ""}${name_style}`);
    if (rename !== null) {
      v.drawField(w, rename, x + lead, y, sat(room, right));
      w.write(row_bg);
    } else if (star) writeEllipsis(w, rowTitle(e), sat(room, right + 2));
    else writeEllipsis(w, agentName(e), sat(room, right));
    w.write("\x1b[22m");
    // Unsent review notes wait for the user, so they take warm.
    if (notes.length > 0 && room > right + 4)
      w.write(`${w.cup(y + 1, x + v.width - notes_right)}\x1b[1m${fg("warm")}${notes}\x1b[22m`);
    if (figure) {
      w.write(w.cup(y + 1, x + v.width - 1 - figure_width));
      w.write(fgRgb(figure.color));
      w.write(figure.text);
    }
    if (e.compact) {
      if (inline_badge && room > right + 2) {
        const color = e.subagents.blocked > 0 ? fg("warm") : fg("accent");
        w.write(`${w.cup(y + 1, x + v.width - right)}${color}${badge}`);
      }
      if (unpack) {
        if (e.exit === null) v.animate?.(now_ms + 40);
        for (const cell of unpack.cells)
          w.write(`${w.cup(y + 1, x + v.width - 1 - cell.right)}${fgRgb(cell.color)}${cell.glyph}`);
      } else if (compaction_presentation) {
        w.write(w.cup(y + 1, x + v.width - 1 - compaction));
        if (compaction >= corgiAnimation.herdWidth()) {
          w.write(
            compaction_presentation.writeHerding(
              compaction,
              now_ms - corgiAnimation.unpack_ms,
              started === undefined ? undefined : { text: elapsed(compaction_age), tone: selected ? "muted" : "faint" },
            ),
          );
        } else {
          w.write(activity_color + corgiAnimation.spinner(true, now_ms));
          if (compaction > 1) w.write(` ${fg("text")}${i18n.t`Compacting…`}`);
        }
      }
      w.write("\x1b[24;59m");
      v.drawBar(w, e, x, y, rows, ghost, grouped, gilded, row_bg);
      return;
    }
    const detail = rowDetail(e, now_ms);
    const detail_room = sat(room, badge_width + (badge_width > 0 ? 1 : 0));
    const animation_key = animationKey(e);
    const mode = corgiMode(e, v.corgi_intensity, detail_room);
    const herding = mode === "herding";
    const detail_text = detail.length === 0 ? "" : directoryLabel(detail, null, 512);
    const activity = corgiAnimation.activityGlyph(activityKind(e, v.corgi_intensity), now_ms);
    // Underline the existing second row, including its padding, without
    // consuming another terminal row or changing the entry hit area.
    w.write(`${w.cup(y + 2, x + underline_x)}${line}`);
    w.splat(" ", v.width - 1 - underline_x);
    w.write(
      `${w.cup(y + 2, x + 2)}${dotted ? "\x1b[24m" : ""}${activity_color}${activity}${w.cup(y + 2, x + 5)}${dotted ? line : ""}` +
        fg("text"),
    );
    const presentation = corgiAnimation.observe(animation_key, mode, now_ms, started);
    if (v.corgi_intensity === 0 && !herding) presentation?.hide();
    // Unseen and focused naps stay bright; only the list's dreamer puffs.
    const sleep = new corgiAnimation.Sleep({
      background,
      intensity: v.corgi_intensity,
      bright: e.focused || e.attention === "finished",
      selected,
      puff_ms: dream && dream.key === animation_key ? dream.puff_ms : null,
    });
    if (mode === "herding") {
      w.write(presentation!.writeHerding(detail_room, now_ms));
    } else if (mode !== "content") {
      w.write(presentation!.writeCorgi(detail_room, now_ms, e.state === "working", sleep));
    } else {
      // Lifecycle signals (blocked/ended/etc.) must be immediate.
      // Interrupts already switch straight to the sleeping mode.
      if (e.state !== "working" && presentation) presentation.skipReveal();
      // No detail stays blank; directoryLabel would print "?" for it.
      if (presentation !== null && presentation.reveal_started_ms !== null) {
        w.write(presentation.writeCorgi(detail_room, now_ms, e.state === "working", sleep));
        w.write(w.cup(y + 2, x + 5) + fg("text"));
        writeRevealedDetail(
          w,
          detail_text,
          detail_room,
          presentation.revealedColumns(detail_room, now_ms),
          presentation.revealPosition(detail_room, now_ms),
        );
      } else writeEllipsis(w, detail_text, detail_room);
    }
    // Once the corgi has curled up, the compaction's time so far sits at the right.
    const took = herding && e.compacting_since > 0 ? elapsed(now_ms - e.compacting_since / 1000) : "";
    const took_width = displayWidth(took);
    if (
      took_width > 0 &&
      displayWidth(detail) + 1 + took_width <= detail_room &&
      presentation!.herded(detail_room, now_ms)
    )
      w.write(`${w.cup(y + 2, x + 5 + detail_room - took_width)}${selected ? fg("muted") : fg("faint")}${took}`);
    if (badge_width > 0) {
      const color = e.subagents.blocked > 0 ? fg("warm") : fg("accent");
      w.write(`${w.cup(y + 2, x + v.width - 1 - badge_width)}${color}${badge}`);
    }
    w.write("\x1b[24;59m");
    v.drawBar(w, e, x, y, rows, ghost, grouped, gilded, row_bg);
    v.drawRenameMessage(w, rename, y, row_bg);
  }
  /** Without the group rail, the focused agent takes the active workspace's bar. */
  private drawBar(
    w: Writer,
    e: Entry,
    x: number,
    y: number,
    rows: number,
    ghost: boolean,
    grouped: boolean,
    gilded: boolean,
    row_bg: string,
  ): void {
    const bar = ghost ? ghost_bar : e.focused && !grouped ? active_bar : gilded ? row_bg + star_trim + "▏" : "";
    if (bar.length > 0) for (let row = 0; row < rows; row++) w.write(`${w.cup(y + row + 1, x + 1)}${bar}\x1b[0m`);
  }
  private drawRenameMessage(w: Writer, rename: RenameState | null, y: number, row_bg: string): void {
    if (rename === null || rename.message === null) return;
    const below = y + 1 < this.drawEnd(this.badge("below"));
    this.drawMessage(w, rename.message, below ? y + 1 : y - 1, below ? row_bg : bg("bg"));
  }
  private linkPaneBadge(label: string) {
    const text = ellipsis(label, Math.floor(sat(this.width, 6) / 2));
    return { start: this.width - 2 - displayWidth(text), text };
  }
  private drawWorkspaceLink(
    w: Writer,
    y: number,
    e: Entry,
    url: string,
    ws: WorkspaceEntry,
    hovered: boolean,
    last: boolean,
  ) {
    const background = e.focused || hovered ? selected_bg : ws.active ? workspace_active_bg : workspace_card_bg;
    const rail = ws.active ? workspace_active_chevron + "┃" : workspace_rail + "│";
    const rule = last ? (ws.active ? workspace_active_underline : workspace_underline) : "";
    w.write(w.cup(y + 1, 1) + "\x1b[0m" + background + rail + rule);
    w.splat(" ", sat(this.width, 2));
    const opens = linkTarget(ws, url);
    w.write(w.cup(y + 1, 3));
    if (opens) w.write(`\x1b]8;;${opens}\x1b\\`);
    const attention = e.attention === "needs_input";
    w.write((attention ? fg("warm") + "!" : fg("accent") + "↗") + " " + fg(attention ? "warm" : "text"));
    const badge = e.link_pane && this.linkPaneBadge(e.link_pane.label);
    const room = badge ? sat(badge.start, 5) : sat(this.width, 6);
    // Keep the port visible when the loopback hostname would crowd it out.
    const label = badge && displayWidth(e.name) > room ? e.name.replace(/^localhost:(?=\d+$)/, ":") : e.name;
    writeEllipsis(w, label, room);
    if (opens) w.write("\x1b]8;;\x1b\\");
    if (badge) w.write(w.cup(y + 1, badge.start + 1) + bg("surface") + fg("text") + badge.text);
    w.write("\x1b[0m");
  }
  /** A workspace or worktree group's header. A worktree's under a workspace
   * branches off the workspace's rail with `lead`; a ghost's leaves that
   * column to the outline. `stuck` marks the lowest pinned header. */
  drawHeader(
    w: Writer,
    e: Entry,
    y: number,
    lead: string,
    stuck: boolean,
    ws?: WorkspaceEntry,
    has_children = false,
    ghost = false,
    underline_card = true,
  ): void {
    const v = this;
    const g = e.group;
    const compact_group = e.compact && isGroup(e.target);
    const selected = e.focused || (compact_group && g.current);
    // Compact workspace blocks take a subtle accent-tinted card shade, stronger when current.
    // A dragged workspace takes the selected tint and strong underline, like a dragged agent row.
    const row_bg = ghost
      ? selected_bg
      : compact_group
        ? selected
          ? workspace_active_bg
          : workspace_card_bg
        : selected
          ? selected_bg
          : bg("bg");
    const card_rule = ghost
      ? ghost_underline
      : compact_group
        ? selected
          ? workspace_active_underline
          : workspace_underline
        : rule_underline;
    // Pinned, it underlines its bottom row where the list scrolls beneath (line 2 for compact groups).
    w.write(`${w.cup(y + 1, 1)}\x1b[0m${row_bg}${stuck && !compact_group ? card_rule : ""}`);
    w.splat(" ", v.width - 1);
    if (lead.length > 0) w.write(w.cup(y + 1, 1) + fg("line") + lead);
    const arrow_x = lead.length;
    const arrow_color = ghost
      ? fg("strong")
      : compact_group
        ? selected
          ? workspace_active_chevron
          : workspace_chevron
        : fg("muted");
    w.write(w.cup(y + 1, arrow_x + 1) + arrow_color + (g.folded ? "▸" : "▾"));
    // Workspace headers show active and unread counts; worktree headers include idle agents as in the overview.
    const flagged_links =
      compact_group && g.folded && ws ? workspaceLinks(ws).filter(link => link.needs_attention).length : 0;
    const bars = isGroup(e.target) ? workspaceHistogram(g, flagged_links) : histogram(g);
    const status_width = bars.reduce((n, [text]) => n + displayWidth(text), 0);
    const status_x = sat(v.width, status_width > 0 ? status_width + 2 : 1);
    if (status_width > 0) {
      w.write(w.cup(y + 1, status_x + 1));
      for (const [text, token, bold] of bars) w.write((bold ? "\x1b[1m" : "\x1b[22m") + fg(token) + text);
      w.write("\x1b[22m");
    }
    let name_x = arrow_x + 2;
    if (isHeading(e.target) && "worktree" in e.target) {
      w.write(w.cup(y + 1, name_x + 1) + fg("faint") + "⌥");
      name_x += 2;
    }
    // Name and its machine's, then a rule that leaves one space on each side.
    const text = directoryLabel(e.name, null, 160);
    const room = sat(status_x, name_x + 3);
    // The machine's name takes at most half the room, as on workspace rows.
    const machine_room = Math.floor(room / 2);
    const machine = g.machine && machine_room > 4 ? `  ${ellipsis(g.machine, machine_room - 2)}` : "";
    const name_room = room - displayWidth(machine);
    // A stale name fades with idle time, as in the workspace list; the current,
    // a selected or a dragged one stays readable.
    const stale = selected || ghost ? undefined : workspaceTint.look(0, 0).section.stale_inks[(g.stale_step ?? 0) - 1];
    w.write(`${w.cup(y + 1, name_x + 1)}\x1b[1m${g.current ? fg("strong") : (stale ?? fg("text"))}`);
    writeEllipsis(w, text, name_room);
    let name_end = name_x + Math.min(displayWidth(text), name_room);
    if (machine) {
      w.write("\x1b[22m" + fg("muted") + machine);
      name_end += displayWidth(machine);
    }
    // The compact tree has no rule, so its machines' lines stand out.
    if (!e.compact && status_x > name_end + 2) {
      // A heavy, bright rule so each header stands out from its agents; a
      // worktree inside a workspace takes a thin one.
      w.write(`${w.cup(y + 1, name_end + 2)}\x1b[22m` + (lead.length > 0 ? fg("line") : fg("muted")));
      w.write((lead.length > 0 ? "─" : "━").repeat(Math.max(0, status_x - 1 - (name_end + 1))));
    }
    if (compact_group) {
      w.write(`${w.cup(y + 2, 1)}\x1b[0m${row_bg}`);
      if (has_children)
        w.write(
          `${ghost ? fg("strong") : selected ? workspace_active_chevron : workspace_rail}${ghost || selected ? "┃" : "│"}`,
        );
      if (underline_card) w.write(card_rule);
      w.splat(" ", sat(v.width - 1, has_children ? 1 : 0));
      if (ws) {
        const git_range = compactGitRange(v, ws, false);
        if (git_range) {
          w.write(`${w.cup(y + 2, git_range.start + 1)}${gitColor(ws.git_push.phase)}`);
          writeClipped(w, git_range.label, git_range.width);
        }
        const wt_range = compactWorktreeRange(v, ws);
        if (wt_range) {
          w.write(`${w.cup(y + 2, wt_range.start + 1)}${fg("muted")}`);
          writeEllipsis(w, worktreeLabel(ws), wt_range.width);
        }
      }
    }
    w.write("\x1b[22;24;59m");
  }
  /** An activity section's header: its chevron over the status glyphs of
   * its rows, then its glyph, name and count centered between two rules:
   * " ▾ ━━━━━ ▶ working 3 ━━━━━". Starred's is gold. */
  drawSection(w: Writer, e: Entry, kind: SectionKind, y: number, stuck: boolean): void {
    const v = this;
    const look = sections[kind];
    const gold = kind === "starred";
    const row_bg = e.focused ? selected_bg : bg("bg");
    w.write(`${w.cup(y + 1, 1)}\x1b[0m${row_bg}${stuck ? rule_underline : ""}`);
    w.splat(" ", v.width - 1);
    w.write(`${w.cup(y + 1, 2)}${gold ? star_trim : fg("faint")}${e.group.folded ? "▸" : "▾"}`);
    // The rules run from past the chevron to the last column.
    const label = gold ? fg("gold") : e.focused ? fg("strong") : fg("text");
    writeSectionTitle(w, y, 4, sat(v.width, 4), look, e.group.agents, label, gold);
    w.write("\x1b[22;24;59m");
  }
  /** A worktree's rows in a section, or a workspace's in "all": " ⌥  release ┄┄┄┄". */
  drawSubhead(w: Writer, e: Entry, y: number, stuck: boolean): void {
    const v = this;
    const row_bg = e.focused ? selected_bg : bg("bg");
    w.write(`${w.cup(y + 1, 1)}\x1b[0m${row_bg}${stuck ? rule_underline : ""}`);
    w.splat(" ", v.width - 1);
    // Among starred rows it keeps their gold edge.
    if (isSubhead(e.target) && e.target.section === "starred") w.write(`${w.cup(y + 1, 1)}${star_trim}▏`);
    if (e.group.branch) w.write(`${w.cup(y + 1, 2)}${fg("faint")}⌥`);
    w.write(`${w.cup(y + 1, 5)}${e.focused ? fg("muted") : fg("faint")}`);
    const room = sat(v.width, 8);
    const text = directoryLabel(e.name, null, 160);
    writeEllipsis(w, text, room);
    const end = 4 + Math.min(displayWidth(text), room);
    if (v.width - 2 > end + 1) w.write(`${w.cup(y + 1, end + 2)}${fg("line")}${"┄".repeat(v.width - 2 - end - 1)}`);
    w.write("\x1b[22;24;59m");
  }
  drawGhost(w: Writer, e: Entry, y: number): void {
    if (!e.worktree?.ghost) return;
    const style = new Style({ fg: "faint", bg: "bg" }).sgr(),
      height = View.height(e),
      right = this.width - 2;
    for (let row = y; row < Math.min(y + height, this.listEnd()); row++) {
      w.write(`${w.cup(row + 1, 1)}${style}┊${w.cup(row + 1, right + 1)}┊`);
    }
    if (isHeading(e.target) && "worktree" in e.target) w.write(`${w.cup(y + 1, 1)}${style}╭${"┄".repeat(right - 1)}╮`);
    if (e.worktree.end && y + height <= this.listEnd())
      w.write(`${w.cup(y + height, 1)}${style}╰${"┄".repeat(right - 1)}╯`);
  }
  scopeStart(): number {
    if (this.framed()) return this.lists().scopeStart() + lists_x;
    // Compact headers keep one cell for the name and one for the arrow.
    return displayWidth(this.scopeHeading()) + (this.width >= 22 ? 3 : 2);
  }
  private scopeHeading(): string {
    return ellipsis(
      i18n.t`agents`,
      sat(this.width, displayWidth(newAgentLabel(this.width)) + (this.width >= 22 ? 7 : 5)),
    );
  }
  scopeArrow(): string {
    if (this.framed()) return this.lists().scopeArrow();
    return this.width >= 22 && (!this.compact || this.width >= 28) ? " ▾" : "▾";
  }
  scopeQualifier(): string {
    if (this.framed()) return this.lists().scopeQualifier();
    const room = sat(
      sat(this.width, displayWidth(newAgentLabel(this.width)) + 3),
      this.scopeStart() - 1 + displayWidth(this.scopeArrow()),
    );
    const out = new Writer();
    writeEllipsis(out, directoryLabel(this.scope_label, null, 160), room);
    // The qualifier is written into a 163-byte buffer.
    return out.buffered();
  }
  drawScope(w: Writer): void {
    const v = this;
    if (v.middle() >= v.rows - 1) return;
    w.write(`${w.cup(v.middle() + 1, 2)}\x1b[1m` + fg("strong"));
    // Stop before the New button's leading space.
    w.write(v.scopeHeading());
    const qualifier = v.scopeQualifier();
    if (qualifier.length > 0) {
      w.write("\x1b[22m" + fg("faint") + (v.width >= 22 ? ": " : " ") + "\x1b[1m" + fg("muted"));
    }
    w.write(w.cup(v.middle() + 1, v.scopeStart() + 1) + qualifier + "\x1b[22m" + fg("faint") + v.scopeArrow());
  }
  line(w: Writer, y: number, text: string, style: string): void {
    if (y >= this.rows) return;
    w.write(`${w.cup(y + 1, 2)}${style}`);
    writeClipped(w, text, this.width - 3);
  }
}
const mod = (a: number, b: number) => ((a % b) + b) % b;
/** Context colors for the row figure and the card's meter: muted, warm from
 * 70% of the way to compaction, hot from 85%, faded into the background while
 * the agent compacts. */
export function contextColor(
  band: "calm" | "near" | "high",
  compacting: boolean,
  background: palette.Rgb,
): palette.Rgb {
  const tone = band === "calm" ? colors.muted : band === "near" ? colors.warm : colors.hot;
  return compacting ? mix(tone, background, 60) : tone;
}
/** Context appears on the name line only near compaction. */
function contextFigure(
  e: Entry,
  compacting: boolean,
  background: palette.Rgb,
): { text: string; color: palette.Rgb } | null {
  if (e.state === "done") return null;
  const band = e.context.band();
  if (band === null || band === "calm") return null;
  const percent = BigInt(e.context.percent());
  const text = `${percent < 999n ? percent : 999n}%`;
  return { text, color: contextColor(band, compacting, background) };
}
/** A workspace row's name, safe to print. */
function workspaceName(ws: WorkspaceEntry): string {
  return directoryLabel(ws.name, null, 4097);
}
const archivedSuffix = () => i18n.t` (archived)`;
/** The fewest columns a rename field takes, so a short name still makes a
 * target for the double-click. */
const rename_min_columns = 8;
/** The columns a rename field takes in `room` for text `width` columns wide:
 * the text, the caret after it and one spare column. */
function renameColumns(width: number, room: number): number {
  return Math.min(room, Math.max(rename_min_columns, width + 2));
}
/** The columns an open rename field's text takes, or its fallback name's
 * while the text is empty. */
function renameTextWidth(state: RenameState): number {
  const field = state.field;
  return field.len > 0 ? displayWidth(field.raw()) : displayWidth(directoryLabel(state.fallback, null, 160));
}
/** A row needs its own star when no starred heading labels it. */
function showStar(e: Entry): boolean {
  return e.starred && (e.compact || e.section !== "starred");
}
function agentName(e: Entry): string {
  return (showStar(e) ? "★ " : "") + rowTitle(e);
}
/** Unsent review notes on the name line, as "2 notes". */
function noteLabel(e: Entry): string {
  const count = e.notes;
  return count > 0 ? (count === 1 ? i18n.t`${count} note` : i18n.t`${count} notes`) : "";
}
/** Columns right of an agent's name: `nameRight`, and on a compact row its subagent badge. */
function rowRight(e: Entry, figure: { text: string } | null): number {
  const badge = e.compact ? displayWidth(subagentBadge(e.subagents, e.children)) : 0;
  return nameRight(e, figure) + (badge > 0 ? badge + 1 : 0);
}
/** Leave room for the title and a gap before the compact row's animation. */
function compactCompactionWidth(room: number): number {
  if (room < 2) return 0;
  const available = room - 5;
  const herd = corgiAnimation.herdWidth();
  if (available >= herd) return herd;
  const label = 2 + displayWidth(i18n.t`Compacting…`);
  return available >= label ? label : 1;
}
/** The columns the context figure and the notes take at the name line's right. */
function nameRight(e: Entry, figure: { text: string } | null): number {
  const figure_width = figure ? displayWidth(figure.text) : 0;
  const notes = noteLabel(e);
  return figure_width + (figure_width > 0 ? 1 : 0) + (notes.length > 0 ? displayWidth(notes) + 1 : 0);
}
export function animationKey(e: Entry): string {
  if (isAgent(e.target)) return e.target;
  if (!isAgent(e.target) && "asleep" in e.target) return `asleep:${e.target.asleep}`;
  throw Error("unreachable");
}
function subagentBadge(status: Subagents, children: number): string {
  const running = compactCount(status.running);
  const blocked = compactCount(status.blocked);
  if (status.blocked > 0) return status.running > 0 ? `↳${running} !${blocked}` : `↳!${blocked}`;
  if (status.running > 0) return `↳${running}`;
  if (children > 0) return `↳${compactCount(children)}`;
  return "";
}

/** Each visible machine group has its own hover target, including repeated groups. */
export function machineHeaderAt(v: View, x: number, y: number): { machine: string; rect: Rect } | null {
  if (v.framed()) {
    const header = machineHeaderAt(v.lists(), x - lists_x, y);
    if (header) header.rect.x += lists_x;
    return header;
  }
  if (v.compact) {
    if (v.columns !== null) {
      const split = v.columnSplit();
      const col: 0 | 1 = x >= split ? 1 : 0;
      const header = machineHeaderAt(v.colView(col), col === 0 ? x : x - split, y);
      if (header && col === 1) header.rect.x += split;
      return header;
    }
    if (!v.width || x < 0 || x >= v.width - 1 || y < v.middle() + 2 || y >= v.drawEnd(v.badge("below"))) return null;
    const found = v.hit(x, y);
    if (found.tag !== "entry" || found.entry >= v.entries.length) return null;
    const e = v.entries[found.entry];
    if (!isMachine(e.target) || e.exit !== null) return null;
    return { machine: e.target.machine, rect: new Rect(0, y, v.width - 1, 1) };
  }
  if (!v.width || x < 1 || x >= v.width - 1 || y >= v.workspaceEnd()) return null;
  for (let i = v.workspace_offset; i < v.workspace_offset + v.workspaceCapacity(); i++)
    if (v.workspaceHeader(i) && y === v.workspaceY(i) - 1)
      return { machine: v.workspace_machines[i], rect: new Rect(1, y, v.width - 2, 1) };
  return null;
}

/** Resource hover stays on the third workspace row. Clicks and drags on that
 * row select the workspace, just like its title and status rows. */
export function resourceAt(v: View, workspaces: WorkspaceEntry[], x: number, y: number): WorkspaceEntry | null {
  if (v.framed()) return resourceAt(v.lists(), workspaces, x - lists_x, y);
  if (v.workspaceRows() < 3 || v.width === 0 || x < 1 || x >= v.width - 2 || y < 4 || y >= v.workspaceEnd())
    return null;
  const i = v.workspaceAt(y, 2);
  if (i === null || i >= workspaces.length) return null;
  const ws = workspaces[i];
  if (ws.unavailable) return null;
  if (!resourceCardFits(v)) return null;
  for (let reading = 0; reading < 3; reading++) if (shownReading(v.resources, ws.resources, reading)) return ws;
  return null;
}
/** In the compact tree, a workspace's line opens its readings card, as its
 * readings row does in the full sidebar. */
export function compactResourceAt(
  v: View,
  entries: Entry[],
  workspaces: WorkspaceEntry[],
  x: number,
  y: number,
): WorkspaceEntry | null {
  if (worktreeAt(v, workspaces, x, y) !== null || gitActionWorkspace(v, workspaces, null, x, y) !== null) return null;
  const found = v.hit(x, y);
  const e = found.tag === "entry" ? entries[found.entry] : null;
  if (!e?.compact || !isGroup(e.target)) return null;
  const target = e.target;
  const ws = workspaces.find(w => w.id === target.group);
  if (!ws || ws.unavailable || !resourceCardFits(v)) return null;
  for (let reading = 0; reading < 3; reading++) if (shownReading(v.resources, ws.resources, reading)) return ws;
  return null;
}
function resourceCardFits(v: View): boolean {
  return resourceTooltip.geometry(v.cols, v.screen, v.sidebarWidth(), 0) !== null;
}
/** Whether the row shows CPU (0), memory (1) or GPU (2), the last only while
 * the workspace uses one; its place stays reserved on every host.
 * Disk I/O is only in the hover card. */
function shownReading(prefs: { enabled: boolean }, work: Work, reading: number): boolean {
  const available =
    reading === 0 ? work.cpu !== null : reading === 1 ? work.memory !== null : work.gpu_shown && work.gpu !== null;
  return prefs.enabled && available;
}
/** `tinted` rows sit on the selected background, which takes muted or brighter. */
export function drawResources(w: Writer, work: Work, v: View, hovered: boolean, tinted: boolean): void {
  const width = sat(v.width, 3);
  const prefs = v.resources;
  const details =
    resourceCardFits(v) &&
    width >= 2 &&
    (shownReading(prefs, work, 0) || shownReading(prefs, work, 1) || shownReading(prefs, work, 2));
  const hover = details && hovered;
  const normal = hover ? "\x1b[22m" + fg("text") : tinted ? "\x1b[22m" + fg("muted") : "\x1b[22m" + fg("faint");
  if (hover) w.write(selected_bg);
  const readings_width = width - (details ? 2 : 0);
  const values = [cpuText(work.cpu), memoryText(work.memory), v.gpus ? cpuText(work.gpu) : ""];
  const names = [
    ["CPU", "C"],
    [i18n.t`Memory`, i18n.t`Mem`, "M"],
    ["GPU", "G"],
  ];
  const rooms = values.map(
    (_, i) => Math.floor((readings_width * (i + 1)) / values.length) - Math.floor((readings_width * i) / values.length),
  );
  // The longest label that leaves room for a five-character value
  // (1234%, 12.3G) and, before the last, a one-column gap.
  const labels = values.map((_, i) => {
    const choices = names[i];
    return (
      choices.find(name => rooms[i] >= displayWidth(name) + 1 + 5 + (i === values.length - 1 ? 0 : 1)) ??
      choices[choices.length - 1]
    );
  });
  // Three readings shorten together rather than mixing "C" and "GPU".
  if (labels.some((label, i) => label === names[i].at(-1))) labels.forEach((_, i) => (labels[i] = names[i].at(-1)!));
  values.forEach((value, i) => {
    const last = i === values.length - 1;
    const room = rooms[i];
    const label = labels[i];
    if (value.length === 0 || !shownReading(prefs, work, i)) {
      w.splat(" ", room);
      return;
    }
    // Only CPU alerts.
    w.write(i === 0 && work.cpu_pressure ? "\x1b[22m" + fg("warm") : normal);
    w.write(label);
    if (room >= 7) w.write(" ");
    const used = displayWidth(label) + (room >= 7 ? 1 : 0);
    writeClipped(w, value, sat(room, used) - (last ? 0 : 1));
    const printed = used + Math.min(displayWidth(value), sat(room, used) - (last ? 0 : 1));
    w.splat(" ", sat(room, printed));
  });
  if (details) {
    w.write(normal);
    w.write(" ›");
  }
  w.write("\x1b[22m");
}

export function agentAt(v: View, entries: Entry[], x: number, y: number): Entry | null {
  const index = hoverIndexAt(v, entries, x, y);
  return index !== null && isAgent(entries[index].target) ? entries[index] : null;
}
/** The agent or link row that takes the hover tint. */
export function hoverIndexAt(v: View, entries: Entry[], x: number, y: number): number | null {
  const found = v.hit(x, y);
  if (found.tag !== "entry" || found.entry >= entries.length) return null;
  const e = entries[found.entry];
  return e.exit === null && (isAgent(e.target) || isLink(e.target)) ? found.entry : null;
}
/** The workspace under the pointer, by its index in the whole list. */
export function workspaceIndexAt(v: View, x: number, y: number): number | null {
  const found = v.hit(x, y);
  return found.tag === "workspace" ? found.workspace : null;
}

// Fade both the card background and its foreground/underline colors into the
// sidebar panel, or the tint under the card. All cursor positions and glyphs
// stay fixed until removal.
export function writeExit(
  w: Writer,
  frame: string,
  progress: number,
  background: palette.Token | palette.Rgb = "bg",
): void {
  const t = clamp(progress, 0, 1);
  const opacity = 1 - t * t * (3 - 2 * t);
  const ground = typeof background === "string" ? colors[background] : background;
  w.write(recolor(frame, (_, value, n) => Math.round(ground[n] + (value - ground[n]) * opacity)));
}
/** Tints the backgrounds in `frame` toward accent, as far as `amount`. */
export function writeTint(w: Writer, frame: string, amount: number): void {
  w.write(
    recolor(frame, (prefix, value, n) =>
      prefix === "48;2;" ? Math.round(value + (colors.accent[n] - value) * amount) : value,
    ),
  );
}
/** `frame` with each truecolor channel replaced by `channel`'s answer. */
function recolor(frame: string, channel: (prefix: string, value: number, n: number) => number): string {
  let i = 0;
  let out = "";
  while (i < frame.length) {
    if (frame.startsWith("\x1b[", i)) {
      let end = i + 2;
      while (end < frame.length && (frame.charCodeAt(end) < 0x40 || frame.charCodeAt(end) > 0x7e)) end++;
      if (end < frame.length && frame[end] === "m") {
        out += "\x1b[";
        let p = i + 2;
        while (p < end) {
          const params = frame.slice(p, end);
          const prefix = ["38;2;", "48;2;", "58:2::"].find(candidate => params.startsWith(candidate)) ?? null;
          if (prefix !== null) {
            const separator = prefix[2] === ":" ? ":" : ";";
            let cursor = p + prefix.length;
            const color = [0, 0, 0];
            let valid = true;
            for (let n = 0; n < 3; n++) {
              const start = cursor;
              while (cursor < end && frame.charCodeAt(cursor) >= 48 && frame.charCodeAt(cursor) <= 57) cursor++;
              const digits = frame.slice(start, cursor);
              const value = digits.length > 0 ? Number(digits) : NaN;
              if (!(value >= 0 && value <= 255)) {
                valid = false;
                break;
              }
              color[n] = channel(prefix, value, n);
              if (n < 2) {
                if (cursor >= end || frame[cursor] !== separator) {
                  valid = false;
                  break;
                }
                cursor++;
              }
            }
            if (valid) {
              out += `${prefix}${color[0]}${separator}${color[1]}${separator}${color[2]}`;
              p = cursor;
              continue;
            }
          }
          out += frame[p];
          p++;
        }
        out += "m";
        i = end + 1;
        continue;
      }
    }
    out += frame[i];
    i++;
  }
  return out;
}
function statusPart(w: Writer, text: string, style: string, room: { value: number }): void {
  w.write("\x1b[22m");
  w.write(style);
  writeClipped(w, text, room.value);
  room.value = sat(room.value, displayWidth(text));
}
// Clip the final (already ellipsized) text, so the ellipsis does not move with
// the wipe. Opaque padding covers the old dog even for a short/empty label.
export function writeRevealedDetail(
  w: Writer,
  text: string,
  room: number,
  revealed: number,
  edge: number | null,
): void {
  const final = new Writer();
  writeEllipsis(final, text, room);
  let used = 0;
  const limit = Math.min(room, revealed);
  for (const ch of final.buffered()) {
    const width = codepointWidth(ch.codePointAt(0)!);
    if (used + width > limit) break;
    if (edge !== null) {
      // The three cells behind the edge brighten continuously between
      // column steps; smoothstep avoids a sudden brightness jump.
      const t = clamp((edge - (used + width)) / corgiAnimation.Presentation.reveal_feather, 0, 1);
      const amount = t * t * (3 - 2 * t);
      const dim = colors.faint;
      const bright = colors.text;
      const color = dim.map((from, i) => zigRound(from + (bright[i] - from) * amount)) as palette.Rgb;
      w.write(fgRgb(color));
    }
    w.write(ch);
    used += width;
  }
  w.splat(" ", limit - used);
  if (edge !== null) w.write(fg("text"));
}

// OSC 8 belongs to the outer terminal: its usual link gesture opens the URL.
export function drawPorts(w: Writer, ws: WorkspaceEntry, width: number, divider: boolean): void {
  portLine(w, ws, width, null, divider);
}
function gitColumn(workspaces: WorkspaceEntry[]): number {
  let width = 4;
  for (const ws of workspaces)
    if (ws.git_ahead !== null && ws.git_ahead !== undefined)
      width = Math.max(width, 1 + displayWidth(compactCount(ws.git_ahead)));
  return width;
}
export function linkRange(v: View, ws: WorkspaceEntry, workspaces: WorkspaceEntry[]): { start: number; end: number } {
  if (v.framed()) {
    const range = linkRange(v.lists(), ws, workspaces);
    return { start: range.start + lists_x, end: range.end + lists_x };
  }
  const count = urlCount(ws);
  const label = portLabel(ws);
  const end = sat(sat(v.width, 2), gitColumn(workspaces));
  const width = count > 0 ? Math.min(displayWidth(label), sat(end, 4)) : 0;
  return { start: end - width, end };
}
/** Coalesce duplicate binds in discovery order, keeping the first available name
 * and any trace reported for the URL. */
export function workspaceLinks<Id>(ws: WorkspaceEntry<Id>) {
  const links = new Map<
    string,
    { url: string; port: number; pane: number | null; name: string; pending: boolean; needs_attention: boolean }
  >();
  for (const endpoint of portEndpoints(ws.ports, ws.id)) {
    const url = endpointUrl(ws, endpoint);
    if (url === null) continue;
    const link = links.get(url) ?? {
      url,
      port: endpoint.port,
      pane: null,
      name: "",
      pending: false,
      needs_attention: false,
    };
    if (endpoint.pane != null && (link.pane === null || (endpoint.needs_attention && !link.needs_attention)))
      link.pane = endpoint.pane;
    link.name ||= endpoint.label ?? "";
    link.pending ||= endpoint.label_pending === true;
    link.needs_attention ||= endpoint.needs_attention === true;
    links.set(url, link);
  }
  return [...links.values()];
}
export function workspaceUrlName<Id>(ws: WorkspaceEntry<Id>, index: number): string {
  return workspaceLinks(ws)[index]?.name ?? "";
}
function workspaceUrlPending<Id>(ws: WorkspaceEntry<Id>, index: number): boolean {
  const link = workspaceLinks(ws)[index];
  return !!link && !link.name && link.pending;
}
/** The link button's name, empty when it has none, or null while inference is
 * still naming it. */
export function portName<Id>(ws: WorkspaceEntry<Id>): string | null {
  const links = workspaceLinks(ws);
  const first = links[0]?.name ?? "";
  const name = links.every(link => link.name === first) ? first : "";
  return !name && links.some(link => !link.name && link.pending) ? null : name;
}
export function portLabel<Id>(ws: WorkspaceEntry<Id>): string {
  const count = urlCount(ws);
  // A name stands alone; without one the button says what it does.
  const name = portName(ws) ?? `${i18n.t`Open `}...`;
  const text = name.length > 0 ? name : i18n.t`Open Link`;
  return count === 1 ? `${text} ↗` : `${text} ↗ ${count}`;
}
/** The color of the `i`th of three dots that say work is under way: they
 * stay in place, and only their brightness travels gently. Quantized to
 * 80ms so idle viewers do not emit a different frame every poll. */
export function pulse(i: number, now_ms: number): palette.Rgb {
  const phase = mod(Math.floor(now_ms / 80) * 80 - i * 160, 1800);
  const glow = phase < 640 ? 320 - Math.abs(phase - 320) : 0;
  return mix(colors.muted, colors.strong, Math.floor((glow * 100) / 320));
}
/** A label still `naming` its link starts "Open ...", its dots pulsing. */
export function writePortLabel(w: Writer, label: string, width: number, naming: boolean, now_ms: number): void {
  if (!naming) return writeClipped(w, label, width);
  const prefix = i18n.t`Open `,
    prefixWidth = displayWidth(prefix);
  writeClipped(w, prefix, width);
  for (let i = 0; i < Math.min(3, sat(width, prefixWidth)); i++) {
    w.write(fgRgb(pulse(i, now_ms)));
    w.write(".");
  }
  w.write(fg("text"));
  const start = prefixWidth + 3;
  if (width > start) writeClipped(w, label.slice(prefix.length + 3), width - start);
}
const glimmer_step_ms = 80;
function writeConnectionGlimmer(w: Writer, label: string, now_ms: number): void {
  const phase = mod(Math.floor(now_ms / glimmer_step_ms) * glimmer_step_ms, 2000) / 2000;
  const center = -4 + (displayWidth(label) + 8) * phase;
  const dim = mix(colors.muted, colors.bg, 50);
  let col = 0;
  for (const ch of label) {
    const width = codepointWidth(ch.codePointAt(0)!);
    const glow = Math.max(0, 1 - Math.abs(col + width / 2 - center) / 4);
    w.write(fgRgb(mix(dim, colors.strong, Math.round(glow * 100))) + ch);
    col += width;
  }
}
function statusMetadataWidth(ws: WorkspaceEntry): number {
  return displayWidth(worktreeLabel(ws)) || displayWidth(compactCount(ws.stats.tools)) + 1;
}
export function worktreeLabel(ws: WorkspaceEntry): string {
  const count = worktrees.linked(ws.worktrees).length;
  return count ? (count === 1 ? i18n.t`${count} worktree` : i18n.t`${count} worktrees`) : "";
}
/** Horizontal span of a compact workspace's git badge on its second line, in `lists()` columns. */
function compactGitRange(
  v: View,
  ws: WorkspaceEntry,
  expanded: boolean,
): { start: number; width: number; label: string } | null {
  const label = gitLabel(ws, expanded).trimStart();
  if (!label) return null;
  const start = 2;
  const room = sat(v.width - 2, start);
  const width = Math.min(displayWidth(label), room);
  return width > 0 ? { start, width, label } : null;
}
/** Horizontal span of a compact workspace's worktree label on its second line, in `lists()` columns. */
function compactWorktreeRange(v: View, ws: WorkspaceEntry): { start: number; width: number } | null {
  const label = worktreeLabel(ws);
  if (!label) return null;
  const git = compactGitRange(v, ws, false);
  const left = git ? git.start + git.width + 1 : 2;
  const end = v.width - 2;
  const room = sat(end, left);
  const width = Math.min(displayWidth(label), room);
  return width > 0 ? { start: end - width, width } : null;
}
export function worktreeBadge(v: View, workspaces: WorkspaceEntry[], id: viewerRef.Workspace): Rect | null {
  if (v.width === 0) return null;
  if (v.compact) {
    const inner = v.lists();
    const base_x = v.framed() ? lists_x : 0;
    if (inner.columns !== null) {
      for (const col of [0, 1] as const) {
        const sub = inner.colView(col);
        const slot = sub.compactWorkspaceSlot(id);
        if (!slot) continue;
        const ws = workspaces.find(row => row.id === id);
        if (!ws || ws.unavailable) return null;
        const range = compactWorktreeRange(sub, ws);
        return range
          ? new Rect(base_x + (col === 1 ? inner.columnSplit() : 0) + range.start, slot.y + 1, range.width, 1)
          : null;
      }
      return null;
    }
    const slot = inner.compactWorkspaceSlot(id);
    if (!slot) return null;
    const ws = workspaces.find(row => row.id === id);
    if (!ws || ws.unavailable) return null;
    const range = compactWorktreeRange(inner, ws);
    return range ? new Rect(base_x + range.start, slot.y + 1, range.width, 1) : null;
  }
  const index = workspaces.findIndex(ws => ws.id === id),
    slot = index - v.workspace_offset;
  if (v.width === 0 || index < 0 || slot < 0 || slot >= v.workspaceCapacity() || v.workspace_collapsed[index])
    return null;
  const width = displayWidth(worktreeLabel(workspaces[index]));
  return width ? new Rect(v.width - 2 - width, v.workspaceY(index) + 1, width, 1) : null;
}
export function worktreeAt(v: View, workspaces: WorkspaceEntry[], x: number, y: number): WorkspaceEntry | null {
  if (v.framed()) return worktreeAt(v.lists(), workspaces, x - lists_x, y);
  if (v.width === 0) return null;
  if (v.compact) {
    if (v.columns !== null) {
      const split = v.columnSplit();
      if (x === split - 1) return null;
      const col: 0 | 1 = x >= split ? 1 : 0;
      return worktreeAt(v.colView(col), workspaces, col === 0 ? x : x - split, y);
    }
    const found = v.compactMetaAt(x, y);
    if (!found) return null;
    const ws = workspaces.find(row => row.id === found.id);
    if (!ws || ws.unavailable) return null;
    const range = compactWorktreeRange(v, ws);
    return range && x >= range.start && x < range.start + range.width ? ws : null;
  }
  if (v.workspaceAt(y, 1) === null) return null;
  const hit = v.hit(x, y);
  if (hit.tag !== "workspace") return null;
  const ws = workspaces[hit.workspace];
  if (ws?.unavailable) return null;
  const width = ws ? displayWidth(worktreeLabel(ws)) : 0;
  return width && x >= v.width - 2 - width && x < v.width - 2 ? ws : null;
}
export function portLink(v: View, workspaces: WorkspaceEntry[], x: number, y: number): string | null {
  return portAt(v, workspaces, x, y)?.url ?? null;
}
export function workspaceUrl<Id>(ws: WorkspaceEntry<Id>, wanted: number): string | null {
  return workspaceLinks(ws)[wanted]?.url ?? null;
}
export function urlCount<Id>(ws: WorkspaceEntry<Id>): number {
  return workspaceLinks(ws).length;
}
export function portWorkspace(v: View, workspaces: WorkspaceEntry[], x: number, y: number): WorkspaceEntry | null {
  return portAt(v, workspaces, x, y)?.workspace ?? null;
}
/** A compact link row opens its own URL. The split sidebar's shared button
 * opens a chooser when the workspace serves several URLs. */
export function portAt(
  v: View,
  workspaces: WorkspaceEntry[],
  x: number,
  y: number,
): { workspace: WorkspaceEntry; url: string | null } | null {
  if (v.framed()) return portAt(v.lists(), workspaces, x - lists_x, y);
  if (v.compact) {
    if (x < 0 || v.width === 0) return null;
    const hit = v.hit(x, y);
    const entry = hit.tag === "entry" ? v.entries[hit.entry] : null;
    if (!entry || entry.exit || !isLink(entry.target)) return null;
    const target = entry.target;
    const workspace = workspaces.find(ws => ws.id === target.workspace && !ws.unavailable);
    return workspace ? { workspace, url: target.url } : null;
  }
  if (v.width === 0 || x < 1) return null;
  const index = v.workspaceAt(y, 0);
  if (index === null || index >= workspaces.length) return null;
  const ws = workspaces[index];
  if (ws.unavailable) return null;
  const link = linkRange(v, ws, workspaces);
  if (x < link.start || x >= link.end) return null;
  return { workspace: ws, url: urlCount(ws) === 1 ? workspaceUrl(ws, 0) : null };
}
function portLine(
  w: Writer | null,
  ws: WorkspaceEntry,
  width: number,
  hitColumn: number | null,
  divider: boolean,
): string | null {
  const count = urlCount(ws);
  if (count === 0) return null;
  const label = portLabel(ws);
  if (count === 1) {
    const target = workspaceUrl(ws, 0)!;
    if (hitColumn !== null && hitColumn < Math.min(displayWidth(label), width)) return target;
    const opens = linkTarget(ws, target);
    if (w && opens) w.write(`\x1b]8;id=corgi-port-${ws.id};${opens}\x1b\\`);
  }
  if (w) {
    w.write("\x1b[4m" + fg("text"));
    writePortLabel(w, label, width, portName(ws) === null, Date.now());
    if (count === 1) w.write("\x1b]8;;\x1b\\");
    w.write("\x1b[24m" + fg("muted"));
    if (divider) w.write(rule_underline);
  }
  return null;
}

/** A row of the agent list's menu: a view choice or a section heading divider. */
type MenuRow = RenderMethod | "unified_heading" | "dual_heading";
const layout_rows: readonly MenuRow[] = [
  "unified_heading",
  "unified_workspace",
  "unified_all",
  "dual_heading",
  "dual_workspace",
  "dual_all",
];
const sort_page_rows = 4;
function selectable(row: MenuRow): row is RenderMethod {
  return row !== "unified_heading" && row !== "dual_heading";
}
export type ScopeHit =
  | { kind: "render"; render: RenderMethod }
  | { kind: "edit"; render: RenderMethod }
  | { kind: "back" }
  | { kind: "brand_icons" }
  | { kind: "sort"; render: RenderMethod; sort: Sort };
export function sortLabel(sort: Sort): string {
  return sort === "activity" ? i18n.t`Adaptive` : i18n.t`Manual`;
}
export const sortOptionsTitle = () => i18n.t`Sidebar options`;
export const brandIconsLabel = () => i18n.t`Show brand icons`;
export const backHeaderLabel = () => ` ← ${i18n.t`back`} `;
/** Inline per-view sort state with a chevron to edit it. */
export function sortSummary(sort: Sort, lit = false): Pick<dropdown.Choice, "note" | "runs"> {
  const tone: palette.Token = lit ? "strong" : "faint";
  if (sort === "manual") {
    const runs: dropdown.Run[] = [
      [i18n.t`Manual`, tone],
      [" ›", tone],
    ];
    return { note: runs.map(([part]) => part).join(""), runs };
  }
  const runs: dropdown.Run[] = [
    [i18n.t`Adaptive`, tone],
    [" ", "faint"],
    [sections.working.glyph, sections.working.token],
    [" ", "faint"],
    [sections.ready.glyph, sections.ready.token],
    [" ", "faint"],
    [sections.idle.glyph, sections.idle.token],
    [" ›", tone],
  ];
  return { note: runs.map(([part]) => part).join(""), runs };
}
/** Hover popover under the agents header for choosing a view and editing each view's sticky sort order. */
export class ScopeMenu {
  pinned = false;
  hovered: RenderMethod | null = null;
  hovered_sort = false;
  editing: RenderMethod | null = null;
  edit_hovered: Sort | "brand_icons" | null = null;
  transition = new Slide();
  constructor(fields: Partial<ScopeMenu> = {}) {
    Object.assign(this, fields);
  }
  /** Under the agents header, or moved up as far as it must to fit. */
  static bounds(side: View, cols: number, rows: number, editing = false): Rect {
    const agents = side.agents(),
      wide = Math.max(sat(agents.width, 2 + lists_x), scope_menu_width),
      width = Math.min(cols, side.band ? scope_menu_width : wide),
      x = Math.min(side.agentsX() + 1 + lists_x, cols - width);
    const height = Math.min((editing ? sort_page_rows : layout_rows.length) + 2, sat(rows, 1));
    const y = Math.min(agents.middle() + 1, sat(sat(rows, 1), height));
    return new Rect(x, y, width, height);
  }
  bounds(side: View, cols: number, rows: number): Rect {
    return ScopeMenu.bounds(side, cols, rows, this.editing !== null);
  }
  /** The top-border ` ← back ` hit span on the sort-options page, in 0-based cells. */
  static backSpan(b: Rect): { x: number; w: number } | null {
    const w = displayWidth(backHeaderLabel());
    return b.w >= w + 4 ? { x: b.x + 2, w } : null;
  }
  /** The 0-based x column where a view row's inline sort/chevron hit target begins. */
  static sortHitX(b: Rect, render: RenderMethod, sort: Sort): number {
    const text = isAllScope(render) ? i18n.t`All agents` : i18n.t`By Workspace`,
      note = sortSummary(sort).note,
      room = Math.max(0, b.w - 8),
      note_room = Math.max(0, room - Math.min(displayWidth(text), Math.ceil(room / 2)) - 2);
    return b.x + b.w - 2 - Math.min(displayWidth(note), note_room) - 1;
  }
  hit(side: View, cols: number, rows: number, x: number, y: number, sorts?: SidebarSorts): ScopeHit | null {
    const b = this.bounds(side, cols, rows);
    if (this.editing !== null) {
      if (b.h < sort_page_rows + 2) return null;
      const back = ScopeMenu.backSpan(b);
      if (back && y === b.y && x >= back.x && x < back.x + back.w) return { kind: "back" };
      if (x <= b.x || x + 1 >= b.x + b.w || y <= b.y || y + 1 >= b.y + b.h) return null;
      if (y === b.y + 2)
        return { kind: "sort", render: this.editing, sort: sidebar_sorts[sortColumn(b.x + 1, b.w - 2, x)] };
      if (y === b.y + 4) return { kind: "brand_icons" };
      return null;
    }
    if (b.h < layout_rows.length + 2) return null;
    const index = dropdown.hit(b, layout_rows.length, x, y),
      row = index === null ? null : layout_rows[index];
    if (row === null || !selectable(row)) return null;
    if (x >= ScopeMenu.sortHitX(b, row, sortFor(sorts, row))) return { kind: "edit", render: row };
    return { kind: "render", render: row };
  }
  hoverAt(side: View, cols: number, rows: number, x: number, y: number, sorts?: SidebarSorts): void {
    const found = this.hit(side, cols, rows, x, y, sorts);
    if (this.editing !== null) {
      this.edit_hovered = found?.kind === "sort" ? found.sort : found?.kind === "brand_icons" ? "brand_icons" : null;
      return;
    }
    this.hovered = found?.kind === "edit" || found?.kind === "render" ? found.render : null;
    this.hovered_sort = found?.kind === "edit";
  }
  openEdit(render: RenderMethod, sorts?: SidebarSorts, at = milliTimestamp()): void {
    if (this.editing === render) return;
    this.transition.start(1, at);
    this.editing = render;
    this.edit_hovered = sortFor(sorts, render);
    this.hovered_sort = false;
    this.pinned = true;
  }
  closeEdit(at = milliTimestamp()): boolean {
    if (this.editing === null) return false;
    const target = this.editing;
    this.transition.start(-1, at);
    this.editing = null;
    this.edit_hovered = null;
    this.hovered = target;
    this.hovered_sort = false;
    return true;
  }
  move(current: AgentListMode, step: number, sorts?: SidebarSorts): void {
    if (this.editing !== null) {
      this.edit_hovered = step > 0 ? "brand_icons" : sortFor(sorts, this.editing);
      return;
    }
    const choices = layout_rows.filter(selectable);
    const index = choices.indexOf(this.hovered ?? current.render);
    this.hovered = choices[mod((index < 0 ? 0 : index) + step, choices.length)];
    this.hovered_sort = false;
    this.pinned = true;
  }
  horizontal(current: AgentListMode, step: number, sorts?: SidebarSorts): void {
    if (this.editing !== null) {
      if (step < 0 && (this.edit_hovered === "brand_icons" || this.editSort(sorts) === "activity")) this.closeEdit();
      else if (this.edit_hovered !== "brand_icons") this.edit_hovered = step < 0 ? "activity" : "manual";
    } else if (step > 0) this.openEdit(this.hovered ?? current.render, sorts);
  }
  preview(current: AgentListMode, sorts?: SidebarSorts): AgentListMode | null {
    if (this.editing !== null) return { render: this.editing, sort: this.editSort(sorts) };
    if (this.hovered !== null) return { render: this.hovered, sort: sortFor(sorts, this.hovered) };
    return null;
  }
  private editSort(sorts?: SidebarSorts): Sort {
    return this.edit_hovered !== null && this.edit_hovered !== "brand_icons"
      ? this.edit_hovered
      : sortFor(sorts, this.editing!);
  }
  confirm(sorts?: SidebarSorts): ScopeChoice | "brand_icons" | null {
    if (this.editing !== null)
      return this.edit_hovered === "brand_icons" ? "brand_icons" : { render: this.editing, sort: this.editSort(sorts) };
    return this.hovered;
  }
  draw(
    w: Writer,
    side: View,
    cols: number,
    rows: number,
    mode: AgentListMode,
    sorts?: SidebarSorts,
    brand_icons = true,
    marks: Marks | null = null,
  ): Rect | null {
    const b = this.bounds(side, cols, rows),
      needed = (this.editing !== null ? sort_page_rows : layout_rows.length) + 2;
    if (b.h < needed || b.w < 16) return null;
    const body = new Writer(),
      pictures = slideMarks(marks);
    this.drawCard(body, b, mode, sorts, brand_icons, pictures.capture);
    return this.transition.draw(w, body.s, b, cols, rows, true, pictures);
  }
  private drawCard(
    w: Writer,
    b: Rect,
    mode: AgentListMode,
    sorts: SidebarSorts | undefined,
    brand_icons: boolean,
    marks: Marks | null,
  ): void {
    if (this.editing !== null) {
      const faint = new Style({ fg: "faint", bg: "surface" }).sgr(),
        strong = new Style({ fg: "strong", bg: "surface", bold: true }).sgr(),
        back = backHeaderLabel(),
        back_w = displayWidth(back);
      dropdown.draw(w, b, []);
      if (b.w >= back_w + 4) w.write(`\x1b[${b.y + 1};${b.x + 3}H${faint}${back}`);
      const title_x = b.x + 3 + back_w;
      const title_room = sat(b.x + b.w - 2, title_x);
      if (title_room > 2) {
        w.write(`\x1b[${b.y + 1};${title_x + 1}H${strong}`);
        writeEllipsis(w, ` ${sortOptionsTitle()} `, title_room);
      }
      dropdown.row(w, b, 1, {
        text: renderTitle(this.editing),
        note: "",
        current: false,
        hovered: false,
        heading: true,
      });
      const active = sortFor(sorts, this.editing);
      drawSortOptions(w, b.x + 1, b.y + 2, b.w - 2, active, this.edit_hovered);
      dropdown.row(w, b, 3, { text: "", note: "", current: false, hovered: false, divider: true });
      drawBrandIconsToggle(w, b.x + 1, b.y + 4, b.w - 2, brand_icons, this.edit_hovered === "brand_icons", marks);
      w.write("\x1b[0m");
      return;
    }
    dropdown.draw(
      w,
      b,
      scopeOptions(mode, sorts, this.hovered_sort ? this.hovered : null).map(row => ({
        ...row,
        divider: row.choice === null,
        hovered: row.choice !== null && this.hovered === row.choice,
      })),
    );
  }
}
/** The same view rows with inline per-view sort states appear in the agents dropdown and UI Style. */
export function scopeOptions(mode: AgentListMode, sorts?: SidebarSorts, lit_sort: RenderMethod | null = null) {
  return layout_rows.map(choice => {
    if (!selectable(choice)) {
      const text = choice === "unified_heading" ? i18n.t`Unified View` : `⊟ ${i18n.t`Dual View`}`;
      return { choice: null, text, note: "", runs: undefined as dropdown.Run[] | undefined, current: false };
    }
    return {
      choice,
      text: isAllScope(choice) ? i18n.t`All agents` : i18n.t`By Workspace`,
      ...sortSummary(sortFor(sorts, choice), lit_sort === choice),
      current: choice === mode.render,
    };
  });
}
export function sortColumn(x: number, width: number, pointer: number): number {
  return Number(pointer >= x + Math.floor(width / 2));
}

export function drawSortOptions(
  w: Writer,
  x: number,
  y: number,
  width: number,
  active: Sort,
  hovered: Sort | "brand_icons" | null,
): void {
  const split = Math.floor(width / 2);
  sortOptions(active).forEach((opt, i) => {
    const col = i === 0 ? x : x + split,
      room = i === 0 ? split : width - split;
    if (room < 5) return;
    const here = opt.sort === hovered,
      p = here ? settingRow.selected : settingRow.normal;
    w.write(w.cup(y + 1, col + 1) + settingRow.normal.text);
    w.splat(" ", room);
    w.write(w.cup(y + 1, col + 2) + (opt.current ? p.accent + "● " : p.quiet + "○ ") + p.label);
    const label_width = displayWidth(opt.text),
      note_x = col + 4 + label_width;
    writeEllipsis(w, opt.text, room - 3);
    if (note_x + displayWidth(opt.note) > col + room) return;
    w.write(" " + p.quiet);
    if (opt.runs) dropdown.writeRuns(w, opt.runs, note_x, y, here ? "muted" : "faint");
    else w.write(opt.note);
  });
}

export function drawBrandIconsToggle(
  w: Writer,
  x: number,
  y: number,
  width: number,
  on: boolean,
  here: boolean,
  marks: Marks | null,
): void {
  settingRow.drawToggle(w, x, y, width, {
    label: brandIconsLabel(),
    label_inset: 3,
    on,
    here,
    after_label: (end, room) => {
      const providers = ["codex", "claude", "antigravity", "pi", "opencode2"] as const;
      const count = Math.floor((room - 1) / tabIcons.cols);
      providers.slice(0, count).forEach((provider, i) => writeMark(w, provider, end + 1 + i * tabIcons.cols, y, marks));
    },
  });
}

export function sortOptions(active: Sort) {
  return sidebar_sorts.map(sort => ({
    sort,
    text: sortLabel(sort),
    ...scopeNote(sort),
    current: sort === active,
  }));
}
function scopeNote(sort: Sort): Pick<dropdown.Choice, "note" | "runs"> {
  if (sort === "manual") return { note: i18n.t`as dragged` };
  const runs: dropdown.Run[] = [
    [sections.working.glyph, sections.working.token],
    [" ", "faint"],
    [sections.ready.glyph, sections.ready.token],
    [" ", "faint"],
    [sections.idle.glyph, sections.idle.token],
  ];
  return { note: runs.map(([part]) => part).join(""), runs };
}

function newAgentLabel(width: number): string {
  const label = ` ${i18n.t`New`}  ▾ `;
  return displayWidth(i18n.t`agents`) + displayWidth(label) + (width >= 22 ? 7 : 5) <= width ? label : " +  ▾ ";
}

export class PortMenu {
  selected = 0;
  constructor(
    public workspace: viewerRef.Workspace,
    selected = 0,
  ) {
    this.selected = selected;
  }
  static bounds(cols: number, rows: number): Rect {
    const width = Math.min(cols, 64);
    const height = Math.min(rows, 14);
    return new Rect(Math.floor((cols - width) / 2), Math.floor((rows - height) / 2), width, height);
  }
  static capacity(rows: number): number {
    return Math.max(1, sat(Math.min(rows, 14), 3));
  }
  hit(ws: WorkspaceEntry, cols: number, rows: number, x: number, y: number): number | null {
    const rect = PortMenu.bounds(cols, rows);
    if (x <= rect.x || x >= sat(rect.x + rect.w, 1) || y < rect.y + 2 || y >= sat(rect.y + rect.h, 1)) return null;
    const selected = Math.min(this.selected, sat(urlCount(ws), 1));
    const index = Math.floor(selected / PortMenu.capacity(rows)) * PortMenu.capacity(rows) + y - rect.y - 2;
    return index < urlCount(ws) ? index : null;
  }
  draw(w: Writer, ws: WorkspaceEntry, cols: number, rows: number): void {
    const rect = PortMenu.bounds(cols, rows);
    if (rect.w < 8 || rect.h < 4) return;
    for (let row = 0; row < rect.h; row++) {
      w.write(w.cup(rect.y + row + 1, rect.x + 1) + new Style({ fg: "muted", bg: "surface" }).sgr());
      w.splat(" ", rect.w);
    }
    w.write(w.cup(rect.y + 1, rect.x + 2));
    writeClipped(w, i18n.t`Links · Esc to close`, rect.w - 2);
    const count = urlCount(ws);
    const selected = Math.min(this.selected, sat(count, 1));
    const offset = Math.floor(selected / PortMenu.capacity(rows)) * PortMenu.capacity(rows);
    for (let index = offset; index < Math.min(count, offset + PortMenu.capacity(rows)); index++) {
      const url = workspaceUrl(ws, index);
      if (url === null) continue;
      w.write(
        `${w.cup(rect.y + 3 + index - offset, rect.x + 1)}${index === selected ? fg("text") + selected_bg : fg("text") + bg("surface")} ${index === selected ? "›" : " "} \x1b]8;id=corgi-popup-${ws.id}-${index};${linkTarget(ws, url) ?? ""}\x1b\\`,
      );
      const name = workspaceUrlName(ws, index);
      const naming = name.length === 0 && workspaceUrlPending(ws, index);
      const label = name.length > 0 ? `${name} · ${url}` : naming ? `${i18n.t`Open `}... · ${url}` : url;
      writePortLabel(w, label, rect.w - 4, naming, Date.now());
      w.write("\x1b]8;;\x1b\\");
    }
  }
}

/** Warm while commits wait to be pushed, accent while pushing or just pushed, hot when it failed. */
function gitColor(phase: GitPush["phase"]): string {
  switch (phase) {
    case "idle":
      return fg("warm");
    case "pushing":
    case "succeeded":
      return fg("accent");
    case "failed":
      return fg("hot");
  }
}
/** Keep the right edge fixed: expansion covers the name, never moves the badge. */
export function gitLabel(ws: WorkspaceEntry, expanded: boolean): string {
  switch (ws.git_push.phase) {
    case "pushing":
      const spinner = corgiAnimation.spinner(false, Date.now());
      return i18n.t` Pushing ${spinner}`;
    case "succeeded":
      return i18n.t` Pushed ✓`;
    case "failed":
      return i18n.t` Retry !`;
    case "idle":
      break;
  }
  const count = ws.git_ahead;
  if (count === null || count === undefined || count === 0) return "";
  return `${expanded ? i18n.t` Push ` : ""}↑${compactCount(count)}`;
}
export function gitWorkspace(v: View, workspaces: WorkspaceEntry[], x: number, y: number): WorkspaceEntry | null {
  return gitActionWorkspace(v, workspaces, null, x, y);
}
export function gitActionWorkspace(
  v: View,
  workspaces: WorkspaceEntry[],
  expanded: viewerRef.Workspace | null,
  x: number,
  y: number,
): WorkspaceEntry | null {
  if (v.framed()) return gitActionWorkspace(v.lists(), workspaces, expanded, x - lists_x, y);
  if (v.width === 0) return null;
  if (v.compact) {
    if (v.columns !== null) {
      const split = v.columnSplit();
      if (x === split - 1) return null;
      const col: 0 | 1 = x >= split ? 1 : 0;
      return gitActionWorkspace(v.colView(col), workspaces, expanded, col === 0 ? x : x - split, y);
    }
    const found = v.compactMetaAt(x, y);
    if (!found) return null;
    const ws = workspaces.find(row => row.id === found.id);
    if (!ws || ws.unavailable) return null;
    const range = compactGitRange(v, ws, expanded === ws.id);
    return range && x >= range.start && x < range.start + range.width ? ws : null;
  }
  if (v.workspaceAt(y, 0) === null) return null;
  const found = v.hit(x, y);
  if (found.tag !== "workspace" || found.workspace >= workspaces.length) return null;
  const ws = workspaces[found.workspace];
  if (ws.unavailable) return null;
  const size = displayWidth(gitLabel(ws, expanded === ws.id));
  const end = v.width - 2;
  return size > 0 && x >= sat(end, size) && x < end ? ws : null;
}
export function drawGitAction(w: Writer, v: View, workspaces: WorkspaceEntry[], id: viewerRef.Workspace): void {
  if (v.width === 0) return;
  if (v.compact) {
    const inner = v.lists();
    const base_x = v.framed() ? lists_x : 0;
    let target_view = inner;
    let x_offset = 0;
    let slot = inner.columns === null ? inner.compactWorkspaceSlot(id) : null;
    if (inner.columns !== null) {
      for (const col of [0, 1] as const) {
        const sub = inner.colView(col);
        const found = sub.compactWorkspaceSlot(id);
        if (found) {
          target_view = sub;
          x_offset = col === 1 ? inner.columnSplit() : 0;
          slot = found;
          break;
        }
      }
    }
    if (!slot) return;
    const ws = workspaces.find(row => row.id === id);
    if (!ws || ws.unavailable) return;
    const range = compactGitRange(target_view, ws, true);
    if (!range) return;
    const style =
      ws.git_push.phase === "idle"
        ? new Style({ fg: "warm", bg: "selected", bold: true }).sgr()
        : ws.git_push.phase === "failed"
          ? new Style({ fg: "hot", bg: "selected", bold: true }).sgr()
          : new Style({ fg: "accent", bg: "selected", bold: true }).sgr();
    const col = base_x + x_offset + range.start + 1;
    const rule = !slot.underlined
      ? ""
      : slot.entry.focused || slot.entry.group.current
        ? workspace_active_underline
        : workspace_underline;
    w.write(`\x1b]8;;\x1b\\${w.cup(slot.y + 2, col)}${style}${rule}`);
    writeClipped(w, range.label, range.width);
    w.write("\x1b[0m");
    return;
  }
  const shown = workspaces.slice(
    v.workspace_offset,
    Math.min(workspaces.length, v.workspace_offset + v.workspaceCapacity()),
  );
  for (let i = 0; i < shown.length; i++) {
    const ws = shown[i];
    if (ws.id !== id || v.workspace_collapsed[i + v.workspace_offset]) continue;
    const label = gitLabel(ws, true);
    if (label.length === 0) return;
    const style =
      ws.git_push.phase === "idle"
        ? new Style({ fg: "warm", bg: "selected", bold: true }).sgr()
        : ws.git_push.phase === "failed"
          ? new Style({ fg: "hot", bg: "selected", bold: true }).sgr()
          : new Style({ fg: "accent", bg: "selected", bold: true }).sgr();
    w.write(
      `\x1b]8;;\x1b\\${w.cup(v.workspaceY(i + v.workspace_offset) + 1, v.width - 1 - displayWidth(label))}${style}${label}\x1b[0m`,
    );
    return;
  }
}
/** Diffstats as a table, "12 files  +120  −4", its columns sized to fit every row. */
class DiffColumns {
  files = 0;
  added = 0;
  removed = 0;
  constructor(diffs: GitDiff[]) {
    for (const diff of diffs) {
      if (diff.files === 0) continue;
      this.files = Math.max(this.files, displayWidth(this.fileLabel(diff)));
      this.added = Math.max(this.added, 1 + displayWidth(compactCount(diff.insertions)));
      this.removed = Math.max(this.removed, 1 + displayWidth(compactCount(diff.deletions)));
    }
  }
  private fileLabel(diff: GitDiff): string {
    const count = diff.files;
    return count === 1 ? i18n.t`${count} file` : i18n.t`${count} files`;
  }
  /** The table's width, or 0 when nothing changed or it needs more than `room`. */
  width(room: number): number {
    if (this.files === 0) return 0;
    const size = this.files + 2 + this.added + 1 + this.removed;
    return size <= room ? size : 0;
  }
  /** Writes a row ending at the box's content edge: column `x` (0-based) of row `y` (1-based). */
  write(w: Writer, diff: GitDiff, x: number, y: number): void {
    if (diff.files === 0) return;
    const pad = (text: string, size: number) => " ".repeat(Math.max(0, size - displayWidth(text))) + text;
    w.write(
      `\x1b[22m${w.cup(y, x)}` +
        fg("muted") +
        this.fileLabel(diff) +
        " ".repeat(Math.max(0, this.files - displayWidth(this.fileLabel(diff))) + 2) +
        fg("accent") +
        pad(`+${compactCount(diff.insertions)}`, this.added) +
        " " +
        fg("hot") +
        pad(`−${compactCount(diff.deletions)}`, this.removed),
    );
  }
}
function drawGitError(w: Writer, message: string, cols: number, rows: number, px: number, py: number): Rect {
  const width = Math.min(76, cols);
  const room = width - 4;
  const lines: string[] = [];
  let rest = message;
  while (rest.length > 0 && lines.length < Math.min(20, rows - 5)) {
    // Byte-wise in Zig; whole codepoints here.
    const chars = [...rest];
    let end = 0;
    let used = 0;
    while (end < chars.length) {
      const next = used + codepointWidth(chars[end].codePointAt(0)!);
      if (next > room) break;
      used = next;
      end++;
    }
    if (end < chars.length) {
      const space = chars.slice(0, end).lastIndexOf(" ");
      if (space > 0) end = space;
    }
    if (end === 0) break;
    lines.push(chars.slice(0, end).join(""));
    rest = chars.slice(end).join("").replace(/^ +/, "");
  }
  const height = lines.length + 3;
  const x = Math.min(px + 2, cols - width);
  const y = Math.min(py + 1, rows - 1 - height);
  w.write("\x1b7\x1b]8;;\x1b\\");
  for (let row = 0; row < height; row++) {
    w.write(w.cup(y + row + 1, x + 1) + new Style({ fg: "hot", bg: "bg" }).sgr());
    w.write(row === 0 ? "╭" : row === height - 1 ? "╰" : "│");
    w.write((row === 0 || row === height - 1 ? "─" : " ").repeat(width - 2));
    w.write(row === 0 ? "╮" : row === height - 1 ? "╯" : "│");
  }
  w.write(`${w.cup(y + 2, x + 3)}\x1b[1m${i18n.t`Push failed`}\x1b[22m`);
  lines.forEach((line, i) => w.write(`${w.cup(y + 3 + i, x + 3)}${line}`));
  w.write("\x1b[0m\x1b8");
  return new Rect(x, y, width, height);
}
/** The push card beside (`px`, `py`), its `selected` row lit. */
export function drawGitTooltip(
  w: Writer,
  ws: WorkspaceEntry,
  cols: number,
  rows: number,
  px: number,
  py: number,
  selected: number | null = null,
): Rect | null {
  if (cols < 24 || rows < 8) return null;
  if (ws.git_push.phase === "failed") return drawGitError(w, ws.git_push.message, cols, rows, px, py);
  const rect = gitTooltip.geometry(ws, cols, rows, px, py)!,
    { x, y, w: width, h: height } = rect;
  const count = gitTooltip.shown(ws, rows);
  const remaining = sat(ws.git_ahead ?? 0, count);
  const has_footer = remaining > 0 || ws.git_commits.length === 0;
  const lit = (row: number) => bg(row === selected ? "selected" : "bg");
  w.write("\x1b7\x1b]8;;\x1b\\");
  for (let row = 0; row < height; row++) {
    w.write(w.cup(y + row + 1, x + 1) + new Style({ fg: "line", bg: "bg" }).sgr());
    w.write(row === 0 ? "╭" : row === height - 1 ? "╰" : "│");
    const item = row === 1 ? 0 : row >= 2 && row < 2 + count * 2 ? Math.floor((row - 2) / 2) + 1 : null;
    if (item !== null) w.write(lit(item));
    w.write((row === 0 || row === height - 1 ? "─" : " ").repeat(width - 2));
    if (item !== null) w.write(bg("bg"));
    w.write(row === 0 ? "╮" : row === height - 1 ? "╯" : "│");
  }
  const columns = new DiffColumns([ws.git_diff, ...ws.git_commits.slice(0, count).map(item => item.diff)]);
  const header = columns.width(width - 16);
  const commits = ws.git_ahead ?? 0;
  w.write(`${w.cup(y + 2, x + 3)}\x1b[1m` + fg("strong") + lit(0));
  writeEllipsis(
    w,
    commits === 1 ? i18n.t`↑ ${commits} unpushed commit` : i18n.t`↑ ${commits} unpushed commits`,
    width - 4 - (header > 0 ? header + 2 : 0),
  );
  if (header > 0) columns.write(w, ws.git_diff, x + width - 1 - header, y + 2);
  ws.git_commits.slice(0, count).forEach((item, i) => {
    const base = new Style({ fg: "text", bg: "bg" }).sgr() + lit(i + 1);
    w.write(`${w.cup(y + 3 + i * 2, x + 3)}${base}` + fg("muted") + `${item.hash}  ` + fg("text"));
    writeEllipsis(w, item.subject, sat(width - 6, byteLength(item.hash)));
    const age = relativeTime(item.timestamp, Math.floor(Date.now() / 1000));
    const timing = `${item.date} · ${age}`;
    const stat = item.diff.files > 0 ? columns.width(sat(width - 8, displayWidth(timing) + 2)) : 0;
    if (stat > 0) columns.write(w, item.diff, x + width - 1 - stat, y + 4 + i * 2);
    w.write(w.cup(y + 4 + i * 2, x + 5) + fg("faint"));
    const author_room = Math.min(24, sat(width - 9 - (stat > 0 ? stat + 2 : 0), displayWidth(timing)));
    if (author_room > 0) {
      writeEllipsis(w, item.author, author_room);
      w.write(" · ");
    }
    writeEllipsis(
      w,
      timing,
      sat(width - 6, author_room > 0 ? Math.min(displayWidth(item.author), author_room) + 3 : 0),
    );
  });
  if (has_footer) {
    w.write(w.cup(y + height - 1, x + 3) + new Style({ fg: "faint", bg: "bg" }).sgr());
    const count = remaining;
    const footer = ws.git_commits.length === 0 ? i18n.t`Commit details unavailable` : i18n.t`+${count} more`;
    writeEllipsis(w, footer, width - 4);
  }
  w.write("\x1b[0m\x1b8");
  return rect;
}
/** Time taken to the second, as "45s", "1m 32s" or "1h 5m". */
export function elapsed(ms: number): string {
  const seconds = Math.floor(Math.max(0, ms) / 1000);
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds / 60) % 60}m`;
}
export function relativeTime(timestamp: number, now: number): string {
  if (timestamp === 0) return "";
  const seconds = Math.abs(now - timestamp);
  if (i18n.language() !== "en") {
    const [scale, unit] =
      seconds < 3600
        ? ([60, "minute"] as const)
        : seconds < 86400
          ? ([3600, "hour"] as const)
          : seconds < 30 * 86400
            ? ([86400, "day"] as const)
            : seconds < 365 * 86400
              ? ([30 * 86400, "month"] as const)
              : ([365 * 86400, "year"] as const);
    if (seconds < 60) return i18n.t`just now`;
    return new Intl.RelativeTimeFormat(i18n.language(), { numeric: "auto" }).format(
      Math.floor(seconds / scale) * (timestamp > now ? 1 : -1),
      unit,
    );
  }
  if (seconds < 60) return i18n.t`just now`;
  const unit =
    seconds < 3600
      ? { seconds: 60, name: "minute" }
      : seconds < 86400
        ? { seconds: 3600, name: "hour" }
        : seconds < 30 * 86400
          ? { seconds: 86400, name: "day" }
          : seconds < 365 * 86400
            ? { seconds: 30 * 86400, name: "month" }
            : { seconds: 365 * 86400, name: "year" };
  const n = Math.floor(seconds / unit.seconds);
  return `${timestamp > now ? "in " : ""}${n} ${unit.name}${n === 1 ? "" : "s"}${timestamp > now ? "" : " ago"}`;
}

/** The diagnostic badge shares the header's clipping and placement. */
export function machineDiagnosticAt(v: View, rows: WorkspaceEntry[], x: number, y: number): boolean {
  if (v.framed()) return machineDiagnosticAt(v.lists(), rows, x - lists_x, y);
  if (v.compact) {
    if (v.columns !== null) {
      const split = v.columnSplit();
      const col: 0 | 1 = x >= split ? 1 : 0;
      return machineDiagnosticAt(v.colView(col), rows, col === 0 ? x : x - split, y);
    }
    if (!v.width || x < 0 || x >= v.width - 1 || y < v.middle() + 2 || y >= v.drawEnd(v.badge("below"))) return false;
    const found = v.hit(x, y);
    if (found.tag !== "entry" || found.entry >= v.entries.length) return false;
    const e = v.entries[found.entry];
    if (!isMachine(e.target) || e.exit !== null) return false;
    const status = e.group.link?.status;
    if (!status?.diagnostic) return false;
    const label = machineStatusLabel(status, v.width, e.target.machine);
    return x >= v.width - displayWidth(label) - 2 && x < v.width - 2;
  }
  if (!machineHeaderAt(v, x, y)) return false;
  for (let i = v.workspace_offset; i < v.workspace_offset + v.workspaceCapacity(); i++) {
    const status = rows[i]?.connection_status;
    if (!status?.diagnostic || y !== v.workspaceY(i) - 1) continue;
    const label = machineStatusLabel(status, v.width, v.workspace_machines[i]);
    return x >= v.width - displayWidth(label) - 2 && x < v.width - 2;
  }
  return false;
}
