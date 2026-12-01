import type { Terminal } from "../../pane/terminal";
import { displayWidth } from "../../text";
import { ScreenWatcher, type Reading } from "../watcher";
import type { PaneView, PaneMemory, Known } from "../adapter";

const separator = /^─{8,}$/;
const spinner = /^[\u2800-\u28ff]\s+/;
const compacting = /^[\u2800-\u28ff]\s+Compacting conversation(?:…|\.\.\.)\s*\([^)]*esc to cancel\)$/;
function composerBox(rows: string[]) {
  const bottom = rows.findLastIndex(row => separator.test(row.trimEnd()));
  if (bottom < 2) return null;
  const top = rows.slice(0, bottom).findLastIndex(row => separator.test(row.trimEnd()));
  if (top < 0 || !/^>(?: |$)/.test(rows[top + 1])) return null;
  return {
    top,
    footer: rows
      .slice(bottom + 1)
      .join("\n")
      .toLowerCase(),
  };
}

/** The live braille spinner line directly above the composer, allowing a tip sub-line below it. */
function statusLine(rows: string[], top: number) {
  for (let i = top - 1, skipped = 0; i >= 0 && skipped < 3; i--, skipped++) {
    const line = rows[i].trim();
    if (!line || line.startsWith("└")) continue;
    return spinner.test(line) ? line : null;
  }
  return null;
}

function reading(_title: string, text: string): Reading | null {
  const rows = text.trimEnd().split("\n").slice(-18),
    tail = rows.join("\n").toLowerCase(),
    box = composerBox(rows),
    status = box ? statusLine(rows, box.top) : null;
  // Only the live spinner immediately above the composer reports compaction.
  if (box && status && compacting.test(status) && !box.footer.includes("? for shortcuts")) return "compacting";
  if (
    (!box || box.footer.includes("esc to cancel")) &&
    tail.includes("esc to cancel") &&
    /requesting permission for:|no, (?:cancel|deny)|yes, and always allow/.test(tail)
  )
    return "blocked";
  if (box) {
    if (/esc to interrupt|ctrl\+c to interrupt/.test(box.footer)) return "working";
    if (box.footer.includes("esc to cancel") && status) return "working";
    return box.footer.includes("? for shortcuts") && !box.footer.includes("esc to cancel") ? "idle" : null;
  }
  if (/esc to interrupt|ctrl\+c to interrupt/.test(tail)) return "working";
  return !tail.includes("esc to cancel") && tail.includes("? for shortcuts") ? "idle" : null;
}

/** Whether a working turn settled without a Stop hook: the screen has stayed
 * idle long enough, or briefly after an interrupt key. */
function interrupted(state: Reading | null, memory: PaneMemory, now: number) {
  if (state !== "idle") {
    memory.idle_since = 0;
    return false;
  }
  if (!memory.idle_since) memory.idle_since = now;
  if (
    memory.interrupt_key_at &&
    now - memory.interrupt_key_at <= 5000000 &&
    now - Math.max(memory.idle_since, memory.interrupt_key_at) >= 250000
  )
    return true;
  return now - memory.idle_since >= 1500000;
}

export class Watcher extends ScreenWatcher {
  constructor() {
    super(reading);
  }
  route(_hook: Parameters<ScreenWatcher["route"]>[0], from: number | null) {
    return from === null ? null : { pane: from, binds: false };
  }
  read(pane: PaneView, memory: PaneMemory, known: Known | null, now: number) {
    const seen = super.read(pane, memory, known, now);
    if (!known || known.state !== "working" || known.pending_stop) {
      memory.idle_since = 0;
      return seen;
    }
    const text = pane.text();
    if (memory.interrupt_key_at && now - memory.interrupt_key_at <= 5000000) {
      const tail = text.trimEnd().split("\n").slice(-8).join("\n");
      if (tail.includes("Interrupted · What should Antigravity CLI do instead?") && tail.includes("? for shortcuts")) {
        seen.interrupted = true;
        memory.idle_since = 0;
        memory.interrupt_key_at = 0;
        return seen;
      }
    }
    const state = reading(pane.title, text);
    if (known.authoritative && interrupted(state, memory, now)) {
      seen.interrupted = true;
      memory.idle_since = 0;
      memory.interrupt_key_at = 0;
      return seen;
    }
    if (!known.authoritative) memory.idle_since = 0;
    return seen;
  }
}
function holds(t: Terminal, text: string) {
  const { cursor, lines } = t.surface(0).surface;
  // Dialogs can leave the previous composer on screen while taking its input.
  if (!cursor || cursor.x !== 2 + displayWidth(text)) return false;
  const row = (y: number) => (lines[y] ?? "").replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").trimEnd();
  return (
    separator.test(row(cursor.y - 1)) && row(cursor.y) === ("> " + text).trimEnd() && separator.test(row(cursor.y + 1))
  );
}
export const rename = {
  command: (name: string) => "/rename " + name,
  empty: (t: Terminal) => holds(t, ""),
  holds,
};
