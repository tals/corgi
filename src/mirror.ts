//! A viewer's private projection of shared session organization and pane
//! surfaces. These terminals are framebuffers: no child process or PTY is
//! created here. Mirrors mirror.zig.
import * as startup from "./startup";
import type * as rpc_http from "./rpc_http";
import { Terminal as NativeTerminal } from "./pane/terminal";
import * as viewerNative from "./viewer_native";
import { Model, max_workspaces } from "./layout";
import * as surface from "./pane/surface";
import * as resources from "./trackers/resources";
import * as protocol from "./protocol";
import { Stars, type Session as StarredSession } from "./agent_stars";
import * as viewerVersion from "./viewer_version";
import { commandEntry, Row } from "./agent_launcher";
import type { Entry as CommandEntry } from "./launch/command";
import { status as setupStatus, type Status as SetupStatus } from "./corgi_setup";
import { status as shellStatus } from "./shell_picker";
import type { ShellStatus } from "./launch/command";
import { Provider, byProvider, adapter } from "./providers";
import { type Conversation, conversation, usageView } from "./subagent_tooltip";
import { View as UsageView } from "./usage/live";
import * as errors from "./errors";
import * as effort from "./providers/effort";
import type { Effort } from "./providers/effort";
import * as processName from "./process_name";
import * as archiveSummary from "./archive_summary";
import type { GitCommit, GitDiff } from "./sidebar";
import {
  snapshot as worktreeSnapshot,
  removal as worktreeRemoval,
  type Brief,
  type Removal,
  type Snapshot as Worktrees,
} from "./worktrees";
import type { Progress as ImageProgress } from "./image_upload";
import { Prediction, timeout_ms, type Target as PredictionTarget } from "./instant_input";

export interface Transport {
  /** The daemon over HTTP, for a request that may outlast this connection. */
  daemon?: rpc_http.Client;
  onEvent?(listener: (event: protocol.Event) => void): () => void;
  /** Called when the viewer is back after a reload, with none of its subscriptions. */
  onResume?(listener: () => void): () => void;
  /** Whether the daemon sends this viewer `viewer.wake`. */
  watches?(): boolean;
  remote?: boolean;
  predictionMs?(): number;
  image?: (path: string, mime: string, progress?: ImageProgress) => Promise<string>;
  request<K extends protocol.Op>(op: K, ...args: protocol.Arguments<K>): Promise<protocol.Response<K>>;
  /** A request whose reply comes after parts, each passed to `more`; absent
   * where a transport takes one answer only. */
  streamed?<K extends protocol.Op>(
    op: K,
    fields: protocol.RequestInput<K>,
    more: (part: unknown) => void,
  ): Promise<protocol.Response<K>>;
}
/** An RPC call that throws the daemon's error name, as Zig's `call` does. */
export async function call<K extends protocol.Op>(
  conn: Transport,
  op: K,
  ...args: protocol.Arguments<K>
): Promise<protocol.Reply<K>> {
  const reply = await conn.request(op, ...args);
  if ("err" in reply) throw errors.fromReply(reply);
  // Before the payload, whose shape may differ between viewer protocols.
  if (protocol.check(op) === "viewer") viewerVersion.require(reply);
  return reply;
}
export interface Stamp {
  identity: bigint;
  revision: bigint;
  offset: number | null;
}
export interface Link {
  row: number;
  start: number;
  end: number;
  uri: string;
  id: bigint;
  /** A file path found in plain text (see `file_ref.ts`). */
  path?: boolean;
}
interface Selection {
  x: number;
  y: number;
  end_x: number;
  end_y: number;
}
/** Text without its row joins: the mirror breaks and trims rows the daemon unwraps. */
export function joinRows(text: string): string {
  return text.replace(/\s*\n\s*/g, "");
}

export class Terminal {
  private native: NativeTerminal | null = null;
  private closed = false;
  offset: number | null = null;
  bottom = 0;
  selection: Selection | null = null;
  holding_selection = false;
  /** The text a pick's highlight must keep showing; null for drag selections. */
  pinned: string | null = null;
  known: Stamp | null = null;
  images: surface.ImagePlacement[] = [];
  render_dirty = true;
  render_revision = 0;
  /** Bytes for the program, sent once its machine is reachable. */
  pending: number[] = [];
  /** The pointer move that ends `pending`, while it does: where it starts,
   * its button code, and the buffer and length it was left at. */
  private motion: { at: number; code: number; buffer: number[]; end: number } | null = null;
  /** The paste on its way, if any: open while it arrives, `paste_in` the
   * buffer holding it while it waits there (from `paste_at`), and how many
   * sends carrying it are unanswered. See `pasting`. */
  private paste_open = false;
  private paste_in: number[] | null = null;
  private paste_at = 0;
  private paste_sending = 0;
  /** Part of the open paste has already gone. */
  private paste_split = false;
  private links: Link[] | null = null;
  private installed: surface.View | null = null;
  private changed_rows = new Uint16Array(0);
  private rendered: { key: string; rows: string } | null = null;
  private prediction = new Prediction(() => this.conn.predictionMs?.() ?? timeout_ms);
  private predicted: NativeTerminal | null = null;
  private projected: surface.Surface | null = null;
  private received: surface.View | null = null;

