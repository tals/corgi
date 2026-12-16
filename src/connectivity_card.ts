import * as details from "./connectivity_details";
import * as palette from "./palette";
import * as text from "./text";
import * as menuAim from "./menu_aim";
import { validPort, type Forward, type Suggestion } from "./port_forwards";
import { Rect } from "./layout";

export interface Header {
  machine: string;
  rect: Rect;
}
/** A forwarded port as the card lists it, with what serves it there. */
export interface Port {
  forward: Forward;
  name: string;
  /** The remote pane serving the port, when the port tracker knows one. */
  pane?: number | null;
  /** Where that pane runs (`workspace › tab`), shown in the status bar when known. */
  place?: string | null;
}
export type AddField = "remote" | "local";
/** Closed vocabulary of structural keys routed into the machine card. */
export type CardKey =
  | "up"
  | "down"
  | "left"
  | "right"
  | "home"
  | "end"
  | "tab"
  | "backtab"
  | "backspace"
  | "delete"
  | "clear"
  | "select_all"
  | "enter"
  | "esc"
  | "focus_in"
  | "focus_out";
/** What submitting the inline add-port form asks the viewer to forward. */
export interface AddRequest {
  port: number;
  /** Explicit custom local port when the user edited it; null to use default/auto. */
  local: number | null;
  /** The local port the preview promised, when using default/auto. */
  preferred: number | null;
}
/** How long after the last keystroke to probe local port availability. */
export const probe_debounce_ms = 100;
const max_port_digits = 5;
const input_inner = 6;
const input_width = input_inner + 2;

function parsePort(value: string): number | null {
  if (!/^\d{1,5}$/.test(value)) return null;
  const n = Number(value);
  return validPort(n) ? n : null;
}

interface PortField {
  value: string;
  caret: number;
  selected: boolean;
}
function resetField(field: PortField, value = "", selected = false): void {
  field.value = value;
  field.caret = value.length;
  field.selected = selected;
}

/** Inline form for manually forwarding or editing a remote port, with an expandable local port. */
export class AddPort {
  private readonly fields: Record<AddField, PortField> = {
    remote: { value: "", caret: 0, selected: false },
    local: { value: "", caret: 0, selected: false },
  };
  /** The existing forward being edited, or null when adding a new one. */
  readonly editing: Forward | null;
  /** Whether the user has changed any field since opening the form. */
  dirty = false;
  /** Whether the user has expanded the local port input. */
  local_open = false;
  /** Whether the user has explicitly edited the local port (false = follows default). */
  custom = false;
  focus: AddField = "remote";
  /** Latest availability probe for the typed port(s). */
  suggestion: Suggestion | null = null;
  suggestion_key = "";
  /** Validation or bind error shown below the input row. */
  error = "";
  submitting = false;
  private probe_at = Infinity;
  private probed_key = "";

  constructor(editing: Forward | null = null, now = 0) {
    this.editing = editing;
    if (!editing) return;
    resetField(this.fields.remote, String(editing.port));
    resetField(this.fields.local, String(editing.local), true);
    this.local_open = true;
    this.custom = editing.local !== editing.port;
    this.focus = "local";
    this.scheduleProbe(now);
  }

