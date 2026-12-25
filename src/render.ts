import type { PointerShape } from "./file_pane";
import type * as viewerRef from "./viewer_ref";
import type { Template as Action } from "./action";
import type * as workspaceArchive from "./workspace_archive";
import * as i18n from "./i18n";
//! One complete frame of the viewer: tabs, panes, sidebar and overlays.
//! Mirrors render.zig.
import * as trickCard from "./trick_card";
import * as trickUi from "./trick_ui";
import * as agentRows from "./agent_rows";
import type { View as TrickView, Title as TrickTitle } from "./tricks";
import * as palette from "./palette";
import * as docking from "./docking";
import * as dockingGrip from "./docking_grip";
import * as hostImages from "./host_images";
import type { DockDrop } from "./protocol";
import * as composition from "./composition";
import type { CursorStyle } from "./pane/surface";
import { Style, keycap } from "./palette";
import { Rect, View as LayoutView, Model, Selection, cleanLabel, type Axis, type Border } from "./layout";
import * as sidebar from "./sidebar";
import {
  View as SidebarView,
  Preview,
  ScopeMenu,
  PortMenu,
  type Entry,
  type WorkspaceEntry,
  type Search,
  type Section,
  type RenameState,
} from "./sidebar";
import { ResizeView, TabMenu } from "./commands";
import { Dialog, View as NameView, printable } from "./name_dialog";
import type { Menu as LauncherMenu } from "./agent_launcher";
import { Menu as SetupMenu, status as setupStatus, type Status as SetupStatus } from "./corgi_setup";
import * as corgiBadge from "./corgi_badge";
import * as noWorkspace from "./no_workspace";
import type { Cell } from "./fork_hero";
import * as pasteCard from "./paste_card";
import * as startupCard from "./startup_card";
import type { Wait as StartupWait } from "./startup";
import * as downloadProgress from "./download_progress";
import * as pasteProgress from "./paste_progress";
import * as resourceTooltip from "./resource_tooltip";
import * as connectivityCard from "./connectivity_card";
import * as syncNotice from "./sync_notice";
import * as signalBars from "./signal_bars";
import type { Quality } from "./connection_stats";
import * as gitTooltip from "./git_tooltip";
import * as linkTooltip from "./link_tooltip";
import * as linkThumbnail from "./link_thumbnail";
import type { Images } from "./pane_images";
import * as tabIcons from "./tab_icons";
import { brandOf, type Brand } from "./process_name";
import * as worktreeTooltip from "./worktree_tooltip";
import { milliTimestamp } from "./clock";
import * as subagentTooltip from "./subagent_tooltip";
import { View as UsageView } from "./usage/live";
import * as corgiAnimation from "./corgi_animation";
import * as signinExit from "./signin_exit";
import * as keymap from "./keymap";
import * as bindings from "./bindings";
import { Preferences } from "./preferences";
import { providerName, type Pane } from "./mirror";
import type { Notice } from "./host_clipboard";
import type { Marks } from "./provider_mark";
import {
  Writer,
  codepointWidth,
  displayWidth,
  clipped,
  writeEllipsis,
  ellipsis,
  directoryLabel,
  sat,
  byteLength,
  byteSlice,
} from "./text";

export type Pointer = { x: number; y: number };
/** The focused pane's outline. The divider tests parse it back. */
export let divider_focused: string;
/** How much ink a cut tab label's last two letters keep, in percent. */
const tab_fade_ink = [65, 35];
let tab_active: string,
  tab_inactive: string,
  tab_badge: string,
  tab_badge_active: string,
  tab_open: string,
  tab_open_active: string,
  tab_badge_end: string,
  tab_badge_end_active: string,
  tab_fade: [string, string],
  tab_fade_active: [string, string],
  button: string,
  button_edge: string,
  chip: string,
  cue_mark: Record<Cue["tone"], string>,
  hint_key: string,
  hint_label: string,
  bar: string,
  divider_plain: string,
  ghost_band: string,
  ghost_edge: string,
  ghost_label: string;
palette.derived(() => {
  tab_active = new Style({ fg: "strong", bg: "selected", bold: true }).sgr();
  tab_inactive = new Style({ fg: "faint", bg: "surface" }).sgr();
  // Each tab's number, on the keycap's gray; the active tab's is lit with the focus color.
  tab_badge = new Style({ fg: "text", bg: "line" }).sgr();
  tab_badge_active = new Style({ fg: "bg", bg: "accent", bold: true }).sgr();
  // Half blocks: the bar's half cell before the badge, and the badge's after its number.
  tab_open = new Style({ fg: "line", bg: "bg" }).sgr();
  tab_open_active = new Style({ fg: "accent", bg: "bg" }).sgr();
  tab_badge_end = new Style({ fg: "line", bg: "surface" }).sgr();
  tab_badge_end_active = new Style({ fg: "accent", bg: "selected" }).sgr();
  // A cut label's last two letters fade into the tab, so the name trails off.
  const fade = (style: string, ground: palette.Token, ink: palette.Token) =>
    tab_fade_ink.map(
      share => style + palette.fgRgb(palette.mix(palette.colors[ground], palette.colors[ink], share)),
    ) as [string, string];
  tab_fade = fade(tab_inactive, "surface", "faint");
  tab_fade_active = fade(tab_active, "selected", "strong");
  button = new Style({ fg: "strong", bg: "surface", bold: true }).sgr();
  button_edge = new Style({ fg: "surface", bg: "bg" }).sgr();
  chip = new Style({ fg: "text", bg: "selected" }).sgr();
  cue_mark = {
    warm: new Style({ fg: "warm", bg: "selected", bold: true }).sgr(),
    accent: new Style({ fg: "accent", bg: "selected", bold: true }).sgr(),
  };
  hint_key = new Style({ fg: "strong", bg: "surface", bold: true }).sgr();
  hint_label = new Style({ fg: "faint", bg: "surface" }).sgr();
  bar = new Style({ bg: "surface" }).sgr();
  divider_focused = `\x1b[0;38;2;${palette.outline.join(";")}m`;
  divider_plain = new Style({ fg: "line" }).sgr();
  ghost_band = new Style({ bg: "bg" }).sgr();
  ghost_edge = new Style({ fg: "faint", bg: "bg" }).sgr();
  ghost_label = new Style({ fg: "strong", bg: "bg", bold: true }).sgr();
});
/** The agent under the sidebar's cursor, as entering it would show it. */
export interface Ghost {
  pane: Pane;
  /** Its pane's place once entered. */
  rect: Rect;
  /** The pane area once entered. */
  area: Rect;
}
/** What the status line says about the Corgi prompt while it is put away. */
export type Cue = { text: string; tone: "warm" | "accent" };
/** The workspace under the sidebar's cursor, as switching to it would show it. */
export interface WorkspaceGhost {
  name: string;
  /** Its tabs and panes as switching leaves them. */
  view: LayoutView;
}

export interface Docking {
  plan: docking.Plan | null;
  drop: DockDrop | null;
  dragging: boolean;
  cwd: string | null;
  reason: string | null;
}
function drawDocking(w: Writer, state: Docking, panes: Pane[], area: Rect): Rect[] {
  const covered: Rect[] = [],
    style = new Style({ fg: "faint", bg: "bg" }).sgr();
  const plan = state.plan;
  if (plan && state.drop?.kind !== "tab") {
    const ids = [...plan.moved, ...(state.drop?.kind === "swap" ? [state.drop.pane] : [])],
      preview = docking.view(plan),
      inset = preview.hasFrame(area) ? 0 : 1;
    for (const place of preview.placements(area).filter(p => ids.includes(p.id))) {
      // A single-pane tab needs room for the preview's border inside its area.
      const r = new Rect(
          place.rect.x + inset,
          place.rect.y + inset,
          place.rect.w - 2 * inset,
          place.rect.h - 2 * inset,
        ),
        pane = panes.find(p => p.id === place.id);
      const border = new Rect(r.x - 1, r.y - 1, r.w + 2, r.h + 2);
      if (border.w < 2 || border.h < 2) continue;
      const cwd = directoryLabel(state.cwd ?? "", null, 256);
      const label =
        place.id === plan.shell
          ? i18n.t`shell at ${cwd}`
          : pane?.label || pane?.agent.name || pane?.command || i18n.t`Shell`;
      covered.push(border);
      for (let y = r.y; y < r.y + r.h; y++) {
        w.write(w.cup(y + 1, r.x + 1) + ghost_band);
        w.splat(" ", r.w);
      }
      if (pane && place.id !== plan.shell && r.w > 0 && r.h > 0) {
        pane.terminal.updateRender();
        w.write(pane.terminal.rows(pane.id, r.x, r.y, r.w, r.h, true, null));
      }
      w.write(w.cup(border.y + 1, border.x + 1) + style + "╭" + "┄".repeat(border.w - 2) + "╮");
      w.write(w.cup(border.y + border.h, border.x + 1) + style + "╰" + "┄".repeat(border.w - 2) + "╯");
      for (let y = r.y; y < r.y + r.h; y++)
        w.write(w.cup(y + 1, border.x + 1) + style + "┊" + w.cup(y + 1, border.x + border.w) + "┊");
      if (border.w >= 6) {
        w.write(w.cup(border.y + 1, border.x + 3) + style + " ");
        writeEllipsis(w, printable(label), border.w - 6);
        w.write(" ");
      }
    }
  }
  if (state.reason) {
    const r = new Rect(area.x, area.y + area.h - 2, area.w, 1);
    covered.push(r);
    w.write(w.cup(r.y + 1, r.x + 1) + new Style({ fg: "warm", bg: "surface" }).sgr());
    writeEllipsis(w, state.reason, r.w);
  }
  w.write("\x1b[0m");
  return covered;
}