  constructor(
    public conn: Transport,
    public id: number,
    private initial_cols: number,
    private initial_rows: number,
  ) {
    this.initial_cols = Math.max(1, initial_cols);
    this.initial_rows = Math.max(1, initial_rows);
  }
  private ensure(cols = this.initial_cols, rows = this.initial_rows): NativeTerminal {
    if (this.closed) throw Error("TerminalClosed");
    if (this.native) return this.native;
    const view = this.installed,
      native = NativeTerminal.create(view?.surface.cols ?? cols, view?.surface.rows ?? rows);
    try {
      if (view) {
        viewerNative.receiveFrame(native.handle, view);
        viewerNative.updateRender(native.handle);
        this.render_dirty = false;
        this.render_revision++;
      }
      return (this.native = native);
    } catch (error) {
      native.destroy();
      throw error;
    }
  }
  get loaded(): boolean {
    return this.installed !== null;
  }
  get inner(): NativeTerminal {
    return this.ensure();
  }
  get handle() {
    return this.inner.handle;
  }
  hyperlinks(): Link[] {
    if (this.prediction.surface()) return [];
    this.updateRender();
    return (this.links ??= this.inner.hyperlinks());
  }
  updateRender(): void {
    if (!this.render_dirty) return;
    const native = this.ensure();
    if (!this.render_dirty) return;
    this.rendered = null;
    this.links = null;
    viewerNative.updateRender(native.handle);
    this.render_dirty = false;
    this.render_revision++;
  }
  /** Keep the received screen and modes while an uninterested pane releases its VT. */
  release(): boolean {
    if (this.closed || !this.native || !this.installed || this.selection || this.holding_selection) return false;
    this.native.destroy();
    this.native = null;
    this.rendered = null;
    this.links = null;
    this.render_dirty = true;
    this.dropPreview();
    return true;
  }
  destroy(): void {
    if (this.closed) return;
    this.dropPreview();
    this.received = null;
    this.closed = true;
    this.native?.destroy();
    this.native = null;
    this.pending = [];
    this.installed = null;
    this.rendered = null;
    this.links = null;
    this.images = [];
    this.changed_rows = new Uint16Array(0);
  }
  atBottom(): boolean {
    return this.offset === null;
  }
  clearSelection(): void {
    this.selection = null;
    this.holding_selection = false;
    this.pinned = null;
    this.native?.clearSelection();
    this.render_dirty = true;
  }
  scrollViewport(scroll: "bottom" | "top" | { row: number } | { delta: number }): void {
    if (scroll === "bottom") this.offset = null;
    else if (scroll === "top") this.offset = 0;
    else if ("row" in scroll) this.offset = Math.min(scroll.row, this.bottom);
    else this.offset = Math.min(Math.max((this.offset ?? this.bottom) + scroll.delta, 0), this.bottom);
    if (this.offset === this.bottom) this.offset = null;
    try {
      this.clearSelection();
    } catch {}
  }
  select(x: number, y: number, end_x: number, end_y: number): void {
    this.selection = { x, y, end_x, end_y };
    this.pinned = null;
    this.inner.select(x, y, end_x, end_y);
    this.render_dirty = true;
  }
  /** Selects a pick's range, kept only while it shows `shown`. */
  pin(range: Selection, shown: string): void {
    this.select(range.x, range.y, range.end_x, range.end_y);
    this.pinned = shown;
  }
  pinnedMatches(): boolean {
    return this.pinned !== null && this.shows(this.pinned);
  }
  /** Whether the selection shows `text`, row joins aside. */
  shows(text: string): boolean {
    // Without a selection, selectedText() reads the whole screen.
    if (this.selection === null) return false;
    return joinRows(this.selectedText()) === joinRows(text);
  }
  selectedText(): string {
    return this.inner.selectedText();
  }
  /** The word, line or link at a cell; its `match` is null when there is
   * none, and the whole result null when the request fails. */
  async pick(
    unit: protocol.PickUnit,
    x: number,
    y: number,
    to: { x: number; y: number } | null = null,
  ): Promise<protocol.PickResult | null> {
    try {
      const reply = await call(this.conn, "viewer.pick", {
        pane: this.id,
        offset: this.offset ?? this.bottom,
        unit,
        x,
        y,
        to_x: to?.x ?? null,
        to_y: to?.y ?? null,
      });
      return { match: reply.match ?? null, shown: reply.shown, copy: reply.copy };
    } catch {
      return null;
    }
  }
  async search(needle: string, skip: number): Promise<boolean> {
    const response = await call(this.conn, "viewer.search", { pane: this.id, needle, skip });
    if (response.offset === null || response.offset === undefined) return false;
    const offset = Number(response.offset);
    if (!Number.isSafeInteger(offset)) throw Error("Overflow");
    this.offset = offset;
    // A match on the current viewport still needs its selection applied.
    this.known = null;
    this.pinned = null;
    if (response.match)
      this.selection = {
        x: response.match.x,
        y: response.match.y,
        end_x: response.match.end_x,
        end_y: response.match.end_y,
      };
    return true;
  }
  send(bytes: string | Uint8Array | number[]): void {
    const data = typeof bytes === "string" ? Buffer.from(bytes) : bytes;
    if (this.pending.length + data.length > 1024 * 1024) throw Error("InputBackpressure");
    this.motion = null;
    for (const byte of data) this.pending.push(byte);
    this.prediction.input(bytes);
  }
  /** Whether a paste is on its way: arriving, waiting to be sent, or sent
   * and unanswered. A pane takes one paste at a time, so what waits for a
   * slow daemon stays small and plain to see. */
  pasting(): boolean {
    return this.paste_open || this.paste_in === this.pending || this.paste_sending > 0;
  }
  /** Starts a paste; false, and the caller drops it, while one is on its way.
   * With `restart`, it's the host terminal's, which can't nest: one still
   * open lost its end, and is closed first. */
  pasteStart(restart = false): boolean {
    if (restart && this.paste_open) this.pasteAbort();
    if (this.pasting()) return false;
    this.paste_open = true;
    this.paste_in = this.pending;
    this.paste_at = this.pending.length;
    this.paste_split = false;
    return true;
  }
  /** Ends the paste `pasteStart` began. */
  pasteEnd(): void {
    if (!this.paste_open) return;
    this.paste_open = false;
    // An empty paste, or one already sent whole, leaves nothing waiting.
    if (this.paste_in !== this.pending || this.pending.length === this.paste_at) this.paste_in = null;
  }
  /** Ends a paste cut short. One that hasn't begun to go goes not at all;
   * once part of it has, a program that asked for bracketed pastes is sent
   * the end marker, so it isn't left in the middle of one. */
  pasteAbort(): void {
    if (!this.paste_open) return;
    this.motion = null;
    if (this.paste_split) {
      if (this.bracketedPaste()) for (const byte of Buffer.from("\x1b[201~")) this.pending.push(byte);
    } else if (this.paste_in === this.pending) this.pending.length = this.paste_at;
    this.pasteEnd();
  }
  /** Counts a paste sent apart from `pending`, as `pane.paste` is, as on
   * its way until the returned function runs. */
  pasteOut(): () => void {
    this.paste_sending++;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.paste_sending--;
    };
  }
  /** A hover, with button code `code`. A program wants where the pointer
   * is, not each cell it crossed while its input waited: a hover still
   * waiting with nothing after it gives way to this one. Everything else
   * goes through `send` and is never dropped. */
  move(bytes: string, code: number): void {
    const last = this.motion;
    if (last && last.code === code && last.buffer === this.pending && last.end === this.pending.length)
      this.pending.length = last.at;
    const at = this.pending.length;
    this.send(bytes);
    this.motion = { at, code, buffer: this.pending, end: this.pending.length };
  }
  /** Sends what's pending, at most `limit` bytes of it, cut between
   * characters; the rest waits for the next flush. */
  async flush(limit = Infinity): Promise<void> {
    if (this.pending.length === 0) return;
    let end = Math.min(this.pending.length, limit);
    while (end > 0 && end < this.pending.length && (this.pending[end] & 0xc0) === 0x80) end--;
    if (end === 0) end = this.pending.length;
    const whole = end === this.pending.length,
      sent = whole ? this.pending : this.pending.slice(0, end),
      data = Buffer.from(sent).toString();
    // Over a link the input lands once, even across a reconnect; without one
    // its delivery is uncertain after a disconnect, so it's never sent again.
    const waiting = this.paste_in === this.pending,
      carried = waiting && end > this.paste_at;
    this.pending = this.pending.slice(end);
    if (waiting) {
      // The rest of the paste, and any still arriving, waits in the next buffer.
      this.paste_in = this.paste_open || this.pending.length > 0 ? this.pending : null;
      this.paste_at = Math.max(0, this.paste_at - end);
    }
    if (carried) {
      this.paste_sending++;
      this.paste_split ||= this.paste_open;
    }
    // A receipt covers the keys typed so far only once all of them are sent.
    const through = whole ? this.prediction.sequence : null;
    try {
      const reply = await call(this.conn, "session.command", { command: { "pane.input": { target: this.id, data } } });
      if (through !== null && reply.result?.input_receipt)
        this.prediction.delivered(through, surface.inputReceipt(reply.result.input_receipt));
    } catch (error) {
      if (!errors.is(error, "NoPane")) throw error;
    } finally {
      if (carried) this.paste_sending--;
    }
  }
  receive(value: protocol.Reply<"viewer.sync">["surfaces"][number]): void {
    if (this.closed) throw Error("TerminalClosed");
    // Keep the displayed text stable for the entire mouse gesture. The
    // runtime continues collecting output; release resumes the live surface.
    if (this.holding_selection) return;
    const view = surface.view(value);
    const frame = view.surface;
    if (!frame || frame.cols === 0 || frame.rows === 0) return;
    this.received = view;
    this.prediction.receive(view);
    const previous = this.installed;
    let changed: Uint16Array | undefined;
    if (
      previous &&
      !this.selection &&
      previous.stamp.identity === view.stamp.identity &&
      previous.stamp.offset === view.stamp.offset &&
      previous.surface.pane === frame.pane &&
      previous.surface.cols === frame.cols &&
      previous.surface.rows === frame.rows
    ) {
      if (this.changed_rows.length < frame.rows) this.changed_rows = new Uint16Array(frame.rows);
      let count = 0;
      for (let row = 0; row < frame.rows; row++)
        if ((previous.surface.lines[row] ?? "") !== (frame.lines[row] ?? "")) this.changed_rows[count++] = row;
      changed = this.changed_rows.subarray(0, count);
    }
    const inner = this.ensure(frame.cols, frame.rows);
    // Input modes and receipts can advance without changing the visible surface.
    this.render_dirty ||=
      changed === undefined ||
      changed.length > 0 ||
      previous?.surface.cursor?.x !== frame.cursor?.x ||
      previous?.surface.cursor?.y !== frame.cursor?.y ||
      previous?.surface.cursor_style !== frame.cursor_style ||
      (previous?.surface.images?.length ?? 0) > 0 ||
      (frame.images?.length ?? 0) > 0;
    viewerNative.receiveFrame(inner.handle, view, changed);
    inner.cols = frame.cols;
    inner.rows = frame.rows;
    this.bottom = view.bottom;
    if (this.offset !== null) this.offset = view.offset;
    const sel = this.selection;
    if (sel) this.inner.select(sel.x, sel.y, sel.end_x, sel.end_y);
    // A pick's highlight goes once the text under it changes.
    if (this.pinned !== null && !this.pinnedMatches()) this.clearSelection();
    this.updateRender();
    // Only acknowledge surfaces actually installed. A mouse gesture may
    // hold the old display while the daemon continues collecting output.
    this.known = view.stamp ?? null;
    this.images = frame.images ?? [];
    this.installed = view;
  }
  async image(id: string, offset: number): Promise<string | null> {
    return (await call(this.conn, "viewer.image", { pane: this.id, image: id, offset })).data;
  }
  /** Whether its program asked for mouse events. */
  mouseEvents(): boolean {
    return viewerNative.mouseEvents(this.handle);
  }
  bracketedPaste(): boolean {
    return viewerNative.bracketedPaste(this.handle);
  }
  pasteEvents(): boolean {
    return viewerNative.pasteEvents(this.handle);
  }
  /** The render state's cursor in the viewport, when visible. */
  cursor(): { x: number; y: number } | null {
    return viewerNative.cursor(this.displayHandle(), true);
  }
  /** The cursor shape its program asked for. */
  cursorStyle(): surface.CursorStyle {
    return this.installed?.surface.cursor_style ?? "default";
  }
  /** The render state's cursor in the viewport, shown or not. */
  caret(): { x: number; y: number } | null {
    return viewerNative.cursor(this.handle, false);
  }
  rows(pane: number, x: number, y: number, w: number, h: number, dimmed: boolean, hovered: bigint | null): string {
    if (this.predicting()) return viewerNative.rows(this.displayHandle(), pane, x, y, w, h, dimmed, hovered);
    this.updateRender();
    const key = `${pane}:${x}:${y}:${w}:${h}:${dimmed}:${hovered}`;
    if (this.rendered?.key !== key)
      this.rendered = { key, rows: viewerNative.rows(this.handle, pane, x, y, w, h, dimmed, hovered) };
    return this.rendered.rows;
  }
  predicting(): boolean {
    return !!this.prediction.surface() && !this.holding_selection && !this.selection && this.atBottom();
  }
  instant(provider: PredictionTarget | null, context = "", dim = false): void {
    this.prediction.configure(
      this.conn.remote && this.atBottom() && !this.selection && !this.holding_selection ? provider : null,
      context,
      dim,
    );
  }
  resetPrediction(): void {
    this.prediction.reset();
    this.dropPreview();
  }
  /** Frees the terminal previews are drawn in; the next preview makes another. */
  private dropPreview(): void {
    this.predicted?.destroy();
    this.predicted = null;
    this.projected = null;
  }
  private displayHandle() {
    const frame = this.prediction.surface();
    if (!frame || !this.received || this.holding_selection || this.selection || !this.atBottom()) return this.handle;
    if (frame !== this.projected) {
      this.predicted ??= NativeTerminal.create(frame.cols, frame.rows);
      viewerNative.receiveFrame(this.predicted.handle, { ...this.received, surface: frame });
      viewerNative.updateRender(this.predicted.handle);
      this.projected = frame;
    }
    return this.predicted!.handle;
  }
}

