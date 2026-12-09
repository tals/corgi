import type { Surface, View } from "./pane/surface";
import * as text from "./text";
import * as style from "./instant_style";
import * as composer from "./instant_composer";

interface Draft {
  line: string;
  cursor: number;
}
interface Pending extends Draft {
  expires: number;
  credit: boolean;
  sequence: number;
}
interface LoggedInput {
  data: string;
  sequence: number;
  expires: number;
}
interface FrameBase {
  row: number;
  cols: number;
  rows: number;
  prefix: string;
  floor: number;
  limit: number;
  line: string;
  cursor: number;
  template: string;
}
interface ProvenPrompt {
  row: number;
  cols: number;
  rows: number;
  prefix: string;
  floor: number;
}

/** Learn plain terminal echo before showing it. */
export class Echo {
  private view: View | null = null;
  private base: Draft | null = null;
  private pending: Pending[] = [];
  private log: LoggedInput[] = [];
  private confirmed_seq = 0;
  private reset_at = 0;
  private reset_size = "";
  private probe: FrameBase | null = null;
  private prompt: ProvenPrompt | null = null;
  private proven_prefix: string | null = null;
  private submitted: { sequence: number; expires: number; continued: boolean } | null = null;
  private floor = 0;
  private limit = 0;
  private template = "";
  private prefix = "";
  private trusted = false;
  private blocked = true;
  private output: Surface | null = null;
  private region = "";
  private acknowledged = 0;
  private dim = false;

  constructor(private readonly budget: () => number) {}

  shade(on: boolean): void {
    if (this.dim === on) return;
    this.dim = on;
    this.refresh();
  }

