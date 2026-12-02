//! The daemon's rolling event log, shared by every workspace.
import type { Agent, State } from "./agents";
import type { Source } from "./observation";
import type { Owner } from "./breadcrumbs";
import type { Provider } from "./providers";
import { spacedControls } from "./text";
import * as clock from "./clock";
import * as search from "./search";

export const capacity = 10_000;
export interface Subject {
  kind: Owner["holder"] | "conversation";
  id: number;
  provider: Provider | null;
  name: string;
}
export interface Event {
  kind: "pane.opened" | "pane.closed" | "message.received" | "message.sent" | "agent.state" | "turn.finished";
  message: string;
  fields?: Record<string, string | number | boolean>;
}
export interface Entry extends Event {
  at: number;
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

export function timestamp(entry: Entry): string {
  return new Date(entry.at).toISOString().replace("T", " ");
}

/** The shareable report identifies subjects without their private titles. */
export function reference(subject: Subject): string {
  return [subject.provider, subject.kind, subject.id].filter(v => v !== null).join(" ");
}

export function state(value: State): Event {
  return {
    kind: "agent.state",
    message: value === "blocked" ? "needs input" : `detected as ${value}`,
    fields: { state: value },
  };
}

export class Log {
  private entries: Entry[] = [];
  private next = 0;

  append(event: Event, source: Entry["source"], subject: Subject | null = null) {
    this.entries[this.next % capacity] = { ...event, at: clock.milliTimestamp(), source, subject };
    this.next++;
  }
  pane(id: number, event: "opened" | "closed") {
    this.append({ kind: `pane.${event}`, message: event }, "daemon", { kind: "pane", id, provider: null, name: "" });
  }
  private entry(id: number, names?: ReadonlyMap<number, string>): Entry {
    const entry = this.entries[id % capacity],
      subject = entry.subject;
    // The first prompt often arrives before the provider gives the conversation a title.
    if (subject?.kind === "conversation" && !subject.name) {
      const name = names?.get(subject.id);
      if (name) subject.name = spacedControls(name).trim();
    }
    return entry;
  }
  /** `before` is an absolute ring position. `offset` scrolls by matching events. */
  page(before: number | null, limit: number, query = "", offset = 0, names?: ReadonlyMap<number, string>): Page {
    const next = this.next,
      oldest = next - this.entries.length,
      anchor = Math.min(next, Math.max(oldest, before ?? next));
    if (query.trim()) {
      const ids: number[] = [];
      let preceding = 0;
      for (let id = oldest; id < next; ++id) {
        const e = this.entry(id, names),
          who = e.subject ? `${reference(e.subject)} ${e.subject.name}` : "",
          detail = e.fields
            ? Object.entries(e.fields)
                .map(([key, value]) => `${key}=${value}`)
                .join(" ")
            : "";
        if (!search.matches(query, `${timestamp(e)} ${e.source} ${e.kind} ${detail} ${who} ${e.message}`)) continue;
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
        entries: ids.slice(stop - length, stop).map(id => this.entries[id % capacity]),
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

export const recent = new Log();
type EventOwner = Owner | { id: number };
export function record(owner: EventOwner, a: Agent, event: Event, source: Entry["source"]) {
  recent.append(event, source, {
    kind: "holder" in owner ? owner.holder : "conversation",
    id: owner.id,
    provider: a.provider,
    name: spacedControls(a.displayName()).trim(),
  });
}

/** Only accepted changes go in the log. A completed turn also goes idle, which needs one entry. */
export function observed(owner: EventOwner, a: Agent, previous: State, completed: bigint, source: Source) {
  if (a.observation.completed > completed) {
    const outcome = a.observation.outcome;
    record(
      owner,
      a,
      {
        kind: "turn.finished",
        message: outcome === "completed" ? "finished a turn" : `turn ${outcome}`,
        fields: { outcome },
      },
      source,
    );
    if (a.state === "idle") return;
  }
  if (a.state !== previous) record(owner, a, state(a.state), source);
}