export interface Observation {
  completed: bigint;
  read: bigint;
  [key: string]: unknown;
}
function observation(value: any = {}): Observation {
  return { ...value, completed: BigInt(value.completed ?? 0n), read: BigInt(value.read ?? 0n) };
}
export function unread(o: Observation | undefined): boolean {
  return !!o && o.completed > o.read;
}
export function acknowledge(o: Observation, through: bigint): void {
  const read = through < o.completed ? through : o.completed;
  if (read > o.read) o.read = read;
}
/** protocol.zig's `Agent`, as the snapshot sends it. */
export interface Agent {
  conversation: number;
  subagents: { running: number; blocked: number; waiting: boolean };
  name: string;
  observation: Observation;
  recent_activity: string;
  changed_at: number;
  working_since: number;
  provider: Provider | null;
  state: string;
  attention: "none" | "finished" | "needs_input";
  session: string;
  transcript: string;
  activity: string;
  cwd: string;
  tool_active: boolean;
  compacting: boolean;
  /** When its current compaction began, in µs; 0 when not compacting. */
  compacting_since: number;
  paused: boolean;
  /** When Corgi starts its failed turn again, in ms on the daemon's clock; 0 when it won't. */
  retry_at: number;
}
export function agent(value: any = {}): Agent {
  return {
    conversation: Number(value.conversation ?? 0),
    subagents: {
      running: Number(value.subagents?.running ?? 0),
      blocked: Number(value.subagents?.blocked ?? 0),
      waiting: value.subagents?.waiting === true,
    },
    name: value.name ?? "",
    observation: observation(value.observation ?? {}),
    recent_activity: value.recent_activity ?? "",
    changed_at: Number(value.changed_at ?? 0),
    working_since: Number(value.working_since ?? 0),
    provider: Provider.parse(value.provider),
    state: value.state ?? "unknown",
    attention: value.attention ?? "none",
    session: value.session ?? "",
    transcript: value.transcript ?? "",
    activity: value.activity ?? "",
    cwd: value.cwd ?? "",
    tool_active: value.tool_active === true,
    compacting: value.compacting === true,
    compacting_since: Number(value.compacting_since ?? 0),
    paused: value.paused === true,
    retry_at: Number(value.retry_at ?? 0),
  };
}
export function providerName(a: Agent): string {
  return a.provider === null ? "agent" : adapter(a.provider).name;
}
export interface Pane {
  binding: bigint;
  id: number;
  label: string;
  cwd: string;
  /** The program in front of its shell, "" at a prompt, and its brand. */
  command: string;
  brand: processName.Brand | null;
  agent: Agent;
  /** The provider account its agent runs in, "" for the default. */
  account: string;
  terminal: Terminal;
  /** The command a reopened agent runs while its old screen shows, or a
   * dormant one will run. */
  restoring: string;
  /** Its command forks, so the band says "Forking…". */
  forking: boolean;
  /** Nothing runs yet: focusing it starts `restoring` here. */
  dormant: boolean;
  /** The file this viewer shows in its place, which `corgi __view` named. */
  view: FileView | null;
  /** When this viewer first saw it restoring, which its animation starts from. */
  restoring_since: number;
}
export interface FileView {
  path: string;
  line: number | null;
  end_line: number | null;
  column: number | null;
  switchable?: boolean;
}
function fileView(value: any): FileView | null {
  if (typeof value?.path !== "string") return null;
  const whole = (n: unknown) => (typeof n === "number" && Number.isInteger(n) && n > 0 ? n : null);
  const line = whole(value.line),
    end = whole(value.end_line);
  return {
    path: value.path,
    line,
    end_line: line !== null && end !== null && end > line ? end : null,
    column: whole(value.column),
    switchable: value.switchable === true,
  };
}
/** protocol.zig's `Workspace`, with its model parsed. */
export interface Workspace {
  id: number;
  archived: boolean;
  archive_summary: archiveSummary.Summary | null;
  name: string;
  cwd: string;
  model: Model;
  agent_order: ({ pane: number } | { headless: number })[];
  pinned_agents: ({ pane: number } | { headless: number })[];
  starred_sessions: StarredSession[];
  activity_order: ({ pane: number } | { headless: number })[];
  recent_order: ({ pane: number } | { headless: number })[];
  /** Agents the daemon holds in working until their first turn. */
  starting_agents: ({ pane: number } | { headless: number })[];
  last_agent: Provider | null;
  /** The launcher rows hidden in this workspace only. */
  launcher_hidden: Row[];
  launcher_order: Row[];
  closed_agents: number;
  git_commits: GitCommit[];
  git_diff: GitDiff;
  git_ahead: number | null;
  worktrees: Worktrees | null;
  git_ref: any;
  git_push: { phase: "idle" | "pushing" | "succeeded" | "failed"; message: string };
  /** A worktree being removed, or the last one removed, while the daemon reports it. */
  worktree_removal: Removal | null;
  worktree_briefs: Brief[];
  stats: any;
}
/** A daemon's stars; a list it can't read shows none. */
function starredSessions(value: unknown): StarredSession[] {
  try {
    return Stars.restore(value ?? []).slice();
  } catch {
    return [];
  }
}
function workspace(value: any): Workspace {
  return {
    id: value.id,
    archived: value.archived === true,
    archive_summary: archiveSummary.restore(value.archive_summary),
    name: value.name ?? "",
    cwd: value.cwd ?? "",
    model: Model.fromData(value.model),
    agent_order: value.agent_order ?? [],
    pinned_agents: value.pinned_agents ?? [],
    starred_sessions: starredSessions(value.starred_sessions),
    activity_order: value.activity_order ?? [],
    recent_order: value.recent_order ?? [],
    starting_agents: value.starting_agents ?? [],
    last_agent: Provider.parse(value.last_agent),
    launcher_hidden: strings(value.launcher_hidden).flatMap(text => Row.parse(text) ?? []),
    launcher_order: strings(value.launcher_order).flatMap(text => Row.parse(text) ?? []),
    closed_agents: Number(value.closed_agents ?? 0),
    git_commits: (value.git_commits ?? []).map((c: any) => ({
      hash: c.hash ?? "",
      subject: c.subject ?? "",
      author: c.author ?? "",
      date: c.date ?? "",
      timestamp: Number(c.timestamp ?? 0),
      diff: gitDiff(c.diff),
    })),
    git_diff: gitDiff(value.git_diff),
    git_ahead: value.git_ahead === null || value.git_ahead === undefined ? null : Number(value.git_ahead),
    worktrees: worktreeSnapshot(value.worktrees),
    git_ref: value.git_ref ?? {},
    git_push: { phase: value.git_push?.phase ?? "idle", message: value.git_push?.message ?? "" },
    worktree_removal: worktreeRemoval(value.worktree_removal),
    worktree_briefs: worktreeBriefs(value.worktree_briefs),
    stats: { tools: 0, input: 0, output: 0, tokens_known: false, ...(value.stats ?? {}) },
  };
}
/** A diffstat a daemon sends; one from before them sends none. */
function gitDiff(value: any): GitDiff {
  return {
    files: Number(value?.files ?? 0),
    insertions: Number(value?.insertions ?? 0),
    deletions: Number(value?.deletions ?? 0),
  };
}
/** The worktree briefs a daemon sends; one from before them sends none. */
export function worktreeBriefs(value: unknown): Brief[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((b: any) =>
    typeof b?.path === "string"
      ? [
          {
            path: b.path,
            label: typeof b.label === "string" ? b.label : null,
            phase: b.phase === "writing" || b.phase === "failed" ? b.phase : "ready",
          } satisfies Brief,
        ]
      : [],
  );
}
export { worktreeSnapshot };
export function statsAny(stats: any): boolean {
  return Object.values(stats ?? {}).some(v => v !== 0 && v !== false && v !== null && v !== undefined && v !== "0");
}
export interface Headless {
  session: string;
  agent: Agent | null;
  observation: Observation;
  id: number;
  workspace: number;
  provider: Provider;
  cwd: string;
  /** The Corgi prompt's own conversation. */
  corgi: boolean;
  /** What it started with: "" for the default account or model. */
  account: string;
  model: string;
  effort: Effort | null;
  persist: boolean;
  /** The pane whose Corgi chat holds it; null while the prompt card does. */
  pane: number | null;
  ready: boolean;
  exited: boolean;
  state: string;
  attention: "none" | "finished" | "needs_input";
  tool_active: boolean;
  compacting: boolean;
}
function headless(value: any): Headless {
  return {
    session: value.session ?? value.agent?.session ?? "",
    agent: value.agent ? agent(value.agent) : null,
    observation: observation(value.observation ?? {}),
    id: value.id,
    workspace: value.workspace,
    provider: value.provider,
    cwd: value.cwd ?? "",
    corgi: value.corgi === true,
    account: typeof value.account === "string" ? value.account : "",
    model: typeof value.model === "string" ? value.model : "",
    effort: effort.parse(value.effort),
    persist: value.persist !== false,
    pane: typeof value.pane === "number" ? value.pane : null,
    ready: value.ready === true,
    exited: value.exited === true,
    state: value.state ?? "unknown",
    attention: value.attention ?? "none",
    tool_active: value.tool_active === true,
    compacting: value.compacting === true,
  };
}
export class Workspaces {
  /** A daemon snapshot has confirmed this catalog, including removals. */
  loaded = false;
  items: Workspace[] = [];
  /** What stands for the current workspace once every one is closed: no
   * tabs, and no folder for anything to start in. */
  readonly none: Workspace = workspace({ id: 0, model: new Model() });
  index(id: number): number | null {
    const i = this.items.findIndex(ws => ws.id === id);
    return i < 0 ? null : i;
  }
  owner(pane: number): Workspace | null {
    return this.items.find(ws => ws.model.tabForPane(pane) !== null) ?? null;
  }
}

