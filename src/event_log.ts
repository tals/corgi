//! The daemon's rolling event log, shared by every workspace.
import type { Source } from "./observation";
import type { Owner, EventKind as RecoveryKind } from "./breadcrumbs";
import type { Level } from "./log";
import type { Provider } from "./providers";
import { spacedControls } from "./text_controls";
import * as search from "./search";

export const capacity = 10_000;
export interface Subject {
  kind: Owner["holder"] | "conversation";
  id: number;
  provider: Provider | null;
  name: string;
}
export interface Event {
  kind: RecoveryKind | "message.received" | "message.sent" | "agent.state" | "turn.finished";
  message: string;
  fields?: Record<string, string | number | boolean>;
}
export interface Entry extends Omit<Event, "kind"> {
  kind: Event["kind"] | "diagnostic";
  at: number;
  level: Level;
  scope: string;
  actors?: number[];
  subject: Subject | null;
  source: Source | "daemon";
}
export interface Page {
  oldest: number;
  next: number;
  end: number;
  entries: Entry[];
  found: number;
}

export function origin(entry: Entry): string {
  return entry.kind === "diagnostic" ? `${entry.level}(${entry.scope})` : entry.source;
}

export function timestamp(entry: Entry): string {
  return new Date(entry.at).toISOString().replace("T", " ");
}

/** The shareable report identifies subjects without their private titles. */
export function reference(subject: Subject): string {
  return [subject.provider, subject.kind, subject.id].filter(v => v !== null).join(" ");
}

export class Log {
  private entries: Entry[] = [];
  private next = 0;

  append(entry: Entry) {
    this.entries[this.next % capacity] = entry;
    this.next++;
  }
  private entry(id: number, names?: ReadonlyMap<number, string>): Entry {
    const entry = this.entries[id % capacity],
      subject = entry.subject;
    // The first prompt often arrives before the provider gives the conversation a title.
    if (subject && !subject.name && names) {
      const actor =
        subject.kind === "conversation" ? subject.id : entry.actors?.length === 1 ? entry.actors[0] : undefined;
      const name = actor === undefined ? undefined : names.get(actor);
      if (name) subject.name = spacedControls(name.slice(0, 256)).trim();
    }
    return entry;
  }
  /** `before` is an absolute ring position. `offset` scrolls by matching events. */
  page(
    before: number | null,
    limit: number,
    query = "",
    offset = 0,
    names?: ReadonlyMap<number, string>,
    activity_and_warnings = false,
  ): Page {
    const next = this.next,
      oldest = next - this.entries.length,
      anchor = Math.min(next, Math.max(oldest, before ?? next)),
      filter = query.trim();
    if (filter || activity_and_warnings) {
      const ids: number[] = [];
      let preceding = 0;
      for (let id = oldest; id < next; ++id) {
        const e = this.entries[id % capacity];
        if (activity_and_warnings && e.kind === "diagnostic" && e.level !== "warn" && e.level !== "error") continue;
        if (filter && !matches(filter, this.entry(id, names))) continue;
        ids.push(id);
        if (id < anchor) preceding++;
      }
      const length = Math.min(limit, ids.length),
        stop = Math.min(ids.length, Math.max(length, preceding + offset));
      return {
        oldest,
        next,
        found: ids.length,
        end: stop === ids.length ? next : stop > 0 ? ids[stop - 1] + 1 : oldest,
        entries: ids.slice(stop - length, stop).map(id => this.entry(id, names)),
      };
    }
    const length = Math.min(limit, this.entries.length),
      end = Math.max(oldest + length, Math.min(anchor + offset, next));
    return {
      oldest,
      next,
      end,
      found: this.entries.length,
      entries: Array.from({ length }, (_, i) => this.entry(end - length + i, names)),
    };
  }
}

function matches(query: string, e: Entry) {
  const who = e.subject ? `${reference(e.subject)} ${e.subject.name}` : "",
    detail = Object.entries(e.fields ?? {})
      .map(([k, v]) => `${k}=${v}`)
      .join(" ");
  return search.matches(
    query,
    `${timestamp(e)} ${e.level} ${e.scope} ${e.source} ${e.kind} ${who} ${e.actors?.join(" ") ?? ""} ${detail} ${e.message}`,
  );
}