export interface Ui {
  docking: Docking | null;
  tricks: TrickView[];
  /** The home daemon's title items, in its order; none while it is offline. */
  title_tricks: TrickView[];
  agent_tricks: ((target: viewerRef.Agent) => TrickView[]) | null;
  /** The shown workspace's ID on its daemon, which tricks select its panes by. */
  workspace_id: number;
  trick_controls: trickUi.Controls | null;
  prefs: Preferences;
  pointer: Pointer | null;
  iterm2_pointer: boolean;
  link_tooltip: boolean;
  link_card: linkTooltip.Card | null;
  /** The file peek open over a file's name in a pane. */
  file_peek: { rect: Rect; draw: (w: Writer) => void } | null;
  /** Draws the file a pane's `view` names at `rect`, dimmed as a pane is
   * behind a dialog, or false while it has none to draw. */
  file_pane: (pane: number, rect: Rect, w: Writer, dim: boolean) => boolean;
  /** Pointer shape for a file pane after it paints, and whether it is mid-drag. */
  file_pane_pointer: (pane: number, rect: Rect) => { shape: PointerShape; dragging: boolean } | null;
  /** Whether a path a pane's text shows is a file, which hovering underlines. */
  file_link: (pane: number, link: { uri: string; path?: boolean }) => boolean;
  resources: any;
  resource_hover: viewerRef.Workspace | null;
  resource_card: resourceTooltip.State | null;
  startup_waits: StartupWait[];
  startup_card: startupCard.State | null;
  connection_card: connectivityCard.Card | null;
  /** The card of a trick's title item. */
  title_card: trickCard.Card | null;
  /** Where the shown machine's links to its own loopback point here, once reserved. */
  link_forwards: { local(url: string): string | null } | null;
  sync_notice: syncNotice.State | null;
  /** A pane an action is opening has the keyboard: no pane shows focus. */
  pane_opening: boolean;
  /** The bars keep their room but aren't placed, under menus drawn over the frame. */
  signal_bars_hidden: boolean;
  /** Asks for a frame by `at_ms`, for what moves with time alone. */
  animate: ((at_ms: number) => void) | null;
  git_hover: viewerRef.Workspace | null;
  /** Panes whose grips showed last frame. */
  grip_hover: readonly number[];
  /** The push card, shown or held open, with the row whose review shows dimmed. */
  git_card: gitTooltip.State | null;
  worktree_card: worktreeTooltip.State | null;
  /** The worktree browsed in the overview, or the checkout the launcher
   * starts agents in, whose rows stay lit while the rest of the agent list dims. */
  worktree_spotlight: sidebar.Spotlight | null;
  agent_launcher: LauncherMenu | null;
  corgi_setup: SetupMenu | null;
  /** Why a paste brought no image, for the focused pane, and whether a
   * click copied its link. */
  paste_card: Notice | null;
  paste_copied: boolean;
  paste_progress: pasteProgress.State | null;
  download_progress: downloadProgress.Tracker | null;
  inference: SetupStatus;
  message: string;
  message_mark: "ok" | null;
  copy_mode: boolean;
  copy_feedback: boolean;
  /** The agent just added, shown briefly above the launcher or its new pane. */
  added_feedback: string;
  signin_exit: signinExit.State | null;
  /** The prefix key was pressed and waits for the next one. */
  prefix: boolean;
  /** The sidebar list with the keyboard instead of the focused pane. */
  sidebar_focus: Section | null;
  agent_selection: SidebarView["selection"];
  ghost: Ghost | null;
  workspace_ghost: WorkspaceGhost | null;
  menu: ResizeView | null;
  tab_menu: TabMenu | null;
  port_menu: PortMenu | null;
  scope_menu: ScopeMenu | null;
  sidebar_preview:
    | (Pick<Ui, "agents" | "sidebar_compact" | "sidebar_offset" | "scope_label"> & {
        sidebar_columns?: sidebar.Columns | null;
        agent_selection?: SidebarView["selection"];
      })
    | null;
  scope_label: string;
  workspace_scope: string;
  agent_search: Search | null;
  tab_drop_x: number | null;
  dialog: Dialog | null;
  archive_dialog: workspaceArchive.Dialog | null;
  /** The sidebar row being renamed in place. */
  inline_rename: RenameState | null;
  sidebar_open: boolean;
  sidebar_band: number;
  /** Whether the sidebar shows the compact tree. */
  sidebar_compact: boolean;
  /** The folded sidebar's list that shows as a drawer over the panes. */
  sidebar_drawer: Section | null;
  corgi_badge: corgiBadge.Mode;
  supports_kitty_graphics: boolean;
  images: Images | null;
  /** The frame's pictures, where the host shows Kitty images. */
  pictures: hostImages.FrameImages | null;
  /** The host's cell in pixels, when it reports it. */
  cell_pixels: Cell | null;
  dragged_workspace: Preview | null;
  dragged_agent: Preview | null;
  /** The axis of a divider or sidebar edge being dragged. */
  resizing: Axis | null;
  sidebar_offset: number;
  sidebar_header_push: sidebar.HeaderPush | null;
  sidebar_columns: sidebar.Columns | null;
  agents: Entry[];
  conversations: subagentTooltip.Conversation[];
  system_model: string;
  system_model_name: string;
  release: subagentTooltip.Release;
  system_working: boolean;
  system_usage: UsageView;
  accounts: subagentTooltip.Accounts;
  workspaces: WorkspaceEntry[];
  workspace_offset: number;
  archived_workspaces: sidebar.ArchivedWorkspace[];
  archived_expanded: boolean;
  archived_offset: number;
  archived_focused: boolean;
  /** Columns the review panel takes at the right edge; 0 while it is closed. */
  review_width: number;
  /** The row of the rule under the review panel's file list, which drags its height. */
  review_split: number | null;
  /** The review panel has the keyboard, so no pane shows its cursor. */
  review_focused: boolean;
  /** The review panel's keys are up, dimming the panes. */
  review_keys: boolean;
  /** Draws the review panel over its columns. */
  review_draw: ((w: Writer) => void) | null;
  /** A review shown dimmed in `rect` at the right edge, over the panel or the panes. */
  review_ghost: { rect: Rect; draw: (w: Writer) => void } | null;
  /** Draws an account's sign-in over the whole screen, its cursor included. */
  signin_draw: ((w: Writer, pointer: Pointer | null) => linkTooltip.Link | null) | null;
  /** With every workspace closed, the button that creates one. */
  no_workspace: noWorkspace.State | null;
  workspace_loading: boolean;
  /** Draws the Corgi prompt over everything, placing brand marks where it can. */
  /** Draws the prompt and returns the boxes it drew over. */
  prompt_draw: ((w: Writer, marks: Marks | null) => Rect[]) | null;
  prompt_cue: Cue | null;
}
export function ui(fields: Partial<Ui> & { message: string; copy_mode: boolean }): Ui {
  return {
    tricks: [],
    title_tricks: [],
    agent_tricks: null,
    workspace_id: 0,
    trick_controls: null,
    prefs: new Preferences(),
    pointer: null,
    iterm2_pointer: false,
    link_tooltip: false,
    link_card: null,
    file_peek: null,
    file_pane: () => false,
    file_pane_pointer: () => null,
    file_link: () => false,
    resources: { workspaces: [] },
    resource_hover: null,
    resource_card: null,
    startup_waits: [],
    startup_card: null,
    connection_card: null,
    title_card: null,
    link_forwards: null,
    sync_notice: null,
    pane_opening: false,
    signal_bars_hidden: false,
    animate: null,
    git_hover: null,
    grip_hover: [],
    git_card: null,
    worktree_card: null,
    worktree_spotlight: null,
    agent_launcher: null,
    corgi_setup: null,
    paste_card: null,
    paste_copied: false,
    paste_progress: null,
    download_progress: null,
    inference: setupStatus(),
    message_mark: null,
    copy_feedback: false,
    added_feedback: "",
    signin_exit: null,
    prefix: false,
    sidebar_focus: null,
    agent_selection: null,
    ghost: null,
    workspace_ghost: null,
    menu: null,
    tab_menu: null,
    port_menu: null,
    scope_menu: null,
    sidebar_preview: null,
    scope_label: "",
    workspace_scope: "",
    agent_search: null,
    tab_drop_x: null,
    docking: null,
    dialog: null,
    archive_dialog: null,
    inline_rename: null,
    sidebar_open: true,
    sidebar_band: 0,
    sidebar_compact: false,
    sidebar_drawer: null,
    corgi_badge: "none",
    supports_kitty_graphics: false,
    images: null,
    pictures: null,
    cell_pixels: null,
    dragged_workspace: null,
    dragged_agent: null,
    resizing: null,
    sidebar_offset: 0,
    sidebar_header_push: null,
    sidebar_columns: null,
    agents: [],
    conversations: [],
    system_model: "",
    system_model_name: "",
    release: {},
    system_working: false,
    system_usage: new UsageView(),
    accounts: new subagentTooltip.Accounts(),
    workspaces: [],
    workspace_offset: 0,
    archived_workspaces: [],
    archived_expanded: false,
    archived_offset: 0,
    archived_focused: false,
    review_width: 0,
    review_split: null,
    review_focused: false,
    review_keys: false,
    review_draw: null,
    review_ghost: null,
    signin_draw: null,
    no_workspace: null,
    workspace_loading: false,
    prompt_draw: null,
    prompt_cue: null,
    ...fields,
  };
}
/** What an untitled tab shows for its focused pane: the pane's name, its
 * agent's, the program in front of its shell, or the last part of its folder. */
export function untitledTab(p: Pane): string {
  if (p.label.length > 0) return p.label;
  if (p.agent.provider !== null) return printable(p.agent.name || providerName(p.agent));
  if (p.command.length > 0) return cleanLabel(p.command);
  const folder = directoryLabel(p.cwd, process.env.HOME ?? null);
  return cleanLabel(folder === "/" ? folder : folder.slice(folder.lastIndexOf("/") + 1));
}
/** The brand whose mark an untitled tab wears for its focused pane: its
 * agent's, or the program's in front of its shell. */
export function tabBrand(p: Pane): Brand | null {
  return (p.agent.provider !== null && brandOf(p.agent.provider)) || p.brand;
}
/** A brand mark a tab shows at column `x` of the top row. */
type TabMark = { brand: Brand; x: number };
export function tabNumber(index: number, preset: keymap.Preset): number {
  return index + (preset === "tmux" ? 0 : 1);
}
/** A tab is a half cell of bar, its number, the badge's half cell, then its
 * label and a space. Untitled tabs keep one width, so they don't move when an
 * agent renames itself; a renamed tab fits its whole title. */
export function tabWidth(view: LayoutView, index: number): number {
  const digits = `${index + 1}`.length;
  return Math.max(12, digits + 3 + displayWidth(view.model.tabs[index].title));
}
function tabExtent(view: LayoutView, index: number, first: number, remaining: number): number {
  const width = tabWidth(view, index);
  // Clip only when even the first tab cannot fit; avoid tiny trailing tabs.
  return index === first ? Math.min(width, remaining) : width <= remaining ? width : 0;
}
/** The first tab shown: the scroll offset, kept where tabs still fill `width`. */
export function tabStart(view: LayoutView, width: number): number {
  return Math.min(view.selection.offset, maxTabStart(view, width));
}
/** The first tab once scrolled to the end, from which every later tab fits. */
export function maxTabStart(view: LayoutView, width: number): number {
  const model = view.model;
  let start = model.count;
  let used = 0;
  while (start > 0) {
    used += tabWidth(view, start - 1);
    if (used > width) break;
    start -= 1;
  }
  return Math.min(start, sat(model.count, 1));
}
/** The smallest scroll change that shows tab `index`. */
export function revealTab(view: LayoutView, width: number, index: number): number {
  let start = tabStart(view, width);
  if (index < start) return index;
  let used = 0;
  for (let i = start; i <= index; i++) used += tabWidth(view, i);
  while (start < index && used > width) {
    used -= tabWidth(view, start);
    start += 1;
  }
  return start;
}
function tabsBefore(view: LayoutView, index: number): number {
  let used = 0;
  for (let i = 0; i < index; i++) used += tabWidth(view, i);
  return used;
}
export interface TabThumb {
  start: number;
  len: number;
}
/** The scrollbar knob's columns within the shown tabs, drawn along their
 * bottom edge; null while every tab fits. The knob keeps one short length,
 * so only its position tells how far the tabs are scrolled. */
export function tabThumb(view: LayoutView, width: number): TabThumb | null {
  const available = sat(width, 3);
  const last = tabsBefore(view, maxTabStart(view, available));
  const track = addTabX(view, width);
  if (last === 0 || track < 2) return null;
  const len = Math.min(6, track - 1);
  const start = Math.floor(((track - len) * tabsBefore(view, tabStart(view, available)) + Math.floor(last / 2)) / last);
  return { start: Math.min(start, track - len), len };
}
export let track_rule: string, thumb_rule: string;
palette.derived(() => {
  track_rule = "\x1b[4:4m" + palette.underline("line");
  thumb_rule = "\x1b[4m" + palette.underline("text");
});
/** Writes a tab's cells, one column each, from column `left`, each in its
 * style, underlined as the scrollbar's track or thumb while the tabs overflow. */
