import { isAbsolute } from "node:path";
import type { Database } from "bun:sqlite";
import { Path, Text, toolActivity } from "../../agents";
import { max_actors, type Actor, type Attachment, type Registry } from "../../conversations";
import { identify } from "../../detection";
import { processArgs } from "../../os";
import type { Pane } from "../../runtime";
import { owns, type Hook } from "../common";
import * as modelNames from "./model_names";
import { directory } from "./config";
import { info } from "./info";
import { database, openReader, subagentRole, summaryColumns } from "./summaries";

type PendingLaunch = { call: string; name: string; role: string; at: number };
type PendingState = { queue: PendingLaunch[]; consumed: Set<string> };
type IndexRow = {
  parent_conversation_id: string;
  title: string;
  agent_name: string;
  raw_summary?: Uint8Array | null;
};
const pending = new WeakMap<Actor, PendingState>();
const launch_window_us = 15_000_000;
const max_consumed = 32;

function pendingState(actor: Actor): PendingState {
  let state = pending.get(actor);
  if (!state) pending.set(actor, (state = { queue: [], consumed: new Set() }));
  return state;
}

function prunePending(state: PendingState, now: number) {
  state.queue = state.queue.filter(entry => now - entry.at >= 0 && now - entry.at <= launch_window_us);
  while (state.consumed.size > max_consumed) state.consumed.delete(state.consumed.values().next().value!);
}

function recordLaunch(actor: Actor, event: NonNullable<Hook>, now: number) {
  if (event.tool !== "invoke_subagent") return;
  const state = pendingState(actor);
  prunePending(state, now);
  if (event.kind === "tool_start") {
    if (event.tool_call_id && state.queue.some(entry => entry.call === event.tool_call_id)) return;
    state.queue.push({
      call: event.tool_call_id,
      name: event.subagent_name,
      role: event.subagent_type,
      at: now,
    });
    return;
  }
  if (event.kind === "tool_finish") {
    if (event.tool_call_id && state.consumed.has(event.tool_call_id)) return;
    const match = event.tool_call_id ? state.queue.find(entry => entry.call === event.tool_call_id) : state.queue[0];
    if (match) {
      match.at = now;
      if (!match.name && event.subagent_name) match.name = event.subagent_name;
      if (!match.role && event.subagent_type) match.role = event.subagent_type;
      return;
    }
    state.queue.push({
      call: event.tool_call_id,
      name: event.subagent_name,
      role: event.subagent_type,
      at: now,
    });
    return;
  }
  if (event.kind === "tool_failure") {
    const idx = event.tool_call_id
      ? state.queue.findIndex(entry => entry.call === event.tool_call_id)
      : state.queue.length - 1;
    if (idx >= 0) state.queue.splice(idx, 1);
  }
}

function consumeLaunch(actor: Actor, now: number): PendingLaunch | null {
  const state = pending.get(actor);
  if (!state) return null;
  prunePending(state, now);
  const next = state.queue.shift() ?? null;
  if (next?.call) {
    state.consumed.add(next.call);
    prunePending(state, now);
  }
  return next;
}

function descendantOfAttachment(registry: Registry, binding: Attachment, actor: Actor): boolean {
  let parent = actor.parent;
  for (let i = 0; i < max_actors && parent !== null; i++) {
    if (binding.knows(parent)) return true;
    const next = registry.byId(parent);
    if (!next) return false;
    parent = next.parent;
  }
  return false;
}

function findPending(registry: Registry, root: Actor, now: number): { parent: Actor; launch: PendingLaunch } | null {
  let parent: Actor | null = null;
  for (const candidate of registry.items) {
    const state = pending.get(candidate);
    if (!state || (candidate !== root && !registry.descendant(candidate, root.id))) continue;
    prunePending(state, now);
    if (!state.queue.length) continue;
    // Concurrent launches have no identifying parent in a child hook. Wait for the index.
    if (parent || state.queue.length > 1) return null;
    parent = candidate;
  }
  const launch = parent && consumeLaunch(parent, now);
  return parent && launch ? { parent, launch } : null;
}

/** Unindexed sessions return null. When the index cannot be read, wait for its observer. */
function indexedParent(account: string, session: string): IndexRow | null | undefined {
  let db: Database | undefined;
  try {
    db = openReader(database(directory(account)));
    const extra = summaryColumns(db).has("raw_summary") ? ",raw_summary" : "";
    return db
      .query<IndexRow, [string]>(
        `SELECT parent_conversation_id,title,agent_name${extra} FROM conversation_summaries WHERE conversation_id=?`,
      )
      .get(session);
  } catch {
    return undefined;
  } finally {
    db?.close();
  }
}