  get remote(): string {
    return this.fields.remote.value;
  }
  get remote_caret(): number {
    return this.fields.remote.caret;
  }
  get remote_selected(): boolean {
    return this.fields.remote.selected;
  }
  get local(): string {
    return this.fields.local.value;
  }
  get local_caret(): number {
    return this.fields.local.caret;
  }
  get local_selected(): boolean {
    return this.fields.local.selected;
  }
  remotePort(): number | null {
    return parsePort(this.fields.remote.value);
  }
  localPort(): number | null {
    return this.custom ? parsePort(this.fields.local.value) : null;
  }
  /** Cache key for the current port pair, or "" when remote isn't a valid port. */
  queryKey(): string {
    const port = this.remotePort();
    if (port === null) return "";
    if (!this.custom) return `${port}:`;
    const local = this.localPort();
    return local !== null ? `${port}:${local}` : "";
  }
  /** Current suggestion if it matches the currently typed port(s). */
  currentSuggestion(): Suggestion | null {
    const key = this.queryKey();
    return key && this.suggestion_key === key ? this.suggestion : null;
  }
  /** The local port we plan to use when not explicitly customized. */
  previewLocal(): number | null {
    const port = this.remotePort();
    if (port === null) return null;
    if (this.custom) return this.localPort();
    const s = this.currentSuggestion();
    return s ? s.local : port;
  }
  due(): number {
    const key = this.queryKey();
    if (!key || key === this.probed_key) return Infinity;
    return this.probe_at;
  }
  /** Returns the probe to run once its debounce has elapsed, marking it dispatched. */
  takeProbe(now: number): { key: string; port: number; local: number | null } | null {
    const key = this.queryKey();
    if (!key || key === this.probed_key || now < this.probe_at) return null;
    const port = this.remotePort()!;
    this.probed_key = key;
    return { key, port, local: this.custom ? this.localPort() : null };
  }
  applySuggestion(key: string, suggestion: Suggestion): boolean {
    if (key !== this.queryKey()) return false;
    this.suggestion_key = key;
    this.suggestion = suggestion;
    // Keep an unedited pre-filled open local box aligned with the resolved default,
    // without clobbering the caret or deselection when the port itself didn't change.
    if (this.local_open && !this.custom && this.fields.local.value.length > 0 && suggestion.local !== null) {
      const f = this.fields.local,
        next = String(suggestion.local);
      if (f.value !== next) {
        f.value = next;
        f.caret = f.selected ? next.length : Math.min(f.caret, next.length);
      }
    }
    return true;
  }
  private scheduleProbe(now: number): void {
    this.error = "";
    const key = this.queryKey();
    if (!key) {
      this.probe_at = Infinity;
      this.probed_key = "";
      return;
    }
    if (key !== this.probed_key) this.probe_at = now + probe_debounce_ms;
  }
  private syncCustom(now: number): void {
    this.dirty = true;
    if (this.focus === "local") this.custom = this.fields.local.value.length > 0;
    this.scheduleProbe(now);
  }
  focusRemote(column?: number): void {
    this.focus = "remote";
    if (!this.custom) {
      this.local_open = false;
      resetField(this.fields.local);
    }
    const f = this.fields.remote;
    f.selected = false;
    f.caret = column === undefined ? f.value.length : Math.max(0, Math.min(f.value.length, column));
  }
  openLocal(column?: number): void {
    const was_open = this.local_open,
      f = this.fields.local;
    this.local_open = true;
    this.focus = "local";
    if (!this.custom && !was_open) {
      const target = this.previewLocal(),
        value = target !== null ? String(target) : "";
      resetField(f, value, value.length > 0 && column === undefined);
      return;
    }
    f.selected = false;
    f.caret = column === undefined ? f.value.length : Math.max(0, Math.min(f.value.length, column));
  }
  invalidateProbe(now: number): void {
    this.suggestion = null;
    this.suggestion_key = "";
    this.probed_key = "";
    this.scheduleProbe(now);
  }
  toggleLocal(now = 0): void {
    if (!this.local_open || this.focus === "remote") return this.openLocal();
    if (this.custom) this.dirty = true;
    this.custom = false;
    this.focusRemote();
    this.scheduleProbe(now);
  }
  private insertDigits(digits: string, now: number): void {
    if (!digits) return;
    const f = this.fields[this.focus],
      base = f.selected ? "" : f.value,
      caret = f.selected ? 0 : f.caret,
      add = digits.slice(0, Math.max(0, max_port_digits - base.length));
    f.value = base.slice(0, caret) + add + base.slice(caret);
    f.caret = caret + add.length;
    f.selected = false;
    this.syncCustom(now);
  }
  /** Handles a typed character or named key; returns "submit" or "cancel" when the form ends. */
  key(name: CardKey | null, char: string, now: number): "none" | "submit" | "cancel" {
    if (this.submitting) return name === "esc" ? "cancel" : "none";
    const f = this.fields[this.focus];
    switch (name) {
      case "esc":
        return "cancel";
      case "enter":
        return "submit";
      case "tab":
      case "backtab":
        if (this.focus === "remote") this.openLocal();
        else this.focusRemote();
        return "none";
      case "left":
        if (f.selected) {
          f.selected = false;
          f.caret = 0;
        } else if (f.caret > 0) f.caret--;
        else if (this.focus === "local") this.focusRemote(this.fields.remote.value.length);
        return "none";
      case "right":
        if (f.selected) {
          f.selected = false;
          f.caret = f.value.length;
        } else if (f.caret < f.value.length) f.caret++;
        else if (this.focus === "remote") this.openLocal();
        return "none";
      case "home":
        f.selected = false;
        f.caret = 0;
        return "none";
      case "end":
        f.selected = false;
        f.caret = f.value.length;
        return "none";
      case "select_all":
        f.selected = f.value.length > 0;
        f.caret = f.value.length;
        return "none";
      case "clear":
        if (f.value.length > 0) {
          resetField(f);
          this.syncCustom(now);
        }
        return "none";
      case "backspace":
        if (f.selected) {
          resetField(f);
          this.syncCustom(now);
        } else if (f.caret > 0) {
          f.value = f.value.slice(0, f.caret - 1) + f.value.slice(f.caret);
          f.caret--;
          this.syncCustom(now);
        } else if (this.focus === "local" && !f.value.length) {
          this.custom = false;
          this.focusRemote(this.fields.remote.value.length);
          this.scheduleProbe(now);
        }
        return "none";
      case "delete":
        if (f.selected) {
          resetField(f);
          this.syncCustom(now);
        } else if (f.caret < f.value.length) {
          f.value = f.value.slice(0, f.caret) + f.value.slice(f.caret + 1);
          this.syncCustom(now);
        }
        return "none";
      default:
        for (const ch of char) {
          if (ch === ":" && this.focus === "remote" && this.fields.remote.value.length > 0) this.openLocal();
          else if (ch >= "0" && ch <= "9") this.insertDigits(ch, now);
        }
        return "none";
    }
  }
  /** Pastes a port number, `remote:local` pair, or localhost URL into the form. */
  paste(raw: string, now: number): void {
    if (this.submitting) return;
    const trimmed = raw.trim();
    const pair = /^(\d{1,5})\s*(?::|->|→)\s*(\d{1,5})$/.exec(trimmed);
    if (pair) {
      resetField(this.fields.remote, pair[1]);
      resetField(this.fields.local, pair[2]);
      this.dirty = true;
      this.local_open = true;
      this.custom = true;
      this.focus = "local";
      this.scheduleProbe(now);
      return;
    }
    const url = /^(https?):\/\/(?:\[[^\]]*\]|[^:/?#]+)(?::(\d{1,5}))?(?:[/?#]|$)/i.exec(trimmed);
    if (url) {
      this.insertDigits(url[2] ?? (url[1].toLowerCase() === "https" ? "443" : "80"), now);
      return;
    }
    const hostPort = /^(?:localhost|127\.\d+\.\d+\.\d+|\[::1\]|0\.0\.0\.0)?:(\d{1,5})(?:[/?#].*)?$/i.exec(trimmed);
    if (hostPort) {
      this.insertDigits(hostPort[1], now);
      return;
    }
    const digits = trimmed.replace(/\D/g, "");
    if (digits) this.insertDigits(digits, now);
  }
  /** Validates the form and returns what to forward, or null after setting `error`. */
  validate(): AddRequest | null {
    if (!this.remote.length) {
      this.error = "Enter a port number (1–65535)";
      this.focusRemote();
      return null;
    }
    const port = this.remotePort();
    if (port === null) {
      this.error = "Port must be between 1 and 65535";
      this.focusRemote();
      return null;
    }
    if (this.custom) {
      const local = this.localPort();
      if (local === null) {
        this.error = "Local port must be between 1 and 65535";
        this.openLocal();
        return null;
      }
      return { port, local, preferred: null };
    }
    const suggestion = this.currentSuggestion();
    return { port, local: null, preferred: suggestion?.local ?? null };
  }
  /** Whether the right-side submit button should look active. */
  canSubmit(): boolean {
    if (this.submitting) return false;
    if (this.remotePort() === null) return false;
    if (this.custom && this.localPort() === null) return false;
    if (this.currentSuggestion()?.state === "conflict") return false;
    return true;
  }
  /** Action label on the right of the add bar. */
  actionLabel(): string {
    if (this.editing) return "save";
    const s = this.currentSuggestion();
    if (this.custom && s?.exists && s.existing_local !== this.localPort()) return "move";
    return "forward";
  }
}

/** The machine's forwarded ports, under its measurements. */
export interface Ports {
  list: Port[];
  /** Rows kept for them since the card opened. */
  room: number;
  pinned: boolean;
  selected: Forward | null;
  offset: number;
  notice: string;
  /** Non-null while the user is entering a manual port forward. */
  adding: AddPort | null;
  /** Pointer location for subtle hover highlights on interactive controls. */
  pointer: { x: number; y: number } | null;
  /** Whether this host can open forwarded URLs in a desktop browser. */
  can_open?: boolean;
}
export interface Card {
  rect: Rect;
  lines: details.Line[];
  /** Whether the last frame drew it: an overlay hides it, and then it takes no keys. */
  shown?: boolean;
  /** For a machine whose ports can be forwarded here. */
  ports?: Ports | null;
}
export type Button = "open" | "go" | "edit" | "stop" | "add" | "submit";
export type AddHit =
  | { kind: "remote"; column: number }
  | { kind: "local"; column: number }
  | { kind: "local_toggle" }
  | { kind: "submit" };
/** At most this many port rows; more scroll. */
const port_rows = 6;
/** The ports' rows besides the port list itself: a blank gap below
 * measurements, a section divider, the heading, a spacer below it, an
 * underline separator above the bar, the bar/input row, and the footer hint. */
const ports_chrome = 7;
/** At most this many port rows fit in a card of height `h` while keeping
 * its border, divider, bar and footer inside the box. */
function maxPortRoom(h: number): number {
  return Math.max(1, Math.min(port_rows, h - (ports_chrome + 3)));
}

let row: string,
  row_faint: string,
  row_chevron: string,
  bar: string,
  bar_faint: string,
  bar_key: string,
  bar_off: string,
  bar_warm: string,
  bar_hot: string,
  bar_hover_bg: palette.Rgb,
  cta_hover: string,
  field_bg: string,
  field_strong: string,
  field_muted: string,
  field_focus: string,
  field_idle: string,
  rule_style: string,
  status_underline: string;
palette.derived(() => {
  row = new palette.Style({ fg: "text", bg: "selected" }).sgr();
  row_faint = new palette.Style({ fg: "muted", bg: "selected" }).sgr();
  row_chevron = new palette.Style({ fg: "accent", bg: "selected", bold: true }).sgr();
  // The held card's bar: what its keys act on, and the keys.
  bar = new palette.Style({ fg: "text", bg: "bg" }).sgr();
  bar_faint = new palette.Style({ fg: "muted", bg: "bg" }).sgr();
  bar_key = new palette.Style({ fg: "strong", bg: "bg", bold: true }).sgr();
  bar_off = new palette.Style({ fg: "faint", bg: "bg" }).sgr();
  bar_warm = new palette.Style({ fg: "warm", bg: "bg" }).sgr();
  bar_hot = new palette.Style({ fg: "hot", bg: "bg" }).sgr();
  bar_hover_bg = palette.mix(palette.colors.bg, palette.colors.selected, 75);
  cta_hover =
    "\x1b[0m" +
    palette.bgRgb(palette.mix(palette.colors.surface, palette.colors.accent, 34)) +
    "\x1b[1m" +
    palette.fgRgb(palette.colors.strong);
  field_bg = new palette.Style({ fg: "text", bg: "selected" }).sgr();
  field_strong = new palette.Style({ fg: "strong", bg: "selected", bold: true }).sgr();
  field_muted = new palette.Style({ fg: "muted", bg: "selected" }).sgr();
  field_focus = new palette.Style({ fg: "accent", bg: "selected", bold: true }).sgr();
  field_idle = new palette.Style({ fg: "line", bg: "selected" }).sgr();
  rule_style = new palette.Style({ fg: "line", bg: "surface" }).sgr();
  status_underline = new palette.Style({ fg: "text", bg: "surface" }).sgr() + "\x1b[4m" + palette.underline("line");
});
function barStyle(fg: palette.Token, hovered: boolean, bold = false): string {
  return `\x1b[0m${bold ? "\x1b[1m" : ""}${hovered ? palette.bgRgb(bar_hover_bg) : palette.bg("bg")}${palette.fg(fg)}`;
}

/** The ports' rows from the card's foot: a blank gap, a quiet rule, the
 * heading (with its add button), port rows (or one empty-state row), the
 * bar/input row, and the footer hint. Reserving one row when empty keeps
 * the first added forward from clipping the measurements above. */
function portsHeight(ports: Ports): number {
  return Math.max(1, ports.list.length ? ports.room : 1) + ports_chrome;
}
function portsTop(rect: Rect, ports: Ports): number {
  return rect.y + rect.h - 1 - portsHeight(ports);
}
const barY = (rect: Rect) => rect.y + rect.h - 3;

/** The `f` keycap + `+ Forward port` button span on the heading row, when not already adding. */
function addButtonSpan(
  rect: Rect,
  ports: Ports,
): { x: number; y: number; width: number; key: string | null; label: string; button_x: number } | null {
  if (ports.adding) return null;
  const x = rect.x + 2,
    width = rect.w - 4,
    y = portsTop(rect, ports) + 2,
    title = text.displayWidth("Forwarded ports"),
    available = width - title - 2;
  if (available < 3) return null;
  const key = available >= 15 ? " f " : null;
  const label = available >= 20 ? " + Forward port " : available >= 11 ? " + Forward " : " + ";
  const key_w = key ? text.displayWidth(key) + 1 : 0;
  const total = key_w + text.displayWidth(label);
  const start = x + width - total;
  return { x: start, y, width: total, key, label, button_x: start + key_w };
}

interface AddLayout {
  y: number;
  label_x: number | null;
  remote_x: number;
  remote_w: number;
  local_prefix_x: number;
  local_prefix_w: number;
  local_prefix_label: string;
  local_box_x: number | null;
  local_box_w: number;
  /** Whole clickable span for `▸ localhost:3000` when collapsed. */
  local_hit_x: number;
  local_hit_w: number;
  submit: { x: number; width: number; label: string } | null;
  status_x: number;
  status_w: number;
}

function addLayout(rect: Rect, adding: AddPort): AddLayout {
  const x = rect.x + 2,
    width = rect.w - 4,
    y = barY(rect),
    wide = width >= 50,
    compact = width < 44;
  const action = adding.actionLabel();
  const submit_text = `↵ ${action}`;
  const submit_w = text.displayWidth(submit_text);
  const show_submit = width >= 48;
  const submit = show_submit ? { x: x + width - submit_w, width: submit_w, label: action } : null;
  const right_edge = submit ? submit.x - 2 : x + width;

  let cursor = x;
  const label_x = wide ? cursor : null;
  if (wide) cursor += 5; // "Port "
  const remote_x = cursor;
  const remote_w = input_width;
  cursor += remote_w + (wide ? 2 : 1);

  const host = compact ? ":" : "localhost:";
  const local_prefix_x = cursor;
  if (adding.local_open) {
    const local_prefix_label = `▾ ${host}`;
    const local_prefix_w = text.displayWidth(local_prefix_label);
    const local_box_x = local_prefix_x + local_prefix_w;
    const local_box_w = input_width;
    const after = local_box_x + local_box_w + 2;
    return {
      y,
      label_x,
      remote_x,
      remote_w,
      local_prefix_x,
      local_prefix_w,
      local_prefix_label,
      local_box_x,
      local_box_w,
      local_hit_x: local_prefix_x,
      local_hit_w: local_prefix_w,
      submit,
      status_x: after,
      status_w: Math.max(0, right_edge - after),
    };
  }
  const preview = adding.previewLocal();
  const port_text = preview !== null ? String(preview) : "…";
  const local_prefix_label = `▸ ${host}${port_text}`;
  const local_prefix_w = text.displayWidth(local_prefix_label);
  const after = local_prefix_x + local_prefix_w + 2;
  return {
    y,
    label_x,
    remote_x,
    remote_w,
    local_prefix_x,
    local_prefix_w,
    local_prefix_label,
    local_box_x: null,
    local_box_w: 0,
    local_hit_x: local_prefix_x,
    local_hit_w: local_prefix_w,
    submit,
    status_x: after,
    status_w: Math.max(0, right_edge - after),
  };
}

/** The forward on a row under a cell. */
export function portAt(card: Card, x: number, y: number): Forward | null {
  const ports = card.ports;
  if (!ports?.list.length || x <= card.rect.x || x >= card.rect.x + card.rect.w - 1) return null;
  const first = barY(card.rect) - 1 - ports.room,
    i = y - first;
  return i >= 0 && i < ports.room ? (ports.list[ports.offset + i]?.forward ?? null) : null;
}
function selectedPort(ports: Ports): Port | null {
  return ports.selected ? (ports.list.find(p => p.forward === ports.selected) ?? null) : null;
}
function buttonSpans(
  rect: Rect,
  can_open = true,
  has_pane = false,
): { button: "open" | "go" | "edit" | "stop"; key: string; label: string; x: number; width: number }[] {
  const max_width = Math.max(0, rect.w - 4);
  const items: { button: "open" | "go" | "edit" | "stop"; key: string; label: string }[] = [
    { button: "stop", key: "x", label: "stop" },
    ...(has_pane ? [{ button: "go" as const, key: "g", label: "pane" }] : []),
    ...(can_open ? [{ button: "open" as const, key: "o", label: "open" }] : []),
    { button: "edit", key: "↵", label: "edit" },
  ];
  // Drop lower-priority buttons on very narrow cards so nothing draws past the left border.
  const drop_order: ("go" | "open" | "stop" | "edit")[] = ["go", "open", "stop", "edit"];
  const totalWidth = (gap: number) =>
    items.reduce((sum, b) => sum + text.displayWidth(`${b.key} ${b.label}`), 0) + Math.max(0, items.length - 1) * gap;
  let gap = items.length >= 4 ? 2 : 3;
  for (const drop of drop_order) {
    if (totalWidth(gap) <= max_width) break;
    const i = items.findIndex(b => b.button === drop);
    if (i >= 0) items.splice(i, 1);
    gap = items.length >= 4 ? 2 : 3;
  }
  let x = rect.x + rect.w - 2;
  return items.map(b => {
    const width = text.displayWidth(`${b.key} ${b.label}`);
    x -= width;
    const span = { ...b, x, width };
    x -= gap;
    return span;
  });
}
/** The card button under a cell (`+ Forward port`, or the held bar's buttons). */
export function buttonAt(card: Card, x: number, y: number): Button | null {
  const ports = card.ports;
  if (!ports) return null;
  const add = addButtonSpan(card.rect, ports);
  if (add && y === add.y && x >= add.x && x < add.x + add.width) return "add";
  if (ports.adding) {
    const layout = addLayout(card.rect, ports.adding);
    if (layout.submit && y === layout.y && x >= layout.submit.x - 1 && x <= layout.submit.x + layout.submit.width)
      return "submit";
    return null;
  }
  if (!ports.pinned || !ports.list.length || y !== barY(card.rect)) return null;
  const has_pane = selectedPort(ports)?.pane != null;
  return (
    buttonSpans(card.rect, ports.can_open !== false, has_pane).find(b => x >= b.x - 1 && x <= b.x + b.width)?.button ??
    null
  );
}
/** What interactive part of the add-port bar is under (`x`, `y`). */
export function addHit(card: Card, x: number, y: number): AddHit | null {
  const adding = card.ports?.adding;
  if (!adding) return null;
  const layout = addLayout(card.rect, adding);
  if (y !== layout.y) return null;
  if (layout.submit && x >= layout.submit.x - 1 && x <= layout.submit.x + layout.submit.width)
    return { kind: "submit" };
  if (x >= layout.remote_x && x < layout.remote_x + layout.remote_w)
    return { kind: "remote", column: Math.max(0, Math.min(input_inner, x - layout.remote_x - 1)) };
  if (layout.local_box_x !== null && x >= layout.local_box_x && x < layout.local_box_x + layout.local_box_w)
    return { kind: "local", column: Math.max(0, Math.min(input_inner, x - layout.local_box_x - 1)) };
  if (x >= layout.local_hit_x && x < layout.local_hit_x + layout.local_hit_w) return { kind: "local_toggle" };
  return null;
}
/** The host pointer shape over interactive elements of the card. */
export function pointerShape(card: Card, x: number, y: number): "pointer" | "text" | null {
  if (!card.ports) return null;
  if (buttonAt(card, x, y) !== null) return "pointer";
  if (card.ports.adding) {
    const hit = addHit(card, x, y);
    if (!hit) return portAt(card, x, y) ? "pointer" : null;
    return hit.kind === "remote" || hit.kind === "local" ? "text" : "pointer";
  }
  return portAt(card, x, y) ? "pointer" : null;
}

/** The machine card, shown while its sidebar header is hovered and held open
 * for the keyboard as the resource card is: hovering a port selects it, and
 * a click on one or an arrow over the card holds it. */
export class Hover {
  private target: Header | null = null;
  private since = 0;
  private updated = -Infinity;
  /** Where the pointer left the header on its way to the card, and when it
   * last moved inside the aim triangle. */
  private aim: { x: number; y: number; at: number } | null = null;
  private pointer: { x: number; y: number } | null = null;
  /** Its size since it opened, which holds while it's open. */
  private size: { cols: number; rows: number; h: number; room: number } | null = null;
  card: Card | null = null;
  pinned = false;
  selected: Forward | null = null;
  offset = 0;
  /** What the last key did, until the next one. */
  notice = "";
  /** Active manual port-forward form, when open. */
  adding: AddPort | null = null;
  get machine(): string | null {
    return this.target?.machine ?? null;
  }
  due(): number {
    const probe = this.adding?.due() ?? Infinity;
    if (this.aim && !this.pinned) return Math.min(probe, this.aim.at + menuAim.aim_ms);
    return Math.min(probe, this.target && !this.card ? this.since + 1000 : Infinity);
  }
  clear(): void {
    this.target = null;
    this.card = null;
    this.aim = null;
    this.pointer = null;
    this.size = null;
    this.updated = -Infinity;
    this.release();
  }
  release(): void {
    this.pinned = false;
    this.selected = null;
    this.offset = 0;
    this.notice = "";
    this.adding = null;
  }
  /** Holds the card open with `forward` selected, or the one already is, or the first. */
  pin(forward: Forward | null = null): void {
    const list = this.card?.ports?.list ?? [];
    if (!list.length) return;
    this.adding = null;
    this.pinned = true;
    this.selected = forward ?? (list.some(p => p.forward === this.selected) ? this.selected : list[0].forward);
    this.notice = "";
  }
  /** Opens the inline add-port form on the currently shown card. */
  beginAdd(): boolean {
    if (!this.card?.ports) return false;
    this.pinned = true;
    this.selected = null;
    this.notice = "";
    this.adding = new AddPort();
    return true;
  }
  /** Opens the inline edit form for `forward` (defaults to the selected forward). */
  beginEdit(forward: Forward | null = this.selected, now = 0): boolean {
    if (!this.card?.ports || !forward) return false;
    this.pinned = true;
    this.selected = forward;
    this.notice = "";
    this.adding = new AddPort(forward, now);
    return true;
  }
  /** Opens the card immediately for `header` in add-port mode (e.g. from the header menu). */
  openForAdd(header: Header, now: number): void {
    this.clear();
    this.target = header;
    this.since = now - 1000;
    this.pinned = true;
    this.adding = new AddPort();
  }
  /** Finishes adding a port forward: returns to the list with `forward` selected. */
  finishAdd(forward: Forward, notice: string): void {
    this.adding = null;
    this.pinned = true;
    this.selected = forward;
    this.notice = notice;
  }
  /** Cancels the inline add/edit form, keeping the card open when it has ports or the pointer is on it. */
  cancelAdd(): void {
    const edited = this.adding?.editing ?? null;
    this.adding = null;
    const list = this.card?.ports?.list ?? [];
    if (list.length) {
      this.pinned = true;
      this.selected = edited && list.some(p => p.forward === edited) ? edited : list[0].forward;
      this.notice = "";
      return;
    }
    const over = this.pointer && this.card?.rect.contains(this.pointer.x, this.pointer.y);
    if (over) this.release();
    else this.clear();
  }
  /** Moves the selection `by` rows. */
  step(by: number): void {
    const list = this.card?.ports?.list ?? [];
    if (!list.length) return;
    const i = Math.max(
      0,
      list.findIndex(p => p.forward === this.selected),
    );
    this.selected = list[Math.max(0, Math.min(list.length - 1, i + by))].forward;
    this.notice = "";
  }
  /** Whether a forward the card lists is selected. */
  chosen(): boolean {
    return !!this.card?.ports?.list.some(p => p.forward === this.selected);
  }
  /** The pointer at `x`, `y`, over `header` if it's over one. */
  move(header: Header | null, x: number, y: number, now: number): void {
    const from = this.pointer,
      moved = !from || from.x !== x || from.y !== y;
    this.pointer = { x, y };
    if (this.pinned) return;
    if (this.card?.rect.contains(x, y)) {
      this.aim = null;
      // Hovering a port selects it.
      const forward = portAt(this.card, x, y);
      if (forward) this.selected = forward;
      return;
    }
    if (!header) {
      // Heading for the card from its header, the card stays a moment.
      const card = this.card;
      if (card && this.target) {
        if (!moved && this.aim) return;
        if (!this.aim && from && this.target.rect.contains(from.x, from.y))
          this.aim = { x: from.x, y: from.y, at: now };
        if (this.aim && menuAim.aimed(card.rect, this.aim, x, y)) {
          this.aim.at = now;
          return;
        }
      }
      return this.clear();
    }
    this.aim = null;
    if (header.machine !== this.target?.machine || header.rect.y !== this.target.rect.y) {
      this.clear();
      this.pointer = { x, y };
      this.since = now;
    }
    this.target = header;
  }
  /** The pointer rested short of the card: the card goes. */
  expire(now: number): boolean {
    if (!this.aim || this.pinned || now - this.aim.at < menuAim.aim_ms) return false;
    this.clear();
    return true;
  }
  update(
    connection: details.Connection | null,
    cols: number,
    rows: number,
    now: number,
    ports: Port[] | null = null,
    can_open = true,
  ): Card | null {
    if (!this.target || !connection || connection.name !== this.target.machine || cols < 32 || rows < 12) {
      this.clear();
      return null;
    }
    if (now - this.since < 1000) return null;
    if (!ports && this.pinned) this.release();
    const width = Math.min(76, cols - 2);
    const lines =
      this.card && this.card.rect.w === width && now - this.updated < 1000
        ? this.card.lines
        : details.lines(connection, width - 4, now);
    if (lines !== this.card?.lines) this.updated = now;
    // Rows for ports, kept while the card is open; more scroll. A first
    // port, or the last one stopped, changes what the section shows.
    // Its box is set as it opens and stays: what comes later takes room from
    // the details above the ports, whose lines are cut short instead.
    const count = ports?.length ?? 0;
    if (!this.size || this.size.cols !== cols || this.size.rows !== rows) {
      const wanted = Math.min(port_rows, count),
        section = ports ? Math.max(1, wanted) + ports_chrome : 0,
        h = Math.min(rows - 2, lines.length + 2 + section),
        room = Math.min(wanted, maxPortRoom(h));
      this.size = { cols, rows, room, h };
    } else if (count > this.size.room && this.size.room < port_rows) {
      this.size = { ...this.size, room: Math.min(count, maxPortRoom(this.size.h)) };
    }
    const size = this.size;
    if (!ports?.some(p => p.forward === this.selected)) {
      if (this.adding) this.selected = null;
      else if (this.pinned && ports?.length) this.selected = ports[0].forward;
      else if (this.pinned) this.release();
      else this.selected = null;
    }
    const list = ports ?? [];
    const index = list.findIndex(p => p.forward === this.selected);
    if (index >= 0 && index < this.offset) this.offset = index;
    else if (index >= this.offset + size.room) this.offset = index - size.room + 1;
    this.offset = Math.max(0, Math.min(this.offset, list.length - size.room));
    const rect = new Rect(
      Math.max(1, Math.min(this.target.rect.x + this.target.rect.w, cols - width - 1)),
      Math.max(1, Math.min(this.target.rect.y, rows - size.h - 1)),
      width,
      size.h,
    );
    return (this.card = {
      rect,
      lines,
      ports: ports && {
        list,
        room: size.room,
        pinned: this.pinned,
        selected: this.selected,
        offset: this.offset,
        notice: this.notice,
        adding: this.adding,
        pointer: this.pointer,
        can_open,
      },
    });
  }
}

function at(w: text.Writer, x: number, y: number, style: string, value: string, width: number): void {
  if (width <= 0) return;
  w.write(w.cup(y + 1, x + 1) + style);
  text.writeEllipsis(w, value, width);
}
function status(forward: Forward): { label: string; color: palette.Token } {
  switch (forward.failure) {
    case "refused":
      return { label: "nothing listening", color: "warm" };
    case "prohibited":
      return { label: "forwarding refused", color: "hot" };
    case "unreachable":
      return { label: "unreachable", color: "hot" };
    case null:
      return forward.open ? { label: `${forward.open} open`, color: "accent" } : { label: "idle", color: "muted" };
  }
}

/** Draws `card` inside rounded popover chrome and returns the cursor position inside an active input, or null. */
export function draw(w: text.Writer, card: Card): { x: number; y: number } | null {
  const { rect, lines, ports } = card;
  const style = new palette.Style({ fg: "text", bg: "surface" }).sgr();
  const inner = Math.max(0, rect.w - 2);
  for (let y = 0; y < rect.h; y++) {
    w.write(w.cup(rect.y + y + 1, rect.x + 1) + rule_style);
    if (y === 0 || y === rect.h - 1) {
      w.write(y === 0 ? "╭" : "╰");
      w.write("─".repeat(inner));
      w.write(y === 0 ? "╮" : "╯");
    } else {
      w.write("│" + style);
      w.splat(" ", inner);
      w.write(rule_style + "│");
    }
  }
  // The measurements take what the ports leave.
  const room = (ports ? portsTop(rect, ports) : rect.y + rect.h - 1) - rect.y - 1;
  lines.slice(0, Math.max(0, room)).forEach((line, i) => {
    w.write(w.cup(rect.y + i + 2, rect.x + 3));
    w.write(new palette.Style({ fg: line.color ?? "text", bg: "surface", bold: line.heading ?? false }).sgr());
    text.writeEllipsis(w, line.text, rect.w - 4);
    w.write(details.heat(line, rect.x + 2 + w.column, rect.y + i + 1, rect.w - 4));
  });
  const cursor = ports ? drawPorts(w, rect, ports) : null;
  if (cursor) w.write(`\x1b[0m${w.cup(cursor.y + 1, cursor.x + 1)}\x1b[?25h`);
  else w.write("\x1b[0m\x1b[?25l");
  return cursor;
}

function drawPortInput(
  w: text.Writer,
  x: number,
  y: number,
  value: string,
  placeholder: string,
  focused: boolean,
  selected: boolean,
): void {
  const bracket = focused ? field_focus : field_idle;
  w.write(w.cup(y + 1, x + 1) + bracket + "[" + field_bg);
  w.splat(" ", input_inner);
  w.write(bracket + "]");
  w.write(w.cup(y + 1, x + 2));
  if (!value.length) {
    w.write(field_muted);
    text.writeEllipsis(w, placeholder, input_inner);
    return;
  }
  w.write(selected && focused ? palette.selection : focused ? field_strong : field_bg);
  text.writeEllipsis(w, value, input_inner);
}

function addStatus(adding: AddPort): { text: string; style: string } | null {
  const remote = adding.remotePort();
  if (adding.remote.length > 0 && remote === null) return { text: "1–65535", style: bar_warm };
  const s = adding.currentSuggestion();
  if (adding.editing && s?.state === "conflict" && s.exists) return { text: "already forwarded", style: bar_hot };
  if (adding.custom) {
    const local = adding.localPort();
    if (local === null) return { text: "1–65535", style: bar_warm };
    if (s?.state === "conflict") return { text: "in use", style: bar_hot };
    if (s?.state === "existing") return { text: "already forwarded", style: bar_faint };
    if (s?.exists && s.existing_local !== null && s.existing_local !== local)
      return { text: `replaces :${s.existing_local}`, style: bar_warm };
    return null;
  }
  if (!s) return null;
  if (s.state === "busy") return { text: `(${remote} in use)`, style: bar_warm };
  if (s.state === "existing") return { text: "already forwarded", style: bar_faint };
  return null;
}

function drawAddBar(w: text.Writer, rect: Rect, ports: Ports, adding: AddPort): { x: number; y: number } {
  const x = rect.x + 2,
    width = rect.w - 4,
    layout = addLayout(rect, adding),
    y = layout.y,
    faint = new palette.Style({ fg: "faint", bg: "surface" }).sgr(),
    hot = new palette.Style({ fg: "hot", bg: "surface" }).sgr(),
    muted = new palette.Style({ fg: "muted", bg: "surface" }).sgr();

  w.write(w.cup(y + 1, rect.x + 2) + bar);
  w.splat(" ", Math.max(0, rect.w - 2));

  if (layout.label_x !== null) at(w, layout.label_x, y, bar_faint, "Port", 4);
  drawPortInput(w, layout.remote_x, y, adding.remote, "port", adding.focus === "remote", adding.remote_selected);

  const ptr = ports.pointer;
  const local_hovered =
    ptr !== null && ptr.y === y && ptr.x >= layout.local_hit_x && ptr.x < layout.local_hit_x + layout.local_hit_w;

  if (adding.local_open && layout.local_box_x !== null) {
    const tri_color: palette.Token = adding.focus === "local" || local_hovered ? "accent" : "muted";
    w.write(w.cup(y + 1, layout.local_prefix_x + 1) + barStyle(tri_color, local_hovered, true) + "▾ ");
    w.write(barStyle(local_hovered ? "text" : "muted", local_hovered) + layout.local_prefix_label.slice(2));
    const fallback = adding.currentSuggestion()?.local ?? adding.remotePort();
    drawPortInput(
      w,
      layout.local_box_x,
      y,
      adding.local,
      fallback !== null ? String(fallback) : "auto",
      adding.focus === "local",
      adding.local_selected,
    );
  } else {
    const suggestion = adding.currentSuggestion();
    const preview = adding.previewLocal();
    const busy = suggestion?.state === "busy";
    const tri_color: palette.Token = busy ? "warm" : preview !== null || local_hovered ? "accent" : "faint";
    const host = layout.local_prefix_label.slice(2, layout.local_prefix_label.lastIndexOf(":") + 1);
    const port_str = preview !== null ? String(preview) : "…";
    const host_color: palette.Token = local_hovered ? "text" : preview === null ? "faint" : "muted";
    const port_color: palette.Token = preview === null ? "faint" : busy ? "warm" : "strong";
    w.write(w.cup(y + 1, layout.local_prefix_x + 1) + barStyle(tri_color, local_hovered, true) + "▸ ");
    w.write(barStyle(host_color, local_hovered) + host);
    w.write(barStyle(port_color, local_hovered, preview !== null) + port_str);
  }

  const note = addStatus(adding);
  if (note && layout.status_w >= 4) at(w, layout.status_x, y, note.style, note.text, layout.status_w);

  if (layout.submit) {
    const ready = adding.canSubmit();
    const submit_hovered =
      ready &&
      ptr !== null &&
      ptr.y === y &&
      ptr.x >= layout.submit.x - 1 &&
      ptr.x <= layout.submit.x + layout.submit.width;
    at(
      w,
      layout.submit.x,
      y,
      ready ? barStyle(submit_hovered ? "accent" : "strong", submit_hovered, true) : bar_off,
      "↵",
      1,
    );
    at(
      w,
      layout.submit.x + 1,
      y,
      ready ? barStyle(submit_hovered ? "text" : "muted", submit_hovered) : bar_off,
      ` ${layout.submit.label}`,
      text.displayWidth(layout.submit.label) + 1,
    );
  }

  if (adding.error) at(w, x, y + 1, hot, adding.error, width);
  else if (adding.submitting) at(w, x, y + 1, muted, adding.editing ? "Saving…" : "Forwarding…", width);
  else {
    const verb = adding.editing ? "save" : "forward";
    const hint =
      adding.focus === "remote" ? `↵ ${verb}   tab edit local   esc cancel` : `↵ ${verb}   tab remote   esc cancel`;
    at(w, x, y + 1, faint, hint, width);
  }

  if (adding.focus === "local" && layout.local_box_x !== null)
    return { x: layout.local_box_x + 1 + Math.min(input_inner - 1, adding.local_caret), y };
  return { x: layout.remote_x + 1 + Math.min(input_inner - 1, adding.remote_caret), y };
}

function drawStatusUnderline(w: text.Writer, rect: Rect, y: number): void {
  if (y <= rect.y || y >= rect.y + rect.h - 1) return;
  w.write(w.cup(y + 1, rect.x + 2) + status_underline);
  w.splat(" ", Math.max(0, rect.w - 2));
  w.write("\x1b[24;59m");
}

function drawPorts(w: text.Writer, rect: Rect, ports: Ports): { x: number; y: number } | null {
  const x = rect.x + 2,
    width = rect.w - 4,
    top = portsTop(rect, ports),
    rule = top + 1,
    heading = top + 2,
    first = heading + 2,
    plain = new palette.Style({ fg: "text", bg: "surface" }).sgr(),
    faint = new palette.Style({ fg: "faint", bg: "surface" }).sgr(),
    muted = new palette.Style({ fg: "muted", bg: "surface" }).sgr();

  // Quiet boundary joining the card's border between measurements and port forwarding.
  if (rule > rect.y && rule < rect.y + rect.h - 1)
    w.write(w.cup(rule + 1, rect.x + 1) + rule_style + "├" + "─".repeat(Math.max(0, rect.w - 2)) + "┤");

  const add = addButtonSpan(rect, ports);
  const title_width = add ? Math.max(0, add.x - x - 1) : width;
  at(
    w,
    x,
    heading,
    new palette.Style({ fg: "strong", bg: "surface", bold: true }).sgr(),
    "Forwarded ports",
    title_width,
  );
  if (add) {
    const hovered =
      ports.pointer !== null &&
      ports.pointer.y === add.y &&
      ports.pointer.x >= add.x &&
      ports.pointer.x < add.x + add.width;
    if (add.key) w.write(w.cup(add.y + 1, add.x + 1) + palette.keycap + add.key);
    w.write(w.cup(add.y + 1, add.button_x + 1) + (hovered ? cta_hover : palette.call_to_action) + add.label);
  }

  // Existing port rows (kept visible above the add bar too).
  if (ports.list.length) {
    // Columns: selection chevron, the machine's port, what serves it, where it is here, and how it's doing.
    const here_width = Math.min(18, Math.max(0, width - 10)),
      state_width = Math.min(17, Math.max(0, width - 9 - here_width - 1)),
      name_width = Math.max(0, width - 9 - here_width - state_width - 2);
    ports.list.slice(ports.offset, ports.offset + ports.room).forEach((port, i) => {
      const y = first + i,
        chosen = ports.adding ? ports.adding.editing === port.forward : port.forward === ports.selected,
        { label, color } = status(port.forward),
        text_style = chosen ? row : plain,
        dim = chosen ? row_faint : muted;
      if (chosen) {
        w.write(w.cup(y + 1, rect.x + 2) + row);
        w.splat(" ", rect.w - 2);
        at(w, x, y, row_chevron, "›", 1);
      }
      at(w, x + 2, y, text_style, String(port.forward.port).padStart(5), 5);
      at(w, x + 9, y, dim, port.name, name_width);
      at(w, x + 9 + name_width + 1, y, text_style, `→ localhost:${port.forward.local}`, here_width);
      const state = new palette.Style({ fg: color, bg: chosen ? "selected" : "surface" }).sgr();
      at(w, x + width - Math.min(state_width, text.displayWidth(label)), y, state, label, state_width);
    });
  } else if (ports.adding) {
    at(w, x, first, muted, "Forward a remote port to localhost on this computer", width);
  }

  const y = barY(rect);
  if (ports.adding) {
    drawStatusUnderline(w, rect, y - 1);
    return drawAddBar(w, rect, ports, ports.adding);
  }

  const can_open = ports.can_open !== false;
  if (!ports.list.length) {
    at(
      w,
      x,
      first,
      muted,
      can_open
        ? "Open a localhost link from this machine, or forward a port"
        : "Forward a remote port to localhost on this computer",
      width,
    );
    drawStatusUnderline(w, rect, y);
    at(w, x, y + 1, faint, "f forward port", width);
    return null;
  }
  if (!ports.pinned) {
    drawStatusUnderline(w, rect, y);
    at(w, x, y + 1, faint, "↑↓ or click to select · f forward", width);
    return null;
  }
  drawStatusUnderline(w, rect, y - 1);
  w.write(w.cup(y + 1, rect.x + 2) + bar);
  w.splat(" ", Math.max(0, rect.w - 2));
  const chosen = selectedPort(ports),
    has_pane = chosen?.pane != null,
    spans = buttonSpans(rect, can_open, has_pane),
    left = spans.length ? spans.at(-1)!.x - 2 - x : width;
  if (ports.notice) {
    at(w, x, y, bar, ports.notice, left);
  } else if (chosen) {
    const head = can_open ? chosen.forward.url : `localhost:${chosen.forward.local}`;
    at(w, x, y, bar, head, left);
    if (chosen.place) {
      const used = text.displayWidth(head);
      at(w, x + used, y, bar_faint, ` · ${chosen.place}`, Math.max(0, left - used));
    }
  }
  for (const b of spans) {
    const off = ports.selected === null;
    at(w, b.x, y, off ? bar_off : bar_key, b.key, 1);
    at(w, b.x + 2, y, off ? bar_off : bar_faint, b.label, text.displayWidth(b.label));
  }
  const hint = can_open
    ? has_pane
      ? "↑↓ select  ↵ edit  o open  g pane  x stop  f forward  esc close"
      : "↑↓ select   ↵ edit   o open   x stop   f forward   esc close"
    : has_pane
      ? "↑↓ select   ↵ edit   g pane   x stop   f forward   esc close"
      : "↑↓ select   ↵ edit   x stop   f forward   esc close";
  at(w, x, y + 1, faint, hint, width);
  return null;
}