function writeTabCells(w: Writer, cells: string[], styles: string[], left: number, thumb: TabThumb | null): void {
  let style: string | null = null;
  let lit: boolean | null = null;
  for (let i = 0; i < cells.length; i++) {
    const column = left + i;
    const on = thumb !== null && column >= thumb.start && column < thumb.start + thumb.len;
    // A style resets the underline, so the rule follows it.
    if (style !== styles[i] || lit !== on) w.write(styles[i] + (thumb === null ? "" : on ? thumb_rule : track_rule));
    w.write(cells[i]);
    style = styles[i];
    lit = on;
  }
}
/** `text` as one entry per column, a wide character's second column empty. */
function columns(text: string): string[] {
  const out: string[] = [];
  let base = -1;
  for (const ch of text) {
    const width = codepointWidth(ch.codePointAt(0)!);
    if (width === 0) {
      if (base >= 0) out[base] += ch;
      continue;
    }
    base = out.length;
    out.push(ch);
    if (width === 2) out.push("");
  }
  return out;
}
export function addTabX(view: LayoutView, width: number): number {
  const model = view.model;
  const available = sat(width, 3);
  let x = 0;
  const first = tabStart(view, available);
  for (let i = first; i < model.count; i++) {
    const len = tabExtent(view, i, first, available - x);
    if (len === 0) break;
    x += len;
  }
  return x;
}
export function tabAt(view: LayoutView, width: number, x: number): number | null {
  const model = view.model;
  const available = sat(width, 3);
  let start = 0;
  const first = tabStart(view, available);
  for (let i = first; i < model.count; i++) {
    const len = tabExtent(view, i, first, available - start);
    if (len === 0) break;
    if (x >= start && x < start + len) return i;
    start += len;
  }
  return null;
}
export interface TabDrop {
  index: number;
  x: number;
}
/** Use the same clipped tab geometry for hit testing and the drop marker. */
export function tabDrop(view: LayoutView, width: number, x: number): TabDrop | null {
  const model = view.model;
  if (x >= width || model.count === 0) return null;
  const available = sat(width, 3);
  const first = tabStart(view, available);
  let left = 0;
  let last: TabDrop | null = null;
  for (let i = first; i < model.count; i++) {
    const len = tabExtent(view, i, first, available - left);
    if (len === 0) break;
    if (x < left + Math.floor(len / 2)) return { index: i, x: sat(left, 1) };
    left += len;
    last = { index: i + 1, x: sat(left, 1) };
    if (x < left) return last;
  }
  return last;
}
/** Where the paste card goes. Menus and dialogs take precedence; then the card waits. */
function placeCard(view: LayoutView, panes: Pane[], area: Rect, notice: Notice, u: Ui): pasteCard.Placement | null {
  if (!noOverlay(u) || u.copy_mode) return null;
  return pasteCard.locate(view, panes, area, notice);
}
/** No modal overlay, menu, or dialog is covering the panes. */
function noOverlay(u: Ui): boolean {
  return noPopup(u) && !u.sidebar_focus && !u.docking?.dragging && !u.docking?.plan;
}
/** A worktree card under the pointer lies above a title item's card; one held hides it. */
function titleCardShows(u: Ui): boolean {
  return noOverlay(u.worktree_card && !u.worktree_card.pinned ? { ...u, worktree_card: null } : u);
}
/** Nothing open over the screen, though the sidebar may have the keyboard. */
function noPopup(u: Ui): boolean {
  return (
    u.startup_card === null &&
    u.scope_menu === null &&
    u.agent_launcher === null &&
    u.corgi_setup === null &&
    u.agent_search === null &&
    u.menu === null &&
    u.tab_menu === null &&
    u.port_menu === null &&
    u.worktree_card === null &&
    u.dialog === null &&
    u.archive_dialog === null &&
    u.inline_rename === null &&
    u.signin_draw === null &&
    u.signin_exit === null &&
    u.prompt_draw === null
  );
}
/** Dialogs, the launcher, Corgi setup, the prompt, the workspace drawer and the review panel's keys dim the panes behind them. */
function dimsPanes(u: Ui): boolean {
  return (
    u.dialog !== null ||
    u.archive_dialog !== null ||
    u.agent_launcher !== null ||
    u.corgi_setup !== null ||
    u.prompt_draw !== null ||
    u.sidebar_drawer !== null ||
    u.review_keys
  );
}
/** The hovered link's rows with its OSC 8 target swapped for `local`, so
 * the host terminal's own Cmd+click opens it forwarded. */
export function pointLink(rows: string, pane: number, id: bigint, uri: string, local: string): string {
  const open = `\x1b]8;id=corgi-${pane}-${id.toString(16)};`;
  // Split and joined, so a $ in the link isn't read as a replacement pattern.
  return rows.split(`${open}${uri}\x1b\\`).join(`${open}${local}\x1b\\`);
}
/** Whether a pane's cells can stay in its native surface. The viewer's own
 * decorations (overlays, dimming, hover, restoring) are decided here; native
 * composition rechecks the terminal's facts (selection, size, images) and
 * falls back to a cell diff when they disagree. */
function retainable(u: Ui, p: Pane, r: Rect, dim: boolean, hovered: bigint | null): boolean {
  return (
    noOverlay(u) &&
    u.paste_progress === null &&
    u.sync_notice === null &&
    !dim &&
    hovered === null &&
    p.restoring.length === 0 &&
    !p.dormant &&
    !p.terminal.selection &&
    p.terminal.images.length === 0 &&
    r.w === p.terminal.inner.cols &&
    r.h === p.terminal.inner.rows
  );
}
/** An open overlay reaches the badge. The launcher and scope menu open clear
 * of it; `prompt` is what the prompt drew over. */
function badgeCovered(u: Ui, side: SidebarView, width: number, height: number, prompt: Rect[]): boolean {
  // The agents drawer has no title row for the badge.
  if (u.sidebar_drawer === "agents") return true;
  const boxes = [...menuBoxes(u, width, height, side.area()), ...prompt];
  if (u.connection_card && noOverlay(u)) boxes.push(u.connection_card.rect);
  if (u.title_card && titleCardShows(u)) boxes.push(u.title_card.rect);
  if (u.agent_launcher) boxes.push(u.agent_launcher.bounds(width, height, side));
  if (u.agent_search) boxes.push(new Rect(side.agentsX(), side.agents().middle() + 1, side.agents().width, 1));
  if (u.dialog) {
    const d = NameView.init(width, height, u.dialog);
    boxes.push(new Rect(d.x, d.y, d.width, d.height));
  }
  return boxes.some(corgiBadge.overlaps);
}
/** The open menus that can reach past the sidebar. */
function menuBoxes(u: Ui, width: number, height: number, area: Rect): Rect[] {
  const boxes: Rect[] = [];
  if (u.archive_dialog) boxes.push(u.archive_dialog.view(width, height, area).box);
  if (u.menu) boxes.push(new Rect(u.menu.x, u.menu.y, u.menu.width, u.menu.rows + 3));
  if (u.tab_menu) {
    const b = u.tab_menu.bounds(width, height);
    boxes.push(new Rect(b.x, b.y, b.width, u.tab_menu.lines() + 2 * b.padding));
  }
  if (u.port_menu) boxes.push(sidebar.PortMenu.bounds(width, height));
  return boxes;
}
/** The host's name for the pointing hand. iTerm2 takes X11 cursor names. */
export function handShape(iterm2: boolean): string {
  return iterm2 ? "hand2" : "pointer";
}
/** Draw one row of text over the window's bottom-left corner, from column
 * `left`, like a browser's link preview. Panes keep the row otherwise. It
 * moves to the bottom-right corner when the pointer is where it would go. */
function writeChip(
  w: Writer,
  raw: string,
  width: number,
  height: number,
  pointer: Pointer | null,
  left = 0,
  /** A status glyph before the text, in its color. */
  mark: string | null = null,
  glyph = "●",
): Rect | null {
  const text = raw.replace(/^ +/, "");
  const lead = mark ? 2 : 0;
  if (width - left < 4 + lead || height === 0 || text.length === 0) return null;
  const clipped = new Writer();
  writeEllipsis(clipped, text, width - left - 2 - lead);
  const body = clipped.buffered();
  const chip_width = displayWidth(body) + 2 + lead;
  const covered = pointer !== null && pointer.y === height - 1 && pointer.x >= left && pointer.x < left + chip_width;
  const x = covered ? width - chip_width : left;
  const dot = mark ? `${mark}${glyph}${chip} ` : "";
  w.write(`\x1b[${height};${x + 1}H\x1b]8;;\x1b\\${chip} ${dot}${body} \x1b[0m`);
  return new Rect(x, height - 1, chip_width, 1);
}
/** A bar over the pane area's bottom row while the prefix waits for its key.
 * A narrow bar drops "send prefix", then "cancel". */
export function drawPrefixBar(w: Writer, area: Rect, preset: bindings.Source, prefix: keymap.Prefix): void {
  if (area.w === 0 || area.h === 0) return;
  const help = bindings.first(preset, { name: "help" }, true);
  const hints = [
    { key: "Esc", label: i18n.t`cancel` },
    { key: keymap.prefixName(prefix), label: i18n.t`send prefix` },
    { key: help ? bindings.format(help) : "", label: help ? i18n.t`shortcuts` : "" },
  ];
  const hintWidth = (h: { key: string; label: string }) => displayWidth(h.key) + displayWidth(h.label) + 3;
  const label = i18n.t` PREFIX `;
  let shown = [true, true, help !== null];
  let used = displayWidth(label);
  hints.forEach((hint, i) => {
    if (shown[i]) used += hintWidth(hint);
  });
  for (const i of [1, 0]) {
    if (used <= area.w) break;
    shown[i] = false;
    used -= hintWidth(hints[i]);
  }
  if (used > area.w) {
    shown = [false, false, false];
    used = displayWidth(label);
  }
  w.write(`\x1b[${area.y + area.h};${area.x + 1}H\x1b]8;;\x1b\\${keycap}`);
  w.write(clipped(label, area.w));
  hints.forEach((hint, i) => {
    if (shown[i]) w.write(`${hint_key} ${hint.key}${hint_label} ${hint.label} `);
  });
  w.write(bar);
  w.splat(" ", sat(area.w, used));
  w.write("\x1b[0m");
}
/** A workspace's tabs on the top row from column `left`, `space` columns
 * wide, then its add button. */
