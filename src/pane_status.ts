//! Companion program status on a pane without an agent provider, owned by its PID.
import path from "node:path";
import { firstLine } from "./agents";
import { boundLabel, max_label } from "./layout";
import { processJob } from "./os";

export const states = ["idle", "working", "blocked"] as const;
export type State = (typeof states)[number];
export const attentions = ["none", "finished", "needs_input"] as const;
export type Attention = (typeof attentions)[number];

export interface Status {
  owner: number;
  parent: number;
  state: State;
  attention: Attention;
  text: string;
  name: string;
  /** When this status last changed, in µs. */
  changed_at: number;
  unread: boolean;
}

/** What a snapshot carries for a pane's companion status. */
export interface View {
  state: State;
  attention: Attention;
  text: string;
  name: string;
  changed_at: number;
  unread: boolean;
}

export function parseState(value: unknown): State | null {
  return states.find(s => s === value) ?? null;
}

export function parseAttention(value: unknown): Attention | null {
  return attentions.find(a => a === value) ?? null;
}

/** Fills omitted state or attention from the other, defaulting to quiet idle. */
export function resolve(state: State | null, attention: Attention | null): { state: State; attention: Attention } {
  if (state === null && attention === null) return { state: "idle", attention: "none" };
  if (state === null) return { state: attention === "needs_input" ? "blocked" : "idle", attention: attention! };
  if (attention === null) return { state, attention: state === "blocked" ? "needs_input" : "none" };
  return { state, attention };
}

export function cleanText(value: string): string {
  return firstLine(value.replace(/[\x80-\x9f]/g, " ")).text();
}

export function cleanName(value: string): string {
  return boundLabel(firstLine(value).text(), true, max_label);
}

export function create(
  owner: number,
  fields: { state: State; attention: Attention; text: string; name: string },
  now: number,
): Status {
  const job = owner > 1 ? processJob(owner) : null;
  if (!job) throw Error("InvalidOwner");
  return {
    owner,
    parent: job.ppid,
    state: fields.state,
    attention: fields.attention,
    text: fields.text,
    name: fields.name,
    changed_at: now,
    unread: fields.attention === "finished",
  };
}

export function alive(status: Pick<Status, "owner" | "parent">): boolean {
  return processJob(status.owner)?.ppid === status.parent;
}

export function view(status: Status | null): View | null {
  if (!status) return null;
  return {
    state: status.state,
    attention: status.attention,
    text: status.text,
    name: status.name,
    changed_at: status.changed_at,
    unread: status.unread,
  };
}

export function parseView(value: unknown): View | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>,
    changed = Number(raw.changed_at ?? 0);
  return {
    state: parseState(raw.state) ?? "idle",
    attention: parseAttention(raw.attention) ?? "none",
    text: typeof raw.text === "string" ? raw.text : "",
    name: typeof raw.name === "string" ? raw.name : "",
    changed_at: Number.isSafeInteger(changed) && changed >= 0 ? changed : 0,
    unread: raw.unread === true,
  };
}

export function restore(value: unknown): Status {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("UnexpectedToken");
  const raw = value as Record<string, unknown>,
    state = parseState(raw.state),
    attention = parseAttention(raw.attention);
  if (!state || !attention) throw Error("InvalidEnumTag");
  const owner = Number(raw.owner),
    parent = Number(raw.parent),
    changed = Number(raw.changed_at ?? 0);
  if (
    !Number.isInteger(owner) ||
    owner <= 1 ||
    owner > 0x7fffffff ||
    !Number.isInteger(parent) ||
    parent < 0 ||
    parent > 0x7fffffff ||
    !Number.isSafeInteger(changed) ||
    changed < 0
  )
    throw Error("Overflow");
  return {
    owner,
    parent,
    state,
    attention,
    text: typeof raw.text === "string" ? cleanText(raw.text) : "",
    name: typeof raw.name === "string" ? cleanName(raw.name) : "",
    changed_at: changed,
    unread: raw.unread === true,
  };
}

/** The sidebar title for a companion-status pane: explicit label, status name, tab title, program, or folder. */
export function title(
  pane: { id: number; label: string; command: string; cwd: string; status: View | null },
  tabTitle = "",
): string {
  return (
    pane.label ||
    pane.status?.name ||
    tabTitle ||
    pane.command ||
    (pane.cwd ? path.basename(pane.cwd) || pane.cwd : "") ||
    `pane ${pane.id}`
  );
}