/** Only a completed turn waiting on background work holds an idle pause. */
export function applied(_registry: Registry, actor: Actor, event: Hook, seq: bigint, now: number) {
  if (!event) return;
  recordLaunch(actor, event, now);
  if (event.kind !== "stop" || !event.awaiting_async_work || event.outcome !== "completed") return;
  actor.pause(seq, true);
}

/** Routes hooks emitted by Antigravity subagents to child actors without
 * touching the pane's selection or parent hook ordering. */
export function childHook(registry: Registry, pane: Pane, event: Hook, seq: bigint, now: number): Actor | null {
  if (!event?.session) return null;
  const root = pane.attachment.actor;
  if (!root || root.provider() !== "antigravity" || root.state.sessionId() === event.session) return null;
  const existing = registry.find("antigravity", event.session);
  if (existing && pane.attachment.knows(existing.id)) return null;

  let parent = existing?.parent != null ? registry.byId(existing.parent) : null;
  let child = existing;
  if (parent) {
    if (!child || !descendantOfAttachment(registry, pane.attachment, child)) return null;
  } else {
    const row = indexedParent(pane.account(), event.session);
    let launch: PendingLaunch | null = null;
    if (row) {
      parent = registry.find("antigravity", row.parent_conversation_id || "");
      if (!parent || !(pane.attachment.knows(parent.id) || descendantOfAttachment(registry, pane.attachment, parent)))
        return null;
    } else {
      if (row === undefined || event.kind !== "session_start") return null;
      const matched = findPending(registry, root, now);
      if (!matched) return null;
      parent = matched.parent;
      launch = matched.launch;
    }
    try {
      child = registry.get("antigravity", event.session);
    } catch {
      return null;
    }
    if (!registry.linkChild(parent, child)) return null;
    const role = row?.agent_name || launch?.role;
    const name = row?.title || subagentRole(row?.raw_summary) || launch?.name;
    if (role && !child.role.len) child.role = new Text(role);
    if (name && !child.state.name.len) child.state.setName(name);
  }
  if (!child) return null;
  if (seq < child.state.last_seq) return child;
  if (seq === child.state.last_seq && child.state.state === "idle" && event.kind !== "stop") return child;

  if (isAbsolute(event.transcript)) child.state.transcript = new Path(event.transcript);
  if (isAbsolute(event.cwd)) child.state.cwd = new Path(event.cwd);
  if (event.model) {
    child.state.model = new Text(event.model);
    child.model = modelNames.resolve(event.model);
    child.model_from_hook = true;
  }

  recordLaunch(child, event, now);

  switch (event.kind) {
    case "session_start":
    case "prompt":
      child.state.state = "working";
      child.state.tool = new Text();
      child.state.tool_active = false;
      break;
    case "tool_start": {
      child.state.state = event.asking ? "blocked" : "working";
      child.state.tool_active = true;
      if (event.tool) child.state.tool = Text.ascii(event.tool);
      if (!event.asking) {
        const label = toolActivity(event.tool, event.description, event.target);
        if (label) {
          child.state.setActivity(label);
          child.state.activity_inferred = false;
          child.state.activity_at = now;
        }
      }
      break;
    }
    case "tool_finish":
    case "tool_failure":
      child.state.state = "working";
      if (!event.tool || event.tool === child.state.toolLabel()) {
        child.state.tool = new Text();
        child.state.tool_active = false;
      }
      break;
    case "stop":
      child.state.tool = new Text();
      child.state.tool_active = false;
      if (event.awaiting_async_work && event.outcome === "completed") {
        child.state.state = "working";
      } else {
        child.state.state = "idle";
        child.state.activity = new Text();
      }
      break;
    default:
      return child;
  }

  child.state.last_seq = seq;
  child.state.observation.source = "hook";
  child.state.changed_at = now;
  child.state.trackWorking(now);
  child.observed_at = Math.max(child.observed_at, now);
  child.hooked_at = now;
  registry.recountSubagents(parent, now);
  return child;
}

/** Native process inspection avoids spawning a command on pause checks. */
export function holds(pid: number) {
  if (pid <= 1) return false;
  const process = processArgs(pid, 1024 * 1024, { env: false });
  return !!process?.complete && (owns(info.programs, process.exe) || identify(process.argv) === "antigravity");
}