function drawTabs(
  w: Writer,
  view: LayoutView,
  panes: Pane[],
  preset: keymap.Preset,
  left: number,
  top: number,
  space: number,
  thumb: TabThumb | null,
  /** Collects the tabs' brand marks; null shows none and leaves them no room. */
  marks: TabMark[] | null = null,
): void {
  const model = view.model;
  w.write(`\x1b[${top + 1};${left + 1}H`);
  let x = 0;
  const start = tabStart(view, space);
  for (let i = start; i < model.count; i++) {
    const tab = model.tabs[i];
    const len = tabExtent(view, i, start, space - x);
    if (len === 0) break;
    const active = i === view.selection.active;
    const number = String(tabNumber(i, preset));
    const focus = view.selection.tabs[i]?.focus;
    const p = tab.title.length === 0 ? panes.find(p => p.id === focus) : undefined;
    // The label is cut to leave a space at its end, unless the bar already cuts the tab.
    const name = p ? untitledTab(p) : tab.title;
    const brand = p && marks ? tabBrand(p) : null,
      mark = brand ? tabIcons.cols : 0;
    let label = clipped(name, sat(len, number.length + mark + (len < tabWidth(view, i) ? 2 : 3)));
    const cut = label.length < name.length;
    if (cut) label = label.trimEnd();
    const text = columns(label);
    // The mark goes over blank cells after the number's badge.
    if (brand && len >= number.length + 2 + mark) marks!.push({ brand, x: left + x + number.length + 2 });
    const cells = ["▐", ...number, "▌", ..." ".repeat(mark), ...text].slice(0, len);
    while (cells.length < len) cells.push(" ");
    const [open, badge, end, plain, faded] = active
      ? [tab_open_active, tab_badge_active, tab_badge_end_active, tab_active, tab_fade_active]
      : [tab_open, tab_badge, tab_badge_end, tab_inactive, tab_fade];
    const label_end = number.length + 2 + mark + text.length;
    const styles = cells.map((_, c) =>
      c === 0
        ? open
        : c <= number.length
          ? badge
          : c === number.length + 1
            ? end
            : cut && c >= label_end - 2 && c < label_end
              ? faded[c - (label_end - 2)]
              : plain,
    );
    writeTabCells(w, cells, styles, x, thumb);
    x += len;
  }
  // The add button keeps the tabs' half-cell gap.
  w.write(button_edge + "▐" + button + "+" + button_edge + "▌");
  w.write("\x1b[0m");
}
/** The sidebar a frame of `u` draws, so hit tests find what it shows. */
export function sidebarView(u: Ui, width: number, height: number): SidebarView {
  const entries = u.dragged_agent
    ? u.dragged_agent.apply(u.agents)
    : u.sidebar_compact && u.dragged_workspace
      ? u.dragged_workspace.applyCompact(u.agents)
      : u.agents;
  let side = SidebarView.init(
    width,
    height,
    u.sidebar_open,
    u.sidebar_offset,
    entries.length,
    u.prefs.sidebar_split,
    u.sidebar_band,
    u.sidebar_compact,
  )
    .withSearch(u.agent_search)
    .withWidth(u.prefs.sidebar_width)
    .withPanel(u.review_width);
  side.resources = u.prefs.resources;
  side.gpus = resourceTooltip.gpuCount(u.resources) > 0;
  side.drawer = u.sidebar_drawer;
  side.focus = u.sidebar_focus;
  side.selection = u.agent_selection;
  side = side.withArchives(u.archived_workspaces.length, u.archived_expanded, u.archived_offset, u.archived_focused);
  const workspaces = !u.sidebar_compact && u.dragged_workspace ? u.dragged_workspace.apply(u.workspaces) : u.workspaces;
  let columns = u.sidebar_columns;
  if (columns && u.sidebar_compact && u.dragged_workspace) {
    // Keep workspace blocks intact across the column boundary during compact drag preview.
    const left_groups = columns.left.reduce((n, idx) => n + Number(sidebar.isGroup(u.agents[idx].target)), 0);
    if (left_groups > 0) {
      let seen = 0;
      const left: number[] = [];
      const right: number[] = [];
      let pending_machines: number[] = [];
      for (let i = 0; i < entries.length; i++) {
        if (sidebar.isMachine(entries[i].target)) {
          pending_machines.push(i);
          continue;
        }
        if (sidebar.isGroup(entries[i].target)) {
          seen++;
          const target = seen <= left_groups ? left : right;
          target.push(...pending_machines, i);
          pending_machines = [];
          continue;
        }
        const target = seen <= left_groups ? left : right;
        target.push(...pending_machines, i);
        pending_machines = [];
      }
      if (pending_machines.length > 0) (seen < left_groups ? left : right).push(...pending_machines);
      columns = { ...columns, left, right };
    }
  }
  side = side
    .withWorkspaces(
      workspaces.length,
      u.workspace_offset,
      workspaces.map(row => row.machine),
      workspaces.map(row => row.collapsed),
    )
    .withEntries(entries, u.sidebar_header_push)
    .withColumns(columns)
    .withRename(u.inline_rename);
  side.corgi_badge = u.corgi_badge;
  side.supports_kitty_graphics = u.supports_kitty_graphics;
  side.cell = u.cell_pixels;
  side.pictures = u.pictures;
  side.scope_label = u.scope_label;
  const new_binding = u.prefs
    .bindings()
    .filter(b => b.action.name === "new" || b.action.name === "new-agent")
    .sort(
      (a, b) => Number(a.prefixed) - Number(b.prefixed) || bindings.format(a).length - bindings.format(b).length,
    )[0];
  side.new_shortcut = new_binding
    ? `${new_binding.prefixed ? keymap.prefixName(u.prefs.prefix) + " " : ""}${bindings.format(new_binding)}`
    : null;
  side.workspace_scope = u.workspace_scope;
  side.resource_hover = u.resource_hover;
  side.corgi_intensity = u.corgi_setup?.previewIntensity(u.prefs) ?? u.prefs.corgi_intensity;
  side.dragged = u.dragged_agent ? u.dragged_agent.destination : null;
  side.dragged_workspace = u.dragged_workspace ? u.dragged_workspace.destination : null;
  return side;
}
/** The whole screen. Without `layout`, a machine that hasn't shown its
 * screen yet, there are no tabs or panes beside the sidebar. */
