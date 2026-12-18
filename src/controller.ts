import * as workspaceArchive from "./workspace_archive";
import * as webLinks from "./web_links";
import type { Input, Mouse } from "./terminal_input";
import * as archiveSummary from "./archive_summary";
import * as workspaceActivity from "./workspace_activity";
//! Viewer-owned navigation, dialogs, input and rendering. Shared mutations
//! are RPC operations. Mirrors controller.zig; methods that call the daemon
//! are async and run one at a time from the viewer loop.
import { homedir, hostname } from "node:os";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { basename, dirname, isAbsolute } from "node:path";
import * as keys from "./keys";
import * as keyboard from "./keyboard";
import * as textArea from "./text_area";
import * as keymap from "./keymap";
import * as i18n from "./i18n";
import * as localeHost from "./locale_host";
import * as bindings from "./bindings";
import * as onboarding from "./onboarding";
import * as shortcutHelp from "./keybinding_help";
import * as keybindingFile from "./keybinding_file";
import * as palette from "./palette";
import * as corgiAnimation from "./corgi_animation";
import type { Colors as TerminalColors } from "./terminal_palette";
import type { Snapshot as TerminalSnapshot } from "./terminal_info";
import {
  Rect,
  View as LayoutView,
  Model,
  Selection,
  max_workspaces,
  type Axis,
  type Direction,
  type Divider,
} from "./layout";
import * as render from "./render";
import * as composition from "./composition";
import { ResizeView, TabMenu, type Item as TabMenuItem } from "./commands";
import { Dialog, View as NameView, name_limit } from "./name_dialog";
import { ClickHistory, InlineRename, type RenameTarget } from "./inline_rename";
import * as sidebar from "./sidebar";
import * as topColumns from "./top_columns";
import type { Entry, Target, WorkspaceEntry } from "./sidebar";
import * as resources from "./trackers/resources";
import * as agentNavigation from "./agent_navigation";
import * as sidebarFocus from "./sidebar_focus";
import * as agentSelection from "./agent_selection";
import { Picker as AgentPicker } from "./agent_navigation";
import { State as Navigation } from "./navigation";
import * as navigation from "./navigation";
import {
  Runtime,
  call,
  unread,
  acknowledge,
  providerName,
  statsAny,
  type Agent,
  type FileView,
  type Transport,
  type Pane,
  type Terminal,
  type Workspace,
  type Headless,
} from "./mirror";
import { bind as bindAction, needsPane, scope as actionScope, type Action, type Template } from "./action";
import * as corgiBadge from "./corgi_badge";
import * as forkHero from "./fork_hero";
import * as newWorkspace from "./new_workspace";
import * as noWorkspace from "./no_workspace";
import { State as SidebarRows } from "./sidebar_rows";
import * as workspaceRows from "./workspace_rows";
import * as agentLauncher from "./agent_launcher";
import { Menu as LauncherMenu, Row, keyAgent, type Row as LauncherRow } from "./agent_launcher";
import * as agentManager from "./agent_manager";
import * as agentModels from "./agent_models";
import * as agentProfiles from "./agent_profiles";
import * as launcherOrder from "./launch/order";
import * as launcherData from "./launcher_data";
import { Stream as LaunchPreviewStream } from "./launch_preview_stream";
import * as launcherResume from "./launcher_resume";
import { workspaceFor } from "./cli";
import { Menu as SetupMenu, Summarizer, type Apply as SetupApply } from "./corgi_setup";
import type { Use } from "./inference/setup";
import * as shellPicker from "./shell_picker";
import { installedShells } from "./launch/command";
import * as linkTooltip from "./link_tooltip";
import * as hostImages from "./host_images";
import * as handoffUpload from "./handoff_upload";
import * as linkThumbnail from "./link_thumbnail";
import * as fileAccess from "./file_access";
import * as fileRef from "./file_ref";
import * as filePane from "./file_pane";
import * as filePeek from "./file_peek";
import * as paneImages from "./pane_images";
import * as startupCard from "./startup_card";
import * as resourceTooltip from "./resource_tooltip";
import type { Card as ConnectionCard } from "./connectivity_card";
import type { State as SyncNotice } from "./sync_notice";
import * as gitTooltip from "./git_tooltip";
import type { Signal } from "./trackers/resources";
import * as worktreeTooltip from "./worktree_tooltip";
import * as viewerRef from "./viewer_ref";
import * as worktreeAgents from "./worktree_agents";
import * as agentSections from "./agent_sections";
import * as agentOrder from "./agent_order";
import * as agentRows from "./agent_rows";
import { section, type Section, type Target as OrderTarget } from "./agent_order";
import * as worktrees from "./worktrees";
import * as worktreeRemoval from "./worktree_removal";
import * as rpc from "./rpc";
import type { CommandInput, Op, PickResult, PickUnit } from "./protocol";
import * as protocol from "./protocol";
import * as launcherWorktree from "./launcher_worktree";
import * as preferences from "./preferences";
import type { Preferences } from "./preferences";
import { Host } from "./host";
import { Drag as AgentDrag } from "./agent_drag";
import * as docking from "./docking";
import * as optimistic from "./optimistic";
import { Drag as TabDrag } from "./docking_drag";
import { Drag as WorkspaceDrag } from "./workspace_drag";
import { double_click_ms, milliTimestamp, microTimestamp } from "./clock";
import * as ghosttyIntegration from "./ghostty_integration";
import * as hostClipboard from "./host_clipboard";
import * as framePacing from "./frame_pacing";
import * as downloadProgress from "./download_progress";
import * as pasteCard from "./paste_card";
import * as pasteProgress from "./paste_progress";
import * as panel from "./review/panel";
import * as reviewReader from "./review/reader";
import * as summaries from "./review/summaries";
import * as subagentTooltip from "./subagent_tooltip";
import * as viewerNative from "./viewer_native";
import * as signin from "./signin";
import * as signinClient from "./signin_client";
import * as signinExit from "./signin_exit";
import { Terminal as NativeTerminal } from "./pane/terminal";
import { Provider, adapter } from "./providers";
import {
  sat,
  byteLength,
  byteSlice,
  clamp,
  directoryLabel,
  displayWidth,
  ellipsis,
  shortPath,
  type Writer,
} from "./text";
import * as errors from "./errors";
import * as moonlanderTerminal from "./moonlander/terminal";
import {
  chatArgs,
  corgiCommand,
  Prompt,
  type ChatArgs,
  type Context as PromptContext,
  type Effect as PromptEffect,
  type Mention as PromptMention,
  type Preview as PromptPreview,
} from "./prompt";
import { clean, type Attention as PromptAttention, type Daemon as PromptDaemon } from "./prompt_session";
import * as promptAttach from "./prompt_attach";
import { Memory } from "./prompt_memory";
import * as modelPicker from "./model_picker";
import type { Marks } from "./provider_mark";
import * as modelSuggest from "./model_suggest";
import * as promptModels from "./prompt_models";
import { shellWords, socketPath } from "./os";
import * as tasks from "./tasks";
import { Opening } from "./opening";
import { Machine, type Focus, type Stopped } from "./machine";
import type * as machineAdd from "./machine_add";

const bulk_concurrency = 16;
/** `machine` names the SSH machine whose pane had the link, which may point
 * at that machine's own loopback, or whose image or binary file it is; a link
 * from this computer has none. */
export type Effect =
  | { write_terminal: string }
  | { open_url: string; machine?: number }
  | { open_image: string; machine?: number }
  | { open_file: string; machine: number }
  | { download_file: string; machine: number };
type HoverMenu = "launcher" | "scope";
/** A paste goes to the text field that owned the keyboard when it began, or
 * to the focused pane when none did. */
type Paste = { pane: number } | "launcher" | "setup" | "picker" | "name" | "review" | "signin" | "prompt" | "discard";
/** Where keys go when no menu or dialog takes them: the focused pane, the
 * sidebar's cursor, or the review panel. */
type Keyboard = "pane" | "review" | { sidebar: sidebarFocus.State };
/** The places that hold the keyboard, left to right. A focus move past one's
 * edge goes on to the next. */
type Region = "sidebar" | "panes" | "review";
const regions: Region[] = ["sidebar", "panes", "review"];
const lateral: Record<Direction, Direction | null> = { left: "up", right: "down", up: null, down: null };
function portrait(cols: number, rows: number, cell: { width: number; height: number } | null): boolean {
  const { width, height } = cell ?? { width: 1, height: 2 };
  return rows * height > cols * width;
}
interface PasteCard {
  pane: number;
  notice: hostClipboard.Notice;
  /** The button went down on one of its links; its release copies it. */
  pressed: boolean;
  copied: boolean;
}
/** What an input sequence does to the paste card: Esc closes it and does
 * nothing else; a click or any other key closes it and goes on; pointer
 * motion, releases and focus changes leave it open. A click on its link
 * stays with the card, which stays open. */
type CardEffect = "keep" | "close" | "dismiss" | "capture";
export function cardEffect(seq: string): CardEffect {
  if (seq === "\x1b[27u" || seq === "\x1b[27;1u") return "dismiss";
  if (seq.startsWith("\x1b[<")) {
    if (seq[seq.length - 1] === "m") return "keep";
    const semi = seq.indexOf(";");
    if (semi < 0) return "keep";
    const button = parseU16(seq.slice(3, semi));
    if (button === null) return "keep";
    return (button & 32) !== 0 ? "keep" : "close";
  }
  if (seq === "\x1b[I" || seq === "\x1b[O") return "keep";
  return "close";
}
function parseU16(text: string): number | null {
  if (!/^\+?\d+$/.test(text)) return null;
  const value = Number(text);
  return value <= 0xffff ? value : null;
}
/** Whether a wheel report scrolls the tab bar toward later tabs, with either
 * wheel and any modifier; null for other buttons. */
function tabWheel(button: number): boolean | null {
  switch (button & 0xe3) {
    case 64:
    case 66:
      return false;
    case 65:
    case 67:
      return true;
    default:
      return null;
  }
}
/** A file a link opens in a pane or in this computer's desktop viewer. */
interface OpenFile {
  path: string;
  line: number | null;
  end_line: number | null;
  column: number | null;
  desktop?: "image" | "file";
}
/** The file a link in a pane names on its machine, where it was found. */
interface LinkedFile {
  path: string;
  ref: fileRef.Ref;
  /** It's an image, which the link's card shows. */
  image: boolean;
  /** It's a binary file, which a remote pane downloads and opens rather than peeks. */
  binary: boolean;
}
/** A pressed link or port row, tracked until release confirms it wasn't a drag. */
interface PortClick {
  x: number;
  y: number;
  url: string;
  /** Set when the link is a file's name. */
  file: OpenFile | null;
  menu: viewerRef.Workspace | null;
  pane: number | null;
  /** The machine a sidebar link opens on; a pane's link opens on the one shown. */
  machine: Machine | null;
  px: number;
  py: number;
  drag_selects: boolean;
  cancelled: boolean;
  /** The press time. */
  at: number;
}
const portClick = (fields: Partial<PortClick> & { x: number; y: number }): PortClick => ({
  url: "",
  file: null,
  menu: null,
  pane: null,
  machine: null,
  px: 0,
  py: 0,
  drag_selects: false,
  cancelled: false,
  at: milliTimestamp(),
  ...fields,
});
/** An SGR button press or release: neither motion nor the wheel. */
const isButton = (button: number): boolean => (button & 96) === 0;
/** Motion with a button held. */
const isDrag = (button: number): boolean => (button & 96) === 32 && (button & 3) !== 3;
/** Motion with the primary button held. */
const isPrimaryDrag = (button: number): boolean => (button & 99) === 32;
/** Motion with no button held. */
const isHover = (button: number): boolean => (button & 99) === 35;
/** Whether a press extends `series` on its cell and within the window:
 * primary, Shift aside. `countClick` also wants the same pane and view. */
function continuesSeries(
  series: ClickSeries | null,
  button: number,
  x: number,
  y: number,
  now: number,
): series is ClickSeries {
  return (
    series !== null && (button & 0xfb) === 0 && series.x === x && series.y === y && now - series.at <= double_click_ms
  );
}
/** How often a pointer at rest is checked for a link coming or going under it. */
const link_recheck_ms = 250;
/** The workspace id of a machine's header row in the combined layout. */
const machine_header = -1;
/** Primary presses on one pane cell, each within `double_click_ms` of the
 * last. `top` is the pane's view row and `w`, `h` its size at the press. */
interface ClickSeries {
  pane: number;
  x: number;
  y: number;
  top: number;
  w: number;
  h: number;
  count: number;
  at: number;
}
/** A double- or triple-click held down: its pane is frozen until release,
 * which copies `result` once `pending` settles. A drag moves `to`; with one
 * ask out at a time, its answer asks again if the drag moved on meanwhile. */
interface Gesture {
  pane: number;
  unit: PickUnit;
  /** The press time. */
  at: number;
  anchor: { x: number; y: number };
  to: { x: number; y: number };
  w: number;
  h: number;
  result: PickResult | null;
  pending: Promise<void>;
  asking: boolean;
}
/** A copied pick still highlighted. Its range and text live in the pane's
 * mirror (`selection`, `pinned`); `w`, `h` is the pane's size when picked. */
interface Picked {
  pane: number;
  w: number;
  h: number;
}
/** A plain click's pane link, opened at `due` unless the click turns out to
 * start a double-click. */
interface PendingOpen {
  url: string;
  machine: Machine;
  file: OpenFile | null;
  pane: number;
  due: number;
}
/** A double-click's word, copied at `due` unless a third press picks the
 * line instead, so the clipboard only ever gets one of them. */
interface PendingCopy {
  text: string;
  due: number;
}
class InputState {
  attached = false;
  watched = true;
  /** User input or a window resize since the last sync; the daemon sizes
   * shared panes for the viewer that was used most recently. */
  active = false;
  port_click: PortClick | null = null;
  /** The pane whose app took the held mouse button; its drag and release
   * follow it outside the pane. */
  pane_press: number | null = null;
  /** The link under a hover card dismissed by the current key or prefix. */
  key_link: linkTooltip.Link | null = null;
  /** Where the bracketed paste in progress goes; null outside a paste. */
  paste: Paste | null = null;
  tab_drag: TabDrag | null = null;
  divider: { hit: Divider; area: Rect; cancelled: boolean } | null = null;
}
/** The key the Resume list's searches of conversations' text go under, so each ends the last. */
const mentions_key = "resume";
/** How long typing pauses before the Resume list searches conversations' text. */
const mentions_pause_ms = 100;
const sameRect = (a: Rect, b: Rect) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
const nowSeconds = () => Math.floor(Date.now() / 1000);
/** `list` with `item` in it, or without it. */
const toggled = <T extends string>(list: T[], item: T, on: boolean) => [
  ...list.filter(x => x !== item),
  ...(on ? [item] : []),
];

/** The session a viewer's prompt runs, kept across the viewer's reload. */
const prompt_session_env = "CORGI_PROMPT_SESSION";
/** An agent's account the Corgi prompt offers models from. */
type AccountRemoval = {
  machine: Machine;
  agent: agentManager.Agent;
  launch: LauncherMenu;
  removal: agentManager.View["removal"];
  task: Promise<void>;
  result: { deleted: boolean; error: string | null } | null;
};

export class Controller {
  model_cache = this.modelCache();
  private modelCache(): agentModels.Cache {
    return new agentModels.Cache(
      () => {
        this.prompt_stale = true;
        this.dirty = true;
        this.wake();
      },
      async (provider, account, _quit, cwd) => {
        const reply = await call(this.connection, "launcher.models", { row: Row.of(provider, account), cwd });
        return reply.models;
      },
    );
  }
  /** The daemon the view shows: its data, selection and connection. */
  machine: Machine;
  workspace_offset = 0;
  archived_expanded = false;
  archived_offset = 0;
  input_state = new InputState();
  effects: Effect[] = [];
  executable = "";
  width = 100;
  height = 30;
  dirty = true;
  prefix = false;
  /** Until when a repeatable prefixed key, pressed again, runs without the prefix. */
  repeat_until = 0;
  keyboard: Keyboard = "pane";
  /** The sidebar's keyboard cursor, while the sidebar has the keyboard. */
  get sidebar_focus(): sidebarFocus.State | null {
    return typeof this.keyboard === "object" ? this.keyboard.sidebar : null;
  }
  /** Saved preferences as this viewer last loaded or set them. The sidebar
   * width is live while dragging and saved on release. */
  closePreferences: (() => void) | null = null;
  /** The preference files' problems as last reported, one per line. */
  private preference_problems = "";
  get prefs(): Preferences {
    return this.host.prefs;
  }
  set prefs(value: Preferences) {
    this.host.prefs = value;
  }
  set sidebar_focus(value: sidebarFocus.State | null) {
    this.keyboard = value ? { sidebar: value } : "pane";
  }
  onboarding: onboarding.State | null = null;
  help = new shortcutHelp.State();
  help_visible = false;
  moonlander: moonlanderTerminal.State | null = null;
  clipboard: string | null = null;
  menu_page = 0;
  menu_highlight: string | null = null;
  sidebar_open = true;
  host_terminal: TerminalSnapshot | null = null;
  get corgi_badge() {
    return this.host.corgi_badge;
  }
  set corgi_badge(value: Host["corgi_badge"]) {
    this.host.corgi_badge = value;
  }
  get supports_kitty_graphics() {
    return this.host.supports_kitty_graphics;
  }
  set supports_kitty_graphics(value: Host["supports_kitty_graphics"]) {
    this.host.supports_kitty_graphics = value;
  }
  get cell_pixels() {
    return this.host.cell_pixels;
  }
  set cell_pixels(value: Host["cell_pixels"]) {
    this.host.cell_pixels = value;
  }
  get branch_glyphs() {
    return this.host.branch_glyphs;
  }
  set branch_glyphs(value: Host["branch_glyphs"]) {
    this.host.branch_glyphs = value;
  }
  get terminal_colors() {
    return this.host.colors;
  }
  set terminal_colors(value: Host["colors"]) {
    this.host.colors = value;
  }
  /** The "All" list's scroll; each workspace keeps its own list's. */
  all_offset = 0;
  private sidebar_header_push: sidebar.HeaderPush | null = null;
  private top_columns = new topColumns.Planner();
  private top_columns_list: viewerRef.Workspace | null | undefined = undefined;
  private right_agent_offset = 0;
  private right_header_push: sidebar.HeaderPush | null = null;
  /** A tab this viewer launched or restored; its agent scrolls into view once listed. */
  launched = 0;
  private selected_pane: number | null = null;
  private wake_pending: number | null = null;
  private unarchive_pending: number | null = null;
  /** A dormant pane that failed to resume while focused; focusing it again retries. */
  private wake_failed: number | null = null;
  private import_polling = false;
  /** The ratio a dragged divider reached that the daemon hasn't been sent. */
  private split_wanted: { target: number; other: number; ratio: number } | null = null;
  private split_sending = false;
  /** The launcher draft the daemon is resolving now. */
  private previewing: number | null = null;
  /** The dormant pane whose resume the daemon hasn't answered yet. */
  private waking: number | null = null;
  sidebar_rows = new SidebarRows();
  /** The workspace cards as drawn while auto-order moves them. */
  workspace_rows = new workspaceRows.State();
  /** The active section of each order the cards may be drawn in, by the order's keys. */
  private sections = new Map<string, Set<viewerRef.Workspace> | null>();
  /** Which machines' active workspaces could show in the section, as last drawn. */
  private section_ready: string | null = null;
  /** The same, as the section's order last took them in. */
  private section_judged: string | null = null;
  /** The cards folded away in collapsed machines' blocks, as last drawn. */
  private folded_rows = new Set<viewerRef.Workspace>();
  /** Machines whose first answer since this viewer started the section's order has taken in. */
  private section_seen = new Set<Machine>();
  /** Section entries a machine had active at its first answer, by machine,
   * until the user places them or they leave. */
  private section_unplaced = new Map<string, Machine>();
  /** Whether the section's order last failed to save. */
  private active_order_unsaved = false;
  get host_pacer(): framePacing.Pacer | null {
    return this.host.pacer;
  }
  set host_pacer(value: framePacing.Pacer | null) {
    this.host.pacer = value;
  }
  /** Opens the machine dropdown, in a viewer that shows several machines. */
  onMachines: (() => void) | null = null;
  /** The SSH config's hosts that lists of machines offer to add, in a viewer that can add them. */
  machine_adds: machineAdd.Adds | null = null;
  /** Removes a machine from this viewer and the saved ones, in a viewer that shows several. */
  onRemoveMachine: ((machine: Machine) => void) | null = null;
  onForwardPort: ((machine: Machine, anchor: { x: number; y: number }) => void) | null = null;
  onConnectivity: (() => void) | null = null;
  paste_target: Paste | null = null;
  paste_progress: pasteProgress.State | null = null;
  download_progress = new downloadProgress.Tracker();
  private next_frame = Infinity;
  /** Why a paste brought no image, over the pane it was meant for. */
  paste_card: PasteCard | null = null;
  tab_menu: TabMenu | null = null;
  /** An agent menu waiting on the daemon's say about rename and fork. */
  private menu_pending: TabMenu | null = null;
  /** The pane an action is opening, while it may have the keyboard; see
   * `openingFocus`. */
  private opening: { value: Opening; here: () => boolean; revision: number } | null = null;
  private next_opening = -1;
  /** YOLO values the launcher shows before the daemon has them: the value
   * last asked for on `machine`, and how many requests are still out. */
  private yolo_pending = new Map<LauncherRow, { machine: Machine; enabled: boolean; out: number }>();
  port_menu: sidebar.PortMenu | null = null;
  /** Activity sections folded to their header; done starts so. */
  folded_sections = new Set<Section>(["done"]);
  /** When each listed agent entered its activity section. */
  agent_since = new agentSections.Since();
  scope_menu: sidebar.ScopeMenu | null = null;
  private scope_preview_since: agentSections.Since | null = null;
  agent_picker: AgentPicker | null = null;
  agent_launcher: LauncherMenu | null = null;
  private account_removals = new Map<string, AccountRemoval>();
  /** The launcher row last left selected in any workspace. */
  launcher_selection: LauncherRow | null = null;
  /** Whether this viewer has asked the daemon to find agents yet, or can't. */
  private find_agents: "not_yet" | "asked" = "not_yet";
  private finding_agents: Promise<void> | null = null;
  /** The Resume list's search of conversations' text, and where it went, until it's answered. */
  private mentions_out: { connections: Transport[]; view: launcherResume.View } | null = null;
  private finding_agents_until = 0;
  /** The running search reads the model lists again when it ends. */
  private finding_models = false;
  private was_managing = false;
  launch_previews = new LaunchPreviewStream();
  corgi_setup: SetupMenu | null = null;
  /** Machines that turned down the last auto-order change setup sent them,
   * until their next change goes through or they disconnect. */
  private auto_order_rejected = new Set<Machine>();
  /** The auto-order values last sent from setup on `machine`, until it has
   * answered them, for a quick next change there to build on. */
  private auto_order_sent: {
    machine: Machine;
    values: { enabled: boolean; stale_after: number; archive_after: number };
  } | null = null;
  launcher_hover_blocked = false;
  private menu_hover: { target: HoverMenu; since: number } | null = null;
  pointer: render.Pointer | null = null;
  get iterm2_pointer() {
    return this.host.iterm2_pointer;
  }
  set iterm2_pointer(value: boolean) {
    this.host.iterm2_pointer = value;
  }
  link_tooltip = new linkTooltip.State();
  link_press: {
    link: linkTooltip.Link;
    button: linkTooltip.Button | null;
    open?: linkTooltip.OpenTarget;
    download?: string;
  } | null = null;
  /** Each machine's files, read here or through its daemon, and whether the
   * paths its panes show name them. */
  private file_places = new WeakMap<Machine, { files: fileAccess.Files; refs: fileRef.Resolver }>();
  filesOn(machine: Machine): { files: fileAccess.Files; refs: fileRef.Resolver } {
    let place = this.file_places.get(machine);
    if (!place) {
      const files = machine.remote
        ? fileAccess.remote((op, payload) => call(machine.connection, op, payload as never))
        : fileAccess.here;
      const refs = new fileRef.Resolver(() => {
        this.dirty = true;
        this.wake();
      }, files);
      this.file_places.set(machine, (place = { files, refs }));
    }
    return place;
  }
  get file_refs(): fileRef.Resolver {
    return this.filesOn(this.machine).refs;
  }
  /** The peek at a file's name. */
  file_peeks = new filePeek.Peeks(() => {
    // A peek read while the pointer waits draws when it shows.
    if (!this.link_tooltip.shown) return;
    this.dirty = true;
    this.wake();
  });
  /** A press in the file peek: its body row, or null on its frame. */
  private file_press: { row: number | null } | null = null;
  /** The picture of the prompt's pasted image under the pointer, this frame. */
  /** The files shown in place of the panes `corgi __view` runs in. */
  private file_panes = new filePane.Panes(() => {
    this.dirty = true;
    this.wake();
  });
  /** Most recently used file viewer panes on each machine. */
  private file_viewers = new WeakMap<Machine, number[]>();
  private prompt_preview: PromptPreview | null = null;
  /** The frame being drawn's pictures, on a host that shows Kitty images. */
  private pictures: hostImages.FrameImages | null = null;
  thumbnails = new linkThumbnail.Loader(() => {
    this.dirty = true;
    this.wake();
  });
  images = new paneImages.Images(() => {
    this.dirty = true;
    this.wake();
  });
  git_hover: viewerRef.Workspace | null = null;
  grip_hover: number[] = [];
  git_card = new gitTooltip.State();
  git_aim: gitTooltip.Aim | null = null;
  worktree_card = new worktreeTooltip.State();
  /** The worktree the overview selects once the removed one is gone. */
  private removals = new Map<
    worktreeRemoval.Hold,
    { owner: viewerRef.Workspace; runtime: Machine["runtime"]; next: string | null }
  >();
  startup_card: startupCard.State | null = null;
  private startup_second = 0;
  resource_card = new resourceTooltip.State();
  connection_card: ConnectionCard | null = null;
  /** The shown machine hasn't caught up for a while. */
  sync_notice: SyncNotice | null = null;
  /** The input being routed came while its machine's notice dropped input:
   * what it means for a pane goes nowhere. */
  private dropping_input = false;
  /** The last press came while dropping: its drag and release go with it. */
  private press_dropped = false;
  hide_connection_signals = false;
  resource_aim: resourceTooltip.Aim | null = null;
  ui_mouse_down = false;
  sidebar_drag: sidebar.Grip | null = null;
  agent_drag: AgentDrag | null = null;
  private dock_history = new Map<number, { revision: bigint; undo: number; redo: number }>();
  agent_selection = new agentSelection.Selection();
  private agent_selection_bindings = new Map<viewerRef.Agent, protocol.AgentIdentity>();
  private agent_selection_menu: {
    targets: viewerRef.Agent[];
    bindings: Map<viewerRef.Agent, protocol.AgentIdentity>;
    back: sidebarFocus.State;
  } | null = null;
  workspace_drag: WorkspaceDrag | null = null;
  resize_mode = false;
  copy_mode = false;
  name_dialog: Dialog | null = null;
  archive_dialog: workspaceArchive.Dialog | null = null;
  /** The sidebar row whose name is being typed in place. */
  inline_rename: InlineRename | null = null;
  /** The last left press on a sidebar row, which tells a double-click. */
  clicks = new ClickHistory();
  /** Agent names whose rename failed, by pane, for the next try. */
  get remembered_names(): Map<number, string> {
    return this.machine.remembered_names;
  }
  private rename_pending: object | null = null;
  /** An account signing in over the panes, and a selection being dragged in
   * its agent's screen. */
  signin: signin.Signin | signinClient.Signin | null = null;
  private signin_drag: { x: number; y: number; moved: boolean } | null = null;
  private signin_frame: { ansi: string; width: number; height: number } | null = null;
  signin_exit: signinExit.State | null = null;
  private _message = "";
  private message_until = Infinity;
  private message_mark: "ok" | null = null;
  get message(): string {
    return this._message;
  }
  set message(value: string) {
    this._message = value;
    this.message_until = Infinity;
    this.message_mark = null;
  }
  headless_notice: number | null = null;
  copy_feedback_until = 0;
  added_feedback: { label: string; until: number } | null = null;
  muted = false;
  selection: { pane: number; x: number; y: number; moved: boolean } | null = null;
  click_series: ClickSeries | null = null;
  gesture: Gesture | null = null;
  picked: Picked | null = null;
  pending_open: PendingOpen | null = null;
  /** When to look again for a link under a pointer at rest. */
  private link_recheck_at = 0;
  pending_copy: PendingCopy | null = null;
  search_mode = false;
  search_text: number[] = [];
  search_skip = 0;
  last_bell_kind = "none";
  /** The review panel at the right edge; it follows the focused pane. Each
   * machine keeps its own, with its notes, and its daemon reads its git. */
  review!: panel.Panel;
  /** The review panel's edge while it is dragged. */
  private review_drag = false;
  /** A press in the review panel holds the pointer until it is released. */
  private review_pressed = false;
  /** UTF-8 bytes of a character typed into the review panel, until it completes. */
  private review_bytes: number[] = [];
  /** Wakes the viewer's loop when something changes without input, such as git answering. */
  wake: () => void = () => {};
  /** The agent and worktree menus' diff line for each checkout, read ahead of them. */
  review_summaries!: summaries.Summaries;
  private reviewing = new Map<Machine, { panel: panel.Panel; summaries: summaries.Summaries }>();
  /** Each pane's turn as last seen, so one starting or ending marks its checkout. */
  private summary_turns = new Map<number, string>();
  /** The directories last read ahead; they're asked for again only when this changes. */
  private summary_wanted = "";
  /** The checkout of the agent row or worktree heading under the pointer, and since when. */
  private summary_hover: { cwd: string; since: number } | null = null;
  /** The folder this viewer started in, where a workspace made with none open starts. */
  start_folder = process.cwd();
  /** The Corgi prompt: one conversation for the viewer's life, wherever it opens. */
  readonly prompt: Prompt;
  /** Models, accounts or usage changed since the prompt was last told. */
  private prompt_stale = true;
  /** What the prompt was last told, and when. */
  private prompt_catalog = "";
  private prompt_fed_at = 0;
  private prompt_suggested: modelPicker.Choice[] = [];
  /** What the prompt's Auto runs, settled with the suggestions. */
  private prompt_auto: modelPicker.Choice | null = null;
  private prompt_opened_at = 0;
  /** When the prompt's catalogs were last read ahead of it. */
  private prompt_warmed_at = 0;
  /** The conversations the prompt's lists were last given, and when. */
  private prompt_known: { key: unknown[]; at: number; context: launcherResume.Context } | null = null;
  /** The first snapshot was checked for a prompt session this viewer left running. */
  private prompt_resumed = false;
  /** What the status line last said about the prompt while it was put away. */
  private prompt_attention: PromptAttention = "none";
  /** Corgi answered or needs you while put away; the viewer sounds it once. */
  prompt_chime: "finished" | "needs_input" | null = null;

  /** Every machine this viewer shows, the current one among them. */
  machines: Machine[] = [];
  private readonly machines_by_id = new Map<number, Machine>();
  /** The machine whose workspaces the sidebar lists, or null for all. */
  machine_filter: Machine | null = null;
  /** Shows another machine, on one of its workspaces or agents when given:
   * the loop that runs the machines' connections switches them. */
  onMachine: (machine: Machine, focus: Focus | null) => void = () => {};
  constructor(
    connection: Transport | Machine,
    readonly host = new Host(),
  ) {
    this.machine = connection instanceof Machine ? connection : new Machine(connection);
    this.adopt(this.machine);
    this.useReview(this.machine);
    this.prompt = new Prompt({
      daemon: this.promptDaemon(),
      memory_root: Memory.root(),
      transcript: (provider, session) =>
        this.runtime.corgi_sessions.find(s => s.provider === provider && s.session === session)?.agent?.transcript ??
        "",
      resolve: mention => this.resolveMention(mention),
      clock: milliTimestamp,
      viewer: () => this.machine.viewer_id || null,
      conversations: () => this.promptConversations(),
    });
    // Its replies are read by the next poll, which says whether they show.
    this.prompt.changed = () => this.wake();
  }
  /** Shows `machine`'s review panel and menu lines, made the first time. */
  private useReview(machine: Machine): void {
    let kept = this.reviewing.get(machine);
    if (!kept) {
      const read = reviewReader.daemon((op, payload) => call(machine.connection, op as Op, payload as never)),
        made = {
          panel: new panel.Panel(read),
          summaries: new summaries.Summaries(summaries.reading(read), Date.now, () =>
            machine.timeout(summaries.slow_ms),
          ),
        };
      made.panel.tree_rows = this.prefs.review_tree_rows;
      made.panel.changed = () => {
        this.dirty = true;
        this.wake();
      };
      made.panel.summarized = (root, runs) => made.summaries.put(root, runs);
      made.panel.resized = rows => {
        this.prefs.review_tree_rows = rows;
        try {
          preferences.update({ review_tree_rows: rows });
        } catch (error) {
          this.notice((error as Error).message);
        }
      };
      made.summaries.changed = () => {
        const menu = this.tab_menu,
          cwd = menu ? this.menuCheckout(menu) : null;
        if (!menu || cwd === null || machine !== this.machine) return;
        menu.setHidden("review", this.reviewMissing(cwd));
        menu.setDetail("review", this.summary(cwd));
        this.dirty = true;
        this.wake();
      };
      this.reviewing.set(machine, (kept = made));
    }
    this.review = kept.panel;
    this.review_summaries = kept.summaries;
    // The list's height is one preference, perhaps dragged on another machine's panel.
    this.review.tree_rows = this.prefs.review_tree_rows;
    // Pane IDs and folders name this machine's now: read ahead afresh.
    this.summary_turns.clear();
    this.summary_wanted = "";
  }
  /** Takes `machine` among those this viewer shows: its tasks' failures and
   * replies come here. */
  adopt(machine: Machine): void {
    if (this.machines.includes(machine)) return;
    this.machines.push(machine);
    this.machines_by_id.set(machine.id, machine);
    machine.failed = error => this.taskFailed(error);
    // A finished task wakes the loop for what it changed.
    machine.settled = () => {
      if (this.dirty) this.wake();
    };
  }
  /** Lets `machine` go, once another is shown: its rows leave the sidebar. */
  forget(machine: Machine): void {
    if (machine === this.machine || !this.machines.includes(machine)) return;
    this.saveActiveOrder(this.prefs.active_order.filter(key => !this.ownKey(machine, key)));
    this.section_seen.delete(machine);
    for (const [key, from] of this.section_unplaced) if (from === machine) this.section_unplaced.delete(key);
    this.machines.splice(this.machines.indexOf(machine), 1);
    this.machines_by_id.delete(machine.id);
    this.pruneAgentSelection();
    this.agent_selection.resetOrder();
    this.reviewing.delete(machine);
    if (this.machine_filter === machine) this.machine_filter = null;
    this.cancelWorkspaceDrag();
    this.workspace_offset = this.sidebarView([]).workspace_offset;
    this.dirty = true;
  }
  /** Shows `machine`. What was open for the last one closes, since menus,
   * dialogs and selections name its ids. */
  switchMachine(machine: Machine): void {
    this.adopt(machine);
    if (machine === this.machine) return;
    this.closeMachineUi();
    this.cancelInput();
    // Its link under the pointer isn't anymore.
    this.machine.forwards?.hover(null);
    this.machine = machine;
    this.launched = 0;
    this.model_cache.close();
    this.model_cache = this.modelCache();
    // The panel and its notes stay with the machine they were on.
    if (this.review.open) this.closeReview();
    this.useReview(machine);
    this.selected_pane = null;
    this.wake_pending = this.unarchive_pending = null;
    this.agent_since = new agentSections.Since();
    if (machine.viewer_id !== 0) this.launch_previews.connect(machine.connection);
    this.dirty = true;
  }
  /** Closes what names the shown machine's ids, which a switch or a replaced
   * daemon leaves meaning nothing. */
  closeMachineUi(): void {
    this.agent_selection.clear();
    this.agent_selection_bindings.clear();
    this.signin?.abandon();
    this.signin = null;
    this.closePasteCard();
    this.closeMenu();
    this.dismissName();
    this.closeInlineRename();
    this.clicks.reset();
    this.images.clear();
    this.copy_mode = false;
    this.search_mode = false;
    this.selection = null;
    this.cancelDividers();
    this.cancelDock();
    this.dock_history.clear();
    this.startup_card = null;
    this.worktree_card.clear();
    this.agent_drag = null;
    this.workspace_drag = null;
    this.git_hover = null;
    this.git_card = new gitTooltip.State();
    this.resource_card = new resourceTooltip.State();
    this.link_tooltip.move();
    // A click waiting out a double-click names a pane, and a file, there.
    this.pending_open = null;
    this.file_peeks.clear();
    this.file_panes.clear();
    this.headless_notice = null;
    this.review.pinned = false;
    this.sidebar_rows.discard();
    this.workspace_rows.discard();
    this.launch_previews.disconnect();
    const changedEvent = this.launch_previews.changedEvent;
    this.launch_previews = new LaunchPreviewStream();
    this.launch_previews.changedEvent = changedEvent;
    this.dirty = true;
  }
  workspaceRef(workspace: number, machine = this.machine): viewerRef.Workspace {
    return viewerRef.workspace(machine.id, workspace);
  }
  private resolveWorkspace(ref: viewerRef.Workspace | null): { machine: Machine; workspace: Workspace } | null {
    if (!ref) return null;
    const owner = this.rowOf(ref);
    const workspace = owner?.machine.runtime.workspaces.items.find(ws => ws.id === owner.id);
    return owner && workspace ? { machine: owner.machine, workspace } : null;
  }
  /** Input templates become concrete actions before entering the UI dispatcher. */
  invoke(template: Template, machine = this.machine): Promise<void> {
    const selected = this.workspaceRef(machine.navigation.current(machine.runtime.workspaces).id, machine);
    return this.perform(bindAction(template, selected));
  }
  /** The machine and workspace a sidebar row's id names; 0 for a machine
   * with no workspaces listed yet. */
  rowOf(key: viewerRef.Entity): { machine: Machine; id: number } | null {
    const { machine: machineId, id } = viewerRef.parts(key);
    const machine = this.machines_by_id.get(machineId);
    return machine ? { machine, id } : null;
  }
  /** Limits controls that act on the shown layout to its machine's rows. */
  private shownRow(row: sidebar.WorkspaceEntry | null): sidebar.WorkspaceEntry | null {
    const owner = row && this.rowOf(row.id);
    return row && owner?.machine === this.machine ? row : null;
  }
  /** Whether a workspace's card is in the list as drawn: not folded into
   * its collapsed machine, and not standing in for it. */
  private shownCard(key: viewerRef.Workspace): boolean {
    return this.arrangedRows(false, false).rows.some(row => row.id === key && !row.collapsed);
  }
  /** Shows the workspace a sidebar row names, on its own machine; its
   * machine unfolds only when the card was hidden. */
  selectRow(key: viewerRef.Workspace): void {
    const row = this.rowOf(key);
    if (!row) return;
    if (!this.shownCard(key)) row.machine.collapsed = false;
    if (this.stale(row.machine)) {
      this.leaveSidebar();
      this.onMachine(row.machine, null);
      return;
    }
    if (row.machine === this.machine && this.runtime.workspaces.index(row.id) !== null)
      return this.switchWorkspace(row.id);
    this.leaveSidebar();
    this.onMachine(row.machine, row.id ? { workspace: row.id } : null);
  }
  private resolveAgent(ref: viewerRef.Agent): { machine: Machine; target: OrderTarget } | null {
    const owner = this.rowOf(ref);
    return (
      owner && { machine: owner.machine, target: viewerRef.isPane(ref) ? { pane: owner.id } : { headless: owner.id } }
    );
  }
  /** Whether a sidebar target belongs to another machine. */
  private away(target: Target): boolean {
    const owner = sidebar.owner(target);
    return owner !== null && this.rowOf(owner)?.machine !== this.machine;
  }
  /** Whether `machine`'s rows are only cached ones from a daemon since replaced. */
  private stale(machine: Machine): boolean {
    return machine.runtime.workspaces.items.length === 0 && machine.presence().stale;
  }
  /** Whether rows name their machine: another machine has answered. */
  private machineLabels(): boolean {
    return this.machines.some(m => m.remote);
  }
  /** What the sidebar's machine filter says, while rows name machines. */
  machineScope(): string {
    return this.machineLabels() ? (this.machine_filter?.name ?? "all") : "";
  }
  get remote_links(): boolean {
    return this.machine.remote_links;
  }
  set remote_links(value: boolean) {
    this.machine.remote_links = value;
  }
  get worktree_agents(): worktreeAgents.State {
    return this.machine.worktree_agents;
  }
  get folded_groups(): number[] {
    return this.machine.folded_groups;
  }
  set folded_groups(value: number[]) {
    this.machine.folded_groups = value;
  }
  get marked_unread(): Map<number, boolean> {
    return this.machine.marked_unread;
  }
  get running(): launcherResume.Open[] {
    return this.machine.running;
  }
  set running(value: launcherResume.Open[]) {
    this.machine.running = value;
  }
  get stopped(): Stopped[] {
    return this.machine.stopped;
  }
  set stopped(value: Stopped[]) {
    this.machine.stopped = value;
  }
  get runtime(): Runtime {
    return this.machine.runtime;
  }
  get navigation(): Navigation {
    return this.machine.navigation;
  }
  set navigation(value: Navigation) {
    this.machine.navigation = value;
  }
  get connection(): Transport {
    return this.machine.connection;
  }
  set connection(value: Transport) {
    this.machine.connection = value;
  }
  /** Daemon work started from input; the viewer never waits for it. */
  get tasks(): tasks.Tasks {
    return this.machine.tasks;
  }
  private model(): Model {
    return this.current().model;
  }
  private nav(): Selection {
    return this.navigation.tabs(this.runtime.workspaces);
  }
  current(): Workspace {
    return this.navigation.current(this.runtime.workspaces);
  }
  private workspaceIndex(): number {
    return this.navigation.index(this.runtime.workspaces);
  }
  private selectedTab() {
    return this.model().tabs[this.nav().active];
  }
  layoutView(): LayoutView {
    return new LayoutView(this.model(), this.nav());
  }
  /** Starts daemon work for what the user just did. Neither the viewer nor
   * the keys typed after it wait for it. */
  private later(task: (lane: tasks.Lane) => Promise<void>): void {
    this.tasks.start(task);
  }
  /** Starts `make`, which opens a pane and says which, or null when it
   * didn't. The pane has the keyboard from now: keys typed before it exists
   * reach it once it does, and then `shown` gives it focus, unless the user
   * has moved focus meanwhile. */
  private open(
    make: (lane: tasks.Lane) => Promise<number | null>,
    shown: (pane: number) => void = pane => this.showCreated(pane),
  ): void {
    const value = new Opening(this.next_opening--, this.machine),
      entry = { value, here: this.here(), revision: this.navigation.revision };
    this.opening = entry;
    // Copy mode reads keys for the focused pane, which is now one not there yet.
    this.copy_mode = false;
    this.dirty = true;
    this.later(async lane => {
      let pane: number | null = null,
        kept = false;
      try {
        pane = await make(lane);
      } finally {
        kept = this.openingFocus() === value;
        if (this.opening === entry) this.opening = null;
        this.dirty = true;
      }
      if (pane === null) return;
      // The pane is on the machine it opened on, whichever one is shown now.
      if (value.closing) return this.edit({ "pane.close": { target: pane } }, lane);
      const p = value.machine.runtime.pane(pane);
      if (!p) return;
      if (kept) shown(pane);
      const keys = value.take();
      if (!keys.length) return;
      if (value.machine === this.machine) this.sendInput(p.terminal, keys, false);
      else p.terminal.send(keys);
    });
  }
  /** The pane an action is opening, while it has the keyboard: until focus
   * moves, or the user leaves the workspace it opens in. */
  private openingFocus(): Opening | null {
    const o = this.opening;
    return o && o.revision === this.navigation.revision && o.here() ? o.value : null;
  }
  /** Keys for a pane still opening, when it has the keyboard; true when it
   * took them. */
  private typeOpening(bytes: number[]): boolean {
    const opening = this.openingFocus();
    if (!opening) return false;
    // Dropped as it came, rather than held for the pane.
    if (!this.dropping_input && !opening.type(bytes))
      this.notice(i18n.t` Too much typed for a pane still opening; the rest was dropped`);
    return true;
  }
  /** Keys for the pane with the keyboard. */
  private typeFocused(bytes: number[]): void {
    if (this.typeOpening(bytes)) return;
    const p = this.focused();
    if (p) this.sendInput(p.terminal, bytes);
  }
  /** An action on the focused pane while the one opening has the keyboard:
   * closing closes it as it arrives, and the rest wait for it. True when it
   * took the action. */
  private stillOpening(act: Action): boolean {
    if (!onFocusedPane(act.name)) return false;
    const opening = this.openingFocus();
    if (!opening) return false;
    if (act.name === "close") {
      opening.closing = true;
      this.opening = null;
    } else this.notice(i18n.t` The new pane is still opening`);
    this.dirty = true;
    return true;
  }
  /** Whether the user is still on this workspace, and with `tab`, this tab:
   * a task's reply changes what they see only then. */
  private here(tab = false): () => boolean {
    const machine = this.machine,
      workspace = this.current().id,
      at = tab ? (this.selectedTab()?.id ?? null) : null;
    return () =>
      this.machine === machine && this.current().id === workspace && (!tab || (this.selectedTab()?.id ?? null) === at);
  }
  private async execute(
    command: CommandInput,
    lane?: tasks.Lane | (() => void),
    completed?: () => void,
    machine = this.machine,
  ): Promise<{ pane: number; workspace: number; text: string | null }> {
    const done = typeof lane === "function" ? lane : undefined;
    lane = typeof lane === "function" ? undefined : lane;
    if (lane) machine = this.machines.find(m => m.connection === lane.transport) ?? machine;
    const response = await (lane
      ? lane.call("session.command", { command })
      : call(machine.connection, "session.command", { command }));
    done?.();
    completed?.();
    const result = {
      pane: Number(response.result?.pane ?? 0),
      workspace: Number(response.result?.workspace ?? 0),
      text: response.result?.text ?? null,
    };
    await this.refresh(machine);
    this.dirty = true;
    return result;
  }
  private async edit(command: CommandInput, lane?: tasks.Lane, machine = this.machine): Promise<void> {
    await this.execute(command, lane, undefined, machine);
  }
  /** Sends `command` and shows its result once the daemon has it. */
  private command(command: CommandInput): void {
    this.later(lane => this.edit(command, lane));
  }
  /** Shows `command`'s result at once where optimistic.ts can, and returns
   * the task that sends it. The guess stands until the daemon answers; a
   * refusal shows the last snapshot without it. `settle` then tells the
   * viewer's own guesses whether the daemon took it. The task runs on a
   * lane to `machine`. */
  private assume(
    command: CommandInput,
    settle?: (kept: boolean) => void,
    machine = this.machine,
  ): (lane: tasks.Lane) => Promise<{ pane: number }> {
    const edit = optimistic.edit(command),
      forget = edit ? machine.runtime.assume(edit) : () => {};
    this.dirty = true;
    return async lane => {
      let answered = false;
      try {
        return await this.execute(command, lane, () => {
          answered = true;
          // Snapshots from here on have it, or what came after it.
          forget();
          settle?.(true);
        });
      } catch (error) {
        if (!answered) {
          forget();
          if (edit && machine.runtime.snapshot) this.receiveSnapshot(machine.runtime.snapshot, machine);
          settle?.(false);
        }
        throw error;
      }
    };
  }
  /** Sends `command`, showing its result at once; see `assume`. */
  private optimistic(command: CommandInput, settle?: (kept: boolean) => void): void {
    const send = this.assume(command, settle);
    this.later(async lane => void (await send(lane)));
  }
  private moveTab(id: number, gap: number): void {
    const operation = navigation.moveTab(this.model(), id, gap);
    if (operation) this.command(operation);
  }
  /** Sends a dragged divider's ratio: one request at a time, and when it's
   * answered, the latest ratio the drag reached. */
  private resizeSplit(drag: { cancelled: boolean }, wanted: { target: number; other: number; ratio: number }): void {
    this.split_wanted = wanted;
    if (this.split_sending) return;
    this.split_sending = true;
    this.later(async lane => {
      try {
        for (let next = this.split_wanted; next; next = this.split_wanted) {
          this.split_wanted = null;
          const owner = this.runtime.workspaces.owner(next.target);
          if (!owner) break;
          await this.edit({ "split.ratio": { ...next, expected: owner.model.revision } }, lane);
          // A successful local resize changes revision, but keeps this gesture valid.
          drag.cancelled = false;
          this.dirty = true;
        }
      } finally {
        this.split_sending = false;
      }
    });
  }
  switchWorkspace(id: number): void {
    const changed = id !== this.current().id;
    this.changeWorkspace(id);
    // A workspace's own list keeps the scroll the user left there.
    if (changed && this.agentList() === null) this.revealAgent();
  }
  private changeWorkspace(id: number): void {
    if (this.runtime.workspaces.loaded && this.runtime.workspaces.index(id) === null) throw Error("NoWorkspace");
    this.agent_selection.clear();
    this.agent_selection_bindings.clear();
    this.observeFocus();
    this.rememberAgent();
    if (this.input_state.tab_drag) this.input_state.tab_drag.cancelled = true;
    this.dismissName();
    this.closeMenu();
    this.navigation.switchWorkspace(this.runtime.workspaces, id);
    if (this.current().archived) this.unarchive_pending = id;
    this.visitWorkspace(id);
    this.revealWorkspace();
    this.copy_mode = false;
    this.search_mode = false;
    this.selection = null;
    this.cancelDividers();
    this.message = "";
    this.headless_notice = null;
    this.rememberAgent();
    this.dirty = true;
    this.observeFocus();
  }
  private closeWorkspace(id: number, close_contents: boolean): void {
    if (this.runtime.workspaces.index(id) === null) throw Error("NoWorkspace");
    const machine = this.machine,
      revision = this.navigation.revision,
      shown = this.current().id === id;
    this.later(async lane => {
      await this.edit({ "workspace.close": { target: id, close_contents } }, lane);
      // Closing the workspace shown, unless the user went elsewhere meanwhile,
      // settles on the one shown now; closing the last leaves the button to
      // create another. Closing another leaves the view as it is.
      if (!shown || this.machine !== machine || this.navigation.revision !== revision) return;
      if (this.current().id) this.switchWorkspace(this.current().id);
      else this.closeMenu();
    });
  }
  private revealWorkspace(index = this.workspaceIds().indexOf(this.workspaceRef(this.current().id))): void {
    if (index < 0) return;
    if (this.archived_expanded && this.sidebarView([]).workspaceCapacity() === 0) this.archived_expanded = false;
    this.workspace_offset = this.sidebarView([]).workspaceReveal(index);
  }
  /** Moves focus one step within the region that has the keyboard, and past
   * its edge on to the region beside it. */
  private async moveFocus(to: Direction): Promise<void> {
    this.closeWorktreeCard();
    if (this.moveWithin(to)) return;
    switch (this.regionToward(to)) {
      case "sidebar":
        return this.enterSidebar();
      case "panes":
        // Out of the sidebar, focus lands on the agent under its cursor.
        return this.sidebar_focus ? this.openSidebarRow(true) : this.giveKeyboard("pane");
      case "review":
        return this.enterReview();
    }
  }
  private regionToward(to: Direction): Region | undefined {
    const region = this.region();
    if (!this.sidebarView([]).band) {
      const at = regions.indexOf(region);
      return to === "left" ? regions[at - 1] : to === "right" ? regions[at + 1] : undefined;
    }
    switch (to) {
      case "up":
        return region === "sidebar" ? undefined : "sidebar";
      case "down":
        return region === "sidebar" ? "panes" : undefined;
      case "left":
        return region === "review" ? "panes" : undefined;
      case "right":
        return region === "panes" ? "review" : undefined;
    }
  }
  private region(): Region {
    return this.sidebar_focus ? "sidebar" : this.reviewKeys() ? "review" : "panes";
  }
  /** One step between the sidebar's lists, the panes, or the review panel's
   * parts; false at the region's edge. */
  private moveWithin(to: Direction): boolean {
    const focus = this.sidebar_focus;
    if (focus) {
      const entries = this.sidebarEntries();
      const view = this.sidebarView(entries);
      if (view.hasColumns() && focus.section() === "agents" && (to === "left" || to === "right")) {
        const cursor = focus.cursor;
        const at = "entry" in cursor ? agentNavigation.indexOf(entries, cursor.entry) : null;
        const col = at !== null ? view.entryColumn(at) : 0;
        const target_col: 0 | 1 | null = to === "right" && col === 0 ? 1 : to === "left" && col === 1 ? 0 : null;
        if (target_col !== null) {
          const indices = target_col === 0 ? view.columns!.left : view.columns!.right;
          const dest = indices.find(i => sidebarFocus.steps(entries[i]));
          if (dest !== undefined) {
            focus.cursor = { entry: entries[dest].target };
            this.revealCursor(entries);
            return true;
          }
          if (this.compactSidebar()) return false;
        }
      }
      const toward = view.band ? lateral[to] : to;
      // The compact tree is the sidebar's one list.
      if ((toward !== "up" && toward !== "down") || this.compactSidebar()) return false;
      if (!focus.cross(this.workspaceRef(this.current().id), entries, toward === "up")) return false;
      this.revealCursor(entries);
      return true;
    }
    if (this.reviewKeys()) return this.review.move(to);
    if (this.model().count === 0) return false;
    const other = this.navigation.command(this.runtime.workspaces, { name: "focus", value: to }, this.area()).focus;
    if (other === null) return false;
    this.focusPane(other);
    this.copy_mode = false;
    return true;
  }
  /** Hands the keyboard to `to`. A drawer the sidebar had goes away with it. */
  private giveKeyboard(to: Keyboard): void {
    if (to !== "pane") this.closeWorktreeCard();
    const from = this.keyboard;
    if (from === to) return;
    this.keyboard = to;
    if (typeof from === "object" && from.sidebar.drawer) this.sidebar_open = false;
    this.dirty = true;
  }
  /** Gives the sidebar focus, its cursor in `list`, else on the agent list or the
   * current workspace. A folded sidebar opens only for a list, as its drawer. */
  private enterSidebar(list: sidebar.Section | null = null): void {
    this.closeMenu();
    // The compact tree has no workspace list; its own lines name the workspaces.
    if (list === "workspaces" && this.compactSidebar()) list = "agents";
    const folded = !this.sidebar_open;
    if (folded && list === null) return;
    this.sidebar_open = true;
    if (this.sidebarView([]).width === 0) {
      this.sidebar_open = !folded;
      return;
    }
    this.copy_mode = false;
    this.search_mode = false;
    this.selection = null;
    this.cancelDividers();
    const entries = this.sidebarEntries(),
      current = this.workspaceRef(this.current().id);
    if (this.compactSidebar() && entries.length === 0) {
      this.sidebar_open = !folded;
      return;
    }
    const cursor = list === "workspaces" ? { workspace: current } : sidebarFocus.initial(current, entries);
    this.giveKeyboard({ sidebar: new sidebarFocus.State(cursor, folded ? list : null) });
    if (!this.agent_selection.active()) this.agent_selection.point("entry" in cursor ? cursor.entry : null);
    this.revealCursor(entries);
  }
  /** Gives the keyboard back to the focused pane, putting a drawer away. */
  private leaveSidebar(): void {
    if (this.sidebar_focus) this.giveKeyboard("pane");
  }
  /** Focuses `list` in the sidebar; its key again puts its drawer away. */
  private chooseIn(choice: sidebar.Section): void {
    const list = choice === "workspaces" && this.compactSidebar() ? "agents" : choice;
    if (this.sidebar_focus?.drawer === list) this.leaveSidebar();
    else this.enterSidebar(list);
  }
  /** A plain arrow moves within the focused list; Right opens its row. */
  private async steerSidebar(to: Direction): Promise<void> {
    if ("archived" in this.sidebar_focus!.cursor && (to === "left" || to === "right")) {
      if ((to === "right") !== this.archived_expanded) await this.perform({ name: "toggle-archived-workspaces" });
      return;
    }
    if ((to === "left" || to === "right") && this.foldCompact(to === "right")) return;
    if (to === "right") return this.openSidebarRow(true);
    if (to === "left") return;
    if (this.agent_selection.visual && this.sidebar_focus?.section() === "agents")
      return this.perform({ name: to === "down" ? "agent-select-down" : "agent-select-up" });
    const entries = this.sidebarEntries();
    this.sidebar_focus!.move(this.sidebarWorkspaceIds(), entries, to === "down", this.archivedHeaderIndex());
    const cursor = this.sidebar_focus!.cursor;
    this.agent_selection.point("entry" in cursor ? cursor.entry : null);
    this.revealCursor(entries);
    this.dirty = true;
  }
  /** In the compact tree, Right unfolds the folded line under the cursor and
   * steps into it; Left folds an agent's workspace onto its line. False when
   * the cursor's row has nothing to fold that way. */
  private foldCompact(open: boolean): boolean {
    const focus = this.sidebar_focus!,
      cursor = focus.cursor;
    if (!this.compactSidebar() || !("entry" in cursor)) return false;
    const entries = this.sidebarEntries(),
      at = entries.findIndex(e => sidebar.sameTarget(e.target, cursor.entry));
    if (at < 0) return false;
    const target = entries[at].target;
    if (open) {
      if (!sidebar.isHeading(target) || !entries[at].group.folded) return false;
      if (sidebar.isGroup(target)) this.toggleGroup(target.group);
      else if (sidebar.isMachine(target)) {
        const machine = this.machines.find(m => m.name === target.machine);
        if (!machine) return false;
        this.toggleMachine(machine);
        this.sidebar_rows.discard();
      } else return false;
      const opened = this.sidebarEntries(),
        line = opened.findIndex(e => sidebar.sameTarget(e.target, target));
      // Step into an opened workspace only if its first row is already visible.
      const next =
        line >= 0 && !sidebarFocus.steps(opened[line])
          ? opened.findIndex((entry, index) => index > line && sidebarFocus.steps(entry))
          : -1;
      if (sidebar.isGroup(target)) {
        const view = this.sidebarView(opened);
        if (next >= 0 && view.entryVisible(next)) focus.cursor = { entry: opened[next].target };
        return true;
      }
      if (next >= 0) focus.cursor = { entry: opened[next].target };
    } else {
      if (!sidebar.isGroup(target) && !sidebar.isAgent(target) && !sidebar.isLink(target)) return false;
      const owner = sidebar.isGroup(target)
        ? entries[at]
        : entries.findLast((e, index) => index < at && sidebar.isGroup(e.target));
      if (!owner || !sidebar.isGroup(owner.target) || owner.group.folded) return false;
      this.toggleGroup(owner.target.group);
      focus.cursor = { entry: owner.target };
    }
    this.revealCursor(this.sidebarEntries());
    this.dirty = true;
    return true;
  }
  private revealCursor(entries: Entry[]): void {
    const cursor = this.sidebar_focus!.cursor;
    if ("archived" in cursor) return;
    if ("workspace" in cursor) {
      const archived = this.archivedWorkspaces().findIndex(ws => this.workspaceRef(ws.id) === cursor.workspace);
      if (archived >= 0 && this.archived_expanded) {
        const capacity = this.sidebarView([]).archivedCapacity();
        if (archived < this.archived_offset) this.archived_offset = archived;
        else if (archived >= this.archived_offset + capacity) this.archived_offset = archived + 1 - capacity;
        return;
      }
      const index = this.workspaceIds().indexOf(cursor.workspace);
      if (index >= 0) this.revealWorkspace(index);
      return;
    }
    const index = agentNavigation.indexOf(entries, cursor.entry);
    if (index !== null) this.revealEntry(entries, index);
  }
  /** Opens the cursor's row as a click would. → opens only a row that leads
   * to a pane; on a header it goes back to the focused pane. */
  private async openSidebarRow(arrow: boolean): Promise<void> {
    const cursor = this.sidebar_focus!.cursor;
    if (!arrow && this.agent_selection.visual && "entry" in cursor) {
      this.agent_selection.commit(cursor.entry);
      this.dirty = true;
      return;
    }
    // An empty workspace list's one choice is to add a workspace; → goes to the button for it.
    if (!this.runtime.workspaces.items.length) {
      this.leaveSidebar();
      return arrow ? undefined : this.perform({ name: "new-workspace" });
    }
    if ("archived" in cursor) return this.perform({ name: "toggle-archived-workspaces" });
    if ("workspace" in cursor) return this.selectRow(cursor.workspace);
    const target = cursor.entry;
    const entries = this.sidebarEntries();
    const index = agentNavigation.indexOf(entries, target);
    if (index === null) return;
    const link_pane = entries[index].link_pane;
    if (arrow && link_pane) {
      this.leaveSidebar();
      return this.selectPane(link_pane.pane);
    }
    if (sidebar.isAgent(target)) {
      this.leaveSidebar();
      return this.selectAgent(target);
    }
    if (arrow) return this.leaveSidebar();
    if (sidebar.isLink(target)) {
      const ws = this.portWorkspaceEntry(target.workspace),
        machine = this.portMachine(ws);
      if (machine && !ws.unavailable) this.openLink(target.url, machine);
      return;
    }
    if ("group" in target || "section" in target || "machine" in target) return this.selectAgent(target);
    await this.perform({ name: "worktree-agent", value: index });
  }
  /** The agent under the sidebar's cursor, where entering it would put it,
   * while no pane shows it. */
  sidebarGhost(): render.Ghost | null {
    const focus = this.sidebar_focus;
    const cursor = focus?.cursor;
    if (
      !focus ||
      focus.selecting ||
      this.agent_selection.active() ||
      !cursor ||
      !("entry" in cursor) ||
      !viewerRef.isPane(cursor.entry)
    )
      return null;
    const owner = this.rowOf(cursor.entry);
    return owner?.machine === this.machine ? this.agentGhost(owner.id) : null;
  }
  /** The same preview for the sidebar and the archive review, without entering its pane. */
  previewGhost(): render.Ghost | null {
    if (this.archive_dialog) {
      const target = this.archive_dialog.view(this.width, this.height, this.area()).previewAgent(this.pointer)?.target;
      return target && "pane" in target && this.height >= 24 ? this.agentGhost(target.pane, true) : null;
    }
    return this.sidebarGhost();
  }
  private agentGhost(id: number, include_visible = false): render.Ghost | null {
    const p = this.pane(id),
      owner = this.runtime.workspaces.owner(id);
    if (!p || !owner) return null;
    if (
      !include_visible &&
      owner.id === this.current().id &&
      this.layoutView()
        .placements(this.area())
        .some(place => place.id === id)
    )
      return null;
    const area = this.area();
    const selection = this.navigation.entering(this.runtime.workspaces, owner, id);
    const place = new LayoutView(owner.model, selection).placements(area).find(place => place.id === id);
    return place ? { pane: p, rect: place.rect, area } : null;
  }
  /** The workspace under the sidebar's cursor, as switching to it would
   * show it, while it isn't the current one. */
  sidebarWorkspaceGhost(): render.WorkspaceGhost | null {
    const cursor = this.sidebar_focus?.cursor;
    if (!cursor || !("workspace" in cursor) || cursor.workspace === this.workspaceRef(this.current().id)) return null;
    const owner = this.resolveWorkspace(cursor.workspace);
    if (!owner || owner.machine !== this.machine) return null;
    return {
      name: owner.workspace.name,
      view: new LayoutView(
        owner.workspace.model,
        owner.machine.navigation.selection(owner.machine.runtime.workspaces, owner.workspace),
      ),
    };
  }

  /** `/` in the focused agent list searches it; Esc comes back to the list. */
  private searchSidebar(): void {
    const focus = this.sidebar_focus!;
    this.openAgentPicker();
    if (this.agent_picker) this.agent_picker.back = focus;
  }
  /** The list while the sidebar has focus, its cursor the one focused row. */
  private focusEntries(): Entry[] {
    const entries = this.sidebarEntries(),
      focus = this.sidebar_focus!;
    // A resize can bring in the compact tree under a cursor in the workspace list it hides.
    if (this.compactSidebar() && focus.section() === "workspaces") {
      if (entries.length === 0) {
        this.giveKeyboard("pane");
        return [];
      }
      if (focus.drawer === "workspaces") focus.drawer = "agents";
      focus.cursor = sidebarFocus.initial(this.workspaceRef(this.current().id), entries);
    }
    focus.reconcile(this.sidebarWorkspaceIds(), entries, this.archivedHeaderIndex());
    return focus.mark(entries);
  }
  /** Runs a prefixed binding. Prefixed commands act on panes, so any but one
   * that moves the keyboard gives it back to them; a repeatable one opens its
   * repeat window. */
  private async runPrefixed(act: Template, repeats: boolean): Promise<void> {
    this.prefix = false;
    if (this.prompt.open && act.name !== "prompt") this.prompt.hide();
    this.repeat_until = repeats ? Date.now() + bindings.repeat_ms : 0;
    if (actionScope(act) !== "agents" && !["focus", "choose-workspace", "choose-agent", "review"].includes(act.name))
      this.giveKeyboard("pane");
    await this.invoke(act);
  }
  /** Whether the prefix, or the key after it, was a sign-in's to take. Only
   * detach runs over a sign-in: other commands act on what it covers and
   * puts back when it closes. The prefix twice types it. */
  private async signinPrefix(byte: number, key_event: keyboard.Key | null): Promise<boolean> {
    const matches = keys.same(key_event ?? { codepoint: byte, mods: {} }, keymap.prefixKey(this.prefs.prefix));
    if (!this.prefix) {
      if (!matches) return false;
      this.prefix = true;
      return true;
    }
    this.prefix = false;
    if (matches) return false;
    const act = bindings.lookup(this.prefs.bindings(), true, key_event?.codepoint ?? byte, key_event?.mods ?? {});
    if (act?.name === "detach") await this.perform(act);
    return true;
  }
  private async setupPrefix(key: keyboard.Key): Promise<boolean> {
    if (!this.corgi_setup?.after_prefix && this.typingPrefix(key)) return false;
    const chord = this.corgi_setup?.prefixKey(key.codepoint, this.prefs, key);
    if (chord == null) return false;
    if (chord === "detach") await this.applySetup({ kind: "detach" });
    this.dirty = true;
    return true;
  }
  /** Whether a repeatable key came again inside its window, which it
   * extends, or else closes. The sidebar and the review panel take plain
   * arrows themselves, but they keep the window open, so focus can leave
   * the sidebar the same way. */
  private repeats(act: Template | null): act is Template {
    if (act === null) return false;
    const again = !this.prefix && Date.now() < this.repeat_until;
    this.repeat_until = again ? Date.now() + bindings.repeat_ms : 0;
    return again && !this.sidebar_focus && !this.reviewKeys();
  }
  selectPane(ref: viewerRef.Pane): void {
    const { machine: machineId, id } = viewerRef.parts(ref);
    const machine = this.machines_by_id.get(machineId);
    if (!machine?.runtime.pane(id)) return;
    if (machine !== this.machine) this.onMachine(machine, { pane: id });
    else this.focusPane(id);
  }
  focusPane(id: number, remember = true): void {
    const changed = this.focused()?.id !== id || this.headless_notice !== null;
    this.enterPane(id, remember);
    if (changed) this.revealAgent();
  }
  private enterPane(id: number, remember = true): void {
    this.closeWorktreeCard();
    this.updatePaneFocus(id, remember);
  }
  /** Focus restored by attachment or scrolling leaves open cards alone. */
  updatePaneFocus(id: number, remember = true): void {
    const owner = this.runtime.workspaces.owner(id);
    if (!owner) throw Error("NoPane");
    // Focus chosen anywhere takes the keyboard from a pane still opening.
    this.opening = null;
    this.observeFocus();
    this.rememberAgent();
    if (owner.id !== this.current().id) this.changeWorkspace(owner.id);
    this.navigation.focus(this.runtime.workspaces, id, remember);
    if (this.pane(id)?.view) this.rememberFilePane(id);
    this.headless_notice = null;
    this.rememberAgent();
    this.observeFocus();
  }
  area(): Rect {
    const width = sidebar.View.fitWidth(
      this.width,
      sidebar.View.widthFor(this.width, this.sidebar_open, this.height, this.agent_picker !== null),
      this.prefs.sidebar_width,
    );
    const band = width > 0 ? this.sidebarBand() : 0;
    return sidebar.View.paneArea(
      this.width,
      this.height,
      width,
      this.reviewWidth(band > 0 ? 0 : width),
      this.sidebar_focus?.drawer ?? null,
      band,
    );
  }
  private sidebarDragged(drag: sidebar.Grip): Partial<Preferences> {
    const { sidebar_width, sidebar_split, sidebar_height } = this.host.prefs;
    switch (drag) {
      case "width":
        return { sidebar_width };
      case "split":
        return { sidebar_split };
      case "height":
        return { sidebar_height };
    }
  }
  private dragSidebar(drag: sidebar.Grip, x: number, y: number): void {
    switch (drag) {
      case "width":
        this.host.prefs.sidebar_width = Math.min(Math.max(x + 1, 20), Math.max(20, sat(this.width, 20)));
        return;
      case "split":
        this.host.prefs.sidebar_split = sidebar.View.splitFor(this.height, y + 1);
        return;
      case "height": {
        const band = sidebar.View.bandFor(this.width, this.height, true, y + 1);
        if (band > 0) this.host.prefs.sidebar_height = band;
        return;
      }
    }
  }
  private topBandHeight(): number {
    switch (this.prefs.sidebar_position) {
      case "left":
        return 0;
      case "auto":
        if (!portrait(this.width, this.height, this.cell_pixels)) return 0;
        break;
    }
    return sidebar.View.bandFor(this.width, this.height, true, this.prefs.sidebar_height);
  }
  /** Whether workspaces and agents share one list. */
  compactSidebar(): boolean {
    return this.prefs.compactSidebar();
  }
  sidebarBand(): number {
    return this.sidebar_open && !this.sidebar_focus?.drawer ? this.topBandHeight() : 0;
  }
  /** The sidebar's outer geometry (width, band, panel, tab bar) without building row lists. */
  private sidebarFrame(): sidebar.View {
    let view = sidebar.View.init(
      this.width,
      this.height,
      this.sidebar_open,
      0,
      0,
      this.host.prefs.sidebar_split,
      this.sidebarBand(),
      this.compactSidebar(),
    )
      .withSearch(this.agentSearch())
      .withWidth(this.host.prefs.sidebar_width);
    view = view.withPanel(this.reviewWidth(view.beside()));
    view.drawer = this.sidebar_focus?.drawer ?? null;
    view.focus = this.sidebar_focus?.section() ?? null;
    return view;
  }
  private topBandHovered(): boolean {
    const band = this.sidebarBand();
    return (
      band > 0 &&
      this.pointer !== null &&
      this.pointer.y >= 0 &&
      this.pointer.y < band &&
      this.agent_drag === null &&
      this.workspace_drag === null &&
      !this.overlayOpen()
    );
  }
  /** Machine-qualified list key for top-band column planning. */
  private topColumnsList(mode = this.agentListMode()): viewerRef.Workspace | null {
    return mode.render === "dual_workspace" ? this.workspaceRef(this.current().id) : null;
  }
  private syncTopColumnsList(list = this.topColumnsList()): void {
    if (this.top_columns_list === list) return;
    this.top_columns_list = list;
    this.right_agent_offset = 0;
    this.right_header_push = null;
    this.top_columns.reset();
  }
  private topColumnsView(
    entries: Entry[],
    mode = this.agentListMode(),
    compact = this.compactSidebar(),
    planner = this.top_columns,
    frozen = this.topBandHovered() || this.agent_drag !== null || this.workspace_drag !== null,
  ): sidebar.Columns | null {
    const list = this.topColumnsList(mode);
    if (planner === this.top_columns) this.syncTopColumnsList(list);
    const band = this.sidebarBand();
    if (band === 0 || this.agent_picker !== null || entries.length === 0) return null;
    const frame = sidebar.View.init(
      this.width,
      this.height,
      this.sidebar_open,
      0,
      0,
      this.host.prefs.sidebar_split,
      band,
      compact,
    ).withWidth(this.host.prefs.sidebar_width);
    const agents = frame.agents();
    if (agents.width < topColumns.min_width) return null;
    const plan = planner.plan(entries, mode, agents.listRows(), frozen, list);
    return {
      left: plan.left,
      right: plan.right,
      right_offset: planner === this.top_columns ? this.right_agent_offset : 0,
      right_push: planner === this.top_columns && !this.workspace_drag?.dragging ? this.right_header_push : null,
      left_empty: plan.left_empty,
      right_empty: plan.right_empty,
    };
  }
  /** The sidebar view with the same animated and stabilized entries drawn in the frame. */
  renderedSidebarView(): sidebar.View {
    return this.compactSidebar() && !this.agent_picker ? this.sidebarView(this.sidebarEntries()) : this.sidebarView([]);
  }
  sidebarView(entries: Entry[], rows?: WorkspaceEntry[]): sidebar.View {
    const offset = this.agent_picker ? this.agent_picker.offset : this.agentOffset().get();
    let view = sidebar.View.init(
      this.width,
      this.height,
      this.sidebar_open,
      offset,
      entries.length,
      this.host.prefs.sidebar_split,
      this.sidebarBand(),
      this.compactSidebar(),
    )
      .withSearch(this.agentSearch())
      .withWidth(this.host.prefs.sidebar_width);
    view = view.withPanel(this.reviewWidth(view.beside()));
    // Workspace rows, and so paging, depend on whether readings are shown.
    view.resources = this.prefs.resources;
    view.gpus = resourceTooltip.gpuCount(this.runtime.resources) > 0;
    view.drawer = this.sidebar_focus?.drawer ?? null;
    view.focus = this.sidebar_focus?.section() ?? null;
    view.selection = this.agentSelectionView(entries);
    view = view.withArchives(
      this.archivedWorkspaces().length,
      this.archived_expanded,
      this.archived_offset,
      this.sidebar_focus !== null && "archived" in this.sidebar_focus.cursor,
    );
    view = view
      .withWorkspaceRows(rows ?? this.workspaceRows(), this.workspace_offset)
      .withEntries(entries, this.agent_picker ? null : this.sidebar_header_push)
      .withColumns(this.topColumnsView(entries))
      .withRename(this.inline_rename);
    view.scope_label = this.scopeLabel();
    view.workspace_scope = this.machineScope();
    view.corgi_badge = this.host.corgi_badge;
    // A compact row's name starts past its agent's mark only where marks show.
    view.supports_kitty_graphics = this.host.supports_kitty_graphics;
    view.show_brand_icons = this.prefs.sidebar_brand_icons;
    return view;
  }
  private agentSelectionBinding(target: viewerRef.Agent): protocol.AgentIdentity | null {
    const owner = this.rowOf(target);
    if (!owner || !owner.machine.presence().online || this.stale(owner.machine)) return null;
    const { machine, id } = owner;
    if (viewerRef.isPane(target)) {
      const p = machine.runtime.pane(id);
      if (!p?.agent.provider) return null;
      const { provider, session, conversation } = p.agent;
      return { provider, session, conversation, binding: p.binding };
    }
    const session = agentRows.sessions(machine.runtime).find(s => s.id === id);
    if (!session) return null;
    return {
      provider: session.provider,
      session: session.session,
      conversation: session.agent?.conversation ?? 0,
      binding: null,
    };
  }
  private pruneAgentSelection(): void {
    const removed = this.agent_selection.keep(target => {
      const expected = this.agent_selection_bindings.get(target);
      return !!expected && protocol.sameAgent(expected, this.agentSelectionBinding(target));
    });
    for (const key of this.agent_selection_bindings.keys())
      if (this.agentSelectionBinding(key) === null) this.agent_selection_bindings.delete(key);
    if (!this.agent_selection.active()) this.agent_selection_bindings.clear();
    if (removed) this.notice(i18n.t`${removed} selected agents are no longer available`);
  }
  private captureAgentSelection(): void {
    if (!this.agent_selection.active()) {
      this.agent_selection_bindings.clear();
      return;
    }
    // Remember identity for every possible range member, including unmarked rows.
    for (const entry of this.agentEntries(true)) {
      if (!sidebar.isAgent(entry.target)) continue;
      const key = entry.target,
        binding = this.agentSelectionBinding(entry.target);
      if (binding !== null && (this.agent_selection.has(entry.target) || !this.agent_selection_bindings.has(key)))
        this.agent_selection_bindings.set(key, binding);
    }
  }

  private agentSelectionView(entries: Entry[]): sidebar.View["selection"] {
    if (this.agent_picker || (this.sidebar_focus?.section() !== "agents" && !this.agent_selection.active()))
      return null;
    const hint = (name: "agent-select-toggle" | "agent-select-menu" | "agent-select-range" | "agent-select-all") => {
      const binding = bindings.find(this.prefs.bindings(), { name });
      return binding
        ? (binding.prefixed ? keymap.prefixName(this.prefs.prefix) + " " : "") + bindings.format(binding)
        : "·";
    };
    const visible = new Set(entries.filter(e => e.exit === null && !e.worktree?.ghost).map(e => e.target));
    return {
      count: this.agent_selection.targets.length,
      hidden: this.agent_selection.targets.filter(t => !visible.has(t)).length,
      visual: this.agent_selection.visual,
      toggle: hint("agent-select-toggle"),
      menu: hint("agent-select-menu"),
      range: hint("agent-select-range"),
      all: hint("agent-select-all"),
    };
  }
  private async agentSelectionKey(key: keyboard.Key): Promise<boolean> {
    if (
      this.sidebar_focus?.section() !== "agents" ||
      this.agent_picker ||
      this.editingName() ||
      this.tab_menu ||
      this.help_visible ||
      this.onboarding ||
      this.signin
    )
      return false;
    if (!this.prefix && keys.same(key, keymap.prefixKey(this.prefs.prefix))) return false;
    const act = bindings.lookup(this.prefs.bindings(), this.prefix, key.codepoint, key.mods, "agents");
    if (!act) return false;
    if (this.prefix) await this.runPrefixed(act, false);
    else await this.invoke(act);
    return true;
  }
  private async selectAgents(act: Action): Promise<void> {
    const focus = this.sidebar_focus;
    // After narrowing the scope the selection may be entirely outside an empty list.
    if (act.name === "agent-select-clear") {
      this.agent_selection.clear();
      this.agent_selection_bindings.clear();
      if (focus && "entry" in focus.cursor) {
        focus.selecting = true;
        this.revealCursor(this.sidebarEntries());
      }
      this.dirty = true;
      return;
    }
    if (act.name === "agent-select-menu") return this.openAgentSelectionMenu();
    if (!focus || focus.section() !== "agents" || !("entry" in focus.cursor)) return;
    focus.selecting = true;
    const entries = this.sidebarEntries(),
      target = focus.cursor.entry;
    switch (act.name) {
      case "agent-select-toggle":
        if (entries.some(e => sidebar.sameTarget(e.target, target) && e.exit === null && !e.worktree?.ghost))
          this.agent_selection.toggle(target);
        break;
      case "agent-select-range":
        this.agent_selection.start(entries, target);
        break;
      case "agent-select-all":
        this.agent_selection.all(entries);
        break;
      case "agent-select-up":
      case "agent-select-down": {
        const moved = this.agent_selection.move(entries, target, act.name === "agent-select-down");
        if (moved) focus.cursor = { entry: moved };
        break;
      }
    }
    this.captureAgentSelection();
    this.pointer = null;
    this.agent_drag = null;
    this.revealCursor(this.sidebarEntries());
    this.dirty = true;
  }
  private async agentSelectionMouse(button: number, x: number, y: number, release: boolean): Promise<boolean> {
    if (
      release ||
      (button & 0xe0) !== 0 ||
      this.prefix ||
      this.tab_menu ||
      this.agent_picker ||
      this.editingName() ||
      this.archive_dialog ||
      this.corgi_setup ||
      this.agent_launcher ||
      this.scope_menu ||
      this.port_menu ||
      this.resize_mode ||
      this.worktree_card.pinned ||
      this.resource_card.pinned ||
      this.git_card.pinned
    )
      return false;
    if (
      !this.sidebarFrame().contains(x, y) ||
      this.worktreeRect()?.contains(x, y) ||
      this.resourceRect()?.contains(x, y)
    )
      return false;
    const entries = this.sidebarEntries(),
      view = this.sidebarView(entries),
      hit = view.hit(x, y);
    if (hit.tag === "agent_selection" && (button & 3) === 0) {
      this.ui_mouse_down = true;
      if (this.sidebar_focus?.section() !== "agents") this.enterSidebar("agents");
      await this.perform({ name: hit.action });
      return true;
    }
    if (hit.tag !== "entry") return false;
    const e = entries[hit.entry];
    if (!e || !sidebar.isAgent(e.target) || e.exit !== null || e.worktree?.ghost) return false;
    const primary = (button & 3) === 0,
      secondary = (button & 3) === 2;
    const toggle = primary && (button & 16) !== 0;
    const range = primary && ((button & 4) !== 0 || (this.agent_selection.visual && !toggle));
    if (!range && !toggle && !(secondary && this.agent_selection.active())) return false;
    this.ui_mouse_down = true;
    this.agent_drag = null;
    if (toggle && this.sidebar_focus?.section() !== "agents" && !this.agent_selection.active()) {
      const previous = this.focusedAgent();
      if (
        previous &&
        entries.some(row => sidebar.sameTarget(row.target, previous) && row.exit === null && !row.worktree?.ghost)
      )
        this.agent_selection.toggle(previous);
    }
    if (this.sidebar_focus?.section() !== "agents") this.enterSidebar("agents");
    this.sidebar_focus!.cursor = { entry: e.target };
    this.sidebar_focus!.selecting = true;
    if (secondary) {
      if (!this.agent_selection.has(e.target)) {
        this.agent_selection.clear();
        this.agent_selection.toggle(e.target);
      }
      this.captureAgentSelection();
      this.openAgentSelectionMenu(x, y);
      return true;
    }
    if (range) {
      const visual = this.agent_selection.visual;
      if (!this.agent_selection.anchor) this.agent_selection.point(this.focusedAgent());
      this.agent_selection.extend(entries, e.target);
      if (visual) this.agent_selection.commit(e.target);
      this.captureAgentSelection();
      this.revealCursor(this.sidebarEntries());
    } else await this.perform({ name: "agent-select-toggle" });
    this.dirty = true;
    return true;
  }
  private openAgentSelectionMenu(x = this.sidebarView([]).width, y = this.sidebarView([]).middle()): void {
    const back = this.sidebar_focus;
    if (!back || !this.agent_selection.targets.length) return;
    const targets = [...this.agent_selection.targets],
      saved = new Map(this.agent_selection_bindings);
    const panes = targets.flatMap(t => {
      const owner = viewerRef.isPane(t) ? this.rowOf(t) : null;
      const pane = owner?.machine.runtime.pane(owner.id);
      return pane ? [pane] : [];
    });
    const readable = panes.filter(p => p && p.agent.observation.completed > 0n && !unread(p.agent.observation)).length;
    this.agent_selection.commit();
    this.closeMenu();
    this.agent_selection_menu = { targets, bindings: saved, back };
    this.tab_menu = new TabMenu({
      tab: 0,
      anchor_x: x,
      anchor_y: y,
      starred: targets.every(target => {
        const owner = this.resolveWorkspace(this.agentWorkspace(target)),
          resolved = this.resolveAgent(target);
        return resolved && owner?.workspace.pinned_agents.some(t => agentOrder.equal(t, resolved.target));
      }),
      selection: { confirm: false },
    });
    if (!panes.length) this.tab_menu.off.add("close");
    if (!readable) this.tab_menu.off.add("mark-unread");
    this.tab_menu.highlightFirst();
    this.dirty = true;
  }
  private closeAgentSelectionMenu(): void {
    const back = this.agent_selection_menu?.back;
    this.closeMenu();
    if (back) {
      this.giveKeyboard({ sidebar: back });
      if (back.drawer) this.sidebar_open = true;
      this.revealCursor(this.sidebarEntries());
    }
  }
  private async agentSelectionAction(item: TabMenuItem): Promise<void> {
    const context = this.tab_menu,
      selection = this.agent_selection_menu;
    if (!context?.selection || !selection) return;
    if (item === "cancel") return this.closeAgentSelectionMenu();
    if (item === "close" && !context.selection.confirm) {
      context.selection.confirm = true;
      context.highlighted = 0;
      context.setDetail("close", [[i18n.t`Running work in these panes will stop.`, "warm"]]);
      this.dirty = true;
      return;
    }
    this.closeAgentSelectionMenu();
    if (item === "close") {
      // Deselect closing panes immediately so snapshots don't announce them as missing.
      const closing = new Set<viewerRef.Agent>(selection.targets.filter(viewerRef.isPane));
      this.agent_selection.keep(t => !closing.has(t));
      for (const key of closing) this.agent_selection_bindings.delete(key);
      if (!this.agent_selection.active()) this.agent_selection_bindings.clear();
      this.dirty = true;
    }
    let changed = 0,
      skipped = 0,
      failed = 0;
    const machines = new Map<Machine, viewerRef.Agent[]>();
    for (const target of selection.targets) {
      const owner = this.rowOf(target);
      if (!owner) {
        skipped++;
        continue;
      }
      const list = machines.get(owner.machine) ?? [];
      list.push(target);
      machines.set(owner.machine, list);
    }
    void Promise.all(
      [...machines].map(([machine, targets]) =>
        machine.tasks.run(async lane => {
          let next = 0,
            machineChanged = 0;
          const runOne = async (ref: viewerRef.Agent) => {
            const expected = selection.bindings.get(ref),
              resolved = this.resolveAgent(ref);
            if (!resolved || !expected || !protocol.sameAgent(expected, this.agentSelectionBinding(ref))) {
              skipped++;
              return;
            }
            const target = resolved.target;
            try {
              if (item === "star" || item === "unstar") {
                const ws = this.resolveWorkspace(this.agentWorkspace(ref))?.workspace;
                if (!ws) {
                  skipped++;
                  return;
                }
                const pinned = item === "star";
                if (ws.pinned_agents.some(t => agentOrder.equal(t, target)) === pinned) {
                  skipped++;
                  return;
                }
                await lane.call("session.command", {
                  command: { "agent.pin": { workspace: ws.id, target, pinned, expected } },
                });
              } else if ("pane" in target && item === "close") {
                await lane.call("session.command", { command: { "pane.close": { target: target.pane, expected } } });
              } else if ("pane" in target && item === "mark-unread") {
                const p = machine.runtime.pane(target.pane);
                if (!p || p.agent.observation.completed === 0n || unread(p.agent.observation)) {
                  skipped++;
                  return;
                }
                await lane.call("pane.mark_unread", {
                  pane: p.id,
                  binding: expected.binding,
                  conversation: expected.conversation,
                  session: expected.session,
                });
                machine.marked_unread.set(p.id, machine === this.machine && this.focused()?.id === p.id);
              } else {
                skipped++;
                return;
              }
              changed++;
              machineChanged++;
            } catch (error) {
              if (errors.is(error, "StaleAgent") || errors.is(error, "StaleAcknowledgement")) skipped++;
              else failed++;
            }
          };
          const workers = Math.min(bulk_concurrency, targets.length);
          await Promise.all(
            Array.from({ length: workers }, async () => {
              while (next < targets.length) await runOne(targets[next++]);
            }),
          );
          if (machineChanged > 0) {
            try {
              await this.refresh(machine);
            } catch {}
            this.dirty = true;
          }
        }),
      ),
    ).then(() => {
      this.notice(i18n.t`${changed} agents updated · ${skipped} skipped · ${failed} failed`);
      this.wake();
    });
  }
  private agentOffset(list = this.agentList()): { get(): number; set(value: number): void } {
    if (list !== null) return this.navigation.agentOffset(this.runtime.workspaces);
    return {
      get: () => this.all_offset,
      set: (value: number) => {
        if (value !== this.all_offset) this.sidebar_header_push = null;
        this.all_offset = value;
      },
    };
  }
  private setColumnOffset(column: 0 | 1, offset: number): void {
    if (column === 1) {
      if (offset !== this.right_agent_offset) this.right_header_push = null;
      this.right_agent_offset = offset;
    } else this.agentOffset().set(offset);
  }
  private revealEntry(entries: Entry[], index: number, mode: sidebar.Reveal = "entry"): void {
    const shown = this.sidebarView(entries).revealInColumn(index, mode);
    this.setColumnOffset(shown.column, shown.offset);
  }
  private scrollAgents(side: sidebar.View, delta: number): void {
    const target = side.hasColumns() ? side.agentColumnView(0) : side;
    const { offset, push } = target.scrollBy(delta);
    this.agentOffset().set(offset);
    this.sidebar_header_push = push;
  }
  private scrollRightAgents(side: sidebar.View, delta: number): void {
    const { offset, push } = side.agentColumnView(1).scrollBy(delta);
    this.right_agent_offset = offset;
    this.right_header_push = push;
  }
  /** The workspace whose agents are shown, or null for a viewer-wide list. */
  private agentList(mode = this.agentListMode()): number | null {
    return mode.render === "dual_workspace" ? this.current().id : null;
  }
  /** Scrolls the agent list where the last viewer left it, when this one shows the same list. */
  restoreAgentScroll(): void {
    const saved = this.host.prefs.agent_scroll;
    if (saved && saved.workspace === this.agentList()) this.agentOffset().set(saved.offset);
  }
  /** Saves the agent list's scroll for the next viewer, when it moved. */
  saveAgentScroll(): void {
    if (!this.current().id) return;
    const scroll = { workspace: this.agentList(), offset: this.agentOffset().get() };
    const saved = this.host.prefs.agent_scroll;
    if (saved && saved.workspace === scroll.workspace && saved.offset === scroll.offset) return;
    this.host.prefs.agent_scroll = scroll;
    // Best effort: without it the next viewer starts at the top.
    try {
      preferences.update({ agent_scroll: scroll });
    } catch {}
  }
  private agentListMode(): sidebar.AgentListMode {
    return this.prefs.agentListMode();
  }
  private scopeLabel(mode = this.agentListMode()): string {
    switch (mode.render) {
      case "unified_workspace":
        return i18n.t`Unified`;
      case "unified_all":
        return i18n.t`All`;
      case "dual_all":
        return i18n.t`all`;
      case "dual_workspace": {
        const workspace = this.current();
        return workspace.id ? workspace.name : i18n.t`This workspace`;
      }
    }
  }
  private setSidebarBrandIcons(on: boolean): void {
    this.prefs.sidebar_brand_icons = on;
    this.dirty = true;
    try {
      preferences.update({ sidebar_brand_icons: on });
    } catch (error) {
      this.notice((error as Error).message);
    }
  }
  private setAgentScope(choice: sidebar.ScopeChoice): void {
    this.scope_preview_since = null;
    if (sidebar.isSortChoice(choice)) {
      if (this.prefs.sidebarSort(choice.render) === choice.sort) {
        this.dirty = true;
        return;
      }
      const next_sorts: sidebar.SidebarSorts = { ...this.prefs.sidebar_sorts, [choice.render]: choice.sort };
      if (choice.render === this.prefs.sidebarRender()) {
        this.applySidebarLayout(this.prefs.sidebar_render, next_sorts);
      } else {
        this.prefs.sidebar_sorts = next_sorts;
        this.dirty = true;
      }
      try {
        preferences.update({ sidebar_sorts: { [choice.render]: choice.sort } });
      } catch (error) {
        this.notice((error as Error).message);
      }
      return;
    }
    if (this.scope_menu) this.closeMenu();
    if (choice === this.prefs.sidebarRender()) return;
    this.applySidebarLayout(choice, this.prefs.sidebar_sorts);
    try {
      preferences.update({ sidebar_render: choice });
    } catch (error) {
      this.notice((error as Error).message);
    }
  }
  /** Turns the compact sidebar on or off and saves the choice. */
  private setCompact(on: boolean): void {
    if (on === this.compactSidebar()) return;
    this.setAgentScope(on ? "unified_workspace" : "dual_workspace");
  }
  /** Applies a sidebar layout locally without saving it. */
  private applySidebarLayout(
    render: sidebar.RenderMethod | undefined,
    sorts: sidebar.SidebarSorts | undefined,
    close_menus = false,
  ): void {
    this.prefs.sidebar_render = render;
    this.prefs.sidebar_sorts = sorts;
    this.agent_selection.resetOrder();
    this.captureAgentSelection();
    if (this.agent_drag) {
      this.agent_drag.cancelled = true;
      this.agent_drag.drop = null;
      this.agent_drag.preview = null;
    }
    this.cancelWorkspaceDrag();
    this.sidebar_header_push = null;
    this.right_agent_offset = 0;
    this.right_header_push = null;
    this.top_columns.reset();
    // The compact tree has no workspace list for the keyboard.
    if (this.compactSidebar() && this.sidebar_focus !== null && !("entry" in this.sidebar_focus.cursor))
      this.giveKeyboard("pane");
    if (close_menus) this.closeMenu();
    // The list's rows are new; nothing should glide from the old ones.
    this.sidebar_rows.discard();
    this.dirty = true;
  }
  loadPreferences(): void {
    this.prefs = preferences.load(true);
    localeHost.initialize(this.prefs.language);
    this.closePreferences?.();
    try {
      const where = preferences.paths();
      this.reportPreferences(preferences.inspect(where).problems);
      const settings = keybindingFile.observe(where.config, () =>
          this.reloadSettings(preferences.inspectConfig(where)),
        ),
        state = keybindingFile.observe(where.viewer, () => {
          // One being rewritten by hand keeps the order this viewer has.
          const saved = preferences.inspectViewer(where.viewer);
          if (saved) {
            this.prefs.workspace_order = saved.workspace_order;
            // Another viewer here arranged the section: no fade, as for its own drags.
            if (saved.active_order.join("\n") !== this.prefs.active_order.join("\n")) this.workspace_rows.place();
            this.prefs.active_order = saved.active_order;
          }
          this.wake?.();
        });
      this.closePreferences = () => {
        settings();
        state();
      };
    } catch {
      this.notice(i18n.t`Could not watch config.json for shortcut changes.`);
    }
    this.review.tree_rows = this.prefs.review_tree_rows;
    this.prompt.choice = this.prefs.prompt_model === "auto" ? null : (this.prefs.prompt_model ?? null);
    if (!this.prefs.onboarding_complete)
      this.onboarding = Object.assign(new onboarding.State(), {
        preset: this.prefs.preset,
        prefix: this.prefs.prefix,
        theme: this.prefs.theme,
      });
  }
  /** Applies config.json as edited on disk: its language, shortcuts, active
   * section and tints take effect now. */
  private reloadSettings(reading: { prefs: Preferences | null; problems: preferences.Problem[] }): void {
    const saved = reading.prefs;
    if (saved) this.combineActive(saved.combine_active_workspaces);
    if (saved && saved.language !== this.prefs.language) {
      this.prefs.language = saved.language;
      localeHost.initialize(saved.language);
      this.help.configure(this.prefs.preset, this.prefs.prefix, this.prefs.keys);
      this.dirty = true;
    }
    if (!saved) {
      this.help.error = i18n.t`Invalid config.json; keeping the working shortcuts.`;
      this.notice(this.help.error);
    } else if (
      saved.preset !== this.prefs.preset ||
      saved.prefix !== this.prefs.prefix ||
      JSON.stringify(saved.keys) !== JSON.stringify(this.prefs.keys)
    ) {
      this.prefs.preset = saved.preset;
      this.prefs.prefix = saved.prefix;
      this.prefs.keys = saved.keys;
      this.repeat_until = 0;
      if (this.help_visible) {
        const editing = this.help.edit !== null;
        this.help.configure(saved.preset, saved.prefix, saved.keys);
        this.help.accept(saved.keys);
        if (editing) this.help.error = i18n.t`Shortcuts changed on disk. Reopen the shortcut to edit it.`;
      } else this.prefix = false;
      if (!this.remote_links && ghosttyIntegration.available()) {
        try {
          if (ghosttyIntegration.refresh({ preset: saved.preset, prefix: saved.prefix, bindings: saved.bindings() }))
            this.notice(i18n.t`Shortcuts reloaded. Reload Ghostty to update its menu shortcuts.`);
        } catch {
          this.notice(i18n.t`Shortcuts reloaded; could not update the Ghostty integration.`);
        }
      }
      this.dirty = true;
    }
    if (
      saved &&
      (saved.sidebar_render !== this.prefs.sidebar_render ||
        JSON.stringify(saved.sidebar_sorts ?? {}) !== JSON.stringify(this.prefs.sidebar_sorts ?? {}))
    ) {
      this.applySidebarLayout(saved.sidebar_render, saved.sidebar_sorts, true);
    }
    if (saved) {
      if (saved.sidebar_brand_icons !== this.prefs.sidebar_brand_icons) {
        this.prefs.sidebar_brand_icons = saved.sidebar_brand_icons;
        this.dirty = true;
      }
      for (const key of ["workspace_tint", "workspace_active_tint"] as const)
        if (saved[key] !== this.prefs[key]) {
          this.prefs[key] = saved[key];
          this.dirty = true;
        }
      this.reportPreferences(reading.problems);
    }
    this.wake?.();
  }
  /** Names the first problem with the preference files once each time the
   * list changes, so this viewer's own saves don't repeat it. */
  private reportPreferences(problems: preferences.Problem[]): void {
    const seen = problems.map(p => `${p.file}: ${p.text}`).join("\n");
    if (seen === this.preference_problems) return;
    this.preference_problems = seen;
    if (!problems.length) return;
    const first = `${basename(problems[0].file)}: ${problems[0].text}`,
      more = problems.length - 1;
    this.notice(more ? i18n.t`${first} (+${more} more)` : first);
  }
  /** Forgets what the last connection to the daemon agreed, before the next
   * one opens. The panes, selection and menus stay. */
  resetConnection(machine = this.machine): void {
    machine.viewer_id = 0;
    machine.last_control = 0n;
    machine.runtime.snapshot_hash = null;
    machine.runtime.resources_hash = null;
    if (machine !== this.machine) return;
    this.launch_previews.disconnect();
    this.cancelPaste();
    this.input_state = Object.assign(new InputState(), { attached: this.input_state.attached });
    this.executable = "";
  }
  /** Opens onboarding when the preferences say it never finished. */
  offerOnboarding(): void {
    const prefs = this.host.prefs;
    if (!prefs.onboarding_complete && !this.onboarding)
      this.onboarding = Object.assign(new onboarding.State(), { preset: prefs.preset, prefix: prefs.prefix });
  }
  /** Folds or unfolds a workspace, optionally applying its new state to the machine. */
  private toggleGroup(key: viewerRef.Workspace, scope: "workspace" | "machine" = "workspace"): void {
    const owner = this.rowOf(key);
    if (!owner) return;
    const { machine, id } = owner;
    const folded = machine.folded_groups;
    const index = folded.indexOf(id);
    if (index >= 0) {
      // Keep the visible offset if the folded list clamped the stored one.
      const before = this.sidebarView(this.sidebarEntries());
      this.agentOffset().set(before.offset);
      if (before.columns) this.setColumnOffset(1, before.columns.right_offset);
    }
    if (scope === "machine")
      machine.folded_groups = index >= 0 ? [] : machine.runtime.workspaces.items.map(ws => ws.id);
    else if (index >= 0) {
      folded[index] = folded[folded.length - 1];
      folded.pop();
    } else if (folded.length < max_workspaces) folded.push(id);
    this.top_columns.unfreeze();
    this.sidebar_rows.discard();
    this.dirty = true;
  }
  private toggleSection(kind: Section): void {
    const unfolded = this.folded_sections.delete(kind);
    if (!unfolded) this.folded_sections.add(kind);
    this.top_columns.unfreeze();
    // Its rows fade out as it folds, and in as it opens.
    this.sidebar_rows.reveal = unfolded;
    if (unfolded) {
      const entries = this.sidebarEntries();
      const index = agentNavigation.indexOf(entries, { section: kind });
      if (index !== null) this.revealEntry(entries, index, "section");
    }
    this.dirty = true;
  }
  private toggleWorktree(selection: worktreeAgents.Selection<viewerRef.Workspace>): void {
    const owner = this.rowOf(selection.workspace);
    if (!owner) return;
    const { machine, id } = owner;
    const key = worktreeAgents.key({ workspace: id, path: selection.path });
    const unfolded = machine.worktree_agents.folded.delete(key);
    if (!unfolded) machine.worktree_agents.folded.add(key);
    this.top_columns.unfreeze();
    this.sidebar_rows.discard();
    // Folding from a pinned header leaves the header in its own row.
    const entries = this.sidebarEntries();
    const index = worktreeAgents.index(entries, selection);
    if (index >= 0) this.revealEntry(entries, index, unfolded ? "group" : "entry");
    this.dirty = true;
  }
  /** Only the frame uses the hovered list. Hit regions, scroll and saved choices stay with the open menu. */
  private scopePreview(): render.Ui["sidebar_preview"] {
    const mode =
      this.scope_menu?.preview(this.agentListMode(), this.prefs.sidebar_sorts) ??
      this.corgi_setup?.previewSidebar(this.runtime.inference, this.prefs);
    if (!mode || sidebar.sameMode(mode, this.agentListMode())) return null;
    const compact = sidebar.isCompact(mode.render);
    const agents = this.agentEntries(
      false,
      mode,
      mode.sort === "activity" ? (this.scope_preview_since ??= this.agent_since.clone()) : this.agent_since,
    );
    if (this.agent_selection.active())
      for (const agent of agents) agent.marked = this.agent_selection.has(agent.target);
    return {
      sidebar_compact: compact,
      agents,
      agent_selection: this.agentSelectionView(agents),
      sidebar_offset: this.agentOffset(this.agentList(mode)).get(),
      sidebar_columns: this.topColumnsView(agents, mode, compact, new topColumns.Planner(), false),
      scope_label: this.scopeLabel(mode),
    };
  }
  private openScopeMenu(pinned: boolean): void {
    this.closeMenu();
    this.scope_menu = new sidebar.ScopeMenu({ pinned });
    this.cancelDividers();
    this.selection = null;
    this.dirty = true;
  }
  private pollMenuHover(): HoverMenu | null {
    const hit = this.pointer ? this.sidebarView([]).hit(this.pointer.x, this.pointer.y).tag : "none";
    const target = hit === "agent_new" || hit === "agent_options" ? "launcher" : hit === "agent_scope" ? "scope" : null;
    if (
      target === null ||
      this.launcher_hover_blocked ||
      this.hasMenu() ||
      this.editingName() ||
      this.ui_mouse_down ||
      this.copy_mode
    ) {
      this.menu_hover = null;
      return null;
    }
    const now = milliTimestamp();
    if (this.menu_hover?.target !== target) this.menu_hover = { target, since: now };
    return now - this.menu_hover.since >= 150 ? target : null;
  }
  private pollScopeMenu(hover: boolean): void {
    if (!this.scope_menu && !hover) return;
    const side = this.sidebarView([]);
    const on_label = this.pointer !== null && side.hit(this.pointer.x, this.pointer.y).tag === "agent_scope";
    if (this.scope_menu) {
      const inside =
        this.pointer !== null &&
        this.scope_menu.bounds(side, this.width, this.height).contains(this.pointer.x, this.pointer.y);
      if (side.width === 0 || (!this.scope_menu.pinned && !on_label && !inside)) this.closeMenu();
    } else if (hover) {
      this.openScopeMenu(false);
    }
  }
  private agentSearch(): sidebar.Search | null {
    if (this.agent_picker) {
      const query = this.agent_picker.query;
      return { text: query.raw(), cursor: query.cursor, selection: query.selection() };
    }
    return null;
  }
  inheritedCwd(ws: Workspace, target: number | null): string {
    let id = target;
    if (id === null) {
      if (ws.model.count > 0) id = ws.model.firstPane(ws.model.tabs[0].root);
      else return ws.cwd;
    }
    const p = this.pane(id);
    return p ? p.cwd : ws.cwd;
  }
  private currentCwd(): string {
    if (!this.current().id) return this.start_folder;
    const p = this.focused();
    return this.inheritedCwd(this.current(), p ? p.id : null);
  }
  private workspaceIds(): viewerRef.Workspace[] {
    return this.workspaceRows().map(ws => ws.id);
  }
  /** The sidebar's workspace rows for every machine shown, by row id; see
   * `key`. As drawn, so clicks find the card under the pointer, unless `all`
   * or `expanded` asks for the order itself. */
  workspaceRows(all = false, expanded = false): WorkspaceEntry[] {
    // A machine turns ready between its snapshots too, as one going online
    // after its first does: the section's order takes it in before it shows.
    const ready = this.machines.map(m => this.sectionReady(m)).join();
    if (ready !== this.section_judged) {
      this.section_judged = ready;
      this.keepActiveOrder();
    }
    const { rows, section, folded = new Set() } = this.arrangedRows(all, expanded);
    if (all || expanded) return this.sectionFields(rows, section);
    const folded_before = this.folded_rows;
    this.folded_rows = folded;
    // Rows that join or leave the section as a machine connects, drops or
    // loads take their places at once.
    if (section && this.section_ready !== null && ready !== this.section_ready) this.workspace_rows.place();
    this.section_ready = ready;
    const before = this.workspace_rows.shown && this.sections.get(this.workspace_rows.shown.join("\n"));
    const shown = this.workspace_rows.update(rows, milliTimestamp(), {
      group: key => {
        const row = this.rowOf(key);
        if (!row || row.id === machine_header || !row.machine.runtime.workspace_auto_order?.enabled) return null;
        // Joining and leaving the section are moves within one run.
        return section ? 0 : this.machines.indexOf(row.machine);
      },
      // One passing only machine headers keeps its order among the cards.
      crossed: key => !!section && !!before && before.has(key) !== section.has(key),
      archived: key => {
        const row = this.rowOf(key);
        return row?.machine.runtime.workspaces.items.some(ws => ws.id === row.id && ws.auto_archived) ?? false;
      },
      // Leaving the section for a collapsed machine's block, or back: a
      // move the daemon made, which folding by hand never is.
      folded: key =>
        !!section && ((section.has(key) && folded_before.has(key)) || (folded.has(key) && !!before && before.has(key))),
    });
    // Mid-fade the cards keep the order shown before, and with it that
    // order's section.
    const target = rows.map(row => row.id).join("\n"),
      drawn = this.workspace_rows.shown!.join("\n");
    this.sections.set(target, section);
    for (const key of [...this.sections.keys()]) if (key !== target && key !== drawn) this.sections.delete(key);
    return this.sectionFields(shown, this.sections.has(drawn) ? this.sections.get(drawn)! : section);
  }
  /** Rows as the section shows them: no machine header among them, each
   * tagged with its machine instead. */
  private sectionFields(rows: WorkspaceEntry[], section: Set<viewerRef.Workspace> | null): WorkspaceEntry[] {
    if (!section) return rows;
    return rows.map(row =>
      section.has(row.id) ? { ...row, section: true, machine: "", tag: this.rowOf(row.id)!.machine.name } : row,
    );
  }
  /** Whether a row is a machine's header in the combined layout, with no card. */
  private machineHeader(key: viewerRef.Workspace): boolean {
    return viewerRef.parts(key).id === machine_header;
  }
  /** Turns the active section on or off; the cards take their places at once. */
  private combineActive(on: boolean): void {
    if (this.prefs.combine_active_workspaces === on) return;
    this.prefs.combine_active_workspaces = on;
    this.workspace_rows.place();
    this.dirty = true;
  }
  /** Whether the list opens with the active section: the option is on, more
   * than one machine is listed, and one of them orders by activity. The
   * compact tree keeps its own machine lines, so it never combines. */
  private combined(): boolean {
    const listed = this.machine_filter ? [this.machine_filter] : this.machines;
    return (
      this.prefs.combine_active_workspaces &&
      !this.compactSidebar() &&
      listed.length > 1 &&
      listed.some(m => m.runtime.workspace_auto_order?.enabled === true)
    );
  }
  /** Every listed machine's active workspaces in the section's order, then
   * each machine's header with its other rows, in machine order. A
   * collapsed machine keeps its rows in the section and shows only its
   * header below. */
  private combine(
    rows: WorkspaceEntry[],
    expanded: boolean,
  ): { rows: WorkspaceEntry[]; section: Set<viewerRef.Workspace>; folded: Set<viewerRef.Workspace> } {
    const labels = this.machineLabels(),
      place = new Map(this.prefs.active_order.map((key, i) => [key, i])),
      own = new Map(
        this.machines.flatMap(m => m.runtime.workspaces.items.map((ws, i) => [this.orderKey(m, ws.id), i])),
      ),
      rank = (row: WorkspaceEntry) => {
        const { machine } = this.rowOf(row.id)!,
          key = this.workspaceOrderKey(row.id);
        // One with no saved place joins the end, in machine order, each machine's in its own.
        return [place.get(key) ?? Infinity, this.machines.indexOf(machine), own.get(key) ?? Infinity];
      },
      ranks = new Map(rows.map(row => [row.id, rank(row)])),
      section = rows
        .filter(row => {
          const { machine, id } = this.rowOf(row.id)!;
          return id > 0 && this.sectionReady(machine) && !row.archived && row.stale_step === 0;
        })
        .sort((a, b) => {
          const x = ranks.get(a.id)!,
            y = ranks.get(b.id)!;
          return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
        }),
      members = new Set(section.map(row => row.id)),
      folded = new Set<viewerRef.Workspace>();
    const blocks = this.machines.flatMap(machine => {
      const rest = rows.filter(row => !members.has(row.id) && this.rowOf(row.id)!.machine === machine);
      // Keyboard cycling reads the cards shown, with no headers to stop on,
      // so it skips a collapsed machine's block.
      if (expanded) return machine.collapsed ? [] : rest;
      const presence = machine.presence(),
        header = sidebar.workspaceEntry({
          id: this.workspaceRef(machine_header, machine),
          name: machine.name,
          cwd: "",
          active: false,
          header: true,
          collapsed: machine.collapsed,
          machine: labels ? machine.name : "",
          link_quality: presence.link_quality,
          unavailable: presence.online ? "" : presence.description,
          connecting: presence.connecting,
          connection_status: presence.connection_status,
          external: machine !== this.machine,
        });
      if (!machine.collapsed) return [header, ...rest];
      for (const row of rest) folded.add(row.id);
      return [header];
    });
    return { rows: [...section, ...blocks], section: members, folded };
  }
  /** The rows in their order, and those in the active section; null with
   * no section. `all` ignores the machine filter and keeps the order
   * without the section, as saved orders take it. */
  private arrangedRows(
    all: boolean,
    expanded: boolean,
  ): { rows: WorkspaceEntry[]; section: Set<viewerRef.Workspace> | null; folded?: Set<viewerRef.Workspace> } {
    const rows = this.orderedRows(all);
    if (!all && this.combined()) return this.combine(rows, expanded);
    if (all || expanded || this.machines.length === 1) return { rows, section: null };
    const folded = new Set<Machine>();
    return {
      rows: rows.flatMap(row => {
        const machine = this.rowOf(row.id)!.machine;
        if (!machine.collapsed) return [row];
        if (folded.has(machine)) return [];
        folded.add(machine);
        return [{ ...row, collapsed: true }];
      }),
      section: null,
    };
  }
  /** Every listed machine's rows in the viewer's order across machines,
   * each machine ordering by activity filling its places in its own order. */
  private orderedRows(all: boolean): WorkspaceEntry[] {
    const labels = this.machineLabels();
    const rows = this.machines.flatMap(machine => {
      if (!all && this.machine_filter && this.machine_filter !== machine) return [];
      const presence = machine.presence(),
        rows =
          machine.runtime.workspaces.loaded || machine.runtime.workspaces.items.length > 0
            ? this.workspaceEntries(machine)
            : presence.cached,
        unavailable = presence.online ? "" : presence.description,
        shown = machine === this.machine;
      if (!rows.length && this.machines.length > 1)
        return [
          sidebar.workspaceEntry({
            id: this.workspaceRef(0, machine),
            name: machine.name,
            cwd: "",
            active: false,
            machine: labels ? machine.name : "",
            link_quality: presence.link_quality,
            unavailable: unavailable || "Loading workspaces…",
            connecting: presence.connecting,
            connection_status: presence.connection_status,
            external: !shown,
          }),
        ];
      return rows.map(row => ({
        ...row,
        id: this.workspaceRef(row.id, machine),
        // Ports are found by the row's id, so they take it too.
        ports: {
          ...row.ports,
          workspaces: (row.ports?.workspaces ?? [])
            .filter(w => w.id === row.id)
            .map(w => ({ ...w, id: this.workspaceRef(w.id, machine) })),
        },
        active: shown && row.id === machine.navigation.workspace_id,
        machine: labels ? machine.name : "",
        link_quality: presence.link_quality,
        external: !shown,
        unavailable,
        connecting: presence.connecting,
        connection_status: presence.connection_status,
      }));
    });
    if (this.machines.length === 1) return rows;
    // Each row's place is looked up once, not on every comparison.
    const order = new Map(this.prefs.workspace_order.map((key, i) => [key, i])),
      place = new Map(rows.map(row => [row.id, order.get(this.workspaceOrderKey(row.id)) ?? Infinity])),
      last = new Map<Machine, number>();
    for (const row of rows) {
      const machine = this.rowOf(row.id)!.machine,
        at = place.get(row.id)!;
      if (at !== Infinity && at > (last.get(machine) ?? -1)) last.set(machine, at);
    }
    // One missing from the saved order, such as a new workspace, goes below
    // its machine's last saved row rather than after every machine.
    for (const row of rows)
      if (place.get(row.id) === Infinity) place.set(row.id, (last.get(this.rowOf(row.id)!.machine) ?? Infinity) + 0.5);
    rows.sort((a, b) => place.get(a.id)! - place.get(b.id)!);
    // A machine ordering its workspaces by activity keeps the places it has
    // among the others, and fills them in its own order.
    for (const machine of this.machines) {
      if (!machine.runtime.workspace_auto_order?.enabled) continue;
      const slots = rows.flatMap((row, i) => (this.rowOf(row.id)?.machine === machine ? [i] : [])),
        order = new Map(machine.runtime.workspaces.items.map((ws, i) => [ws.id, i])),
        rank = (key: viewerRef.Workspace) => order.get(this.rowOf(key)!.id) ?? Infinity,
        own = slots.map(i => rows[i]).sort((a, b) => rank(a.id) - rank(b.id));
      for (const [i, slot] of slots.entries()) rows[slot] = own[i];
    }
    return rows;
  }
  toggleMachine(machine: Machine): void {
    machine.collapsed = !machine.collapsed;
    this.cancelWorkspaceDrag();
    this.top_columns.unfreeze();
    this.workspace_offset = this.sidebarView([]).workspace_offset;
    this.dirty = true;
  }
  /** Keyboard cycling retains reconnecting rows, but skips machines needing intervention. */
  navigateWorkspace(forward: boolean): void {
    const ids = this.workspaceRows(false, true)
      .filter(row => {
        return !this.rowOf(row.id)!.machine.presence().stopped;
      })
      .map(row => row.id);
    if (!ids.length) return;
    const current = ids.indexOf(this.workspaceRef(this.current().id));
    const index =
      current < 0 ? (forward ? 0 : ids.length - 1) : (current + (forward ? 1 : ids.length - 1)) % ids.length;
    this.selectRow(ids[index]);
  }
  private workspaceOrderKey(key: viewerRef.Workspace): string {
    const row = this.rowOf(key)!;
    return this.orderKey(row.machine, row.id);
  }
  /** Workspace `id` of `machine` in the saved orders, across renames. */
  private orderKey(machine: Machine, id: number): string {
    return JSON.stringify([machine.order_scope || machine.name, id]);
  }
  /** Whether a saved order's `key` names a workspace of `machine`. */
  private ownKey(machine: Machine, key: string): boolean {
    return key.startsWith(JSON.stringify([machine.order_scope || machine.name]).slice(0, -1) + ",");
  }
  /** Whether `machine`'s active workspaces show in the active section: it
   * orders them by activity and answers with its workspaces loaded. */
  private sectionReady(machine: Machine): boolean {
    return (
      machine.runtime.workspace_auto_order?.enabled === true &&
      machine.presence().online &&
      machine.runtime.workspaces.loaded &&
      !this.stale(machine)
    );
  }
  /** Keeps the active section's order in step with what machines report,
   * whether or not it shows: a workspace seen active joins its end, in
   * machine order, each machine's in its own; one seen stale, archived or
   * gone leaves. Machines away, loading or not ordering by activity keep
   * their entries, so their workspaces come back to their places. */
  private keepActiveOrder(): void {
    const judged = this.machines.filter(m => this.sectionReady(m)),
      active = new Map(
        judged.map(m => [
          m,
          m.runtime.workspaces.items
            .filter(ws => !ws.archived && ws.stale_step === 0)
            .map(ws => this.orderKey(m, ws.id)),
        ]),
      ),
      live = new Set([...active.values()].flat()),
      order = this.prefs.active_order.filter(key => live.has(key) || !judged.some(m => this.ownKey(m, key))),
      known = new Set(order);
    for (const [machine, keys] of active) {
      const added = keys.filter(key => !known.has(key));
      if (this.section_seen.has(machine)) {
        order.push(...added);
        continue;
      }
      // Ones it has active at its first answer since this viewer started had
      // no place here: among such, machines keep their order, whichever
      // answered first.
      this.section_seen.add(machine);
      const rank = this.machines.indexOf(machine),
        at = order.findIndex(key => {
          const from = this.section_unplaced.get(key);
          return from !== undefined && this.machines.indexOf(from) > rank;
        });
      order.splice(at < 0 ? order.length : at, 0, ...added);
      for (const key of added) this.section_unplaced.set(key, machine);
    }
    for (const key of this.section_unplaced.keys()) if (!live.has(key)) this.section_unplaced.delete(key);
    this.saveActiveOrder(order, true);
  }
  /** Saves the section's order. Upkeep a snapshot drives is `quiet`: another
   * viewer here may be saving the same at that moment, and one that fails
   * goes again with the next snapshot. */
  private saveActiveOrder(order: string[], quiet = false): void {
    const old = this.prefs.active_order;
    if (!this.active_order_unsaved && order.length === old.length && order.every((key, i) => key === old[i])) return;
    this.prefs.active_order = order;
    try {
      preferences.update({ active_order: order });
      this.active_order_unsaved = false;
    } catch (error) {
      this.active_order_unsaved = true;
      if (!quiet) this.notice((error as Error).message);
    }
  }
  private saveWorkspaceOrder(rows: viewerRef.Workspace[]): void {
    this.prefs.workspace_order = rows.map(id => this.workspaceOrderKey(id));
    try {
      preferences.update({ workspace_order: this.prefs.workspace_order });
    } catch (error) {
      this.notice((error as Error).message);
    }
  }
  /** Called before `machine` takes the auto-order settings `next`. Switched
   * off, it no longer fills its places among other machines' rows in its own
   * order, so the order shown is saved to stay as it is. */
  private keepShownOrder(machine: Machine, next: workspaceActivity.Settings | null): void {
    if (this.machines.length === 1 || !machine.runtime.workspace_auto_order?.enabled || next?.enabled) return;
    this.saveWorkspaceOrder(this.workspaceRows(true).map(row => row.id));
  }
  /** Global display order is viewer-owned; local-only order remains daemon-owned. */
  private dropWorkspace(drag: WorkspaceDrag): void {
    if (!drag.drop) return;
    const source = drag.ids[drag.source];
    // An order change auto-order refuses never lands, in either view.
    if (drag.preview !== drag.source && !this.workspaceMoveAllowed(source, drag.before() ?? source)) return;
    if (drag.compact) {
      this.sidebar_rows.place();
      this.top_columns.unfreeze();
      // If dropped explicitly across the column boundary, adjust the split so it stays in the aimed column.
      if (drag.drop.column !== undefined && drag.preview !== null) {
        const split_key = this.top_columns.workspaceSplit();
        const old_split = split_key ? drag.ids.findIndex(id => `g:${id}` === split_key) : -1;
        const reordered = drag.ids.slice();
        const [moved] = reordered.splice(drag.source, 1);
        reordered.splice(drag.preview, 0, moved);
        if (old_split >= 0 && drag.source === old_split && reordered.length >= 2) {
          const next_split = Math.min(reordered.length - 1, Math.max(1, old_split + (drag.drop.column === 0 ? 1 : 0)));
          this.top_columns.pinWorkspaceSplit(`g:${reordered[next_split]}`);
        } else {
          const split_idx = split_key ? reordered.findIndex(id => `g:${id}` === split_key) : -1;
          if (
            drag.drop.column === 0 &&
            (split_idx < 0 || drag.preview >= split_idx) &&
            drag.preview + 1 < reordered.length
          ) {
            this.top_columns.pinWorkspaceSplit(`g:${reordered[drag.preview + 1]}`);
          } else if (drag.drop.column === 1 && drag.preview > 0) {
            if (split_idx === 0) this.top_columns.pinWorkspaceSplit(`g:${reordered[1]}`);
            else if (split_idx < 0 || drag.preview < split_idx)
              this.top_columns.pinWorkspaceSplit(`g:${reordered[drag.preview]}`);
          }
        }
      }
      if (drag.preview === drag.source) {
        this.dirty = true;
        return;
      }
    }
    if (this.combined()) {
      const before = drag.before() ?? source;
      if (this.combinedMove(source, before) === "section") this.moveInSection(source, before);
      else this.moveInBlock(source, before);
      // Reading the rows above took the last update; the next shows the move at once.
      this.workspace_rows.place();
      this.dirty = true;
      return;
    }
    if (this.machines.length > 1) {
      const rows = this.workspaceRows(true)
        .map(row => row.id)
        .filter(id => id !== source);
      const before = drag.drop.index >= drag.ids.length ? null : drag.ids[drag.drop.index];
      const at = before === null ? rows.length : rows.indexOf(before);
      if (at < 0) return;
      rows.splice(at, 0, source);
      // Read from the rows as dropped on, before the new places change them.
      const local = this.localBefore(source, drag.before() ?? source);
      this.workspace_rows.place();
      this.saveWorkspaceOrder(rows);
      // A machine ordering by activity fills its places in its own order, so
      // it hears of the move within it too.
      const row = this.rowOf(source)!;
      if (row.machine.runtime.workspace_auto_order?.enabled)
        this.moveOn(row.machine, { "workspace.move": { target: row.id, before: local } });
      this.dirty = true;
      return;
    }
    const target = this.rowOf(source)!,
      before = drag.drop.index >= drag.ids.length ? target.id : this.rowOf(drag.ids[drag.drop.index])!.id;
    this.workspace_rows.place();
    this.optimistic({ "workspace.move": { target: target.id, before } });
  }
  /** Whether workspace row `source` may land above row `before`, or last
   * when that's itself: a machine ordering its workspaces by activity keeps
   * its stale ones in place and the rest above them. */
  private workspaceMoveAllowed(source: viewerRef.Workspace, before: viewerRef.Workspace): boolean {
    if (this.combined()) return this.combinedMove(source, before) !== null;
    const from = this.rowOf(source),
      runtime = from?.machine.runtime;
    if (!from || !runtime?.workspace_auto_order?.enabled) return true;
    const items = runtime.workspaces.items.map(workspaceActivity.shown);
    return workspaceActivity.moveAllowed(items, from.id, this.localBefore(source, before), true);
  }
  /** Where row `source` may land in the combined layout, above row `before`
   * or last when that's itself: a section row anywhere in the section, a
   * row of a machine not ordering by activity within its own block; null
   * when it may not. */
  private combinedMove(source: viewerRef.Workspace, before: viewerRef.Workspace): "section" | "block" | null {
    const rows = this.workspaceRows(),
      row = rows.find(row => row.id === source),
      at = before === source ? rows.length : rows.findIndex(row => row.id === before);
    if (!row || at < 0) return null;
    // Section rows come first; the slot right after the last is the section's.
    if (row.section) return at <= rows.filter(row => row.section).length ? "section" : null;
    const { machine, id } = this.rowOf(source)!;
    if (id <= 0 || machine.runtime.workspace_auto_order?.enabled) return null;
    // Above its own header, which shares the pointer's row with its first card, is its block's top.
    const own = rows.flatMap((row, i) => (this.rowOf(row.id)!.machine === machine ? [i] : []));
    return at >= own[0] && at <= own.at(-1)! + 1 ? "block" : null;
  }
  /** Moves section row `source` above section row `before`, or after the
   * section's last row: in the section's own order, which hidden rows keep
   * their places in. No machine hears of it. */
  private moveInSection(source: viewerRef.Workspace, before: viewerRef.Workspace): void {
    const rows = this.workspaceRows(),
      shown = rows.filter(row => row.section && row.id !== source).map(row => this.workspaceOrderKey(row.id)),
      moved = this.workspaceOrderKey(source),
      order = this.prefs.active_order.filter(key => key !== moved);
    // A row shown with no saved place yet takes the one it shows in.
    for (const key of shown) if (!order.includes(key)) order.push(key);
    const target = rows.find(row => row.id === before && row.section && row.id !== source),
      at = target ? order.indexOf(this.workspaceOrderKey(target.id)) : order.indexOf(shown.at(-1) ?? moved) + 1;
    order.splice(at, 0, moved);
    // The user placed them; a machine answering later no longer goes among them.
    this.section_unplaced.clear();
    this.saveActiveOrder(order);
  }
  /** Moves row `source` of a machine not ordering by activity above its own
   * row `before`, or after its last: among its machine's own places in the
   * order without the section, the others keeping theirs. */
  private moveInBlock(source: viewerRef.Workspace, before: viewerRef.Workspace): void {
    const machine = this.rowOf(source)!.machine,
      rows = this.workspaceRows(true).map(row => row.id),
      slots = rows.flatMap((id, i) => (this.rowOf(id)!.machine === machine ? [i] : [])),
      own = slots.map(i => rows[i]).filter(id => id !== source),
      at = this.machineHeader(before) && this.rowOf(before)!.machine === machine ? 0 : own.indexOf(before);
    own.splice(at < 0 ? own.length : at, 0, source);
    for (const [i, slot] of slots.entries()) rows[slot] = own[i];
    this.saveWorkspaceOrder(rows);
  }
  /** The workspace of row `source`'s own machine it lands above when dropped
   * above row `before`, or last when that's `source`: by that machine's id,
   * its own for last. Other machines' rows between don't count. */
  private localBefore(source: viewerRef.Workspace, before: viewerRef.Workspace): number {
    const from = this.rowOf(source)!;
    if (this.machines.length === 1) return before === source ? from.id : this.rowOf(before)!.id;
    const rows = this.workspaceRows(true)
        .map(row => row.id)
        .filter(id => id !== source),
      at = before === source ? rows.length : Math.max(0, rows.indexOf(before)),
      next = rows.slice(at).find(id => this.rowOf(id)?.machine === from.machine);
    return next === undefined ? from.id : this.rowOf(next)!.id;
  }
  /** Sends `command` to `machine`, shown there at once until it answers. A
   * move its daemon drops snaps back with its next snapshot; a failure is
   * told as any task's is. */
  private moveOn(machine: Machine, command: CommandInput): void {
    const send = this.assume(command, undefined, machine);
    machine.tasks.start(async lane => void (await send(lane)));
  }
  cancelWorkspaceDrag(): boolean {
    if (!this.workspace_drag) return false;
    this.workspace_drag.cancel();
    this.dirty = true;
    return true;
  }
  private dragWorkspaceIds(entries: Entry[], compact: boolean): viewerRef.Workspace[] {
    return compact ? entries.flatMap(e => (sidebar.isGroup(e.target) ? [e.target.group] : [])) : this.workspaceIds();
  }
  private continueWorkspaceDrag(x: number, y: number, button: number, release: boolean): void {
    const drag = this.workspace_drag!;
    const entries = drag.compact ? this.sidebarEntries() : [];
    const ids = this.dragWorkspaceIds(entries, drag.compact);
    let side = this.sidebarView(entries);
    if (!release && (button === 64 || button === 65) && drag.valid(side, ids)) {
      if (drag.compact) {
        const col: 0 | 1 = side.hasColumns() ? side.agentColumnAt(x) : 0;
        const target = side.hasColumns() ? side.agentColumnView(col) : side;
        this.setColumnOffset(
          col,
          button === 64 ? sat(target.offset, 1) : Math.min(target.offset + 1, target.maxOffset()),
        );
      } else
        this.workspace_offset =
          button === 64
            ? sat(side.workspace_offset, 1)
            : Math.min(side.workspace_offset + 1, side.workspaceMaxOffset());
      side = this.sidebarView(entries);
      drag.dragging = true;
      if (drag.compact) {
        this.sidebar_header_push = null;
        this.right_header_push = null;
      }
      this.clicks.move();
    }
    // A press that becomes a drag is no click: the next press starts a new series.
    if (!release && button === 32 && (x !== drag.start_x || y !== drag.start_y)) {
      drag.dragging = true;
      if (drag.compact) {
        this.sidebar_header_push = null;
        this.right_header_push = null;
      }
      this.clicks.move();
    }
    if (!release && button === 35) drag.cancel();
    drag.update(side, ids, x, y, milliTimestamp(), (source, before) => this.workspaceMoveAllowed(source, before));
    if (release && (button & 3) === 0) {
      this.workspace_drag = null;
      this.ui_mouse_down = false;
      if (drag.dragging && !drag.cancelled) this.dropWorkspace(drag);
      else if (drag.compact && !drag.cancelled) this.clickCompactWorkspace(drag.ids[drag.source], entries);
    }
    this.dirty = true;
  }
  /** Workspace gestures stay local even while the selected endpoint is stalled. */
  workspaceDragInput(x: number, y: number, button: number, release: boolean): boolean {
    if (this.workspace_drag) {
      this.continueWorkspaceDrag(x, y, button, release);
      return true;
    }
    const side = this.sidebarView([]),
      ids = this.workspaceIds();
    // A rename field open takes its own clicks.
    if (!this.workspaceNavigation() || this.copy_mode || this.overlayOpen() || this.inline_rename) return false;
    const rows = this.workspaceRows();
    if (sidebar.portWorkspace(side, rows, x, y) || sidebar.gitActionWorkspace(side, rows, this.git_hover, x, y))
      return false;
    const hit = side.hit(x, y);
    if (release || button !== 0 || hit.tag !== "workspace" || y !== side.workspaceY(hit.workspace)) return false;
    const row = rows[hit.workspace];
    // The unread mark jumps to the first unread agent, as any click does.
    if (side.unreadHit(row, x, y)) return false;
    // Only presses on the name line make the double-click that renames.
    const workspace = this.rowOf(row.id)!.id;
    this.clicks.pressed();
    if (!side.onNameLine(row.id, rows, x, y)) this.clicks.reset();
    else if (this.clicks.press(row.id, milliTimestamp(), y)) {
      this.beginInlineRename(row.id);
      return true;
    }
    const key = ids[hit.workspace];
    this.selectRow(key);
    const after = this.sidebarView([]),
      updated = this.workspaceIds(),
      at = updated.indexOf(key);
    if (after.workspace_offset === side.workspace_offset && at >= 0)
      this.workspace_drag = WorkspaceDrag.init(after, updated, at, x, y);
    return true;
  }
  /** The readings a row's machine sampled, its workspace under the row's id. */
  private rowResources(key: viewerRef.Workspace) {
    const row = this.rowOf(key);
    if (!row || !row.machine.presence().online || this.stale(row.machine)) return null;
    const snapshot = row.machine.runtime.resources,
      work = snapshot.workspaces.find(work => work.id === row.id);
    if (!work) return null;
    return { ...snapshot, workspaces: [{ ...work, id: key }] };
  }
  private workspaceList(): Workspace[] {
    return this.runtime.workspaces.items.filter(ws => !ws.archived || ws.id === this.current().id);
  }
  private archivedWorkspaces(): Workspace[] {
    return this.runtime.workspaces.items.filter(ws => ws.archived && ws.id !== this.current().id);
  }
  /** Archived workspaces stay out of agent lists and jumps until one is opened. */
  private archivedAway(id: number): boolean {
    return id !== this.current().id && this.runtime.workspaces.items.some(ws => ws.id === id && ws.archived);
  }
  archivedWorkspaceEntries(): sidebar.ArchivedWorkspace[] {
    return this.archivedWorkspaces().map(ws => ({
      id: this.workspaceRef(ws.id),
      name: ws.name,
      active: false,
      summary:
        ws.archive_summary ??
        archiveSummary.unrecorded(
          this.runtime.panes.flatMap(p =>
            ws.model.tabForPane(p.id) !== null && p.agent.provider ? [p.agent.provider] : [],
          ),
        ),
    }));
  }
  private sidebarWorkspaceIds(): viewerRef.Workspace[] {
    return [
      ...this.workspaceRows()
        .filter(row => {
          return !this.rowOf(row.id)!.machine.presence().stopped && !this.machineHeader(row.id);
        })
        .map(row => row.id),
      ...(this.archived_expanded ? this.archivedWorkspaces().map(ws => this.workspaceRef(ws.id)) : []),
    ];
  }
  private archivedHeaderIndex(): number | null {
    return this.archivedWorkspaces().length ? this.workspaceIds().filter(id => !this.machineHeader(id)).length : null;
  }
  /** `machine`'s workspaces as the sidebar lists them, by their own ids. */
  workspaceEntries(machine = this.machine): WorkspaceEntry<number>[] {
    const runtime = machine.runtime;
    // Until the daemon first answers, it has none.
    if (runtime.workspaces.items.length === 0) return [];
    const current = machine.navigation.current(runtime.workspaces).id;
    return runtime.workspaces.items
      .filter(ws => !ws.archived || ws.id === machine.navigation.current(runtime.workspaces).id)
      .map((ws, i) => {
        const entry = sidebar.workspaceEntry({
          id: ws.id,
          name: ws.name,
          cwd: ws.cwd,
          active: ws.id === current,
          archived: ws.archived,
          git_ahead: ws.git_ahead,
          git_push: ws.git_push,
          git_commits: ws.git_commits,
          git_diff: ws.git_diff,
          worktrees: ws.worktrees,
          stats: ws.stats,
          stale_step: ws.stale_step,
          active_group: runtime.workspace_auto_order?.enabled === true && !ws.archived && ws.stale_step === 0,
        });
        entry.ports = runtime.ports;
        entry.resources = sidebar.resourcesFor(runtime.resources, ws.id);
        entry.remote_links = machine.remote_links;
        entry.link_forwards = machine.remote && machine.link_forwards ? machine.forwards : null;
        for (const p of runtime.panes) {
          if (p.agent.provider === null || ws.model.tabForPane(p.id) === null) continue;
          sidebar.tally(entry, p.agent.state, p.agent.attention, p.agent.paused);
          if (unread(p.agent.observation) && !p.agent.paused) entry.unread += 1;
        }
        for (const session of agentRows.sessions(runtime)) {
          if (session.workspace !== ws.id) continue;
          const paused = session.agent?.paused ?? false;
          sidebar.tally(entry, session.state, session.attention, paused);
          if (unread(session.observation) && !paused) entry.unread += 1;
        }
        return entry;
      });
  }
  /** The agent list; `unfolded` keeps the agents of folded sections. */
  /** One machine's agents, with its own IDs and saved ordering. */
  private machineAgents(
    workspace: number,
    machine = this.machine,
    conversations?: subagentTooltip.ConversationIndex,
  ): agentRows.Row[] {
    const runtime = machine.runtime,
      ws = runtime.workspaces.items.find(ws => ws.id === workspace);
    if (!ws) return [];
    const shown = machine === this.machine,
      focus = this.model().count > 0 ? this.nav().tab().focus : 0;
    const index = conversations ?? subagentTooltip.indexConversations(runtime.conversations);
    const rows = agentRows.rows(runtime, ws, milliTimestamp(), index);
    for (const { entry } of rows) {
      const target = entry.target,
        chat = "headless" in target ? runtime.corgi_sessions.find(s => s.id === target.headless) : null,
        pane = "pane" in target ? target.pane : chat?.pane;
      entry.focused =
        shown &&
        (pane != null
          ? this.headless_notice === null && focus === pane
          : "headless" in target && this.headless_notice === target.headless);
      const conversation = index.by_id.get(entry.conversation);
      if (conversation) entry.context = contextView(conversation.context);
      if (shown && "pane" in target) entry.notes = this.review.noteCount(target.pane);
    }
    return rows.sort(
      (a, b) => agentOrder.rank(ws.agent_order, a.entry.target) - agentOrder.rank(ws.agent_order, b.entry.target),
    );
  }
  agentEntries(unfolded = false, mode = this.agentListMode(), since = this.agent_since): Entry[] {
    // Unified By Workspace includes empty workspaces as well.
    if (mode.render === "unified_workspace") return this.compactEntries(unfolded, mode.sort, since);
    const all = sidebar.isAllScope(mode.render);
    const sectioned = sidebar.hasSections(mode);
    const compact = sidebar.isCompact(mode.render);
    const machines = !all ? [this.machine] : this.machine_filter ? [this.machine_filter] : this.machines;
    const entries: Entry[] = [],
      items: agentSections.Item[] = [],
      held = new Set<string>(),
      now_ms = milliTimestamp();
    for (const machine of machines) {
      if (machine !== this.machine && !machine.presence().online) continue;
      const shown = machine === this.machine,
        totals = all && !sectioned ? this.workspaceEntries(machine) : [],
        conversations = subagentTooltip.indexConversations(machine.runtime.conversations);
      for (const ws of machine.runtime.workspaces.items) {
        if (ws.archived && (!shown || ws.id !== this.current().id)) continue;
        if (!all && ws.id !== this.current().id) continue;
        if (all && !sectioned) {
          const total = totals.find(w => w.id === ws.id);
          if (!total || total.agents === 0) continue;
          entries.push(
            ...this.workspaceTree(
              ws,
              machine,
              this.machineLabels() ? machine.name : "",
              unfolded,
              conversations,
              undefined,
              mode.sort,
            ),
          );
          continue;
        }
        const rows = this.machineAgents(ws.id, machine, conversations);
        if (!sectioned) {
          entries.push(...this.placedAgents(ws, machine, rows));
          continue;
        }
        items.push(...this.activityItems(ws, machine, rows, since, now_ms, held));
      }
    }
    if (!sectioned) {
      if (compact) for (const entry of entries) entry.compact = sidebar.isAgent(entry.target);
      return entries;
    }
    since.place(items, held);
    const arranged = agentSections.arrange(items, {
      all,
      folded: unfolded ? new Set() : this.folded_sections,
      workspaces: machines.flatMap(machine =>
        machine.runtime.workspaces.items.map(ws => this.workspaceRef(ws.id, machine)),
      ),
      label: (ref, checkout) => {
        const owner = this.rowOf(ref)!;
        const name = this.checkoutLabel(owner.id, checkout, all, owner.machine);
        return all && this.machineLabels() ? `${owner.machine.name} · ${name}` : name;
      },
    });
    if (compact) for (const entry of arranged) entry.compact = sidebar.isAgent(entry.target);
    return arranged;
  }
  private activityItems(
    ws: Workspace,
    machine: Machine,
    rows: ReturnType<Controller["machineAgents"]>,
    since: agentSections.Since,
    now_ms: number,
    held: Set<string>,
  ): agentSections.Item[] {
    const workspace = this.workspaceRef(ws.id, machine);
    return rows.map(({ entry, start }) => {
      const qualified = agentRows.qualify(entry, machine.id),
        key = qualified.target as viewerRef.Agent,
        pin = ws.pinned_agents.findIndex(t => agentOrder.equal(t, entry.target)),
        rank = ws.activity_order.findIndex(t => agentOrder.equal(t, entry.target)),
        kind = agentSections.section(entry),
        shown = since.shown(key, kind, entry.focused);
      if (shown !== kind) held.add(key);
      return {
        key,
        entry: qualified,
        workspace,
        checkout: worktreeAgents.listedWorktree(ws.worktrees, entry.target, entry.cwd),
        section: shown,
        since: since.observe(key, shown, start, now_ms),
        pin: pin < 0 ? null : pin,
        rank: rank < 0 ? ws.activity_order.length : rank,
      };
    });
  }
  private workspaceCounts(ws: Workspace, machine: Machine) {
    const counts = { agents: 0, working: 0, attention: 0, unread: 0 },
      runtime = machine.runtime;
    for (const p of runtime.panes) {
      if (p.agent.provider === null || ws.model.tabForPane(p.id) === null) continue;
      if (
        sidebar.tally(counts, p.agent.state, p.agent.attention, p.agent.paused, unread(p.agent.observation)) ===
        "unread"
      )
        counts.unread += 1;
    }
    for (const session of agentRows.sessions(runtime)) {
      if (session.workspace !== ws.id) continue;
      const paused = session.agent?.paused ?? false;
      if (sidebar.tally(counts, session.state, session.attention, paused, unread(session.observation)) === "unread")
        counts.unread += 1;
    }
    return counts;
  }
  private machineCounts(machine: Machine) {
    const counts = { agents: 0, working: 0, attention: 0, unread: 0 };
    if (machine !== this.machine && !machine.presence().online) return counts;
    const runtime = machine.runtime,
      current = machine.navigation.current(runtime.workspaces).id;
    for (const ws of runtime.workspaces.items) {
      if (ws.archived && ws.id !== current) continue;
      const ws_counts = this.workspaceCounts(ws, machine);
      counts.agents += ws_counts.agents;
      counts.working += ws_counts.working;
      counts.attention += ws_counts.attention;
      counts.unread += ws_counts.unread;
    }
    return counts;
  }
  /** A workspace's header in the grouped list, then its agents unless it's folded
   * and the caller did not ask for every agent. */
  private workspaceTree(
    ws: Workspace,
    machine: Machine,
    label: string,
    unfolded: boolean,
    conversations: subagentTooltip.ConversationIndex,
    compact?: WorkspaceEntry,
    sort: sidebar.Sort = "manual",
    activity?: agentSections.Since,
  ): Entry[] {
    const folded = machine.folded_groups.includes(ws.id),
      here = machine === this.machine && ws.id === this.current().id,
      counts = this.workspaceCounts(ws, machine);
    const header = sidebar.entry({
      target: { group: this.workspaceRef(ws.id, machine) },
      name: ws.name,
      focused: folded && here && this.focusedAgent() !== null,
      group: {
        agents: counts.agents,
        working: counts.working,
        attention: counts.attention,
        unread: counts.unread,
        folded,
        current: here,
        stale_step: ws.stale_step,
        machine: label,
      },
    });
    if (folded && !unfolded) return [header];
    const rows = this.machineAgents(ws.id, machine, conversations);
    const links =
      compact && !compact.unavailable
        ? sidebar.workspaceLinks(compact).map(link =>
            sidebar.entry({
              target: { workspace: compact.id, url: link.url },
              link_pane: this.linkPane(ws, machine, link.pane),
              name: link.name ? `${link.name} · :${link.port}` : link.url.replace(/^https?:\/\//, ""),
              attention: link.needs_attention ? "needs_input" : "none",
            }),
          )
        : [];
    const agents = activity
      ? this.compactActivity(ws, machine, rows, activity)
      : this.placedAgents(ws, machine, sort === "activity" ? this.recentAgents(ws, rows) : rows);
    return [header, ...links, ...agents];
  }
  private linkPane(ws: Workspace, machine: Machine, pane: number | null): Entry["link_pane"] {
    if (pane === null) return;
    const index = ws.model.tabForPane(pane);
    if (index === null) return;
    let title = ws.model.tabs[index].title;
    if (!title) {
      const focus = machine.navigation.selection(machine.runtime.workspaces, ws).tabs[index].focus;
      const focused = machine.runtime.pane(focus);
      if (focused) title = render.untitledTab(focused);
    }
    const number = render.tabNumber(index, this.prefs.preset);
    return { pane: viewerRef.pane(machine.id, pane), label: title ? `${number} ${title}` : String(number) };
  }
  private compactActivity(
    ws: Workspace,
    machine: Machine,
    rows: ReturnType<Controller["machineAgents"]>,
    since: agentSections.Since,
  ): Entry[] {
    const held = new Set<string>();
    const items = this.activityItems(ws, machine, rows, since, milliTimestamp(), held);
    since.place(items, held);
    return agentSections.arrangeFlat(items, (_workspace, checkout) =>
      this.checkoutLabel(ws.id, checkout, false, machine),
    );
  }
  /** The flat Dual View orders starred and unstarred rows by recency. */
  private recentAgents(ws: Workspace, rows: ReturnType<Controller["machineAgents"]>) {
    const starred = rows.filter(r => r.entry.starred),
      unstarred = rows.filter(r => !r.entry.starred);
    const byRecent = (a: (typeof rows)[number], b: (typeof rows)[number], fallback: OrderTarget[]) =>
      agentOrder.rank(ws.recent_order, a.entry.target) - agentOrder.rank(ws.recent_order, b.entry.target) ||
      agentOrder.rank(fallback, a.entry.target) - agentOrder.rank(fallback, b.entry.target);
    starred.sort((a, b) => byRecent(a, b, ws.pinned_agents));
    unstarred.sort((a, b) => byRecent(a, b, ws.agent_order));
    return [...starred, ...unstarred];
  }
  /** A workspace's agents in their order, under labels for their worktrees. */
  private placedAgents(ws: Workspace, machine: Machine, rows: ReturnType<Controller["machineAgents"]>): Entry[] {
    const placed = rows.map(({ entry }) => {
      const checkout = worktreeAgents.listedWorktree(ws.worktrees, entry.target, entry.cwd);
      return {
        entry: { ...entry, worktree: checkout === null ? null : { workspace: ws.id, path: checkout, ghost: false } },
        workspace: ws.id,
        checkout,
      };
    });
    return agentSections
      .labelled(placed, null, false, (id, checkout) => this.checkoutLabel(id, checkout, false, machine))
      .map(e => agentRows.qualify(e, machine.id));
  }
  /** The compact sidebar's one tree, in the workspace list's order: each
   * workspace, empty ones too, with its agents under it. While rows name
   * machines, a machine's line goes above its workspaces, as in that list. */
  private compactEntries(unfolded = false, sort: sidebar.Sort = "activity", since = this.agent_since): Entry[] {
    const labels = this.machineLabels(),
      entries: Entry[] = [],
      indexes = new Map<Machine, subagentTooltip.ConversationIndex>(),
      runs = new Map<string, number>();
    let last: Machine | null = null;
    for (const row of this.workspaceRows(false, unfolded || !labels)) {
      const owner = this.rowOf(row.id);
      if (!owner) continue;
      const { machine, id } = owner;
      if (labels && machine !== last) {
        const run = runs.get(machine.name) ?? 0;
        runs.set(machine.name, run + 1);
        const folded = machine.collapsed;
        const counts = folded ? this.machineCounts(machine) : { agents: 0, working: 0, attention: 0, unread: 0 };
        entries.push(
          sidebar.entry({
            target: run > 0 ? { machine: machine.name, run } : { machine: machine.name },
            name: machine.name,
            group: {
              ...counts,
              folded,
              current: false,
              gap: entries.length > 0,
              link: { quality: row.link_quality, status: row.connection_status },
            },
          }),
        );
      }
      last = machine;
      if (labels && machine.collapsed && !unfolded) continue;
      // An unreachable machine's rows are cached; its line says why.
      if (machine !== this.machine && !machine.presence().online) continue;
      const ws = machine.runtime.workspaces.items.find(ws => ws.id === id);
      if (!ws) continue;
      let conversations = indexes.get(machine);
      if (!conversations) {
        conversations = subagentTooltip.indexConversations(machine.runtime.conversations);
        indexes.set(machine, conversations);
      }
      entries.push(
        ...this.workspaceTree(
          ws,
          machine,
          "",
          unfolded,
          conversations,
          row,
          sort,
          sort === "activity" ? since : undefined,
        ),
      );
    }
    return entries.map(e => ({ ...e, compact: true }));
  }
  /** A subhead's text for checkout `checkout` of workspace `id`: a worktree's
   * branch, or the workspace's own checkout's branch; in `all`, by workspace. */
  private checkoutLabel(id: number, checkout: string | null, all = false, machine = this.machine): string {
    const ws = machine.runtime.workspaces.items.find(ws => ws.id === id);
    const linked =
      checkout !== null && ws?.worktrees ? worktrees.linked(ws.worktrees).find(e => e.path === checkout) : null;
    const branch = linked ? worktreeAgents.label(linked) : null;
    if (branch !== null) return all ? `${ws?.name ?? ""} · ${branch}` : branch;
    const primary = !all && ws?.worktrees ? ws.worktrees.entries.find(e => e.primary) : null;
    return primary ? worktreeAgents.label(primary) : (ws?.name ?? "");
  }
  private sidebarEntries(): Entry[] {
    const owner = this.agentList();
    const list = owner ?? 0xffffffff;
    const list_key = this.topColumnsList();
    this.syncTopColumnsList(list_key);
    const live = this.agent_selection.ordered(this.agentEntries(this.agent_selection.active()), this.folded_sections);
    let entries: Entry[];
    const frame = this.sidebarBand() > 0 && this.agent_picker === null ? this.sidebarFrame() : null;
    if (frame && frame.agents().width >= topColumns.min_width && live.length > 0) {
      const frozen = this.topBandHovered() || this.agent_drag !== null || this.workspace_drag !== null;
      const stabilized = this.top_columns.stabilize(live, frozen);
      const plan = this.top_columns.plan(stabilized, this.agentListMode(), frame.agents().listRows(), frozen, list_key);
      entries = this.sidebar_rows.update(list, stabilized, [], milliTimestamp(), plan.column);
    } else {
      this.top_columns.unfreeze();
      entries = this.sidebar_rows.update(list, live, [], milliTimestamp());
    }
    const spot = this.spotlight(),
      selected = spot?.path != null ? { workspace: spot.workspace, path: spot.path } : null;
    if (!selected) {
      this.worktree_agents.previewed = null;
      this.worktree_agents.appearing = null;
      return entries;
    }
    // A browsed worktree with agents in the list lights them where they are;
    // one with none shows as a ghost at the top.
    let index = entries.findIndex(
      e =>
        sidebar.isAgent(e.target) && e.worktree?.workspace === selected.workspace && e.worktree.path === selected.path,
    );
    if (index >= 0) this.worktree_agents.appearing = null;
    else {
      const snapshot = this.resolveWorkspace(selected.workspace)?.workspace?.worktrees;
      if (snapshot) {
        const asleep = worktreeAgents.conversations(snapshot, selected.path, this.mergedHistory(), this.openSessions());
        const ghost = worktreeAgents
          .group(
            snapshot,
            { workspace: this.rowOf(selected.workspace)!.id, path: selected.path },
            this.machineAgents(this.rowOf(selected.workspace)!.id).map(({ entry }) => entry),
            asleep,
            this.worktree_agents,
            true,
          )
          .map(e => agentRows.qualify(e, this.machine.id));
        // A worktree with nothing to list has no ghost; one fades in once it has.
        if (!ghost.length) this.worktree_agents.appearing = null;
        const shown = ghost.length ? this.worktree_agents.animate(ghost, selected, milliTimestamp()) : [];
        entries = [...shown, ...entries];
      }
      index = worktreeAgents.index(entries, selected);
    }
    const key = worktreeAgents.key(selected);
    if (index >= 0 && this.worktree_agents.previewed !== key) {
      this.revealEntry(entries, index);
      this.worktree_agents.previewed = key;
    }
    return entries;
  }
  private firstUnreadAgent(workspace: number, machine = this.machine): Target | null {
    const runtime = machine.runtime,
      ws = runtime.workspaces.items.find(ws => ws.id === workspace);
    if (!ws) return null;
    for (let tab_index = 0; tab_index < ws.model.count; tab_index++)
      for (const p of runtime.panes)
        if (
          p.agent.provider !== null &&
          ws.model.tabForPane(p.id) === tab_index &&
          unread(p.agent.observation) &&
          !p.agent.paused
        )
          return viewerRef.pane(machine.id, p.id);
    for (const session of agentRows.sessions(runtime))
      if (session.workspace === ws.id && unread(session.observation) && !session.agent?.paused)
        return viewerRef.headless(machine.id, session.id);
    return null;
  }
  /** The headless sessions the sidebar lists: the agents', and the prompt's
   * own conversations while a Corgi pane holds one; in the card they don't show. */
  private listedSessions(): Headless[] {
    return agentRows.sessions(this.runtime);
  }
  selectAgent(target: Target, origin: "jump" | "sidebar" = "jump"): void {
    if (!sidebar.isAgent(target)) {
      // A machine's line folds its workspaces, as its header in the workspace list does.
      if (sidebar.isMachine(target)) {
        const machine = this.machines.find(m => m.name === target.machine);
        if (machine) this.toggleMachine(machine);
        this.sidebar_rows.discard();
        return;
      }
      // In the compact tree, a workspace's line does what its row in the workspace list does.
      if ("group" in target && this.agentListMode().render === "unified_workspace") {
        this.selectRow(target.group);
        return;
      }
      if ("group" in target) this.toggleGroup(target.group);
      else if ("worktree" in target) {
        if (this.away(target)) this.toggleWorktree({ workspace: target.workspace, path: target.worktree });
        else this.enterWorktreeAt({ owner: target.workspace, path: target.worktree });
      } else if (sidebar.isSubhead(target)) {
        if (target.checkout !== null) this.enterWorktreeAt({ owner: target.workspace, path: target.checkout });
      } else if (sidebar.isSection(target)) this.toggleSection(target.section);
      this.dirty = true;
      return;
    }
    this.agent_selection.clear();
    this.agent_selection.point(target);
    this.agent_selection_bindings.clear();
    const resolved = this.rowOf(target);
    if (!resolved) return;
    if (resolved.machine !== this.machine) {
      this.closeMenu();
      if (viewerRef.isPane(target)) this.selectPane(target);
      else this.onMachine(resolved.machine, { headless: resolved.id });
      return;
    }
    this.rememberAgent();
    this.copy_mode = false;
    this.search_mode = false;
    this.selection = null;
    this.cancelDividers();
    this.message = "";
    if (viewerRef.isPane(target)) {
      if (!this.pane(resolved.id)) return;
      this.enterPane(resolved.id);
    } else {
      const id = resolved.id,
        session = this.listedSessions().find(s => s.id === id);
      if (session?.corgi && session.pane !== null && this.pane(session.pane)) this.enterPane(session.pane);
      else if (session?.corgi) {
        if (!this.prompt.open) void this.perform({ name: "prompt" });
      } else if (session) {
        if (session.workspace !== this.current().id) this.changeWorkspace(session.workspace);
        this.noticeHeadlessSession(session);
      }
    }
    this.rememberAgent();
    // Keep the row under a press for dragging and double-clicking.
    if (origin === "jump") this.revealAgent(target);
    this.dirty = true;
  }
  private revealAgent(target = this.focusedAgent()): void {
    if (!target) return;
    const mode = this.agentListMode(),
      id = this.current().id;
    if (!sidebar.hasSections(mode) && mode.render !== "dual_workspace") {
      if (mode.render === "unified_workspace" && this.machine.collapsed) this.toggleMachine(this.machine);
      if (this.groupFolded(id)) this.toggleGroup(this.workspaceRef(id));
    }
    let entries = this.sidebarEntries();
    let index = agentNavigation.indexOf(entries, target);
    if ((index === null || entries[index].exit) && sidebar.hasSections(mode) && this.folded_sections.size) {
      const section = this.agentEntries(true).find(e => e.target === target)?.section;
      if (!section || !this.folded_sections.delete(section)) return;
      this.sidebar_rows.reveal = true;
      entries = this.sidebarEntries();
      index = agentNavigation.indexOf(entries, target);
    }
    if (index !== null) this.revealEntry(entries, index, "center");
  }
  /** Scrolls to the nearest offscreen active agent a badge counts, unfolding
   * any collapsed headings hiding it first without changing focus. */
  private revealActiveBadge(entries: Entry[], found: Extract<sidebar.Hit, { tag: "active" }>): void {
    const first = entries[found.entry];
    if (!first || !sidebar.isHeading(first.target) || !first.group.folded) {
      this.setColumnOffset(found.column ?? 0, found.offset);
      return;
    }
    const side = found.side;
    let current = entries,
      index = found.entry,
      counted = true;
    for (let depth = 0; depth < 4; depth++) {
      const entry = current[index];
      if (!entry || !sidebar.isHeading(entry.target) || !entry.group.folded) break;
      const target = entry.target;
      if (!this.unfoldHeading(target)) break;
      current = this.sidebarEntries();
      const next = this.activeInHeading(current, target, side);
      if (next === null) {
        index = agentNavigation.indexOf(current, target) ?? 0;
        counted = false;
        break;
      }
      index = next.index;
      counted = next.counted;
    }
    if (found.column === 1) this.right_header_push = null;
    else this.sidebar_header_push = null;
    const shown = this.sidebarView(current).revealInColumn(index, "center", counted ? side : undefined);
    if (shown.column === 1) this.right_header_push = null;
    else this.sidebar_header_push = null;
    this.setColumnOffset(shown.column, shown.offset);
  }
  private unfoldHeading(target: sidebar.Heading): boolean {
    if (sidebar.isMachine(target)) {
      const machine = this.machines.find(m => m.name === target.machine);
      if (!machine || !machine.collapsed) return false;
      this.toggleMachine(machine);
      this.sidebar_rows.discard();
      return true;
    }
    if (sidebar.isGroup(target)) {
      const owner = this.rowOf(target.group);
      if (!owner || !owner.machine.folded_groups.includes(owner.id)) return false;
      this.toggleGroup(target.group);
      return true;
    }
    if (sidebar.isSection(target)) {
      if (!this.folded_sections.delete(target.section)) return false;
      this.top_columns.unfreeze();
      this.sidebar_rows.reveal = true;
      return true;
    }
    if ("worktree" in target) {
      const owner = this.rowOf(target.workspace);
      if (!owner) return false;
      const key = worktreeAgents.key({ workspace: owner.id, path: target.worktree });
      if (!owner.machine.worktree_agents.folded.delete(key)) return false;
      this.top_columns.unfreeze();
      this.sidebar_rows.discard();
      return true;
    }
    return false;
  }
  private activeInHeading(
    entries: Entry[],
    target: sidebar.Heading,
    side: sidebar.Badge["side"],
  ): { index: number; counted: boolean } | null {
    const candidates: number[] = [];
    if (sidebar.isMachine(target)) {
      const machine = this.machines.find(m => m.name === target.machine);
      if (!machine) return null;
      for (let i = 0; i < entries.length; i++) {
        const owner = sidebar.owner(entries[i].target);
        if (owner !== null && viewerRef.parts(owner).machine === machine.id) candidates.push(i);
      }
    } else {
      const start = agentNavigation.indexOf(entries, target);
      if (start === null) return null;
      const end = sidebar.groupEnd(entries, start);
      for (let i = start + 1; i < end; i++) candidates.push(i);
    }
    if (side === "above") candidates.reverse();
    for (const i of candidates) if (sidebar.badgeCounts(entries[i]) !== null) return { index: i, counted: true };
    for (const i of candidates) {
      const e = entries[i];
      if (sidebar.isAgent(e.target) && e.exit === null && e.state !== "done" && e.unread)
        return { index: i, counted: false };
    }
    return null;
  }
  /** A launched agent shows up in the list only once it starts, so reveal it
   * then, unless focus has moved on. */
  private revealLaunched(): void {
    if (this.launched === 0) return;
    if (this.focused()?.id === this.launched && this.headless_notice === null) {
      const target = this.focusedAgent();
      if (!target) return;
      this.revealAgent(target);
    }
    this.launched = 0;
  }
  /** The workspace an agent's pane or session is in. */
  private agentWorkspace(ref: viewerRef.Agent): viewerRef.Workspace | null {
    const resolved = this.resolveAgent(ref);
    if (!resolved) return null;
    const { machine, target } = resolved,
      runtime = machine.runtime;
    const id =
      "pane" in target
        ? runtime.workspaces.owner(target.pane)?.id
        : agentRows.sessions(runtime).find(s => s.id === target.headless)?.workspace;
    return id == null ? null : this.workspaceRef(id, machine);
  }
  private focusedAgent(): viewerRef.Agent | null {
    if (this.headless_notice !== null) {
      const id = this.headless_notice;
      for (const session of this.runtime.sessions)
        if (session.id === id && session.workspace === this.current().id)
          return viewerRef.headless(this.machine.id, id);
    }
    const p = this.focused();
    if (!p) return null;
    if (p.agent.provider !== null) return viewerRef.pane(this.machine.id, p.id);
    const chat = this.runtime.corgi_sessions.find(s => !s.exited && s.pane === p.id);
    return chat ? viewerRef.headless(this.machine.id, chat.id) : null;
  }
  private rememberAgent(): void {
    if (!this.current().id) return;
    const target = this.focusedAgent();
    this.navigation.agentHistory(this.runtime.workspaces).observe(target);
  }
  private navigateAgent(next: boolean | null): void {
    this.rememberAgent();
    // Stepping follows the list as shown; going back reaches a folded agent too.
    const entries = this.agentEntries(next === null);
    const target =
      next !== null
        ? agentNavigation.relative(entries, this.focusedAgent(), next)
        : this.navigation.agentHistory(this.runtime.workspaces).destination(entries, this.focusedAgent());
    if (target) this.selectAgent(target);
    else
      this.notice(
        entries.length === 0 ? i18n.t` No agents in this workspace` : i18n.t` No previous agent in this workspace`,
      );
  }
  private openAgentPicker(): void {
    this.closeMenu();
    if (this.width < 40 || this.height < 13) {
      this.notice(i18n.t` Agent search needs at least 40 columns and 13 rows`);
      return;
    }
    this.sidebar_open = true;
    this.copy_mode = false;
    this.search_mode = false;
    this.selection = null;
    this.cancelDividers();
    const picker = new AgentPicker(this.current().id);
    picker.selected = this.focusedAgent();
    picker.offset = this.agentOffset().get();
    this.agent_picker = picker;
    this.dirty = true;
  }
  private pickerEntries(): Entry[] {
    const entries = this.agentEntries(true);
    const picker = this.agent_picker!;
    const filtered = picker.list(entries);
    picker.reconcile(filtered, this.sidebarView(filtered).capacity);
    return filtered.map(entry => ({ ...entry, focused: sidebar.sameTarget(picker.selected, entry.target) }));
  }
  private moveAgentPicker(next: boolean): void {
    const entries = this.pickerEntries();
    this.agent_picker!.move(entries, next, this.sidebarView(entries).capacity);
    this.dirty = true;
  }
  private acceptAgentPicker(): void {
    this.pickerEntries();
    const target = this.agent_picker!.selected;
    if (!target) return;
    this.closeMenu();
    this.selectAgent(target);
  }
  private pane(id: number): Pane | null {
    return this.runtime.pane(id);
  }
  focused(): Pane | null {
    return this.model().count === 0 ? null : this.pane(this.nav().tab().focus);
  }
  /** A task's failure, told wherever the user is now. */
  private taskFailed(error: unknown): void {
    this.notice(
      lost(error)
        ? " Connection lost before the reply; check before trying again"
        : (errors.name(error) ?? "ActionFailed"),
    );
    this.wake();
  }
  notice(msg: string, options?: { ttl_ms?: number; ok?: boolean }): void {
    this.message = byteSlice(msg.replace(/[\x00-\x1f\x7f-\x9f]/g, " "), 512);
    this.message_until = options?.ttl_ms !== undefined ? Date.now() + options.ttl_ms : Infinity;
    this.message_mark = options?.ok ? "ok" : null;
    this.headless_notice = null;
    this.dirty = true;
  }
  startDownload(name: string): number {
    if (!this.search_mode) {
      this.message = "";
      this.headless_notice = null;
    }
    this.dirty = true;
    return this.download_progress.start(name);
  }
  updateDownload(id: number, received: number, total: number): boolean {
    const changed = this.download_progress.update(id, received, total);
    if (changed) this.dirty = true;
    return changed;
  }
  finishDownload(id: number): void {
    if (this.download_progress.finish(id)) this.dirty = true;
  }
  hasDownloads(): boolean {
    return this.download_progress.active;
  }
  private endSigninExit(): void {
    if (!this.signin_exit) return;
    this.signin_exit = null;
    this.dirty = true;
  }
  private addedAgent(label: string): void {
    this.signin_exit = null;
    this.added_feedback = { label: label.replace(/[\x00-\x1f\x7f-\x9f]/g, " "), until: milliTimestamp() + 3000 };
    this.dirty = true;
    this.wake();
  }
  private noticeHeadlessSession(session: Headless): void {
    this.closeWorktreeCard();
    const name = adapter(session.provider).name,
      id = session.session,
      state = session.state,
      provider = session.provider;
    this.notice(
      session.session
        ? i18n.t` ${name} session ${id}: ${state}. Inspect: corgi headless events ${provider} ${id}`
        : i18n.t` ${name}: waiting for a session ID`,
    );
    this.headless_notice = session.id;
  }
  menu(): ResizeView | null {
    if (!this.resize_mode) return null;
    const view = ResizeView.init(this.width, this.height, this.menu_page, this.model().count > 0);
    view.highlighted = this.menu_highlight;
    return view;
  }
  private hasMenu(): boolean {
    return (
      this.startup_card !== null ||
      this.archive_dialog !== null ||
      this.worktree_card.pinned ||
      this.resource_card.pinned ||
      this.git_card.pinned ||
      this.moonlander !== null ||
      this.onboarding !== null ||
      this.prefix ||
      this.resize_mode ||
      this.tab_menu !== null ||
      this.port_menu !== null ||
      this.agent_picker !== null ||
      this.sidebar_focus !== null ||
      this.agent_launcher !== null ||
      this.corgi_setup !== null ||
      this.scope_menu !== null ||
      this.signin !== null ||
      this.prompt.open
    );
  }
  workspaceNavigation(): boolean {
    return !this.hasMenu() && this.name_dialog === null;
  }
  /** Open UI that can change with no input, such as the launcher's preview
   * arriving; the viewer keeps drawing at full rate while it shows. */
  overlayOpen(): boolean {
    // A row's rename field changes only with input, which redraws it anyway.
    return this.hasMenu() || this.name_dialog !== null || this.paste_card !== null || this.copy_feedback_until !== 0;
  }
  /** A name is being typed, in the centered dialog or on a sidebar row. */
  private editingName(): boolean {
    return this.name_dialog !== null || this.inline_rename !== null;
  }
  private tabIndex(id: number): number | null {
    const i = this.model()
      .tabs.slice(0, this.model().count)
      .findIndex(tab => tab.id === id);
    return i < 0 ? null : i;
  }
  /** Whether a tab menu's target (pane, workspace, tab or machine) has disappeared. */
  private tabMenuStale(context: TabMenu): boolean {
    if (context.machine) return !this.machines_by_id.has(context.tab);
    if (context.selection !== null) return false;
    if (context.headless) return !this.listedSessions().some(session => session.id === context.tab);
    if (context.worktree !== null) {
      const ws = this.runtime.workspaces.items.find(ws => ws.id === context.tab);
      return !worktrees.linked(ws?.worktrees ?? null).some(e => e.path === context.worktree);
    }
    if (context.pane || context.agent) return this.pane(context.tab) === null;
    if (context.workspace) return this.runtime.workspaces.index(context.tab) === null;
    return this.tabIndex(context.tab) === null;
  }
  private openTabMenu(index: number, x: number): void {
    this.closeMenu();
    this.search_mode = false;
    this.cancelDividers();
    this.selection = null;
    this.tab_menu = new TabMenu({ tab: this.model().tabs[index].id, anchor_x: x });
  }
  /** Opens agent pane `id`'s menu. The daemon says whether its agent can
   * be renamed now, and whether it has a conversation to fork. */
  private openAgentMenu(id: number, x: number, y: number): void {
    this.closeMenu();
    this.search_mode = false;
    this.cancelDividers();
    this.selection = null;
    const p = this.pane(id);
    if (!p) return;
    const opened = new TabMenu({
      tab: id,
      agent: true,
      starred: this.runtime.workspaces.owner(id)?.pinned_agents.some(t => agentOrder.equal(t, { pane: id })) ?? false,
      anchor_x: x,
      anchor_y: y,
    });
    // Review changes says what it would show: the line read ahead, checked
    // again now, or placeholder bars until git answers.
    this.review_summaries.ask(this.agentFolder(p));
    if (p.agent.observation.completed === 0n || unread(p.agent.observation)) opened.off.add("mark-unread");
    // The menu opens once the daemon answers, unless another click or Esc came first.
    this.menu_pending = opened;
    const here = this.here();
    this.later(async lane => {
      for (const [item, command] of [
        ["rename", { "agent.rename": { target: id } }],
        ["fork", { "agent.fork": { target: id, check: true } }],
      ] as const)
        try {
          await lane.call("session.command", { command });
        } catch (error) {
          if (lost(error)) throw error;
          if (item !== "rename" || !errors.is(error, "AgentBusy")) opened.off.add(item);
        }
      if (this.menu_pending !== opened || this.tab_menu !== null || !here()) return;
      this.menu_pending = null;
      if (this.reviewMissing(this.agentFolder(p))) opened.hidden.add("review");
      opened.setDetail("review", this.summary(this.agentFolder(p)));
      opened.highlightFirst();
      this.tab_menu = opened;
      this.dirty = true;
    });
  }
  /** The checkout a menu's Review changes reads: its agent's, or its worktree. */
  private menuCheckout(menu: TabMenu): string | null {
    if (menu.worktree !== null) return menu.worktree;
    const p = menu.agent ? this.pane(menu.tab) : null;
    return p ? this.agentFolder(p) : null;
  }
  /** Opens a worktree heading's menu. Review changes says what it would
   * show, as on an agent's; Close all runs only while the group lists an
   * agent in a pane. */
  private openWorktreeMenu(entry: Entry, x: number, y: number): void {
    // A section's subhead stands for its worktree, but folds nothing.
    const subhead = sidebar.isSubhead(entry.target);
    if (
      sidebar.isAgent(entry.target) ||
      this.away(entry.target) ||
      (!("worktree" in entry.target) && !(subhead && entry.worktree))
    )
      return;
    this.closeMenu();
    this.search_mode = false;
    this.cancelDividers();
    this.selection = null;
    const selection = { workspace: this.rowOf(entry.worktree!.workspace)!.id, path: entry.worktree!.path };
    const opened = new TabMenu({
      tab: selection.workspace,
      worktree: selection.path,
      title: entry.name,
      folded: subhead ? null : entry.group.folded,
      anchor_x: x,
      anchor_y: y,
    });
    this.review_summaries.ask(selection.path);
    if (this.reviewMissing(selection.path)) opened.hidden.add("review");
    opened.setDetail("review", this.summary(selection.path));
    const ws = this.runtime.workspaces.items.find(ws => ws.id === selection.workspace);
    const main = ws?.worktrees?.entries.find(e => e.primary)?.path ?? ws?.cwd ?? "";
    opened.setDetail("copy-path", [[worktreeTooltip.displayPath(selection.path, main), "faint"]]);
    if (this.worktreePanes(selection).length === 0) opened.off.add("close-all");
    opened.highlightFirst();
    this.tab_menu = opened;
    this.dirty = true;
  }
  private openWorkspaceMenu(id: number, x: number, y: number): TabMenu {
    this.closeMenu();
    this.search_mode = false;
    this.cancelDividers();
    this.selection = null;
    const ws = this.runtime.workspaces.items.find(w => w.id === id);
    this.tab_menu = new TabMenu({
      tab: id,
      workspace: true,
      archived: ws?.archived ?? false,
      anchor_x: x,
      anchor_y: y,
    });
    if (ws) this.tab_menu.setDetail("change-folder", [[directoryLabel(ws.cwd, homedir()), "faint"]]);
    this.dirty = true;
    return this.tab_menu;
  }
  /** Opens a remote machine's header menu: fold its group, or remove it. */
  openMachineMenu(machine: Machine, x: number, y: number): void {
    if (!machine.remote || !this.onRemoveMachine || !this.machines.includes(machine)) return;
    this.closeMenu();
    this.search_mode = false;
    this.cancelDividers();
    this.selection = null;
    this.tab_menu = new TabMenu({
      tab: machine.id,
      machine: true,
      forward_port: machine.forwards !== null && this.onForwardPort !== null,
      folded: machine.collapsed,
      anchor_x: x,
      anchor_y: y,
    });
    this.tab_menu.highlightFirst();
    this.dirty = true;
  }
  /** Opens the current workspace's menu one line into its sidebar row and
   * centered across it, or centered near the top with the sidebar closed. */
  private openCurrentWorkspaceMenu(): void {
    this.revealWorkspace();
    const side = this.sidebarView([]),
      slot = this.workspaceIds().indexOf(this.workspaceRef(this.current().id)) - side.workspace_offset;
    const menu = this.openWorkspaceMenu(
      this.current().id,
      0,
      side.width > 0 ? side.workspaceY(slot + side.workspace_offset) + 1 : 1,
    );
    const across = side.width > 0 ? side.width : this.width;
    menu.anchor_x = Math.floor(sat(across, menu.bounds(this.width, this.height).width) / 2);
  }
  /** Follows the daemon's report on a removal under way: its progress, then
   * how it ended. Reports of an earlier removal are not this one's. */
  private followRemoval(): void {
    const card = this.worktree_card;
    for (const [hold, removal] of this.removals) {
      const t = hold.target;
      if (
        hold.phase !== "removing" ||
        !t ||
        removal.runtime !== this.resolveWorkspace(removal.owner)?.machine.runtime
      ) {
        this.removals.delete(hold);
        continue;
      }
      const report = this.resolveWorkspace(removal.owner)?.workspace.worktree_removal ?? null;
      if (!hold.job || report?.id !== hold.job) continue;
      hold.report = report;
      const now = milliTimestamp(),
        shown = card.removal === hold && card.workspace === removal.owner;
      switch (report.phase) {
        case "done":
          hold.settle(now, null);
          if (shown && card.selected === t.path) card.select(removal.next);
          break;
        case "stopped":
          hold.stopped(now);
          break;
        case "failed": {
          const reason = removalReason(report.error),
            name = t.name;
          hold.settle(now, reason);
          if (!shown) this.notice(i18n.t` Couldn't remove ${name}: ${reason}`);
          break;
        }
        default:
          break;
      }
    }
  }
  /** The panes of the agents listed under a worktree, folded or not. */
  private worktreePanes(selection: worktreeAgents.Selection, machine = this.machine): number[] {
    const snapshot = machine.runtime.workspaces.items.find(ws => ws.id === selection.workspace)?.worktrees;
    if (!snapshot) return [];
    return this.machineAgents(selection.workspace, machine).flatMap(({ entry: e }) =>
      "pane" in e.target && worktreeAgents.belongs(snapshot, selection.path, e) ? [e.target.pane] : [],
    );
  }
  /** Runs a row of the open tab menu; `item` comes from its `entries()`. */
  private async tabMenuAction(item: TabMenuItem): Promise<void> {
    const context = this.tab_menu;
    if (!context) return;
    if (context.selection !== null) return this.agentSelectionAction(item);
    this.closeMenu();
    if (context.machine) {
      const machine = this.machines_by_id.get(context.tab);
      if (machine && item === "fold") this.toggleMachine(machine);
      else if (machine && item === "forward-port")
        this.onForwardPort?.(machine, { x: context.anchor_x, y: context.anchor_y });
      else if (machine && item === "remove") this.onRemoveMachine?.(machine);
      return;
    }
    if (context.headless) {
      if (item === "star") await this.perform({ name: "star-session", value: context.tab });
      return;
    }
    if (context.worktree !== null) {
      const selection = { workspace: context.tab, path: context.worktree };
      switch (item) {
        case "fold":
          this.toggleWorktree({ workspace: this.workspaceRef(selection.workspace), path: selection.path });
          break;
        case "close-all":
          for (const id of this.worktreePanes(selection)) this.close(id);
          break;
        case "review":
          this.reviewWorktree(selection);
          break;
        case "open-folder":
          await this.openWorktreeFolder(selection);
          break;
        case "copy-path":
          this.copyText(selection.path);
          break;
        default:
          break;
      }
      return;
    }
    if (context.agent) {
      const pane_id = context.tab;
      const p = this.pane(pane_id);
      if (!p) return;
      switch (item) {
        case "star":
          await this.perform({ name: "star-agent", value: pane_id });
          break;
        case "rename":
          if (this.beginInlineRename(viewerRef.pane(this.machine.id, pane_id))) break;
          this.name_dialog = Dialog.init({ agent: pane_id }, this.renameText(p));
          this.prepareName();
          break;
        case "fork": {
          const title = p.label.length > 0 ? p.label : p.agent.name.length > 0 ? p.agent.name : providerName(p.agent);
          this.name_dialog = Dialog.init({ fork: pane_id }, forkName(title));
          this.name_dialog.branch_glyphs = this.branch_glyphs;
          this.prepareName();
          break;
        }
        case "copy-details":
          this.copyText(breadcrumbs(p));
          break;
        case "mark-unread": {
          const fields = {
            pane: p.id,
            binding: p.binding,
            conversation: p.agent.conversation,
            session: p.agent.session,
          };
          const here = this.here();
          this.later(async lane => {
            try {
              await lane.call("pane.mark_unread", fields);
            } catch (error) {
              if (lost(error)) throw error;
              this.notice(i18n.t` Couldn't mark as unread`);
              return;
            }
            // Gone elsewhere, the pane is out of view, which lets the mark go.
            if (!here()) return;
            this.marked_unread.set(p.id, this.focused()?.id === p.id);
            this.dirty = true;
          });
          break;
        }
        case "review":
          this.focusPane(pane_id);
          if (this.review.open) {
            this.review.follow(this.reviewTarget());
            this.giveKeyboard("review");
          } else this.openReview();
          this.dirty = true;
          break;
        case "close":
          this.close(pane_id);
          break;
        default:
          break;
      }
      return;
    }
    if (context.pane) {
      const pane_id = context.tab;
      if (!this.pane(pane_id)) return;
      switch (item) {
        case "rename":
          this.name_dialog = Dialog.init({ pane: pane_id }, this.pane(pane_id)!.label);
          this.dirty = true;
          break;
        case "clear-name":
          this.renamePane(pane_id, "");
          break;
        case "close":
          this.close(pane_id);
          break;
        case "swap":
          if (context.source !== null) {
            const source = context.source;
            if (this.model().tabForPane(source) !== this.model().tabForPane(pane_id)) return;
            this.focusPane(source);
            this.command({ "pane.swap": { target: source, other: pane_id } });
            this.dirty = true;
          }
          break;
        case "split-right":
        case "split-down":
        case "zoom":
        case "break":
          this.focusPane(pane_id);
          await this.perform(
            item === "split-right"
              ? { name: "split", value: "right" }
              : item === "split-down"
                ? { name: "split", value: "down" }
                : { name: item },
          );
          break;
        default:
          break;
      }
      return;
    }
    if (context.workspace) {
      if (this.runtime.workspaces.index(context.tab) === null) return;
      switch (item) {
        case "archive":
        case "unarchive":
          await this.workspaceLifecycle(context.tab, item);
          break;
        case "rename":
          this.beginWorkspace(context.tab);
          break;
        case "change-folder":
          this.beginChangeFolder(context.tab);
          break;
        case "close":
          try {
            this.closeWorkspace(context.tab, true);
          } catch {
            this.notice(i18n.t` Could not close workspace`);
          }
          break;
        default:
          break;
      }
      return;
    }
    const index = this.tabIndex(context.tab);
    if (index === null) return;
    this.focusPane(this.nav().tabs[index].focus);
    this.copy_mode = false;
    this.dirty = true;
    switch (item) {
      case "new":
        await this.perform({ name: "new" });
        break;
      case "rename":
        this.beginRename();
        break;
      case "close":
        await this.perform({ name: "close-tab" });
        break;
      default:
        break;
    }
  }
  private moveTabMenu(next: boolean): void {
    if (this.tab_menu) this.tab_menu.move(next);
    this.dirty = true;
  }
  private beginPrefix(): void {
    // A prefixed arrow moves the keyboard on from where it is, so the prefix keeps it there.
    const keyboard = this.keyboard;
    this.keyboard = "pane";
    // The prompt waits for the key: Space closes it, Esc goes back to it, others leave it.
    if (!this.prompt.open) this.closeMenu();
    this.keyboard = keyboard;
    this.cancelDividers();
    this.selection = null;
    this.prefix = true;
    this.help = new shortcutHelp.State();
  }
  /** Take the logical prefix before shortcuts or terminal encoding lose its modifiers. */
  private async prefixKey(key: keyboard.Key): Promise<boolean> {
    if (!keys.same(key, keymap.prefixKey(this.prefs.prefix))) return false;
    if (
      this.editingName() ||
      this.typingPrefix(key) ||
      this.search_mode ||
      (this.hasMenu() &&
        !this.prefix &&
        !this.prompt.open &&
        !this.sidebar_focus &&
        !this.tab_menu &&
        !this.scope_menu &&
        !this.agent_launcher)
    )
      return false;
    this.repeat_until = 0;
    this.dirty = true;
    if (this.agent_launcher?.pinned) {
      this.agent_launcher.prefix = true;
    } else if (this.prefix) {
      this.prefix = false;
      if (key.codepoint < 32) key = keys.normalize(key);
      if (this.prompt.open) {
        const plain = viewerNative.encodeKey(null, key);
        if (plain.startsWith("\x1b")) await this.promptEffect(this.prompt.sequence(plain));
        else for (const byte of Buffer.from(plain)) await this.promptEffect(this.prompt.key(byte));
      } else {
        const handle = this.openingFocus() ? null : (this.focused()?.terminal.handle ?? null);
        this.typeFocused(Array.from(Buffer.from(viewerNative.encodeKey(handle, key))));
      }
    } else this.beginPrefix();
    return true;
  }
  /** Printable prefixes remain text in form fields, as they do when renaming. */
  private typingPrefix(key: keyboard.Key): boolean {
    return (
      !this.prompt.open &&
      key.codepoint >= 32 &&
      key.codepoint !== 127 &&
      !(key.codepoint >= 57344 && key.codepoint <= 63743) &&
      !key.mods.ctrl &&
      !key.mods.alt &&
      !key.mods.super &&
      this.textField() !== null
    );
  }
  /** Whether a full-screen view hides every pane, so nothing on them was seen. */
  coversPanes(): boolean {
    return this.moonlander !== null || this.onboarding !== null || (this.prefix && this.help_visible);
  }
  private openHelp(): void {
    this.beginPrefix();
    this.help_visible = true;
    this.help.configure(this.prefs.preset, this.prefs.prefix, this.prefs.keys);
  }
  private async helpResult(result: shortcutHelp.Result): Promise<void> {
    this.dirty = true;
    if (!result) return;
    switch (result.name) {
      case "close":
        this.closeMenu();
        break;
      case "action":
        if (this.model().count > 0 || !needsPane(result.action)) {
          this.closeMenu();
          await this.invoke(result.action);
        }
        break;
      case "save":
      case "prefix":
        try {
          const saved =
            result.name === "prefix"
              ? preferences.updatePrefix(this.prefs, result.prefix)
              : preferences.updateKeys(this.prefs, result.config);
          this.prefs.prefix = saved.prefix;
          this.prefs.keys = saved.keys;
          this.help.configure(this.prefs.preset, this.prefs.prefix, this.prefs.keys);
          this.help.accept(saved.keys);
          if (
            !this.remote_links &&
            (await ghosttyIntegration.refresh({
              preset: this.prefs.preset,
              prefix: this.prefs.prefix,
              bindings: this.prefs.bindings(),
            }))
          )
            this.help.error = i18n.t`Saved. Reload Ghostty to update its menu shortcuts.`;
        } catch (error) {
          this.help.error = (error as Error).message;
        }
        break;
    }
  }
  private async helpKey(key: keyboard.Key): Promise<boolean> {
    if (!this.prefix || !this.help_visible || !this.help.owns(key)) return false;
    await this.helpResult(this.help.event(key));
    return true;
  }
  private openMoonlander(): void {
    const setup = this.corgi_setup;
    this.corgi_setup = null;
    this.closeMenu();
    this.corgi_setup = setup;
    this.moonlander = new moonlanderTerminal.State(this.width, this.height, () => {
      this.dirty = true;
      this.wake?.();
    });
    this.dirty = true;
  }
  closeMoonlander(): void {
    if (!this.moonlander) return;
    this.queueEffect({ write_terminal: this.moonlander.close() });
    this.moonlander = null;
    this.ui_mouse_down = false;
    this.dirty = true;
  }
  graphicsReply(sequence: string): void {
    this.moonlander?.reply(sequence, this.width, this.height);
  }
  closeMenu(): void {
    this.rename_pending = null;
    this.startup_card = null;
    this.archive_dialog = null;
    this.closeMoonlander();
    this.leaveSidebar();
    this.worktree_card.clear();
    this.resource_card.release();
    this.git_card.release();
    this.help_visible = false;
    this.link_tooltip.cancel();
    this.agent_picker = null;
    this.closeLauncher();
    this.scope_menu = null;
    this.scope_preview_since = null;
    this.corgi_setup?.close();
    this.corgi_setup = null;
    this.launcher_hover_blocked = true;
    this.menu_hover = null;
    this.port_menu = null;
    this.tab_menu = null;
    this.menu_pending = null;
    this.agent_selection_menu = null;
    this.menu_highlight = null;
    this.prefix = false;
    this.resize_mode = false;
    if (this.prompt.open) this.prompt.hide();
    this.dirty = true;
  }
  private pageMenu(next: boolean): void {
    const view = this.menu();
    if (!view) return;
    this.menu_highlight = null;
    this.menu_page = next ? (view.page + 1) % view.pages : (view.page + view.pages - 1) % view.pages;
    this.dirty = true;
  }
  /** Names a new workspace in the centered dialog; renames one on its
   * sidebar row, in the dialog only when no sidebar can show the row. */
  private beginWorkspace(id: number | null): void {
    if (id !== null && this.beginInlineRename(this.workspaceRef(id))) return;
    this.dismissName();
    let initial = "";
    if (id !== null) {
      const index = this.runtime.workspaces.index(id);
      if (index === null) return;
      initial = this.runtime.workspaces.items[index].name;
    }
    this.name_dialog =
      id === null
        ? this.folderDialog(this.workspaceStart(this.machine), null)
        : Dialog.init({ workspace_name: id }, initial);
    this.prepareName();
  }
  /** Opens the folder browser on workspace `id`'s folder, to move it. */
  private beginChangeFolder(id: number): void {
    const ws = this.runtime.workspaces.items.find(w => w.id === id);
    if (!ws) return;
    this.dismissName();
    this.name_dialog = this.folderDialog(ws.cwd, { workspace: id, name: ws.name });
    this.prepareName();
    this.fitNameDialog();
  }
  /** The folder browser at `cwd`, on the shown machine's folders. A new
   * workspace may go on another machine instead. */
  private folderDialog(cwd: string, moving: newWorkspace.Moving | null): newWorkspace.Dialog {
    const files = new newWorkspace.Reader(newWorkspace.place(this.machine)),
      dialog = new newWorkspace.Dialog(newWorkspace.Browser.init(cwd, files), moving, {
        machine: this.machine,
        machines: moving === null ? this.machines : [],
        adds: this.machine_adds,
        start: machine => this.workspaceStart(machine),
      });
    dialog.changed = () => {
      this.dirty = true;
      this.wake();
    };
    return dialog;
  }
  /** Where the New workspace dialog browses `machine` from: the folder the
   * last workspace it made there went in, else that of the workspace shown
   * there. Without one, a remote machine starts at its home, not the
   * viewer's folder. */
  private workspaceStart(machine: Machine): string {
    if (machine.new_workspace_folder !== null) return machine.new_workspace_folder;
    if (machine === this.machine) return machine.remote && !this.current().id ? "~" : this.currentCwd();
    const ws = machine.navigation.current(machine.runtime.workspaces);
    return ws.id ? ws.cwd : machine.remote ? "~" : this.start_folder;
  }
  /** Adds a workspace, and shows it unless the user has gone elsewhere. */
  private newWorkspace(name: string, cwd: string): void {
    const here = this.here();
    this.later(async lane => {
      const id = (await this.execute({ "workspace.create": { name, cwd } }, lane)).workspace;
      if (here()) this.switchWorkspace(id);
    });
  }
  /** Shows the workspace for a folder, adding one when none has it. */
  private openFolder(cwd: string): void {
    if (!isAbsolute(cwd)) throw Error("InvalidDirectory");
    const current = this.current(),
      found = current.cwd === cwd ? current : this.runtime.workspaces.items.find(w => w.cwd === cwd);
    if (found) this.switchWorkspace(found.id);
    else this.newWorkspace("", cwd);
  }
  private beginRename(): void {
    if (this.model().count === 0) return;
    const tab = this.selectedTab();
    this.dismissName();
    this.name_dialog = Dialog.init({ rename: tab.id }, tab.title);
    this.prepareName();
  }
  private prepareName(): void {
    this.search_mode = false;
    this.copy_mode = false;
    this.closeMenu();
    this.cancelDividers();
    this.selection = null;
    this.dirty = true;
  }
  /** Keys stay on the name while the screen is too small to draw the folder field. */
  private fitNameDialog(): void {
    const d = this.name_dialog;
    if (d instanceof newWorkspace.Dialog) d.fit(this.width, this.height);
  }
  dismissName(): void {
    // A host typed in its list of machines isn't probed any longer.
    if (this.name_dialog instanceof newWorkspace.Dialog && this.name_dialog.choosing) this.name_dialog.closeMachines();
    this.name_dialog = null;
  }
  /** How long the viewer waits between frames: a display frame while a
   * sidebar row glides to another group, 30 ms while overlays, row or
   * workspace fades or drag scrolling run, and otherwise the corgi's own pace. */
  frameDelay(): number {
    const now = milliTimestamp();
    const launch = this.launcherModel(),
      moving = launch?.managing && (!this.corgi_setup || this.corgi_setup.managing()) && launch.manager.moving();
    if (this.file_panes.autoscrolling()) return filePane.autoscroll_ms;
    if (
      this.sidebar_rows.moving(now) ||
      moving ||
      this.scope_menu?.transition.active ||
      this.corgi_setup?.sidebarTransitionActive()
    )
      return 16;
    const smooth =
      this.overlayOpen() ||
      this.signin_exit ||
      this.sidebar_rows.fading(now) ||
      this.workspace_rows.fading(now) ||
      this.agent_drag?.scrolling() ||
      this.workspace_drag?.scrolling() ||
      this.input_state.tab_drag?.dragging;
    return smooth ? 30 : corgiAnimation.frameDelay();
  }
  private renamePane(id: number, name: string): void {
    this.command({ "pane.rename": { target: id, name } });
  }
  /** Closes the name dialog, saving its name first when `save`. The dialog
   * stays up until the daemon takes the name; a refusal marks it failed, or
   * says so once the dialog is gone. */
  private finishName(save: boolean): void {
    this.dirty = true;
    const dialog = this.name_dialog;
    // Escape drops an agent's name kept from a failed rename, as on its row.
    if (!save && dialog && "agent" in dialog.target) this.remembered_names.delete(dialog.target.agent);
    const close = () => {
      if (this.name_dialog !== dialog) return;
      this.dismissName();
      this.message = "";
    };
    if (!save || !dialog || "agent_command" in dialog.target) return close();
    if (dialog.saving) return;
    const target = dialog.target,
      fresh = dialog instanceof newWorkspace.Dialog ? dialog : null,
      // A new workspace goes on the machine its dialog chose.
      machine = fresh?.machine ?? this.machine,
      name = dialog.name(),
      here = this.here();
    if ("workspace_name" in target && !name) {
      dialog.failed = true;
      return;
    }
    const agent =
      "agent" in target ? this.pane(target.agent)?.agent : "fork" in target ? this.pane(target.fork)?.agent : undefined;
    // An emptied agent name keeps the one it has.
    if ("agent" in target && name.length === 0) return close();
    const refused = (message: string | null) => {
      dialog.saving = false;
      if (message === null && this.name_dialog === dialog) dialog.failed = true;
      else {
        close();
        this.notice(message ?? " Could not save the name");
      }
    };
    dialog.saving = true;
    machine.tasks.start(async lane => {
      let pane: number | null = null;
      try {
        // The folder is checked, and made, on the machine the workspace is on.
        const cwd = fresh ? await fresh.confirm() : this.currentCwd();
        // Escape while the folder was checked cancels.
        if (cwd === null || this.name_dialog !== dialog) {
          dialog.saving = false;
          this.dirty = true;
          return;
        }
        if ("pane" in target) await this.edit({ "pane.rename": { target: target.pane, name } }, lane);
        else if ("workspace_name" in target) {
          if (target.workspace_name === null) {
            const id = (await this.execute({ "workspace.create": { name, cwd } }, lane)).workspace;
            // Only a workspace made is remembered; a cancel leaves no trace.
            machine.new_workspace_folder = cwd;
            dialog.saving = false;
            if (here()) {
              if (machine === this.machine) this.switchWorkspace(id);
              else this.onMachine(machine, { workspace: id });
            }
            return close();
          }
          await this.edit(
            { "workspace.edit": { target: target.workspace_name, name, ...(fresh ? { cwd } : {}) } },
            lane,
          );
        } else if ("rename" in target) await this.edit({ "tab.rename": { target: target.rename, name } }, lane);
        else if ("agent" in target) {
          const failure = await this.applyName(viewerRef.pane(this.machine.id, target.agent), name, lane);
          if (this.name_dialog !== dialog) return;
          if (failure !== null) {
            this.remembered_names.set(target.agent, name);
            return refused(" " + failure);
          }
          this.remembered_names.delete(target.agent);
        } else if ("shell" in target) {
          if (!(await this.configureShell(name, lane))) return refused(null);
        } else if ("fork" in target)
          // An emptied name keeps the one the copy takes over.
          pane = (await this.execute({ "agent.fork": { target: target.fork, name: name || null } }, lane)).pane;
      } catch (error) {
        dialog.saving = false;
        if (lost(error)) throw error;
        const reason = (error as Error).message;
        if ("workspace_name" in target && target.workspace_name === null)
          return this.notice(i18n.t` Could not create workspace`);
        if ("agent" in target) return refused(agentMessage(reason, i18n.t` Could not rename this agent`, agent));
        if ("fork" in target) return refused(agentMessage(reason, i18n.t` Could not fork this agent`, agent));
        return refused(null);
      }
      dialog.saving = false;
      close();
      if (pane !== null && here())
        try {
          this.focusPane(pane);
        } catch {}
    });
  }
  /** Renames a sidebar row's agent or workspace as the centered dialog does:
   * null once the name took, else what to tell the user. */
  private async applyName(target: RenameTarget, name: string, lane?: tasks.Lane): Promise<string | null> {
    const owner = this.rowOf(target);
    if (!owner) return i18n.t`No daemon connection`;
    const { machine, id } = owner;
    const agent = viewerRef.isPane(target) ? machine.runtime.pane(id)?.agent : undefined;
    if (viewerRef.isWorkspace(target)) {
      try {
        await this.edit({ "workspace.edit": { target: id, name } }, lane, machine);
        return null;
      } catch (error) {
        if (errors.unreachable(error)) return i18n.t`No daemon connection`;
        return errors.is(error, "NoWorkspace") ? i18n.t`No such workspace` : i18n.t`Could not rename this workspace`;
      }
    }
    try {
      await this.edit({ "agent.rename": { target: id, name } }, lane, machine);
      return null;
    } catch (error) {
      if (errors.unreachable(error)) return i18n.t`No daemon connection`;
      return agentMessage((error as Error).message, i18n.t` Could not rename this agent`, agent).trim();
    }
  }
  /** Opens the field on `target`'s row, in place of its name. A folded
   * sidebar shows its workspaces drawer for a workspace, which goes away with
   * the field. False when no sidebar can show the row. */
  private beginInlineRename(target: RenameTarget): boolean {
    if (viewerRef.isWorkspace(target) && this.compactSidebar()) return false;
    const owner = this.rowOf(target);
    if (!owner || owner.machine !== this.machine) return false;
    const id = owner.id;
    this.dismissName();
    this.closeInlineRename();
    this.prepareName();
    let drawer = false;
    let text: string, fallback: string;
    if (viewerRef.isWorkspace(target)) {
      const index = this.runtime.workspaces.index(id);
      if (index === null) return false;
      if (!this.sidebar_open) {
        this.enterSidebar("workspaces");
        drawer = this.sidebar_focus?.drawer === "workspaces";
        if (drawer) this.sidebar_focus!.cursor = { workspace: target };
      }
      this.revealWorkspace(this.workspaceIds().indexOf(target));
      const ws = this.runtime.workspaces.items[index];
      text = ws.name;
      fallback = basename(ws.cwd) || "/";
    } else {
      const p = this.pane(id);
      const entries = this.sidebarEntries();
      const index = agentNavigation.indexOf(entries, target);
      if (!p || index === null) return false;
      this.revealEntry(entries, index);
      text = this.renameText(p);
      fallback = providerName(p.agent);
    }
    if (this.sidebarView(this.sidebarEntries()).fieldRect(target, this.workspaceRows()) === null) {
      if (drawer) this.leaveSidebar();
      return false;
    }
    const open = InlineRename.open(target, text, fallback);
    open.drawer = drawer;
    this.inline_rename = open;
    this.dirty = true;
    return true;
  }
  /** Puts the field away without saving, and the drawer it opened with it. */
  private closeInlineRename(): void {
    const open = this.inline_rename;
    if (open === null) return;
    this.inline_rename = null;
    if (open.drawer) this.leaveSidebar();
    this.dirty = true;
  }
  /** A byte for the open field: Esc cancels, Return saves, the rest edits. */
  private async inlineKey(byte: number): Promise<void> {
    const open = this.inline_rename!;
    const before = open.field.raw();
    this.dirty = true;
    switch (open.field.key(byte)) {
      case "cancel":
        if (viewerRef.isPane(open.target)) this.remembered_names.delete(viewerRef.parts(open.target).id);
        this.closeInlineRename();
        break;
      case "save":
        this.later(lane => this.saveInlineRename(open, lane));
        break;
      default:
        this.inlineEdited(open, before);
    }
  }
  /** After input to the field: a changed text ends the last notice, and a
   * refused insert says why. */
  private inlineEdited(open: InlineRename, before: string): void {
    if (open.field.raw() !== before) open.edited();
    if (open.field.overflow) open.message = i18n.t`Names fit in 80 characters`;
    this.dirty = true;
  }
  /** Return in the field: the name is applied as the centered dialog applies
   * it. A failure keeps the field with its text and says why; an agent's
   * name is then kept for the next try. */
  private async saveInlineRename(open: InlineRename, lane?: tasks.Lane): Promise<void> {
    if (open.saving) return;
    const name = open.field.name();
    if (viewerRef.isPane(open.target) && name.length === 0) return this.closeInlineRename();
    // As in the dialog, a workspace keeps a name: an empty one is refused.
    if (name.length === 0) {
      open.message = i18n.t`Enter a workspace name.`;
      this.dirty = true;
      return;
    }
    open.saving = true;
    const failure = await this.applyName(open.target, name, lane);
    open.saving = false;
    if (this.inline_rename !== open) return;
    if (failure === null) {
      if (viewerRef.isPane(open.target)) this.remembered_names.delete(viewerRef.parts(open.target).id);
      this.closeInlineRename();
      return;
    }
    open.message = failure;
    open.field.overflow = false;
    if (viewerRef.isPane(open.target)) this.remembered_names.set(viewerRef.parts(open.target).id, name);
    this.dirty = true;
  }
  /** The text an agent's rename starts with: a name whose rename failed,
   * else the pane label, else the agent name, never the provider's. */
  private renameText(p: Pane): string {
    return this.remembered_names.get(p.id) ?? (p.label.length > 0 ? p.label : p.agent.name);
  }
  /** Whether the daemon says agent pane `id` takes a rename, as its menu
   * offers one. A full input box passes: the rename says so on Return. */
  private async renamable(id: number, lane: tasks.Lane): Promise<boolean> {
    try {
      await lane.call("session.command", { command: { "agent.rename": { target: id } } });
      return true;
    } catch (error) {
      return errors.is(error, "AgentBusy");
    }
  }
  /** Opens the field once the daemon allows it, while the user stays here. */
  private doubleClickAgent(id: number): void {
    const pending = {},
      here = this.here();
    this.rename_pending = pending;
    this.later(async lane => {
      const allowed = await this.renamable(id, lane);
      if (this.rename_pending !== pending || !here()) return;
      this.rename_pending = null;
      if (allowed && this.pane(id) !== null && this.beginInlineRename(viewerRef.pane(this.machine.id, id)))
        this.agent_drag = null;
    });
  }
  private async create(
    split: Axis | null,
    cwd: string,
    command: string | null,
    title: string,
    made?: () => void,
    lane?: tasks.Lane,
    /** Off when an opening shows the pane instead. */
    show = true,
  ): Promise<number> {
    const operation: CommandInput = split
      ? {
          "pane.split": {
            target: this.model().count > 0 ? this.nav().tab().focus : 0,
            direction: split === "horizontal" ? "right" : "down",
            cwd,
            command,
            title,
          },
        }
      : { "pane.create": { workspace: this.current().id, cwd, command, title } };
    const here = this.here(true);
    const id = (await this.execute(operation, lane, made)).pane;
    if (show && here()) this.showCreated(id);
    return id;
  }
  private showCreated(id: number): void {
    this.focusPane(id);
    this.nav().tab().zoom = false;
    this.dirty = true;
  }
  close(id: number): void {
    this.command({ "pane.close": { target: id } });
  }
  private undoClose(): void {
    if (this.current().closed_agents === 0) {
      this.notice(i18n.t` No closed agents to reopen in this workspace`);
      return;
    }
    const workspace = this.current().id;
    this.open(
      async lane => (await this.execute({ "pane.restore": { workspace } }, lane)).pane,
      pane => {
        this.showLaunched(pane);
        this.copy_mode = false;
      },
    );
  }
  /** Dormancy alone never creates a new selection. */
  private observeFocus(): void {
    const p = this.focused();
    const id = p?.id ?? null;
    if (id === this.selected_pane) return;
    this.selected_pane = id;
    this.wake_pending = p?.dormant ? id : null;
  }
  /** One automatic attempt per selection, including after a failed resume. */
  private wakeFocused(): Promise<void> | void {
    if (this.input_state.tab_drag) return;
    this.observeFocus();
    const pane = this.wake_pending,
      workspace = this.unarchive_pending;
    this.wake_pending = null;
    this.unarchive_pending = null;
    if (pane !== null && this.focused()?.id === pane && this.pane(pane)?.dormant)
      return this.paneLifecycle(pane, "wake");
    if (workspace !== null && this.current().id === workspace && this.current().archived)
      return this.workspaceLifecycle(workspace, "unarchive");
  }
  private async paneLifecycle(id: number, operation: "hibernate" | "wake"): Promise<void> {
    if (this.wake_pending === id) this.wake_pending = null;
    try {
      await this.edit(
        operation === "hibernate" ? { "pane.hibernate": { targets: [id] } } : { "pane.wake": { target: id } },
      );
    } catch (error) {
      this.notice(this.lifecycleError(error));
    }
  }
  private async workspaceLifecycle(id: number, operation: "archive" | "unarchive", confirmed = false): Promise<void> {
    if (operation === "archive" && !confirmed) {
      const workspace = this.runtime.workspaces.items.find(w => w.id === id);
      if (!workspace || workspace.archived) return;
      if (!this.runtime.workspaces.items.some(w => w.id !== id && !w.archived)) {
        this.notice(this.lifecycleError(Error("LastWorkspace")));
        return;
      }
      this.dismissName();
      this.prepareName();
      const dialog = new workspaceArchive.Dialog(id, workspace.name);
      this.archive_dialog = dialog;
      void call(this.connection, "workspace.archive.preview", { target: id, remote: this.remote_links })
        .then(reply => {
          if (this.archive_dialog !== dialog) return;
          dialog.preview = reply.preview;
          this.dirty = true;
        })
        .catch(() => {
          if (this.archive_dialog !== dialog) return;
          dialog.failed = true;
          this.dirty = true;
        });
      return;
    }
    try {
      await this.edit(
        operation === "archive" ? { "workspace.archive": { target: id } } : { "workspace.unarchive": { target: id } },
      );
    } catch (error) {
      this.notice(this.lifecycleError(error));
    }
  }
  private lifecycleError(error: unknown): string {
    switch (errors.name(error)) {
      case "LastWorkspace":
        return i18n.t` Keep at least one workspace active`;
      default:
        return i18n.t` Could not change pane or workspace state`;
    }
  }
  private attention(): void {
    for (const priority of ["needs_input", "finished"]) {
      let best: Pane | null = null;
      for (const p of this.runtime.panes)
        if (
          p.agent.attention === priority &&
          !this.archivedAway(this.runtime.workspaces.owner(p.id)?.id ?? 0) &&
          (best === null || p.agent.changed_at < best.agent.changed_at)
        )
          best = p;
      if (best) {
        this.focusPane(best.id);
        this.dirty = true;
        return;
      }
    }
    for (const priority of ["needs_input", "finished"])
      for (const session of this.runtime.sessions)
        if (session.attention === priority && !this.archivedAway(session.workspace)) {
          this.selectAgent(viewerRef.headless(this.machine.id, session.id));
          return;
        }
    this.notice(i18n.t` Nothing needs your attention`);
  }
  async perform(act: Action): Promise<void> {
    this.message = "";
    if (this.stillOpening(act)) return;
    switch (act.name) {
      case "dock":
        return this.commitDock();
      case "undo-layout":
        return this.restoreDock("undo");
      case "redo-layout":
        return this.restoreDock("redo");
      case "cancel-dock":
        return this.cancelDock();
      case "startup-waits":
        this.closeMenu();
        this.startup_card = new startupCard.State();
        this.startup_card.sync(this.runtime.startup_waits);
        this.dirty = true;
        break;
      case "startup-close":
        this.startup_card = null;
        this.dirty = true;
        break;
      case "startup-next":
      case "startup-prev":
        this.startup_card?.move(this.runtime.startup_waits, act.name === "startup-next" ? 1 : -1);
        this.dirty = true;
        break;
      case "startup-select":
        if (this.startup_card) this.startup_card.selected = String(act.value);
        this.dirty = true;
        break;
      case "startup-go": {
        const wait = this.runtime.startup_waits.find(w => w.id === act.value);
        if (wait) {
          this.closeMenu();
          this.focusPane(wait.pane);
        }
        break;
      }
      case "startup-kill": {
        const wait = this.runtime.startup_waits.find(w => w.id === act.value);
        if (wait && !wait.cancelled) {
          try {
            await this.rpc().call("startup.kill", { id: wait.id });
            wait.cancelled = true;
          } catch (error) {
            if (!errors.is(error, "NoProcess")) this.notice(i18n.t`Could not stop startup`);
          }
        }
        this.dirty = true;
        break;
      }
      case "connectivity":
        this.closeMenu();
        this.onConnectivity?.();
        break;
      case "machines":
        if (this.onMachines) this.onMachines();
        else this.notice(i18n.t`Add a machine with corgi machine add NAME`);
        break;
      case "worktrees": {
        this.openWorktreeCard(act.value, true);
        break;
      }
      case "worktree-close":
        this.closeWorktreeCard();
        break;
      case "resources": {
        const owner = this.resolveWorkspace(act.value);
        if (!owner) break;
        const id = act.value,
          card = this.resource_card;
        if (!this.prefs.resources.enabled) {
          this.notice(i18n.t` Resource readings are off: turn them on in Corgi setup → Resources`);
          break;
        }
        this.closeMenu();
        if (card.workspace !== id) Object.assign(card, { workspace: id, order: [], count: 0, sort: "cpu", anchor: 3 });
        card.pin();
        this.dirty = true;
        break;
      }
      case "resource-next":
      case "resource-prev":
      case "resource-sort":
      case "resource-tag":
      case "resource-tag-tree":
      case "resource-untag":
      case "resource-go":
      case "resource-signal":
      case "resource-close": {
        const card = this.resource_card;
        if (!card.pinned) break;
        this.dirty = true;
        switch (act.name) {
          case "resource-next":
          case "resource-prev":
            card.move(act.name === "resource-next" ? 1 : -1);
            break;
          case "resource-sort":
            card.step(act.value === "right");
            break;
          case "resource-tag":
            card.toggle();
            break;
          case "resource-tag-tree":
            card.tagTree(this.resourceProcesses());
            break;
          case "resource-untag":
            card.untag();
            break;
          case "resource-go": {
            const pane = this.selectedProcess()?.pane ?? null;
            const owner = card.workspace === null ? null : this.rowOf(card.workspace);
            if (pane === null || !owner?.machine.runtime.pane(pane)) {
              card.notice = i18n.t`It runs in a background session, outside any pane`;
              break;
            }
            this.closeMenu();
            if (owner.machine === this.machine) this.focusPane(pane);
            else this.onMachine(owner.machine, { pane });
            break;
          }
          case "resource-signal":
            if (act.value === "term" || act.value === "kill") await this.signalProcesses(act.value);
            break;
          case "resource-close":
            if (card.confirm) card.confirm = null;
            else {
              card.release();
              this.link_tooltip.cancel();
            }
            break;
        }
        break;
      }
      case "git-next":
      case "git-prev":
      case "git-go":
      case "git-close": {
        const card = this.git_card,
          ws = this.gitWorkspace();
        if (!card.pinned || !ws) break;
        this.dirty = true;
        if (act.name === "git-go") await this.reviewPush(ws, card.selected ?? 0);
        else if (act.name === "git-close") {
          card.release();
          this.link_tooltip.cancel();
        } else card.move(act.name === "git-next" ? 1 : -1, 1 + gitTooltip.shown(ws, this.height));
        break;
      }
      case "worktree-next":
      case "worktree-prev": {
        if (this.worktreeDetail() === null) break;
        this.worktree_card.pinned = true;
        const ws = this.resolveWorkspace(this.worktree_card.workspace)?.workspace;
        this.worktree_card.move(ws?.worktrees ?? null, act.name === "worktree-next" ? 1 : -1);
        this.dirty = true;
        break;
      }
      case "worktree-scroll": {
        const rect = this.worktreeRect();
        if (!rect || (act.value !== "up" && act.value !== "down")) break;
        this.worktree_card.pinned = true;
        const ws = this.resolveWorkspace(this.worktree_card.workspace)?.workspace;
        this.worktree_card.scroll(ws?.worktrees ?? null, rect, act.value === "down" ? 1 : -1);
        this.dirty = true;
        break;
      }
      case "worktree-select": {
        const ws = this.resolveWorkspace(this.worktree_card.workspace)?.workspace;
        if (worktrees.linked(ws?.worktrees ?? null).some(entry => entry.path === act.value))
          this.worktree_card.select(String(act.value));
        this.dirty = true;
        break;
      }
      case "worktree-enter": {
        const selection = this.browsingWorktree();
        if (selection) this.enterWorktreeAt(selection);
        break;
      }
      case "worktree-review": {
        const selection = this.browsingWorktree();
        if (selection && this.selectWorktreeOwner(selection.owner))
          this.reviewWorktree({
            workspace: this.resolveWorkspace(selection.owner)!.workspace.id,
            path: selection.path,
          });
        break;
      }
      case "worktree-refresh": {
        const owner = this.resolveWorkspace(this.worktreeDetail());
        if (!owner) break;
        owner.machine.tasks.start(async lane => {
          try {
            await lane.call("worktree.brief", { workspace: owner.workspace.id });
          } catch (error) {
            if (lost(error)) throw error;
            this.notice(i18n.t` Worktree briefs: the runtime did not accept the refresh`);
          }
        });
        break;
      }
      case "worktree-remove":
      case "worktree-confirm": {
        // Each press or key repeat comes here; the hold decides when it's
        // done. A locked worktree's waits for Enter, which confirms the one held.
        if (this.worktreeDetail() === null) break;
        const card = this.worktree_card,
          confirming = act.name === "worktree-confirm",
          owner = card.workspace!,
          resolved = this.resolveWorkspace(owner),
          ws = resolved?.workspace,
          entries = card.entries(ws?.worktrees ?? null),
          index = confirming ? entries.findIndex(e => e.path === card.removal.target?.path) : card.index(entries),
          checkout = entries[index];
        if (!resolved || !ws || !checkout) break;
        card.pending_enter = null;
        const selection = { workspace: ws.id, path: checkout.path },
          machine = resolved.machine,
          panes = this.worktreePanes(selection, machine);
        card.select(checkout.path);
        this.dirty = true;
        const target = confirming ? card.removal.target! : worktreeRemoval.target(ws.id, checkout, index, panes.length);
        const now = milliTimestamp();
        if (confirming && card.removal.phase === "confirm" && checkout.locked !== target.locked) {
          card.removal.settle(now, removalReason("WorktreeLockChanged"));
          break;
        }
        if (!(confirming ? card.removal.confirm(now) : card.removal.press(now, target, card.removalEffect()))) break;
        const removal = card.removal,
          held = removal.target,
          pending = {
            owner,
            runtime: machine.runtime,
            next: (entries[index + 1] ?? entries[index - 1])?.path ?? null,
          };
        this.removals.set(removal, pending);
        // Replies settle this removal only; a later hold has its own target.
        const ours = () => removal.target === held;
        machine.tasks.start(async lane => {
          try {
            for (const id of panes) await this.edit({ "pane.close": { target: id } }, lane);
          } catch (error) {
            if (lost(error)) throw error;
            if (ours()) removal.settle(milliTimestamp(), i18n.t`its agents didn't close`);
            return;
          }
          // The daemon deletes the files in the background and reports on them.
          try {
            const confirmed = target.locked === null ? {} : { locked: target.locked };
            const reply = await lane.call("worktree.remove", { ...selection, ...confirmed });
            if (!ours()) return;
            removal.job = Number(reply.removal) || 0;
            // A daemon that removes before it answers sends no removal to follow.
            if (!removal.job) {
              removal.settle(milliTimestamp(), null);
              if (card.removal === removal && card.selected === selection.path) card.select(pending.next);
            }
          } catch (error) {
            if (lost(error)) throw error;
            if (ours()) removal.settle(milliTimestamp(), removalReason(errors.name(error)));
          }
          this.dirty = true;
        });
        break;
      }
      case "cancel-retry": {
        const p = this.focused();
        if (!p) break;
        try {
          await call(this.connection, "retry.cancel", { pane: p.id });
        } catch {}
        this.dirty = true;
        break;
      }
      case "worktree-stop": {
        const t = this.worktree_card.removal.target;
        this.worktree_card.removal.cancel(milliTimestamp());
        this.dirty = true;
        const owner = this.resolveWorkspace(this.worktree_card.workspace);
        if (this.worktree_card.removal.phase !== "removing" || !t || !owner) break;
        owner.machine.tasks.start(async lane => {
          try {
            await lane.call("worktree.stop", { workspace: t.workspace });
          } catch (error) {
            if (lost(error)) throw error;
          }
          this.dirty = true;
        });
        break;
      }
      case "worktree-agent": {
        const row = this.sidebarEntries()[Number(act.value)];
        if (!row) break;
        const target = row.target;
        if (!sidebar.isAgent(target) && "asleep" in target && row.worktree) {
          // Entering brings the ghost's agents back asleep; the clicked one wakes.
          this.enterWorktreeAt({ owner: row.worktree.workspace, path: row.worktree.path }, () => {
            const p = this.runtime.panes.find(
              p => p.agent.provider === target.provider && p.agent.session === target.asleep,
            );
            if (p) this.selectAgent(viewerRef.pane(this.machine.id, p.id));
          });
        } else if (sidebar.isHeading(target) && "worktree" in target) {
          // A ghost's header keeps its group; one in the list folds it.
          const selection = { workspace: target.workspace, path: target.worktree };
          if (row.worktree?.ghost) this.enterWorktreeAt({ owner: selection.workspace, path: selection.path });
          else this.toggleWorktree(selection);
        } else if (sidebar.isAgent(target)) {
          this.closeMenu();
          this.selectAgent(target);
        }
        break;
      }
      case "onboard":
        return this.openOnboarding("welcome");
      case "workspace-next":
      case "workspace-prev":
        return this.navigateWorkspace(act.name === "workspace-next");
      case "last-workspace": {
        const id = this.navigation.lastWorkspace(this.runtime.workspaces);
        if (id !== null) this.switchWorkspace(id);
        else this.notice(i18n.t` No previous workspace`);
        break;
      }
      case "last-tab": {
        const pane = this.navigation.lastTab(this.runtime.workspaces);
        if (pane !== null) {
          this.focusPane(pane);
          this.copy_mode = false;
        } else this.notice(i18n.t` No previous tab in this workspace`);
        break;
      }
      case "new":
        this.openLauncher(true);
        this.copy_mode = false;
        break;
      case "compact-sidebar":
        this.setCompact(!this.compactSidebar());
        break;
      case "sidebar":
        this.sidebar_open = !this.sidebar_open;
        this.selection = null;
        this.cancelDividers();
        this.dirty = true;
        break;
      case "review":
        if (this.current().id) this.toggleReview();
        break;
      case "prompt":
        this.togglePrompt();
        break;
      case "mute":
        this.muted = !this.muted;
        this.notice(this.muted ? i18n.t` Dings muted; attention markers remain on` : i18n.t` Dings enabled`);
        break;
      case "undo-close":
        return this.undoClose();
      case "hibernate":
      case "wake": {
        const p = this.focused();
        if (p) {
          const operation = act.name;
          this.later(async () => this.paneLifecycle(p.id, operation));
        }
        break;
      }
      case "archive-cancel":
        if (!this.archive_dialog?.pending) this.archive_dialog = null;
        this.dirty = true;
        return;
      case "archive-next":
      case "archive-prev":
        if (this.archive_dialog && !this.archive_dialog.pending) {
          this.pointer = null;
          this.archive_dialog.move(act.name === "archive-next");
          this.archive_dialog.view(this.width, this.height, this.area()).revealSelection();
        }
        this.dirty = true;
        return;
      case "archive-jump": {
        const dialog = this.archive_dialog;
        const agent = dialog?.preview?.agents[Number(act.value)];
        if (!dialog || dialog.pending || !agent) return;
        const target = agent.target;
        if ("pane" in target && !this.pane(target.pane)) return;
        if ("headless" in target && !this.listedSessions().some(s => s.id === target.headless)) return;
        this.archive_dialog = null;
        this.selectAgent(
          "pane" in agent.target
            ? viewerRef.pane(this.machine.id, agent.target.pane)
            : viewerRef.headless(this.machine.id, agent.target.headless),
        );
        this.dirty = true;
        return;
      }
      case "archive-toggle":
        this.pointer = null;
        if (this.archive_dialog)
          this.archive_dialog.selected = this.archive_dialog.selected === "cancel" ? "confirm" : "cancel";
        this.dirty = true;
        return;
      case "archive-scroll":
        if (this.archive_dialog) {
          this.archive_dialog.offset += act.value === "left" ? -3 : 3;
          this.archive_dialog.view(this.width, this.height, this.area());
        }
        this.dirty = true;
        return;
      case "archive-confirm": {
        const dialog = this.archive_dialog;
        if (!dialog?.preview || dialog.pending) return;
        dialog.pending = true;
        this.later(async () => {
          await this.workspaceLifecycle(dialog.workspace, "archive", true);
          if (this.archive_dialog === dialog) this.archive_dialog = null;
          this.dirty = true;
        });
        return;
      }
      case "archive-workspace":
        return this.workspaceLifecycle(this.current().id, "archive");
      case "toggle-archived-workspaces": {
        const archived = this.archivedWorkspaces();
        if (!archived.length) return;
        this.archived_expanded = !this.archived_expanded;
        const focus = this.sidebar_focus;
        if (
          !this.archived_expanded &&
          focus &&
          "workspace" in focus.cursor &&
          archived.some(ws => "workspace" in focus.cursor && this.workspaceRef(ws.id) === focus.cursor.workspace)
        )
          focus.cursor = { archived: true };
        this.workspace_drag = null;
        this.workspace_offset = this.sidebarView([]).workspace_offset;
        this.dirty = true;
        return;
      }
      case "unarchive-workspace": {
        const workspace = this.current().id;
        this.later(async () => this.workspaceLifecycle(workspace, "unarchive"));
        return;
      }
      case "attention":
        return this.attention();
      case "rename-tab":
        this.beginRename();
        break;
      case "new-workspace":
        this.beginWorkspace(null);
        break;
      case "edit-workspace":
        if (this.current().id) this.openCurrentWorkspaceMenu();
        break;
      case "close-workspace":
        if (this.current().id) this.closeWorkspace(this.current().id, true);
        break;
      case "choose-workspace":
        this.chooseIn("workspaces");
        break;
      case "goto-workspace": {
        const number = Number(act.value);
        const ids = this.workspaceIds().filter(id => !this.machineHeader(id));
        if (number >= 1 && number <= ids.length) this.selectRow(ids[number - 1]);
        break;
      }
      case "open":
        return this.openFolder(String(act.value ?? ""));
      case "open-url":
        this.openRequested(String(act.value ?? ""));
        break;
      case "new-agent":
        this.openLauncher(true);
        break;
      case "star-agent":
      case "star-session": {
        const id = Number(act.value),
          target = act.name === "star-session" ? { headless: id } : { pane: id },
          ref =
            act.name === "star-session" ? viewerRef.headless(this.machine.id, id) : viewerRef.pane(this.machine.id, id),
          owner = this.agentWorkspace(ref),
          ws = this.resolveWorkspace(owner)?.workspace;
        if (!ws) break;
        if ("pane" in target && !this.pane(id)?.agent.provider) break;
        const starred = !ws.pinned_agents.some(t => agentOrder.equal(t, target));
        await this.edit({ "agent.pin": { workspace: ws.id, target, pinned: starred } });
        const mode = this.agentListMode();
        if (starred && mode.sort === "activity") {
          if (sidebar.hasSections(mode)) this.folded_sections.delete("starred");
          this.top_columns.unfreeze();
          this.sidebar_rows.discard();
          const entries = this.sidebarEntries(),
            index = agentNavigation.indexOf(entries, ref);
          if (index !== null) this.revealEntry(entries, index);
        }
        break;
      }
      case "find-agent":
        this.openAgentPicker();
        break;
      case "choose-agent":
        this.chooseIn("agents");
        break;
      case "agent-select-toggle":
      case "agent-select-range":
      case "agent-select-all":
      case "agent-select-clear":
      case "agent-select-up":
      case "agent-select-down":
      case "agent-select-menu":
        return this.selectAgents(act);
      case "next-agent":
        this.navigateAgent(true);
        break;
      case "prev-agent":
        this.navigateAgent(false);
        break;
      case "last-agent":
        this.navigateAgent(null);
        break;
      case "resize-mode":
        this.resize_mode = true;
        this.menu_page = 0;
        this.menu_highlight = null;
        break;
      case "next-pane":
        this.cyclePane(true);
        break;
      case "prev-pane":
        this.cyclePane(false);
        break;
      case "copy-mode":
        // A file's pane selects with the mouse; its terminal holds nothing to copy.
        if (this.focused()?.view) break;
        this.copy_mode = true;
        this.flushPendingCopy();
        this.clearPicked();
        break;
      case "copy":
        this.copyText(String(act.value ?? ""));
        break;
      case "copy-link": {
        // A shown card confirms the copy itself; a shortcut has dismissed it.
        const card = this.linkCard(),
          link = card?.link ?? this.pointedLink();
        if (!link) break;
        const text = linkTooltip.filePath(link.uri) ?? link.uri;
        if (!card) this.copyText(text);
        else {
          this.copyQuietly(text);
          this.link_tooltip.copied_until = milliTimestamp() + 1000;
        }
        break;
      }
      case "open-image": {
        const path = this.pointedImage();
        if (path)
          this.queueEffect(this.machine.remote ? { open_image: path, machine: this.machine.id } : { open_image: path });
        break;
      }
      case "open-file": {
        const open = this.pointedOpen();
        if (open?.kind === "image")
          this.queueEffect(
            this.machine.remote ? { open_image: open.path, machine: this.machine.id } : { open_image: open.path },
          );
        else if (open?.kind === "file") this.queueEffect({ open_file: open.path, machine: this.machine.id });
        break;
      }
      case "download-file": {
        const path = this.pointedDownload();
        if (path) this.queueEffect({ download_file: path, machine: this.machine.id });
        break;
      }
      case "link-next":
      case "link-prev": {
        // The first arrow comes in from the card's edge, down at the top and up
        // at the bottom, or moves from the row the pointer is on.
        const card = this.linkCard(),
          rect = card && this.linkCardRect(card),
          pointer = this.pointer;
        if (!card || !rect || !pointer) break;
        const rows = linkTooltip.rows(card),
          down = act.name === "link-next",
          current = card.selected ?? linkTooltip.buttonAt(rect, card, pointer.x, pointer.y),
          from = current ? rows.indexOf(current) : down ? -1 : rows.length,
          at = Math.max(0, Math.min(rows.length - 1, from + (down ? 1 : -1)));
        this.link_tooltip.chosen = { button: rows[at], x: pointer.x, y: pointer.y };
        this.dirty = true;
        break;
      }
      case "link-go": {
        const card = this.linkCard(),
          selected = card?.selected;
        if (selected === "copy") await this.perform({ name: "copy-link" });
        else if (selected === "open")
          await this.perform({ name: card?.open?.kind === "file" ? "open-file" : "open-image" });
        else if (selected === "download") await this.perform({ name: "download-file" });
        break;
      }
      case "link-close":
        this.link_tooltip.cancel();
        this.dirty = true;
        break;
      case "paste":
        if (this.clipboard !== null) {
          // A pane still opening takes no pastes.
          const p = this.openingFocus() ? null : this.focused();
          if (p) {
            if (!p.terminal.pasteStart()) {
              this.pasteRefused();
              break;
            }
            // One send, which fits whole or not at all, and a paste that always ends.
            try {
              const text = this.clipboard;
              this.sendInput(p.terminal, p.terminal.bracketedPaste() ? `\x1b[200~${text}\x1b[201~` : text);
            } finally {
              p.terminal.pasteEnd();
            }
          }
        }
        break;
      case "setup":
        this.openSetup();
        break;
      case "moonlander":
        this.openMoonlander();
        break;
      case "keybindings":
        this.openHelp();
        this.help.customizing = true;
        break;
      case "help":
        this.openHelp();
        break;
      case "detach":
        this.input_state.attached = false;
        break;
      case "split":
      case "zoom":
      case "close":
      case "close-tab":
        if (this.model().count === 0) throw Error("NoPane");
        if (act.name === "split") {
          const axis = act.value === "down" ? "vertical" : "horizontal",
            cwd = this.currentCwd();
          this.open(lane => this.create(axis, cwd, null, "", undefined, lane, false));
        } else if (act.name === "zoom") this.nav().tab().zoom = !this.nav().tab().zoom;
        else if (act.name === "close") this.close(this.nav().tab().focus);
        else this.command({ "tab.close": { target: this.selectedTab().id } });
        break;
      case "focus":
        await this.moveFocus(act.value as Direction);
        break;
      case "rename":
      case "resize":
      case "swap":
      case "move-tab":
      case "break":
      case "next":
      case "prev":
      case "tab":
      case "join": {
        if (this.model().count === 0) throw Error("NoPane");
        const intent = this.navigation.command(this.runtime.workspaces, act, this.area());
        const focus = intent.focus;
        if (intent.edit) {
          // Focus follows an edit once the daemon has made it.
          const edit = intent.edit,
            here = this.here();
          this.later(async lane => {
            await this.edit(edit, lane);
            if (focus === null || !here()) return;
            this.focusPane(focus);
            this.copy_mode = false;
          });
        } else if (focus !== null) {
          this.focusPane(focus);
          this.copy_mode = false;
        }
        break;
      }
      default:
        // viewer.sync execs the new binary before anything reaches here.
        break;
    }
    this.dirty = true;
  }
  private scroll(delta: number): void {
    const p = this.focused();
    if (p) {
      p.terminal.scrollViewport({ delta });
      this.click_series = null;
      this.clearPicked();
      this.dropGesture();
      this.dirty = true;
    }
  }
  /** Freezes the pane and asks the daemon for the `unit` at a cell; the
   * release copies it. Each press of a series starts a fresh gesture, as
   * the last one ended at its release. */
  private startGesture(pane: number, term: Terminal, rect: Rect, unit: PickUnit, x: number, y: number): void {
    this.dropGesture();
    term.clearSelection();
    term.holding_selection = true;
    const at = { x, y };
    // A third press picks the line in place of the word.
    if (unit === "line") this.pending_copy = null;
    const g: Gesture = {
      pane,
      unit,
      at: milliTimestamp(),
      anchor: at,
      to: at,
      w: rect.w,
      h: rect.h,
      result: null,
      pending: Promise.resolve(),
      asking: false,
    };
    this.gesture = g;
    this.pickGesture(g, term);
  }
  /** Asks the daemon for the gesture's range from its anchor to `to` and
   * shows the answer, or asks again when the drag moved on meanwhile. */
  private pickGesture(g: Gesture, term: Terminal): void {
    const to = g.to;
    const dragged = to.x !== g.anchor.x || to.y !== g.anchor.y;
    g.asking = true;
    g.pending = term
      .pick(g.unit, g.anchor.x, g.anchor.y, dragged ? to : null)
      .then(result => {
        g.asking = false;
        g.result = result;
        // A sync may have closed the pane, and its terminal, since the ask.
        if (this.gesture !== g || this.pane(g.pane)?.terminal !== term) return;
        if (g.to !== to) return this.pickGesture(g, term);
        const m = result?.match;
        if (m) term.select(m.x, m.y, m.end_x, m.end_y);
        // Highlighted only while the held frame shows the picked text.
        if (!m || !term.shows(result!.shown)) {
          term.clearSelection();
          term.holding_selection = true;
        }
        this.dirty = true;
      })
      .catch(() => {
        // Nothing awaits this before the release; a throw must not end the viewer.
        g.asking = false;
        if (this.gesture === g) this.dropGesture();
      });
  }
  /** Extends a gesture to the cell its drag reached, clamped to its pane. */
  private dragGesture(g: Gesture, x: number, y: number): void {
    const term = this.pane(g.pane)?.terminal;
    const rect = this.layoutView()
      .placements(this.area())
      .find(place => place.id === g.pane)?.rect;
    if (!term || !rect) return;
    const to = { x: clamp(x - rect.x, 0, sat(rect.w, 1)), y: clamp(y - rect.y, 0, sat(rect.h, 1)) };
    if (to.x === g.to.x && to.y === g.to.y) return;
    g.to = to;
    // A drag crosses cells faster than the daemon answers; the ask out
    // asks again for wherever the drag got to.
    if (!g.asking) this.pickGesture(g, term);
  }
  /** Ends a gesture without copying, as when its release never comes. */
  private dropGesture(): void {
    const g = this.gesture;
    if (!g) return;
    this.gesture = null;
    this.pane(g.pane)?.terminal.clearSelection();
    this.dirty = true;
  }
  /** Copies a gesture's pick once its answer is in, when the frozen pane
   * still shows the answer's text, and keeps it highlighted. */
  private async finishGesture(g: Gesture): Promise<void> {
    // A drag may still ask again while this waits.
    let pending: Promise<void>;
    do {
      pending = g.pending;
      await pending;
    } while (pending !== g.pending);
    if (this.gesture !== g) return;
    this.gesture = null;
    this.dirty = true;
    const term = this.pane(g.pane)?.terminal;
    if (!term) return;
    term.holding_selection = false;
    const result = g.result;
    if (!result?.match || result.copy.trim() === "") return term.clearSelection();
    term.pin(result.match, result.shown);
    if (!term.pinnedMatches()) return term.clearSelection();
    this.picked = { pane: g.pane, w: g.w, h: g.h };
    // A dragged word ended its click series, so no third press can follow.
    const due = g.at + double_click_ms;
    const dragged = g.to.x !== g.anchor.x || g.to.y !== g.anchor.y;
    if (g.unit === "word" && !dragged && milliTimestamp() < due) this.pending_copy = { text: result.copy, due };
    else this.copyText(result.copy);
  }
  /** Copies a double-click's word now, as when something other than a
   * third press follows it. */
  private flushPendingCopy(): void {
    const copy = this.pending_copy;
    this.pending_copy = null;
    if (copy) this.copyText(copy.text);
  }
  /** Whether screen cell `x`, `y` shows a pending open's link in its pane. */
  private pressesLink(open: PendingOpen, x: number, y: number): boolean {
    const rect = this.layoutView()
      .placements(this.area())
      .find(place => place.id === open.pane)?.rect;
    const term = this.pane(open.pane)?.terminal;
    if (!rect || !term || !rect.contains(x, y)) return false;
    return term
      .hyperlinks()
      .some(
        link => link.uri === open.url && link.row === y - rect.y && link.start <= x - rect.x && x - rect.x < link.end,
      );
  }
  private clearPicked(): void {
    const picked = this.picked;
    if (!picked) return;
    this.picked = null;
    const term = this.pane(picked.pane)?.terminal;
    // A drag may have replaced the pick's selection since.
    if (term && term.pinned !== null) term.clearSelection();
    this.dirty = true;
  }
  /** Drops a pick's highlight once its text went, or its pane closed, lost
   * focus or changed size, and a gesture whose pane lost focus before its
   * release came. */
  sweepPickState(): void {
    if (this.gesture && this.focused()?.id !== this.gesture.pane) this.dropGesture();
    const picked = this.picked;
    if (!picked) return;
    const term = this.pane(picked.pane)?.terminal;
    const rect = this.layoutView()
      .placements(this.area())
      .find(place => place.id === picked.pane)?.rect;
    const kept =
      term !== undefined &&
      term.pinned !== null &&
      this.focused()?.id === picked.pane &&
      rect?.w === picked.w &&
      rect?.h === picked.h;
    if (!kept) this.clearPicked();
  }
  /** Counts a pane press toward the click series and returns its count, or 0
   * for a press that doesn't count. */
  private countClick(
    prior: ClickSeries | null,
    pane: number,
    rect: Rect,
    term: Terminal,
    button: number,
    x: number,
    y: number,
  ): number {
    // Shift may extend a series; Alt (8) and Ctrl (16) don't count, and the
    // press already ended the series.
    if (this.copy_mode || (button & 0xfb) !== 0) return 0;
    const now = milliTimestamp();
    const top = term.offset ?? term.bottom;
    const same =
      continuesSeries(prior, button, x, y, now) &&
      prior.pane === pane &&
      prior.top === top &&
      prior.w === rect.w &&
      prior.h === rect.h;
    const count = same ? Math.min(prior.count + 1, 3) : 1;
    this.click_series = { pane, x, y, top, w: rect.w, h: rect.h, count, at: now };
    return count;
  }
  /** Input for a pane; `typed` is input being routed, which goes nowhere
   * when it came while the machine dropped it. */
  private sendInput(term: Terminal, bytes: string | Uint8Array | number[], typed = true): void {
    // Nothing reads a dormant pane's input.
    if (this.pane(term.id)?.dormant || (typed && this.dropping_input)) return;
    // A file's pane takes its keys here; its process hears only what it must do.
    const file = this.filePane(term.id);
    if (file) {
      // A paste is no keys.
      if (term.pasting()) return;
      const asked = file.hosted.key(bytes, file.rows);
      if (asked !== filePane.quit_request) this.rememberFilePane(term.id);
      if (asked) term.send(asked);
      const copied = file.hosted.takeCopy();
      if (copied) this.copyText(copied);
      this.dirty = true;
      return;
    }
    this.marked_unread.delete(term.id);
    if (bytes.length > 0) {
      this.flushPendingCopy();
      this.clearPicked();
      this.dropGesture();
    }
    if (!this.copy_mode && bytes.length > 0 && !term.atBottom()) {
      term.scrollViewport("bottom");
      term.clearSelection();
      this.selection = null;
      this.dirty = true;
    }
    term.send(bytes);
  }
  /** Re-encodes a host SGR report for the app in `rect`, in the protocol it
   * chose. Points outside `rect` reach the app only while a button is held. */
  private sendMouse(term: Terminal, rect: Rect, button: number, x: number, y: number, release: boolean): void {
    // A press, its drag and its release go, or are dropped, together.
    const held = release || isDrag(button);
    if (!release && isButton(button)) this.press_dropped = this.dropping_input;
    if (held ? this.press_dropped : this.dropping_input) return;
    const file = this.filePane(term.id);
    if (file) {
      if (!isHover(button)) this.rememberFilePane(term.id);
      const copied = file.hosted.mouse(button, x - rect.x, y - rect.y, release, rect.h, rect.w, milliTimestamp());
      const asked = file.hosted.takeRequest();
      if (asked) {
        if (asked === filePane.quit_request) this.input_state.pane_press = null;
        term.send(asked);
      }
      if (copied) this.copyText(copied);
      this.dirty = true;
      return;
    }
    const report = viewerNative.encodeMouse(term.handle, button, x - rect.x, y - rect.y, release);
    // Only a hover, with no button held (extra buttons set bit 128), may give
    // way to the next: a drag's every point stays, as do presses and the wheel.
    if (!release && isHover(button) && (button & 128) === 0) term.move(report, button);
    else term.send(report);
  }
  /** Reads the files this machine's panes name. A pane's process hears
   * that this viewer draws its file, and stops drawing it. */
  private syncFilePanes(): void {
    this.file_panes.sync(this.runtime.panes, this.filesOn(this.machine).files, id =>
      this.pane(id)?.terminal.send(filePane.quiet_request),
    );
  }
  private tickFilePanes(): void {
    for (const [id, hosted] of this.file_panes.entries()) {
      if (!hosted.dragging) continue;
      const rect = this.layoutView()
        .placements(this.area())
        .find(p => p.id === id)?.rect;
      if (!rect || this.input_state.pane_press !== id) hosted.cancelDrag();
      else if (hosted.tick(rect.h, rect.w, milliTimestamp())) this.dirty = true;
    }
  }
  /** The file shown in place of `pane`, and how tall the pane shows it. */
  private filePane(pane: number): { hosted: filePane.Hosted; rows: number } | null {
    if (!this.pane(pane)?.view) return null;
    this.syncFilePanes();
    const hosted = this.file_panes.get(pane),
      rect = this.layoutView()
        .placements(this.area())
        .find(place => place.id === pane)?.rect;
    return hosted ? { hosted, rows: rect?.h ?? 24 } : null;
  }
  private queueEffect(effect: Effect): void {
    this.effects.push(effect);
  }
  /** A link a pane's program on `machine` asked to open, through its BROWSER. */
  openRequested(url: string, machine = this.machine): void {
    if (!webLinks.openable(url)) throw Error("InvalidURL");
    this.openLink(url, machine);
  }
  /** Opens a pane file, a remote desktop file, or a URL on its machine. */
  private openLink(url: string, machine = this.machine, file: OpenFile | null = null): void {
    if (file?.desktop === "image")
      this.queueEffect(machine.remote ? { open_image: file.path, machine: machine.id } : { open_image: file.path });
    else if (file?.desktop === "file") this.queueEffect({ open_file: file.path, machine: machine.id });
    else if (file) void this.openFile(file.path, file.line, file.column, file.end_line);
    else this.queueEffect(machine.remote ? { open_url: url, machine: machine.id } : { open_url: url });
  }
  /** Whether a pending open's pane still has focus, on the machine shown. */
  private showsPane(open: PendingOpen): boolean {
    return this.machine === open.machine && this.focused()?.id === open.pane;
  }
  clearEffects(): void {
    this.effects = [];
  }
  private copyPane(p: Pane): void {
    this.copyText(p.terminal.selectedText());
  }
  /** Puts `text` on the host clipboard and keeps it for `paste`. */
  private copyText(text: string): void {
    this.copyQuietly(text);
    this.copy_feedback_until = milliTimestamp() + 2000;
  }
  /** `copyText` without the toast, for a caller that confirms it itself. */
  private copyQuietly(text: string): void {
    this.clipboard = text;
    this.queueEffect({ write_terminal: `\x1b]52;c;${Buffer.from(text).toString("base64")}\x07` });
    this.dirty = true;
  }
  /** The agent `New` repeats in the current workspace. */
  private groupFolded(id: number): boolean {
    return this.folded_groups.includes(id);
  }
  private showLaunched(pane: number): void {
    this.enterPane(pane);
    this.launched = pane;
    this.dirty = true;
  }
  private lastAgent(): Provider {
    return this.current().last_agent ?? this.runtime.last_agent;
  }
  /** Starts `provider`'s agent in `account`, "" its default. */
  private async launchAgent(provider: Provider | null, account = "", message = ""): Promise<void> {
    if (!this.current().id) return this.beginWorkspace(null);
    const workspace = this.current().id,
      row = Row.of(provider ?? this.lastAgent(), account);
    this.rememberLauncherRow(workspace, row);
    this.launchIn(
      async (dir, lane) => {
        try {
          // An older daemon refuses fields it doesn't know, so the default sends none.
          const created = await this.execute(
            { "agent.create": { workspace, cwd: dir, provider, ...(account ? { account } : {}) } },
            lane,
          );
          return created.pane;
        } catch (error) {
          if (lost(error)) throw error;
          const reason = (error as Error).message;
          this.notice(message ? i18n.t`${message} Couldn't start the agent: ${reason}` : reason);
          return null;
        }
      },
      pane => {
        this.showLaunched(pane);
        if (message) this.notice(message);
      },
    );
  }
  /** Starts what launcher row `row` names. A pane it opens has the keyboard
   * at once; this returns once it's asked for, not made. */
  private async launchRow(row: LauncherRow): Promise<void> {
    const launch = this.agent_launcher;
    if (launch) {
      if (launch.managing) return;
      launch.selected = row;
      const signing = launch.signsIn(row);
      if (signing) return this.signIn(signing);
      const profile = Row.profile(row),
        index = Row.custom(row),
        workspace = launch.workspace;
      if (profile || index !== null)
        return this.launchIn(
          async (dir, lane) => {
            const command: CommandInput = profile
              ? { "agent.profile.create": { workspace, cwd: dir, id: profile } }
              : { "agent.command.create": { workspace, cwd: dir, index: index! } };
            const created = await this.execute(command, lane);
            if (profile) this.rememberLauncherRow(workspace, row);
            return created.pane;
          },
          pane => this.showLaunched(pane),
        );
    }
    const agent = Row.launch(row);
    if (agent) return this.launchAgent(agent.provider, agent.account);
    // The workspace it was asked for, though a planned worktree may make it wait.
    const workspace = launch?.workspace ?? this.current().id;
    this.launchIn(
      async (dir, lane) =>
        (await this.execute({ "pane.create": { workspace, cwd: dir, command: null, title: "" } }, lane)).pane,
      pane => this.showCreated(pane),
    );
  }
  /** Opens a pane from the launcher, in the folder it's set to; `make` asks
   * the daemon for it there. The launcher closes and the pane takes the
   * keyboard at once. A worktree the launcher plans is added first, without
   * holding up input: the pane then takes the keyboard only if the launcher
   * is still open, and otherwise opens behind what the user went on to. */
  private launchIn(
    make: (dir: string, lane: tasks.Lane) => Promise<number | null>,
    shown: (pane: number) => void,
  ): void {
    const now = this.launcherDirNow();
    if (now !== null) {
      if (byteLength(now) > 4096) throw Error("NameTooLong");
      this.closeMenu();
      return this.open(lane => make(now, lane), shown);
    }
    const machine = this.machine,
      launch = this.agent_launcher;
    this.later(async lane => {
      const dir = await this.launcherDir();
      if (dir === null) return;
      if (byteLength(dir) > 4096) throw Error("NameTooLong");
      if (this.machine !== machine || this.agent_launcher !== launch) {
        await make(dir, lane);
        return;
      }
      this.closeMenu();
      this.open(next => make(dir, next), shown);
    });
  }
  /** The launcher's model, also used by settings' Manage agents section. */
  private launcherModel(): LauncherMenu | null {
    return this.agent_launcher ?? this.corgi_setup?.agents ?? null;
  }
  /** The agents saved on the shown machine's computer. */
  private launcherProfiles(): agentProfiles.Profile[] {
    return this.machine.profiles.list;
  }
  /** Asks the shown daemon for its saved agents: once it's shown,
   * and `again` as a launcher opens, for any saved there since. */
  private readProfiles(again: boolean): void {
    const machine = this.machine,
      profiles = machine.profiles;
    if (profiles.inventory_revision !== machine.runtime.account_inventory_revision) {
      profiles.inventory_revision = machine.runtime.account_inventory_revision;
      profiles.invalidate();
    }
    if (!profiles.reading && this.launch_previews.completed) {
      this.launch_previews.completed = false;
      if (this.usesLearnedModelNames()) profiles.read = false;
    }
    if (!profiles.due(again, milliTimestamp())) return;
    const launch = this.launcherModel(),
      generation = profiles.generation,
      workspace = launch?.workspace ?? this.current().id,
      cwd = launch?.cwd ?? this.launcherCwd();
    profiles.reading = true;
    profiles.read = true;
    this.later(async lane => {
      try {
        const reply = await lane.call("launcher.catalog", { workspace, cwd, preview: false });
        if (profiles.generation !== generation) return;
        profiles.list = agentProfiles.fromCatalog(reply.agents);
        profiles.data = launcherData.read(reply.data);
        profiles.loaded = reply.data !== undefined;
        this.dirty = true;
      } catch (error) {
        if (profiles.generation !== generation) return;
        // The launcher keeps the last list. A lost connection asks again
        // soon; a refusal waits for the next launcher.
        if (lost(error)) {
          profiles.read = false;
          profiles.retry_at = milliTimestamp() + 1000;
        } else profiles.read = true;
      } finally {
        profiles.reading = false;
      }
    });
  }
  /** Asks the daemon to find agents afresh, as Find agents does, and the
   * first time this viewer opens Manage agents. `models` reads the model
   * lists again once agents are found, as the Find agents button does, also
   * when it's pressed during a search already running. */
  private findAgents(models = false): void {
    const now = milliTimestamp();
    if (this.finding_agents) {
      this.finding_models ||= models;
      return;
    }
    if (now < this.finding_agents_until) return;
    this.finding_agents_until = now + 150;
    this.finding_models = models;
    const cache = this.model_cache;
    this.finding_agents = call(this.connection, "agent.discover", {
      provider: null,
      cwd: this.launcherModel()?.cwd ?? "",
    })
      .then(() => {
        if (this.finding_models) cache.expire();
      })
      .catch(() => {})
      .finally(() => {
        this.finding_agents = null;
        this.finding_models = false;
        this.dirty = true;
      });
    this.dirty = true;
  }
  /** Does what Manage agents asked for. */
  private async manageAction(action: agentManager.Action | null): Promise<void> {
    const launch = this.launcherModel();
    this.dirty = true;
    if (!launch || !action) return;
    const machine = this.machine;
    launch.pinned = true;
    try {
      switch (action.kind) {
        case "unlock":
          launch.manager.error = "";
          try {
            await call(this.connection, "account.unlock", {});
            delete machine.profiles.data.readonly;
            launch.data = machine.profiles.data;
            launch.manager.error = "";
            machine.profiles.invalidate();
            this.readProfiles(true);
          } catch (error) {
            launch.manager.fail(signin.problem(error));
          } finally {
            this.dirty = true;
          }
          return;
        case "find":
          this.findAgents(true);
          return;
        case "close":
          if (this.corgi_setup) return this.closeMenu();
          return this.dismissLauncher();
        case "back":
          if (this.corgi_setup) {
            this.corgi_setup.back();
            return;
          }
          launch.back();
          return;
        case "show":
          await this.setLauncherShown(action.agent, true);
          await this.setWorkspaceShown(agentManager.agentRow(action.agent), true);
          this.addedAgent(action.agent.label);
          return;
        case "show_command":
          await this.setCommandShown(action.index, true);
          await this.setWorkspaceShown(Row.ofCommand(action.index), true);
          this.addedAgent(launch.commands[action.index].label());
          return;
        case "here":
          return this.setWorkspaceShown(agentManager.agentRow(action.agent), action.shown);
        case "here_command":
          return this.setWorkspaceShown(Row.ofCommand(action.index), action.shown);
        case "configure":
          try {
            await this.execute({
              "agent.launcher.configure": {
                row: agentManager.agentRow(action.agent),
                name: action.name,
                model: action.options.model ?? "auto",
                effort: action.options.effort ?? "default",
                flags: action.options.flags,
                env: JSON.stringify(Object.fromEntries(action.options.env)),
              },
            });
            launch.profiles = this.launcherProfiles();
            launch.data = this.machine.profiles.data;
            launch.data_ready = this.machine.profiles.loaded;
            launch.manager.configured();
            if (action.agent.profile) return;
            if (!action.agent.account) launch.preview.names[action.agent.provider] = action.name;
            else
              for (const option of launch.preview.accounts)
                if (option.provider === action.agent.provider && option.account === action.agent.account)
                  option.name = action.name;
          } catch (error) {
            launch.manager.fail(signin.problem(error));
          }
          return;
        case "model":
          try {
            await this.execute({
              "agent.launcher.configure": {
                row: agentManager.agentRow(action.agent),
                model: action.model || "auto",
                effort: action.effort ?? "default",
              },
            });
            launch.profiles = this.launcherProfiles();
            launch.data = this.machine.profiles.data;
            launch.data_ready = this.machine.profiles.loaded;
          } catch (error) {
            launch.manager.fail(signin.problem(error));
          }
          return;
        case "models": {
          const entry = this.model_cache.get(action.agent.provider, action.agent.account, this.modelsCwd(launch));
          action.picker.received(entry.values, entry.failed, entry.pending);
          return;
        }
        case "clone":
          try {
            const source = agentManager.agentRow(action.agent),
              rows = launch.rows().filter(r => r !== "terminal"),
              saved = await this.execute({
                "agent.launcher.configure": {
                  row: source,
                  clone: true,
                  name: action.name,
                  model: action.options.model ?? "auto",
                  effort: action.options.effort ?? "default",
                  flags: action.options.flags,
                  env: JSON.stringify(Object.fromEntries(action.options.env)),
                },
              }),
              row = Row.parse(saved.text ?? "");
            if (!row) throw Error("InvalidAgent");
            const move = {
              workspace: launch.workspace,
              row,
              before: rows[rows.findIndex(r => r === source) + 1] ?? null,
              order: [...rows, row],
              shown: action.agent.shown && action.agent.here,
            };
            try {
              await this.execute({ "agent.launcher.move": move });
            } catch (error) {
              await this.execute({ "agent.launcher.remove": { row } });
              throw error;
            }
            launch.profiles = this.launcherProfiles();
            launch.data = this.machine.profiles.data;
            launch.data_ready = this.machine.profiles.loaded;
            launch.workspace_order = launcherOrder.move(
              launcherOrder.arrange(move.order, launch.workspace_order),
              move.row,
              move.before,
            );
            launch.workspace_hidden = toggled(launch.workspace_hidden, move.row, !move.shown);
            launch.manager.configured();
            launch.manager.at = row;
            this.addedAgent(action.name);
          } catch (error) {
            launch.manager.fail(signin.problem(error));
          }
          return;
        case "move":
          try {
            const target = launch.manageModel().agents.find(a => agentManager.agentRow(a) === action.row);
            if (action.shown && target && !target.shown) await this.setLauncherShown(target, true);
            const command = Row.custom(action.row);
            if (action.shown && command !== null && launch.commands[command].hidden)
              await this.setCommandShown(command, true);
            await this.execute({
              "agent.launcher.move": {
                workspace: launch.workspace,
                row: action.row,
                before: action.before,
                order: action.order,
                shown: action.shown,
              },
            });
            launch.workspace_order = launcherOrder.move(
              launcherOrder.arrange(action.order, launch.workspace_order),
              action.row,
              action.before,
            );
            launch.workspace_hidden = toggled(launch.workspace_hidden, action.row, !action.shown);
            if (action.shown && Row.launch(action.row) && !launch.added.includes(action.row))
              launch.added = [...launch.added, action.row];
          } catch (error) {
            launch.manager.fail(signin.problem(error));
          }
          return;
        case "remove":
          if (action.agent.profile) {
            try {
              await this.execute({ "agent.launcher.remove": { row: agentManager.agentRow(action.agent) } });
              launch.profiles = this.launcherProfiles();
              launch.data = this.machine.profiles.data;
              launch.data_ready = this.machine.profiles.loaded;
              launch.manager.removed();
            } catch (error) {
              launch.manager.removed(signin.problem(error));
            }
            return;
          }
          if (action.agent.account) return this.removeAccount(action.agent, launch);
          try {
            await this.setLauncherShown(action.agent, false);
            launch.manager.removed(launch.manager.error || null);
          } catch (error) {
            launch.manager.removed(signin.problem(error));
          }
          return;
        case "remove_command":
          try {
            await this.deleteLauncherCommand(action.index);
            launch.manager.removed();
          } catch (error) {
            launch.manager.removed((error as Error).message);
          }
          return;
        case "add":
          return this.openSignin(host => this.remoteSignin(action.provider, "", true, host));
        case "restore":
          try {
            const { account: a } = await call(this.connection, "account.restore", {
              provider: action.provider,
              account: action.account,
            });
            this.readProfiles(true);
            // The daemon lists it on its next read; the list shows it now.
            for (const preview of new Set([launch.preview, this.launch_previews.preview]))
              if (!preview.accounts.some(o => o.provider === a.provider && o.account === a.dir))
                preview.accounts = [
                  ...preview.accounts,
                  {
                    provider: a.provider,
                    account: a.dir,
                    name: a.name,
                    managed: a.managed,
                    option: agentLauncher.option({ pending: true }),
                  },
                ];
            // `corgi account remove` leaves it hidden wherever it was.
            await this.showEverywhere({ provider: a.provider, account: a.dir });
            launch.workspace_hidden = launch.workspace_hidden.filter(r => r !== Row.of(a.provider, a.dir));
            this.addedAgent(`${adapter(a.provider).label} · ${a.name}`);
          } catch (error) {
            launch.manager.fail(signin.problem(error));
          }
          return;
        case "save":
          return await this.saveInlineCommand();
      }
    } finally {
      switch (action.kind) {
        case "unlock":
          break;
        case "configure":
        case "model":
        case "clone":
        case "remove":
        case "restore":
          machine.profiles.invalidate();
          launch.data_ready = false;
          break;
        default:
          machine.profiles.read = false;
      }
    }
  }
  /** Shows an account's row in the launcher and in every workspace that hid it. */
  private async showEverywhere(a: agentLauncher.Launch): Promise<void> {
    const row = Row.of(a.provider, a.account);
    if (this.runtime.account_hidden.includes(a.account)) await this.setLauncherShown(a, true);
    const workspaces = new Set([
      this.launcherModel()?.workspace ?? this.current().id,
      ...this.runtime.workspaces.items.filter(ws => ws.launcher_hidden.includes(row)).map(ws => ws.id),
    ]);
    for (const workspace of workspaces)
      await this.execute({ "agent.workspace_visibility": { workspace, row, shown: true } });
    const launch = this.launcherModel();
    if (launch && !launch.added.includes(row)) launch.added = [...launch.added, row];
  }
  /** The slow logout and folder deletion must not hold up input or drawing. */
  private removeAccount(a: agentManager.Agent, launch: LauncherMenu): void {
    const machine = this.machine,
      key = `${this.machines.indexOf(machine)}:${agentManager.agentKey(a.provider, a.account)}`,
      connection = machine.connection;
    if (this.account_removals.has(key)) return launch.manager.removed(i18n.t`This account is already being removed.`);
    const job: AccountRemoval = {
      machine,
      agent: a,
      launch,
      removal: launch.manager.removal,
      task: Promise.resolve(),
      result: null,
    };
    this.account_removals.set(key, job);
    job.task = (async () => {
      try {
        const { deleted } = await call(connection, "account.remove", { provider: a.provider, account: a.account });
        job.result = { deleted, error: null };
      } catch (error) {
        job.result = { deleted: false, error: signin.problem(error) };
      }
      this.dirty = true;
      this.wake();
    })();
  }
  /** Apply completed jobs on the viewer loop, without changing a newer hold. */
  private async finishAccountRemovals(): Promise<void> {
    for (const [key, job] of this.account_removals) {
      if (!job.result) continue;
      this.account_removals.delete(key);
      const { agent: a, result, launch } = job,
        current = this.launcherModel(),
        name = a.label;
      if (result.error === null) {
        const previews = new Set([
          launch.preview,
          ...(this.machine === job.machine ? [current?.preview, this.launch_previews.preview] : []),
        ]);
        for (const preview of previews)
          if (preview)
            preview.accounts = preview.accounts.filter(o => !(o.provider === a.provider && o.account === a.account));
        job.machine.profiles.read = false;
      }
      if (current === launch && launch.manager.removal === job.removal) launch.manager.removed(result.error);
      if (this.machine === job.machine) {
        const reason = result.error;
        if (reason !== null) this.notice(i18n.t` Couldn't remove ${name}: ${reason}`);
        else
          this.notice(
            result.deleted ? i18n.t` Deleted ${name} and its folder` : i18n.t` Removed ${name}; kept its folder`,
          );
      }
      this.dirty = true;
    }
  }
  /** Signs in to a signed-out account's row instead of starting its agent. */
  private signIn(a: agentLauncher.AccountOption): void {
    this.openSignin(host => this.remoteSignin(a.provider, a.account, false, host));
  }
  /** Where the sign-in shows: the whole screen, as nothing else takes input
   * while it's open. */
  private signinRect(): Rect {
    return new Rect(0, 0, this.width, this.height);
  }
  /** Draws the sign-in over everything else. */
  private drawSignin(w: Writer, pointer: render.Pointer | null): linkTooltip.Link | null {
    const s = this.signin!,
      r = this.signinRect();
    if (r.w !== s.cols || r.h !== s.rows) s.resize(r.w, r.h);
    const held = this.signin_frame;
    if (s.adding && s.working && held?.width === r.w && held.height === r.h) {
      w.write(held.ansi);
      if (r.h >= 10 && r.w >= 30) {
        const message = ellipsis(s.working, r.w - 4);
        w.write(
          `\x1b[${r.h - 2};3H` +
            new palette.Style({ fg: "muted", bg: "bg" }).sgr() +
            message +
            " ".repeat(r.w - 4 - displayWidth(message)) +
            "\x1b[0m",
        );
      }
      return null;
    }
    const link = pointer && this.linkHoverIdle() ? this.linkAt(pointer.x, pointer.y) : null;
    const drawn = s.draw(r.x, r.y, link?.id ?? null);
    this.signin_frame = { ansi: drawn.frame, width: r.w, height: r.h };
    w.write(drawn.frame);
    if (drawn.cursor) w.write(`\x1b[${drawn.cursor.y + 1};${drawn.cursor.x + 1}H\x1b[?25h`);
    return link;
  }
  /** The pointer over the sign-in: its agent's when the agent asks for the
   * mouse, a selection in the agent's screen, or the frame's buttons. */
  private async signinMouse(button: number, x: number, y: number, release: boolean): Promise<void> {
    const s = this.signin!,
      r = this.signinRect(),
      body = s.body(),
      bx = x - r.x - body.x,
      by = y - r.y - body.y,
      child = s.typing ? s.child : null,
      inside = child !== null && bx >= 0 && by >= 0 && bx < body.cols && by < body.rows;
    this.dirty = true;
    if (release) this.ui_mouse_down = false;
    else if ((button & 0xe0) === 0) this.ui_mouse_down = true;
    if (inside && viewerNative.mouseEvents(child.handle))
      return s.send(viewerNative.encodeMouse(child.handle, button, bx, by, release));
    const drag = this.signin_drag;
    if (release) {
      // A dragged selection is copied, as a pane's is.
      if (drag?.moved && child) this.copyText(child.selectedText());
      this.signin_drag = null;
      return;
    }
    if ((button & 64) !== 0 || (button & 3) !== 0) return;
    if ((button & 32) !== 0) {
      if (drag && child) {
        drag.moved = true;
        child.select(drag.x, drag.y, clamp(bx, 0, body.cols - 1), clamp(by, 0, body.rows - 1));
      }
      return;
    }
    if (inside) {
      child.clearSelection();
      this.signin_drag = { x: bx, y: by, moved: false };
      return;
    }
    await s.click(x - r.x, y - r.y);
  }
  /** Shows an account's sign-in over the whole viewer, which takes no other
   * input meanwhile, its agent in the launcher's folder; once signed in, it
   * can start that agent as any launch does. */
  private remoteSignin(provider: Provider, account: string, adding: boolean, host: signin.Host): signinClient.Signin {
    const machine = this.machine;
    return new signinClient.Signin(() => machine.connection, adding, provider, account, host);
  }
  private openSignin(make: (host: signin.Host) => signin.Signin | signinClient.Signin): void {
    const machine = this.machine;
    const launcher = this.agent_launcher,
      setup = this.corgi_setup,
      launch = this.launcherModel(),
      cwd = launch?.cwd ?? this.launcherCwd(),
      // A viewer that quits mid-way takes a new account's folder with it.
      abandon = () => this.signin?.abandon(),
      s = make({
        changed: () => {
          this.dirty = true;
          this.wake();
        },
        done: (status, start, message) => {
          const frame = this.signin_frame;
          this.signin_frame = null;
          process.off("exit", abandon);
          this.signin = null;
          this.signin_drag = null;
          this.link_tooltip.cancel();
          this.link_press = null;
          this.agent_launcher = launcher;
          this.corgi_setup = setup;
          if (launch) launch.preview = this.launch_previews.current(launch.cwd, this.runtime.accounts);
          this.dirty = true;
          this.wake();
          if (message) this.notice(message);
          if (status === 0 && s.adding && s.account) {
            this.addedAgent(`${adapter(s.provider!).label} · ${s.name}`);
            if (
              this.prefs.corgi_intensity > 0 &&
              frame &&
              frame.width === this.width &&
              frame.height === this.height &&
              this.width >= 30 &&
              this.height >= 10
            ) {
              let terminal: NativeTerminal | null = null;
              try {
                terminal = new NativeTerminal(frame.width, frame.height);
                terminal.feed(
                  `\x1b]10;#${palette.colors.text.map(v => v.toString(16).padStart(2, "0")).join("")}\x1b\\` +
                    `\x1b]11;#${palette.colors.bg.map(v => v.toString(16).padStart(2, "0")).join("")}\x1b\\` +
                    frame.ansi,
                );
                this.signin_exit = new signinExit.State(
                  signinExit.capture(terminal.surface(0).surface),
                  milliTimestamp(),
                );
                this.added_feedback!.until += signinExit.duration_ms;
              } catch {
                // A missing snapshot still confirms the account and starts its agent.
              } finally {
                terminal?.destroy();
              }
            }
          }
          this.readProfiles(true);
          // A new login can bring other models.
          if (status === 0 && this.machine === machine) this.model_cache.expire();
          if (start && this.machine === machine) void this.launchAgent(s.provider, s.account, message);
        },
      });
    this.closeMenu();
    this.signin_frame = null;
    this.signin_exit = null;
    this.ui_mouse_down = false;
    s.cwd = cwd;
    this.signin = s;
    process.on("exit", abandon);
    const r = this.signinRect();
    void s.open(r.w, r.h);
    this.dirty = true;
  }
  /** Where the launcher starts what it launches. A new worktree named there
   * is added first; null when Git refused it, with the reason in its form. */
  /** The folder a launch runs in, when it's known now: null while the
   * launcher plans a worktree that must be added first. */
  private launcherDirNow(): string | null {
    const launch = this.agent_launcher;
    if (!launch) return this.launcherCwd();
    return launch.worktree.planned ? null : launch.cwd;
  }
  private async launcherDir(): Promise<string | null> {
    const now = this.launcherDirNow();
    if (now !== null) return now;
    const launch = this.agent_launcher!,
      c = launch.worktree,
      planned = c.planned!;
    if (c.adding) return null;
    const fields = { workspace: launch.workspace, path: planned.path, branch: planned.branch, base: planned.base };
    c.adding = true;
    this.dirty = true;
    try {
      await call(this.connection, "worktree.add", fields);
    } catch (error) {
      const reason = launcherWorktree.reason(errors.name(error), planned),
        branch = planned.branch;
      c.adding = false;
      if (this.agent_launcher === launch) {
        // The box opens in the form, on the name Git refused.
        this.openWorktrees();
        c.error = reason;
      } else this.notice(i18n.t` Couldn't add ${branch}: ${reason}`);
      this.dirty = true;
      return null;
    }
    c.adding = false;
    c.planned = null;
    launch.cwd = planned.path;
    return planned.path;
  }
  /** Opens the box of checkouts and the new-worktree form from the title's
   * button, and has the daemon list the branches From offers the first time. */
  private openWorktrees(): void {
    const launch = this.agent_launcher;
    if (!launch || launch.managing || !launch.place().worktree) return;
    launch.pinned = true;
    launch.resume_view.focused = false;
    launch.worktree.open(launch.worktrees, launch.cwd);
    if (launch.worktree.branches === null) void this.listBranches(launch);
    this.dirty = true;
  }
  /** A daemon that cannot list branches leaves From the default bases. */
  private async listBranches(launch: LauncherMenu): Promise<void> {
    const fields = { workspace: launch.workspace };
    let branches: launcherWorktree.Branch[];
    try {
      const reply = await call(this.connection, "git.branches", fields);
      branches = launcherWorktree.branchList(reply.branches);
    } catch {
      branches = launcherWorktree.bases(launch.worktrees, launch.cwd).map(b => ({ ...b, at: 0 }));
    }
    launch.worktree.branches = branches;
    this.dirty = true;
  }
  /** Moves the launcher to a checkout. */
  private chooseWorktree(index: number): void {
    const launch = this.agent_launcher;
    if (!launch) return;
    const c = launch.worktree,
      all = c.entries(launch.worktrees);
    this.dirty = true;
    if (index < 0 || index >= all.length) return;
    c.mode = "closed";
    c.planned = null;
    if (launcherWorktree.containing(launch.worktrees, launch.cwd) === all[index]) return;
    launch.cwd = all[index].path;
    launch.preview = this.launch_previews.current(launch.cwd, this.runtime.accounts);
    launch.resume_view.focused = false;
  }
  /** Switches to the chosen checkout, or plans the new worktree. */
  private confirmWorktree(): void {
    const launch = this.agent_launcher!;
    const c = launch.worktree,
      selected = c.selected(launch.worktrees);
    if (selected) return this.chooseWorktree(c.entries(launch.worktrees).indexOf(selected));
    if (c.creating(launch.worktrees)) c.accept(launch.worktrees, launch.cwd, launch.worktree_folder);
    this.dirty = true;
  }
  /** Keys while the launcher's box of checkouts and new-worktree form is
   * open. Escape closes the box from anywhere in it but From's branch list,
   * which it only dismisses. */
  private worktreeKey(byte: number): void {
    const launch = this.agent_launcher!;
    const c = launch.worktree;
    this.dirty = true;
    if (c.focus === "from") {
      switch (byte) {
        case 27:
          c.focus = "branch";
          return;
        case 13:
        case 9:
          c.takeFrom();
          return;
        case 14:
          c.movePick(1);
          return;
        case 16:
          c.movePick(-1);
          return;
        default:
          c.search(from => from.key(byte));
          return;
      }
    }
    switch (byte) {
      case 27:
        c.mode = "closed";
        return;
      case 13:
        this.confirmWorktree();
        return;
      case 9:
        if (c.creating(launch.worktrees)) c.focusFrom();
        else c.move(launch.worktrees, 1);
        return;
      case 14:
        c.move(launch.worktrees, 1);
        return;
      case 16:
        c.move(launch.worktrees, -1);
        return;
      default:
        // Branch names have no spaces; a typed one joins the words.
        c.edit(field => field.key(byte === 32 ? 45 : byte));
        return;
    }
  }
  /** Resolves the command Manage agents' form has, once typing pauses. */
  private async previewInlineCommand(immediate: boolean): Promise<void> {
    const launch = this.launcherModel();
    if (!launch || !launch.managing || launch.manager.page !== "command") return;
    const f = launch.manager.form,
      now = milliTimestamp();
    if (f.draft.text() !== f.editor.name()) {
      try {
        f.draft.set(f.editor.name());
      } catch {
        return;
      }
      f.draft_changed = now;
      f.request_id = (Math.floor(Math.random() * 0xffffffff) | 1) >>> 0;
      f.resolution_checked = 0;
      f.resolution = agentLauncher.resolution();
      f.save_requested = false;
      this.dirty = true;
    }
    if (f.draft.command.length === 0 || f.editor.overflow || !f.resolution.pending) return;
    if (!immediate && now - f.draft_changed < 350) return;
    if (now - f.resolution_checked < 100) return;
    f.resolution_checked = now;
    let response: any;
    try {
      response = await call(this.connection, "agent.command.preview", {
        workspace: launch.workspace,
        cwd: launch.cwd,
        request: f.request_id,
        command: f.draft.text(),
      });
    } catch {
      return;
    }
    f.resolution = agentLauncher.resolution(response.resolution);
    if (!f.resolution.pending && !f.name_customized && f.resolution.error_message.length === 0)
      f.name_editor = Dialog.init({ rename: 0 }, f.resolution.semantics.suggested_name);
    this.dirty = true;
  }
  private async deleteLauncherCommand(index: number): Promise<void> {
    await this.execute({ "agent.command": { index, command: "", resolve: false } });
    const launch = this.launcherModel();
    if (launch) launch.commands = this.runtime.agent_commands;
    this.dirty = true;
  }
  private async saveInlineCommand(): Promise<void> {
    const launch = this.launcherModel();
    if (!launch) return;
    const f = launch.manager.form,
      index = f.edit_index ?? launch.emptyCommand(),
      empty = f.editor.name().length === 0;
    if (index === null || f.editor.overflow || empty) {
      f.save_error = empty
        ? i18n.t`Enter a command.`
        : index === null
          ? i18n.t`All saved command slots are in use.`
          : i18n.t`Command too long`;
      f.save_requested = false;
      f.editor.failed = true;
      this.dirty = true;
      return;
    }
    await this.previewInlineCommand(true);
    if (f.resolution.pending) {
      f.save_requested = true;
      return;
    }
    f.save_requested = false;
    if (f.resolution.error_message.length > 0) {
      f.save_error = f.resolution.error_message;
      f.editor.failed = true;
      this.dirty = true;
      return;
    }
    f.save_error = "";
    const hidden = f.edit_index !== null ? launch.commands[f.edit_index].hidden : false;
    try {
      await this.execute({
        "agent.command": {
          index,
          command: f.resolution.command.text(),
          hidden,
          resolve: false,
          original: f.editor.name(),
          name: f.name_editor.name().length > 0 ? f.name_editor.name() : f.resolution.semantics.suggested_name,
          semantics: agentLauncher.returned(f.resolution.semantics),
        },
      });
    } catch {
      f.save_error = i18n.t`Could not resolve shorthand. Paste its underlying command.`;
      f.editor.failed = true;
      this.dirty = true;
      return;
    }
    launch.commands = this.runtime.agent_commands;
    if (f.edit_index === null) this.addedAgent(launch.commands[index].label());
    launch.manager.saved(index);
    this.dirty = true;
  }
  private async setCommandShown(index: number, shown: boolean): Promise<void> {
    const entry = this.runtime.agent_commands[index];
    await this.execute({
      "agent.command": {
        index,
        command: entry.text(),
        hidden: !shown,
        resolve: false,
        original: entry.original,
        name: entry.name,
        semantics: agentLauncher.returned(entry.semantics),
      },
    });
    const launch = this.launcherModel();
    if (launch) {
      launch.commands[index].hidden = !shown;
      launch.pinned = true;
    }
    this.dirty = true;
  }
  /** Toggles YOLO for a provider's or an account's row. */
  /** Flips `row`'s YOLO on screen at once and sends the value shown, so a
   * quick second press flips it back rather than repeat the first. The
   * launcher keeps showing it until the daemon has the last one. */
  private toggleLauncherYolo(row: LauncherRow): void {
    const launch = this.launcherModel();
    if (!launch || !launch.canToggleYolo(row)) return;
    const id = Row.profile(row),
      target = id ? null : Row.launch(row);
    const enabled = !launch.yoloOf(row),
      machine = this.machine,
      before = this.yolo_pending.get(row),
      // Presses on one row share a count, so the last reply ends the wait.
      pending = before?.machine === machine ? before : { machine, enabled, out: 0 };
    pending.enabled = enabled;
    pending.out++;
    this.yolo_pending.set(row, pending);
    showYolo(launch, row, enabled);
    if (target) {
      launch.selected = row;
      launch.pinned = true;
    }
    this.dirty = true;
    // An older daemon refuses fields it doesn't know, so the default sends none.
    const command: CommandInput = target
      ? { "agent.yolo": { provider: target.provider, enabled, ...(target.account ? { account: target.account } : {}) } }
      : { "agent.launcher.configure": { row, yolo: enabled } };
    this.later(async lane => {
      let sent = false;
      try {
        await this.execute(command, lane);
        sent = true;
        if (id) {
          for (const p of machine.profiles.list) if (p.id === id) p.yolo = enabled;
        } else {
          machine.profiles.data = launcherData.withYolo(machine.profiles.data, row, enabled);
          // A parent edit can also change the YOLO inherited by its presets.
          machine.profiles.invalidate();
        }
      } finally {
        if (this.yolo_pending.get(row) === pending && --pending.out === 0) {
          this.yolo_pending.delete(row);
          const shown = this.launcherModel();
          // Refused, the launcher shows what the daemon has again.
          if (shown && !sent && this.machine === machine) this.syncLauncherYolo(shown);
        }
        this.dirty = true;
      }
    });
  }
  /** The launcher's YOLO values as the daemon last said, with those still on
   * their way to it over them. */
  private syncLauncherYolo(launch: LauncherMenu): void {
    launch.yolo = { ...this.runtime.agent_yolo };
    launch.account_yolo = this.runtime.account_yolo;
    launch.profiles = this.launcherProfiles();
    launch.data = this.machine.profiles.data;
    launch.data_ready = this.machine.profiles.loaded;
    for (const [row, { machine, enabled }] of this.yolo_pending)
      if (machine === this.machine) showYolo(launch, row, enabled);
  }
  /** Shows or hides a provider's or an account's row in the picker. */
  private async setLauncherShown(target: agentLauncher.Launch, shown: boolean): Promise<void> {
    const { provider, account } = target,
      hidden = { ...this.runtime.agent_hidden },
      list = this.runtime.account_hidden,
      accounts = account ? toggled(list, account, !shown) : list;
    if (!account) hidden[provider] = !shown;
    // An older daemon lists no accounts and refuses the field, so the default sends none.
    await this.execute({ "agent.visibility": { hidden, ...(account ? { hidden_accounts: accounts } : {}) } });
    const launch = this.launcherModel();
    if (launch) {
      launch.hidden = hidden;
      launch.account_hidden = accounts;
      launch.pinned = true;
    }
    this.dirty = true;
  }
  /** Shows or hides a row in the launcher's workspace only. */
  private async setWorkspaceShown(row: LauncherRow, shown: boolean): Promise<void> {
    const launch = this.launcherModel();
    if (!launch) return;
    try {
      await this.execute({ "agent.workspace_visibility": { workspace: launch.workspace, row, shown } });
    } catch (error) {
      return launch.manager.fail(signin.problem(error));
    }
    launch.workspace_hidden = toggled(launch.workspace_hidden, row, !shown);
    if (shown && Row.launch(row) && !launch.added.includes(row)) launch.added = [...launch.added, row];
    this.dirty = true;
  }
  private rememberLauncherSelection(): void {
    const launch = this.agent_launcher;
    if (!launch) return;
    if (launch.managing) return;
    this.rememberLauncherRow(launch.workspace, launch.selected);
  }
  /** A terminal is a detour, so the launcher keeps the row from before it. */
  private rememberLauncherRow(id: number, row: LauncherRow): void {
    if (row === "terminal") return;
    this.launcher_selection = row;
    this.navigation.rememberLauncherRow(this.runtime.workspaces, id, row);
  }
  /** The row the launcher opens on in workspace `id`: the one last left
   * selected there, else its agent, else the last row or agent used anywhere. */
  private launcherSelection(id: number): LauncherRow {
    const row = this.navigation.launcherRow(this.runtime.workspaces, id);
    if (row !== null) return row;
    const i = this.runtime.workspaces.index(id);
    if (i === null) return Row.of(this.runtime.last_agent);
    const last = this.runtime.workspaces.items[i].last_agent;
    if (last) return Row.of(last);
    return this.launcher_selection ?? Row.of(this.runtime.last_agent);
  }
  private closeLauncher(): void {
    this.rememberLauncherSelection();
    this.agent_launcher = null;
  }
  /** Dismissing the first launcher leaves a shell to return to. */
  private dismissLauncher(): void {
    const launch = this.agent_launcher;
    if (this.runtime.panes.length !== 0 || this.runtime.workspaces.items.length !== 1) return this.closeMenu();
    if (launch) launch.pinned = true;
    const workspace = this.current().id,
      cwd = this.current().cwd,
      here = this.here();
    this.later(async lane => {
      try {
        const created = await this.execute({ "pane.create": { workspace, cwd, command: null, title: "" } }, lane);
        if (!here() || this.agent_launcher !== launch) return;
        this.closeMenu();
        this.focusPane(created.pane);
      } catch (error) {
        this.notice((error as Error).message);
      }
    });
  }
  /** The folder model lists are read for: the workspace's, as `launch` saw it. */
  private modelsCwd(launch: LauncherMenu | null = null): string {
    return launch?.workspace_cwd || this.current().cwd;
  }
  /** Where the launcher starts: the workspace's root, or the root of the
   * worktree the agent list puts the focused pane under. */
  private launcherCwd(): string {
    const ws = this.current(),
      p = this.focused();
    if (!p) return ws.cwd;
    const cwd = p.agent.provider !== null && p.agent.cwd.length > 0 ? p.agent.cwd : p.cwd;
    return worktreeAgents.listedWorktree(ws.worktrees ?? null, { pane: p.id }, cwd) ?? ws.cwd;
  }
  private openLauncher(pinned: boolean, cwd = this.launcherCwd()): void {
    // An agent needs a workspace to start in.
    if (!this.current().id) return this.beginWorkspace(null);
    this.closeMenu();
    if (byteLength(cwd) > 10 * 1024) return;
    const launch = this.makeLauncher(pinned, cwd);
    this.showHistory(launch);
    launch.normalize();
    this.agent_launcher = launch;
    this.readProfiles(true);
    this.cancelDividers();
    this.selection = null;
    this.dirty = true;
  }
  private makeLauncher(pinned: boolean, cwd = this.launcherCwd()): LauncherMenu {
    const launch = new LauncherMenu({
      workspace: this.current().id,
      cwd,
      selected: this.launcherSelection(this.current().id),
      last: this.lastAgent(),
      yolo: { ...this.runtime.agent_yolo },
      hidden: { ...this.runtime.agent_hidden },
      added: [...this.runtime.launcher_added],
      account_yolo: this.runtime.account_yolo,
      account_hidden: this.runtime.account_hidden,
      workspace_hidden: this.current().launcher_hidden,
      workspace_order: this.current().launcher_order,
      profiles: this.launcherProfiles(),
      data: this.machine.profiles.data,
      data_ready: this.machine.profiles.loaded,
      workspace_name: this.current().name,
      commands: this.runtime.agent_commands,
      accounts: this.runtime.accounts,
      pinned,
    });
    launch.preview = this.launch_previews.current(cwd, this.runtime.accounts);
    launch.workspace_cwd = byteLength(this.current().cwd) <= 10 * 1024 ? this.current().cwd : "";
    launch.worktrees = this.current().worktrees ?? null;
    launch.worktree_folder = this.prefs.worktree_folder;
    // A YOLO change still on its way shows in a launcher opened meanwhile.
    this.syncLauncherYolo(launch);
    return launch;
  }
  private async newAgentShortcut(): Promise<void> {
    const launch = this.agent_launcher;
    if (launch) {
      if (launch.pinned) {
        await this.launchRow(launch.selected);
        return;
      }
      launch.pinned = true;
      this.dirty = true;
      return;
    }
    this.sidebar_open = true;
    this.openLauncher(true);
  }
  private moveLauncher(next: boolean, wrap: boolean): void {
    const launch = this.agent_launcher;
    if (launch) {
      // Down from the last agent row goes into the conversations.
      if (next && !wrap && !launch.managing && launch.hasResume(this.height) && launch.selected === launch.lastRow()) {
        launch.resume_view.focused = true;
        launch.resume_view.home();
      } else launch.move(next, wrap);
      launch.pinned = true;
    }
    this.dirty = true;
  }
  private selectLauncher(row: LauncherRow): void {
    const launch = this.agent_launcher;
    if (launch) {
      launch.select(row);
      launch.pinned = true;
    }
    this.dirty = true;
  }
  private async trackLauncherUsage(row: LauncherRow): Promise<void> {
    const launch = this.agent_launcher;
    if (!launch || !launch.trackable(row)) return;
    launch.pinned = true;
    const fields = { workspace: launch.workspace, cwd: launch.cwd };
    this.later(async lane => {
      try {
        await lane.call("agent.track_usage", fields);
      } catch (error) {
        if (lost(error)) throw error;
        return;
      }
      launch.preview.pending = true;
      this.launch_previews.pending(fields.cwd);
      this.dirty = true;
    });
  }
  private pollLauncher(hover: boolean): Promise<void> | void {
    this.readElsewhere();
    this.searchMentions();
    this.updateLaunchPreview();
    if (this.launcherModel()) this.readProfiles(false);
    if (!this.launcherModel() && !hover) return;
    return this.pollOpenLauncher(hover);
  }
  /** Other machines connected now, whose own lists aren't stale. */
  private otherMachines(): Machine[] {
    return this.machines.filter(m => m !== this.machine && m.presence().online && !this.stale(m));
  }
  /** Other machines' conversations for the Resume list, and the ones their
   * panes run, once it shows more than the newest few: its scope decides
   * which it lists, as it does this machine's. Each machine's list is read
   * once a launcher, and gone with it. */
  private readElsewhere(): void {
    const launch = this.agent_launcher;
    if (!launch || !(launch.resume_view.expanded || launch.resume_view.searching)) return;
    const now = milliTimestamp(),
      others = this.otherMachines(),
      reads = launch.elsewhere_reads;
    const show = () => {
      launch.elsewhere = launcherResume.stableSort(
        [...reads.values()].flatMap(r => r.entries),
        (x, y) => x.updated_at > y.updated_at,
      );
      this.dirty = true;
    };
    // A machine gone offline takes its conversations along.
    let gone = false;
    for (const id of reads.keys())
      if (!others.some(m => m.id === id)) {
        reads.delete(id);
        gone = true;
      }
    if (gone) show();
    const open = others.flatMap(machine =>
      machine.runtime.panes.flatMap(p =>
        p.agent.provider && p.agent.session
          ? [{ provider: p.agent.provider, session: p.agent.session, pane: p.id, folder: p.cwd, machine: machine.id }]
          : [],
      ),
    );
    if (JSON.stringify(open) !== JSON.stringify(launch.open_elsewhere)) {
      launch.open_elsewhere = open;
      this.dirty = true;
    }
    for (const machine of others) {
      const read = reads.get(machine.id) ?? { at: 0, wait: 1000, reading: false, pending: true, entries: [] };
      reads.set(machine.id, read);
      // A daemon still reading its list the first time is asked again shortly;
      // one that fails, less and less often.
      if (read.reading || !read.pending || now - read.at < read.wait) continue;
      read.reading = true;
      void call(machine.connection, "agent.history", {})
        .then(
          reply => {
            read.pending = reply.history?.pending === true;
            read.wait = 1000;
            const entries = (reply.history?.entries ?? [])
              .filter((e: unknown) => Provider.parse((e as { provider?: unknown } | null)?.provider))
              .map(launcherResume.historyEntry);
            read.entries = launcherResume
              .merge(entries, this.known(machine))
              .map(e => ({ ...e, machine: { id: machine.id, name: machine.name } }));
            if (reads.get(machine.id) === read) show();
          },
          () => {
            read.wait = Math.min(read.wait * 2, 30_000);
          },
        )
        .finally(() => {
          read.reading = false;
          read.at = milliTimestamp();
        });
    }
  }
  /** The machines the Resume list searches conversations' text on: every one
   * connected, whatever the scope, which only decides what's listed. */
  private mentionMachines(view: launcherResume.View): Machine[] {
    return [this.machine, ...this.otherMachines()].filter(machine => !view.mentions.unable.has(machine.id));
  }
  /** Looks for the Resume search in what conversations said, once typing
   * pauses; matches arrive as the daemon finds them. A search no longer
   * wanted, as the launcher closes or the search empties, ends at once. */
  private searchMentions(): void {
    const launch = this.agent_launcher;
    if (!launch) return this.cancelMentions();
    const view = launch.resume_view,
      m = view.mentions,
      query = view.mentionQuery(),
      machines = this.mentionMachines(view),
      now = milliTimestamp();
    if (query !== m.typed) {
      m.typed = query;
      m.typed_at = now;
    }
    // A new search ends the last on the daemon; no search, as when the search
    // is left or too short, needs telling.
    if (!query) this.cancelMentions();
    if (m.unsupported !== !machines.length) {
      m.unsupported = !machines.length;
      this.dirty = true;
    }
    if (!machines.length) return;
    // The same search goes again only when a failed one's retry is due, or to
    // a machine that has connected since. One that left is asked nothing more.
    const same = query === m.query,
      joined = same && query ? machines.filter(machine => !m.targets.includes(machine.id)) : [],
      retry = same && !joined.length;
    if (same) {
      m.targets = m.targets.filter(id => machines.some(machine => machine.id === id));
      m.failed = m.failed.filter(id => m.targets.includes(id));
    }
    // A machine that failed and is away is waited for: its outage isn't the
    // search's failure, so its tries start over once it's back.
    if (retry && query && machines.some(machine => m.failed.includes(machine.id) && !machine.presence().online)) {
      if (view.deferMentions(now)) this.dirty = true;
      return;
    }
    // A machine that joins waits for the search that's out, whose answers a
    // newer one would leave behind.
    const due = joined.length
      ? !m.searching
      : retry
        ? query !== "" && m.retry_at > 0 && now >= m.retry_at
        : !query || now - m.typed_at >= mentions_pause_ms;
    if (!due) return;
    // A retry asks only the machines that failed, and a machine that joins is
    // asked with them; the rest have answered.
    const again = same && (joined.length > 0 || m.failed.length > 0),
      asked = again ? machines.filter(machine => joined.includes(machine) || m.failed.includes(machine.id)) : machines;
    // A machine back from an outage starts its tries over.
    const generation = view.searchMentions(query, joined.length > 0);
    m.targets = machines.map(machine => machine.id);
    this.dirty = true;
    if (!query) return;
    const out = { connections: asked.map(machine => machine.connection), view };
    // Machines the last search went to and this one doesn't, as when the
    // scope narrows, are told to stop.
    for (const connection of this.mentions_out?.connections ?? [])
      if (!out.connections.includes(connection))
        void call(connection, "conversation.grep.cancel", { key: mentions_key }).catch(() => {});
    this.mentions_out = out;
    const fields = {
      patterns: [query],
      fixed: true,
      case: "insensitive" as const,
      workspace: "*",
      max_age: 0,
      max_count: 1,
      // As many as the daemon's history lists; the list keeps those it has.
      limit: 1000,
      max_line: 160,
      key: mentions_key,
    };
    // Done once every machine answered; the ones that failed are tried again.
    let left = asked.length,
      cut = false,
      slow = true;
    const failed: number[] = [];
    const settle = () => {
      if (--left > 0) return;
      if (failed.length) view.failMentions(generation, milliTimestamp(), failed, cut, slow);
      else view.endMentions(generation, cut);
      if (this.mentions_out === out) this.mentions_out = null;
      this.dirty = true;
    };
    for (const machine of asked) {
      const connection = machine.connection,
        elsewhere = machine === this.machine ? undefined : machine.id;
      const add = (part: unknown) => {
        view.addMentions(generation, launcherResume.answerOf(part).mentions, elsewhere);
        this.dirty = true;
      };
      void (async () => {
        try {
          const reply = connection.streamed
            ? await connection.streamed("conversation.grep", { ...fields, stream: true }, add)
            : await connection.request("conversation.grep", fields);
          if ("err" in reply) throw errors.fromReply(reply);
          add(reply);
          cut ||= launcherResume.answerOf(reply).cut;
        } catch (error) {
          // XXX: Remove for next protocol bump. Daemons before conversation.grep
          // don't know it, so their conversations are searched by title alone.
          if (errors.is(error, "UnknownOperation")) {
            view.mentions.unable.add(machine.id);
            // Leaving it out isn't a new search for the rest.
            if (view.mentions.generation === generation)
              view.mentions.targets = view.mentions.targets.filter(id => id !== machine.id);
          }
          // A cancelled search gave way to a newer one, or to none. Anything
          // else, a reload, a lost connection or a stopped worker, is tried again.
          else if (!errors.is(error, "Cancelled")) {
            failed.push(machine.id);
            // Out of time, as on a history never indexed, isn't a failure to count.
            slow &&= errors.is(error, "SearchTimedOut");
          }
        }
        settle();
      })();
    }
  }
  /** Ends the Resume list's search of conversations' text, if one is out. */
  private cancelMentions(): void {
    const out = this.mentions_out;
    if (!out) return;
    this.mentions_out = null;
    // A launcher put aside, as while signing in, searches afresh when it's back.
    out.view.abandonMentions();
    this.dirty = true;
    // XXX: Remove for next protocol bump. A daemon without the op lets the search run out.
    for (const connection of out.connections)
      void call(connection, "conversation.grep.cancel", { key: mentions_key }).catch(() => {});
  }
  private async pollOpenLauncher(hover: boolean): Promise<void> {
    await this.previewInlineCommand(false);
    const model = this.launcherModel(),
      form = model?.managing ? model.manager.form : null;
    if (form && form.save_requested && !form.resolution.pending) await this.saveInlineCommand();
    const launch = this.launcherModel();
    if (!launch && !hover) return;
    const side = this.sidebarView([]);
    const hit = this.pointer ? side.hit(this.pointer.x, this.pointer.y).tag : "none";
    const on_button = hit === "agent_new" || hit === "agent_options";
    if (launch) {
      launch.hidden = { ...this.runtime.agent_hidden };
      launch.added = [...this.runtime.launcher_added];
      launch.account_hidden = this.runtime.account_hidden;
      const i = this.runtime.workspaces.index(launch.workspace);
      if (i !== null) {
        launch.workspace_hidden = this.runtime.workspaces.items[i].launcher_hidden;
        launch.workspace_order = this.runtime.workspaces.items[i].launcher_order;
      }
      this.syncLauncherYolo(launch);
      launch.commands = this.runtime.agent_commands;
      launch.accounts = this.runtime.accounts;
      if (launch.managing && (!this.corgi_setup || this.corgi_setup.managing())) {
        for (const agent of launch.manageModel().agents)
          if (agent.shown && launch.preview.installed[agent.provider])
            this.model_cache.get(agent.provider, agent.account, this.modelsCwd(launch));
        const picker = launch.manager.picker;
        if (picker) {
          const entry = this.model_cache.get(picker.agent.provider, picker.agent.account, this.modelsCwd(launch)),
            view = picker.view;
          if (view.values !== entry.values || view.pending !== entry.pending || view.failed !== entry.failed) {
            view.received(entry.values, entry.failed, entry.pending);
            this.dirty = true;
          }
        }
      }
      launch.normalize();
      if (this.corgi_setup) return;
      if (launch.workspace !== this.current().id || (side.width === 0 && !launch.pinned)) {
        this.closeLauncher();
        return;
      }
      const inside =
        this.pointer !== null && launch.bounds(this.width, this.height, side).contains(this.pointer.x, this.pointer.y);
      if (!launch.pinned && !on_button && !inside) {
        this.closeMenu();
        return;
      }
      launch.last = this.lastAgent();
    } else if (hover) {
      this.openLauncher(false);
    }
  }
  private usesLearnedModelNames(): boolean {
    const { list, data } = this.machine.profiles;
    return (
      list.some(p => p.options.model && adapter(p.provider).modelName) ||
      data.accounts.some(account => {
        const launch = Row.launch(account.row);
        return account.options.model && launch && adapter(launch.provider).modelName;
      })
    );
  }
  updateLaunchPreview(): void {
    const cwd = this.launcherModel()?.cwd ?? this.launcherCwd();
    if (!this.launch_previews.poll(this.current().id, cwd)) return;
    this.prompt_stale = true;
    if (!this.launch_previews.history.pending) {
      const enter = this.worktree_card.pending_enter;
      this.worktree_card.pending_enter = null;
      enter?.();
    }
    const launch = this.launcherModel();
    if (launch) {
      launch.preview = this.launch_previews.current(launch.cwd, this.runtime.accounts);
      // An open launcher keeps its list, unless it had none yet.
      if (launch.history.entries.length === 0 && this.launch_previews.history.entries.length > 0)
        this.showHistory(launch);
      launch.normalize();
      this.revealResume();
    }
    this.dirty = true;
  }
  /** Give the launcher the conversations as they are now, with this
   * Corgi's names and times for the ones it ran. */
  private showHistory(launch: LauncherMenu): void {
    launch.history = { pending: this.launch_previews.history.pending, entries: this.mergedHistory() };
    launch.open = this.running.slice();
  }
  private mergedHistory(): launcherResume.Entry[] {
    const entries = this.launch_previews.history.entries.filter((e: any) => Provider.parse(e?.provider));
    const starred = this.historyStars();
    return launcherResume.merge(entries.map(launcherResume.historyEntry), this.known(this.machine)).map(entry => ({
      ...entry,
      starred: starred.has(`${entry.provider}:${entry.session}`),
    }));
  }
  /** The names `machine`'s Corgi showed for the conversations it ran, and when
   * it last saw or closed them. */
  private known(machine: Machine): launcherResume.Known[] {
    const known: launcherResume.Known[] = [];
    for (const c of machine.runtime.conversations) {
      const provider = c.agent.provider;
      if (!provider) continue;
      if ((c.parent !== null && c.parent !== undefined) || c.agent.session.length === 0) continue;
      const at = Math.trunc(Math.max(Number(c.observed_at ?? 0), c.agent.changed_at) / 1_000_000);
      known.push({ provider, session: c.agent.session, name: c.agent.name, at });
    }
    for (const stop of machine.stopped)
      known.push({ provider: stop.provider, session: stop.session, name: "", at: stop.at });
    return known;
  }
  /** The current workspace's stars: a resumed conversation gets its star back only there. */
  private historyStars(): Set<string> {
    return new Set(this.current().starred_sessions.map(star => `${star.provider}:${star.session}`));
  }
  /** Note the conversations panes stop running, and when, so a closed one
   * sorts by when it closed. */
  private trackRunning(): void {
    const running: launcherResume.Open[] = [];
    for (const p of this.runtime.panes) {
      const provider = p.agent.provider;
      if (!provider || p.agent.session.length === 0) continue;
      running.push({ provider, session: p.agent.session, pane: p.id, folder: this.agentFolder(p) });
    }
    const now = nowSeconds();
    for (const was of this.running) {
      if (running.some(is => is.provider === was.provider && is.session === was.session)) continue;
      if (this.stopped.length === 32) this.stopped.shift();
      this.stopped.push({ provider: was.provider, session: was.session, at: now });
    }
    this.running = running;
  }
  /** Expand the conversations under the agents, searching when asked. */
  private expandResume(searching: boolean): void {
    const launch = this.agent_launcher;
    if (!launch || !launch.hasResume(this.height)) return;
    launch.pinned = true;
    if (searching) launch.resume_view.startSearch();
    else launch.resume_view.expand();
    this.revealResume();
    this.dirty = true;
  }
  private revealResume(): void {
    const launch = this.agent_launcher;
    if (!launch || !launch.resume_view.expanded) return;
    launch.resume_view.reveal(launch.resumeContext(), launch.resumeArea(this.width, this.height, this.sidebarView([])));
  }
  private async openManager(): Promise<void> {
    const launch = this.agent_launcher;
    if (!launch) return;
    launch.resume_view.focused = false;
    launch.resume_view.collapse();
    this.rememberLauncherSelection();
    launch.manage();
    this.dirty = true;
  }
  /** Move within the conversations; up from the first returns to the agents.
   * A search keeps the keyboard, as the prompt's menus do. */
  private moveResume(rows: launcherResume.Line[], delta: number): void {
    const launch = this.agent_launcher!;
    if (launch.resume_view.move(launch.resumeContext(), rows, delta) || launch.resume_view.searching) return;
    launch.resume_view.focused = false;
    launch.select(launch.lastRow());
  }
  private async resumeKey(byte: number): Promise<void> {
    const launch = this.agent_launcher!;
    const view = launch.resume_view;
    const c = launch.resumeContext();
    const rows = view.lines(c);
    if (view.searching) {
      switch (byte) {
        // Esc, and Backspace with nothing typed, leave the search as the prompt's menus do.
        case 27:
          view.leaveSearch();
          break;
        case 127:
        case 8:
          if (view.query.len === 0) view.leaveSearch();
          else {
            view.query.key(byte);
            view.home();
          }
          break;
        case 13:
          return this.resumeSelected();
        case 9:
          view.nextScope(true);
          break;
        case 14:
          this.moveResume(rows, 1);
          break;
        case 16:
          this.moveResume(rows, -1);
          break;
        default:
          view.query.key(byte);
          view.home();
      }
    } else {
      switch (byte) {
        case 27:
          if (view.expanded) view.collapse();
          else return this.dismissLauncher();
          break;
        case 13:
        case 97:
        case 65:
        case 1:
          return this.resumeSelected();
        case 47:
          view.startSearch();
          break;
        case 9:
          if (view.expanded) view.nextScope(true);
          else this.moveResume(rows, 1);
          break;
        case 106:
        case 14:
          this.moveResume(rows, 1);
          break;
        case 107:
        case 16:
          this.moveResume(rows, -1);
          break;

        case 116:
          return this.launchRow("terminal");
        default:
          if (byte >= 48 && byte <= 57) {
            const row = launch.shortcutRow(byte);
            if (row !== null) return this.launchRow(row);
          } else {
            const provider = keyAgent(byte);
            if (provider && launch.shown(Row.of(provider))) return this.launchAgent(provider);
          }
      }
    }
    this.revealResume();
    this.dirty = true;
  }
  private resumeSequence(seq: string, parsed: keys.Key | null): void {
    const launch = this.agent_launcher!;
    const view = launch.resume_view;
    const c = launch.resumeContext();
    const rows = view.lines(c);
    const page = view.expanded
      ? Math.max(1, launch.resumeArea(this.width, this.height, this.sidebarView([])).height - 3)
      : launcherResume.collapsed_rows;
    if (parsed === null) {
      if (view.searching) view.query.sequence(seq);
      this.dirty = true;
      return;
    }
    switch (parsed) {
      case "up":
        this.moveResume(rows, -1);
        break;
      case "down":
        this.moveResume(rows, 1);
        break;
      case "page_up":
        this.moveResume(rows, -page);
        break;
      case "page_down":
        this.moveResume(rows, page);
        break;
      case "home":
      case "end":
      case "left":
      case "right":
      case "delete":
        if (view.searching) view.query.sequence(seq);
        else if (parsed === "home") view.home();
        else if (parsed === "end") view.move(c, rows, Number.MAX_SAFE_INTEGER);
        break;
      case "shift_tab":
        if (view.expanded) view.nextScope(false);
        else this.moveResume(rows, -1);
        break;
      default:
        if (view.searching) {
          view.query.sequence(seq);
          view.home();
        }
        break;
    }
    this.revealResume();
    this.dirty = true;
  }
  /** Resume the selected conversation in a new tab, or go to the pane that already runs it. */
  private async resumeSelected(): Promise<void> {
    const launch = this.agent_launcher!;
    const c = launch.resumeContext();
    // The row past the newest few shows them all.
    const e = launch.resume_view.entry(c, launch.resume_view.lines(c));
    if (!e) return this.expandResume(false);
    return this.resumeEntry(e, this.current().id);
  }
  /** Another machine's conversation: the pane there that runs it, else resumed
   * on that machine in the workspace that holds its folder, shown there. */
  private async resumeElsewhere(e: launcherResume.Entry, id: number): Promise<void> {
    const machine = this.machines_by_id.get(id),
      name = e.machine?.name ?? "";
    if (!machine || !machine.presence().online) return this.notice(i18n.t` ${name} isn't connected`);
    this.closeMenu();
    for (const p of machine.runtime.panes)
      if (p.agent.provider === e.provider && p.agent.session === e.session)
        return this.selectPane(viewerRef.pane(machine.id, p.id));
    const from = this.machine,
      shown = this.current().id;
    try {
      const workspaces = machine.runtime.workspaces.items.map(ws => ({
          id: ws.id,
          cwd: ws.cwd,
          archived: ws.archived,
        })),
        workspace = workspaceFor(workspaces, e.cwd, workspaces.find(ws => !ws.archived)?.id ?? null);
      if (workspace === null) throw Error("WorkspaceNotFound");
      if (byteLength(e.cwd) > 4096 || byteLength(e.session) > 256) throw Error("NameTooLong");
      const command = {
        "agent.resume": {
          workspace,
          cwd: e.cwd,
          provider: e.provider,
          session: e.session,
          ...(e.account ? { account: e.account } : {}),
        },
      };
      const { pane } = await this.execute(command, undefined, undefined, machine);
      // It opens there either way; the viewer follows unless it moved on meanwhile.
      if (this.machine === from && this.current().id === shown) this.onMachine(machine, { pane });
    } catch (error) {
      {
        const why = errors.name(error) ?? i18n.t`unknown error`;
        this.notice(i18n.t` Couldn't open it: ${why}`);
      }
    }
  }
  private resumeEntry(e: launcherResume.Entry, workspace: number): void {
    if (e.machine) {
      void this.resumeElsewhere(e, e.machine.id);
      return;
    }
    for (const open of this.running)
      if (open.provider === e.provider && open.session === e.session) {
        this.closeMenu();
        return this.selectAgent(viewerRef.pane(this.machine.id, open.pane));
      }
    if (byteLength(e.cwd) > 4096 || byteLength(e.session) > 256) throw Error("NameTooLong");
    const command = {
      "agent.resume": {
        workspace,
        cwd: e.cwd,
        provider: e.provider,
        session: e.session,
        ...(e.account ? { account: e.account } : {}),
      },
    };
    this.closeMenu();
    this.open(
      async lane => (await this.execute(command, lane)).pane,
      pane => this.showLaunched(pane),
    );
  }
  /** Opens the prompt over the panes, told where it opened, or puts it away. */
  private togglePrompt(): void {
    this.dirty = true;
    if (this.prompt.open) return this.prompt.hide();
    // Full-screen flows keep the keyboard.
    if (this.onboarding || this.signin) return;
    const context = this.promptContext();
    this.closeMenu();
    this.copy_mode = false;
    this.search_mode = false;
    this.selection = null;
    this.cancelDividers();
    this.prompt.show(context);
    this.prompt_opened_at = milliTimestamp();
    this.feedPrompt();
  }
  /** Where the prompt opened: the workspace, the focused agent and the
   * workspace's other agents, as the agent list shows them. */
  private promptContext(): PromptContext {
    const ws = this.current(),
      p = this.focused(),
      cwd = (p ? (p.agent.provider !== null && p.agent.cwd) || p.cwd : "") || ws.cwd,
      checkout = launcherWorktree.containing(ws.worktrees ?? null, cwd);
    return {
      cwd,
      workspace: ws.name,
      workspace_id: ws.id,
      branch: checkout ? worktreeAgents.label(checkout) : "",
      focus: p ? { title: paneName(p), provider: p.agent.provider, activity: p.agent.activity, pane: p.id } : null,
      herd: this.machineAgents(ws.id)
        .map(({ entry }) => entry)
        .slice(0, 16)
        .map(e => ({
          name: e.name || (e.provider ? adapter(e.provider).name : "agent"),
          state: herdState(e),
          activity: e.activity,
        })),
      mentions: this.promptMentions(ws, p),
    };
  }
  /** A workspace's panes as `@` offers them: its agents that have a pane, as
   * the agent list names them, then its other panes, such as shells. */
  private promptPanes(ws: Workspace): Extract<PromptMention, { kind: "agent" }>[] {
    const agents = this.machineAgents(ws.id).flatMap(({ entry: e }) =>
      "pane" in e.target && e.provider
        ? [
            {
              kind: "agent" as const,
              pane: e.target.pane,
              name: e.name || adapter(e.provider).name,
              provider: e.provider,
              activity: e.activity,
            },
          ]
        : [],
    );
    return [
      ...agents,
      ...this.runtime.panes
        .filter(p => ws.model.tabForPane(p.id) !== null && !agents.some(m => m.pane === p.id))
        .map(p => ({
          kind: "agent" as const,
          pane: p.id,
          name: paneName(p),
          provider: null,
          activity: shortPath(p.cwd || ws.cwd, 40),
        })),
    ];
  }
  /** What `@` offers where the prompt opens: the workspace's panes, the text
   * selected in a pane, the workspace's diff, and the other workspaces. */
  private promptMentions(ws: Workspace, focused: Pane | null): PromptMention[] {
    const panes = this.runtime.panes.filter(p => ws.model.tabForPane(p.id) !== null),
      selected = [focused, ...panes].find(p => p && p.terminal.selectedText().trim());
    return [
      ...this.promptPanes(ws),
      ...(selected
        ? [
            {
              kind: "selection" as const,
              pane: selected.id,
              name: paneName(selected),
            },
          ]
        : []),
      { kind: "diff", cwd: ws.cwd },
      // The other workspaces, and what each holds once it's attached.
      ...this.runtime.workspaces.items
        .filter(w => w.id !== ws.id)
        .flatMap(w => {
          const where = { id: w.id, name: w.name };
          return [
            { kind: "workspace" as const, id: w.id, name: w.name, cwd: w.cwd },
            ...this.promptPanes(w).map(m => ({ ...m, workspace: where })),
            { kind: "diff" as const, cwd: w.cwd, workspace: where },
          ];
        }),
    ];
  }
  /** What a prompt attachment holds: an agent pane's recent screen with its
   * activity, the text selected in a pane, or the workspace's diff. */
  async resolveMention(m: PromptMention): Promise<string> {
    switch (m.kind) {
      case "agent": {
        const p = this.pane(m.pane);
        let screen = "";
        try {
          screen = await promptAttach.paneScreen(
            (op, payload) => call(this.connection, op as Op, payload as never),
            m.pane,
          );
        } catch {
          screen = promptAttach.tail(clean(p?.terminal.inner.text() ?? "", true).trimEnd(), promptAttach.screen_bytes);
        }
        const conversation = p ? this.runtime.conversations.find(c => c.id === p.agent.conversation) : undefined,
          phases = (conversation?.timeline.points ?? []).slice(-5).map(point => point.activity),
          lines = [screen];
        if (p?.agent.activity) lines.push("", `Now: ${clean(p.agent.activity)}`);
        if (phases.length) lines.push(`Recently: ${phases.map(phase => clean(phase)).join(" · ")}`);
        return lines.join("\n");
      }
      case "selection":
        return promptAttach.tail(
          clean(this.pane(m.pane)?.terminal.selectedText() ?? "", true),
          promptAttach.screen_bytes,
        );
      case "diff":
        return promptAttach.workspaceDiff(m.cwd);
      case "workspace":
        return this.workspaceOverview(m.id);
      // An image goes to the model as itself.
      case "image":
        return "";
    }
  }
  /** An attached workspace as the model reads it: its folder, its agents as
   * the list shows them, and its other panes. */
  private workspaceOverview(id: number): string {
    const ws = this.runtime.workspaces.items.find(w => w.id === id);
    if (!ws) return "(That workspace is gone.)";
    const agents = this.machineAgents(ws.id).map(({ entry }) => entry),
      shells = this.runtime.panes.filter(p => ws.model.tabForPane(p.id) !== null && p.agent.provider === null),
      lines = [`Workspace ${clean(ws.name)} (id ${ws.id}), in ${ws.cwd}.`];
    if (agents.length) lines.push("Agents:");
    for (const e of agents.slice(0, 24)) {
      const pane = "pane" in e.target ? ` (pane ${e.target.pane})` : "";
      lines.push(
        `- ${clean(e.name || (e.provider ? adapter(e.provider).name : "agent"))}${pane}: ${herdState(e)}` +
          (e.activity ? ` · ${clean(e.activity)}` : ""),
      );
    }
    if (shells.length) lines.push("Other panes:");
    for (const p of shells.slice(0, 24)) lines.push(`- ${clean(paneName(p))} (pane ${p.id}) in ${p.cwd || ws.cwd}`);
    return lines.join("\n");
  }
  /** The machine each of the prompt's sessions runs on, by provider and
   * session: where it started, or was found when resumed, whichever machine
   * is shown since. A session's last calls, once the prompt has let it go,
   * still go there. */
  private prompt_sessions = new Map<string, Machine>();
  /** Where the prompt's conversation runs, or, with none, would start now. */
  private promptMachine(): Machine {
    const { provider, session } = this.prompt.conversation;
    return (session && this.prompt_sessions.get(`${provider}:${session}`)) || this.machine;
  }
  /** The daemon as the prompt calls it. A start holds its connection until
   * the session has an ID, so it takes one of its own. */
  private promptDaemon(): PromptDaemon {
    return {
      call: (op, payload) => {
        const { provider, session } = payload as { provider?: unknown; session?: unknown },
          machine = this.prompt_sessions.get(`${provider}:${session}`) ?? this.machine;
        return call(machine.connection, op as Op, payload as never);
      },
      start: async payload => {
        const machine = this.machine,
          daemon = machine.connection.daemon,
          reply = daemon
            ? await daemon.call("headless.start", payload as never)
            : await call(machine.connection, "headless.start", payload as never),
          provider = Provider.parse(reply.provider);
        if (!provider || typeof reply.session !== "string") throw Error("InvalidReply");
        this.prompt_sessions.set(`${provider}:${reply.session}`, machine);
        return { provider, session: reply.session };
      },
      review: (op, payload) => call(this.promptMachine().connection, op as Op, payload as never),
      machine: () => this.promptMachine().name,
    };
  }
  private async promptEffect(effect: PromptEffect | null): Promise<void> {
    this.dirty = true;
    switch (effect?.kind) {
      case "pick":
        return this.savePromptModel(effect.choice);
      case "copy":
        return this.copyText(effect.text);
      case "open":
        return this.showConversation(effect.entry);
      case "pane":
        try {
          await this.create(null, effect.cwd || this.currentCwd(), shellWords(effect.argv), "");
        } catch (error) {
          const name = errors.name(error) ?? i18n.t`unknown error`;
          this.notice(` Couldn't open a pane: ${name}`);
        }
        return;
      case "chat":
        return this.chatPane(effect.chat, effect.cwd);
    }
  }
  /** Moves the prompt's conversation to a `corgi __chat` pane on the machine
   * whose daemon runs it. Another computer's daemon is sent the handoff to
   * write there for its pane; one that can't take it leaves the pane to
   * follow the session from its daemon. The file here stays only for the
   * card to take the conversation back. */
  private async chatPane(chat: ChatArgs, cwd: string): Promise<void> {
    const machine = (chat.session && this.prompt_sessions.get(`${chat.provider}:${chat.session}`)) || this.machine;
    if (machine !== this.machine) {
      const name = machine.name,
        reason = i18n.t`the chat runs on ${name}`;
      this.prompt.reclaim(chat.handoff, reason);
      return this.notice(` Couldn't open a pane: ${reason}`);
    }
    const handoff = machine.remote ? await this.handoffOn(machine, chat.handoff) : chat.handoff;
    const argv = [...this.corgiOn(machine), "__chat", ...chatArgs({ ...chat, handoff })];
    let made = false;
    try {
      await this.create(null, cwd || this.currentCwd(), shellWords(argv), "", () => (made = true));
    } catch (error) {
      const name = errors.name(error) ?? i18n.t`unknown error`;
      // A pane the daemon made goes on with the conversation. The card
      // takes it back only when the daemon refused: after a lost reply, a
      // pane may still start and read the handoff.
      if (made) return;
      if (errors.reply(error)) this.prompt.reclaim(chat.handoff, name);
      this.notice(` Couldn't open a pane: ${name}`);
    } finally {
      if (machine.remote) rmSync(chat.handoff, { force: true });
    }
  }
  /** Where `machine`'s daemon wrote the handoff at `path` for a pane there,
   * sent in parts the connection's screens can share it with; "" when it
   * couldn't, as an older daemon can't. */
  private async handoffOn(machine: Machine, path: string): Promise<string> {
    try {
      const reply = await handoffUpload.send(
        part => call(machine.connection, "headless.handoff", part),
        readFileSync(path, "utf8"),
      );
      const written = (reply as { path?: unknown } | null)?.path;
      return typeof written === "string" ? written : "";
    } catch {
      return "";
    }
  }
  /** The conversations the prompt's lists show, as the launcher has them:
   * the same object until they change, and for at most half a minute. */
  private promptConversations(): launcherResume.Context {
    const history = this.launch_previews.history,
      now = nowSeconds(),
      key = [
        history,
        this.runtime.conversations,
        this.stopped.length,
        this.running.map(o => `${o.provider}:${o.session}:${o.pane}`).join(),
      ],
      kept = this.prompt_known;
    if (kept && now - kept.at < 30 && key.every((k, i) => k === kept.key[i])) return kept.context;
    const context = new launcherResume.Context(
      { pending: history.pending, entries: this.mergedHistory() },
      "",
      "",
      this.running.slice(),
      now,
      this.runtime.accounts,
      this.launch_previews.preview.names,
    );
    this.prompt_known = { key, at: now, context };
    return context;
  }
  /** Shows the conversation a prompt list picked: the pane running it, or
   * resumed in a tab in the workspace that holds its folder. */
  private async showConversation(e: launcherResume.Entry): Promise<void> {
    const workspaces = this.runtime.workspaces.items.map(ws => ({ id: ws.id, cwd: ws.cwd, archived: ws.archived }));
    try {
      await this.resumeEntry(e, workspaceFor(workspaces, e.cwd, this.current().id)!);
    } catch (error) {
      {
        const why = errors.name(error) ?? i18n.t`unknown error`;
        this.notice(i18n.t` Couldn't open it: ${why}`);
      }
    }
  }
  private savePromptModel(choice: modelPicker.Choice | null): void {
    this.prefs.prompt_model = choice ? { ...choice } : "auto";
    // The last pick leads the suggestions.
    this.prompt_stale = true;
    try {
      preferences.update({ prompt_model: this.prefs.prompt_model });
    } catch (error) {
      this.notice(` ${(error as Error).message}`);
    }
  }
  /** The prompt goes on with the session this viewer ran before it reloaded,
   * or, as the only viewer, the newest one a viewer left behind. Never one a
   * Corgi pane holds, nor another live viewer's. */
  private async resumePrompt(): Promise<void> {
    // The sessions are the shown machine's: it goes on there, whichever is shown later.
    const machine = this.machine,
      left = machine.runtime.corgi_sessions.filter(s => !s.exited && s.session && s.pane === null),
      mine = process.env[prompt_session_env];
    let pick = mine ? left.find(s => `${s.provider}:${s.session}` === mine) : undefined;
    if (!mine && left.length) {
      const reply = await call(machine.connection, "viewer.list", {}).catch(() => null);
      if (reply?.viewers.length === 1) pick = left.at(-1);
    }
    if (pick && !this.prompt.conversation.session) {
      this.prompt_sessions.set(`${pick.provider}:${pick.session}`, machine);
      this.prompt.attach(pick);
      this.dirty = true;
    }
  }
  /** Reads the prompt's session, and tells it the models while it shows.
   * Put away, it redraws only for the status line's cue. */
  private pollPrompt(): void {
    const now = milliTimestamp();
    // A reload execs this viewer in place, so its environment says which
    // session is its prompt's, once the first snapshot has read it.
    if (this.prompt_resumed) {
      const c = this.prompt.conversation;
      if (c.session && c.started) process.env[prompt_session_env] = `${c.started.provider}:${c.session}`;
      else delete process.env[prompt_session_env];
    }
    if (this.prompt.open && (this.prompt_stale || now - this.prompt_fed_at >= 1000)) this.feedPrompt(now);
    // Its catalogs are read in the background, so it opens with them.
    else if (!this.prompt.open && now - this.prompt_warmed_at >= 5000) {
      this.prompt_warmed_at = now;
      for (const { provider, account } of this.promptPlaces())
        this.model_cache.get(provider, account, this.modelsCwd(), agentModels.Cache.background_ms);
    }
    const changed = this.prompt.poll(now),
      attention = this.prompt.open ? "none" : this.prompt.attention();
    if ((this.prompt.open && changed) || attention !== this.prompt_attention) this.dirty = true;
    // Put away, it sounds its own when it answers or needs you; the viewer plays it.
    if (attention !== this.prompt_attention && (attention === "finished" || attention === "needs_input"))
      this.prompt_chime = attention;
    this.prompt_attention = attention;
  }
  /** Gives the prompt its models, suggestions and account briefs when they change.
   * Asking keeps the catalogs fresh. */
  private feedPrompt(now = milliTimestamp()): void {
    this.prompt_stale = false;
    this.prompt_fed_at = now;
    const { entries, briefs, pending } = this.promptModels(),
      // Suggestions wait for every catalog, a few seconds at most, so the
      // model the prompt offers doesn't change while the user reads it.
      waiting = pending && now - this.prompt_opened_at < 4000;
    if (!waiting) {
      const usage = this.promptUsage();
      this.prompt_suggested = modelSuggest.suggest(usage, entries);
      this.prompt_auto = modelSuggest.auto(usage, entries);
    }
    const loading = waiting && this.prompt_auto === null,
      catalog = JSON.stringify([entries, this.prompt_suggested, briefs, this.prompt_auto, loading]);
    if (catalog === this.prompt_catalog) return;
    this.prompt_catalog = catalog;
    this.prompt.catalog(entries, this.prompt_suggested, briefs, this.prompt_auto, loading);
    this.dirty = true;
  }
  private promptPlaces(): promptModels.Place[] {
    const pick = this.prefs.prompt_model === "auto" ? null : (this.prefs.prompt_model ?? null);
    return this.launch_previews.received ? promptModels.places(this.runtime, this.launch_previews.preview, pick) : [];
  }
  private promptModels(): { entries: modelPicker.Entry[]; briefs: modelPicker.Brief[]; pending: boolean } {
    if (!this.launch_previews.received) return { entries: [], briefs: [], pending: true };
    return promptModels.catalog(this.model_cache, this.promptPlaces(), nowSeconds(), this.modelsCwd());
  }
  private promptUsage(): modelSuggest.Usage {
    return promptModels.usage(
      this.runtime,
      this.prefs.prompt_model === "auto" ? null : (this.prefs.prompt_model ?? null),
    );
  }
  /** What the status line says about the prompt while it is put away. */
  private promptCue(): render.Cue | null {
    if (this.prompt.open) return null;
    const attention = this.prompt.attention();
    if (attention !== "needs_input" && attention !== "finished") return null;
    const binding = bindings.find(this.prefs.bindings(), { name: "prompt" }),
      key = binding
        ? (binding.prefixed ? keymap.prefixName(this.prefs.prefix) + " " : "") + bindings.format(binding)
        : "";
    return {
      text: (attention === "needs_input" ? "Corgi needs you" : "Corgi answered") + (key ? ` · ${key}` : ""),
      tone: attention === "needs_input" ? "warm" : "accent",
    };
  }
  /** The ports of a sidebar row's workspace, from the row's own machine. */
  private portWorkspaceEntry(key: viewerRef.Workspace): WorkspaceEntry {
    return (
      this.workspaceRows().find(row => row.id === key) ??
      sidebar.workspaceEntry({ id: key, name: "", cwd: "", active: false })
    );
  }
  private openSetup(): void {
    this.closeMenu();
    const setup = SetupMenu.open(this.machine.remote ? undefined : socketPath());
    setup.agents = this.makeLauncher(true);
    setup.agents.managing = true;
    setup.agents.manager.back = "settings";
    setup.integration = this.remote_links ? "unavailable" : ghosttyIntegration.state();
    setup.image_paste = this.host.clipboard;
    setup.pacing = this.host.pacer;
    setup.terminal = {
      name: this.host.clipboard?.terminal.text() || (process.env.TERM_PROGRAM ?? ""),
      ssh: this.remote_links,
      graphics: this.host.supports_kitty_graphics,
      colors: this.host.colors !== null,
    };
    setup.shell = this.runtime.shell;
    setup.host_terminal = this.host_terminal;
    setup.shells = installedShells();
    // Source control previews the worktree folder in a real project, this workspace's first.
    for (const ws of [this.current(), ...this.runtime.workspaces.items]) {
      const root = ws.worktrees?.entries.find(e => e.primary)?.path;
      if (!root) continue;
      setup.project = { name: basename(root), root };
      break;
    }
    setup.smart_links = this.runtime.smart_links;
    setup.auto_retry = this.runtime.auto_retry;
    setup.auto_order = this.runtime.workspace_auto_order;
    setup.auto_order_others = this.autoOrderOthers();
    setup.changed = () => {
      this.dirty = true;
      this.wake();
    };
    this.corgi_setup = setup;
    this.dirty = true;
  }
  openOnboarding(mode: onboarding.Mode): void {
    // Repeated commands must preserve an open wizard and any active import.
    if (this.onboarding !== null) return;
    this.dismissName();
    this.closeMenu();
    this.copy_mode = false;
    this.search_mode = false;
    this.selection = null;
    this.cancelDividers();
    this.onboarding = onboarding.State.start(mode, this.prefs.preset, this.prefs.prefix, this.prefs.theme);
    this.dirty = true;
  }
  /** Carries out what Enter or a click in Corgi setup asked for. */
  private async applySetup(apply: SetupApply | null): Promise<void> {
    this.dirty = true;
    if (apply === null) return;
    switch (apply.kind) {
      case "language":
        this.prefs.language = apply.language;
        localeHost.initialize(apply.language);
        this.help.configure(this.prefs.preset, this.prefs.prefix, this.prefs.keys);
        try {
          preferences.update({ language: apply.language });
        } catch (error) {
          this.notice((error as Error).message);
        }
        return;
      case "moonlander":
        return this.perform({ name: "moonlander" });
      case "shell":
        return this.chooseShell(apply.entry);
      case "import": {
        const picker = this.corgi_setup?.import_picker;
        if (!picker) return;
        return this.later(async () => {
          try {
            await picker.begin(this.rpc());
          } catch (error) {
            if (lost(error)) throw error;
            picker.message = (error as Error).message;
          }
          this.dirty = true;
        });
      }
      case "detach":
        this.closeMenu();
        return this.perform({ name: "detach" });
      case "open":
        return this.queueEffect({ open_url: apply.url });
      case "copy":
        this.copyQuietly(apply.text);
        this.corgi_setup?.noteCopied(apply.copied);
        return;
      case "imported":
        this.closeMenu();
        if (apply.workspace === null) return;
        return this.showImported(apply.workspace);
      case "keybindings":
        return this.perform({ name: "keybindings" });
      case "keymap":
        return this.openHelp();
      case "preset":
        // Command keys need Ghostty set up first; onboarding walks through it.
        if (apply.preset === "cmux") {
          this.openOnboarding("keyboard");
          if (this.onboarding) {
            this.onboarding.preset = "cmux";
            this.onboarding.step = "connect";
          }
          return;
        }
        return this.saveKeys(apply.preset, this.host.prefs.prefix);
      case "prefix":
        this.openHelp();
        this.help.editPrefix();
        return;
      case "sidebar_brand_icons":
        return this.setSidebarBrandIcons(apply.on);
      case "sidebar_style":
        return this.setAgentScope(apply.choice);
      case "sidebar_position":
        this.host.prefs.sidebar_position = apply.position;
        this.dirty = true;
        try {
          preferences.update({ sidebar_position: apply.position });
        } catch (error) {
          this.notice((error as Error).message);
        }
        return;
      case "readings":
        this.host.prefs.resources.enabled = apply.on;
        try {
          preferences.update({ resources: this.host.prefs.resources });
        } catch (error) {
          this.notice((error as Error).message);
        }
        return;
      case "corgi_intensity":
      case "workspace_tint":
      case "workspace_active_tint":
        if (this.host.prefs[apply.kind] === apply.value) return;
        this.host.prefs[apply.kind] = apply.value;
        try {
          preferences.update({ [apply.kind]: apply.value });
        } catch (error) {
          this.notice((error as Error).message);
        }
        return;
      case "theme":
        this.host.prefs.theme = apply.theme;
        try {
          preferences.update({ theme: this.host.prefs.theme });
        } catch (error) {
          this.notice((error as Error).message);
        }
        return;
      case "worktree_folder":
        this.host.prefs.worktree_folder = apply.template;
        try {
          preferences.update({ worktree_folder: apply.template });
        } catch (error) {
          this.notice((error as Error).message);
        }
        return;
      case "ghostty":
        return this.toggleGhostty();
      case "smart_links":
        return this.configureSmartLinks(apply.on);
      case "auto_retry":
        return this.configureAutoRetry(apply.on);
      case "auto_order":
        return this.configureAutoOrder({ enabled: apply.on });
      case "combine_active":
        this.combineActive(apply.on);
        this.notice(
          apply.on
            ? i18n.t` Active workspaces of all machines together on top`
            : i18n.t` Active workspaces stay with their machines`,
        );
        try {
          preferences.update({ combine_active_workspaces: apply.on });
        } catch (error) {
          this.notice((error as Error).message);
        }
        return;
      case "auto_order_threshold":
        return this.configureAutoOrder({ [apply.field]: apply.minutes ?? 0 });
      case "summaries":
        return this.configureSummaries(apply.choice, apply.model, apply.account);
      case "inference_use":
        return this.configureUse(apply.use, apply.on);
    }
  }
  private async toggleGhostty(): Promise<void> {
    const integration_state = this.remote_links ? "unavailable" : ghosttyIntegration.state();
    if (integration_state === "unavailable") {
      this.notice(i18n.t` Ghostty integration requires a local macOS viewer`);
      return;
    }
    if (integration_state === "failed") {
      this.notice(i18n.t` Could not read Ghostty config; no changes made`);
      return;
    }
    try {
      await ghosttyIntegration.sync(
        integration_state === "enabled"
          ? null
          : { preset: this.prefs.preset, prefix: this.prefs.prefix, bindings: this.prefs.bindings() },
      );
    } catch (error) {
      const reason = (error as Error).message;
      this.notice(i18n.t` Ghostty integration: ${reason}`);
      return;
    }
    if (this.corgi_setup) {
      this.corgi_setup.integration = ghosttyIntegration.state();
      this.corgi_setup.reload_ghostty = true;
    }
    this.notice(
      integration_state === "enabled"
        ? i18n.t` Ghostty integration disabled. Reload Ghostty: Cmd+Shift+,`
        : i18n.t` Ghostty integration enabled. Reload Ghostty: Cmd+Shift+,`,
    );
  }
  /** The setup screen stays open; the daemon republishes status, which moves the in-use mark. */
  private async configureSummaries(choice: Summarizer, model?: string, account?: string): Promise<void> {
    let response: any;
    try {
      response = await call(this.connection, "inference.configure", { choice, model, account });
    } catch {
      this.notice(i18n.t` Corgi setup: the runtime did not accept the change`);
      return;
    }
    const saved = response.saved === true;
    const label =
      choice === "auto"
        ? i18n.t`Auto (follows your agents)`
        : choice === "off"
          ? i18n.t`Off`
          : adapter(Summarizer.provider(choice)!).label;
    this.notice(
      saved
        ? i18n.t` Summaries and link names: ${label}`
        : i18n.t` Summaries and link names: ${label} (not saved for next start)`,
    );
  }
  private showImported(workspace: number): void {
    const here = this.here();
    this.later(async () => {
      await this.refresh();
      if (!here()) return;
      this.switchWorkspace(workspace);
      if (this.model().count === 0) this.openLauncher(true);
    });
  }
  private async configureUse(use: Use, on: boolean): Promise<void> {
    let response: any;
    try {
      response = await call(this.connection, "inference.configure", { [use]: on });
    } catch {
      this.notice(i18n.t` Corgi setup: the runtime did not accept the change`);
      return;
    }
    const label = { activity: i18n.t`Activity summaries`, worktrees: i18n.t`Worktree briefs` }[use];
    this.notice(
      response.saved === true
        ? on
          ? i18n.t` ${label}: on`
          : i18n.t` ${label}: off`
        : on
          ? i18n.t` ${label}: on (not saved for next start)`
          : i18n.t` ${label}: off (not saved for next start)`,
    );
  }
  private async configureSmartLinks(enabled: boolean): Promise<void> {
    try {
      await call(this.connection, "smart_links.configure", { enabled });
    } catch {
      this.notice(i18n.t` Corgi setup: the runtime did not accept the change`);
      return;
    }
    this.runtime.smart_links = enabled;
    if (this.corgi_setup) this.corgi_setup.smart_links = enabled;
    this.notice(enabled ? i18n.t` Smart Links on` : i18n.t` Smart Links off: Corgi won't connect to pane ports`);
  }
  private async configureAutoRetry(enabled: boolean): Promise<void> {
    try {
      await call(this.connection, "retry.configure", { enabled });
    } catch {
      this.notice(i18n.t` Corgi setup: the runtime did not accept the change`);
      return;
    }
    this.runtime.auto_retry = enabled;
    if (this.corgi_setup) this.corgi_setup.auto_retry = enabled;
    this.notice(enabled ? i18n.t` Auto-retry capacity errors on` : i18n.t` Auto-retry capacity errors off`);
  }
  /** Changes workspace auto-order on every connected machine that has it:
   * setup's values with `changes` applied, all three each time, so each
   * machine that takes it ends up as setup shows. Thresholds in minutes, an
   * `archive_after` of 0 for Off; the pause stays each machine's own. The
   * machines answer in a task: one that drops mid-call answers once it's
   * back, and input never waits for it. */
  private configureAutoOrder(changes: { enabled?: boolean; stale_after?: number; archive_after?: number }): void {
    const shown = this.runtime.workspace_auto_order,
      home = this.machine;
    if (!shown) return;
    // A change made on this machine before its last one is answered builds on what that sent.
    const pending = this.auto_order_sent?.machine === home ? this.auto_order_sent.values : null,
      base = pending ?? { ...shown, archive_after: shown.archive_after ?? 0 };
    const values = {
      enabled: changes.enabled ?? base.enabled,
      stale_after: changes.stale_after ?? base.stale_after,
      archive_after: changes.archive_after ?? base.archive_after,
    };
    const sent = { machine: home, values };
    this.auto_order_sent = sent;
    // Every machine connected now that has auto-order, on or off, as far as it has told.
    const machines = this.machines.filter(m => m.presence().online && m.runtime.workspace_auto_order);
    this.tasks.start(async () => {
      const failures = await Promise.all(
        machines.map(async machine => {
          let failure: { machine: Machine; error: unknown } | null = null;
          try {
            const reply = await call(machine.connection, "workspace_auto_order.configure", values);
            const next = workspaceActivity.fromWire(reply.workspace_auto_order);
            this.keepShownOrder(machine, next);
            machine.runtime.workspace_auto_order = next;
            this.auto_order_rejected.delete(machine);
          } catch (error) {
            this.auto_order_rejected.add(machine);
            failure = { machine, error };
          }
          // Once this machine has answered, setup shows its values, and the
          // next change builds on them.
          if (machine === home) {
            if (this.auto_order_sent === sent) this.auto_order_sent = null;
            if (this.corgi_setup && home === this.machine)
              this.corgi_setup.auto_order = home.runtime.workspace_auto_order;
            this.dirty = true;
          }
          return failure;
        }),
      );
      this.reportAutoOrder(failures, home, changes.enabled);
      if (this.auto_order_sent === sent) this.auto_order_sent = null;
    });
  }
  /** Shows setup what the machines took, and tells what they turned down;
   * `enabled` names the switch when that was the change. */
  private reportAutoOrder(
    failures: ({ machine: Machine; error: unknown } | null)[],
    home: Machine,
    enabled: boolean | undefined,
  ): void {
    if (this.corgi_setup) {
      this.corgi_setup.auto_order = this.runtime.workspace_auto_order;
      this.corgi_setup.auto_order_others = this.autoOrderOthers();
    }
    this.dirty = true;
    const here = failures.find(f => f?.machine === home),
      others = failures.flatMap(f => (f && f.machine !== home ? [f.machine.name] : [])),
      names = new Intl.ListFormat(i18n.language()).format(others),
      elsewhere = others.length ? i18n.t` Auto-order: ${names} did not accept the change` : "";
    if (here) {
      const problem = errors.is(here.error, "InvalidThresholds")
        ? i18n.t` Stale after must be longer than the pause and shorter than archive after`
        : i18n.t` Corgi setup: the runtime did not accept the change`;
      this.notice(elsewhere ? i18n.t`${problem} ·${elsewhere}` : problem);
    } else if (elsewhere) this.notice(elsewhere);
    else if (enabled !== undefined)
      this.notice(enabled ? i18n.t` Auto-order workspaces on` : i18n.t` Auto-order workspaces off`);
  }
  /** Whether setup can compare `machine`'s auto-order: it answers, with its
   * workspaces loaded rather than cached from an earlier session. */
  private autoOrderReachable(machine: Machine): boolean {
    return machine.presence().online && machine.runtime.workspaces.loaded;
  }
  /** Forgets a rejection once its machine disconnected or left. */
  private forgetRejections(): void {
    for (const machine of this.auto_order_rejected)
      if (!this.machines.includes(machine) || !machine.presence().online) this.auto_order_rejected.delete(machine);
  }
  /** Every other connected machine's auto-order, for setup to compare. */
  private autoOrderOthers(): SetupMenu["auto_order_others"] {
    this.forgetRejections();
    return this.machines
      .filter(m => m !== this.machine && this.autoOrderReachable(m))
      .map(m => ({ name: m.name, order: m.runtime.workspace_auto_order, rejected: this.auto_order_rejected.has(m) }));
  }
  /** Whether the focused agent still waits on a retry, which Esc calls off.
   * Once it is due, the retry is under way and Esc is the agent's again. */
  private retryPending(): boolean {
    const p = this.focused();
    return !!p && p.agent.state === "working" && p.agent.retry_at > milliTimestamp();
  }
  /** A shell option: Other… asks for a path; the rest go to the daemon. */
  private chooseShell(entry: shellPicker.Entry): void {
    if (entry === "other") {
      const setting = this.runtime.shell.setting;
      // Setup draws over dialogs, so it closes first.
      this.closeMenu();
      this.name_dialog = Dialog.init({ shell: null }, setting);
      return;
    }
    this.later(async lane => {
      await this.configureShell(entry === "default" ? "" : entry.path, lane);
    });
  }
  /** False when the daemon finds no executable shell for the setting. */
  private async configureShell(shell: string, lane?: tasks.Lane): Promise<boolean> {
    let response: any;
    try {
      response = await (lane
        ? lane.call("shell.configure", { shell })
        : call(this.connection, "shell.configure", { shell }));
    } catch (error) {
      if (errors.is(error, "ShellNotFound")) return false;
      if (lost(error)) throw error;
      this.notice(i18n.t` Corgi setup: the runtime did not accept the change`);
      return true;
    }
    const status = shellPicker.status(response.shell);
    this.runtime.shell = status;
    if (this.corgi_setup) this.corgi_setup.shell = status;
    const name = basename(status.path);
    this.notice(
      status.source === "setting"
        ? i18n.t` New panes start in ${name}`
        : i18n.t` New panes start in ${name} (the default)`,
    );
    return true;
  }
  private movePortMenu(next: boolean): void {
    const links = this.port_menu;
    if (links) {
      const count = sidebar.urlCount(this.portWorkspaceEntry(links.workspace));
      links.selected = next ? Math.min(links.selected + 1, sat(count, 1)) : sat(links.selected, 1);
      this.dirty = true;
    }
  }
  private async finishOnboarding(): Promise<void> {
    const wizard = this.onboarding;
    if (!wizard) return;
    if (wizard.cancelled) {
      wizard.close();
      this.onboarding = null;
      this.dirty = true;
      return;
    }
    let reload: boolean;
    try {
      reload = await this.storeKeys(wizard.preset, wizard.prefix);
      if (wizard.theme !== this.prefs.theme) {
        preferences.update({ theme: wizard.theme });
        this.prefs.theme = wizard.theme;
      }
    } catch (error) {
      wizard.fail(error as Error);
      this.dirty = true;
      return;
    }
    const target = wizard.picker.progress?.workspace ?? null;
    const mode = wizard.mode;
    wizard.close();
    this.onboarding = null;
    if (mode === "keyboard") this.keysNotice(reload);
    else if (target !== null && target !== undefined) this.showImported(target);
    // Command keys need a Ghostty reload, which a skipped import step never got to say.
    else if (wizard.preset === "cmux") this.keysNotice(reload);
    this.dirty = true;
  }
  /** Saves the shortcut preset and prefix; true when Ghostty needs a reload. */
  private async storeKeys(preset: keymap.Preset, prefix: keymap.Prefix): Promise<boolean> {
    preferences.update({ preset, prefix, onboarding_complete: true });
    this.host.prefs.preset = preset;
    this.host.prefs.prefix = prefix;
    this.host.prefs.onboarding_complete = true;
    // An enabled Ghostty block types the old prefix and keys until re-rendered.
    if (this.remote_links) return false;
    try {
      return await ghosttyIntegration.refresh({ preset, prefix, bindings: this.prefs.bindings() });
    } catch {
      return false;
    }
  }
  private keysNotice(reload: boolean): void {
    const name = keymap.name(this.prefs.preset),
      prefix = keymap.prefixName(this.prefs.prefix);
    this.notice(
      this.prefs.preset === "cmux"
        ? i18n.t` Shortcuts: cmux. Reload Ghostty: Cmd+Shift+,`
        : reload
          ? i18n.t` Shortcuts: ${name} · prefix ${prefix}. Reload Ghostty: Cmd+Shift+,`
          : i18n.t` Shortcuts: ${name} · prefix ${prefix}`,
    );
  }
  private async saveKeys(preset: keymap.Preset, prefix: keymap.Prefix): Promise<void> {
    let reload: boolean;
    try {
      reload = await this.storeKeys(preset, prefix);
    } catch (error) {
      this.notice(` ${(error as Error).message}`);
      return;
    }
    this.keysNotice(reload);
  }
  private cyclePane(next: boolean): void {
    if (this.model().count === 0) return;
    const selection = new Selection();
    selection.tabs = this.nav().tabs.map(tab => ({ ...tab }));
    selection.count = this.nav().count;
    selection.active = this.nav().active;
    selection.tab().zoom = false;
    const list = new LayoutView(this.model(), selection).placements(this.area());
    if (list.length === 0) return;
    let index = list.findIndex(p => p.id === this.nav().tab().focus);
    if (index < 0) index = 0;
    this.focusPane(list[next ? (index + 1) % list.length : (index + list.length - 1) % list.length].id);
  }
  private async key(byte: number, literal = false, event: keyboard.Key = { codepoint: byte, mods: {} }): Promise<void> {
    if (byte === 27 && this.rename_pending !== null) {
      this.rename_pending = null;
      return;
    }
    this.endSigninExit();
    const cl = this.input_state;
    if (cl.tab_drag) {
      this.cancelDock();
      return;
    }
    this.repeat_until = 0;
    if (this.archive_dialog) {
      const action = this.archive_dialog.key(String.fromCharCode(byte));
      if (action) await this.perform(action);
      return;
    }
    if (await this.helpKey({ codepoint: byte, mods: {} })) return;
    // A sign-in has the keyboard; what its agent is sent passes through it.
    if (this.signin) {
      if (!literal && (await this.signinPrefix(byte, event))) return;
      await this.signin.input(Uint8Array.of(byte));
      this.dirty = true;
      return;
    }
    if (this.moonlander) {
      if (this.moonlander.key(byte)) this.closeMoonlander();
      this.dirty = true;
      return;
    }
    if (!literal && (await this.prefixKey(event))) return;
    if (this.prompt.open && !this.prefix) {
      // Ctrl+V pastes the clipboard's image, as it does in the agents.
      if (byte === 22) return this.promptClipboardImage();
      return this.promptEffect(this.prompt.key(byte));
    }
    if (this.worktreeDetail() !== null) {
      const phase = this.worktree_card.removal.phase;
      // Esc stops a removal under way, or keeps a locked worktree; otherwise it closes the overview.
      if (byte === 27)
        return this.perform({
          name: phase === "removing" || phase === "confirm" ? "worktree-stop" : "worktree-close",
        });
      if (this.worktree_card.pinned) {
        if (byte === 13) await this.perform({ name: phase === "confirm" ? "worktree-confirm" : "worktree-enter" });
        else if (byte === 106 || byte === 14 || byte === 9) await this.perform({ name: "worktree-next" });
        else if (byte === 107 || byte === 16) await this.perform({ name: "worktree-prev" });
        else if (byte === 127 || byte === 8) await this.perform({ name: "worktree-remove" });
        else if (byte === 114) await this.perform({ name: "worktree-refresh" });
        else if (byte === 101) await this.perform({ name: "worktree-review" });
        return;
      }
    }
    if (this.startup_card) {
      const act = this.startup_card.key(String.fromCharCode(byte));
      if (act) await this.perform(act);
      return;
    }
    if (this.resource_card.pinned) {
      const act = this.resourceKey(String.fromCharCode(byte));
      if (act) await this.perform(act);
      return;
    }
    if (this.git_card.pinned) {
      const act = this.gitKey(String.fromCharCode(byte));
      if (act) await this.perform(act);
      return;
    }
    if (byte === 27 && this.paste_card !== null) return this.closePasteCard();
    if (this.onboarding) {
      const wizard = this.onboarding;
      if (byte === 3) {
        cl.attached = false;
        return;
      }
      let done = false;
      try {
        done = await wizard.key(byte, this.rpc());
      } catch (error) {
        wizard.fail(error as Error);
        this.dirty = true;
        return;
      }
      if (done) await this.finishOnboarding();
      this.dirty = true;
      return;
    }
    if (this.scope_menu !== null) {
      const current = this.agentListMode();
      if (byte === 13) {
        const next = this.scope_menu.confirm(this.prefs.sidebar_sorts);
        if (next === "brand_icons") this.setSidebarBrandIcons(!this.prefs.sidebar_brand_icons);
        else if (next) this.setAgentScope(next);
        else this.closeMenu();
        return;
      }
      if (byte === 106 || byte === 107) {
        this.scope_menu.move(current, byte === 106 ? 1 : -1, this.prefs.sidebar_sorts);
        this.dirty = true;
        return;
      }
      if (byte === 104 || byte === 108) {
        this.scope_menu.horizontal(current, byte === 104 ? -1 : 1, this.prefs.sidebar_sorts);
        this.dirty = true;
        return;
      }
      if (byte === 27 && this.scope_menu.closeEdit()) {
        this.dirty = true;
        return;
      }
      this.closeMenu();
      if (byte === 27) return;
    }
    if (this.corgi_setup) {
      const setup = this.corgi_setup,
        s = this.runtime.inference,
        shortcuts = setup.item === "keyboard" && setup.focus === "options";
      if (!literal && (await this.setupPrefix(event))) return;
      if (setup.managing()) {
        const launch = setup.agents!;
        return this.manageAction(launch.manager.key(byte, launch.manageModel()));
      }
      if (setup.key(byte)) {
        this.dirty = true;
        return;
      }
      switch (byte) {
        case 27:
          if (!setup.escape(s, this.host.prefs)) this.closeMenu();
          break;
        case 113:
          if (!setup.back()) this.closeMenu();
          break;
        case 13:
        case 32:
          await this.applySetup(setup.enter(s, this.host.prefs));
          break;
        case 106:
        case 14:
        case 9:
          setup.move(true, s, this.host.prefs);
          break;
        case 107:
        case 16:
          setup.move(false, s, this.host.prefs);
          break;
        case 108:
        case 104:
          setup.horizontal(byte === 108, s, this.host.prefs);
          break;
        // The preset detail's own keys: [ P change ] and [ ? Full keymap ].
        case 112:
        case 80:
          if (shortcuts) await this.applySetup({ kind: "prefix" });
          break;
        case 63:
          if (shortcuts) await this.applySetup({ kind: "keymap" });
          break;
        default:
          break;
      }
      this.dirty = true;
      return;
    }
    if (this.agent_launcher) {
      const launch = this.agent_launcher;
      const after_prefix = launch.prefix;
      launch.prefix = false;
      if (after_prefix && (byte === 99 || byte === 97 || byte === 65)) return;
      if (launch.pinned && byte === 20 && this.prefs.preset === "corgi") return;
      if (launch.managing) return this.manageAction(launch.manager.key(byte, launch.manageModel()));
      if (launch.worktree.mode !== "closed" && !launch.managing) {
        launch.pinned = true;
        return this.worktreeKey(byte);
      }
      if (launch.resume_view.focused && !launch.managing) {
        launch.pinned = true;
        return this.resumeKey(byte);
      }
      const recognized =
        [27, 13, 9, 14, 16, 97, 65, 1, 121, 116, 109, 47, 119].includes(byte) ||
        (byte === 117
          ? launch.trackable(launch.selected) || launch.shortcutRow(byte) !== null
          : launch.shortcutRow(byte) !== null);
      if (!launch.pinned && !recognized) {
        this.closeMenu();
      } else {
        launch.pinned = true;
        switch (byte) {
          case 27:
            return this.dismissLauncher();
          case 13:
          case 97:
          case 65:
          case 1:
            await this.launchRow(launch.selected);
            break;
          case 9:
            this.moveLauncher(true, true);
            break;
          case 106:
          case 14:
            this.moveLauncher(true, false);
            break;
          case 107:
          case 16:
            this.moveLauncher(false, false);
            break;
          case 116:
            await this.launchRow("terminal");
            break;

          case 119:
            this.openWorktrees();
            break;
          case 47:
            this.expandResume(true);
            break;
          case 121:
            if (!launch.managing) {
              const row = launch.selected;
              this.toggleLauncherYolo(row);
            }
            break;
          case 117:
            await this.trackLauncherUsage(launch.selected);
            break;
          default:
            if (byte >= 48 && byte <= 57) {
              const row = launch.shortcutRow(byte);
              if (row !== null) await this.launchRow(row);
            } else {
              const provider = keyAgent(byte);
              if (provider && !launch.managing && launch.shown(Row.of(provider))) await this.launchAgent(provider);
            }
        }
        return;
      }
    }
    if (this.agent_picker) {
      switch (byte) {
        case 27: {
          const back = this.agent_picker.back;
          this.closeMenu();
          if (back) {
            this.giveKeyboard({ sidebar: back });
            this.revealCursor(this.sidebarEntries());
          }
          break;
        }
        case 13:
          this.acceptAgentPicker();
          break;
        case 9:
        case 14:
          this.moveAgentPicker(true);
          break;
        case 16:
          this.moveAgentPicker(false);
          break;
        default:
          this.agent_picker.query.key(byte);
          this.pickerEntries();
      }
      this.dirty = true;
      return;
    }
    // Before the sidebar's keys: the workspaces drawer keeps the sidebar focused while its field is open.
    if (this.inline_rename) return this.inlineKey(byte);
    if (!literal && (await this.agentSelectionKey({ codepoint: byte, mods: {} }))) return;
    if (this.sidebar_focus && !this.prefix) {
      switch (byte) {
        case 27:
          if (!this.agent_selection.escape()) this.leaveSidebar();
          this.captureAgentSelection();
          break;
        case 13:
          await this.openSidebarRow(false);
          break;
        case 47:
          if (this.sidebar_focus.searches()) this.searchSidebar();
          break;
        case 106: // j
          await this.steerSidebar("down");
          break;
        case 107: // k
          await this.steerSidebar("up");
          break;
      }
      this.dirty = true;
      return;
    }
    if (this.port_menu) {
      const links = this.port_menu;
      switch (byte) {
        case 27:
          this.closeMenu();
          break;
        case 106:
        case 9:
          this.movePortMenu(true);
          break;
        case 107:
          this.movePortMenu(false);
          break;
        case 13:
          const ws = this.portWorkspaceEntry(links.workspace),
            machine = this.portMachine(ws);
          if (machine) {
            const url = sidebar.workspaceUrl(ws, links.selected);
            if (url !== null) {
              this.openLink(url, machine);
              this.closeMenu();
            }
          }
          break;
        default:
          break;
      }
      return;
    }
    this.sidebar_drag = null;
    this.clicks.reset();
    this.cancelWorkspaceDrag();
    if (this.agent_drag) {
      this.agent_drag.cancelled = true;
      this.agent_drag.drop = null;
      this.agent_drag.preview = null;
      this.dirty = true;
    }
    this.cancelDividers();
    if (this.tab_menu) {
      const context = this.tab_menu;
      switch (byte) {
        case 27:
          if (context.selection !== null) this.closeAgentSelectionMenu();
          else this.closeMenu();
          break;
        case 13: {
          const item = context.highlightedItem();
          if (item) await this.tabMenuAction(item);
          break;
        }
        case 106:
        case 9:
          this.moveTabMenu(true);
          break;
        case 107:
          this.moveTabMenu(false);
          break;
        default: {
          const item = context.itemFor(byte);
          if (item) await this.tabMenuAction(item);
        }
      }
      return;
    }
    if (this.search_mode) {
      if (byte === 27) {
        this.search_mode = false;
        this.message = "";
      } else if (byte === 13) {
        this.search_mode = false;
        this.search_skip = 0;
        this.message = "";
        const p = this.focused();
        if (p && !(await p.terminal.search(Buffer.from(this.search_text).toString(), 0)))
          this.notice(i18n.t` No matches`);
      } else if (byte === 127) {
        this.search_text.pop();
      } else if (byte >= 32 && byte < 127 && this.search_text.length < 128) {
        this.search_text.push(byte);
      }
      if (this.search_mode) this.message = (i18n.t`/` + Buffer.from(this.search_text).toString()).slice(0, 512);
      this.dirty = true;
      return;
    }
    if (this.name_dialog) {
      this.fitNameDialog();
      switch (this.name_dialog.key(byte)) {
        case "save":
          this.finishName(true);
          break;
        case "cancel":
          this.finishName(false);
          break;
        default:
          break;
      }
      this.dirty = true;
      return;
    }
    if (this.resize_mode) {
      const dir = direction(byte);
      if (dir) await this.perform({ name: "resize", value: dir });
      else this.closeMenu();
      return;
    }
    if (this.prefix) {
      if (this.help_visible && (byte === 14 || byte === 16)) {
        this.help.move(byte === 14, 1);
        this.dirty = true;
        return;
      }
      if (this.help_visible && byte === 116) {
        this.help.play(Date.now());
        return;
      }
      this.prefix = false;
      this.dirty = true;
      const act = bindings.lookup(this.prefs.bindings(), true, byte, {});
      if (act) await this.runPrefixed(act, false);
      return;
    }
    if (!this.copy_mode && !literal) {
      const act = bindings.lookup(this.prefs.bindings(), false, byte, {});
      if (act) return this.invoke(act);
    }
    if (this.reviewKeys() && !this.copy_mode) {
      const k = this.reviewByte(byte);
      if (k) await this.reviewKey(k);
      return;
    }
    if (this.copy_mode) {
      const p = this.focused();
      switch (byte) {
        case 107:
          this.scroll(-1);
          break;
        case 106:
          this.scroll(1);
          break;
        case 21:
          this.scroll(-10);
          break;
        case 4:
          this.scroll(10);
          break;
        case 103:
          if (p) {
            p.terminal.scrollViewport("top");
            this.dirty = true;
          }
          break;
        case 71:
          if (p) {
            p.terminal.scrollViewport("bottom");
            this.dirty = true;
          }
          break;
        case 121:
        case 13:
          if (p) this.copyPane(p);
          break;
        case 47:
          this.search_mode = true;
          this.search_text = [];
          this.notice(i18n.t`/`);
          break;
        case 110:
        case 78:
          if (p) {
            const needle = Buffer.from(this.search_text).toString();
            if (byte === 110) this.search_skip += 1;
            else this.search_skip = sat(this.search_skip, 1);
            if (!(await p.terminal.search(needle, this.search_skip))) {
              this.search_skip = 0;
              await p.terminal.search(needle, 0);
            }
            this.dirty = true;
          }
          break;
        case 113:
        case 27:
          this.copy_mode = false;
          if (p) {
            p.terminal.scrollViewport("bottom");
            p.terminal.clearSelection();
          }
          this.dirty = true;
          break;
        default:
          break;
      }
      return;
    }
    if (this.typeOpening([byte])) return;
    if (byte === 27 && this.retryPending()) return this.perform({ name: "cancel-retry" });
    const p = this.focused();
    if (p) {
      // A key that never reaches the agent doesn't answer it.
      if (this.dropping_input) return;
      this.sendInput(p.terminal, [byte]);
      acknowledge(p.agent.observation, p.agent.observation.completed);
      p.agent.attention = "none";
      // Ctrl+V asks an agent to paste an image from its own machine.
      if (byte === 22 && p.agent.provider !== null) this.imageHint("ctrl");
    } else if (!this.current().id && (byte === 13 || byte === 32)) await this.perform({ name: "new-workspace" });
  }
  /** Alt+Enter and Alt's edits from a legacy terminal, which the prompt reads
   * as sequences where other menus take a lone Esc. */
  private promptAlt(rest: number[]): boolean {
    return this.prompt.open && !this.prefix && keys.parse(latin1(rest.slice(0, 2))) !== null;
  }
  /** The keyboard's owner when a paste begins, in `key`'s order. */
  private pasteTarget(): Paste {
    if (this.archive_dialog) return "discard";
    if (this.signin) return "signin";
    if (this.prompt.open) return "prompt";
    if (this.worktreeDetail() !== null) return "discard";
    if (this.agent_launcher)
      return (this.agent_launcher.managing && this.agent_launcher.manager.typing()) ||
        this.agent_launcher.worktree.mode === "open" ||
        this.resumeSearching()
        ? "launcher"
        : "discard";
    if (this.corgi_setup?.managing()) return this.corgi_setup.agents!.manager.typing() ? "setup" : "discard";
    if (this.corgi_setup?.inputField()) return "setup";
    if (this.agent_picker) return "picker";
    if (this.editingName()) return "name";
    if (this.reviewKeys() && this.review.typing) return "review";
    if (this.hasMenu() || this.reviewKeys()) return "discard";
    // A pane still opening takes no pastes, nor one whose machine drops input.
    if (this.openingFocus() || this.dropping_input) return "discard";
    const p = this.focused();
    return p ? { pane: p.id } : "discard";
  }
  /** The launcher's resume list is taking a search. */
  private resumeSearching(): boolean {
    const launch = this.agent_launcher;
    return launch !== null && launch.resume_view.focused && !launch.managing && launch.resume_view.searching;
  }
  /** The text box that has the keyboard, which cmd+c and cmd+x copy from. */
  private textField(): textArea.TextArea | null {
    // The prompt takes the keys while it's open, as `input` sends them.
    if (this.prompt.open && !this.prefix) return this.prompt.textField();
    const launch = this.agent_launcher;
    if (launch) {
      if (this.resumeSearching()) return launch.resume_view.query.area;
      const c = launch.worktree;
      if (c.mode === "open") return c.input().area;
      return launch.managing && launch.manager.typing() ? launch.input().area : null;
    }
    if (this.corgi_setup) {
      const manager = this.corgi_setup.managing() ? this.corgi_setup.agents!.manager : null;
      return manager ? (manager.typing() ? manager.input().area : null) : (this.corgi_setup.inputField()?.area ?? null);
    }
    if (this.agent_picker) return this.agent_picker.query.area;
    if (this.inline_rename) return this.inline_rename.field.area;
    if (this.name_dialog) {
      const d = this.name_dialog;
      return d instanceof newWorkspace.Dialog && d.browser.focused ? d.browser.field.area : d.area;
    }
    return this.reviewKeys() ? this.review.typingArea() : null;
  }
  private pastePane(): Pane | null {
    const target = this.input_state.paste;
    return target !== null && typeof target === "object" ? this.pane(target.pane) : null;
  }
  /** A paste from the host's clipboard listed `listing`: read what it
   * brings for the keyboard's owner. */
  async pasteEvent(listing: string): Promise<void> {
    const clipboard = this.host.clipboard;
    if (!clipboard) return;
    this.closePasteCard();
    const target = this.pasteTarget();
    if (target === "discard") return;
    if (typeof target === "object" && this.pane(target.pane)?.terminal.pasting()) return this.pasteRefused();
    // A program that takes paste events gets the clipboard itself.
    const types = hostClipboard.relayTypes(listing);
    if (typeof target === "object" && types.length > 0) {
      const p = this.pane(target.pane);
      if (p && p.terminal.pasteEvents()) {
        if (clipboard.relay(types, Date.now()))
          this.expectPaste(
            target,
            types.some(type => type !== "text/plain"),
          );
        else this.notice(hostClipboard.Failure.message("busy"));
        return;
      }
    }
    // A pane takes an image as its path; the prompt, as an image.
    const choice = hostClipboard.choose(listing, typeof target === "object" || target === "prompt");
    if (choice === "nothing") return;
    if ("read" in choice) {
      if (clipboard.request(choice.read, Date.now())) this.expectPaste(target, choice.read !== "text/plain");
      else this.notice(hostClipboard.Failure.message("busy"));
    } else this.notice(hostClipboard.Failure.message(choice.refuse));
  }
  private expectPaste(target: Paste, image: boolean): void {
    this.paste_target = target;
    this.paste_progress =
      this.connection.image && image && typeof target === "object" ? new pasteProgress.State(target.pane) : null;
  }
  /** `path` on `machine`, which a remote one needs sent to it first. */
  private async uploadImage(
    path: string,
    mime: string,
    progress: pasteProgress.State | null,
    machine = this.machine,
  ): Promise<string> {
    const upload = machine.connection.image;
    if (!upload) return path;
    const result = await upload(path, mime, (received, total) => {
      if (progress && this.paste_progress === progress) {
        progress.update(received, total);
        this.dirty = true;
      }
    });
    if (progress && this.paste_progress === progress) {
      progress.phase = "attaching";
      this.dirty = true;
    }
    return result;
  }
  /** The paste the host clipboard was asked for won't come: its connection
   * or the input it was typed into went first. Its progress goes with it. */
  pasteDropped(): void {
    this.paste_target = null;
    this.paste_progress = null;
    this.dirty = true;
  }
  /** Pastes what the host clipboard brought, uploading an image first. The
   * viewer doesn't wait; the promise settles once the paste is done. */
  pasteResult(result: hostClipboard.Result): Promise<void> {
    const target = this.paste_target;
    if (target === null) return Promise.resolve();
    this.paste_target = null;
    const progress = this.paste_progress;
    // A pane's id means another pane once a different machine, or another
    // daemon on this one, is shown.
    const machine = this.machine,
      runtime = machine.runtime,
      shown = () => this.machine === machine && machine.runtime === runtime;
    return this.tasks.run(async lane => {
      try {
        if ("text" in result) this.pasteClipboardText(target, result.text);
        else if ("path" in result) {
          const mime = hostClipboard.imageType(result.path);
          if (!mime) this.notice(hostClipboard.Failure.message("unsupported_image"));
          else {
            // The prompt's image goes to the machine its conversation runs on,
            // and only to that conversation: one changed meanwhile doesn't get it.
            if (target === "prompt") {
              const owner = this.promptMachine(),
                session = this.prompt.conversation.session,
                path = await this.uploadImage(result.path, mime, progress, owner);
              if (this.promptMachine() === owner && this.prompt.conversation.session === session)
                this.promptImage(path);
            } else {
              const path = await this.uploadImage(result.path, mime, progress);
              if (shown()) this.pasteText(target, path, false);
            }
          }
        } else if ("relay" in result) await this.relayPaste(target, result.relay, progress, lane, shown);
        else this.notice(hostClipboard.Failure.message(result.failed));
        if (progress && this.paste_progress === progress) {
          if ("failed" in result) progress.finish(false);
          else if ("path" in result || ("relay" in result && result.relay.image))
            progress.finish(shown() && this.pane(progress.pane) !== null);
          else this.paste_progress = null;
          this.dirty = true;
        }
      } catch (error) {
        if (progress && this.paste_progress === progress) {
          progress.finish(false);
          this.dirty = true;
        }
        throw error;
      }
    });
  }
  /** A pasted image becomes a chip on the prompt's next message. */
  private promptImage(path: string): void {
    const mime = hostClipboard.imageType(path);
    if (!mime) return this.notice(hostClipboard.Failure.message("unsupported_image"));
    this.prompt.attachImage(path, mime);
    this.dirty = true;
  }
  /** Cmd+V or Ctrl+V in the prompt with no text to paste: the image on this
   * machine's clipboard, read here. Over SSH that clipboard isn't the user's,
   * so only a terminal that sends paste events brings one. */
  private async promptClipboardImage(): Promise<void> {
    const folder = this.host.clipboard?.folder;
    if (this.remote_links || !folder)
      return this.notice(i18n.t`Over SSH, images paste only from terminals that send them`);
    const path = await promptAttach.clipboardImage(folder, Date.now());
    if (path) this.promptImage(path);
    else this.notice(i18n.t`No image on the clipboard`);
  }
  private pasteClipboardText(target: Paste, text: string): void {
    // The check Ghostty makes before a paste reaches Corgi.
    if (!viewerNative.isSafePaste(text)) return this.notice(i18n.t`Paste refused: it contains an end-of-paste marker`);
    // The clipboard's answer to a paste that was taken when it came.
    this.pasteText(target, text, false);
  }
  /** Has the daemon offer the clipboard in the program's own paste event,
   * or pastes it as text or an image's path when the daemon can't. */
  private async relayPaste(
    target: Paste,
    relayed: hostClipboard.Relay,
    progress: pasteProgress.State | null,
    lane: tasks.Lane,
    shown: () => boolean,
  ): Promise<void> {
    const p = typeof target === "object" ? this.pane(target.pane) : null;
    if (p?.terminal.pasting()) return this.pasteRefused();
    // The pane takes no other paste until the daemon answers this one.
    const sent = p?.terminal.pasteOut();
    let pasted = false;
    try {
      // An image goes to its machine first; one that didn't get there can't be pasted.
      if (relayed.image && this.connection.image)
        relayed = {
          ...relayed,
          image: { ...relayed.image, path: await this.uploadImage(relayed.image.path, relayed.image.mime, progress) },
        };
      const encoded = relayed.text !== null ? Buffer.from(relayed.text).toString("base64") : null;
      try {
        const reply = await lane.call("pane.paste", {
          pane: typeof target === "object" ? target.pane : 0,
          text: encoded,
          image: relayed.image ? { mime: relayed.image.mime, path: relayed.image.path } : null,
        });
        pasted = reply.pasted;
      } catch (error) {
        // Typed instead only if it never went: one that may have run isn't sent twice.
        if (lost(error) && !errors.is(error, "StaleConnection")) throw error;
      }
    } finally {
      sent?.();
    }
    if (pasted || !shown()) return;
    if (relayed.text !== null) return this.pasteClipboardText(target, relayed.text);
    if (relayed.image) return this.pasteText(target, relayed.image.path, false);
  }
  /** A paste a pane refused, since its last is still on its way. */
  private pasteRefused(): void {
    this.notice(i18n.t` Still sending the last paste; paste again once it lands`);
  }
  /** Pastes `text` as the host terminal would have: control characters
   * become spaces, and a pane gets it bracketed if it asked to be. */
  /** `typed` as `sendInput` takes it. */
  private pasteText(target: Paste, text: string, typed = true): void {
    this.input_state.active = true;
    this.dirty = true;
    if (typeof target === "object") {
      const p = this.pane(target.pane);
      if (!p) return this.notice(i18n.t`The pane closed before the paste arrived`);
      if (!p.terminal.pasteStart()) return this.pasteRefused();
      try {
        this.sendInput(p.terminal, viewerNative.encodePaste(text, p.terminal.bracketedPaste()), typed);
      } finally {
        p.terminal.pasteEnd();
      }
    } else if (target === "prompt") {
      this.prompt.paste(viewerNative.encodePaste(text, true, 1).toString());
    } else {
      void this.pasteBytes(target, viewerNative.encodePaste(text, true, 1));
    }
  }
  /** Explains, over SSH, why a key that usually pastes an image didn't.
   * Opens the card over the focused pane when `pressed` was likely an
   * attempt to paste an image that can't work over SSH. A local agent
   * reads this machine's clipboard on its own Ctrl+V. */
  private imageHint(pressed: hostClipboard.Key): boolean {
    if (!this.remote_links) return false;
    const clipboard = this.host.clipboard;
    if (!clipboard) return false;
    const p = this.focused();
    if (!p) return false;
    const agent = p.agent.provider ? adapter(p.agent.provider).name : i18n.t`The program`;
    let host = i18n.t`this machine`;
    try {
      const full = hostname();
      host = full.slice(0, full.includes(".") ? full.indexOf(".") : full.length);
    } catch {}
    const found = clipboard.notice(pressed, agent, host);
    if (!found) return false;
    this.paste_card = { pane: p.id, notice: found, pressed: false, copied: false };
    this.dirty = true;
    return true;
  }
  /** `cardEffect`, except on the card's links. Over SSH the terminal opens
   * a link on Cmd-click and swallows that release; a plain click's release
   * reaches Corgi, which copies the link instead. */
  private cardInput(seq: string): CardEffect {
    const card = this.paste_card;
    if (!card) return "keep";
    if (!seq.startsWith("\x1b[<")) return cardEffect(seq);
    const fields = seq.slice(3, seq.length - 1).split(";");
    const button = parseU16(fields[0] ?? "");
    const xs = parseU16(fields[1] ?? "");
    const ys = parseU16(fields[2] ?? "");
    if (button === null || xs === null || ys === null) return "keep";
    const x = sat(xs, 1);
    const y = sat(ys, 1);
    const at = this.cardPlacement();
    const on_link = at !== null && pasteCard.linkAt(card.notice, at, x, y);
    if ((button & 32) !== 0) return "keep";
    if (seq[seq.length - 1] === "m") {
      if (!card.pressed) return "keep";
      card.pressed = false;
      if (on_link) {
        this.copyQuietly(hostClipboard.download_url);
        card.copied = true;
        this.dirty = true;
      }
      return "capture";
    }
    if ((button & 3) === 0 && button < 64 && on_link) {
      card.pressed = true;
      return "capture";
    }
    return "close";
  }
  private cardPlacement(): pasteCard.Placement | null {
    const card = this.paste_card;
    if (!card) return null;
    const p = this.focused();
    if (!p || p.id !== card.pane) return null;
    return pasteCard.locate(this.layoutView(), this.runtime.panes, this.area(), card.notice);
  }
  private closePasteCard(): void {
    if (this.paste_card === null) return;
    this.paste_card = null;
    this.dirty = true;
  }
  private async pasteBytes(target: Paste, bytes: number[] | Uint8Array): Promise<void> {
    if (typeof target === "object") {
      const p = this.pane(target.pane);
      if (p) this.sendInput(p.terminal, bytes);
      return;
    }
    switch (target) {
      // Its owner can close mid-paste, when a snapshot removes the target.
      case "launcher":
        if (this.resumeSearching()) {
          for (const byte of bytes) this.agent_launcher!.resume_view.query.pasteByte(byte);
          this.agent_launcher!.resume_view.home();
        } else if (this.agent_launcher) {
          const launch = this.agent_launcher,
            c = launch.worktree;
          if (launch.managing) {
            const model = launch.manageModel();
            for (const byte of bytes) launch.manager.paste(byte, model);
          } else if (c.mode === "open" && c.focus === "from") {
            c.search(from => {
              for (const byte of bytes) from.pasteByte(byte);
            });
          } else if (c.mode === "open") {
            c.edit(field => {
              for (const byte of bytes) field.pasteByte(byte === 32 ? 45 : byte);
            });
          } else for (const byte of bytes) launch.input().pasteByte(byte);
        }
        break;
      case "setup":
        for (const byte of bytes) this.corgi_setup?.paste(byte);
        break;
      case "picker":
        if (this.agent_picker) {
          for (const byte of bytes) if (byte >= 32 && byte < 127) this.agent_picker.query.key(byte);
          this.pickerEntries();
        }
        break;
      case "name":
        if (this.inline_rename) {
          const open = this.inline_rename,
            before = open.field.raw();
          for (const byte of bytes) open.field.pasteByte(byte);
          this.inlineEdited(open, before);
        } else if (this.name_dialog) {
          this.fitNameDialog();
          for (const byte of bytes) this.name_dialog.pasteByte(byte);
        }
        break;
      case "signin":
        await this.signin?.input(Uint8Array.from(bytes));
        break;
      case "review":
        for (const byte of bytes) this.review.pasteByte(byte);
        break;
      case "prompt":
        for (const byte of bytes) this.prompt.pasteByte(byte);
        break;
      case "discard":
        break;
    }
  }
  /** Delivery can end while the host decoder still drains the paste. */
  cancelPaste(): void {
    this.pastePane()?.terminal.pasteAbort();
    if (this.input_state.paste === "prompt") this.prompt.pasteAbort();
    this.input_state.paste = null;
  }
  /** Invalidates a suspended input batch as well as keys not yet processed. */
  cancelInput(): void {
    const { attached, watched } = this.input_state;
    // A paste cut off here would otherwise never end.
    this.cancelPaste();
    this.input_state = Object.assign(new InputState(), { attached, watched });
  }
  /** Routes input; `dropped` says it came while its machine dropped input. */
  async input(data: readonly Input[], current = () => true, dropped = false): Promise<void> {
    this.dropping_input = dropped;
    try {
      await this.route(data, current);
    } finally {
      this.dropping_input = false;
    }
  }
  /** Whether a mouse batch can coalesce consecutive hovers or wheel ticks
   * directly into the sidebar/pane fast path without skipping overlay logic. */
  private canCoalesceMouse(): boolean {
    const cl = this.input_state;
    return (
      !this.hasMenu() &&
      !this.name_dialog &&
      !this.corgi_setup &&
      !this.signin &&
      !this.moonlander &&
      !this.onboarding &&
      !this.inline_rename &&
      !this.prompt.open &&
      !this.review.open &&
      !this.gesture &&
      !this.agent_drag &&
      !this.workspace_drag &&
      !this.sidebar_drag &&
      !this.review_drag &&
      !cl.tab_drag &&
      !cl.divider &&
      !cl.port_click &&
      !this.link_press &&
      this.file_press === null &&
      this.worktreeDetail() === null &&
      this.resourceDetail() === null &&
      this.gitWorkspace() === null &&
      this.git_hover === null &&
      this.menu_hover === null &&
      !this.link_tooltip.target?.file &&
      !this.linkCard() &&
      !this.fileCard() &&
      this.runtime.startup_waits.length === 0
    );
  }
  private async route(data: readonly Input[], current: () => boolean): Promise<void> {
    if (!current()) return;
    const cl = this.input_state,
      machine = this.machine;
    const active = () => cl === this.input_state && machine === this.machine && cl.attached && current();
    if (data.length) cl.active = true;
    for (let i = 0; i < data.length; i++) {
      if (!active()) return;
      let input = data[i],
        steps = 1;
      if (input.kind === "mouse" && !input.mouse.release && i + 1 < data.length && this.canCoalesceMouse()) {
        const { button, x, y } = input.mouse;
        if (button === 35 && !this.clicks.pending(milliTimestamp())) {
          let moved_away = false;
          while (i + 1 < data.length) {
            const next = data[i + 1];
            if (next.kind !== "mouse" || next.mouse.release || next.mouse.button !== 35) break;
            if (input.mouse.x !== next.mouse.x || input.mouse.y !== next.mouse.y) moved_away = true;
            input = next;
            i += 1;
          }
          // Leaving and returning to the same cell in one batch still moved
          // the pointer, so re-arm hover instead of treating it as stationary.
          if (moved_away && this.pointer && this.pointer.x === input.mouse.x && this.pointer.y === input.mouse.y)
            this.pointer = null;
        } else if (button === 64 || button === 65) {
          while (i + 1 < data.length) {
            const next = data[i + 1];
            if (
              next.kind !== "mouse" ||
              next.mouse.release ||
              next.mouse.button !== button ||
              next.mouse.x !== x ||
              next.mouse.y !== y
            )
              break;
            steps += 1;
            i += 1;
          }
        }
      }
      cl.key_link =
        input.kind === "key" || input.kind === "text"
          ? (this.pointedLinkCard() ?? (this.prefix ? cl.key_link : null))
          : null;
      try {
        await this.inputEvent(input, active, steps);
      } catch (error) {
        cl.key_link = null;
        if (cl !== this.input_state) throw error;
        const pasting = cl.paste !== null;
        this.cancelPaste();
        cl.paste = pasting ? "discard" : null;
        // Failed paste delivery still consumes its end before subsequent typing.
        const end = pasting ? data.findIndex((input, at) => at >= i && input.kind === "paste_end") : -1;
        if (end >= 0) {
          cl.paste = null;
          await this.route(data.slice(end + 1), current);
        }
        throw error;
      } finally {
        if (!this.prefix) cl.key_link = null;
      }
    }
  }
  private async textInput(buf: number[], current: () => boolean): Promise<void> {
    let used = 0;
    while (used < buf.length && current()) {
      // A text input can contain several keys. Only the first and its prefix share the card.
      if (used > 0 && !this.prefix) this.input_state.key_link = null;
      const byte = buf[used];
      if (byte >= 128) {
        const decoded = keyboard.textKey(buf.slice(used, used + 4));
        if (decoded.length === 0) decoded.length = 1;
        if (decoded.key && (await this.helpKey(decoded.key))) {
          used += decoded.length;
          continue;
        }
        if (
          decoded.key &&
          ((this.signin && (await this.signinPrefix(decoded.key.codepoint, decoded.key))) ||
            (!this.signin && ((await this.setupPrefix(decoded.key)) || (await this.prefixKey(decoded.key)))))
        ) {
          this.dirty = true;
          used += decoded.length;
          continue;
        }
        if (decoded.key && (await this.agentSelectionKey(decoded.key))) {
          used += decoded.length;
          continue;
        }
        if (
          decoded.key &&
          !this.onboarding &&
          !this.editingName() &&
          !this.copy_mode &&
          (this.prefix || !this.hasMenu())
        ) {
          const act = bindings.lookup(this.prefs.bindings(), this.prefix, decoded.key.codepoint, decoded.key.mods);
          if (act) {
            if (this.prefix) await this.runPrefixed(act, false);
            else await this.invoke(act);
            used += decoded.length;
            continue;
          }
        }
        if (this.prefix) this.prefix = false;
        else for (let i = used; i < used + decoded.length; i++) await this.key(buf[i], true);
        used += decoded.length;
        continue;
      }
      const card_action = this.linkCardKey({ codepoint: byte, mods: {} });
      if (card_action) {
        await this.perform(card_action);
        used += 1;
        continue;
      }
      this.closePasteCard();
      this.pinWorktreeInput(String.fromCharCode(byte));
      const opened = this.pinResourceInput(String.fromCharCode(byte)) || this.pinGitInput(String.fromCharCode(byte));
      this.link_tooltip.cancel();
      this.dirty = true;
      if (opened) {
        used += 1;
        continue;
      }
      await this.key(byte);
      used += 1;
    }
  }
  private async inputEvent(input: Input, current: () => boolean, steps = 1): Promise<void> {
    const cl = this.input_state;
    if (input.kind === "paste") {
      if (cl.paste !== null && cl.paste !== "discard") {
        this.closePasteCard();
        this.link_tooltip.cancel();
        this.dirty = true;
        await this.pasteBytes(cl.paste, Array.from(input.bytes));
      }
      return;
    }
    if (input.kind === "paste_start" || input.kind === "paste_end") {
      if (input.kind === "paste_start") {
        this.closePasteCard();
        this.endSigninExit();
        this.pinWorktreeInput(keys.paste_start);
        this.link_tooltip.cancel();
        this.dirty = true;
        cl.paste = this.pasteTarget();
        const target = this.pastePane();
        if (target && !target.terminal.pasteStart(true)) {
          cl.paste = "discard";
          this.pasteRefused();
        }
      }
      if (cl.paste === "prompt") {
        if (input.kind === "paste_start") this.prompt.pasteStart();
        else this.prompt.pasteEnd();
        this.dirty = true;
      }
      const pane = this.pastePane();
      if (cl.paste === "signin") await this.signin?.input(input.bytes);
      else if (pane && pane.terminal.bracketedPaste()) this.sendInput(pane.terminal, Array.from(input.bytes));
      if (input.kind === "paste_end") {
        pane?.terminal.pasteEnd();
        cl.paste = null;
      }
      return;
    }
    if (input.kind === "text") return this.textInput(Array.from(input.bytes), current);
    if (input.bytes.length === 1 && input.bytes[0] === 27) {
      const close = this.linkCardKey({ codepoint: 27, mods: {} });
      if (close) return this.perform(close);
      this.pinWorktreeInput("\x1b");
      this.link_tooltip.cancel();
      this.dirty = true;
      await this.key(27);
      return;
    }
    if (input.kind === "key" && (await this.agentSelectionKey(input.key))) return;
    if (
      input.kind === "key" &&
      input.key.mods.alt &&
      input.bytes[1] !== 0x5b &&
      input.bytes[1] !== 0x4f &&
      !keys.same(input.key, keymap.prefixKey(this.prefs.prefix)) &&
      !this.help_visible &&
      !this.corgi_setup?.after_prefix &&
      !(this.signin && this.prefix) &&
      (this.hasMenu() || this.editingName()) &&
      !this.promptAlt(Array.from(input.bytes))
    ) {
      await this.key(27);
      await this.textInput(Array.from(input.bytes.subarray(1)), current);
      return;
    }
    let seq = Array.from(input.bytes);
    if (this.paste_card !== null) {
      const effect = this.cardInput(latin1(seq));
      if (effect === "close") this.closePasteCard();
      else if (effect === "dismiss") {
        this.closePasteCard();
        return;
      } else if (effect === "capture") {
        return;
      }
    }
    const card_action = input.kind === "key" ? this.linkCardKey(input.key) : null;
    if (card_action) return this.perform(card_action);
    if (input.kind !== "mouse") {
      this.endSigninExit();
      this.pinWorktreeInput(latin1(seq));
      const opened = this.pinResourceInput(latin1(seq)) || this.pinGitInput(latin1(seq));
      this.link_tooltip.cancel();
      this.dirty = true;
      if (opened) {
        return;
      }
    }
    const key_event = input.kind === "key" ? input.key : null;
    if (key_event && (await this.helpKey(key_event))) {
      return;
    }
    if (key_event && this.signin) {
      // Its agent gets keys as its terminal asked for them; the frame reads them plain.
      const s = this.signin,
        plain = viewerNative.encodeKey(null, key_event);
      if (await this.signinPrefix(plain.length === 1 ? plain.charCodeAt(0) : key_event.codepoint, key_event)) {
        this.dirty = true;
        return;
      }
      if (s.typing && plain !== "\x03" && plain !== "\x11") s.send(viewerNative.encodeKey(s.child!.handle, key_event));
      else await s.input(plain);
      this.dirty = true;
      return;
    }
    if (key_event) {
      if ((await this.setupPrefix(key_event)) || (await this.prefixKey(key_event))) {
        return;
      }
      // Ghostty passes its paste key on only when it had no text
      // to paste. Over SSH it can't be pasted here: say why.
      const pressed = hostClipboard.pasteKey(key_event);
      // Ghostty passes its paste key on when there was no text: an image, perhaps.
      if (pressed !== null && this.prompt.open && !this.prefix) {
        await this.promptClipboardImage();
        return;
      }
      if (pressed !== null && this.imageHint(pressed)) {
        return;
      }
      const repeated = bindings.repeat(this.prefs.bindings(), key_event);
      if (this.repeats(repeated)) {
        await this.invoke(repeated);
        return;
      }
      if (repeated === null) this.repeat_until = 0;
      // The prompt's own shortcut puts it away, as Prefix Space does.
      if (
        this.prompt.open &&
        !this.prefix &&
        bindings.chord(this.prefs.bindings(), false, key_event)?.name === "prompt"
      ) {
        await this.perform({ name: "prompt" });
        return;
      }
      if (
        this.onboarding === null &&
        !this.editingName() &&
        (this.prefix || (!this.hasMenu() && !this.copy_mode && !this.search_mode))
      ) {
        const act =
          bindings.chord(this.prefs.bindings(), this.prefix, key_event) ??
          (this.prefix ? bindings.lookup(this.prefs.bindings(), true, key_event.codepoint, key_event.mods) : null);
        if (act) {
          if (this.prefix) await this.runPrefixed(act, repeated !== null);
          else await this.invoke(act);
          return;
        }
        if (this.prefix && !this.help_visible) {
          this.prefix = false;
          return;
        }
      }
      // Resolve Corgi shortcuts before encoding for the child. A
      // Kitty Ctrl-B/Ctrl-T are otherwise invisible to the byte handlers.
      const owned = this.hasMenu() || this.editingName() || this.copy_mode || this.search_mode || this.reviewKeys();
      // Corgi's own text boxes read some keys in sequences legacy encoding can't make.
      const edit = owned ? keyboard.editSequence(key_event) : null;
      const legacy = Array.from(
        edit !== null ? Buffer.from(edit, "latin1") : Buffer.from(viewerNative.encodeKey(null, key_event)),
      );
      if (
        owned ||
        // With no workspace, Enter goes to the button that creates one.
        !this.current().id ||
        (legacy.length === 1 && bindings.lookup(this.prefs.bindings(), false, legacy[0], {}) !== null)
      ) {
        seq = legacy;
      } else if (this.openingFocus()) {
        // A pane still opening hasn't asked for any encoding yet.
        seq = legacy;
      } else if (legacy.length === 1 && legacy[0] === 27 && this.retryPending()) {
        // The pane would get Esc in its own encoding, past `key`.
        await this.perform({ name: "cancel-retry" });
        return;
      } else {
        const p = this.focused();
        if (p) seq = Array.from(Buffer.from(viewerNative.encodeKey(p.terminal.handle, key_event)));
      }
      if (seq.length === 0) {
        return;
      }
      if (seq.length === 1) {
        await this.key(seq[0], false, key_event);
        return;
      }
    }
    const text = latin1(seq);
    const parsed_key = keys.parse(text);
    // Cmd+C and cmd+X copy a text box's selection, as Ghostty passes them on when it has none;
    // cmd+X's cut and cmd+A's select all then go on to the box as its other edits do.
    if (parsed_key === "super_c" || parsed_key === "super_x") {
      const copied = this.textField()?.selectedText();
      if (copied) this.copyText(copied);
    }
    const again = bindings.repeatSequence(this.prefs.bindings(), text);
    if (parsed_key === "focus_in") {
      cl.watched = true;
    } else if (parsed_key === "focus_out") {
      this.cancelDock();
      cl.watched = false;
      this.moonlander?.release();
      if (this.agent_drag) this.agent_drag.cancelled = true;
      this.cancelWorkspaceDrag();
      this.pointer = null;
      this.dirty = true;
    } else if (input.kind === "mouse") await this.mouse(input.mouse, steps);
    else if (cl.tab_drag) {
      this.cancelDock();
    } else if (this.archive_dialog) {
      const action = this.archive_dialog.key(parsed_key ?? text);
      if (action) await this.perform(action);
    } else if (this.moonlander) {
      if (this.moonlander.sequence(text)) this.closeMoonlander();
      this.dirty = true;
    } else if (this.prompt.open && !this.prefix) await this.promptEffect(this.prompt.sequence(text));
    else if (this.repeats(again)) await this.invoke(again);
    else if (this.worktree_card.pinned) {
      if (parsed_key === "up") await this.perform({ name: "worktree-prev" });
      else if (parsed_key === "down") await this.perform({ name: "worktree-next" });
      else if (parsed_key === "delete") await this.perform({ name: "worktree-remove" });
    } else if (this.startup_card) {
      const act = this.startup_card.key(text);
      if (act) await this.perform(act);
    } else if (this.resource_card.pinned) {
      const act = this.resourceKey(text);
      if (act) await this.perform(act);
    } else if (this.git_card.pinned) {
      const act = this.gitKey(text);
      if (act) await this.perform(act);
    } else if (this.onboarding) {
      const wizard = this.onboarding;
      let done = false;
      try {
        done = await wizard.sequence(text, this.rpc());
      } catch (error) {
        wizard.fail(error as Error);
      }
      if (done) await this.finishOnboarding();
      this.dirty = true;
    } else if (this.prefix) {
      const act = bindings.prefixedSequence(this.prefs.bindings(), text);
      if (act) await this.runPrefixed(act, again !== null);
      else if (this.help_visible) await this.helpResult(this.help.sequence(text));
      this.dirty = true;
    } else if (this.inline_rename) {
      const open = this.inline_rename,
        before = open.field.raw();
      open.field.sequence(text);
      this.inlineEdited(open, before);
    } else if (this.scope_menu) {
      const current = this.agentListMode();
      if (parsed_key === "up" || parsed_key === "down")
        this.scope_menu.move(current, parsed_key === "down" ? 1 : -1, this.prefs.sidebar_sorts);
      else if (parsed_key === "left" || parsed_key === "right")
        this.scope_menu.horizontal(current, parsed_key === "left" ? -1 : 1, this.prefs.sidebar_sorts);
      this.dirty = true;
    } else if (this.sidebar_focus) {
      if (parsed_key === "up" || parsed_key === "down" || parsed_key === "left" || parsed_key === "right")
        await this.steerSidebar(parsed_key);
    } else if (this.agent_picker) {
      if (parsed_key === "up" || parsed_key === "shift_tab") this.moveAgentPicker(false);
      else if (parsed_key === "down") this.moveAgentPicker(true);
      else this.agent_picker.query.sequence(text);
    } else if (this.corgi_setup) {
      const setup = this.corgi_setup,
        s = this.runtime.inference,
        slider = setup.sliderKey(parsed_key, s, this.prefs);
      if (setup.managing()) {
        const launch = setup.agents!;
        await this.manageAction(launch.manager.sequence(text, launch.manageModel()));
      } else if (slider) await this.applySetup(slider);
      else if (setup.sequence(text)) {
        // The worktree folder field took it.
      } else if (parsed_key === "up" || parsed_key === "shift_tab") setup.move(false, s, this.host.prefs);
      else if (parsed_key === "down") setup.move(true, s, this.host.prefs);
      else if (parsed_key === "left" || parsed_key === "right")
        setup.horizontal(parsed_key === "right", s, this.host.prefs);
      this.dirty = true;
    } else if (this.agent_launcher) {
      const launch = this.agent_launcher;
      if (launch.worktree.mode === "open" && !launch.managing) {
        const c = launch.worktree;
        if (c.focus === "from" && parsed_key === "shift_tab") c.focus = "branch";
        else if (c.focus === "from" && (parsed_key === "up" || parsed_key === "down"))
          c.movePick(parsed_key === "up" ? -1 : 1);
        else if (c.focus === "from") c.search(from => from.sequence(text));
        else if (parsed_key === "up" || parsed_key === "down") c.move(launch.worktrees, parsed_key === "up" ? -1 : 1);
        else if (parsed_key === "shift_tab") {
          if (c.creating(launch.worktrees)) c.focusFrom();
          else c.move(launch.worktrees, -1);
        } else c.edit(field => field.sequence(text));
        this.dirty = true;
      } else if (launch.resume_view.focused && !launch.managing) {
        launch.pinned = true;
        if (parsed_key === "right" && !launch.resume_view.searching) await this.openManager();
        else this.resumeSequence(text, parsed_key);
      } else if (launch.managing) {
        await this.manageAction(launch.manager.sequence(text, launch.manageModel()));
      } else if (parsed_key === "right") {
        await this.openManager();
      } else if (parsed_key === "up") {
        this.moveLauncher(false, false);
      } else if (parsed_key === "down") {
        this.moveLauncher(true, false);
      } else if (text === "\x1b[H" || text === "\x1b[1~") {
        this.selectLauncher(launch.first());
      } else if (text === "\x1b[F" || text === "\x1b[4~") {
        this.selectLauncher("terminal");
      } else if (parsed_key === "shift_tab") {
        this.moveLauncher(false, true);
      } else if (!launch.pinned) {
        this.closeMenu();
        this.typeFocused(seq);
      }
    } else if (this.port_menu) {
      if (parsed_key === "up") this.movePortMenu(false);
      else if (parsed_key === "down") this.movePortMenu(true);
    } else if (this.tab_menu) {
      if (parsed_key === "up") this.moveTabMenu(false);
      else if (parsed_key === "down") this.moveTabMenu(true);
    } else if (this.menu() !== null) {
      if (parsed_key === "page_up") this.pageMenu(false);
      else if (parsed_key === "page_down") this.pageMenu(true);
    } else if (this.name_dialog) {
      this.fitNameDialog();
      this.name_dialog.sequence(text);
      this.dirty = true;
    } else if (this.reviewKeys()) {
      const named = parsed_key === null ? null : reviewNamed(parsed_key);
      if (named) await this.reviewKey({ named });
    } else if (this.copy_mode && parsed_key === "page_up") this.scroll(-20);
    else if (this.copy_mode && parsed_key === "page_down") this.scroll(20);
    else this.typeFocused(seq);
  }
  /** The daemon connection as onboarding calls it. */
  private rpc(): Pick<rpc.Connection, "call"> {
    return { call: (op, ...args) => call(this.connection, op, ...args) };
  }
  /** Columns the tab bar's tabs may take, left of its "+" button. */
  private tabSpace(): number {
    const area = this.area();
    return Math.max(0, area.x + area.w - this.sidebarFrame().tabX() - 3);
  }
  private scrollTabs(forward: boolean): void {
    const view = this.layoutView();
    const start = render.tabStart(view, this.tabSpace());
    this.nav().offset = forward ? Math.min(start + 1, render.maxTabStart(view, this.tabSpace())) : sat(start, 1);
    this.dirty = true;
  }
  /** Scrolls the tab bar to show the active tab whenever another one becomes active. */
  private revealTab(): void {
    const selection = this.nav();
    if (this.model().count === 0 || selection.revealed === selection.active) return;
    selection.offset = render.revealTab(this.layoutView(), this.tabSpace(), selection.active);
    selection.revealed = selection.active;
  }
  private validTabDrag(drag: TabDrag): boolean {
    if (this.hasMenu() || this.editingName() || (this.copy_mode && drag.dragging)) drag.cancelled = true;
    return drag.valid(
      this.current().id,
      this.model(),
      this.area(),
      this.width,
      this.height,
      this.sidebarView([]).tabX(),
    );
  }
  private cancelDock(): void {
    const drag = this.input_state.tab_drag;
    if (!drag) return;
    if (drag.workspace_id === this.current().id) {
      Object.assign(this.nav(), structuredClone(drag.before));
      this.nav().reconcile(this.model());
    }
    this.input_state.tab_drag = null;
    this.ui_mouse_down = true;
    this.dirty = true;
  }
  /** The undo and redo counts for the layout shown. A dock still waiting
   * shows a layout they don't name yet; they wait for it rather than go. */
  private dockingHistory() {
    const history = this.dock_history.get(this.current().id);
    if (history && history.revision === this.model().revision) return history;
    return { revision: this.model().revision, undo: 0, redo: 0 };
  }
  private commitDock(): void {
    const drag = this.input_state.tab_drag;
    if (!drag || !this.validTabDrag(drag) || !drag.plan || !drag.drop) return this.cancelDock();
    const workspace = this.current().id,
      plan = drag.plan,
      here = this.here();
    const command: CommandInput = {
      "layout.dock": {
        workspace,
        viewer: this.machine.viewer_id,
        expected: drag.revision,
        source: drag.source,
        drop: drag.drop,
        focus: drag.focus,
        selected: drag.before.tab().focus,
        cols: drag.area.w,
        rows: drag.area.h,
      },
    };
    // Consume the gesture; no release can repeat it.
    this.cancelDock();
    let revision = this.navigation.revision;
    const send = this.assume(command, kept => {
      if (kept) {
        // Counted from the history as it is now: an earlier dock may have
        // been answered since this one was dropped.
        const history = this.dock_history.get(workspace);
        this.dock_history.set(workspace, {
          revision: drag.revision + 1n,
          undo: Math.min(32, (history?.revision === drag.revision ? history.undo : 0) + 1),
          redo: 0,
        });
      } else if (here() && this.navigation.revision === revision) {
        // Refused, and the user is where the drop left them: back to where
        // the drag began.
        Object.assign(this.nav(), structuredClone(drag.before));
        this.nav().reconcile(this.model());
      }
    });
    if (plan.shell === null) this.focusPane(plan.focus);
    this.nav().tab().zoom = false;
    revision = this.navigation.revision;
    // A new shell's id is the daemon's to give: it opens like any new pane,
    // keeping what's typed for it until it's there.
    if (plan.shell !== null) this.open(async lane => (await send(lane)).pane);
    else this.later(async lane => void (await send(lane)));
  }
  private async restoreDock(direction: "undo" | "redo"): Promise<void> {
    this.cancelDock();
    const h = this.dockingHistory(),
      workspace = this.current().id;
    if (!h[direction]) return;
    const result = await this.execute(
      { "layout.history": { workspace, viewer: this.machine.viewer_id, expected: h.revision, direction } },
      () => {
        this.dock_history.set(workspace, {
          revision: h.revision + 1n,
          undo: h.undo + (direction === "undo" ? -1 : 1),
          redo: h.redo + (direction === "redo" ? -1 : 1),
        });
      },
    );
    this.focusPane(result.pane);
    this.nav().tab().zoom = false;
  }
  dockingPreview(): render.Docking | null {
    const drag = this.input_state.tab_drag;
    if (drag && !this.validTabDrag(drag)) this.cancelDock();
    const active = this.input_state.tab_drag;
    if (!this.model().count) return null;
    return {
      plan: active?.plan ?? null,
      drop: active?.drop ?? null,
      dragging: active?.dragging ?? false,
      cwd: active?.plan?.shell != null ? this.pane(active.focus)?.cwd || this.current().cwd : null,
      reason:
        active?.reason === "small"
          ? i18n.t`Not enough room for this split`
          : active?.reason === "edge"
            ? i18n.t`Choose an edge to split`
            : null,
    };
  }
  tabDropX(): number | null {
    const drag = this.input_state.tab_drag;
    return drag && this.validTabDrag(drag) && drag.plan ? drag.drop_x : null;
  }
  private cancelDividers(): void {
    if (this.input_state.divider) this.input_state.divider.cancelled = true;
  }
  private async mouse({ button, x, y, release }: Mouse, steps = 1): Promise<void> {
    const cl = this.input_state;
    if (cl.tab_drag) {
      const drag = cl.tab_drag;
      this.pointer = { x, y };
      if (!release && (button === 2 || button === 35 || button === 0)) {
        this.cancelDock();
        if (button !== 0) return;
        this.ui_mouse_down = false;
      } else {
        const valid = this.validTabDrag(drag);
        if (!valid) {
          this.cancelDock();
          return;
        }
        const wheel = !release && y === drag.area.y - 1 ? tabWheel(button) : null;
        if (wheel !== null) {
          this.scrollTabs(wheel);
          drag.dragging = true;
        }
        if (!release && button === 32 && (Math.abs(x - drag.start_x) >= 2 || Math.abs(y - drag.start_y) >= 1))
          drag.dragging = true;
        if (this.copy_mode && drag.dragging) {
          this.cancelDock();
          return;
        }
        drag.update(this.layoutView(), x, y, this.tabSpace(), milliTimestamp());
        if (release && (button & 3) === 0) {
          if (drag.dragging) await this.perform({ name: "dock" });
          else {
            const click =
              "tab" in drag.source
                ? y === drag.area.y - 1 &&
                  render.tabAt(this.layoutView(), this.tabSpace() + 3, x - drag.tabs_x) ===
                    this.model().tabIndex(drag.source.tab)
                : docking
                    .grips(this.layoutView(), this.area())
                    .some(h => h.pane === drag.focus && h.rect.contains(x, y));
            this.cancelDock();
            if (click) this.focusPane(drag.focus);
          }
          this.ui_mouse_down = false;
        }
        this.dirty = true;
        return;
      }
    }
    if (this.startup_card) {
      const rect = startupCard.geometry(this.width, this.height, this.runtime.startup_waits.length);
      if (!release && button === 0) {
        const act: Action | null = rect
          ? this.startup_card.hit(rect, this.runtime.startup_waits, x, y)
          : { name: "startup-close" };
        if (act) await this.perform(act);
      } else if (!release && (button === 64 || button === 65))
        await this.perform({ name: button === 65 ? "startup-next" : "startup-prev" });
      this.dirty = true;
      return;
    }
    const startup_bar = startupCard.banner(this.runtime.startup_waits, this.width, this.height, Date.now());
    if (!this.hasMenu() && !this.name_dialog && startup_bar?.rect.contains(x, y)) {
      this.pointer = { x, y };
      this.dirty = true;
      if (!release && button === 0) await this.perform({ name: "startup-waits" });
      return;
    }
    if (this.archive_dialog) {
      this.pointer = { x, y };
      this.dirty = true;
      const action: Action | null =
        button === 64 || button === 65
          ? { name: "archive-scroll", value: button === 64 ? "left" : "right" }
          : button === 0
            ? this.archive_dialog.view(this.width, this.height, this.area()).hit(x, y)
            : null;
      if (!release && action) await this.perform(action);
      return;
    }
    // Only a pane press can extend the series; any other press ends it,
    // and so does a drag off the series cell.
    const series = this.click_series;
    if (!release && (button & 32) === 0) this.click_series = null;
    else if (series && isDrag(button) && (x !== series.x || y !== series.y)) this.click_series = null;
    // A click ends a pick's highlight and a gesture whose release was lost.
    // A link open still waiting out the double-click window goes to a press
    // that may pick it instead; any other press opens it now.
    if (!release && isButton(button)) {
      this.rename_pending = null;
      // Only a third press on the double-click's cell keeps its copy waiting.
      if (!continuesSeries(series, button, x, y, milliTimestamp())) this.flushPendingCopy();
      this.clearPicked();
      this.dropGesture();
      // A press on the link itself starts its own click or double-click.
      const open = this.pending_open;
      this.pending_open = null;
      if (open && !this.pressesLink(open, x, y) && this.showsPane(open))
        this.openLink(open.url, open.machine, open.file);
    }
    if (!release && (button & 32) === 0) this.endSigninExit();
    // A double-click needs two left presses in a row on one sidebar row's
    // name line. Unheld motion (35) may wander along the line; leaving it,
    // a drag of the row (32), a wheel turn or any other press starts over.
    if (!release && (button === 32 || button === 35)) {
      const pending = this.clicks.pending(milliTimestamp());
      if (pending && !this.sidebarView(this.sidebarEntries()).onNameLine(pending, this.workspaceRows(), x, y))
        this.clicks.move();
    } else if (!release && (button & 64) !== 0) this.clicks.reset();
    else if (!release && button === 0) this.clicks.pressed();
    else if (!release && (button & 0xe0) === 0) this.clicks.reset();
    // The rename field's double-click ends the same way, except that unheld
    // motion never ends it.
    if (this.inline_rename && !release && button !== 0 && button !== 35) this.inline_rename.interrupt();
    if (this.signin) {
      if (await this.linkMouse(button, x, y, release)) return;
      this.moveHover(button, x, y, release);
      return this.signinMouse(button, x, y, release);
    }
    if (this.moonlander) {
      if (!release && button === 0 && this.moonlander.click(x, y)) this.closeMoonlander();
      this.dirty = true;
      return;
    }
    if (this.onboarding) {
      const wizard = this.onboarding;
      if (!release && button === 0) {
        let done = false;
        try {
          done = await wizard.click(this.width, this.height, x, y, this.rpc());
        } catch (error) {
          wizard.fail(error as Error);
        }
        if (done) await this.finishOnboarding();
      } else if (!release && (button & 64) !== 0) {
        if (wizard.step === "keymap") wizard.help.move((button & 1) !== 0, 3);
        else if ((button & 1) !== 0) wizard.picker.scroll += 3;
        else wizard.picker.scroll = sat(wizard.picker.scroll, 3);
      }
      this.dirty = true;
      return;
    }
    if (this.prefix && this.help_visible) {
      this.pointer = { x, y };
      if (!release && button === 0) {
        this.ui_mouse_down = true;
        await this.helpResult(this.help.click(x, y));
      } else if (!release && (button === 64 || button === 65)) this.help.move(button === 65, 3);
      if (release) this.ui_mouse_down = false;
      this.dirty = true;
      return;
    }
    // The prompt takes the pointer; a press outside its card closes it, and a drag selects.
    if (this.prompt.open) {
      this.pointer = { x, y };
      if ((button & 32) !== 0) {
        if ((button & 3) === 0 ? this.prompt.drag(x, y) : this.prompt.hover(x, y)) this.dirty = true;
        return;
      }
      if (!release && (button & 0xe3) === 0) {
        this.prefix = false;
        await this.promptEffect(this.prompt.click(x, y));
      } else if (release && (button & 0xe3) === 0) await this.promptEffect(this.prompt.release());
      else if (!release && (button & 0xe0) === 64) this.prompt.scroll((button & 1) !== 0, x, y);
      this.dirty = true;
      return;
    }
    // A press in the open rename field puts the caret there, or selects the
    // name on a double-click; anywhere else it closes the field unsaved and
    // then does what it would have done.
    if (this.inline_rename && !release && (button & 0xe0) === 0) {
      const open = this.inline_rename,
        side = this.sidebarView(this.sidebarEntries()),
        rect = side.fieldRect(open.target, this.workspaceRows());
      if (rect && y === rect.y && x >= rect.x && x < rect.x + rect.width) {
        if (button === 0) open.press(x - rect.x, rect.width, milliTimestamp());
        this.ui_mouse_down = true;
        this.dirty = true;
        return;
      }
      // The drawer the field opened takes the press as it does without one:
      // the row under it opens, or the drawer goes away.
      if (open.drawer && this.sidebar_focus?.drawer) {
        this.inline_rename = null;
        this.dirty = true;
      } else this.closeInlineRename();
    }
    // A drawer covers the panes: a press opens its row as Enter would, or puts the drawer away.
    if (await this.agentSelectionMouse(button, x, y, release)) return;
    if (this.sidebar_focus?.drawer && !release && (button & 0xe0) === 0) {
      this.ui_mouse_down = true;
      const focus = this.sidebar_focus,
        entries = this.sidebarEntries(),
        found = this.sidebarView(entries).hit(x, y);
      this.dirty = true;
      if (found.tag === "link_pane") {
        if (button === 0) {
          this.leaveSidebar();
          this.selectPane(found.pane);
        }
        return;
      }
      if (found.tag === "workspace") focus.cursor = { workspace: this.workspaceRows()[found.workspace].id };
      else if (found.tag === "archives") focus.cursor = { archived: true };
      else if (found.tag === "archived_workspace")
        focus.cursor = { workspace: this.workspaceRef(this.archivedWorkspaces()[found.workspace].id) };
      else if (found.tag === "entry" && sidebarFocus.stops(entries[found.entry]))
        focus.cursor = { entry: entries[found.entry].target };
      else {
        this.leaveSidebar();
        if (found.tag === "workspace_new") this.beginWorkspace(null);
        return;
      }
      return this.openSidebarRow(false);
    }
    if (await this.linkMouse(button, x, y, release)) return;
    // A press gives the keyboard back to the panes, or to the review panel below when it lands there.
    if (!release && (button & 0xe0) === 0) this.giveKeyboard("pane");
    // The prefix bar has no mouse targets. A click resumes normal UI input.
    if (this.prefix && !release && (button & 0xe0) === 0) this.closeMenu();
    const moved = this.pointer === null || this.pointer.x !== x || this.pointer.y !== y;
    const worktree_rect = this.worktreeRect();
    if (worktree_rect?.contains(x, y)) {
      this.pointer = { x, y };
      const ws = this.resolveWorkspace(this.worktree_card.workspace)?.workspace;
      const path = this.worktree_card.hit(ws?.worktrees ?? null, worktree_rect, x, y);
      if (path && (button === 35 || button === 0)) await this.perform({ name: "worktree-select", value: path });
      if (!release && button === 0) {
        if (path) await this.perform({ name: "worktree-enter" });
        else {
          this.worktree_card.pinned = true;
          this.worktree_card.click(worktree_rect, x, y);
        }
        this.ui_mouse_down = true;
      }
      if (!release && (button === 64 || button === 65)) {
        await this.perform({ name: "worktree-scroll", value: button === 65 ? "down" : "up" });
        // The worktree scrolled under the pointer takes the selection, as hovering it would.
        const under = this.worktree_card.hit(ws?.worktrees ?? null, worktree_rect, x, y);
        if (under) await this.perform({ name: "worktree-select", value: under });
      }
      if (release) this.ui_mouse_down = false;
      this.dirty = true;
      return;
    }
    // Moving off the card, its badge and the triangle between closes it, pinned or not.
    if (moved && (button & 32) !== 0 && this.worktreeDetail() !== null && !this.worktreeHoverContains(x, y))
      await this.perform({ name: "worktree-close" });
    if (this.worktreeDetail() !== null && this.worktreeAgentContains(x, y, button)) {
      const agent_entries = this.sidebarEntries(),
        agent_side = this.sidebarView(agent_entries);
      this.pointer = { x, y };
      if (!release && button === 0) {
        this.worktree_card.pinned = true;
        const hit = agent_side.hit(x, y);
        if (hit.tag === "entry")
          await this.perform({
            name: "worktree-agent",
            value: hit.entry,
          });
        this.ui_mouse_down = true;
      } else if (!release && (button === 64 || button === 65)) {
        this.worktree_card.pinned = true;
        const delta = button === 64 ? -1 : 1;
        if (agent_side.hasColumns() && agent_side.agentColumnAt(x) === 1) this.scrollRightAgents(agent_side, delta);
        else this.scrollAgents(agent_side, delta);
      }
      if (release) this.ui_mouse_down = false;
      this.dirty = true;
      return;
    }
    if (this.worktree_card.pinned && !release && (button === 0 || button === 2)) {
      await this.perform({ name: "worktree-close" });
      this.ui_mouse_down = true;
      return;
    }
    if (moved) this.aimResource(x, y);
    let resource_workspace_press = false;
    const resource_rect = this.resourceRect();
    if (resource_rect && resource_rect.contains(x, y)) {
      // The card can cover workspace rows on narrower screens. A
      // workspace press dismisses it and reaches normal navigation.
      resource_workspace_press = !release && (button === 0 || button === 2) && this.workspacePressAt(x, y);
      if (!resource_workspace_press) {
        this.pointer = { x, y };
        if (!release && button === 0) await this.clickResource(resource_rect, x, y);
        else if (button === 35) this.hoverResource(resource_rect, x, y);
        else if (!release && (button === 64 || button === 65) && this.resource_card.pinned)
          await this.perform({ name: button === 65 ? "resource-next" : "resource-prev" });
        else if (release) this.ui_mouse_down = false;
        else if ((button & 64) !== 0) this.link_tooltip.cancel();
        this.dirty = true;
        return;
      }
    }
    if (this.resource_card.pinned && !release && (button === 0 || button === 2)) this.resource_card.release();
    else if (!this.resource_card.pinned) this.resource_card.selected = null;
    if (moved) this.aimGit(x, y);
    const git_ws = this.gitWorkspace(),
      git_rect = git_ws ? this.gitRect(git_ws) : null;
    if (git_ws && git_rect?.contains(x, y)) {
      this.pointer = { x, y };
      const row = gitTooltip.rowAt(git_rect, git_ws, this.height, x, y);
      if (button === 35 && row !== null) this.git_card.selected = row;
      else if (!release && button === 0) {
        this.ui_mouse_down = true;
        if (row !== null) await this.reviewPush(git_ws, row);
        else this.git_card.pin();
      } else if (!release && (button === 64 || button === 65)) {
        this.git_card.pin();
        await this.perform({ name: button === 65 ? "git-next" : "git-prev" });
      } else if (release) this.ui_mouse_down = false;
      this.dirty = true;
      return;
    }
    if (this.git_card.pinned && !release && (button === 0 || button === 2)) this.git_card.release();
    else if (!this.git_card.pinned) this.git_card.selected = null;
    this.moveHover(button, x, y, release);
    if (!release && button === 35) this.pollMenuHover();
    // A gesture keeps its drag and release from the app, Shift or not.
    if (this.gesture) {
      if (release && (button & 3) === 0) return this.finishGesture(this.gesture);
      if (!release && isPrimaryDrag(button)) return this.dragGesture(this.gesture, x, y);
    }
    if (cl.port_click) {
      const click = cl.port_click;
      if ((x !== click.x || y !== click.y) && click.pane !== null) {
        const p = this.pane(click.pane);
        if (p) {
          // A consumed link press must not leak an unmatched drag
          // or release into a mouse-aware child.
          if (!click.drag_selects && p.terminal.mouseEvents()) {
            click.cancelled = true;
            if (release) cl.port_click = null;
            return;
          }
          p.terminal.clearSelection();
          p.terminal.holding_selection = true;
          this.selection = { pane: click.pane, x: click.px, y: click.py, moved: false };
        }
        cl.port_click = null;
      } else {
        if (x !== click.x || y !== click.y) click.cancelled = true;
        if (release) {
          if (!click.cancelled && (button === 0 || button === 16)) {
            if (click.menu !== null) {
              this.port_menu = new sidebar.PortMenu(click.menu);
              this.dirty = true;
            } else if (click.drag_selects && click.pane !== null && button === 0) {
              // Waits out the double-click window, which may pick the link instead.
              this.pending_open = {
                url: click.url,
                machine: this.machine,
                file: click.file,
                pane: click.pane,
                due: click.at + double_click_ms,
              };
              this.closeMenu();
            } else {
              this.openLink(click.url, click.machine ?? this.machine, click.file);
              this.closeMenu();
            }
          }
          cl.port_click = null;
        }
        return;
      }
    }
    if (this.port_menu) {
      const links = this.port_menu;
      const ws = this.portWorkspaceEntry(links.workspace);
      if (!release && (button === 64 || button === 65)) this.movePortMenu(button === 65);
      if (!release && button === 0) {
        const index = links.hit(ws, this.width, this.height, x, y);
        if (index !== null) {
          const machine = this.portMachine(ws);
          if (machine) {
            const url = sidebar.workspaceUrl(ws, index);
            if (url !== null) cl.port_click = portClick({ x, y, url: byteLength(url) <= 4096 ? url : "", machine });
          }
        } else this.closeMenu();
      }
      return;
    }
    if (!release && button === 0 && !this.hasMenu() && !this.name_dialog) {
      const grip = docking.grips(this.layoutView(), this.area()).find(h => h.rect.contains(x, y));
      if (grip) {
        cl.tab_drag = new TabDrag(
          this.current().id,
          { pane: grip.pane },
          grip.pane,
          this.model(),
          this.nav(),
          this.area(),
          this.sidebarView([]).tabX(),
          this.width,
          this.height,
          x,
          y,
        );
        this.dirty = true;
        return;
      }
    }
    if (cl.divider) {
      const drag = cl.divider;
      if (!sameRect(drag.area, this.area())) drag.cancelled = true;
      if (!drag.cancelled && (release || (button & 0xe3) === 32)) {
        const node = this.model().nodes[drag.hit.node];
        if (node && "split" in node) {
          const split = node.split;
          this.resizeSplit(drag, {
            target: this.model().firstPane(split.first),
            other: this.model().firstPane(split.second),
            ratio: LayoutView.dividerRatio(drag.hit, x, y),
          });
        }
      }
      if (release) cl.divider = null;
      return;
    }
    if (this.sidebar_drag) {
      const drag = this.sidebar_drag;
      if (release) {
        this.sidebar_drag = null;
        try {
          preferences.update(this.sidebarDragged(drag));
        } catch (error) {
          this.notice((error as Error).message);
        }
      } else if (button === 32) {
        this.dragSidebar(drag, x, y);
        this.dirty = true;
      }
      this.dirty = true;
      return;
    }
    if (this.agent_drag) {
      const drag = this.agent_drag;
      const live = this.sidebarEntries();
      let side = this.sidebarView(live);
      if (!release && (button === 64 || button === 65) && drag.valid(side, this.current().id)) {
        const col: 0 | 1 = side.hasColumns() ? side.agentColumnAt(x) : 0;
        const target = side.hasColumns() ? side.agentColumnView(col) : side;
        this.setColumnOffset(
          col,
          button === 64 ? sat(target.offset, 1) : Math.min(target.offset + 1, target.maxOffset()),
        );
        side = this.sidebarView(live);
        drag.dragging = true;
        this.clicks.move();
      }
      // A drag breaks the rename double-click, as motion off the line does.
      if (!release && button === 32 && (x !== drag.start_x || y !== drag.start_y)) {
        drag.dragging = true;
        this.clicks.move();
      }
      if (!release && button === 35) drag.cancelled = true;
      drag.update(side, this.current().id, x, y, milliTimestamp());
      if (release && (button & 3) === 0) {
        this.agent_drag = null;
        this.ui_mouse_down = false;
        if (drag.dragging && !drag.cancelled && drag.drop && sidebar.isAgent(drag.target)) {
          // Pins and section order belong to a workspace; above another's row,
          // the agent goes last in its own.
          const at = drag.before(),
            other = at === null ? null : sidebar.agentId(live[at]),
            before = other && this.agentWorkspace(other) === drag.workspace ? other : null,
            place = {
              workspace: viewerRef.parts(drag.workspace).id,
              target: this.resolveAgent(drag.target)!.target,
              before: before ? this.resolveAgent(before)!.target : null,
            };
          const settle = drag.action === "place" ? this.agent_since.move(drag.target, before) : undefined;
          this.optimistic(
            drag.action === "move"
              ? { "agent.move": place }
              : drag.action === "place"
                ? { "agent.place": place }
                : drag.action === "recent"
                  ? { "agent.recent": place }
                  : { "agent.pin": { ...place, pinned: true } },
            settle,
          );
          this.top_columns.unfreeze();
          this.sidebar_rows.place();
        }
      }
      this.dirty = true;
      return;
    }
    if (this.workspace_drag) {
      this.continueWorkspaceDrag(x, y, button, release);
      return;
    }
    if (this.review_drag) {
      if (release) {
        this.review_drag = false;
        this.ui_mouse_down = false;
        try {
          preferences.update({ review_width: this.host.prefs.review_width });
        } catch (error) {
          this.notice((error as Error).message);
        }
      } else if (button === 32) this.host.prefs.review_width = Math.max(40, this.width - x);
      this.dirty = true;
      return;
    }
    // Keep a file drag with its pane, even over the review panel or sidebar.
    const pressed_file = cl.pane_press === null ? null : this.file_panes.get(cl.pane_press);
    if (pressed_file && cl.pane_press !== null) {
      const id = cl.pane_press;
      if (release || isDrag(button) || (button & 64) !== 0) {
        if (release) cl.pane_press = null;
        const held = this.pane(id),
          rect = this.layoutView()
            .placements(this.area())
            .find(p => p.id === id)?.rect;
        if (held && rect) {
          for (let k = 0; k < steps; k++) this.sendMouse(held.terminal, rect, button, x, y, release);
          return;
        }
      }
      // A hover or fresh press means the host dropped the release.
      cl.pane_press = null;
      pressed_file.cancelDrag();
    }
    const review_rect = this.reviewRect();
    if (
      review_rect !== null &&
      (review_rect.contains(x, y) || this.review_pressed) &&
      !this.hasMenu() &&
      !this.editingName()
    ) {
      this.pointer = { x, y };
      if (!release && (button & 0xe0) === 0) this.giveKeyboard("review");
      if (!release && button === 0) {
        this.ui_mouse_down = true;
        if (x === review_rect.x) this.review_drag = true;
        else {
          this.review_pressed = true;
          this.review.mouse("press", x, y);
          await this.reviewEffect(this.review.takeEffect());
        }
      } else if (!release && button === 32) this.review.mouse("drag", x, y);
      else if (!release && button === 35) this.review.mouse("move", x, y);
      else if (!release && (button === 64 || button === 65))
        this.review.mouse(button === 64 ? "wheel_up" : "wheel_down", x, y);
      else if (release) {
        this.review_pressed = false;
        this.ui_mouse_down = false;
        this.review.mouse("release", x, y);
      }
      this.dirty = true;
      return;
    }
    // Finish the captured selection before hit testing the release location.
    if (release && (button & 3) === 0 && this.selection) {
      const sel = this.selection;
      this.selection = null;
      this.dirty = true;
      const p = this.pane(sel.pane);
      if (p) {
        try {
          if (sel.moved) this.copyPane(p);
        } finally {
          try {
            p.terminal.clearSelection();
          } catch {}
        }
      }
      return;
    }
    if (cl.pane_press !== null && (release || isDrag(button))) {
      const id = cl.pane_press;
      if (release) cl.pane_press = null;
      for (const p of this.layoutView().placements(this.area())) {
        if (p.id !== id) continue;
        const held = this.pane(id);
        if (!held) break;
        this.sendMouse(held.terminal, p.rect, button, x, y, release);
      }
      return;
    }
    if (this.corgi_setup?.draggingSlider()) {
      const setup = this.corgi_setup;
      if (release || button === 32) setup.dragSlider(this.width, this.height, x);
      if (release) await this.applySetup(setup.finishSlider());
      this.dirty = true;
      return;
    }
    if (!release && (x >= this.width || y >= this.height)) {
      this.corgi_setup?.hover(this.width, this.height, x, y, this.runtime.inference, this.prefs);
      return;
    }
    const frame = this.sidebarFrame();
    const tabs_x = frame.tabX();
    const tabs_y = frame.tabY();
    const tabs_width = this.tabSpace() + 3;
    const managerLaunch = this.launcherModel();
    if (managerLaunch?.managing && (!this.corgi_setup || this.corgi_setup.managing())) {
      this.pointer = { x, y };
      if (moved) this.dirty = true;
      const setup = this.corgi_setup,
        hit = setup?.hit(this.width, this.height, x, y, this.runtime.inference, this.prefs),
        b = setup
          ? hit && "manager" in hit
            ? hit.manager
            : managerLaunch.manager.drag || managerLaunch.manager.picker
              ? managerLaunch.manager.last_box
              : null
          : managerLaunch.bounds(this.width, this.height, this.sidebarView([]));
      if (b && (b.contains(x, y) || managerLaunch.manager.drag || managerLaunch.manager.picker)) {
        this.ui_mouse_down = false;
        if (setup && !release && (button === 0 || button === 64 || button === 65))
          setup.openOptions(this.runtime.inference, this.prefs);
        await this.manageAction(managerLaunch.manager.pointer(b, x, y, button, release, managerLaunch.manageModel()));
        this.dirty = true;
        return;
      }
    }
    if (this.ui_mouse_down) {
      if (release) {
        this.ui_mouse_down = false;
        this.dirty = true;
      }
      return;
    }
    if (this.corgi_setup) {
      this.pointer = { x, y };
      const setup = this.corgi_setup,
        s = this.runtime.inference,
        hit = setup.hit(this.width, this.height, x, y, s, this.host.prefs);
      if (!release && button === 0) {
        this.ui_mouse_down = hit === null || !("slider" in hit);
        if (hit && "manager" in hit) {
          setup.openOptions(s, this.prefs);
          const launch = setup.agents!;
          await this.manageAction(launch.manager.click(hit.manager, x, y, launch.manageModel()));
        } else if (hit !== null) await this.applySetup(setup.click(hit, s, this.prefs));
        else if (!setup.contains(this.width, this.height, x, y)) this.closeMenu();
      } else if (!release && (button === 35 || button === 32)) {
        setup.hover(this.width, this.height, x, y, s, this.prefs);
      } else if (!release && (button === 64 || button === 65)) {
        if (hit && "manager" in hit) {
          setup.openOptions(s, this.prefs);
          const launch = setup.agents!;
          await this.manageAction(launch.manager.sequence(button === 65 ? "\x1b[B" : "\x1b[A", launch.manageModel()));
        } else if (hit && "item" in hit) {
          setup.back();
          setup.move(button === 65, s, this.prefs, false);
        } else if (!setup.managing()) setup.move(button === 65, s, this.prefs, false);
      }
      this.dirty = true;
      return;
    }
    if (this.scope_menu) {
      const scope_menu = this.scope_menu;
      if (scope_menu.transition.active) return;
      const side = this.sidebarView([]);
      if (!release && button === 0) {
        this.ui_mouse_down = true;
        const found = scope_menu.hit(side, this.width, this.height, x, y, this.prefs.sidebar_sorts);
        if (found?.kind === "edit") scope_menu.openEdit(found.render, this.prefs.sidebar_sorts);
        else if (found?.kind === "back") scope_menu.closeEdit();
        else if (found?.kind === "sort") {
          scope_menu.edit_hovered = found.sort;
          this.setAgentScope({ render: found.render, sort: found.sort });
        } else if (found?.kind === "render") this.setAgentScope(found.render);
        else if (found?.kind === "brand_icons") {
          scope_menu.edit_hovered = "brand_icons";
          this.setSidebarBrandIcons(!this.prefs.sidebar_brand_icons);
        } else if (scope_menu.editing !== null && scope_menu.bounds(side, this.width, this.height).contains(x, y))
          return;
        else if (side.hit(x, y).tag === "agent_scope" && !scope_menu.pinned) scope_menu.pinned = true;
        else this.closeMenu();
      } else if (!release && (button === 35 || button === 32)) {
        scope_menu.hoverAt(side, this.width, this.height, x, y, this.prefs.sidebar_sorts);
      }
      this.dirty = true;
      return;
    }
    if (this.agent_launcher) {
      if (this.agent_launcher.transition.active) return;
      const side = this.sidebarView([]);
      if (!release && button === 0) {
        this.ui_mouse_down = true;
        if (this.agent_launcher.managing) {
          const launch = this.agent_launcher,
            b = launch.bounds(this.width, this.height, side);
          if (!b.contains(x, y)) await this.dismissLauncher();
          else await this.manageAction(launch.manager.click(b, x, y, launch.manageModel()));
          this.dirty = true;
          return;
        }
        {
          const launch = this.agent_launcher,
            button = launch.worktreeButton(this.width, this.height, side);
          if (launch.worktree.mode !== "closed") {
            // In the box a click takes a checkout, a field or a branch; elsewhere it closes the box first.
            const c = launch.worktree,
              spot = launch.worktreeHit(this.width, this.height, side, x, y);
            this.dirty = true;
            if (spot === "branch") c.focus = "branch";
            else if (spot === "from") {
              if (c.focus !== "from") c.focusFrom();
            } else if (spot === "confirm") {
              if (c.focus === "from") c.takeFrom();
              else this.confirmWorktree();
            } else if (spot !== null && "pick" in spot) {
              c.picked = spot.pick;
              c.takeFrom();
            } else if (spot !== null) c.pick(launch.worktrees, spot.checkout);
            const bx = launch.worktreeBox(this.width, this.height, side);
            if (spot !== null || bx?.rect.contains(x, y)) return;
            // Elsewhere, the button included, closes the box.
            c.mode = "closed";
            if (launch.bounds(this.width, this.height, side).contains(x, y)) return;
          } else if (button?.contains(x, y)) return this.openWorktrees();
        }
        if (this.agent_launcher.manageHit(this.width, this.height, side, x, y)) return this.openManager();
        const resume = this.agent_launcher.resumeHit(this.width, this.height, side, x, y);
        if (resume !== null) {
          const launch = this.agent_launcher;
          launch.pinned = true;
          if (resume === "scope") launch.resume_view.nextScope(true);
          else if (launch.resume_view.select(launch.resumeContext(), resume.row)) return this.resumeSelected();
          this.revealResume();
          this.dirty = true;
          return;
        }
        const hit = side.hit(x, y).tag;
        const yolo = this.agent_launcher.yoloHit(this.width, this.height, side, x, y);
        const usage = yolo === null ? this.agent_launcher.usageHit(this.width, this.height, side, x, y) : null;
        if (yolo !== null) this.toggleLauncherYolo(yolo);
        else if (usage !== null) await this.trackLauncherUsage(usage);
        else if (hit === "agent_new") await this.launchAgent(null);
        else if (hit === "agent_options") this.agent_launcher.pinned = true;
        else {
          const row = this.agent_launcher.hit(this.width, this.height, side, x, y);
          if (row !== null) await this.launchRow(row);
          else if (!this.agent_launcher.bounds(this.width, this.height, side).contains(x, y))
            await this.dismissLauncher();
        }
      } else if (!release && (button === 35 || button === 32)) {
        const launch = this.agent_launcher;
        const spot = launch.worktree.mode === "open" ? launch.worktreeHit(this.width, this.height, side, x, y) : null;
        if (launch.worktree.mode === "open") {
          launch.worktree.hovered =
            spot !== null && typeof spot === "object" && "checkout" in spot ? spot.checkout : null;
          if (spot !== null && typeof spot === "object" && "pick" in spot) launch.worktree.picked = spot.pick;
        } else if (!launch.managing) {
          const row = launch.hit(this.width, this.height, side, x, y);
          if (row !== null) {
            launch.select(row);
            launch.resume_view.focused = false;
          } else {
            const target = launch.resumeHit(this.width, this.height, side, x, y);
            if (target !== null && target !== "scope") launch.resume_view.select(launch.resumeContext(), target.row);
          }
        }
        this.dirty = true;
      } else if (!release && (button === 64 || button === 65) && this.agent_launcher.worktree.mode === "open") {
        const c = this.agent_launcher.worktree;
        if (c.focus === "from") c.movePick(button === 65 ? 1 : -1);
        else c.move(this.agent_launcher.worktrees, button === 65 ? 1 : -1);
        this.dirty = true;
      } else if (!release && (button === 64 || button === 65) && this.agent_launcher.resume_view.expanded) {
        const launch = this.agent_launcher;
        const c = launch.resumeContext();
        launch.resume_view.focused = true;
        launch.resume_view.move(c, launch.resume_view.lines(c), button === 65 ? 3 : -3);
        this.revealResume();
        this.dirty = true;
      }
      return;
    }
    if (this.agent_picker) {
      const entries = this.pickerEntries();
      const view = this.sidebarView(entries),
        list = view.agents(),
        lx = x - view.agentsX(),
        over = lx >= 0 && lx < list.width && y < list.rows;
      if (!release && (button === 64 || button === 65)) {
        if (over && y >= list.middle()) this.moveAgentPicker(button === 65);
        return;
      }
      if (!release && button === 0) {
        const hit = view.hit(x, y);
        if (hit.tag === "entry") {
          this.ui_mouse_down = true;
          this.agent_picker.selected = entries[hit.entry].target;
          this.acceptAgentPicker();
          return;
        } else if (over && y === list.middle() + 1) {
          this.ui_mouse_down = true;
          this.agent_picker.query.position(view.searchOffset() + sat(lx, 3));
          return;
        } else if (over && y >= list.middle()) {
          return;
        }
        // A click elsewhere leaves search and retains its usual action.
        this.closeMenu();
      } else return;
    }
    if (!release && button === 2 && y === tabs_y && !this.editingName() && x >= tabs_x) {
      const index = render.tabAt(this.layoutView(), tabs_width, x - tabs_x);
      if (index !== null) {
        this.ui_mouse_down = true;
        this.openTabMenu(index, x);
        return;
      }
    }
    if (this.tab_menu) {
      const context = this.tab_menu;
      if (!release && (button === 64 || button === 65)) this.moveTabMenu(button === 65);
      if (!release && button === 0) {
        this.ui_mouse_down = true;
        const index = context.hit(this.width, this.height, x, y);
        if (index !== null) {
          const item = context.entries()[index].item;
          if (!context.off.has(item)) await this.tabMenuAction(item);
        } else if (context.selection !== null) this.closeAgentSelectionMenu();
        else this.closeMenu();
      } else if (!release && (button === 35 || button === 32)) {
        const index = context.hit(this.width, this.height, x, y);
        if (index !== null && !context.off.has(context.entries()[index].item)) {
          context.highlighted = index;
          this.dirty = true;
        }
      }
      return;
    }
    const view = this.menu();
    if (view) {
      if (!release && (button === 35 || button === 32)) {
        const found = view.hit(x, y);
        const highlighted = found.tag === "command" ? found.command.key : null;
        if (this.menu_highlight !== highlighted) {
          this.menu_highlight = highlighted;
          this.dirty = true;
        }
      }
      if (!release && (button === 64 || button === 65)) this.pageMenu(button === 65);
      if (!release && button === 0) {
        this.ui_mouse_down = true;
        const found = view.hit(x, y);
        if (found.tag === "close") this.closeMenu();
        else if (found.tag === "previous") this.pageMenu(false);
        else if (found.tag === "next") this.pageMenu(true);
        else if (found.tag === "command") await this.perform({ name: "resize", value: found.command.direction });
      }
      return;
    }
    if (this.name_dialog) {
      const dialog = this.name_dialog;
      // As for keys: a list the screen shrank under is closed before the pointer lands.
      this.fitNameDialog();
      if (!release && button === 0) {
        this.ui_mouse_down = true;
        switch (dialog.press(NameView.init(this.width, this.height, dialog), x, y, milliTimestamp())) {
          case "save":
            await this.finishName(true);
            break;
          case "cancel":
            await this.finishName(false);
            break;
          default:
            break;
        }
        this.dirty = true;
      } else if (!release && button === 32) {
        dialog.drag(NameView.init(this.width, this.height, dialog), x);
        this.dirty = true;
      } else if (!release && button === 35) {
        if (dialog.hover(NameView.init(this.width, this.height, dialog), x, y)) this.dirty = true;
      } else if (release) dialog.release();
      return;
    }
    if (frame.contains(x, y) || (y === tabs_y && x < tabs_x)) {
      const rows = this.workspaceRows();
      const entries = this.sidebarEntries();
      const side = this.sidebarView(entries, rows);
      if (!release && button === 16) {
        const hit = side.hit(x, y);
        const entry = hit.tag === "entry" ? entries[hit.entry] : undefined;
        if (entry?.compact && entry.exit === null && sidebar.isGroup(entry.target)) {
          this.clicks.reset();
          this.ui_mouse_down = true;
          this.toggleGroup(entry.target.group, "machine");
          return;
        }
      }
      const worktree_hit = sidebar.worktreeAt(side, rows, x, y);
      if (!release && button === 0 && worktree_hit && !resource_workspace_press && !this.copy_mode) {
        this.ui_mouse_down = true;
        await this.perform({ name: "worktrees", value: worktree_hit.id });
        return;
      }
      const grip = !release && button === 0 ? side.grip(x, y) : null;
      if (grip) {
        this.sidebar_drag = grip;
        return;
      }
      // Do not activate Git or URL controls hidden behind the resource card or worktree connector.
      const git_hit =
        resource_workspace_press || this.worktreeHoverContains(x, y, side)
          ? null
          : sidebar.gitActionWorkspace(side, rows, this.git_hover, x, y);
      this.git_hover = git_hit ? git_hit.id : null;
      if (!release && button === 0 && git_hit !== null && !this.copy_mode) {
        this.ui_mouse_down = true;
        if (git_hit.git_push.phase === "pushing" || git_hit.git_push.phase === "succeeded") return;
        // The push runs on the row's own machine, which needn't be the one shown.
        const row = this.rowOf(git_hit.id);
        const ws = row?.machine.runtime.workspaces.items.find(w => w.id === row.id);
        if (!row || !ws) return;
        const { machine } = row,
          ref = ws.git_ref;
        // The row shows how the push went, wherever the user is by then.
        machine.tasks.start(async lane => {
          try {
            await lane.call("git.push", { workspace: row.id, ref });
          } catch (error) {
            if (lost(error)) throw error;
            this.notice(gitPushMessage((error as Error).message));
          }
          await this.refresh(machine);
          this.dirty = true;
        });
        return;
      }
      if (!release && button === 0 && !resource_workspace_press) {
        const port = sidebar.portAt(side, rows, x, y);
        if (port) {
          const click = portClick({ x, y, machine: this.portMachine(port.workspace) });
          if (port.url === null) click.menu = port.workspace.id;
          else if (click.machine) click.url = port.url;
          else return;
          cl.port_click = click;
          return;
        }
      }
      if (!release && (button === 64 || button === 65)) {
        const header = side.archivedHeader();
        if (side.sectionAt(x, y) === "agents") {
          if (side.hasColumns() && side.agentColumnAt(x) === 1)
            this.scrollRightAgents(side, button === 64 ? -steps : steps);
          else this.scrollAgents(side, button === 64 ? -steps : steps);
        } else if (header !== null && this.archived_expanded && y >= header && y < side.middle() - 1)
          this.archived_offset =
            button === 64
              ? sat(side.archived_offset, steps)
              : Math.min(side.archived_offset + steps, sat(side.archived_count, side.archivedCapacity()));
        else
          this.workspace_offset =
            button === 64
              ? sat(side.workspace_offset, steps)
              : Math.min(side.workspace_offset + steps, side.workspaceMaxOffset());
        this.dirty = true;
      } else if (!release && (button === 0 || button === 2)) {
        this.ui_mouse_down = true;
        if (corgiBadge.hit(this.host.corgi_badge, side.width, x, y)) return this.openSetup();
        const found = side.hit(x, y);
        switch (found.tag) {
          case "link_pane":
            if (button === 0) this.selectPane(found.pane);
            break;
          case "archives":
            await this.perform({ name: "toggle-archived-workspaces" });
            break;
          case "archived_workspace": {
            const ws = this.archivedWorkspaces()[found.workspace];
            if (!ws) break;
            if (button === 2) this.openWorkspaceMenu(ws.id, x, y);
            else this.switchWorkspace(ws.id);
            break;
          }
          case "toggle":
            await this.perform({ name: "sidebar" });
            break;
          case "entry": {
            const index = found.entry;
            if (entries[index].exit !== null) break;
            const target = entries[index].target;
            if (sidebar.isLink(target)) break;
            if (sidebar.isMachine(target)) {
              this.clicks.reset();
              this.selectAgent(target);
              break;
            }
            // A compact tree's workspace bar: a click outside its inner buttons
            // folds or unfolds it, dragging reorders it, and a right click opens its menu.
            if (entries[index].compact && sidebar.isGroup(target)) {
              this.clicks.reset();
              const owner = this.rowOf(target.group);
              if (button === 2) {
                if (owner && owner.machine === this.machine) this.openWorkspaceMenu(owner.id, x, y);
              } else {
                const ids = this.dragWorkspaceIds(entries, true),
                  at = ids.indexOf(target.group);
                if (at >= 0) this.workspace_drag = WorkspaceDrag.init(side, ids, at, x, y);
                else this.clickCompactWorkspace(target.group, entries);
              }
              this.dirty = true;
              break;
            }
            // Another machine's rows have no menus or drags here: they switch to it, or fold.
            if (button === 2 && sidebar.isSubhead(target)) {
              this.openWorktreeMenu(entries[index], x, y);
              break;
            }
            if (!sidebar.isAgent(target) && !("group" in target) && !("section" in target)) {
              if (button === 2 && "worktree" in target && !entries[index].worktree?.ghost)
                this.openWorktreeMenu(entries[index], x, y);
              else await this.perform({ name: "worktree-agent", value: index });
              break;
            }
            // A second left press anywhere on the same pane agent's name line
            // renames it; the first already selected it, so this one neither
            // selects nor drags. An agent that takes no rename gets a plain
            // press instead.
            const name = viewerRef.isPane(target) && !this.away(target) ? target : null;
            if (
              button === 0 &&
              name &&
              side.onNameLine(name, this.workspaceRows(), x, y) &&
              this.clicks.press(name, milliTimestamp(), y) &&
              (await this.doubleClickAgent(viewerRef.parts(name).id))
            )
              break;
            this.selectAgent(target, "sidebar");
            if (button === 2 && viewerRef.isPane(target) && !this.away(target))
              this.openAgentMenu(viewerRef.parts(target).id, x, y);
            else if (button === 2 && viewerRef.isHeadless(target) && !this.away(target)) {
              this.closeMenu();
              this.tab_menu = new TabMenu({
                tab: viewerRef.parts(target).id,
                headless: true,
                starred: entries[index].starred,
                anchor_x: x,
                anchor_y: y,
              });
            }
            if (button === 0 && sidebar.isAgent(target) && !entries[index].worktree?.ghost) {
              // Selecting another workspace can scroll the list.
              // Capture the post-selection viewport and identity.
              const updated = this.sidebarEntries();
              const view = this.sidebarView(updated);
              const at = agentNavigation.indexOf(updated, target);
              if (
                at !== null &&
                view.offset === side.offset &&
                (!view.columns || view.columns.right_offset === side.columns?.right_offset)
              ) {
                const owner = this.agentWorkspace(target);
                if (owner !== null)
                  this.agent_drag = AgentDrag.init(view, at, x, y, owner, this.current().id, this.agentListMode());
              }
            }
            break;
          }
          case "workspace_new":
            this.beginWorkspace(null);
            break;
          case "workspace_scope":
            this.onMachines?.();
            break;
          case "agent_new":
            if (button === 0) await this.launchAgent(null);
            else this.openLauncher(true);
            break;
          case "agent_options":
            this.openLauncher(true);
            break;
          case "agent_scope":
            this.openScopeMenu(true);
            break;
          case "active":
            this.revealActiveBadge(entries, found);
            break;
          case "workspace": {
            const index = found.workspace;
            const row = this.workspaceRows()[index];
            if (row.external) {
              // Its unread label opens the first unread agent on that machine.
              const owner = this.rowOf(row.id)!;
              const target =
                button !== 2 && !resource_workspace_press && side.unreadHit(row, x, y)
                  ? this.firstUnreadAgent(owner.id, owner.machine)
                  : null;
              if (target) this.selectAgent(target);
              else this.selectRow(row.id);
              break;
            }
            const workspace = this.rowOf(row.id)!.id;
            if (button === 2) {
              this.openWorkspaceMenu(workspace, x, y);
            } else {
              // Only presses on the name line make the double-click that
              // renames; the message line below, with its unread mark, only
              // switches. Screen positions take the displayed rows; the
              // rename and the switch take the row's own workspace.
              if (
                side.onNameLine(row.id, this.workspaceRows(), x, y) &&
                this.clicks.press(row.id, milliTimestamp(), y)
              ) {
                this.beginInlineRename(row.id);
                break;
              }
              const jump = !resource_workspace_press && side.unreadHit(row, x, y);
              const target = jump ? this.firstUnreadAgent(workspace) : null;
              if (target) this.selectAgent(target);
              else this.switchWorkspace(workspace);
              if (!jump) {
                const ids = this.workspaceIds();
                // Switching can scroll the list; capture the post-switch viewport.
                const after = this.sidebarView([]);
                const at = ids.indexOf(row.id);
                if (after.workspace_offset === side.workspace_offset && at >= 0)
                  this.workspace_drag = WorkspaceDrag.init(after, ids, at, x, y);
              }
            }
            break;
          }
          default:
            break;
        }
        this.dirty = true;
      }
      return;
    }
    this.git_hover = null;
    if (y === tabs_y && x >= tabs_x && !release) {
      const forward = tabWheel(button);
      if (forward !== null) {
        for (let k = 0; k < steps; k++) this.scrollTabs(forward);
        return;
      }
    }
    if (y === tabs_y && button === 0 && !release) {
      const add_x = tabs_x + render.addTabX(this.layoutView(), tabs_width);
      if (x >= add_x && x < add_x + 3) {
        this.ui_mouse_down = true;
        this.dismissName();
        await this.perform({ name: "new" });
        return;
      }
      if (x >= tabs_x) {
        const index = render.tabAt(this.layoutView(), tabs_width, x - tabs_x);
        if (index !== null) {
          cl.tab_drag = new TabDrag(
            this.current().id,
            { tab: this.model().tabs[index].id },
            this.nav().tabs[index].focus,
            this.model(),
            this.nav(),
            this.area(),
            tabs_x,
            this.width,
            this.height,
            x,
            y,
          );
          this.dirty = true;
        }
      }
      return;
    }
    const pressed = !release && button === 0 && !this.current().id ? noWorkspace.hit(this.area(), x, y) : null;
    if (pressed !== null) {
      this.ui_mouse_down = true;
      return this.perform({ name: pressed === "create" ? "new-workspace" : "moonlander" });
    }
    const hover = isHover(button);
    for (const p of this.layoutView().placements(this.area())) {
      if (!p.rect.contains(x, y)) continue;
      // A shell a dock is still opening shows its place, but takes no clicks.
      const pane = this.pane(p.id);
      if (!pane) return;
      const term = pane.terminal;
      // Once the app asks for mouse input it gets every event except
      // Shift, copy mode and the rest of a selection drag.
      // A file's pane is this viewer's own, and selects with or without Shift.
      const app_mouse = pane.view
        ? this.filePane(p.id) !== null
        : term.mouseEvents() && !this.copy_mode && (button & 4) === 0 && this.selection === null;
      // Hover never moves focus. The encoder drops it unless the app
      // tracks all motion.
      if (hover) {
        if (app_mouse) this.sendMouse(term, p.rect, button, x, y, release);
        return;
      }
      const clicks = release ? 0 : this.countClick(series, p.id, p.rect, term, button, x, y);
      if (!release && (button & 0xe3) === 2 && (!term.mouseEvents() || (button & 4) !== 0)) {
        const source = this.nav().tab().focus;
        this.closeMenu();
        this.selection = null;
        this.cancelDividers();
        this.tab_menu = new TabMenu({
          pane: true,
          tab: p.id,
          source: source !== p.id ? source : null,
          anchor_x: x,
          anchor_y: y,
        });
        this.offerBreak(this.tab_menu);
        this.ui_mouse_down = true;
        this.dirty = true;
        return;
      }
      // The wheel scrolls the pane under it but leaves the keyboard with a pane still opening.
      if ((button & 64) === 0) this.focusPane(p.id);
      else if (!this.openingFocus()) this.updatePaneFocus(p.id);
      this.dirty = true;
      // A double-click picks the word, even on a link, and a triple-click
      // or later press the line, unless the app takes the clicks; with
      // Shift it never does.
      if (clicks >= 2 && !app_mouse) {
        const unit = clicks === 2 ? "word" : "line";
        return this.startGesture(p.id, term, p.rect, unit, x - p.rect.x, y - p.rect.y);
      }
      // Links open on release in the pressed cell, so a drag that ends
      // on a link never opens it. Plain clicks only claim links when
      // they would otherwise start a selection; mouse-aware apps keep
      // them. Cmd-click stays with the host's OSC 8 handler. SGR mouse
      // events expose Ctrl, but do not encode the Command modifier.
      const plain_link = button === 0 && !term.mouseEvents();
      if (!release && (button === 16 || plain_link) && !this.copy_mode) {
        for (const link of term.hyperlinks()) {
          if (link.row !== y - p.rect.y || x - p.rect.x < link.start || x - p.rect.x >= link.end) continue;
          // A file's name opens it in a pane of its own; a remote binary file
          // downloads and opens on this desktop; a local image shows in its card.
          const web = webLinks.openable(link.uri),
            named = web ? null : this.linkFile(link.uri, link.path === true, this.pane(p.id)),
            remote_binary = named !== null && this.machine.remote && (named.image || named.binary),
            found = remote_binary ? (this.host.opens_desktop ? named : null) : named?.image ? null : named;
          if (!web && !found) continue;
          cl.port_click = portClick({
            x,
            y,
            url: link.uri,
            file: found && {
              path: found.path,
              line: found.ref.line,
              end_line: found.ref.end_line,
              column: found.ref.column,
              desktop: remote_binary ? (found.image ? "image" : "file") : undefined,
            },
            pane: p.id,
            px: x - p.rect.x,
            py: y - p.rect.y,
            drag_selects: plain_link,
          });
          return;
        }
      }
      if (app_mouse) {
        if (!release && isButton(button)) cl.pane_press = p.id;
        for (let k = 0; k < steps; k++) this.sendMouse(term, p.rect, button, x, y, release);
        return;
      }
      if (release) {
        this.selection = null;
        return;
      }
      // Wheel events are a separate button class, including horizontal
      // scrolling and modifiers. They must never fall through to clicks.
      if ((button & 64) !== 0) {
        switch (button & 0xc3) {
          case 64:
            this.scroll(-3 * steps);
            break;
          case 65:
            this.scroll(3 * steps);
            break;
          default:
            break; // No horizontal viewport scrolling.
        }
        return;
      }
      if ((button & 0xe3) === 2) {
        this.ui_mouse_down = true;
        return;
      }
      const px = x - p.rect.x;
      const py = y - p.rect.y;
      if ((button & 32) !== 0) {
        const sel = this.selection;
        if (sel && sel.pane === p.id) {
          sel.moved = true;
          term.select(sel.x, sel.y, px, py);
        }
      } else if ((button & 3) === 0) {
        this.selection = { pane: p.id, x: px, y: py, moved: false };
        term.clearSelection();
        term.holding_selection = true;
      }
      return;
    }
    if (release) {
      this.selection = null;
      return;
    }
    if (button === 0) {
      const hit = this.layoutView().dividerAt(this.area(), x, y);
      if (hit) {
        cl.divider = { hit, area: this.area(), cancelled: false };
        this.selection = null;
      }
    }
  }
  visitWorkspace(id: number): void {
    const index = this.runtime.workspaces.index(id);
    if (index === null) return;
    const ws = this.runtime.workspaces.items[index];
    if (statsAny(ws.stats)) {
      ws.stats = { tools: 0, input: 0, output: 0, tokens_known: false };
      this.dirty = true;
    }
  }
  async refresh(machine = this.machine): Promise<void> {
    const reply = await call(machine.connection, "session.snapshot", {});
    this.receiveSnapshot(reply, machine);
  }
  /** Takes `machine`'s session as its daemon reports it. Only the machine
   * shown has menus and selections to keep in step with it. */
  receiveSnapshot(snapshot: any, machine = this.machine): void {
    this.keepShownOrder(machine, workspaceActivity.fromWire(snapshot.workspace_auto_order));
    const archived = new Map(machine.runtime.workspaces.items.map(ws => [ws.id, ws.archived]));
    if (machine !== this.machine) {
      machine.runtime.receive(machine.connection, snapshot);
      this.pruneAgentSelection();
      this.noticeAutoArchived(machine, archived);
      this.keepActiveOrder();
      if (this.corgi_setup) this.corgi_setup.auto_order_others = this.autoOrderOthers();
      return;
    }
    const had = this.runtime.workspaces.items.length > 0;
    if (had) this.observeFocus();
    const previous_focus = had ? (this.focused()?.id ?? 0) : 0;
    const previous_workspace = had ? this.current().id : 0;
    const previous_token = had ? this.model().revision : 0n;
    const was_archived = had && this.current().archived;
    this.runtime.receive(this.connection, snapshot);
    this.noticeAutoArchived(machine, archived);
    this.keepActiveOrder();
    // Another viewer may have changed it while setup is open.
    if (this.corgi_setup) {
      this.corgi_setup.auto_order = this.runtime.workspace_auto_order;
      this.corgi_setup.auto_order_others = this.autoOrderOthers();
    }
    if (this.current().archived && (!was_archived || !had)) {
      const active = this.runtime.workspaces.items.find(w => !w.archived);
      if (active) this.switchWorkspace(active.id);
    }
    if (!this.archivedWorkspaces().length) {
      this.archived_expanded = false;
      this.archived_offset = 0;
    }
    this.trackRunning();
    const live = new Set<string>();
    for (const machine of this.machines) {
      for (const pane of machine.runtime.panes) {
        if (pane.agent.provider !== null) live.add(viewerRef.pane(machine.id, pane.id));
      }
      for (const session of machine.runtime.sessions) live.add(viewerRef.headless(machine.id, session.id));
    }
    this.agent_since.keep(live);
    this.prompt_stale = true;
    if (!this.prompt_resumed) {
      this.prompt_resumed = true;
      void this.resumePrompt();
    }
    this.pruneAgentSelection();
    if (this.agent_launcher) {
      const starred = this.historyStars();
      for (const entry of this.agent_launcher.history.entries)
        entry.starred = starred.has(`${entry.provider}:${entry.session}`);
    }
    if (previous_workspace !== this.current().id || previous_token !== this.model().revision) this.cancelDividers();
    if (previous_focus !== 0 && previous_focus !== (this.focused()?.id ?? 0)) {
      this.copy_mode = false;
      this.search_mode = false;
      this.selection = null;
      this.message = "";
      this.headless_notice = null;
    }
    this.reconcile();
    this.observeFocus();
  }
  /** Crosses out a pane menu's Move to new tab while the pane is alone in its tab. */
  private offerBreak(menu: TabMenu): void {
    const model = this.model(),
      tab = model.tabForPane(menu.tab);
    if (tab === null || model.paneCount(model.tabs[tab].root) === 1) menu.off.add("break");
    else menu.off.delete("break");
  }
  /** Names each workspace auto-order archived since the last snapshot,
   * given which were `archived` before it. */
  private noticeAutoArchived(machine: Machine, archived: Map<number, boolean>): void {
    for (const ws of machine.runtime.workspaces.items)
      if (ws.archived && ws.auto_archived && archived.get(ws.id) === false) {
        const name = ws.name;
        this.notice(i18n.t` Auto-archived ${name}`);
      }
  }
  reconcile(): void {
    if (this.agent_picker && this.agent_picker.workspace !== this.current().id) this.agent_picker = null;
    if (this.agent_launcher) this.agent_launcher.worktrees = this.current().worktrees ?? null;
    if (this.sidebar_focus && this.sidebarView([]).width === 0) this.leaveSidebar();
    if (this.port_menu) {
      const links = this.port_menu;
      const count = sidebar.urlCount(this.portWorkspaceEntry(links.workspace));
      if (count === 0) this.port_menu = null;
      else links.selected = Math.min(links.selected, count - 1);
    }
    if (this.tab_menu && this.tabMenuStale(this.tab_menu)) this.tab_menu = null;
    if (this.tab_menu) {
      const menu = this.tab_menu;
      if (menu.workspace) menu.archived = this.runtime.workspaces.items.find(w => w.id === menu.tab)!.archived;
      if (menu.pane) this.offerBreak(menu);
    }
    if (this.selection && this.pane(this.selection.pane) === null) this.selection = null;
    if (this.archive_dialog) {
      const workspace = this.runtime.workspaces.items.find(w => w.id === this.archive_dialog!.workspace);
      if (!workspace || workspace.archived) this.archive_dialog = null;
    }
    const dialog = this.name_dialog;
    if (dialog) {
      const target = dialog.target;
      const stale =
        "rename" in target
          ? this.tabIndex(target.rename) === null
          : "pane" in target
            ? this.pane(target.pane) === null
            : "agent" in target
              ? this.pane(target.agent) === null
              : "fork" in target
                ? this.pane(target.fork) === null
                : false;
      if (stale) this.dismissName();
    }
    const open = this.inline_rename;
    if (open) {
      const gone = viewerRef.isPane(open.target)
        ? this.pane(viewerRef.parts(open.target).id) === null
        : this.runtime.workspaces.index(viewerRef.parts(open.target).id) === null;
      if (gone) this.closeInlineRename();
    }
    for (const id of this.remembered_names.keys()) if (this.pane(id) === null) this.remembered_names.delete(id);
    this.dirty = true;
  }
  /** Waits until no task runs; for the test driver. */
  async settle(): Promise<void> {
    await this.tasks.idle();
  }
  /** Expires held input, as `input` routed it: `dropped` says it came
   * while its machine dropped input. */
  async expireInput(current = () => true, dropped = false): Promise<void> {
    this.dropping_input = dropped;
    try {
      await this.expire(current);
    } finally {
      this.dropping_input = false;
    }
  }
  private async expire(current: () => boolean): Promise<void> {
    const machine = this.machine,
      input = this.input_state;
    const valid = () => current() && this.machine === machine && this.input_state === input;
    if (!valid()) return;
    const drag = this.input_state.tab_drag;
    if (drag) {
      if (!this.validTabDrag(drag)) this.cancelDock();
      else if (drag.dragging && this.pointer) {
        const now = milliTimestamp();
        if (drag.hover && now - drag.hover.since >= 500) {
          const index = this.model().tabIndex(drag.hover.tab);
          drag.hover = null;
          drag.edge = null;
          if (index !== null) {
            this.nav().active = index;
            this.dirty = true;
          }
        }
        if (drag.scroll && now >= drag.scroll.due) {
          this.scrollTabs(drag.scroll.forward);
          drag.scroll.due = now + 250;
        }
        drag.update(this.layoutView(), this.pointer.x, this.pointer.y, this.tabSpace(), now);
      }
    }
    const startup_second = Math.floor(Date.now() / 1000);
    if (this.runtime.startup_waits.length && startup_second !== this.startup_second) {
      this.startup_second = startup_second;
      this.dirty = true;
    }
    this.wakeFocused();
    this.pollPrompt();
    if (!valid()) return;
    if (this.agent_drag?.scrolling()) {
      const entries = this.sidebarEntries(),
        now = milliTimestamp(),
        offset = this.agent_drag.scroll(this.sidebarView(entries), this.current().id, now);
      if (offset !== null) {
        this.setColumnOffset(this.agent_drag.scroll_column, offset);
        this.agent_drag.scrolled(this.sidebarView(entries), this.current().id, now);
        this.dirty = true;
      }
    }
    if (this.workspace_drag?.scrolling()) {
      const drag = this.workspace_drag,
        entries = drag.compact ? this.sidebarEntries() : [],
        ids = this.dragWorkspaceIds(entries, drag.compact),
        now = milliTimestamp(),
        offset = drag.scroll(this.sidebarView(entries), ids, now);
      if (offset !== null) {
        if (drag.compact) this.setColumnOffset(drag.scroll_column, offset);
        else this.workspace_offset = offset;
        drag.scrolled(this.sidebarView(entries), ids, now);
        this.dirty = true;
      }
    }
    this.tickFilePanes();
    if (this.onboarding && (await this.onboarding.poll(this.rpc()))) this.dirty = true;
    if (this.onboarding?.done) await this.finishOnboarding();
    if (!valid()) return;
    if (this.corgi_setup && (await this.corgi_setup.poll(this.rpc(), this.width, this.height))) this.dirty = true;
    if (!valid()) return;
    const hover = this.pollMenuHover();
    const launcher = this.pollLauncher(hover === "launcher");
    if (launcher) await launcher;
    if (!valid()) return;
    this.pollScopeMenu(hover === "scope");
    if (this.link_tooltip.due(milliTimestamp(), this.machine.latency())) this.dirty = true;
    if (this.link_tooltip.copied_until !== 0 && milliTimestamp() >= this.link_tooltip.copied_until) {
      this.link_tooltip.copied_until = 0;
      this.dirty = true;
    }
    if (this.git_aim && milliTimestamp() - this.git_aim.at >= gitTooltip.aim_ms) {
      // The pointer stopped short of the card: what it rests on takes over.
      this.git_aim = null;
      if (this.gitWorkspace() !== null) this.link_tooltip.move();
      this.dirty = true;
    }
    if (this.resource_aim && milliTimestamp() - this.resource_aim.at >= resourceTooltip.aim_ms) {
      // The pointer stopped short of the card: what it rests on takes over.
      this.resource_aim = null;
      if (this.resourceDetail() !== null) this.link_tooltip.move();
      this.dirty = true;
    }
    if (this.copy_feedback_until !== 0 && milliTimestamp() >= this.copy_feedback_until) {
      this.copy_feedback_until = 0;
      this.dirty = true;
    }
    if (this.added_feedback && milliTimestamp() >= this.added_feedback.until) {
      this.added_feedback = null;
      this.dirty = true;
    }
    if (this.pending_copy && milliTimestamp() >= this.pending_copy.due) this.flushPendingCopy();
    // A link that comes or goes under a pointer at rest.
    if (
      this.pointer &&
      this.machines.some(m => m.link_forwards && m.forwards) &&
      milliTimestamp() >= this.link_recheck_at
    ) {
      this.link_recheck_at = milliTimestamp() + link_recheck_ms;
      this.reserveLink(this.pointer.x, this.pointer.y, false);
    }
    const open = this.pending_open;
    if (open && milliTimestamp() >= open.due) {
      this.pending_open = null;
      // Dropped once its pane closed or lost focus.
      if (this.showsPane(open)) this.openLink(open.url, open.machine, open.file);
    }
    if (this.signin_exit) {
      if (this.signin_exit.tick(milliTimestamp())) this.dirty = true;
      if (
        this.signin_exit.done ||
        !this.signin_exit.fits(this.width, this.height) ||
        this.prefs.corgi_intensity === 0
      ) {
        this.signin_exit = null;
        this.dirty = true;
      }
    }
    if (this.account_removals.size > 0) await this.finishAccountRemovals();
    if (!valid()) return;
    const removal = this.worktree_card.removal;
    this.followRemoval();
    if (removal.phase !== "idle") {
      removal.advance(milliTimestamp());
      if (removal.animating(milliTimestamp())) this.dirty = true;
    }
    const launch = this.agent_launcher;
    if (launch?.transition.tick(milliTimestamp())) this.dirty = true;
    if (this.scope_menu?.transition.tick(milliTimestamp())) this.dirty = true;
    if (this.corgi_setup?.tickSidebar(milliTimestamp())) this.dirty = true;
    const model = this.launcherModel();
    // Opening Manage agents looks for agents once per viewer.
    const opened = !!model?.managing && !this.was_managing;
    this.was_managing = !!model?.managing;
    if (model?.managing) {
      if (opened && this.find_agents !== "asked") {
        this.find_agents = "asked";
        this.findAgents();
      }
      const finding = this.finding_agents !== null || milliTimestamp() < this.finding_agents_until;
      if (finding || model.finding !== finding) this.dirty = true;
      model.finding = finding;
    }
    if (
      model?.managing &&
      (!this.corgi_setup || this.corgi_setup.managing()) &&
      model.manager.tick(model.manageModel())
    )
      this.dirty = true;
    // A brief being written glimmers.
    if (
      this.worktreeDetail() !== null &&
      [...(this.worktree_card.briefs?.values() ?? [])].some(b => b.phase === "writing")
    )
      this.dirty = true;
  }

  /** The workspace whose worktrees' uncommitted files to scan: the overview's, or
   * the current one while the launcher lists its checkouts. */
  worktreeDetailWanted(machine = this.machine): number | null {
    const owner = this.worktreeDetail();
    const resolved = this.resolveWorkspace(owner);
    if (resolved?.machine === machine) return resolved.workspace.id;
    return machine === this.machine && this.agent_launcher?.worktree.mode === "open" ? this.current().id : null;
  }
  worktreeDetail(): viewerRef.Workspace | null {
    const owner = this.worktree_card.workspace,
      resolved = this.resolveWorkspace(owner);
    if (!owner || (!this.worktree_card.pinned && !this.hoverIdle()) || !resolved || this.stale(resolved.machine))
      return null;
    return this.worktree_card.pinned || (this.link_tooltip.shown && this.link_tooltip.target?.worktree === owner)
      ? owner
      : null;
  }
  closeWorktreeCard(): void {
    this.worktree_card.clear();
    this.worktree_agents.previewed = null;
    this.link_tooltip.cancel();
    this.dirty = true;
  }
  private openWorktreeCard(owner: viewerRef.Workspace, pinned: boolean): void {
    const resolved = this.resolveWorkspace(owner);
    if (!resolved || this.stale(resolved.machine)) return;
    this.closeMenu();
    this.sidebar_open = true;
    this.setWorktreeOwner(owner);
    this.worktree_card.pinned = pinned;
    const rows = this.workspaceRows();
    this.worktree_card.anchor = sidebar.worktreeBadge(this.workspaceSidebarView(rows), rows, owner)?.y ?? 3;
    this.dirty = true;
  }
  private setWorktreeOwner(owner: viewerRef.Workspace): void {
    const card = this.worktree_card;
    if (card.workspace === owner) return;
    card.clear();
    card.removal =
      [...this.removals].find(
        ([, removal]) => removal.runtime === this.resolveWorkspace(owner)?.machine.runtime && removal.owner === owner,
      )?.[0] ?? new worktreeRemoval.Hold();
    card.workspace = owner;
  }
  /** The open overview reads only its owning machine's snapshot. */
  private worktreeCard(): worktreeTooltip.State | null {
    const owner = this.resolveWorkspace(this.worktreeDetail());
    if (!owner) return null;
    const ws = owner.workspace,
      snapshot = ws.worktrees;
    this.worktree_card.agents = snapshot
      ? worktreeAgents.counts(
          snapshot,
          this.machineAgents(ws.id, owner.machine).map(({ entry }) => entry),
        )
      : null;
    this.worktree_card.briefs = owner.machine.runtime.inference.uses.worktrees
      ? new Map(ws.worktree_briefs.map(b => [b.path, b]))
      : null;
    const card = this.worktree_card,
      entries = card.entries(snapshot),
      selected = entries[card.index(entries)];
    card.asleep =
      snapshot && selected && owner.machine === this.machine && !this.launch_previews.history.pending
        ? {
            path: selected.path,
            count: worktreeAgents.conversations(snapshot, selected.path, this.mergedHistory(), this.openSessions())
              .length,
          }
        : null;
    return this.worktree_card;
  }
  /** A press on the resource card: a bar button, a row to select, or a heading to sort by. */
  private async clickResource(rect: Rect, x: number, y: number): Promise<void> {
    const card = this.resource_card,
      button = card.pinned ? resourceTooltip.buttonAt(rect, x, y) : null,
      row = resourceTooltip.rowAt(rect, x, y, card.gpus),
      key = row === null ? null : card.order[(card.pinned ? card.offset : 0) + row];
    if (button === "go") return this.perform({ name: "resource-go" });
    if (button) return this.perform({ name: "resource-signal", value: button });
    if (key) card.pin(key);
    else card.click(rect, x, y);
  }
  /** The row under the pointer is selected, pinned or not. */
  private hoverResource(rect: Rect, x: number, y: number): void {
    const card = this.resource_card,
      row = resourceTooltip.rowAt(rect, x, y, card.gpus),
      key = row === null ? null : card.order[(card.pinned ? card.offset : 0) + row];
    if (key) card.selected = key;
  }
  /** An arrow or Enter over the hovered resource card holds it open for the
   * keyboard. Without a hovered row it selects the top one and takes the key. */
  private pinResourceInput(input: string): boolean {
    const card = this.resource_card;
    if (card.pinned || this.resourceDetail() === null) return false;
    const key = keys.parse(input),
      event = keyboard.decode(input);
    if (
      input !== "\r" &&
      key !== "up" &&
      key !== "down" &&
      !(event && [13, keyboard.arrow_up, keyboard.arrow_down].includes(event.codepoint))
    )
      return false;
    const hovered = card.chosen();
    card.pin();
    return !hovered;
  }
  /** The pinned resource card's keys: htop's, where it has them. */
  private resourceKey(input: string): Action | null {
    switch (input.length === 1 ? input : keys.parse(input)) {
      case "\x1b":
        return { name: "resource-close" };
      case "\r":
        return { name: "resource-go" };
      case " ":
        return { name: "resource-tag" };
      case "c":
        return { name: "resource-tag-tree" };
      case "u":
        return { name: "resource-untag" };
      case "t":
        return { name: "resource-signal", value: "term" };
      case "k":
        return { name: "resource-signal", value: "kill" };
      case "\x0e":
      case "down":
        return { name: "resource-next" };
      case "\x10":
      case "up":
        return { name: "resource-prev" };
      case "left":
        return { name: "resource-sort", value: "left" };
      case "right":
        return { name: "resource-sort", value: "right" };
    }
    return null;
  }
  private resourceProcesses(): resourceTooltip.Process[] {
    const id = this.resource_card.workspace;
    return id === null ? [] : (this.rowResources(id)?.workspaces.find(w => w.id === id)?.processes ?? []);
  }
  private selectedProcess(): resourceTooltip.Process | null {
    return resourceTooltip.find(this.resourceProcesses(), this.resource_card.selected);
  }
  /** Where a process runs, as its workspace and tab; null in a background session. */
  private processPlace(p: resourceTooltip.Process | null): string | null {
    const pane = p?.pane ?? null,
      owner = this.resource_card.workspace === null ? null : this.rowOf(this.resource_card.workspace),
      ws = pane === null ? null : owner?.machine.runtime.workspaces.owner(pane),
      tab = ws?.model.tabForPane(pane!) ?? null;
    if (!ws || tab === null) return null;
    const index = tab + 1;
    return `${ws.name} › ${ws.model.tabs[tab].title || i18n.t`tab ${index}`}`;
  }
  /** Sends the pinned card's signal to its targets, once its key comes twice. */
  private async signalProcesses(signal: Signal): Promise<void> {
    const card = this.resource_card,
      targets = card.targets();
    if (card.workspace === null || !targets.length) return;
    const owner = this.rowOf(card.workspace);
    if (!owner || !owner.machine.presence().online || this.stale(owner.machine)) return;
    if (card.confirm !== signal) {
      card.confirm = signal;
      card.notice = "";
      return;
    }
    card.confirm = null;
    const names = targets.map(k => resourceTooltip.find(this.resourceProcesses(), k)?.name ?? `${k.pid}`);
    let gone = 0;
    for (const k of targets)
      try {
        await call(owner.machine.connection, "process.signal", {
          workspace: owner.id,
          pid: k.pid,
          start: BigInt(k.start),
          signal,
        });
      } catch (error) {
        if (!errors.is(error, "NoProcess")) throw error;
        gone++;
      }
    card.tagged = [];
    const count = targets.length,
      what = count === 1 ? names[0] : i18n.t`${count} processes`,
      signalName = signal === "kill" ? "SIGKILL" : "SIGTERM",
      sent = i18n.t`Sent ${signalName} to ${what}`;
    card.notice =
      gone === targets.length
        ? i18n.t`${what} already exited`
        : gone
          ? i18n.t`${sent}; ${gone} had already exited`
          : sent;
  }
  private pinWorktreeInput(input: string): void {
    if (this.worktreeDetail() === null) return;
    const key = keys.parse(input),
      event = keyboard.decode(input);
    if (
      ["j", "k", "r", "e", "\r", "\t", "\x0e", "\x10", "\x1b", "\x7f", "\x08"].includes(input) ||
      key === "up" ||
      key === "down" ||
      key === "delete" ||
      key === "paste_start" ||
      (event &&
        [
          9,
          13,
          14,
          16,
          27,
          101,
          106,
          107,
          114,
          127,
          keyboard.arrow_up,
          keyboard.arrow_down,
          keys.logicalKey("delete").codepoint,
        ].includes(event.codepoint))
    )
      this.worktree_card.pinned = true;
  }
  private openSessions(): Set<string> {
    const open = new Set<string>();
    for (const pane of this.runtime.panes)
      if (pane.agent.provider && pane.agent.session) open.add(`${pane.agent.provider}:${pane.agent.session}`);
    for (const session of this.runtime.sessions)
      if (!session.exited && session.agent?.session) open.add(`${session.provider}:${session.agent.session}`);
    return open;
  }
  private browsingWorktree(): viewerRef.Worktree | null {
    const id = this.worktreeDetail();
    if (id === null || !this.worktreeRect()) return null;
    const snapshot = this.resolveWorkspace(id)?.workspace.worktrees,
      entries = this.worktree_card.entries(snapshot ?? null),
      checkout = entries[this.worktree_card.index(entries)];
    if (!checkout) return null;
    return { owner: id, path: checkout.path };
  }
  /** The checkout the agent list lights: the worktree browsed in the
   * overview, else where the launcher starts agents. */
  private spotlight(): sidebar.Spotlight | null {
    const selected = this.browsingWorktree();
    const owner = selected && this.resolveWorkspace(selected.owner);
    if (selected && owner?.machine === this.machine) return { workspace: selected.owner, path: selected.path };
    const spot = this.agent_launcher?.spotlight();
    return spot ? { ...spot, workspace: this.workspaceRef(spot.workspace) } : null;
  }
  /** A compact workspace click folds/unfolds when it has children, or selects
   * an empty workspace in Unified View so mouse users can still switch to it. */
  private clickCompactWorkspace(key: viewerRef.Workspace, entries: Entry[]): void {
    const header = entries.find(e => sidebar.isGroup(e.target) && e.target.group === key);
    const has_links = entries.some(e => sidebar.isLink(e.target) && e.target.workspace === key);
    if (
      this.agentListMode().render === "unified_workspace" &&
      header &&
      !header.group.folded &&
      header.group.agents === 0 &&
      !has_links
    ) {
      this.selectRow(key);
      return;
    }
    this.toggleGroup(key);
  }
  private workspacePressAt(x: number, y: number): boolean {
    if (!this.compactSidebar()) return this.sidebarView([]).hit(x, y).tag === "workspace";
    const entries = this.sidebarEntries(),
      hit = this.sidebarView(entries).hit(x, y);
    return hit.tag === "entry" && hit.entry < entries.length && sidebar.isGroup(entries[hit.entry].target);
  }
  private worktreeAgentContains(x: number, y: number, button = 0): boolean {
    const side = this.sidebarView([]),
      list = side.agents(),
      lx = x - side.agentsX();
    if (!(list.width > 0 && lx >= 0 && lx < list.width - 1 && y >= list.middle() + 2 && y < list.rows)) return false;
    if (!this.compactSidebar() || button === 64 || button === 65) return true;
    const entries = this.sidebarEntries(),
      hit = this.sidebarView(entries).hit(x, y);
    if (hit.tag !== "entry" || hit.entry >= entries.length) return false;
    const target = entries[hit.entry].target;
    return !sidebar.isGroup(target) && !sidebar.isMachine(target) && !sidebar.isLink(target);
  }
  /** Keeps a browsed worktree in the agent list. One with no agents gets its
   * newest conversations back as hibernated agents, or, with none, the agent
   * picker there; otherwise its first agent takes focus. */
  private selectWorktreeOwner(owner: viewerRef.Workspace): boolean {
    const resolved = this.resolveWorkspace(owner);
    if (!resolved || this.stale(resolved.machine)) return false;
    if (resolved.machine !== this.machine) this.onMachine(resolved.machine, { workspace: resolved.workspace.id });
    return resolved.machine === this.machine;
  }
  private enterWorktreeAt(selection: viewerRef.Worktree, then: () => void = () => {}): void {
    if (this.selectWorktreeOwner(selection.owner))
      this.enterWorktree(
        { workspace: this.resolveWorkspace(selection.owner)!.workspace.id, path: selection.path },
        then,
      );
  }
  /** Shows a worktree's agents, bringing back asleep the ones it had, then
   * runs `then`, unless the user has gone elsewhere meanwhile. */
  private enterWorktree(selection: worktreeAgents.Selection, then: () => void = () => {}): void {
    this.worktree_card.pending_enter = null;
    const snapshot = this.runtime.workspaces.items.find(ws => ws.id === selection.workspace)?.worktrees;
    if (!snapshot || !worktrees.linked(snapshot).some(e => e.path === selection.path)) return;
    this.switchWorkspace(selection.workspace);
    const live = this.machineAgents(selection.workspace).some(({ entry: e }) =>
      worktreeAgents.belongs(snapshot, selection.path, e),
    );
    if (!live && this.launch_previews.history.pending) {
      const owner = this.workspaceRef(selection.workspace);
      if (this.worktreeDetail() !== owner) this.openWorktreeCard(owner, true);
      this.worktree_card.pinned = true;
      this.worktreeCard();
      this.worktree_card.select(selection.path);
      const here = this.here();
      this.worktree_card.pending_enter = () => {
        if (here()) this.enterWorktree(selection, then);
      };
      return;
    }
    const asleep = live
      ? []
      : worktreeAgents.conversations(snapshot, selection.path, this.mergedHistory(), this.openSessions());
    if (!live && asleep.length === 0) {
      if (this.current().id !== selection.workspace) this.switchWorkspace(selection.workspace);
      this.sidebar_open = true;
      this.openLauncher(true, selection.path);
      return;
    }
    if (live) {
      this.revealWorktree(selection, true);
      return then();
    }
    const here = this.here();
    this.later(async lane => {
      for (const e of asleep) {
        const resume = { workspace: selection.workspace, cwd: e.cwd, provider: e.provider, session: e.session };
        try {
          await this.execute({ "agent.resume": { ...resume, asleep: true, name: worktreeAgents.name(e) } }, lane);
        } catch (error) {
          if (lost(error)) throw error;
          this.notice((error as Error).message);
          break;
        }
      }
      if (!here()) return;
      this.revealWorktree(selection, false);
      then();
    });
  }
  /** Reviews a worktree from the overview or its heading: starts an agent
   * there to take the notes, focuses it, and pins the panel to its checkout. */
  private reviewWorktree(selection: worktreeAgents.Selection): void {
    this.worktree_card.clear();
    this.worktree_agents.previewed = null;
    this.closeMenu();
    const here = this.here();
    this.later(async lane => {
      const created = await this.execute(
        { "agent.create": { workspace: selection.workspace, cwd: selection.path, provider: null } },
        lane,
      );
      try {
        await this.execute({ "pane.rename": { target: created.pane, name: "Reviewer" } }, lane);
      } catch (error) {
        if (lost(error)) throw error;
      }
      if (here()) this.showReviewer(selection, created.pane);
    });
  }
  /** Focuses a worktree's new reviewer and pins the review panel to it. */
  private showReviewer(selection: worktreeAgents.Selection, pane: number): void {
    this.showLaunched(pane);
    this.revealWorktree(selection, false);
    if (!this.review.open) this.openReview();
    else {
      this.review.follow(this.reviewTarget());
      this.giveKeyboard("review");
    }
    this.review.pinned = this.review.open;
    this.dirty = true;
  }
  /** Focuses a shell waiting at its prompt in a worktree's folder, or opens
   * a tab there. A daemon that can't say which shells wait opens a tab. */
  private async openWorktreeFolder(selection: worktreeAgents.Selection): Promise<void> {
    const idle = await call(this.connection, "pane.idle", {
      workspace: selection.workspace,
      cwd: selection.path,
      first: true,
    }).catch(() => null);
    try {
      const shell = idle?.panes[0];
      if (shell && this.pane(shell.pane)) this.focusPane(shell.pane);
      else {
        if (this.current().id !== selection.workspace) this.switchWorkspace(selection.workspace);
        await this.create(null, selection.path, null, "");
      }
    } catch (error) {
      const name = basename(selection.path),
        reason = (error as Error).message;
      this.notice(i18n.t` Couldn't open ${name}: ${reason}`);
    }
    this.dirty = true;
  }
  /** Unfolds a worktree's group and scrolls to it, focusing its first agent if `focus`. */
  private revealWorktree(selection: worktreeAgents.Selection, focus: boolean): void {
    this.worktree_agents.folded.delete(worktreeAgents.key(selection));
    this.folded_groups = this.folded_groups.filter(id => id !== selection.workspace);
    if (this.current().id !== selection.workspace) this.switchWorkspace(selection.workspace);
    this.closeMenu();
    if (sidebar.hasSections(this.agentListMode())) {
      // Its agents may all be in folded sections; those open.
      const ws = this.runtime.workspaces.items.find(ws => ws.id === selection.workspace);
      for (const { entry } of this.machineAgents(selection.workspace))
        if (worktreeAgents.listedWorktree(ws?.worktrees ?? null, entry.target, entry.cwd) === selection.path)
          this.folded_sections.delete(this.shownSection(agentRows.qualify(entry, this.machine.id)));
    }
    this.sidebar_rows.discard();
    const entries = this.sidebarEntries();
    const index = entries.findIndex(
      e =>
        sidebar.isAgent(e.target) &&
        e.worktree?.workspace === this.workspaceRef(selection.workspace) &&
        e.worktree.path === selection.path,
    );
    if (focus && index >= 0) this.selectAgent(entries[index].target);
    else if (index >= 0) this.revealEntry(entries, index);
    this.dirty = true;
  }
  /** The section an agent's row shows in, from its entry in a workspace's list. */
  private shownSection(e: Entry): Section {
    return e.starred ? "starred" : this.agent_since.shown(sidebar.agentId(e)!, agentSections.section(e), e.focused);
  }
  /** A sidebar view with workspace hit regions: raw entries included while compact
   * (avoids `sidebarEntries()`'s spotlight recursion into `worktreeRect()`). */
  private workspaceSidebarView(rows: WorkspaceEntry[]): sidebar.View {
    return this.compactSidebar() ? this.sidebarView(this.agentEntries(), rows) : this.sidebarView([], rows);
  }
  private worktreeRect(side?: sidebar.View): Rect | null {
    const owner = this.resolveWorkspace(this.worktreeDetail());
    if (!owner) return null;
    const ws = owner.workspace;
    const rows = this.workspaceRows(),
      view = side ?? this.workspaceSidebarView(rows);
    const badge = sidebar.worktreeBadge(view, rows, this.workspaceRef(ws.id, owner.machine)),
      shown = worktreeTooltip.listing(ws?.worktrees ?? null, this.worktree_card);
    return worktreeTooltip.geometry(
      this.width,
      this.height,
      view.width,
      badge?.y ?? this.worktree_card.anchor,
      shown.entries.length,
      shown.closed,
      this.worktree_card.lines(),
    );
  }
  private worktreeHoverContains(x: number, y: number, side?: sidebar.View): boolean {
    const rect = this.worktreeRect(side);
    const owner = this.resolveWorkspace(this.worktree_card.workspace);
    if (!rect || !owner) return false;
    if (rect.contains(x, y)) return true;
    const rows = this.workspaceRows();
    const badge = sidebar.worktreeBadge(
      side ?? this.workspaceSidebarView(rows),
      rows,
      this.workspaceRef(owner.workspace.id, owner.machine),
    );
    return badge !== null && worktreeTooltip.between(rect, badge, x, y);
  }
  /** `machine`'s workspace whose readings the card shows, by its own id. */
  resourceWorkspace(machine = this.machine): number | null {
    const detail = this.resourceDetail(),
      row = detail === null ? null : this.rowOf(detail);
    return row && row.machine === machine && !this.stale(machine) ? row.id : null;
  }
  resourceDetail(): viewerRef.Workspace | null {
    const pinned = this.resource_card.pinned ? this.resource_card.workspace : null;
    if (this.prefs.resources.enabled && pinned !== null && this.rowResources(pinned) !== null) return pinned;
    if (!this.prefs.resources.enabled || !this.link_tooltip.shown || this.link_tooltip.target === null) return null;
    const id = this.link_tooltip.target.resource ?? null;
    if (id === null) return null;
    const row = this.workspaceRows().find(row => row.id === id);
    if (!row || row.unavailable) return null;
    const work = row.resources;
    if (work.cpu === null && work.memory === null && work.read === null && work.written === null) return null;
    return id;
  }
  private resourceRect(): Rect | null {
    if (this.resourceDetail() === null) return null;
    return resourceTooltip.geometry(
      this.width,
      this.height,
      this.sidebarView([]).width,
      this.resource_card.anchor,
      resourceTooltip.gpuCount(this.rowResources(this.resourceDetail()!) ?? this.runtime.resources),
    );
  }
  private resourceBridgeContains(rect: Rect, x: number, y: number): boolean {
    const side = this.sidebarView([]).width;
    if (rect.contains(x, y)) return true;
    // In a full-width top band, the card opens below the hovered row.
    if (side === this.width) return y === rect.y - 1 && x >= rect.x && x < rect.x + rect.w;
    // Bridge the resource row's right padding and sidebar divider so the
    // pointer can reach the card one cell at a time, including diagonally.
    return x >= sat(side, 2) && x < rect.x && y >= rect.y && y < rect.y + rect.h;
  }
  private resourceHoverContains(x: number, y: number): boolean {
    const rect = this.resourceRect();
    if (!rect) return false;
    if (this.resourceBridgeContains(rect, x, y)) return true;
    const aim = this.resource_aim;
    if (!aim) return false;
    return resourceTooltip.aimed(rect, aim, x, y);
  }
  /** The workspace whose readings card the pointer at (x, y) opens: its
   * readings row, or in the compact tree its line. */
  private resourceRowAt(x: number, y: number): WorkspaceEntry | null {
    if (!this.sidebarFrame().contains(x, y)) return null;
    const rows = this.workspaceRows();
    if (!this.compactSidebar()) return sidebar.resourceAt(this.sidebarView([], rows), rows, x, y);
    const entries = this.sidebarEntries();
    return sidebar.compactResourceAt(this.sidebarView(entries, rows), entries, rows, x, y);
  }
  /** Starts aiming when the pointer steps off the card's row toward the
   * card and keeps the card while each move stays inside the triangle. */
  private aimResource(x: number, y: number): void {
    const id = this.resourceDetail();
    if (id === null) {
      this.resource_aim = null;
      return;
    }
    const rect = this.resourceRect()!;
    const on_row = this.resourceRowAt(x, y)?.id === id;
    if (on_row || this.resourceBridgeContains(rect, x, y)) {
      this.resource_aim = null;
      return;
    }
    if (this.pointer) {
      const from = this.pointer;
      if (this.resourceRowAt(from.x, from.y)?.id === id) this.resource_aim = { x: from.x, y: from.y, at: 0 };
    }
    if (this.resource_aim) {
      if (resourceTooltip.aimed(rect, this.resource_aim, x, y)) this.resource_aim.at = milliTimestamp();
      else this.resource_aim = null;
    }
  }
  /** The workspace whose push card shows, held open or hovered. A failed
   * push's card only reports, so it has none. */
  private gitWorkspace(): sidebar.WorkspaceEntry | null {
    const card = this.git_card,
      id = card.pinned ? card.workspace : this.link_tooltip.shown ? (this.link_tooltip.target?.git ?? null) : null;
    if (id === null || id !== card.workspace) return null;
    const ws = this.workspaceRows().find(w => w.id === id);
    return ws && ws.git_push.phase !== "failed" ? ws : null;
  }
  private gitRect(ws: sidebar.WorkspaceEntry): Rect | null {
    return gitTooltip.geometry(ws, this.width, this.height, this.git_card.anchor.x, this.git_card.anchor.y);
  }
  /** The card, its label, and the label's row on to the card's right edge. */
  private gitBridgeContains(
    ws: sidebar.WorkspaceEntry,
    rect: Rect,
    x: number,
    y: number,
    side?: sidebar.View,
  ): boolean {
    const at = this.git_card.anchor;
    if (rect.contains(x, y) || (y === at.y && x >= at.x && x < rect.x + rect.w)) return true;
    const rows = this.workspaceRows();
    return (
      this.shownRow(sidebar.gitActionWorkspace(side ?? this.workspaceSidebarView(rows), rows, this.git_hover, x, y))
        ?.id === ws.id
    );
  }
  private gitHoverContains(x: number, y: number, side?: sidebar.View): boolean {
    const ws = this.gitWorkspace(),
      rect = ws ? this.gitRect(ws) : null;
    if (!ws || !rect) return false;
    if (this.gitBridgeContains(ws, rect, x, y, side)) return true;
    return this.git_aim !== null && gitTooltip.aimed(rect, this.git_aim, x, y);
  }
  /** Starts aiming when the pointer steps off the push label toward the
   * card and keeps the card while each move stays inside the triangle. */
  private aimGit(x: number, y: number): void {
    const ws = this.gitWorkspace(),
      rect = ws ? this.gitRect(ws) : null;
    if (!ws || !rect || this.gitBridgeContains(ws, rect, x, y)) {
      this.git_aim = null;
      return;
    }
    const from = this.pointer;
    if (from && !rect.contains(from.x, from.y) && this.gitBridgeContains(ws, rect, from.x, from.y))
      this.git_aim = { x: from.x, y: from.y, at: 0 };
    if (this.git_aim) {
      if (gitTooltip.aimed(rect, this.git_aim, x, y)) this.git_aim.at = milliTimestamp();
      else this.git_aim = null;
    }
  }
  /** An arrow or Enter over the hovered push card holds it open for the
   * keyboard. Without a hovered row it selects the heading and takes the key. */
  private pinGitInput(input: string): boolean {
    const card = this.git_card;
    if (card.pinned || this.gitWorkspace() === null) return false;
    const key = keys.parse(input),
      event = keyboard.decode(input);
    if (
      input !== "\r" &&
      key !== "up" &&
      key !== "down" &&
      !(event && [13, keyboard.arrow_up, keyboard.arrow_down].includes(event.codepoint))
    )
      return false;
    const hovered = card.selected !== null;
    card.pin();
    return !hovered;
  }
  /** The pinned push card's keys. */
  private gitKey(input: string): Action | null {
    switch (input.length === 1 ? input : keys.parse(input)) {
      case "\x1b":
        return { name: "git-close" };
      case "\r":
        return { name: "git-go" };
      case "j":
      case "\x0e":
      case "down":
        return { name: "git-next" };
      case "k":
      case "\x10":
      case "up":
        return { name: "git-prev" };
    }
    return null;
  }
  /** Opens a push card row's review: the panel on a pane in the workspace's
   * own checkout, pinned there when it isn't the focused one. */
  private async reviewPush(ws: sidebar.WorkspaceEntry, row: number): Promise<void> {
    const wanted = gitTooltip.review(ws, row);
    this.git_card.release();
    this.git_aim = null;
    this.link_tooltip.cancel();
    this.review.preview(null);
    this.dirty = true;
    if (!wanted) return;
    const pane = this.checkoutPane(ws);
    if (!pane) {
      const name = ws.name;
      this.notice(i18n.t` No pane in ${name}'s checkout to review from`);
      return;
    }
    this.review.pinned = false;
    if (!this.review.open) this.openReview();
    else this.enterReview();
    if (!this.review.open) return;
    this.review.follow(this.reviewTarget(pane));
    this.review.pinned = pane.id !== this.focused()?.id;
    this.review.showScope(wanted.scope, wanted.pick);
  }
  /** A pane whose review reads the workspace's own checkout: the focused
   * one when it does, else its first. */
  private checkoutPane(ws: sidebar.WorkspaceEntry): Pane | null {
    const linked = new Set(worktrees.linked(ws.worktrees).map(c => c.path));
    const panes = this.runtime.panes.filter(p => {
      if (this.workspaceRef(this.runtime.workspaces.owner(p.id)?.id ?? 0) !== ws.id) return false;
      const cwd = this.agentFolder(p);
      return (cwd === ws.cwd || cwd.startsWith(ws.cwd + i18n.t`/`)) && !linked.has(cwd);
    });
    const focused = this.focused();
    return panes.find(p => p.id === focused?.id) ?? panes[0] ?? null;
  }
  /** No modal, drag, or selection is claiming the pointer right now. */
  private hoverIdle(): boolean {
    return (
      this.signin_exit === null &&
      !this.hasMenu() &&
      this.menu() === null &&
      !this.editingName() &&
      !this.copy_mode &&
      this.selection === null &&
      this.workspace_drag === null &&
      this.input_state.tab_drag === null
    );
  }
  private linkAt(x: number, y: number, side?: sidebar.View): linkTooltip.Link | null {
    if (this.signin) {
      const s = this.signin;
      if (!s.typing || s.working || this.width < 30 || this.height < 10) return null;
      if (s.cols !== this.width || s.rows !== this.height) s.resize(this.width, this.height);
      const body = s.body(),
        r = this.signinRect();
      return linkTooltip.at(s.child!, new Rect(r.x + body.x, r.y + body.y, body.cols, body.rows), x, y);
    }
    if (this.corgi_setup) return linkTooltip.at(this.corgi_setup, new Rect(0, 0, this.width, this.height), x, y);
    const frame = side ?? this.sidebarFrame();
    if (frame.contains(x, y) && (side ?? this.sidebarView([])).hit(x, y).tag !== "none") return null;
    for (const place of this.layoutView().placements(this.area())) {
      if (!place.rect.contains(x, y)) continue;
      const pane = this.pane(place.id);
      if (!pane || pane.restoring) return null;
      return linkTooltip.at(pane.terminal, place.rect, x, y);
    }
    return null;
  }
  private linkHoverIdle(): boolean {
    if (this.signin) return this.signin.typing && !this.signin.working && this.signin_drag === null;
    // Setup's own links are all it shows a card for.
    if (this.corgi_setup) return !this.corgi_setup.draggingSlider();
    return this.hoverIdle();
  }
  /** The file a link in `pane` names on its machine, once checked: a path
   * from the folder its agent or shell works in, or a file:// link. An
   * image, or a binary file on another computer, shows in the link's card
   * rather than a peek. */
  private linkFileStatus(uri: string, path: boolean, pane: Pane | null): { file: LinkedFile | null; pending: boolean } {
    if (pane === null) return { file: null, pending: false };
    const ref = fileRef.parse(uri, path, this.machine.remote ? null : undefined);
    if (!ref) return { file: null, pending: false };
    const status = this.file_refs.get(ref, pane.agent.cwd || pane.cwd);
    if (status.kind === "pending") return { file: null, pending: true };
    return {
      file:
        status.kind === "file"
          ? { path: status.path, ref, image: linkThumbnail.isImage(status.path), binary: status.binary }
          : null,
      pending: false,
    };
  }
  private linkFile(uri: string, path: boolean, pane: Pane | null): LinkedFile | null {
    return this.linkFileStatus(uri, path, pane).file;
  }
  private hoveredFileStatus(link: linkTooltip.Link): { file: LinkedFile | null; pending: boolean } {
    return this.linkFileStatus(
      link.uri,
      link.path === true,
      this.runtime.panes.find(p => p.terminal === link.source) ?? null,
    );
  }
  private hoveredFile(link: linkTooltip.Link): LinkedFile | null {
    return this.hoveredFileStatus(link).file;
  }
  /** The peek open over a file's name, and where it is. */
  private fileCard(): { peek: filePeek.Peek; rect: Rect } | null {
    const target = this.link_tooltip.target,
      link = target?.link;
    if (!target?.file || !link || !this.link_tooltip.shown || !this.linkHoverIdle() || this.paste_card) return null;
    if (this.ui_mouse_down && this.file_press === null) return null;
    if (!linkTooltip.sameLink(this.linkAt(link.x, link.y), link)) return null;
    const peek = this.file_peeks.current;
    if (!peek) return null;
    let rect = filePeek.geometry(this.width, this.height, link, peek.expansion);
    if (!rect) return null;
    // Hovering over the card animates it bigger without moving visible lines; hold steady during a click.
    if (this.file_press === null) {
      const hovered = this.pointer !== null && rect.contains(this.pointer.x, this.pointer.y),
        now = milliTimestamp(),
        base = filePeek.geometry(this.width, this.height, link),
        base_rows = base ? filePeek.bodyRows(base) : filePeek.rows;
      if (hovered && !peek.expanded) filePeek.expand(peek, this.width, this.height, link, now);
      else if (!hovered && peek.expanded) filePeek.collapse(peek, base_rows, now);
      if (filePeek.step(peek, now, base_rows))
        this.next_frame = Math.min(this.next_frame, Date.now() + filePeek.frame_ms);
      rect = filePeek.geometry(this.width, this.height, link, peek.expansion) ?? rect;
    }
    return { peek, rect };
  }
  /** Whether the pointer is still on the file name whose peek waits to open. */
  private waitsOnFile(x: number, y: number): boolean {
    const target = this.link_tooltip.target;
    return target?.file === true && !this.link_tooltip.shown && linkTooltip.sameLink(this.linkAt(x, y), target.link);
  }
  /** Opens the peek's file in a pane: at the body row clicked, else at the line or range its text named. */
  private openPeek(peek: filePeek.Peek, row: number | null, total_rows: number): void {
    // The row that asks whether to scan for a far line starts the scan; the peek stays.
    if (row !== null && peek.hit(row, total_rows)?.kind === "find") {
      peek.find();
      this.dirty = true;
      return;
    }
    const clicked = row !== null ? peek.lineAt(row, total_rows) : peek.ref.line,
      in_range =
        clicked === null ||
        (peek.ref.line !== null &&
          (clicked === peek.ref.line ||
            (peek.ref.end_line !== null && clicked >= peek.ref.line && clicked <= peek.ref.end_line))),
      line = in_range ? peek.ref.line : clicked,
      end_line = in_range ? peek.ref.end_line : null,
      column = in_range ? peek.ref.column : null;
    this.link_tooltip.cancel();
    this.file_peeks.clear();
    void this.openFile(peek.path, line, column, end_line);
  }
  /** Records `id` as the most recently used file viewer pane on the current machine. */
  private rememberFilePane(id: number): void {
    const list = this.file_viewers.get(this.machine) ?? [];
    const next = [id, ...list.filter(existing => existing !== id)];
    if (next.length > 32) next.length = 32;
    this.file_viewers.set(this.machine, next);
  }
  /** All pane IDs in the current tab, whether zoomed or not. */
  private currentTabPanes(): number[] {
    const model = this.model();
    if (model.count === 0) return [];
    const out: number[] = [];
    const walk = (i: number) => {
      const node = model.nodes[i];
      if (!node) return;
      if ("pane" in node) out.push(node.pane);
      else {
        walk(node.split.first);
        walk(node.split.second);
      }
    };
    walk(model.tabs[this.nav().active].root);
    return out;
  }
  /** The most recently used switchable file viewer pane in the current tab, if one is active. */
  private reusableFilePane(): Pane | null {
    const viewers = new Map<number, Pane>();
    for (const id of this.currentTabPanes()) {
      const pane = this.pane(id);
      if (pane?.view?.switchable) viewers.set(id, pane);
    }
    if (viewers.size === 0) return null;
    for (const id of this.file_viewers.get(this.machine) ?? []) {
      const pane = viewers.get(id);
      if (pane) return pane;
    }
    return [...viewers.values()].at(-1) ?? null;
  }
  /** How a pane on `machine` runs Corgi: as this viewer runs, or on another
   * computer as its daemon does, which also puts itself first on a pane's PATH. */
  private corgiOn(machine: Machine): string[] {
    return machine.remote ? [machine.executable || "corgi"] : corgiCommand();
  }
  /** Opens `path` in the last-used viewer pane of this tab, or splits a new `corgi __view` pane beside focus. */
  private async openFile(
    path: string,
    line: number | null,
    column: number | null,
    end_line: number | null = null,
  ): Promise<void> {
    const end = line !== null && end_line !== null && end_line > line ? end_line : null;
    const reuse = this.reusableFilePane();
    if (reuse) {
      const file: FileView = { path, line, end_line: end, column },
        name = basename(path);
      this.rememberFilePane(reuse.id);
      this.file_panes.open(
        reuse.id,
        file,
        this.filesOn(this.machine).files,
        Date.now(),
        reason => this.notice(i18n.t` Couldn't open ${name}: ${reason}`),
        this.machine.latency(),
      );
      reuse.terminal.send(filePane.openRequest(file));
      this.showCreated(reuse.id);
      return;
    }
    const argv = [...this.corgiOn(this.machine), "__view", path];
    if (line !== null) argv.push("--line", String(line));
    if (end !== null) argv.push("--end-line", String(end));
    if (column !== null) argv.push("--column", String(column));
    try {
      const id = await this.create("horizontal", dirname(path), "exec " + shellWords(argv), basename(path));
      this.rememberFilePane(id);
    } catch (error) {
      const name = basename(path),
        reason = errors.name(error) ?? i18n.t`unknown error`;
      this.notice(i18n.t` Couldn't open ${name}: ${reason}`);
    }
  }
  private linkCard(): linkTooltip.Card | null {
    const link = this.link_tooltip.target?.link;
    if (this.link_tooltip.target?.file) return null;
    if (!link || !this.link_tooltip.shown || !this.linkHoverIdle() || this.paste_card || this.ui_mouse_down)
      return null;
    const source = this.linkAt(link.x, link.y);
    if (!linkTooltip.sameLink(source, link)) return null;
    const file = this.hoveredFile(link);
    const open = this.desktopOpen(file),
      download = this.remoteDownload(file),
      loaded = this.linkThumbnail(file),
      fit = (o: linkTooltip.OpenTarget | undefined, d: boolean) =>
        loaded && linkTooltip.fit(this.width, this.height, link, loaded, { open: o ? o.kind : false, download: d });
    // The picture comes first: where action rows leave it no room, their shortcuts still act.
    const thumbnail =
      (open && download && fit(open, true)) ||
      (open && fit(open, false)) ||
      (download && fit(undefined, true)) ||
      fit(undefined, false) ||
      null;
    let open_row = false,
      download_row = false;
    if (
      open &&
      download &&
      linkTooltip.geometry(this.width, this.height, link, thumbnail, { open: open.kind, download: true })
    ) {
      open_row = true;
      download_row = true;
    } else if (open && linkTooltip.geometry(this.width, this.height, link, thumbnail, { open: open.kind })) {
      open_row = true;
    } else if (download && linkTooltip.geometry(this.width, this.height, link, thumbnail, { download: true })) {
      download_row = true;
    }
    return {
      link,
      copied: this.link_tooltip.copied_until > milliTimestamp(),
      thumbnail,
      open,
      open_row,
      download,
      download_row,
      keyless: !!this.signin || !!this.corgi_setup || this.reviewKeys(),
      selected: this.chosenLinkRow(open_row, download_row),
    };
  }
  /** The row the arrow keys chose, while the pointer stays where it was then. */
  private chosenLinkRow(open_row: boolean, download_row: boolean): linkTooltip.Button | undefined {
    const chosen = this.link_tooltip.chosen,
      pointer = this.pointer;
    if (!chosen || pointer?.x !== chosen.x || pointer.y !== chosen.y) return undefined;
    if (chosen.button === "copy") return "copy";
    if (chosen.button === "open") return open_row ? "open" : undefined;
    return download_row ? "download" : undefined;
  }
  private linkCardRect(card: linkTooltip.Card): Rect | null {
    return linkTooltip.cardGeometry(this.width, this.height, card);
  }
  /** The action of a key a shown card takes: its rows' own keys, which act
   * as clicking the row does, the arrows between rows, and Enter and Escape
   * once an arrow has chosen one. Null for keys that dismiss it and reach
   * the pane. */
  private linkCardKey(key: keyboard.Key): Action | null {
    const m = key.mods;
    if (this.prefix || m.ctrl || m.alt || m.super || m.shift) return null;
    const card = this.pointedLinkCard() && this.linkCard();
    if (!card || card.keyless) return null;
    switch (key.codepoint) {
      case keyboard.arrow_down:
        return { name: "link-next" };
      case keyboard.arrow_up:
        return { name: "link-prev" };
      case 13:
        return card.selected ? { name: "link-go" } : null;
      case 27:
        return card.selected ? { name: "link-close" } : null;
    }
    const button = linkTooltip.keyButton(key.codepoint);
    if (!button) return null;
    if (button === "copy") return { name: "copy-link" };
    if (button === "open") return card.open ? { name: card.open.kind === "file" ? "open-file" : "open-image" } : null;
    return card.download ? { name: "download-file" } : null;
  }
  /** The image or remote binary file a card opens in this computer's desktop viewer. */
  private desktopOpen(file: LinkedFile | null): linkTooltip.OpenTarget | undefined {
    if (!file || !this.host.opens_desktop) return undefined;
    if (file.image) return { path: file.path, kind: "image" };
    if (this.machine.remote && file.binary) return { path: file.path, kind: "file" };
    return undefined;
  }
  /** The remote binary file a card downloads to this computer. */
  private remoteDownload(file: LinkedFile | null): string | undefined {
    return this.machine.remote && file && (file.image || file.binary) ? file.path : undefined;
  }
  private pointedLinkCard(): linkTooltip.Link | null {
    const pointer = this.pointer,
      link = this.link_tooltip.target?.link;
    return pointer && link && this.linkHoverContains(pointer.x, pointer.y) ? link : null;
  }
  /** The link under the pointer when no card covers it. */
  private uncoveredLink(): linkTooltip.Link | null {
    const pointer = this.pointer;
    if (!pointer || this.connection_card?.rect.contains(pointer.x, pointer.y)) return null;
    const { x, y } = pointer;
    if (
      !this.signin &&
      !this.corgi_setup &&
      (this.worktreeHoverContains(x, y) || this.resourceHoverContains(x, y) || this.gitHoverContains(x, y))
    )
      return null;
    return this.linkAt(x, y);
  }
  /** The link a card shortcut acts on: the card's even when the shortcut
   * has dismissed it, or the one under the pointer that no card covers. */
  private pointedLink(): linkTooltip.Link | null {
    if (!this.pointer || !this.linkHoverIdle() || this.ui_mouse_down || this.paste_card) return null;
    const pointed = this.input_state.key_link ?? this.pointedLinkCard() ?? this.uncoveredLink();
    const link = pointed && this.linkAt(pointed.x, pointed.y);
    return link && linkTooltip.sameLink(link, pointed) ? link : null;
  }
  private pointedOpen(): linkTooltip.OpenTarget | undefined {
    const link = this.pointedLink();
    return link ? this.desktopOpen(this.hoveredFile(link)) : undefined;
  }
  private pointedImage(): string | undefined {
    const open = this.pointedOpen();
    return open?.kind === "image" ? open.path : undefined;
  }
  private pointedDownload(): string | undefined {
    const link = this.pointedLink();
    return link ? this.remoteDownload(this.hoveredFile(link)) : undefined;
  }
  /** Loads the thumbnail on the pane's machine when the host shows Kitty
   * images and reports its cell size. */
  private linkThumbnail(file: LinkedFile | null): linkTooltip.Thumbnail | null {
    const cell = this.cell_pixels;
    if (!this.supports_kitty_graphics || !cell) return null;
    return file?.image ? this.thumbnails.get(file.path, this.filesOn(this.machine).files, cell) : null;
  }
  private linkHoverContains(x: number, y: number): boolean {
    const file = this.fileCard();
    if (file)
      return file.rect.contains(x, y) || linkTooltip.sameLink(this.linkAt(x, y), this.link_tooltip.target?.link);
    const card = this.linkCard();
    if (!card) return false;
    if (this.linkCardRect(card)?.contains(x, y)) return true;
    const link = this.linkAt(x, y);
    return linkTooltip.sameLink(link, card.link);
  }
  /** The same button capture for every terminal showing a link card. */
  private async linkMouse(button: number, x: number, y: number, release: boolean): Promise<boolean> {
    // The file peek scrolls under the wheel and opens its file on a click.
    const file = this.fileCard();
    if (this.file_press !== null) {
      this.pointer = { x, y };
      this.dirty = true;
      if (release) {
        const press = this.file_press;
        this.file_press = null;
        if (button === 0 && file?.rect.contains(x, y) && filePeek.bodyRow(file.rect, x, y) === press.row)
          this.openPeek(file.peek, press.row, filePeek.bodyRows(file.rect));
      }
      return true;
    }
    // The wheel scrolls the peek only while the pointer is over the card;
    // a sideways scroll does nothing rather than close it.
    if (file && !release && (button & 0xe0) === 64 && file.rect.contains(x, y)) {
      if ((button & 2) === 0) filePeek.wheel(file.peek, (button & 1) === 0, filePeek.bodyRows(file.rect));
      this.pointer = { x, y };
      this.dirty = true;
      return true;
    }
    if (file?.rect.contains(x, y) && !release) {
      if (button === 0) this.file_press = { row: filePeek.bodyRow(file.rect, x, y) };
      else if (button !== 35) return false;
      this.pointer = { x, y };
      this.dirty = true;
      return true;
    }
    const card = this.linkCard(),
      rect = card ? this.linkCardRect(card) : null,
      hit = card && rect ? linkTooltip.buttonAt(rect, card, x, y) : null;
    if (this.link_press !== null) {
      this.pointer = { x, y };
      this.dirty = true;
      if (release) {
        const pressed = this.link_press;
        this.link_press = null;
        if (button === 0 && card?.link === pressed.link && hit === pressed.button) {
          if (hit === "copy") await this.perform({ name: "copy-link" });
          if (
            hit === "open" &&
            card.open &&
            card.open.path === pressed.open?.path &&
            card.open.kind === pressed.open?.kind
          )
            await this.perform({ name: card.open.kind === "file" ? "open-file" : "open-image" });
          if (hit === "download" && card.download && card.download === pressed.download)
            await this.perform({ name: "download-file" });
        }
      }
      return true;
    }
    if (rect?.contains(x, y) && !release && (button === 35 || button === 0)) {
      this.pointer = { x, y };
      if (button === 0) this.link_press = { link: card!.link, button: hit, open: card!.open, download: card!.download };
      this.dirty = true;
      return true;
    }
    return false;
  }
  /** Movement arms hover; clicks, drags and scrolling dismiss it. */
  private moveHover(button: number, x: number, y: number, release: boolean): void {
    const moved = this.pointer === null || this.pointer.x !== x || this.pointer.y !== y;
    if (moved && !release && isHover(button)) this.reserveLink(x, y);
    if (!release && isHover(button)) {
      if (
        moved &&
        !this.linkHoverContains(x, y) &&
        // Moving along a file's name keeps its peek's wait.
        !this.waitsOnFile(x, y) &&
        (this.signin ||
          (!this.resourceHoverContains(x, y) && !this.worktreeHoverContains(x, y) && !this.gitHoverContains(x, y)))
      ) {
        const detail = this.signin ? null : this.resourceDetail();
        if (detail === null || this.resourceRowAt(x, y)?.id !== detail) this.link_tooltip.move();
        this.launcher_hover_blocked = false;
      }
    } else {
      this.menu_hover = null;
      this.link_tooltip.cancel();
      this.dirty = true;
    }
    if (moved) {
      this.pointer = { x, y };
      this.dirty = true;
    }
  }
  /** A link to another machine's loopback, under the pointer, reserves its
   * port here, so the host terminal's Cmd+click opens it forwarded. */
  private reserveLink(x: number, y: number, moved = true): void {
    if (!this.machines.some(m => m.link_forwards && m.forwards)) return;
    // The machine card hides the links beneath it.
    const covered = this.corgi_setup !== null || !!this.connection_card?.rect.contains(x, y),
      port = covered ? null : this.portLinkAt(x, y),
      machine = port?.machine ?? this.machine,
      url = port?.url ?? (covered ? null : (this.linkAt(x, y)?.uri ?? null));
    for (const m of this.machines) if (m.link_forwards) m.forwards?.hover(m === machine ? url : null, moved);
  }
  /** The sidebar link under the pointer, on a row or in its open menu, with the row's machine. */
  private portLinkAt(x: number, y: number): { machine: Machine; url: string } | null {
    const menu = this.port_menu;
    if (!menu && !this.sidebarFrame().contains(x, y)) return null;
    const rows = this.workspaceRows();
    if (menu) {
      const ws = rows.find(row => row.id === menu.workspace);
      const index = ws ? menu.hit(ws, this.width, this.height, x, y) : null;
      const url = ws && index !== null ? sidebar.workspaceUrl(ws, index) : null;
      const machine = ws && this.rowOf(ws.id)?.machine;
      return url && machine ? { machine, url } : null;
    }
    const side = this.sidebarView(this.compactSidebar() ? this.sidebarEntries() : [], rows);
    const port = sidebar.portAt(side, rows, x, y);
    const machine = port && this.rowOf(port.workspace.id)?.machine;
    return port?.url && machine ? { machine, url: port.url } : null;
  }
  /** The machine a sidebar row's links open on, when this viewer can open
   * them: this computer's, or a remote one's it forwards from. */
  private portMachine(ws: WorkspaceEntry): Machine | null {
    return ws.remote_links && !ws.link_forwards ? null : (this.rowOf(ws.id)?.machine ?? null);
  }
  /** Whether `file` opens as an image or remote-binary link card rather than a file peek. */
  private isCardFile(file: LinkedFile | null): boolean {
    return file !== null && (file.image || (this.machine.remote && file.binary));
  }
  /** Whether an open copy card sits on a link whose background check just
   * resolved to a peekable file while the pointer still rests on the link. */
  private upgradesToPeek(side: sidebar.View): boolean {
    if (this.link_tooltip.target?.file || this.link_press !== null || !this.pointer) return false;
    const card = this.linkCard();
    if (!card || card.copied || card.selected !== undefined) return false;
    if (this.linkCardRect(card)?.contains(this.pointer.x, this.pointer.y)) return false;
    const link = !this.paste_card ? this.linkAt(this.pointer.x, this.pointer.y, side) : null;
    if (!link || !linkTooltip.sameLink(link, card.link)) return false;
    const file = this.hoveredFile(link);
    return file !== null && !this.isCardFile(file) && filePeek.geometry(this.width, this.height, link) !== null;
  }
  private linkTooltipReady(entries: Entry[], rows: WorkspaceEntry[], side: sidebar.View): boolean {
    let target: linkTooltip.Target | null = null;
    const pointer = this.pointer;
    if (pointer && this.linkHoverIdle() && !this.ui_mouse_down) {
      if (this.linkHoverContains(pointer.x, pointer.y) && !this.upgradesToPeek(side)) return true;
      if (!this.signin && !this.corgi_setup) {
        if (this.worktreeHoverContains(pointer.x, pointer.y, side)) return true;
        if (this.resourceHoverContains(pointer.x, pointer.y)) return true;
        if (this.gitHoverContains(pointer.x, pointer.y, side)) return true;
        if (side.contains(pointer.x, pointer.y)) {
          const ws = side.compact
            ? sidebar.compactResourceAt(side, entries, rows, pointer.x, pointer.y)
            : sidebar.resourceAt(side, rows, pointer.x, pointer.y);
          if (ws && resourceTooltip.geometry(this.width, this.height, side.width, pointer.y) !== null) {
            target = { resource: ws.id };
            this.resource_card.anchor = pointer.y;
          }
          if (corgiBadge.hit(this.corgi_badge, side.width, pointer.x, pointer.y)) target = { usage: true };
          const git = this.shownRow(sidebar.gitActionWorkspace(side, rows, this.git_hover, pointer.x, pointer.y));
          if (git) {
            target = { git: git.id };
            if (git.git_push.phase === "failed") return true;
            if (!this.git_card.pinned) {
              if (this.git_card.workspace !== git.id) this.git_card.selected = null;
              this.git_card.workspace = git.id;
              this.git_card.anchor = { x: pointer.x, y: pointer.y };
            }
          }
          const worktree = sidebar.worktreeAt(side, rows, pointer.x, pointer.y);
          if (
            worktree &&
            worktreeTooltip.geometry(
              this.width,
              this.height,
              side.width,
              pointer.y,
              worktrees.linked(worktree.worktrees).length,
            )
          ) {
            const owner = worktree.id;
            target = { worktree: owner };
            this.setWorktreeOwner(owner);
            this.worktree_card.anchor = pointer.y;
          }
          // The host may leave its last mouse report at the window edge.
          if (pointer.x > 0) {
            const entry = sidebar.agentAt(side, entries, pointer.x, pointer.y);
            if (entry && sidebar.isAgent(entry.target) && !this.away(entry.target))
              target = { conversation: entry.conversation, agent: entry.target };
          }
        }
      }
      const link = !this.paste_card ? this.linkAt(pointer.x, pointer.y, side) : null;
      const checked = link ? this.hoveredFileStatus(link) : null;
      const file = checked?.file ?? null;
      const card_file = this.isCardFile(file);
      if (link && file && !card_file && filePeek.geometry(this.width, this.height, link)) {
        target = { link, file: true };
        // Read while the peek waits to open.
        this.file_peeks.get(file.path, file.ref, this.filesOn(this.machine).files);
      } else if (link && (!link.path || card_file) && linkTooltip.geometry(this.width, this.height, link)) {
        target = checked?.pending ? { link, pending_file: true } : { link };
        // Loads while the card waits to open.
        this.linkThumbnail(file);
      }
    }
    if (!target?.file) this.file_peeks.clear();
    const now = milliTimestamp(),
      latency = this.machine.latency(),
      shown = this.link_tooltip.ready(target, now, latency),
      due = this.link_tooltip.dueAt(latency);
    if (due < Infinity) this.next_frame = Math.min(this.next_frame, Date.now() + Math.max(1, due - now));
    return shown;
  }
  frame(): string {
    const frame = this.compose(false);
    return typeof frame === "string" ? frame : frame.text();
  }
  /** When the last frame composed changes with time alone, in `Date.now()`
   * time; Infinity when it holds still. */
  nextFrame(): number {
    return this.next_frame;
  }
  /** The pictures of the frame last composed, on a host that shows them. */
  framePictures(): hostImages.FrameImages | null {
    return this.pictures;
  }
  compose(retain = true): composition.Output {
    this.next_frame = Infinity;
    if (this.paste_progress && Date.now() >= this.paste_progress.until) this.paste_progress = null;
    else if (this.paste_progress && this.paste_progress.until < Infinity)
      this.next_frame = Math.min(this.next_frame, this.paste_progress.until);
    if (this.message_until !== Infinity && Date.now() >= this.message_until) this.message = "";
    else if (this.message_until < Infinity) this.next_frame = Math.min(this.next_frame, this.message_until);
    // Cards auto-order moves take their new places between frames, never mid-input.
    this.workspace_rows.step(milliTimestamp());
    // Machines connect and drop between snapshots; setup names those connected now.
    this.forgetRejections();
    if (this.corgi_setup) this.corgi_setup.auto_order_others = this.autoOrderOthers();
    // Each frame lists its pictures anew; presenting it shows the host the change.
    const pictures = this.host.images.frame(this.cell_pixels ?? { width: 1, height: 1 });
    this.pictures = this.supports_kitty_graphics && this.cell_pixels ? pictures : null;
    this.images.begin();
    const retained = retain ? new composition.Frame() : undefined;
    const frame = this.renderFrame(retained);
    this.images.end();
    if (!retained?.panes.length) return frame;
    return retained.finish(frame);
  }
  private renderFrame(retained?: composition.Frame): string {
    palette.use(
      this.onboarding ? this.onboarding.theme : (this.corgi_setup?.previewTheme(this.prefs) ?? this.prefs.theme),
      this.terminal_colors,
    );
    if (this.moonlander) {
      const frame = this.moonlander.frame(this.width, this.height, this.cell_pixels, this.supports_kitty_graphics);
      for (const write of this.moonlander.takeWrites()) this.queueEffect({ write_terminal: write });
      return corgiBadge.hide + frame;
    }
    if (this.onboarding) return this.onboarding.frame(this.width, this.height);
    if (this.prefix && this.help_visible) {
      const hand = this.pointer !== null && this.help.pointsAt(this.pointer.x, this.pointer.y);
      this.help.configure(this.prefs.preset, this.prefs.prefix, this.prefs.keys);
      return this.help.frame(
        this.width,
        this.height,
        this.host.prefs.preset,
        this.host.prefs.prefix,
        Date.now(),
        hand ? render.handShape(this.host.iterm2_pointer) : "default",
      );
    }
    this.rememberAgent();
    if (!this.agent_picker) this.revealLaunched();
    const entries = this.agent_picker
      ? this.pickerEntries()
      : this.sidebar_focus
        ? this.focusEntries()
        : this.sidebarEntries();
    const rows = this.workspaceRows();
    const side = this.sidebarView(entries, rows);
    this.readAhead(entries, side);
    this.revealTab();
    if (this.name_dialog instanceof newWorkspace.Dialog) this.name_dialog.catchUp();
    if (
      this.pointer &&
      side.contains(this.pointer.x, this.pointer.y) &&
      !this.worktreeHoverContains(this.pointer.x, this.pointer.y, side)
    ) {
      const hit = sidebar.gitActionWorkspace(side, rows, this.git_hover, this.pointer.x, this.pointer.y);
      this.git_hover = hit ? hit.id : null;
    } else this.git_hover = null;
    this.grip_hover = this.pointer
      ? docking
          .hovered(docking.grips(this.layoutView(), this.area()), this.pointer.x, this.pointer.y, this.grip_hover)
          .map(g => g.pane)
      : [];
    if (this.agent_drag) this.agent_drag.valid(side, this.current().id);
    if (this.workspace_drag)
      this.workspace_drag.valid(side, this.dragWorkspaceIds(entries, this.workspace_drag.compact));
    // The field goes with its row: off screen, out of the list, or under a menu or dialog.
    if (this.inline_rename) {
      const open = this.inline_rename,
        covered = this.name_dialog !== null || (this.hasMenu() && this.sidebar_focus === null);
      if (covered || side.fieldRect(open.target, rows) === null) this.closeInlineRename();
    }
    const tooltip_ready = this.linkTooltipReady(entries, rows, side);
    const link_card = tooltip_ready ? this.linkCard() : null;
    const file_card = tooltip_ready ? this.fileCard() : null;
    // The prompt's pasted image under the pointer shares the link card's picture.
    const previewed = this.prompt.previewed(),
      pictures = this.cell_pixels !== null ? this.pictures : null;
    this.prompt_preview = previewed
      ? { pictures, thumbnail: pictures ? this.thumbnails.get(previewed, fileAccess.here, this.cell_pixels!) : null }
      : null;
    const detail = this.resourceDetail();
    // Another machine's row reads from that machine.
    const readings = detail !== null ? (this.rowResources(detail) ?? this.runtime.resources) : this.runtime.resources;
    if (detail !== null) {
      const rect = this.resourceRect();
      const freeze =
        this.resource_card.pinned ||
        (this.pointer !== null && rect !== null && rect.contains(this.pointer.x, this.pointer.y));
      this.resource_card.update(
        sidebar.resourcesFor(readings, detail) as any,
        freeze,
        resourceTooltip.gpuCount(readings),
      );
      if (this.resource_card.pinned && rect) {
        this.resource_card.reveal(resourceTooltip.rows(rect, this.resource_card.gpus));
        this.resource_card.place = this.processPlace(this.selectedProcess());
      }
    }
    const git_ws = this.gitWorkspace(),
      ghost = git_ws && this.git_card.selected !== null ? gitTooltip.review(git_ws, this.git_card.selected) : null;
    this.review.preview(ghost && git_ws ? { cwd: git_ws.cwd, name: git_ws.name, ...ghost } : null);
    const card = this.paste_card;
    const focused = this.focused();
    if (this.review.open) {
      this.review.keep(new Set(this.runtime.panes.map(p => p.id)));
      const held = this.review.pinned && this.review.pane !== null ? this.pane(this.review.pane) : null;
      if (!held) this.review.pinned = false;
      this.review.follow(this.reviewTarget(held ?? this.focused()));
      this.review.dest = this.reviewTarget();
    }
    const review_width = side.panel,
      review_focused = this.keyboard === "review" && review_width > 0,
      ghost_width = this.review.ghosted ? review_width || this.ghostWidth(git_ws) : 0,
      ghost_rect = ghost_width > 0 ? this.panelRect(ghost_width) : null;
    this.syncFilePanes();
    return render.frame(
      this.layoutView(),
      this.runtime.panes,
      this.width,
      this.height,
      render.ui({
        prefs: this.host.prefs,
        pointer: this.pointer,
        iterm2_pointer: this.host.iterm2_pointer,
        link_tooltip: tooltip_ready,
        link_card,
        file_peek: file_card
          ? { rect: file_card.rect, draw: w => filePeek.draw(w, file_card.rect, file_card.peek, this.pointer) }
          : null,
        file_pane: (pane, rect, w, dim) => {
          const hosted = this.file_panes.get(pane),
            at = this.pointer,
            over = at !== null && rect.contains(at.x, at.y),
            hover = over ? at.y - rect.y : null,
            hover_x = over ? at.x - rect.x : null;
          if (hosted) {
            hosted.draw(w, rect.x, rect.y, rect.w, rect.h, hover, dim, hover_x);
            const due = hosted.autoscrollDue(rect.h, rect.w);
            if (due < Infinity)
              this.next_frame = Math.min(this.next_frame, Date.now() + Math.max(1, due - milliTimestamp()));
          }
          return hosted !== null;
        },
        file_pane_pointer: (pane, rect) => {
          const hosted = this.file_panes.get(pane);
          if (!hosted) return null;
          const at = this.pointer;
          if (!at && !hosted.dragging) return null;
          const x = at ? at.x - rect.x : -1,
            y = at ? at.y - rect.y : -1;
          return { shape: hosted.pointerShape(x, y, rect.w, rect.h), dragging: hosted.dragging };
        },
        file_link: (pane, link) => this.linkFile(link.uri, link.path === true, this.pane(pane)) !== null,
        startup_waits: this.runtime.startup_waits,
        startup_card: this.startup_card,
        resources: readings,
        resource_hover: this.link_tooltip.target?.resource ?? null,
        resource_card: (tooltip_ready || this.resource_card.pinned) && detail !== null ? this.resource_card : null,
        connection_card: this.connection_card,
        link_forwards: this.machine.link_forwards ? this.machine.forwards : null,
        sync_notice: this.sync_notice,
        pane_opening: this.openingFocus() !== null,
        signal_bars_hidden: this.hide_connection_signals,
        animate: at_ms => void (this.next_frame = Math.min(this.next_frame, at_ms)),
        git_hover: this.hoverIdle() ? this.git_hover : null,
        grip_hover: this.grip_hover,
        git_card: (tooltip_ready || this.git_card.pinned) && git_ws ? this.git_card : null,
        worktree_card: this.worktreeCard(),

        worktree_spotlight: this.spotlight(),
        message:
          this.agent_picker && (this.width < 40 || this.height < 13)
            ? i18n.t` Agent search: enlarge terminal or Esc`
            : this.message,
        message_mark: this.agent_picker && (this.width < 40 || this.height < 13) ? null : this.message_mark,
        copy_feedback: this.copy_feedback_until > milliTimestamp(),
        added_feedback:
          this.added_feedback && this.added_feedback.until > milliTimestamp() ? this.added_feedback.label : "",
        signin_exit: this.signin_exit,
        copy_mode: this.copy_mode,
        prefix: this.prefix,
        sidebar_focus: this.sidebar_focus?.section() ?? null,
        agent_selection: this.agentSelectionView(entries),
        ghost: this.previewGhost(),
        workspace_ghost: this.sidebarWorkspaceGhost(),
        menu: this.menu(),
        tab_menu: this.tab_menu,
        port_menu: this.port_menu,
        agent_search: this.agentSearch(),
        agent_launcher: this.agent_launcher,
        scope_menu: this.scope_menu,
        sidebar_preview: this.scopePreview(),
        scope_label: this.scopeLabel(),
        workspace_scope: this.machineScope(),
        corgi_setup: this.corgi_setup,
        paste_card: card && focused && focused.id === card.pane ? card.notice : null,
        paste_copied: card ? card.copied : false,
        paste_progress: this.paste_progress,
        download_progress: this.download_progress.active ? this.download_progress : null,
        inference: this.runtime.inference,
        tab_drop_x: this.tabDropX(),
        docking: this.dockingPreview(),
        dialog: this.name_dialog,
        archive_dialog: this.archive_dialog,
        inline_rename: this.inline_rename,
        sidebar_open: this.sidebar_open,
        sidebar_band: this.sidebarBand(),
        sidebar_compact: this.compactSidebar(),
        sidebar_drawer: this.sidebar_focus?.drawer ?? null,
        corgi_badge: this.corgi_badge,
        supports_kitty_graphics: this.supports_kitty_graphics,
        images: this.images,
        pictures: this.pictures,
        cell_pixels: this.cell_pixels,
        dragged_workspace:
          this.workspace_drag && this.workspace_drag.preview !== null
            ? new sidebar.Preview(this.workspace_drag.source, this.workspace_drag.preview)
            : null,
        dragged_agent:
          this.agent_drag && this.agent_drag.preview !== null
            ? new sidebar.Preview(this.agent_drag.source, this.agent_drag.preview)
            : null,
        resizing: this.sidebar_drag
          ? this.sidebar_drag === "width"
            ? "horizontal"
            : "vertical"
          : this.review.splitting
            ? "vertical"
            : this.input_state.divider && !this.input_state.divider.cancelled
              ? this.input_state.divider.hit.axis
              : null,
        sidebar_offset: this.agent_picker ? this.agent_picker.offset : this.agentOffset().get(),
        sidebar_header_push: this.agent_picker || this.workspace_drag?.dragging ? null : this.sidebar_header_push,
        sidebar_columns: this.topColumnsView(entries),
        agents: entries,
        conversations: this.runtime.conversations,
        system_model: this.runtime.system_model,
        system_model_name: this.runtime.system_model_name,
        release: {
          running: this.runtime.release_version,
          commit: this.runtime.release_commit,
          staged: this.runtime.staged_version,
        },
        system_usage: this.runtime.system_usage,
        system_working: this.runtime.system_working,
        accounts: new subagentTooltip.Accounts({
          options: this.launch_previews.preview.options,
          names: this.launch_previews.preview.names,
          accounts: this.launch_previews.preview.accounts,
          panes: this.runtime.panes,
          system: this.runtime.inference.provider,
        }),
        workspaces: this.sidebar_focus ? this.sidebar_focus.markWorkspaces(rows) : rows,
        workspace_offset: this.workspace_offset,
        archived_workspaces: this.sidebar_focus
          ? this.sidebar_focus.markWorkspaces(this.archivedWorkspaceEntries())
          : this.archivedWorkspaceEntries(),
        archived_expanded: this.archived_expanded,
        archived_offset: this.archived_offset,
        archived_focused: this.sidebar_focus !== null && "archived" in this.sidebar_focus.cursor,
        review_width,
        review_split: review_width > 0 ? this.review.splitRow : null,
        review_focused,
        review_keys: review_width > 0 && this.review.keysOpen,
        review_draw:
          review_width > 0
            ? (w: Writer) => {
                const { x, y, w: width, h } = this.panelRect(review_width);
                this.review.draw(w, x, y, width, h, review_focused);
              }
            : null,
        review_ghost: ghost_rect
          ? {
              rect: ghost_rect,
              draw: (w: Writer) => this.review.drawGhost(w, ghost_rect.x, ghost_rect.y, ghost_rect.w, ghost_rect.h),
            }
          : null,
        signin_draw: this.signin ? (w: Writer, pointer: render.Pointer | null) => this.drawSignin(w, pointer) : null,
        workspace_loading: !this.runtime.workspaces.loaded,
        no_workspace:
          this.current().id || !this.runtime.workspaces.loaded
            ? null
            : { focused: this.keyboard === "pane" && !this.hasMenu() && this.name_dialog === null },
        prompt_draw: this.prompt.open
          ? (w: Writer, marks: Marks | null) =>
              this.prompt.draw(w, this.width, this.height, marks, milliTimestamp(), this.prompt_preview ?? undefined)
          : null,
        prompt_cue: this.promptCue(),
      }),
      retained,
    );
  }
  /** A ghost's columns while the panel is closed: what is left right of the
   * push card, at least the panel's narrowest and at most its width. */
  private ghostWidth(ws: sidebar.WorkspaceEntry | null): number {
    const most = panel.Panel.fit(this.prefs.review_width, this.width - this.sidebarFrame().beside()),
      rect = ws ? this.gitRect(ws) : null;
    return rect ? Math.min(most, Math.max(panel.min_width, this.width - rect.x - rect.w)) : most;
  }
  /** The review panel's columns, or 0 while it is closed or can't fit beside panes. */
  private reviewWidth(sidebar_width: number): number {
    return this.review.open ? panel.Panel.fit(this.host.prefs.review_width, this.width - sidebar_width) : 0;
  }
  private reviewRect(): Rect | null {
    const width = this.sidebarFrame().panel;
    return width > 0 ? this.panelRect(width) : null;
  }
  private panelRect(width: number): Rect {
    const top = this.sidebarFrame().tabY();
    return new Rect(this.width - width, top, width, this.height - top);
  }
  /** Whether keys go to the review panel: it has the keyboard and room to show. */
  private reviewKeys(): boolean {
    return this.keyboard === "review" && this.sidebarFrame().panel > 0;
  }
  /** Gives the keyboard to the review panel, when it is open and has room to show. */
  private enterReview(): void {
    if (this.sidebarFrame().panel > 0) this.giveKeyboard("review");
  }
  /** A pane, the focused one unless named, as the review panel shows it. */
  /** Reads the menus' diff line ahead of them: for the focused agent, the
   * agents beside it in the sidebar, and the agent or worktree heading under
   * the pointer for a moment.
   * A turn starting or ending marks its checkout to be read again. */
  private readAhead(entries: sidebar.Entry[], side?: sidebar.View): void {
    const now = Date.now();
    let turned = false;
    for (const p of this.runtime.panes) {
      const turn = `${p.agent.state === "working"}:${p.agent.observation.completed}`;
      const seen = this.summary_turns.get(p.id);
      if (seen !== undefined && seen !== turn) {
        this.review_summaries.invalidate(this.agentFolder(p));
        turned = true;
      }
      this.summary_turns.set(p.id, turn);
    }
    if (this.summary_turns.size > this.runtime.panes.length)
      for (const id of this.summary_turns.keys()) if (!this.pane(id)) this.summary_turns.delete(id);
    const panes = new Set<number>();
    const focused = this.focused();
    const at = focused ? entries.findIndex(e => e.target === viewerRef.pane(this.machine.id, focused.id)) : -1;
    if (at >= 0)
      for (const i of [at, at - 1, at + 1]) {
        const target = entries[i]?.target;
        if (viewerRef.isPane(target) && !this.away(target)) panes.add(viewerRef.parts(target).id);
      }
    const pointer = this.pointer;
    const hover =
      pointer && pointer.x > 0 && (!side || side.contains(pointer.x, pointer.y))
        ? this.checkoutAt(entries, pointer.x, pointer.y, side)
        : null;
    if (hover !== (this.summary_hover?.cwd ?? null))
      this.summary_hover = hover === null ? null : { cwd: hover, since: now };
    const cwds = [...panes].flatMap(id => {
      const p = this.pane(id);
      return p ? [this.agentFolder(p)] : [];
    });
    // A pause first, so sweeping down the list doesn't read every row it passes.
    if (this.summary_hover && now - this.summary_hover.since >= 100) cwds.push(this.summary_hover.cwd);
    const wanted = cwds.join("\n");
    if (wanted === this.summary_wanted && !turned) return;
    this.summary_wanted = wanted;
    for (const cwd of cwds) this.review_summaries.want(cwd);
  }
  /** The checkout a menu opened on the sidebar row at `x`, `y` would
   * review: an agent's, or a worktree heading's. */
  private checkoutAt(entries: sidebar.Entry[], x: number, y: number, side?: sidebar.View): string | null {
    const found = (side ?? this.sidebarView(entries)).hit(x, y),
      e = found.tag === "entry" ? entries[found.entry] : undefined;
    if (!e || e.exit !== null) return null;
    if (sidebar.isHeading(e.target) && "worktree" in e.target)
      return e.worktree?.ghost || this.away(e.target) ? null : e.target.worktree;
    const p = viewerRef.isPane(e.target) && !this.away(e.target) ? this.pane(viewerRef.parts(e.target).id) : null;
    return p ? this.agentFolder(p) : null;
  }
  /** Where a pane's agent works, as its review reads and the launcher's
   * Where shows: its agent's directory, else the pane's own, or the checkout
   * its workspace's agent list puts it under when that differs. */
  private agentFolder(p: Pane): string {
    const cwd = p.agent.cwd.length > 0 ? p.agent.cwd : p.cwd;
    return worktreeAgents.folder(this.runtime.workspaces.owner(p.id)?.worktrees ?? null, { pane: p.id }, cwd);
  }
  /** Whether a menu's Review changes has nothing to read in `cwd`: it is
   * known to be outside git. */
  private reviewMissing(cwd: string): boolean {
    return this.review_summaries.inCheckout(cwd) === false;
  }
  /** The menus' line for `cwd`'s changes, read ahead. */
  private summary(cwd: string): ReturnType<typeof this.review_summaries.get> {
    return this.review_summaries.get(cwd);
  }
  private reviewTarget(p = this.focused()): panel.Target | null {
    if (!p) return null;
    const agent = p.agent;
    return {
      pane: p.id,
      cwd: this.agentFolder(p),
      name:
        p.label.length > 0
          ? p.label
          : agent.name.length > 0
            ? agent.name
            : agent.provider !== null
              ? providerName(agent)
              : basename(p.cwd) || "terminal",
    };
  }
  /** Opens the panel, gives it the keyboard, and then closes it. */
  private toggleReview(): void {
    this.closeWorktreeCard();
    if (!this.review.open) return this.openReview();
    if (this.keyboard !== "review") return this.giveKeyboard("review");
    this.closeReview();
  }
  private openReview(): void {
    this.review.follow(this.reviewTarget());
    this.review.show();
    if (this.sidebarView([]).panel === 0) {
      this.review.hide();
      this.notice(i18n.t` Review needs a wider window`);
      return;
    }
    this.giveKeyboard("review");
    this.selection = null;
    this.cancelDividers();
    this.dirty = true;
  }
  private closeReview(): void {
    this.review.hide();
    if (this.keyboard === "review") this.giveKeyboard("pane");
    this.review_drag = false;
    this.review_pressed = false;
    this.cancelDividers();
    this.dirty = true;
  }
  /** A byte typed while the panel has the keyboard, as the panel reads keys. */
  private reviewByte(byte: number): panel.Key | null {
    if (byte >= 0x80) {
      this.review_bytes.push(byte);
      const text = Buffer.from(this.review_bytes).toString("utf8");
      if (text.includes("\ufffd") && this.review_bytes.length < 4) return null;
      this.review_bytes = [];
      return text.includes("\ufffd") ? null : { text };
    }
    this.review_bytes = [];
    const named = panel.byte_keys[byte];
    if (named) return { named };
    return byte >= 32 && byte < 127 ? { text: String.fromCharCode(byte) } : null;
  }
  private async reviewKey(k: panel.Key): Promise<void> {
    await this.reviewEffect(this.review.key(k));
    this.dirty = true;
  }
  /** Carries out what the panel asked for: paste notes into a pane, copy them, or let go. */
  private async reviewEffect(effect: panel.Effect): Promise<void> {
    switch (effect.kind) {
      case "send": {
        const p = this.pane(effect.pane);
        if (!p) {
          this.review.restore(effect.from, effect.notes, i18n.t`That pane closed; the notes are kept.`);
          break;
        }
        // A program that didn't ask for bracketed paste, like a bare shell,
        // would run each line; those notes go to the clipboard instead.
        if (!p.terminal.bracketedPaste()) {
          this.copyText(effect.text);
          this.review.restore(effect.from, [], i18n.t`That pane would run the notes as commands; copied them instead.`);
          break;
        }
        if (!viewerNative.isSafePaste(effect.text)) {
          this.review.restore(effect.from, effect.notes, i18n.t`The notes hold an end-of-paste marker; they're kept.`);
          break;
        }
        this.pasteText({ pane: p.id }, effect.text);
        this.giveKeyboard("pane");
        this.focusPane(p.id);
        break;
      }
      case "copy":
        this.copyText(effect.text);
        break;
      case "hide":
        this.closeReview();
        break;
      case "leave":
        this.giveKeyboard("pane");
        break;
      case "none":
        break;
    }
    this.dirty = true;
  }
}
function reviewNamed(key: keys.Key): panel.Named | null {
  return panel.sequence_keys[key] ?? null;
}
function direction(key: number): Direction | null {
  switch (key) {
    case 104:
      return "left";
    case 106:
      return "down";
    case 107:
      return "up";
    case 108:
      return "right";
    default:
      return null;
  }
}
/** `title (fork)`, shortening the title so the name fits a dialog. */
export function forkName(title: string): string {
  const suffix = " (fork)";
  const bytes = Buffer.from(title);
  let end = Math.min(bytes.length, name_limit - suffix.length);
  while (end > 0 && end < bytes.length && (bytes[end] & 0xc0) === 0x80) end -= 1;
  return bytes.subarray(0, end).toString() + suffix;
}
/** What Copy details puts on the clipboard: enough for another agent to find
 * this conversation. Unknown fields are left out. */
export function breadcrumbs(p: Pane): string {
  const name = p.label.length > 0 ? p.label : p.agent.name;
  return [
    ["harness", p.agent.provider ? adapter(p.agent.provider).label : ""],
    ["session", name],
    ["id", p.agent.session],
    ["cwd", p.agent.cwd.length > 0 ? p.agent.cwd : p.cwd],
    ["transcript", p.agent.transcript],
  ]
    .filter(([, value]) => value.length > 0)
    .map(([key, value]) => `${key}: ${value}`)
    .join("\n");
}
/** What a viewer says when renaming or forking `agent` fails with `err`. */
export function agentMessage(err: string, fallback: string, agent: Agent | undefined): string {
  switch (err) {
    case "ForkNotReady":
      return i18n.t` Fork didn't start. Check the new tab.`;
    case "ForkUnconfirmed":
      return i18n.t` Fork was submitted. Check the new tab before trying again.`;
    case "AgentBusy": {
      const name = agent?.provider ? adapter(agent.provider).name : i18n.t`This agent`;
      return i18n.t` ${name} is busy: rename it once its input box is empty`;
    }
    case "RenameUnavailable":
      return i18n.t` This agent can't be renamed from outside`;
    case "NoConversation":
      return i18n.t` This agent has no conversation yet`;
    case "InvalidName":
      return i18n.t` Names are one line of up to 80 characters`;
    default:
      return fallback;
  }
}
function removalReason(err: string | null): string {
  switch (err) {
    case "NoWorktree":
      return i18n.t`it's already gone`;
    case "WorktreeLocked":
      return i18n.t`it's locked`;
    case "WorktreeLockChanged":
      return i18n.t`its lock changed`;
    case "WorktreeInUse":
      return i18n.t`a workspace is open in it`;
    case "WorktreeRemoveFailed":
      return i18n.t`git couldn't remove it`;
    case "WorktreeRemoving":
      return i18n.t`another one is being removed`;
    case "UnknownOperation":
      return i18n.t`reload Corgi's daemon first`;
    default:
      return err ?? i18n.t`unknown error`;
  }
}
const preview_changed = i18n.t`The commits to push changed. Review them and push again.`;
/** Shows `row`'s YOLO as `enabled` in `launch`. */
function showYolo(launch: LauncherMenu, row: LauncherRow, enabled: boolean): void {
  const id = Row.profile(row);
  if (id) {
    launch.profiles = launch.profiles.map(p => (p.id === id ? { ...p, yolo: enabled } : p));
    return;
  }
  const target = Row.launch(row);
  if (!target) return;
  launch.data = launcherData.withYolo(launch.data, row, enabled);
  if (target.account) launch.account_yolo = toggled(launch.account_yolo, target.account, enabled);
  else launch.yolo = { ...launch.yolo, [target.provider]: enabled };
}
/** Whether `name` acts on the focused pane, which a pane still opening
 * stands in for. */
function onFocusedPane(name: string): boolean {
  switch (name) {
    case "split":
    case "zoom":
    case "close":
    case "resize":
    case "swap":
    case "break":
    case "join":
    case "copy-mode":
      return true;
    default:
      return false;
  }
}
/** Room for each machine's workspace ids in a sidebar row's id. */

/** The connection went before the reply came, so the request may have run. */
function lost(error: unknown): boolean {
  switch (errors.name(error)) {
    case "StaleConnection":
    case "ReplyLost":
    case "ConnectionClosed":
    case "ServerShutdown":
    case "RequestTimedOut":
      return true;
    default:
      return false;
  }
}
function gitPushMessage(err: string): string {
  switch (err) {
    case "GitPreviewChanged":
      return i18n.t`The commits to push changed. Review them and push again.`;
    case "GitPushInProgress":
      return i18n.t`A push is already running for this repository.`;
    default:
      return err;
  }
}
/** What the prompt calls a pane: its label, its agent, or what runs in it. */
function paneName(p: Pane): string {
  return p.label || p.agent.name || (p.agent.provider ? providerName(p.agent) : p.command || "shell");
}
/** An agent's state as the prompt tells its model. */
function herdState(e: sidebar.Data): string {
  if (e.attention === "needs_input") return "needs input";
  if (e.paused) return "paused";
  if (e.unread) return "finished, unread";
  return e.state;
}
function latin1(bytes: number[]): string {
  return String.fromCharCode(...bytes);
}
function contextView(value: any): sidebar.Entry["context"] {
  const view = sidebar.entry({ target: { pane: 0 } }).context;
  if (!value) return view;
  view.used = BigInt(value.used ?? 0);
  view.window = BigInt(value.window ?? 0);
  view.compacts_at = BigInt(value.compacts_at ?? 0);
  view.at = Number(value.at ?? 0);
  return view;
}