export class Runtime {
  startup_waits: startup.Wait[] = [];
  snapshot: any = null;
  snapshot_hash: bigint | null = null;
  snapshot_epoch = 0;
  workspaces = new Workspaces();
  panes: Pane[] = [];
  /** Headless agents, besides the Corgi prompt's. */
  sessions: Headless[] = [];
  /** The Corgi prompt's own sessions, which no agent list shows. */
  corgi_sessions: Headless[] = [];
  conversations: Conversation[] = [];
  system_model = "";
  system_model_name = "";
  release_version = "";
  release_commit = "";
  staged_version = "";
  inference: SetupStatus = setupStatus();
  shell: ShellStatus = shellStatus();
  system_working = false;
  smart_links = true;
  auto_retry = true;
  system_usage = new UsageView();
  ports: any = { workspaces: [] };
  resources = new resources.Snapshot();
  resources_hash: bigint | null = null;
  last_agent: Provider = Provider.first;
  agent_yolo = byProvider(() => false);
  agent_hidden = byProvider(() => false);
  launcher_added: string[] = [];
  /** The accounts whose rows have their own YOLO on, and those the picker hides. */
  account_yolo: string[] = [];
  account_inventory_revision = 0;
  account_hidden: string[] = [];
  agent_commands: CommandEntry[] = Array.from({ length: 6 }, () => commandEntry());
  /** The accounts Corgi knows besides each provider's default. */
  accounts: Account[] = [];
  /** Commands shown before their daemon answers; see optimistic.ts. */
  private assumed = new Set<(runtime: Runtime) => void>();
  /** Makes `edit` now and again after every snapshot, until the returned
   * function drops it. An edit that no longer applies drops itself. */
  assume(edit: (runtime: Runtime) => void): () => void {
    this.assumed.add(edit);
    this.make(edit);
    return () => void this.assumed.delete(edit);
  }
  private make(edit: (runtime: Runtime) => void): void {
    try {
      edit(this);
    } catch {
      this.assumed.delete(edit);
    }
  }
  pane(id: number): Pane | null {
    return this.panes.find(p => p.id === id) ?? null;
  }
  destroy(): void {
    for (const p of this.panes) p.terminal.destroy();
    this.panes = [];
    this.snapshot = null;
  }
  receiveResources(value: protocol.Wire<resources.Snapshot> | null): void {
    this.resources = resources.fromJSON(value);
  }
  receive(conn: Transport, value: any): void {
    this.snapshot_epoch++;
    // Own the decoded snapshot. Metadata is used directly; only terminal
    // surfaces and interaction state survive independently between snapshots.
    const snapshot = value;
    const workspaces = snapshot?.workspaces ?? [];
    const infos = snapshot?.panes ?? [];
    if (workspaces.length > max_workspaces) throw Error("InvalidSnapshot");
    const parsed = workspaces.map(workspace);
    const created: Terminal[] = [];
    const panes: Pane[] = [];
    const now = Date.now();
    try {
      for (const info of infos) {
        const previous = this.pane(info.id);
        let term = previous?.terminal;
        if (!term) {
          term = new Terminal(conn, info.id, info.cols, info.rows);
          created.push(term);
        }
        const was_restoring = previous ? previous.restoring.length > 0 && !previous.dormant : false;
        panes.push({
          id: info.id,
          binding: BigInt(info.binding ?? 0n),
          label: info.name ?? "",
          cwd: info.cwd ?? "",
          command: typeof info.command === "string" ? info.command : "",
          brand: processName.brand(info.brand),
          agent: agent(info.agent),
          account: typeof info.account === "string" ? info.account : "",
          terminal: term,
          restoring: info.restoring ?? "",
          forking: info.forking === true,
          dormant: info.dormant === true,
          view: fileView(info.view),
          restoring_since: was_restoring ? previous!.restoring_since : now,
        });
      }
    } catch (error) {
      for (const term of created) term.destroy();
      throw error;
    }
    for (const old of this.panes) if (!panes.some(p => p.id === old.id)) old.terminal.destroy();
    this.snapshot = snapshot;
    this.snapshot_hash = null;
    this.panes = panes;
    this.workspaces.items = parsed;
    this.workspaces.loaded = true;
    const sessions: Headless[] = (snapshot.headless_sessions ?? [])
      .filter((s: any) => Provider.parse(s?.provider))
      .map(headless);
    this.sessions = sessions.filter(s => !s.corgi);
    this.corgi_sessions = sessions.filter(s => s.corgi);
    this.conversations = (snapshot.conversations ?? []).map(conversation);
    this.system_model = snapshot.system_model ?? "";
    this.system_model_name = snapshot.system_model_name ?? "";
    this.release_version = snapshot.release_version ?? "";
    this.release_commit = snapshot.release_commit ?? "";
    this.staged_version = snapshot.staged_version ?? "";
    this.inference = setupStatus(snapshot.inference);
    this.shell = shellStatus(snapshot.shell);
    this.system_usage = usageView(snapshot.system_usage);
    this.system_working = snapshot.system_working === true;
    this.startup_waits = startup.decode(snapshot.startup_waits);
    this.smart_links = snapshot.smart_links !== false;
    this.auto_retry = snapshot.auto_retry !== false;
    this.ports = snapshot.ports ?? { workspaces: [] };
    this.last_agent = Provider.parse(snapshot.last_agent) ?? Provider.first;
    this.agent_yolo = byProvider(p => snapshot.agent_yolo?.[p] === true);
    this.agent_hidden = byProvider(p => snapshot.agent_hidden?.[p] === true);
    this.launcher_added = strings(snapshot.launcher_added);
    this.account_yolo = strings(snapshot.account_yolo);
    this.account_inventory_revision = Number(snapshot.account_inventory_revision ?? 0);
    this.account_hidden = strings(snapshot.account_hidden);
    this.agent_commands = Array.from({ length: 6 }, (_, i) => commandEntry(snapshot.agent_commands?.[i]));
    this.accounts = (Array.isArray(snapshot.accounts) ? snapshot.accounts : []).flatMap(account);
    for (const edit of this.assumed) this.make(edit);
  }
  /** What `provider`'s `account` is called, "" for the default. */
  accountName(provider: Provider | null, account: string): string {
    if (!account || !provider) return "";
    return (
      this.accounts.find(a => a.provider === provider && a.account === account)?.name ??
      account.slice(account.lastIndexOf("/") + 1)
    );
  }
}
/** A list of strings; an older daemon sends none. */
function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter(v => typeof v === "string") : [];
}
/** An account Corgi knows, as the snapshot lists it. */
export type Account = { provider: Provider; account: string; name: string; managed: boolean };
function account(value: any): Account[] {
  const provider = Provider.parse(value?.provider);
  if (!provider || typeof value.account !== "string" || !value.account || typeof value.name !== "string") return [];
  return [{ provider, account: value.account, name: value.name, managed: value.managed === true }];
}