export function frame(
  layout: LayoutView | null,
  panes: Pane[],
  width: number,
  height: number,
  u: Ui,
  retained?: composition.Frame,
): string {
  const view = layout ?? new LayoutView(new Model(), new Selection());
  const model = view.model;
  const w = new Writer();
  const entries = u.dragged_agent
    ? u.dragged_agent.apply(u.agents)
    : u.sidebar_compact && u.dragged_workspace
      ? u.dragged_workspace.applyCompact(u.agents)
      : u.agents;
  const workspaces = !u.sidebar_compact && u.dragged_workspace ? u.dragged_workspace.apply(u.workspaces) : u.workspaces;
  const dragging = u.dragged_agent !== null || u.dragged_workspace !== null || u.docking?.dragging === true;
  const side = sidebarView(u, width, height);
  const signals: { quality: Quality; x: number; y: number }[] = [];
  if (u.pictures && u.cell_pixels && signalBars.fits(u.cell_pixels))
    side.signal_marks = (quality, x, y) => void signals.push({ quality, x, y });
  side.animate = u.animate;
  // Mouse tracking modes replace one another. Disabling first makes the host
  // briefly switch to a text pointer on every redraw.
  w.write("\x1b[?1003h");
  // Erase from home to the end, preserving Kitty image storage. ED 2
  // deletes cached images in Ghostty, even those without a placement.
  w.write("\x1b[?2026h\x1b[?25l\x1b[0m\x1b[H\x1b[J");
  const tab_end = width - side.panel;
  const tab_space = sat(tab_end - side.tabX(), 3);
  // The scrollbar shows while the pointer is where the wheel scrolls the tabs.
  const over_tabs = u.pointer !== null && u.pointer.y === side.tabY() && u.pointer.x >= side.tabX() && noOverlay(u);
  const thumb = over_tabs ? tabThumb(view, tab_end - side.tabX()) : null;
  // Marks take room in their tabs only where the host can show them.
  const marks: TabMark[] | null = u.pictures && u.cell_pixels ? [] : null;
  const trick_icons: trickUi.Icon[] | null = marks ? [] : null;
  side.trick_icons = trick_icons;
  const controls = u.trick_controls;
  const heldPopover =
    controls && u.pointer && trickUi.containsPopover(controls, u.pointer.x, u.pointer.y) ? controls.popover : null;
  if (controls) controls.hits.length = 0;
  if (controls) controls.popover = null;
  side.trick_controls = controls;
  side.title_items = u.title_tricks.filter((view): view is TrickTitle => view.kind === "title");
  // With every workspace closed, all but the way to create one steps back.
  const none = layout && !u.workspace_loading ? u.no_workspace : null;
  const on_none =
    none !== null && u.pointer !== null && noPopup(u) ? noWorkspace.hit(side.area(), u.pointer.x, u.pointer.y) : null;
  const on_create =
    on_none === "create" ||
    (none !== null && u.pointer !== null && noPopup(u) && side.hit(u.pointer.x, u.pointer.y).tag === "workspace_new");
  const create_lit = none !== null && (none.focused || on_create);
  // Over a dimmed sidebar the items keep their place but take no input.
  side.title_inert = none !== null;
  if (none) {
    const tabs = new Writer();
    drawTabs(tabs, view, panes, u.prefs.preset, side.tabX(), side.tabY(), tab_space, thumb, marks);
    sidebar.writeExit(w, tabs.buffered(), noWorkspace.dim);
  } else if (u.workspace_loading && model.count === 0) {
    w.write(`\x1b[${side.tabY() + 1};${side.tabX() + 1}H` + palette.fg("faint"));
    writeEllipsis(w, " ▰▰▰▰▰▰▰▰   ▰▰▰▰▰▰   ▰▰▰▰▰▰▰▰ ", tab_space);
    w.write(`\x1b[${side.area().y + 2};${side.area().x + 2}H` + palette.fg("muted"));
    writeEllipsis(w, i18n.t`Loading tabs…`, Math.max(0, side.area().w - 2));
    w.write("\x1b[0m");
  } else if (layout) drawTabs(w, view, panes, u.prefs.preset, side.tabX(), side.tabY(), tab_space, thumb, marks);
  if (u.tab_drop_x !== null)
    w.write(`\x1b[${side.tabY() + 1};${side.tabX() + u.tab_drop_x + 1}H\x1b[1m` + palette.fg("strong") + "│\x1b[0m");
  if (none) {
    const button = new Writer();
    noWorkspace.draw(button, side.area(), create_lit);
    // Behind a dialog, like the panes.
    if (dimsPanes(u)) sidebar.writeExit(w, button.buffered(), sidebar.spotlight_dim);
    else w.write(button.buffered());
  } else if (layout && model.count === 0 && !u.workspace_loading) {
    const prefix_key = keymap.prefixName(u.prefs.prefix);
    const hint = (action: Action, label: string) => {
      const binding =
        bindings.first(u.prefs.bindings(), action, true) ?? bindings.first(u.prefs.bindings(), action, false);
      return binding
        ? `${binding.prefixed ? prefix_key + " " : ""}${bindings.format(binding)}: ${label}`
        : `corgi action ${action.name}: ${label}`;
    };
    const newAgent = hint({ name: "new" }, i18n.t`agent picker`),
      shortcuts = hint({ name: "help" }, i18n.t`shortcuts`);
    const empty = i18n.t` No panes. ${newAgent} | ${shortcuts}`;
    w.write(`\x1b[${side.area().y + 1};${side.area().x + 1}H`);
    writeEllipsis(w, empty, side.area().w);
  }
  const area = side.area();
  let hovered_uri: string | null = null;
  let link_pointer = false;
  let resize_hover: Axis | null = null;
  // Pane images go in last, cut around the boxes drawn over them.
  const pictured: { pane: Pane; rect: Rect; hidden: boolean }[] = [];
  const covered: Rect[] = [];
  const cover = (box: Rect | null) => {
    if (box) covered.push(box);
  };
  const link_rect = u.link_card ? linkTooltip.cardGeometry(width, height, u.link_card) : null;
  const on_link_card = u.pointer !== null && link_rect !== null && link_rect.contains(u.pointer.x, u.pointer.y);
  const on_peek = u.pointer !== null && u.file_peek !== null && u.file_peek.rect.contains(u.pointer.x, u.pointer.y);
  const pinned = u.resource_card?.pinned ?? false;
  const card_rect =
    (!pinned && (!u.link_tooltip || u.pointer === null)) || u.agent_launcher !== null || u.corgi_setup !== null
      ? null
      : u.resource_card
        ? resourceTooltip.geometry(width, height, side.width, u.resource_card.anchor, u.resource_card.gpus)
        : null;
  const git_ws =
    u.git_card && u.agent_launcher === null && u.corgi_setup === null
      ? (u.workspaces.find(ws => u.git_card!.workspace !== null && ws.id === u.git_card!.workspace) ?? null)
      : null;
  const git_rect = git_ws
    ? gitTooltip.geometry(git_ws, width, height, u.git_card!.anchor.x, u.git_card!.anchor.y)
    : null;
  const on_git = u.pointer !== null && git_rect !== null && git_rect.contains(u.pointer.x, u.pointer.y);
  // The card hides links beneath it. Workspace rows it covers still take
  // presses, so they keep their own pointer.
  const on_card =
    u.pointer !== null &&
    card_rect !== null &&
    card_rect.contains(u.pointer.x, u.pointer.y) &&
    side.hit(u.pointer.x, u.pointer.y).tag !== "workspace";
  // The machine card hides the links beneath it too.
  const on_machine_card =
    u.pointer !== null && noOverlay(u) && !!u.connection_card?.rect.contains(u.pointer.x, u.pointer.y);
  // So does a title item's card, itself below Corgi's own.
  const title_hit =
    u.pointer !== null &&
    u.title_card &&
    titleCardShows(u) &&
    !on_link_card &&
    !on_peek &&
    !on_git &&
    !on_card &&
    !on_machine_card
      ? trickCard.hit(u.title_card, u.pointer.x, u.pointer.y)
      : null;
  const link_button =
    on_link_card && u.link_card ? linkTooltip.buttonAt(link_rect!, u.link_card, u.pointer!.x, u.pointer!.y) : null;
  if (u.pointer) {
    const pointer = u.pointer;
    if (on_link_card) {
      link_pointer = link_button !== null;
    } else if (on_machine_card) {
      link_pointer = false;
    } else if (title_hit) {
      link_pointer = title_hit.kind !== "card";
    } else if (on_git) {
      link_pointer = gitTooltip.rowAt(git_rect!, git_ws!, height, pointer.x, pointer.y) !== null;
    } else if (on_card) {
      const gpus = u.resource_card!.gpus;
      link_pointer =
        resourceTooltip.sortAt(card_rect!, pointer.x, pointer.y, gpus) !== null ||
        (resourceTooltip.rowAt(card_rect!, pointer.x, pointer.y, gpus) ?? Infinity) < u.resource_card!.count ||
        (pinned && resourceTooltip.buttonAt(card_rect!, pointer.x, pointer.y) !== null);
    } else if (u.scope_menu !== null) {
      link_pointer =
        side.hit(pointer.x, pointer.y).tag === "agent_scope" ||
        u.scope_menu.hit(side, width, height, pointer.x, pointer.y, u.prefs.sidebar_sorts) !== null;
    } else if (
      u.agent_launcher === null &&
      u.corgi_setup === null &&
      u.prompt_draw === null &&
      u.agent_search === null &&
      u.menu === null &&
      u.tab_menu === null &&
      u.dialog === null &&
      u.archive_dialog === null
    ) {
      if (u.port_menu) {
        const menu = u.port_menu;
        for (const ws of u.workspaces) {
          if (ws.id !== menu.workspace) continue;
          const index = menu.hit(ws, width, height, pointer.x, pointer.y);
          const url = index === null ? null : sidebar.workspaceUrl(ws, index);
          if (url !== null) hovered_uri = sidebar.linkStatus(ws, url);
          break;
        }
      } else {
        const port = sidebar.portAt(side, u.workspaces, pointer.x, pointer.y);
        link_pointer =
          sidebar.worktreeAt(side, u.workspaces, pointer.x, pointer.y) !== null ||
          port !== null ||
          corgiBadge.hit(u.corgi_badge, side.width, pointer.x, pointer.y);
        const found = side.hit(pointer.x, pointer.y);
        switch (found.tag) {
          case "toggle":
          case "workspace_new":
          case "workspace_scope":
          case "agent_scope":
          case "agent_new":
          case "agent_options":
          case "agent_selection":
          case "link_pane":
          case "active":
          case "archives":
          case "archived_workspace":
            link_pointer = true;
            break;
          case "workspace":
            link_pointer = link_pointer || side.unreadHit(u.workspaces[found.workspace], pointer.x, pointer.y);
            break;
          default:
            break;
        }
        // Pushing and just-pushed badges ignore clicks, so only Push and Retry point.
        const git = sidebar.gitActionWorkspace(side, u.workspaces, u.git_hover, pointer.x, pointer.y);
        if (git) link_pointer = link_pointer || git.git_push.phase === "idle" || git.git_push.phase === "failed";
        if (on_create || on_none !== null) link_pointer = true;
        if (layout && pointer.y === side.tabY() && pointer.x >= side.tabX()) {
          const add_x = side.tabX() + addTabX(view, width - side.tabX() - side.panel);
          link_pointer = link_pointer || (pointer.x >= add_x && pointer.x < add_x + 3);
        }
        hovered_uri = port?.url ? sidebar.linkStatus(port.workspace, port.url) : null;
        // The sidebar's last column drags its width, ahead of any control there.
        const grip = side.grip(pointer.x, pointer.y);
        if (grip) resize_hover = grip === "width" ? "horizontal" : "vertical";
        else if (u.review_width > 0 && pointer.x === width - u.review_width) resize_hover = "horizontal";
        else if (u.review_width > 0 && pointer.x > width - u.review_width && pointer.y === u.review_split)
          resize_hover = "vertical";
        else {
          const hit = view.dividerAt(area, pointer.x, pointer.y);
          if (hit) resize_hover = hit.axis;
        }
      }
    }
  }
  if (u.corgi_setup !== null && u.pointer && !on_link_card)
    link_pointer = u.corgi_setup.hit(width, height, u.pointer.x, u.pointer.y, u.inference, u.prefs) !== null;
  if (u.pointer) {
    const pointer = u.pointer;
    if (u.menu) {
      const menu = u.menu;
      const found = menu.hit(pointer.x, pointer.y);
      link_pointer =
        found.tag === "command" || found.tag === "previous" || found.tag === "next"
          ? true
          : found.tag === "close"
            ? pointer.y === menu.y && pointer.x >= menu.x && pointer.x < menu.x + menu.width
            : false;
    } else if (u.tab_menu) {
      link_pointer = u.tab_menu.hit(width, height, pointer.x, pointer.y) !== null;
    } else if (u.archive_dialog) {
      link_pointer = u.archive_dialog.view(width, height, area).hit(pointer.x, pointer.y) !== null;
    } else if (u.dialog) {
      link_pointer = NameView.init(width, height, u.dialog).points(pointer.x, pointer.y);
    }
  }
  if (u.agent_launcher !== null && u.pointer) {
    const pointer = u.pointer;
    const found = side.hit(pointer.x, pointer.y).tag;
    link_pointer =
      u.agent_launcher.hit(width, height, side, pointer.x, pointer.y) !== null ||
      u.agent_launcher.worktreeHit(width, height, side, pointer.x, pointer.y) !== null ||
      (u.agent_launcher.worktreeButton(width, height, side)?.contains(pointer.x, pointer.y) ?? false) ||
      found === "agent_new" ||
      found === "agent_options";
  }
  let file_pane_drag_shape: PointerShape | null = null;
  let file_pane_hover_shape: PointerShape | null = null;
  for (const place of view.placements(area)) {
    if (place.rect.w === 0 || place.rect.h === 0) continue;
    const p = panes.find(pane => pane.id === place.id);
    if (!p) continue;
    const r = place.rect;
    if (p.terminal.loaded === false && !p.dormant && !p.restoring) {
      w.write(w.cup(r.y + 1, r.x + 1) + palette.fg("muted"));
      writeEllipsis(w, i18n.t`Loading pane…`, Math.max(0, r.w - 2));
      w.write("\x1b[0m");
      continue;
    }
    if (p.view && u.file_pane(p.id, r, w, dimsPanes(u))) {
      w.write("\x1b[0m");
      const ptr = u.file_pane_pointer(p.id, r);
      if (ptr?.dragging) file_pane_drag_shape = ptr.shape;
      else if (ptr && u.pointer && r.contains(u.pointer.x, u.pointer.y)) file_pane_hover_shape = ptr.shape;
      continue;
    }
    p.terminal.updateRender();
    let hovered: bigint | null = null,
      forwarded: { uri: string; local: string } | null = null;
    if (
      u.pointer &&
      r.contains(u.pointer.x, u.pointer.y) &&
      !on_card &&
      !on_machine_card &&
      !title_hit &&
      !on_link_card &&
      !on_peek &&
      noOverlay(u)
    ) {
      const found = linkTooltip.at(p.terminal, r, u.pointer.x, u.pointer.y);
      // A path underlines once it's known to be a file.
      const link = found && (!found.path || u.file_link(p.id, found)) ? found : null;
      hovered = link?.id ?? null;
      hovered_uri = link?.uri ?? hovered_uri;
      const local = link && u.link_forwards?.local(link.uri);
      if (link && local) {
        forwarded = { uri: link.uri, local };
        if (local !== link.uri) hovered_uri = `${link.uri}  →  ${local}`;
      }
    }
    const dim = dimsPanes(u);
    if (retained && retainable(u, p, r, dim, hovered)) retained.pane(w, p.terminal, p.id, r);
    else {
      const rows = p.terminal.rows(p.id, r.x, r.y, r.w, r.h, dim, hovered);
      w.write(forwarded && hovered !== null ? pointLink(rows, p.id, hovered, forwarded.uri, forwarded.local) : rows);
    }
    w.write("\x1b[0m");
    if (p.restoring.length > 0 || p.dormant) {
      const id = p.id;
      drawRestoring(
        w,
        r,
        {
          command: p.restoring,
          name:
            p.label.length > 0
              ? p.label
              : p.agent.name.length > 0
                ? p.agent.name
                : p.agent.provider
                  ? providerName(p.agent)
                  : i18n.t`Terminal`,
          meta: p.dormant ? i18n.t`Resume with corgi pane wake ${id}` : restoringMeta(p, u.conversations),
          dig: p.dormant ? "asleep" : p.forking ? "forking" : "restoring",
        },
        Date.now() - p.restoring_since,
      );
    }
    // Kitty can't dim an image, so dimmed and covered panes keep their
    // images uploaded but don't place them.
    const hidden =
      dim ||
      dragging ||
      u.copy_mode ||
      u.signin_draw !== null ||
      u.signin_exit !== null ||
      p.restoring.length > 0 ||
      p.dormant;
    if (u.supports_kitty_graphics) pictured.push({ pane: p, rect: r, hidden });
    if (!hidden) {
      const patch = trickUi.decoration(u.tricks, agentRows.paneTrick(p, u.workspace_id), "pane");
      for (const box of trickUi.pane(w, patch, r, trick_icons, covered.length, controls)) cover(box);
    }
  }
  drawDividers(w, view, area, !u.sidebar_focus && !u.pane_opening);
  const sync_at = u.sync_notice ? syncNotice.locate(view, area, u.sync_notice.keys ? 2 : 1) : null;
  if (sync_at) {
    w.write(syncNotice.draw(u.sync_notice!, sync_at));
    cover(sync_at);
  }
  // Under the sidebar, which covers what a drawer hides.
  if (u.ghost)
    cover(drawGhost(w, u.ghost, side.drawer !== null ? side.width : u.ghost.area.x, side.band ? "top" : "bottom"));
  if (u.workspace_ghost) cover(drawWorkspaceGhost(w, u.workspace_ghost, panes, side, width, u.prefs.preset));
  const grips =
    u.pointer && noPopup(u) && !u.copy_mode && !u.sidebar_focus
      ? docking.hovered(docking.grips(view, side.area()), u.pointer.x, u.pointer.y, u.grip_hover)
      : [];
  const grip_images = u.supports_kitty_graphics && u.cell_pixels !== null;
  for (const grip of grips) {
    if (grip_images && grip.rect.w === 4) {
      w.write(w.cup(grip.rect.y + 1, grip.rect.x + 1) + new Style({ fg: "faint", bg: "bg" }).sgr());
      writeEllipsis(w, " :: ", grip.rect.w);
    } else {
      w.write(w.cup(grip.rect.y + 1, grip.rect.x + 1) + divider_focused);
      writeEllipsis(w, "┤", Math.min(1, grip.rect.w));
      if (grip.rect.w >= 3) w.write("\x1b[53;4m::\x1b[55;24m");
      if (grip.rect.w === 4) w.write("├");
      w.write("\x1b[0m");
    }
  }
  if (u.docking) for (const rect of drawDocking(w, u.docking, panes, side.area())) cover(rect);
  // The host may leave its last mouse report at the window edge.
  if (u.pointer && u.pointer.x > 0 && !dragging && !on_card && !title_hit && noOverlay(u)) {
    side.hovered = sidebar.hoverIndexAt(side, entries, u.pointer.x, u.pointer.y);
    if (!on_link_card && !on_peek && !on_git && !u.connection_card?.rect.contains(u.pointer.x, u.pointer.y))
      side.machine_hover = sidebar.machineHeaderAt(side, u.pointer.x, u.pointer.y)?.rect.y ?? null;
  }
  side.spotlight = u.worktree_spotlight;
  const sidebar_marks: { brand: Brand; x: number; y: number }[] = [];
  const dim_sidebar = none !== null && u.archived_workspaces.length === 0;
  const collect_brand = (brand: Brand, x: number, y: number) => {
    sidebar_marks.push({ brand, x, y });
  };
  if (!dim_sidebar && !u.sidebar_preview && u.pictures && u.cell_pixels) side.brand_marks = collect_brand;
  if (u.sidebar_preview) {
    const preview = u.sidebar_preview;
    const ghost = sidebarView(
      {
        ...u,
        ...preview,
        sidebar_header_push: null,
        sidebar_columns: preview.sidebar_columns ?? null,
      },
      width,
      height,
    );
    if (!dim_sidebar && u.pictures && u.cell_pixels) {
      ghost.brand_marks = collect_brand;
      if (signalBars.fits(u.cell_pixels)) ghost.signal_marks = (quality, x, y) => void signals.push({ quality, x, y });
    }
    const dimmed = new Writer();
    ghost.draw(dimmed, preview.agents, workspaces, u.archived_workspaces);
    sidebar.writeExit(w, dimmed.buffered(), 0.35);
  } else if (dim_sidebar) {
    const dimmed = new Writer();
    side.draw(dimmed, entries, workspaces, u.archived_workspaces);
    sidebar.writeExit(w, dimmed.buffered(), noWorkspace.dim);
    side.drawTitleRow(w, create_lit);
  } else {
    side.draw(w, entries, workspaces, u.archived_workspaces);
    if (none) side.drawTitleRow(w, create_lit);
  }
  if (u.git_hover !== null && !u.sidebar_preview) sidebar.drawGitAction(w, side, u.workspaces, u.git_hover);
  if (u.review_draw) u.review_draw(w);
  for (const rect of trickUi.overlays(w, u.tricks, area, trick_icons, covered.length, controls)) cover(rect);
  const title_card = titleCardShows(u) ? u.title_card : null;
  if (title_card) {
    trickCard.draw(w, title_card, trick_icons, covered.length + 1);
    cover(title_card.rect);
  }
  const paste_at = u.paste_card ? placeCard(view, panes, area, u.paste_card, u) : null;
  if (paste_at && u.pointer && pasteCard.linkAt(u.paste_card!, paste_at, u.pointer.x, u.pointer.y)) link_pointer = true;
  if (paste_at) {
    cover(new Rect(paste_at.x, paste_at.y, paste_at.w, paste_at.h));
    if (paste_at.arrow) cover(new Rect(paste_at.arrow.x, paste_at.arrow.y, 1, 1));
  }
  if (u.prefix) {
    drawPrefixBar(w, area, u.prefs.bindings(), u.prefs.prefix);
    if (area.h > 0) cover(new Rect(area.x, area.y + area.h - 1, area.w, 1));
  } else {
    // A card that doesn't fit its pane says why in the status line instead.
    const unplaced = u.paste_card !== null && paste_at === null ? u.paste_card.body.text() : null;
    const search = u.sidebar_focus === "agents" && u.sidebar_drawer === null ? i18n.t`/ search  ` : "";
    const toggle = u.agent_selection?.toggle ?? "",
      range = u.agent_selection?.range ?? "";
    const escape = u.agent_selection?.count ? i18n.t`Esc clear` : i18n.t`Esc back`;
    const sidebar_hint =
      u.sidebar_focus === "agents" && u.agent_selection
        ? u.agent_selection.visual
          ? i18n.t`↑↓ select more  ${range}/Enter done  Esc cancel`
          : i18n.t`↑↓ move  ${toggle} select  ↵ open  ${escape}`
        : i18n.t`SIDEBAR  ↑↓/j/k move  ↵ open  ${search}Esc back`;
    const text =
      hovered_uri ??
      unplaced ??
      (u.message.length > 0
        ? u.message
        : u.copy_mode
          ? i18n.t`SCROLL  j/k move  y copy viewport  q exit`
          : u.sidebar_focus
            ? sidebar_hint
            : "");
    // Beside the sidebar while it has focus, clear of its box's bottom edge.
    const waiting =
      noOverlay(u) && !pinned && !u.git_card?.pinned
        ? startupCard.banner(u.startup_waits, width, height, Date.now())
        : null;
    const chip_width = waiting?.rect.x ?? width;
    const chip_left = u.sidebar_focus ? side.beside() : 0;
    const download = !hovered_uri && !unplaced && u.message.length === 0 && !u.copy_mode ? u.download_progress : null;
    const ok_mark = !hovered_uri && !unplaced && u.message.length > 0 && u.message_mark === "ok";
    if (download?.active) {
      const now = Date.now();
      cover(downloadProgress.draw(w, download, chip_width, height, u.pointer, chip_left, now));
      u.animate?.(now + downloadProgress.tick_ms);
    } else if (text || !u.prompt_cue)
      cover(writeChip(w, text, chip_width, height, u.pointer, chip_left, ok_mark ? cue_mark.accent : null, "✓"));
    else cover(writeChip(w, u.prompt_cue.text, chip_width, height, u.pointer, 0, cue_mark[u.prompt_cue.tone]));
    if (waiting) {
      startupCard.drawBanner(w, waiting);
      cover(waiting.rect);
      if (u.pointer && waiting.rect.contains(u.pointer.x, u.pointer.y)) link_pointer = true;
    }
  }
  // The prefix bar covers the area's last row.
  const cursor_rows = area.y + area.h - (u.prefix && area.h > 0 ? 1 : 0);
  const pane_cursor_owned =
    model.count > 0 && !u.copy_mode && !u.link_tooltip && !u.review_focused && !u.pane_opening && noOverlay(u);
  let pane_cursor: composition.Cursor = null,
    cursor_style: CursorStyle = "default";
  if (pane_cursor_owned) {
    for (const place of view.placements(area)) {
      if (place.id !== view.selection.tabs[view.selection.active].focus || place.rect.h === 0) continue;
      const p = panes.find(pane => pane.id === place.id && pane.restoring.length === 0);
      if (!p || p.terminal.loaded === false) continue;
      cursor_style = p.terminal.cursorStyle();
      const cursor = p.terminal.cursor();
      if (cursor && cursor.x < place.rect.w && cursor.y < place.rect.h && place.rect.y + cursor.y < cursor_rows) {
        pane_cursor = { x: place.rect.x + cursor.x, y: place.rect.y + cursor.y };
      }
      if (pane_cursor && sync_at?.contains(pane_cursor.x, pane_cursor.y)) pane_cursor = null;
      if (pane_cursor && title_card && (title_card.held || title_card.rect.contains(pane_cursor.x, pane_cursor.y)))
        pane_cursor = null;
    }
  }
  if (paste_at) w.write(pasteCard.draw(u.paste_card!, paste_at, u.paste_copied));
  if (
    u.paste_progress &&
    !u.paste_card &&
    !u.copy_mode &&
    !u.prefix &&
    !u.review_focused &&
    !u.link_tooltip &&
    noOverlay(u)
  ) {
    const at = pasteProgress.locate(view, panes, area, u.paste_progress);
    if (at) w.write(pasteProgress.draw(u.paste_progress, at));
  }
  if (u.worktree_card) {
    const id = u.worktree_card.workspace,
      index = id === null ? -1 : workspaces.findIndex(ws => ws.id === id),
      ws = index >= 0 ? workspaces[index] : undefined;
    if (ws) {
      const badge = sidebar.worktreeBadge(side, workspaces, ws.id),
        tinted = ws.active || side.dragged_workspace === index,
        now = milliTimestamp(),
        shown = worktreeTooltip.listing(ws.worktrees, u.worktree_card, now);
      const rect = worktreeTooltip.geometry(
        width,
        height,
        side.width,
        badge?.y ?? u.worktree_card.anchor,
        shown.entries.length,
        shown.closed,
        u.worktree_card.lines(),
      );
      if (rect) {
        worktreeTooltip.draw(w, rect, ws.name, ws.cwd, ws.worktrees, u.worktree_card, badge, now, tinted);
        cover(rect);
        if (u.pointer && worktreeTooltip.sortAt(rect, u.pointer.x, u.pointer.y) !== null) link_pointer = true;
      } else cover(writeChip(w, i18n.t`Worktrees: enlarge terminal · Esc to close`, width, height, u.pointer));
    }
  } else if (git_ws && git_rect) {
    const card = u.git_card!;
    cover(sidebar.drawGitTooltip(w, git_ws, width, height, card.anchor.x, card.anchor.y, card.selected));
  } else if (u.startup_card) {
    const rect = startupCard.geometry(width, height, u.startup_waits.length);
    if (rect) {
      u.startup_card.draw(w, rect, u.startup_waits, Date.now());
      cover(rect);
    } else cover(writeChip(w, i18n.t`Startup waits: enlarge terminal · Esc to close`, width, height, u.pointer));
  } else if (pinned && card_rect) {
    const name = u.workspaces.find(ws => ws.id === u.resource_card!.workspace)?.name ?? "workspace";
    resourceTooltip.draw(w, card_rect, name, u.resources, u.resource_card!, u.pointer);
    cover(card_rect);
  } else if (u.link_tooltip && !u.link_card && u.agent_launcher === null && u.corgi_setup === null && u.pointer) {
    const pointer = heldPopover?.anchor ?? u.pointer;
    if (u.resource_card) {
      if (card_rect) {
        const name = u.workspaces.find(ws => ws.id === u.resource_card!.workspace)?.name ?? "workspace";
        resourceTooltip.draw(w, card_rect, name, u.resources, u.resource_card, pointer);
        cover(card_rect);
      }
    } else if (corgiBadge.hit(u.corgi_badge, side.width, pointer.x, pointer.y)) {
      const box = subagentTooltip.drawOverview(
        w,
        u.conversations,
        u.system_usage,
        u.system_working,
        u.system_model,
        u.system_model_name,
        u.release,
        u.accounts,
        width,
        height,
      );
      cover(box);
    } else {
      const git = sidebar.gitActionWorkspace(side, u.workspaces, u.git_hover, pointer.x, pointer.y);
      if (git) cover(sidebar.drawGitTooltip(w, git, width, height, pointer.x, pointer.y));
      else {
        const agent = sidebar.agentAt(side, u.agents, pointer.x, pointer.y);
        if (agent) {
          const target = agent.target;
          const patch = trickUi.decoration(
            sidebar.isAgent(target) && u.agent_tricks ? u.agent_tricks(target) : u.tricks,
            agent.trick,
            "popover",
          );
          const box = subagentTooltip.draw(
            w,
            u.conversations,
            agent,
            width,
            height,
            pointer.x,
            pointer.y,
            u.accounts,
            patch,
            trick_icons,
            covered.length + 1,
            controls,
          );
          cover(box);
          if (box && controls && patch.content) controls.popover = { rect: box, anchor: pointer };
        }
      }
    }
  }
  // Over the push card it previews, so the card's rows stay where they were.
  if (u.review_ghost) {
    u.review_ghost.draw(w);
    cover(u.review_ghost.rect);
  }
  if (u.copy_feedback && width >= 27 && height >= 5) {
    cover(new Rect(width - 27, 1, 27, 3));
    const toast_x = width - 26;
    w.write("\x1b7" + new Style({ fg: "line", bg: "bg" }).sgr());
    w.write(`\x1b[2;${toast_x}H╭─────────────────────────╮`);
    w.write(
      `\x1b[3;${toast_x}H│ ` +
        palette.fg("strong") +
        "● \x1b[1mCopied to clipboard\x1b[22m" +
        palette.fg("line") +
        "   │",
    );
    w.write(`\x1b[4;${toast_x}H╰─────────────────────────╯`);
    w.write("\x1b[0m\x1b8");
  }
  covered.push(...menuBoxes(u, width, height, area));
  if (u.menu) u.menu.draw(w);
  if (u.tab_menu) u.tab_menu.draw(w, width, height);
  if (u.port_menu) {
    const menu = u.port_menu;
    const ws = u.workspaces.find(item => item.id === menu.workspace);
    if (ws) menu.draw(w, ws, width, height);
  }
  if (u.archive_dialog) {
    const pictures = u.pictures,
      cell = u.cell_pixels;
    u.archive_dialog.view(width, height, area).draw(
      w,
      pictures && cell && !u.signin_draw && !u.signin_exit
        ? (brand, col, row) => {
            if (
              u.link_card &&
              link_rect &&
              (link_rect.contains(col, row) || link_rect.contains(col + tabIcons.cols - 1, row))
            )
              return false;
            return tabIcons.place(pictures, brand, col, row, cell, true);
          }
        : null,
      u.pointer,
    );
  }
  if (u.dialog) {
    const dialog = u.dialog;
    let number = model.count + 1;
    if ("rename" in dialog.target) {
      const target = dialog.target.rename;
      const i = model.tabs.slice(0, model.count).findIndex(tab => tab.id === target);
      if (i >= 0) number = i + 1;
    }
    dialog.pictures = u.pictures;
    const box = NameView.init(width, height, dialog);
    box.draw(dialog, w, number);
    cover(new Rect(box.x, box.y, box.width, box.height));
  }
  if (u.scope_menu) {
    u.scope_menu.draw(w, side, width, height, u.prefs.agentListMode(), u.prefs.sidebar_sorts);
    cover(
      u.scope_menu.transition.active
        ? ScopeMenu.bounds(side, width, height, false)
        : u.scope_menu.bounds(side, width, height),
    );
  }
  const managed =
    u.corgi_setup?.item === "agents" && u.corgi_setup.agents
      ? u.corgi_setup.agents
      : u.agent_launcher?.managing
        ? u.agent_launcher
        : null;
  if (managed) {
    managed.manager.cell = u.supports_kitty_graphics ? u.cell_pixels : null;
    managed.manager.pointer_at = u.pointer;
  }
  // Marks sit above text: none under a sign-in drawn over them, none under
  // a link card, and none under the prompt but its own.
  const pictures = u.pictures,
    cell = u.cell_pixels,
    card = u.link_card && u.pointer ? link_rect : null,
    brand_marks: Marks | null =
      pictures && cell && !u.signin_draw && !u.signin_exit
        ? (provider, col, row) => {
            const brand = brandOf(provider);
            if (!brand || card?.contains(col, row) || card?.contains(col + tabIcons.cols - 1, row)) return false;
            return tabIcons.place(pictures, brand, col, row, cell, true);
          }
        : null,
    menu_marks = u.prompt_draw ? null : brand_marks;
  if (u.agent_launcher) {
    // None under the setup drawn over the launcher.
    u.agent_launcher.marks = u.corgi_setup ? null : menu_marks;
    u.agent_launcher.draw(w, width, height, side);
    cover(u.agent_launcher.bounds(width, height, side));
  }
  // Settings' Manage agents and model picker wear them as the launcher's does.
  if (u.corgi_setup?.agents) u.corgi_setup.agents.manager.marks = menu_marks;
  if (u.corgi_setup) {
    u.corgi_setup.marks = menu_marks;
    cover(u.corgi_setup.draw(w, u.inference, u.prefs, width, height));
  }
  if (u.pictures && managed?.manager.last_box && !managed.transition.active)
    managed.manager.glideImage(u.pictures, managed.manager.last_box, managed.manageModel());
  cover(signinExit.draw(w, u.added_feedback, width, height, u.signin_exit));
  const prompt = u.prompt_draw ? u.prompt_draw(w, brand_marks) : [];
  covered.push(...prompt);
  // The badge goes once the prompt has said where it drew.
  if (u.corgi_badge === "image") {
    w.write(side.width > 0 && !badgeCovered(u, side, width, height, prompt) ? corgiBadge.place() : corgiBadge.hide);
  }
  // A sign-in takes the whole screen, its cursor included.
  if (u.signin_draw) {
    hovered_uri = u.signin_draw(w, on_link_card ? null : u.pointer)?.uri ?? null;
    link_pointer = link_button !== null;
    resize_hover = null;
  } else {
    side.searchCursor(w);
    side.renameCursor(w, workspaces);
  }
  if (u.signin_exit) w.write("\x1b[?25l");
  if (u.link_card && link_rect && u.pointer) {
    w.write("\x1b[?25l");
    pane_cursor = null;
    linkTooltip.draw(w, link_rect, u.link_card, u.link_card.selected ?? link_button);
    if (u.pictures && u.link_card.thumbnail) linkThumbnail.place(u.pictures, link_rect, u.link_card.thumbnail);
    cover(link_rect);
  }
  if (u.file_peek) {
    w.write("\x1b[?25l");
    pane_cursor = null;
    u.file_peek.draw(w);
    cover(u.file_peek.rect);
    // Its lines open the file where they show it.
    if (on_peek) link_pointer = true;
  }
  // Hidden under an overlay, it takes no keys.
  if (u.connection_card) u.connection_card.shown = noOverlay(u);
  if (u.connection_card && noOverlay(u)) {
    const card_cursor = connectivityCard.draw(w, u.connection_card);
    cover(u.connection_card.rect);
    pane_cursor = card_cursor;
    if (card_cursor) cursor_style = "default";
  }
  if (u.pictures && u.images && u.cell_pixels) {
    const { pictures, images, cell_pixels } = u;
    for (const { pane, rect, hidden } of pictured) {
      const read = (id: string, offset: number) => pane.terminal.image(id, offset);
      images.draw(pictures, pane.terminal.images, rect, cell_pixels, read, hidden);
    }
  }
  if (u.pictures && grip_images && !u.signin_draw && !u.signin_exit)
    dockingGrip.draw(
      u.pictures,
      grips.map(g => g.rect).filter(r => r.w === 4),
      u.cell_pixels!,
    );
  const preview_fade = u.sidebar_preview ? 0.35 : 0;
  if (u.pictures && u.cell_pixels && !u.signal_bars_hidden && !u.signin_draw && !u.signin_exit)
    for (const { quality, x, y } of signals)
      signalBars.place(u.pictures, quality, x, y, u.cell_pixels, false, preview_fade);
  if (u.pictures && u.cell_pixels && !u.agent_launcher && !u.corgi_setup && !u.signin_draw && !u.signin_exit) {
    for (const { brand, x, y } of sidebar_marks)
      tabIcons.place(u.pictures, brand, x, y, u.cell_pixels, false, preview_fade);
  }
  if (marks && u.pictures && u.cell_pixels && !u.agent_launcher && !u.corgi_setup && !u.signin_draw && !u.signin_exit)
    for (const { brand, x } of marks) tabIcons.place(u.pictures, brand, x, side.tabY(), u.cell_pixels);
  if (
    trick_icons &&
    u.pictures &&
    u.cell_pixels &&
    !u.agent_launcher &&
    !u.corgi_setup &&
    !u.signin_draw &&
    !u.signin_exit
  )
    for (const { brand, x, y, covered: from } of trick_icons)
      if (
        !covered
          .slice(from)
          .some(box => box.y <= y && box.y + box.h > y && box.x < x + tabIcons.cols && box.x + box.w > x)
      )
        tabIcons.place(u.pictures, brand, x, y, u.cell_pixels, true);
  if (controls) {
    if (!noOverlay(u)) controls.popover = null;
    controls.hits =
      noOverlay(u) && !dragging && !u.copy_mode && !u.review_keys
        ? controls.hits.filter(
            hit =>
              !covered
                .slice(hit.covered)
                .some(
                  box =>
                    box.x < hit.rect.x + hit.rect.w &&
                    box.x + box.w > hit.rect.x &&
                    box.y < hit.rect.y + hit.rect.h &&
                    box.y + box.h > hit.rect.y,
                ),
          )
        : [];
    if (u.pointer && controls.hits.some(hit => hit.rect.contains(u.pointer!.x, u.pointer!.y))) link_pointer = true;
  }
  if (dragging) {
    w.write("\x1b[?25l");
    pane_cursor = null;
  }
  if (pane_cursor_owned) {
    if (retained?.panes.length) {
      retained.cursor = pane_cursor;
      retained.cursor_style = cursor_style;
      retained.cursor_at = w.s.length;
    } else w.write(composition.cursorBytes(pane_cursor, cursor_style));
  } else if (retained?.panes.length) retained.reusable = false;
  // Include the shape in each complete frame so reconnects and overlay changes
  // cannot leave the host pointer stuck on a previously hovered link.
  // iTerm2 has a pointing hand and an open hand, but no closed-hand shape.
  // "default" also clears its override because unrecognized names reset it.
  const axis = u.resizing ?? resize_hover;
  const over_grip =
    u.resizing === null &&
    u.pointer !== null &&
    grips.some(g => g.rect.contains(u.pointer!.x, u.pointer!.y)) &&
    !covered.some(b => b.contains(u.pointer!.x, u.pointer!.y));
  const manager_box = managed?.manager.last_box,
    manager_shape =
      managed &&
      manager_box &&
      u.pointer &&
      (manager_box.contains(u.pointer.x, u.pointer.y) || managed.manager.drag?.active)
        ? managed.manager.pointerShape(manager_box, managed.manageModel(), u.pointer.x, u.pointer.y)
        : null;
  const pointerName = (s: PointerShape): string =>
    s === "pointer"
      ? handShape(u.iterm2_pointer)
      : (s === "grab" || s === "grabbing") && u.iterm2_pointer
        ? "fleur"
        : s === "text" && u.iterm2_pointer
          ? "xterm"
          : s;
  const hover_file_shape =
    file_pane_hover_shape !== null &&
    u.pointer !== null &&
    noOverlay(u) &&
    !on_card &&
    !on_machine_card &&
    !on_link_card &&
    !on_peek &&
    !covered.some(b => b.contains(u.pointer!.x, u.pointer!.y))
      ? file_pane_hover_shape
      : null;
  const machine_card_shape =
    on_machine_card && u.connection_card
      ? (connectivityCard.pointerShape(u.connection_card, u.pointer!.x, u.pointer!.y) ?? "default")
      : null;
  const shape =
    manager_shape !== null
      ? pointerName(manager_shape)
      : machine_card_shape !== null
        ? pointerName(machine_card_shape)
        : dragging
          ? u.iterm2_pointer
            ? "fleur"
            : "grabbing"
          : file_pane_drag_shape !== null
            ? pointerName(file_pane_drag_shape)
            : over_grip
              ? u.iterm2_pointer
                ? "fleur"
                : "grab"
              : axis !== null
                ? axis === "horizontal"
                  ? u.iterm2_pointer
                    ? "sb_h_double_arrow"
                    : "ew-resize"
                  : u.iterm2_pointer
                    ? "sb_v_double_arrow"
                    : "ns-resize"
                : link_pointer || hovered_uri !== null
                  ? handShape(u.iterm2_pointer)
                  : hover_file_shape !== null
                    ? pointerName(hover_file_shape)
                    : "default";
  w.write(`\x1b]22;${shape}\x1b\\`);
  w.write("\x1b[?2026l");
  if (retained) for (const rect of covered) retained.cover(rect);
  // Pictures are cut around everything drawn over them.
  if (u.pictures) for (const rect of covered) u.pictures.cover(rect);
  return w.buffered();
}