  /** External reset (resize, cancel, reconnect, provider switch). */
  reset(atSequence = 0): void {
    this.drop();
    this.log = [];
    this.probe = null;
    this.prompt = null;
    if (atSequence === 0) this.proven_prefix = null;
    this.reset_at = atSequence;
    this.reset_size = this.view ? `${this.view.surface.cols}x${this.view.surface.rows}` : "";
  }
  /** Internal reset after a mismatch or control key; retains the in-flight log for stream alignment. */
  private drop(): void {
    this.base = null;
    this.pending = [];
    this.submitted = null;
    this.trusted = false;
    this.blocked = true;
    this.output = null;
  }
  receive(view: View, now: number, acknowledged = 0, delivered = 0, receiptsActive = false): void {
    this.surface(now);
    const progress = acknowledged > this.acknowledged;
    this.acknowledged = acknowledged;
    if (this.submitted && acknowledged >= this.submitted.sequence) this.drop();
    const previous = this.view;
    this.view = view;
    const cursor = view.surface.cursor;
    if (cursor) {
      const region = `${view.stamp.identity}:${view.surface.cols}:${view.surface.rows}:${cursor.y}`;
      if (region !== this.region) {
        this.region = region;
        this.drop();
        this.probe = null;
        if (
          this.prompt &&
          (this.prompt.row !== cursor.y ||
            this.prompt.cols !== view.surface.cols ||
            this.prompt.rows !== view.surface.rows)
        )
          this.prompt = null;
      }
    }
    if (view.stamp.offset !== null || !cursor || view.modes.mouse_event !== "none" || view.surface.images?.length) {
      this.drop();
      this.probe = null;
      return;
    }
    const identityChanged = previous !== null && previous.stamp.identity !== view.stamp.identity;
    if (identityChanged) {
      this.reset();
      this.confirmed_seq = 0;
    } else if (
      previous &&
      (previous.surface.cols !== view.surface.cols ||
        previous.surface.rows !== view.surface.rows ||
        previous.surface.cursor?.y !== cursor.y ||
        // Output after a Return can leave a fresh prompt on the same row.
        (this.submitted && view.surface.lines.some((row, y) => y !== cursor.y && row !== previous.surface.lines[y])))
    ) {
      this.drop();
      this.probe = null;
    }
    const line = Bun.stripANSI(view.surface.lines[cursor.y] ?? "");
    const changed =
      progress ||
      !previous ||
      previous.stamp.identity !== view.stamp.identity ||
      previous.stamp.revision !== view.stamp.revision;
    if (this.base) {
      const candidates = [this.base, ...this.pending];
      const minimum = this.pending.findLastIndex(p => p.sequence <= acknowledged) + 1;
      const matches = candidates.flatMap((draft, i) => {
        const end = Math.min(this.limit, Math.max(text.displayWidth(this.base!.line), text.displayWidth(draft.line)));
        const expected = projectLine(this.template, this.floor, end, draft.line.slice(this.prefix.length));
        return i >= minimum &&
          draft.cursor === cursor.x &&
          expected !== null &&
          Bun.stripANSI(expected).trimEnd() === line.trimEnd()
          ? [i]
          : [];
      });
      if (!matches.length) {
        this.drop();
      } else if (matches[0] > 0) {
        const confirmed = this.pending.splice(0, matches[0]);
        const latest = confirmed.at(-1)!;
        this.base = latest;
        this.template = view.surface.lines[cursor.y];
        this.confirmed_seq = Math.max(this.confirmed_seq, latest.sequence);
        this.log = this.log.filter(e => e.sequence > this.confirmed_seq);
        this.trusted ||= confirmed.some(draft => draft.credit);
      }
      if (matches.length > 1) {
        this.refresh();
        return;
      }
    }
    if (!this.base && changed) {
      this.tryRecover(view, cursor, line, now, acknowledged, delivered, receiptsActive);
    }
    this.refresh();
  }
  input(data: string, now: number, sequence = 0): void {
    this.surface(now);
    if (/^[\x20-\x7e]{2,}$/.test(data)) {
      for (const character of data) this.input(character, now, sequence);
      return;
    }
    const expires = now + this.budget();
    if (data === "\r" || data === "\n") this.proven_prefix = null;
    if (this.log.length < 128) this.log.push({ data, sequence, expires });
    if (this.submitted) {
      this.submitted.sequence = sequence;
      this.submitted.continued = true;
      this.output = null;
      return;
    }
    if (this.blocked || !this.base || !this.view) return;
    this.applyInput(data, sequence, expires);
    this.refresh();
  }
  surface(now: number): Surface | null {
    if ((this.pending.length && now >= this.pending[0].expires) || (this.submitted && now >= this.submitted.expires))
      this.drop();
    return this.output;
  }
  private applyInput(data: string, sequence: number, expires: number): boolean {
    if (!this.base) return false;
    if ((data === "\r" || data === "\n") && (this.output || this.trusted)) {
      this.submitted = { sequence, expires, continued: false };
      return true;
    }
    if (data === "\r" || data === "\n") {
      this.drop();
      return false;
    }
    const previous = this.pending.at(-1) ?? this.base;
    const before = previous.cursor - this.floor;
    const edited = composer.edit({ text: previous.line.slice(this.prefix.length), cursor: before }, data, false);
    const atPrompt =
      this.prompt !== null &&
      this.view?.surface.cursor?.y === this.prompt.row &&
      this.floor === this.prompt.floor &&
      this.prefix === this.prompt.prefix;
    if (!edited || (!atPrompt && crosses(composer.operation(data, false), before, edited.cursor))) {
      if (this.view?.surface.cursor) {
        const cur = this.view.surface.cursor;
        const line = Bun.stripANSI(this.view.surface.lines[cur.y] ?? "");
        this.probe = this.buildFrameBase(this.view, cur, line);
      }
      this.drop();
      return false;
    }
    const line = this.prefix + edited.text,
      cursor = this.floor + edited.cursor;
    if (text.displayWidth(line) >= this.limit || this.pending.length >= 128) {
      this.drop();
      return false;
    }
    if (line === previous.line && cursor === previous.cursor) return true;
    this.pending.push({ line, cursor, expires, credit: /^[\x21-\x7e]$/.test(data), sequence });
    return true;
  }
  private tryRecover(
    view: View,
    cursor: { x: number; y: number },
    line: string,
    now: number,
    acknowledged: number,
    delivered: number,
    receiptsActive: boolean,
  ): void {
    // Gate pre-reset frames after a resize or external reset.
    if (this.reset_at > 0 && receiptsActive) {
      const size = `${view.surface.cols}x${view.surface.rows}`;
      const sizeChanged = this.reset_size !== "" && size !== this.reset_size;
      const postReset =
        delivered > this.reset_at ||
        (delivered >= this.reset_at && sizeChanged) ||
        (acknowledged >= this.reset_at && (!this.log.length || acknowledged >= this.log.at(-1)!.sequence));
      if (!postReset) return;
      this.reset_at = 0;
    }
    const inFlight = this.log.filter(e => e.sequence > this.confirmed_seq && now < e.expires);
    // Observe Ctrl+U / Ctrl+A landing at the prompt boundary on the current row.
    this.observePromptBoundary(view, cursor, line, inFlight, delivered, receiptsActive);
    const frame = this.buildFrameBase(view, cursor, line);
    const allSettled = inFlight.length === 0 || (receiptsActive && acknowledged >= inFlight.at(-1)!.sequence);
    if (allSettled) {
      if (inFlight.length) {
        this.confirmed_seq = Math.max(this.confirmed_seq, inFlight.at(-1)!.sequence);
        this.log = this.log.filter(e => e.sequence > this.confirmed_seq);
      }
      this.probe = frame;
      if (frame) this.seedFrom(frame, false);
      return;
    }
    // Inputs are still in flight: align a visible printable-echo transition from
    // the previous frame on this row so burst typing recovers without guessing.
    if (
      this.probe &&
      this.probe.row === cursor.y &&
      this.probe.cols === view.surface.cols &&
      this.probe.rows === view.surface.rows
    ) {
      const aligned = this.alignEcho(this.probe, inFlight, line, cursor.x, delivered, receiptsActive);
      if (aligned) {
        this.prefix = this.probe.prefix;
        this.floor = this.probe.floor;
        this.limit = this.probe.limit;
        this.template = view.surface.lines[cursor.y];
        this.base = { line: aligned.line, cursor: aligned.cursor };
        this.pending = [];
        this.submitted = null;
        this.trusted = true;
        this.blocked = false;
        this.probe = null;
        this.confirmed_seq = Math.max(this.confirmed_seq, inFlight[aligned.index].sequence);
        const suffix = inFlight.slice(aligned.index + 1);
        this.log = suffix.slice();
        if (!this.replaySuffix(suffix)) this.probe = frame;
        return;
      }
    }
    if (frame) this.probe = frame;
  }
  private replaySuffix(suffix: LoggedInput[]): boolean {
    for (const entry of suffix) {
      if (this.submitted) {
        this.submitted.sequence = entry.sequence;
        this.submitted.continued = true;
        this.output = null;
      } else if (!this.applyInput(entry.data, entry.sequence, entry.expires)) {
        return false;
      }
    }
    return true;
  }
  private observePromptBoundary(
    view: View,
    cursor: { x: number; y: number },
    line: string,
    inFlight: LoggedInput[],
    delivered: number,
    receiptsActive: boolean,
  ): void {
    if (
      !this.probe ||
      this.probe.row !== cursor.y ||
      this.probe.cols !== view.surface.cols ||
      this.probe.rows !== view.surface.rows ||
      cursor.x >= this.probe.cursor
    )
      return;
    const prefix = text.clipped(line, cursor.x);
    if (text.displayWidth(prefix) !== cursor.x) return;
    const tail = line.slice(prefix.length);
    const limit = receiptsActive ? delivered + 1 : Number.MAX_SAFE_INTEGER;
    const hasKill = inFlight.some(e => e.sequence <= limit && e.data === "\x15");
    const hasHome = inFlight.some(e => e.sequence <= limit && e.data === "\x01");
    if (
      (hasKill && !tail.trim() && this.probe.line.startsWith(prefix)) ||
      (hasHome && line.trimEnd() === this.probe.line.trimEnd())
    ) {
      this.prompt = {
        row: cursor.y,
        cols: view.surface.cols,
        rows: view.surface.rows,
        prefix,
        floor: cursor.x,
      };
      this.proven_prefix = prefix;
    }
  }
  private buildFrameBase(view: View, cursor: { x: number; y: number }, line: string): FrameBase | null {
    const raw = view.surface.lines[cursor.y];
    const cols = view.surface.cols,
      rows = view.surface.rows;
    if (
      !this.prompt &&
      this.proven_prefix !== null &&
      line.startsWith(this.proven_prefix) &&
      cursor.x >= text.displayWidth(this.proven_prefix)
    ) {
      this.prompt = {
        row: cursor.y,
        cols,
        rows,
        prefix: this.proven_prefix,
        floor: text.displayWidth(this.proven_prefix),
      };
    }
    if (
      this.prompt &&
      this.prompt.row === cursor.y &&
      this.prompt.cols === cols &&
      this.prompt.rows === rows &&
      line.startsWith(this.prompt.prefix) &&
      cursor.x >= this.prompt.floor
    ) {
      const rest = line.slice(this.prompt.prefix.length).trimEnd();
      const needed = Math.max(rest.length, cursor.x - this.prompt.floor);
      if (/^[\x20-\x7e]*$/.test(rest) && this.prompt.floor + needed < cols - 1) {
        return {
          row: cursor.y,
          cols,
          rows,
          prefix: this.prompt.prefix,
          floor: this.prompt.floor,
          limit: cols - 1,
          line: this.prompt.prefix + (needed > rest.length ? rest.padEnd(needed, " ") : rest),
          cursor: cursor.x,
          template: raw,
        };
      }
    }
    const prefix = text.clipped(line, cursor.x),
      tail = line.slice(prefix.length);
    if (text.displayWidth(prefix) !== cursor.x) return null;
    if (!tail.trim()) {
      const limit = cols - 1;
      if (limit <= cursor.x) return null;
      return {
        row: cursor.y,
        cols,
        rows,
        prefix,
        floor: cursor.x,
        limit,
        line: prefix,
        cursor: cursor.x,
        template: raw,
      };
    }
    if (tail[0] === " ") {
      const limit = cursor.x + /^ */.exec(tail)![0].length;
      if (limit <= cursor.x) return null;
      return {
        row: cursor.y,
        cols,
        rows,
        prefix,
        floor: cursor.x,
        limit,
        line: prefix,
        cursor: cursor.x,
        template: raw,
      };
    }
    // Non-space right at the caret can be editable mid-line text (e.g. after Ctrl+A).
    const trimmedTail = tail.trimEnd();
    if (
      !/^[\x20-\x7e]+$/.test(trimmedTail) ||
      cursor.x + trimmedTail.length >= cols - 1 ||
      hasStyleChangeAfter(raw, cursor.x)
    )
      return null;
    return {
      row: cursor.y,
      cols,
      rows,
      prefix,
      floor: cursor.x,
      limit: cols - 1,
      line: prefix + trimmedTail,
      cursor: cursor.x,
      template: raw,
    };
  }
  private seedFrom(frame: FrameBase, trusted: boolean): void {
    this.prefix = frame.prefix;
    this.floor = frame.floor;
    this.limit = frame.limit;
    this.template = frame.template;
    this.base = { line: frame.line, cursor: frame.cursor };
    this.pending = [];
    this.submitted = null;
    this.trusted = trusted;
    this.blocked = false;
  }
  private alignEcho(
    probe: FrameBase,
    inFlight: LoggedInput[],
    targetLine: string,
    targetCursor: number,
    delivered: number,
    receiptsActive: boolean,
  ): { index: number; line: string; cursor: number } | null {
    const atPrompt =
      this.prompt !== null &&
      this.prompt.row === probe.row &&
      this.prompt.floor === probe.floor &&
      this.prompt.prefix === probe.prefix;
    const maxDelivered = receiptsActive ? delivered : Number.MAX_SAFE_INTEGER;
    const targetTrimmed = targetLine.trimEnd();
    const find = (limitSeq: number) => {
      const hits = new Map<number, { line: string; cursor: number }>();
      for (let i = 0; i < inFlight.length; i++) {
        if (inFlight[i].sequence > limitSeq) break;
        let textVal = probe.line.slice(probe.prefix.length);
        let cur = probe.cursor - probe.floor;
        let credited = false;
        for (let k = i; k < inFlight.length; k++) {
          if (inFlight[k].sequence > limitSeq) break;
          const data = inFlight[k].data;
          if (data === "\r" || data === "\n") break;
          const edited = composer.edit({ text: textVal, cursor: cur }, data, false);
          if (!edited || (!atPrompt && crosses(composer.operation(data, false), cur, edited.cursor))) break;
          const nextLine = probe.prefix + edited.text;
          const nextCursor = probe.floor + edited.cursor;
          if (text.displayWidth(nextLine) >= probe.limit) break;
          if (/^[\x21-\x7e]$/.test(data)) credited = true;
          textVal = edited.text;
          cur = edited.cursor;
          if (credited && nextCursor === targetCursor && targetTrimmed !== probe.line.trimEnd()) {
            const end = Math.min(probe.limit, Math.max(text.displayWidth(probe.line), text.displayWidth(nextLine)));
            const expected = projectLine(probe.template, probe.floor, end, nextLine.slice(probe.prefix.length));
            if (expected !== null && Bun.stripANSI(expected).trimEnd() === targetTrimmed) {
              const existing = hits.get(k);
              if (!existing) hits.set(k, { line: nextLine, cursor: nextCursor });
              else if (existing.line !== nextLine || existing.cursor !== nextCursor) return null;
            }
          }
        }
      }
      if (hits.size !== 1) return null;
      const [[index, match]] = hits.entries();
      return { index, ...match };
    };
    return find(maxDelivered) ?? (receiptsActive ? find(maxDelivered + 1) : null);
  }
  private refresh(): void {
    const draft = this.pending.at(-1);
    this.output = null;
    if (!this.trusted || this.submitted?.continued || !draft || !this.view?.surface.cursor) return;
    const surface = this.view.surface;
    const y = surface.cursor!.y;
    const plainPrefix = text.clipped(draft.line, this.floor);
    const visibleWidth = text.displayWidth(Bun.stripANSI(surface.lines[y]).trimEnd());
    const projected = projectLine(
      surface.lines[y],
      this.floor,
      Math.min(this.limit, Math.max(text.displayWidth(this.base!.line), text.displayWidth(draft.line), visibleWidth)),
      draft.line.slice(plainPrefix.length),
    );
    if (projected === null) return;
    const lines = surface.lines.slice();
    lines[y] = projected;
    this.output = { ...surface, lines, cursor: { x: draft.cursor, y } };
    if (this.dim) {
      const { start, end } = style.changed(this.base!.line, draft.line);
      this.output = style.dim(this.output, [
        { y, start: text.displayWidth(draft.line.slice(0, start)), end: text.displayWidth(draft.line.slice(0, end)) },
      ]);
    }
  }
}