/** What a reopened or forked agent's card says under the corgi digging its
 * title out, or a dormant one's under the corgi asleep. */
export interface Restoring {
  command: string;
  name: string;
  /** Provider, model and folder. */
  meta: string;
  dig: corgiAnimation.Dig | "asleep";
}
/** "claude · Opus 4.7 · ~/dev/corgi", leaving out a model Corgi hasn't seen. */
function restoringMeta(p: Pane, conversations: any[]): string {
  const folder = directoryLabel(p.agent.cwd.length > 0 ? p.agent.cwd : p.cwd, process.env.HOME ?? null, 160);
  const model = conversations.find(c => c.id === p.agent.conversation)?.model_name ?? "";
  return model.length > 0 ? `${providerName(p.agent)} · ${model} · ${folder}` : `${providerName(p.agent)} · ${folder}`;
}
/** A command's words as a shell reads them, each flag kept with its value. */
export function shellUnits(command: string): string[] {
  const words: [number, number][] = [];
  let i = 0;
  while (i < command.length) {
    while (i < command.length && command[i] === " ") i += 1;
    if (i === command.length) break;
    const start = i;
    let quoted = false;
    for (; i < command.length; i++) {
      if (command[i] === "\\" && !quoted) i += 1;
      else if (command[i] === "'") quoted = !quoted;
      else if (command[i] === " " && !quoted) break;
    }
    // The last word Corgi keeps takes the rest.
    if (words.length === 64) {
      words[63][1] = command.length;
      break;
    }
    words.push([start, Math.min(i, command.length)]);
  }
  const units: string[] = [];
  for (let k = 0; k < words.length && units.length < 64; k++) {
    const start = words[k][0];
    if (command[start] === "-" && k + 1 < words.length && command[words[k + 1][0]] !== "-") k += 1;
    units.push(command.slice(start, words[k][1]));
  }
  return units;
}
/** Lines of the command after "$ ", breaking between words as a shell prints
 * it: " \\" ends each line but the last, and the rest indent four. */
export interface CommandLine {
  first: number;
  count: number;
}
export function commandLines(units: string[], width: number, limit = 16): CommandLine[] {
  const out: CommandLine[] = [];
  let start = 0;
  let used = 2;
  units.forEach((unit, i) => {
    const cells = displayWidth(unit);
    if (i > start && used + 1 + cells + 2 > width && out.length + 1 < limit) {
      out.push({ first: start, count: i - start });
      start = i;
      used = 4 + cells;
    } else used += cells + (i > start ? 1 : 0);
  });
  out.push({ first: start, count: units.length - start });
  return out;
}
/** A card over a reopened or forked agent's old screen until the agent draws
 * its own: the corgi digs the title out, centered; the agent's name,
 * provider, model and folder, and the command it runs sit under it. Rows
 * that don't fit go, the command first. */
export function drawRestoring(w: Writer, r: Rect, band: Restoring, shown_ms: number): void {
  const panel = new Style({ fg: "text", bg: "surface" }).sgr();
  const border = new Style({ fg: "line", bg: "surface" }).sgr();
  const word = band.dig === "asleep" ? corgiAnimation.Asleep.wordWidth : corgiAnimation.Dig.wordWidth(band.dig);
  const lead = corgiAnimation.Dig.lead;
  if (r.w < word + 4 || r.h === 0) return;
  const units = shellUnits(band.command);
  const text = Math.max(displayWidth(band.name), displayWidth(band.meta), Math.min(displayWidth(band.command) + 2, 58));
  const bw = Math.min(r.w, Math.max(text + 6, word + 2 * lead + 6));
  const inner = sat(bw, 6);
  const lines = band.command ? commandLines(units, inner) : [];
  // Borders and padding, the title, then a gap and the details that fit.
  let details = 2 + lines.length;
  while (details > 0 && 6 + details > r.h) details = details > 2 ? 2 : 0;
  const bh = details > 0 ? 6 + details : Math.min(r.h, 5);
  const bx = r.x + Math.floor((r.w - bw) / 2);
  const by = r.y + Math.floor((r.h - bh) / 2);
  if (bh >= 3) {
    for (let row = 0; row < bh; row++) {
      w.write(`\x1b[${by + row + 1};${bx + 1}H` + border);
      const edge = row === 0 || row + 1 === bh;
      w.write(row === 0 ? "╭" : row + 1 === bh ? "╰" : "│");
      if (edge) w.write("─".repeat(bw - 2));
      else {
        w.write(panel);
        w.splat(" ", bw - 2);
        w.write(border);
      }
      w.write(row === 0 ? "╮" : row + 1 === bh ? "╯" : "│");
    }
  } else
    for (let row = 0; row < bh; row++) {
      w.write(`\x1b[${by + row + 1};${bx + 1}H` + panel);
      w.splat(" ", bw);
    }
  // The title is centered; the corgi's scene sits before it when it fits.
  const title_y = by + Math.min(Math.floor(bh / 2), 2);
  const word_x = bx + Math.floor((bw - word) / 2);
  const scene = word_x >= bx + 1 + lead;
  w.write(`\x1b[${title_y + 1};${(scene ? word_x - lead : word_x) + 1}H` + panel);
  if (band.dig === "asleep") w.write(corgiAnimation.writeAsleep(scene ? corgiAnimation.Asleep.width : word));
  else w.write(corgiAnimation.writeUnearth(scene ? corgiAnimation.Dig.width(band.dig) : word, shown_ms, band.dig));
  if (details === 0) return w.write("\x1b[0m");
  const x = bx + 3;
  const y = by + 4;
  w.write(`\x1b[${y + 1};${x + 1}H` + new Style({ fg: "strong", bg: "surface", bold: true }).sgr());
  writeEllipsis(w, band.name, inner);
  w.write(`\x1b[${y + 2};${x + 1}H` + new Style({ fg: "muted", bg: "surface" }).sgr());
  writeEllipsis(w, band.meta, inner);
  if (details > 2)
    lines.forEach((line, i) => {
      let out = units.slice(line.first, line.first + line.count).join(" ");
      if (byteLength(out) > 512) out = byteSlice(out, 512);
      if (i + 1 < lines.length && byteLength(out) + 2 <= 512) out += " \\";
      w.write(`\x1b[${y + 3 + i};${x + 1}H`);
      if (i === 0) {
        w.write(
          new Style({ fg: "muted", bg: "surface", bold: true }).sgr() +
            "$ " +
            new Style({ fg: "faint", bg: "surface" }).sgr(),
        );
        writeEllipsis(w, out, sat(inner, 2));
      } else {
        w.write(new Style({ fg: "faint", bg: "surface" }).sgr() + "    ");
        writeEllipsis(w, out, sat(inner, 4));
      }
    });
  w.write("\x1b[0m");
}
/** The box-drawing glyph joining a divider cell with its neighbors on each side. */
function dividerGlyph(up: boolean, down: boolean, left: boolean, right: boolean, horizontal: boolean): string {
  if (up && down) return left && right ? "┼" : left ? "┤" : right ? "├" : "│";
  if (left && right) return up ? "┴" : down ? "┬" : "─";
  if (up) return left ? "┘" : right ? "└" : "│";
  if (down) return left ? "┐" : right ? "┌" : "│";
  return horizontal ? "│" : "─";
}
/** Half the pane area as entering `g`'s agent would show it, dimmed beside a
 * dashed edge naming it from column `left`, past a drawer: the bottom half,
 * or the top under a sidebar on top, nearer its list. Every cell sits where
 * entering leaves it, so entering only reveals the rest. */