const leftward = new Set<string>(["left", "backspace", "word_left", "word_backspace", "line_start", "line_backspace"]);
/** Whether an edit reaches the text before the learned line, which this
 * preview can't see: a prompt, or text there before learning began. */
function crosses(operation: string | undefined, before: number, after: number): boolean {
  if (!operation || !leftward.has(operation) || after > 0) return false;
  return before === 0 || (operation !== "left" && operation !== "backspace");
}

function hasStyleChangeAfter(line: string, column: number): boolean {
  let used = 0;
  let seen = false;
  for (const match of line.matchAll(/\x1b\[[0-9;]*m|[^\x1b]/gu)) {
    const token = match[0];
    if (token.startsWith("\x1b")) {
      if (used > column && token !== "\x1b[0m") return true;
    } else {
      used += text.displayWidth(token);
      if (used > column) seen = true;
    }
  }
  return !seen;
}

/** Replace only learned input cells, retaining the UI's per-cell renditions. */
function projectLine(line: string, start: number, end: number, replacement: string): string | null {
  let output = "",
    used = 0,
    offset = 0;
  for (const match of line.matchAll(/\x1b\[[0-9;]*m|[^\x1b]/gu)) {
    if (match.index !== offset) return null;
    const token = match[0];
    offset += token.length;
    if (token.startsWith("\x1b")) output += token;
    else {
      const width = text.displayWidth(token);
      if (used >= start && used < end) {
        if (width !== 1) return null;
        output += replacement[used - start] ?? " ";
      } else output += token;
      used += width;
    }
  }
  if (offset !== line.length) return null;
  while (used < end) {
    output += replacement[used - start] ?? " ";
    used++;
  }
  return output;
}