export function drawGhost(w: Writer, g: Ghost, left = g.area.x, half: "top" | "bottom" = "bottom"): Rect | null {
  const { pane, rect, area } = g;
  const cut = area.y + Math.floor(area.h / 2);
  if (cut === area.y || area.w === 0) return null;
  const top = half === "top",
    name = pane.label || pane.agent.name || providerName(pane.agent);
  w.write("\x1b[0m" + ghost_band);
  for (let y = top ? area.y : cut; y < (top ? cut : area.y + area.h); y++) {
    w.write(`\x1b[${y + 1};${area.x + 1}H`);
    w.splat(" ", area.w);
  }
  if (top) {
    if (rect.y < cut) {
      pane.terminal.updateRender();
      w.write(pane.terminal.rows(pane.id, rect.x, rect.y, rect.w, Math.min(rect.h, cut - rect.y), true, null));
    }
    // The dashed edge sits on the row below the band.
    drawEdge(w, cut, left, area.x + area.w - left, name, "↑");
    return new Rect(area.x, area.y, area.w, cut - area.y + 1);
  }
  const from = Math.max(0, cut - rect.y);
  if (from < rect.h) {
    pane.terminal.updateRender();
    w.write(rowsFrom(pane.terminal.rows(pane.id, rect.x, rect.y, rect.w, rect.h, true, null), rect, from));
  }
  // The dashed edge sits on the row above the band.
  drawEdge(w, cut - 1, left, area.x + area.w - left, name, "↓");
  return new Rect(area.x, cut - 1, area.w, area.y + area.h - cut + 1);
}
/** A ghost's dashed edge on row `y`, `room` columns from `left`, naming it
 * between arrows that point at it. */
function drawEdge(w: Writer, y: number, left: number, room: number, text: string, arrow: "↑" | "↓"): void {
  const label = new Writer();
  writeEllipsis(label, text, sat(room, 12));
  const name = label.buffered();
  w.write(`\x1b[0m\x1b[${y + 1};${left + 1}H${ghost_edge}┄┄ ${ghost_label}${arrow} ${name} ${arrow}${ghost_edge} `);
  w.write("┄".repeat(sat(room, 8 + displayWidth(name))) + "\x1b[0m");
}
/** The top half of the screen as switching to `g`'s workspace would show it,
 * its tabs included, dimmed over a dashed edge naming it, past a drawer.
 * The mirror of `drawGhost`: every cell sits where switching leaves it. */
export function drawWorkspaceGhost(
  w: Writer,
  g: WorkspaceGhost,
  panes: Pane[],
  side: SidebarView,
  width: number,
  preset: keymap.Preset,
): Rect | null {
  const area = side.area();
  const cut = area.y + Math.floor(area.h / 2);
  if (cut === area.y || area.w === 0) return null;
  const tabs = side.tabX(),
    tab_space = sat(width - tabs - side.panel, 3);
  w.write(`\x1b[0m\x1b[${side.tabY() + 1};${tabs + 1}H`);
  w.splat(" ", sat(width - side.panel, tabs));
  w.write(ghost_band);
  for (let y = area.y; y < cut; y++) {
    w.write(`\x1b[${y + 1};${area.x + 1}H`);
    w.splat(" ", area.w);
  }
  drawTabs(w, g.view, panes, preset, tabs, side.tabY(), tab_space, null);
  for (const place of g.view.placements(area)) {
    const r = place.rect,
      p = panes.find(pane => pane.id === place.id);
    if (!p || r.w === 0 || r.y >= cut) continue;
    p.terminal.updateRender();
    w.write(p.terminal.rows(p.id, r.x, r.y, r.w, Math.min(r.h, cut - r.y), true, null));
  }
  drawDividers(w, g.view, area, false, cut);
  const left = side.drawer !== null ? side.width : area.x;
  // The dashed edge sits on the row below the band.
  drawEdge(w, cut, left, area.x + area.w - left, directoryLabel(g.name, null, 160), "↑");
  // From the tabs down: a sidebar on top keeps its own images.
  return new Rect(area.x, side.tabY(), area.w, cut + 1 - side.tabY());
}
/** `rows` from viewport row `from` on: each row opens with its own cursor move and style. */
function rowsFrom(rows: string, rect: Rect, from: number): string {
  if (from === 0) return rows;
  const at = rows.indexOf(`\x1b[${rect.y + from + 1};${rect.x + 1}H`);
  return at < 0 ? "" : rows.slice(at);
}
/** Without `outline`, as while the sidebar has focus, no pane's border
 * stands out. Rows from `bottom` on are left alone. */
export function drawDividers(w: Writer, view: LayoutView, area: Rect, outline = true, bottom = area.y + area.h): void {
  const borders: Border[] = view.borders(area);
  let focused = new Rect();
  for (const place of view.placements(area))
    if (outline && place.id === view.selection.tabs[view.selection.active].focus) focused = place.rect;
  for (const border of borders) {
    const r = border.rect;
    for (let y = r.y; y < Math.min(r.y + r.h, bottom); y++) {
      let highlighted = touchesPane(focused, r.x, y);
      w.write(highlighted ? divider_focused : divider_plain);
      w.write(`\x1b[${y + 1};${r.x + 1}H`);
      for (let x = r.x; x < r.x + r.w; x++) {
        const selected = touchesPane(focused, x, y);
        if (selected !== highlighted) {
          w.write(selected ? divider_focused : divider_plain);
          highlighted = selected;
        }
        let left = false;
        let right = false;
        let up = false;
        let down = false;
        for (const other of borders) {
          if (x > area.x && other.rect.contains(x - 1, y)) left = true;
          if (x + 1 < area.x + area.w && other.rect.contains(x + 1, y)) right = true;
          if (y > area.y && other.rect.contains(x, y - 1)) up = true;
          if (y + 1 < area.y + area.h && other.rect.contains(x, y + 1)) down = true;
        }
        // The outline turns its corners rather than run on into a plain divider.
        if (selected) {
          up &&= touchesPane(focused, x, y - 1);
          down &&= touchesPane(focused, x, y + 1);
          left &&= touchesPane(focused, x - 1, y);
          right &&= touchesPane(focused, x + 1, y);
        }
        w.write(dividerGlyph(up, down, left, right, border.axis === "horizontal"));
      }
    }
  }
  w.write("\x1b[0m");
}
export function touchesPane(r: Rect, x: number, y: number): boolean {
  if (r.w === 0 || r.h === 0) return false;
  // Include the junction cells at the corners of the selected pane.
  return x + 1 >= r.x && x <= r.x + r.w && y + 1 >= r.y && y <= r.y + r.h;
}
