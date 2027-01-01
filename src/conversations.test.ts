import { View as LiveView, Tokens } from "./usage/live";
import { parseLabel } from "./activity/summary";
import { test, expect } from "bun:test";
import { Registry, Attachment, Actor } from "./conversations";
import { Agent, Text } from "./agents";
import { Snapshot, Child } from "./providers/snapshot";
import { View } from "./activity/tools";
import { Inventory, Ended } from "./activity/background_tasks";
import { Hooks } from "./providers/common";
import * as worktrees from "./worktrees";
test("child links cannot cross providers reparent or form cycles", () => {
  const r = new Registry(),
    root = r.get("codex", "root"),
    child = r.get("codex", "child"),
    nested = r.get("codex", "nested"),
    other = r.get("codex", "other"),
    claude = r.get("claude", "root");
  root.workspace = 7;
  root.tracked_since = 100;
  expect(r.linkChild(root, child)).toBe(true);
  expect(r.linkChild(child, nested)).toBe(true);
  expect(nested.workspace).toBe(7);
  expect(nested.tracked_since).toBe(100);
  expect(r.linkChild(nested, root)).toBe(false);
  expect(r.linkChild(other, child)).toBe(false);
  expect(r.linkChild(claude, child)).toBe(false);
  expect(r.linkChild(root, root)).toBe(false);
});
test("pruning keeps the conversations asked for with their parents and children", () => {
  const r = new Registry(),
    root = r.get("codex", "root"),
    child = r.get("codex", "child"),
    nested = r.get("codex", "nested"),
    sibling = r.get("codex", "sibling"),
    gone = r.get("codex", "gone"),
    orphan = r.get("codex", "orphan");
  r.linkChild(root, child);
  r.linkChild(child, nested);
  r.linkChild(root, sibling);
  r.linkChild(gone, orphan);
  expect(r.prune(new Set([child.id]))).toBe(true);
  expect(r.items).toEqual([root, child, nested, sibling]);
  expect(r.prune(new Set([nested.id]))).toBe(false);
  expect(r.prune(new Set())).toBe(true);
  expect(r.items).toEqual([]);
  expect(r.get("codex", "root")).not.toBe(root);
  expect(r.get("codex", "next").id).toBeGreaterThan(orphan.id);
});
test("attachments select stable actors and delayed hooks never change selection", () => {
  const r = new Registry(),
    b = new Attachment(),
    h = new Hooks(),
    first = h.decode({ hook_event_name: "SessionStart", session_id: "a" })!,
    second = h.decode({ hook_event_name: "SessionStart", session_id: "b" })!;
  const a = r.routeHook(b, "claude", first, true)!;
  const generation = b.generation;
  expect(b.matches(generation, a.id)).toBe(true);
  const c = r.routeHook(b, "claude", second, true)!;
  expect(b.actor).toBe(c);
  expect(r.routeHook(b, "claude", { ...first, kind: "tool_start" }, true)).toBe(a);
  expect(b.actor).toBe(c);
  b.detach();
  expect(b.knows(a.id)).toBe(false);
  expect(b.actor).toBeNull();
});
test("nested child hooks reach only descendants of the attachment without selecting them", () => {
  const registry = new Registry(),
    binding = new Attachment(),
    root = registry.get("omp", "root"),
    child = registry.get("omp", "child"),
    unrelated = registry.get("omp", "unrelated");
  registry.linkChild(root, child);
  binding.select(root);
  const event = { kind: "subagent_start", session: "child" };
  expect(registry.routeHook(binding, "omp", event, true)).toBe(child);
  expect(registry.routeHook(binding, "omp", { ...event, session: unrelated.state.sessionId() }, true)).toBeNull();
  expect(registry.routeHook(binding, "omp", { ...event, kind: "tool_start" }, true)).toBeNull();
  expect(binding.actor).toBe(root);
  binding.detach();
  expect(registry.routeHook(binding, "omp", event, true)).toBeNull();
});
test("Codex tools survive snapshots but never leak into another turn", () => {
  const actor = new Actor({ id: 1, state: new Agent({ provider: "codex" }) }),
    request = {
      pane: 0,
      pid: 0,
      actor: 0,
      generation: 0n,
    },
    snap = new Snapshot(request, "01901234-1234-1234-1234-123456789abc", "working");
  snap.turn = new Text("a");
  snap.observed_at = 1;
  actor.observeSnapshot(snap, true, 0);
  const tools = new View();
  tools.turn = new Text("a");
  tools.running = 1;
  actor.observeTools(tools);
  snap.observed_at++;
  actor.observeSnapshot(snap, true, 0);
  expect(actor.state.tool_active).toBe(true);
  tools.running = 0;
  actor.observeTools(tools);
  expect(actor.state.tool_active).toBe(false);
  snap.background_tasks.append("build", "", "zig build");
  snap.observed_at++;
  actor.observeSnapshot(snap, true, 0);
  expect(actor.state.tool_active).toBe(true);
  snap.state = "idle";
  snap.observed_at++;
  actor.observeSnapshot(snap, true, 0);
  expect(actor.state.tool_active).toBe(false);
  snap.state = "working";
  snap.turn = new Text("b");
  snap.background_tasks = new Inventory();
  snap.observed_at++;
  actor.observeSnapshot(snap, true, 0);
  tools.running = 1;
  actor.observeTools(tools);
  expect(actor.state.tool_active).toBe(false);
});
test("Claude background Agent launch owns a live child until complete stop census", () => {
  const r = new Registry(),
    parent = r.get("claude", "s"),
    h = new Hooks();
  parent.pid = process.pid;
  r.observeHook(
    parent,
    h.decode({
      hook_event_name: "PostToolUse",
      session_id: "s",
      tool_name: "Agent",
      tool_input: { description: "Lane A", subagent_type: "Explore" },
      tool_response: { status: "async_launched", agentId: "a1" },
    }),
    1n,
    false,
    1000,
  );
  const child = r.find("claude", "a1")!;
  expect(child.parent).toBe(parent.id);
  expect(parent.state.subagents.running).toBe(1);
  r.observeHook(
    parent,
    h.decode({
      hook_event_name: "Stop",
      session_id: "s",
      background_tasks: [{ id: "a1", type: "subagent", status: "running" }],
    }),
    2n,
    false,
    2000,
  );
  expect(parent.state.subagents.waiting).toBe(true);
  expect(parent.state.observation.pending_stop).toBe(false);
  r.observeHook(
    parent,
    h.decode({
      hook_event_name: "Stop",
      session_id: "s",
      background_tasks: [],
    }),
    3n,
    false,
    3000,
  );
  expect(child.state.state).toBe("idle");
  expect(parent.state.observation.pending_stop).toBe(true);
});

function hook(kind: string, session: string, extra: any = {}) {
  return {
    kind,
    session,
    turn: "",
    prompt: "",
    transcript: "",
    cwd: "",
    model: "",
    tool: "",
    description: "",
    target: "",
    background_tasks: null,
    session_crons: null,
    subagent: "",
    asking: false,
    permission_notification: false,
    ...extra,
  };
}
function snapshot(state: "idle" | "working" | "blocked", at = 1) {
  const result = new Snapshot(
    {
      pane: 0,
      pid: 0,
      actor: 0,
      generation: 0n,
    },
    "01901234-1234-1234-1234-123456789abc",
    state,
  );
  result.observed_at = at;
  return result;
}
test("first hook establishes identity without process detection but cannot revive a replaced source", () => {
  const registry = new Registry(),
    binding = new Attachment(),
    event = hook("prompt", "hook-only");
  const actor = registry.routeHook(binding, "claude", event, true)!;
  actor.observeHook(event, 1n, false, 100);
  expect(binding.agent().state).toBe("working");
  binding.detach();
  expect(registry.routeHook(binding, "claude", event, true)).toBeNull();
  expect(registry.items.length).toBe(1);
});
test("first hook acquisition keeps screen receipts without completing the same work again", () => {
  for (const first of ["session_start", "stop"] as const) {
    const registry = new Registry(),
      binding = new Attachment();
    binding.provisional.provider = "claude";
    binding.provisional.beginTurn("");
    binding.provisional.endTurn("", "completed", "screen", 1);
    const event = hook(first, "discovered", { turn: first === "stop" ? "old" : "" });
    const actor = registry.routeHook(binding, "claude", event, true)!;
    expect(actor.state.observation).toMatchObject({ completed: 1n, read: 0n, source: "screen" });
    expect(binding.provisional.observation.completed).toBe(0n);
    expect(actor.observeHook(event, 1n, false, 10, "attached")).toBe(false);
    expect(actor.state.last_seq).toBe(1n);
    expect(actor.observeHook(hook("stop", "discovered", { turn: "old" }), 2n, false, 20, "attached")).toBe(false);
    expect(actor.confirmStop(actor.state.last_seq, "completed", 30)).toBe(false);
    expect(actor.state.observation.completed).toBe(1n);
    expect(actor.state.observation.pending_stop).toBe(false);
    actor.state.acknowledge();
    actor.observeHook(hook("prompt", "discovered", { turn: "next" }), 3n, false, 40, "attached");
    actor.observeHook(hook("stop", "discovered", { turn: "next" }), 4n, false, 50, "attached");
    expect(actor.confirmStop(4n, "completed", 60)).toBe(true);
    expect(actor.state.observation).toMatchObject({ completed: 2n, read: 1n, source: "transcript" });
  }
});

test("first protocol acquisition adopts screen receipts and baselines its completed turn", () => {
  for (const read of [false, true]) {
    const registry = new Registry(),
      binding = new Attachment(),
      initial = snapshot("idle");
    binding.provisional.provider = "codex";
    binding.provisional.beginTurn("");
    binding.provisional.endTurn("", "completed", "screen", 1);
    if (read) binding.provisional.acknowledge();
    const actor = registry.get("codex", initial.session);
    binding.select(actor);
    initial.turn = new Text("old");
    initial.outcome = "completed";
    expect(actor.observeSnapshot(initial, false, 100)).toBe(false);
    initial.observed_at++;
    expect(actor.observeSnapshot(initial, false, 200)).toBe(false);
    expect(actor.state.observation).toMatchObject({ completed: 1n, read: read ? 1n : 0n });
    initial.observed_at++;
    initial.state = "working";
    initial.turn = new Text("next");
    initial.outcome = null;
    actor.observeSnapshot(initial, false, 300);
    initial.observed_at++;
    initial.state = "idle";
    initial.outcome = "completed";
    expect(actor.observeSnapshot(initial, false, 400)).toBe(true);
    expect(actor.state.observation.completed).toBe(2n);
  }
});

test("screen receipts cannot overwrite an existing actor or leak into a later selection", () => {
  const registry = new Registry(),
    binding = new Attachment(),
    known = registry.get("claude", "known");
  binding.provisional.provider = "claude";
  binding.provisional.beginTurn("");
  binding.provisional.endTurn("", "completed", "screen", 1);
  known.state.last_seq = 100n;
  known.state.observation.completed = 4n;
  known.state.observation.read = 4n;
  binding.select(known);
  expect(known.state.observation).toMatchObject({ completed: 4n, read: 4n });
  expect(binding.provisional.observation.completed).toBe(0n);
  const other = registry.get("claude", "other");
  binding.select(other);
  expect(other.state.observation.completed).toBe(0n);
});

test("screen fallback keeps following work after a structured observation expires", () => {
  const actor = new Registry().get("codex", "resumed");
  Object.assign(actor.state, {
    last_seq: 100n,
    protocol_at: 100,
    state: "idle",
  });
  actor.observed_at = 100;
  actor.state.observation.source = "protocol";
  const status = new Agent();
  status.state = "working";
  status.observation.source = "screen";
  actor.screen(status, false, 200);
  expect(actor.state.state).toBe("idle");
  const stale = 6000100;
  status.state = "idle";
  actor.screen(status, false, stale);
  expect(actor.authoritative(stale + 1)).toBe(false);
  status.state = "working";
  actor.screen(status, false, stale + 1);
  expect(actor.state.state).toBe("working");
  status.state = "idle";
  actor.screen(status, false, stale + 2);
  expect(actor.state.state).toBe("idle");
  expect(actor.state.observation.completed).toBe(0n);
});
test("ignored hooks and attachment metadata cannot refresh protocol lifecycle evidence", () => {
  const actor = new Registry().get("codex", "resumed");
  Object.assign(actor.state, {
    state: "idle",
    last_seq: 100n,
    protocol_at: 100,
  });
  actor.observed_at = 100;
  actor.state.observation.source = "protocol";
  const event = hook("session_start", "resumed", {
    transcript: "/tmp/new-path",
  });
  actor.observeHook(event, 99n, false, 4000000);
  expect(actor.observed_at).toBe(100);
  expect(actor.state.transcript.len).toBe(0);
  event.session = "wrong-session";
  actor.observeHook(event, 101n, false, 4000000);
  expect(actor.observed_at).toBe(100);
  event.session = "resumed";
  actor.observeHook(event, 101n, false, 4000000);
  expect(actor.state.transcript.text()).toBe("/tmp/new-path");
  expect(actor.observed_at).toBe(4000000);
  expect(actor.authoritative(6000000)).toBe(false);
});
test("protocol authority ages on the daemon clock, not the observer's stamp", () => {
  const actor = new Actor({ id: 1 }),
    observation = snapshot("working");
  const applied = 50000000;
  actor.observeSnapshot(observation, true, applied);
  expect(actor.authoritative(applied + 5000000)).toBe(true);
  expect(actor.authoritative(applied + 5000001)).toBe(false);
});
test("Codex location evidence survives unavailable scans and can move from edits to a newer command", () => {
  const actor = new Actor({ id: 1 }),
    observation = snapshot("working");
  observation.location = { cwd: "/repo", writes: ["/repo/.worktrees/one/file"], ran: [], basis: "default" };
  actor.observeSnapshot(observation, true, 0);
  expect(worktrees.writtenPaths(actor.state)).toEqual(observation.location.writes);
  observation.observed_at++;
  observation.location = null;
  actor.observeSnapshot(observation, true, 0);
  expect(worktrees.writtenPaths(actor.state)).toEqual(["/repo/.worktrees/one/file"]);
  observation.observed_at++;
  const two = "/repo/.worktrees/two";
  observation.location = { cwd: two, writes: [], ran: [two], basis: "named" };
  actor.observeSnapshot(observation, true, 0);
  expect(worktrees.writtenPaths(actor.state)).toEqual([]);
  expect(worktrees.observed(actor.state)).toEqual(observation.location);
  actor.state.reset();
  expect(worktrees.observedDirectory(actor.state)).toBe("");
});
test("snapshot baseline and completion receipts are idempotent", () => {
  const actor = new Actor({ id: 1 }),
    observation = snapshot("idle");
  observation.turn = new Text("a");
  observation.outcome = "completed";
  expect(actor.observeSnapshot(observation, false, 0)).toBe(false);
  expect(actor.state.observation.completed).toBe(0n);
  expect(actor.state.observation.unread()).toBe(false);
  observation.turn = new Text("b");
  observation.observed_at = 2;
  expect(actor.observeSnapshot(observation, false, 0)).toBe(true);
  expect(actor.observeSnapshot(observation, false, 0)).toBe(false);
  observation.observed_at++;
  expect(actor.observeSnapshot(observation, false, 0)).toBe(false);
  expect(actor.state.observation.completed).toBe(1n);
});
test("a subagent's snapshot completion records without ringing", () => {
  const actor = new Actor({ id: 2 }),
    observation = snapshot("working");
  actor.parent = 1 as Actor["parent"];
  observation.turn = new Text("a");
  expect(actor.observeSnapshot(observation, false, 0)).toBe(false);
  observation.state = "idle";
  observation.outcome = "completed";
  observation.observed_at = 2;
  expect(actor.observeSnapshot(observation, false, 0)).toBe(false);
  expect(actor.state.observation.completed).toBe(1n);
  observation.state = "blocked";
  observation.observed_at = 3;
  expect(actor.observeSnapshot(observation, false, 0)).toBe(true);
});
test("a snapshot completion records history without overriding active or blocked state", () => {
  for (const state of ["working", "blocked"] as const) {
    const actor = new Actor({ id: 1 }),
      observation = snapshot("working");
    observation.turn = new Text("a");
    expect(actor.observeSnapshot(observation, false, 0)).toBe(false);
    observation.state = state;
    observation.outcome = "completed";
    observation.observed_at = 2;
    expect(actor.observeSnapshot(observation, false, 0)).toBe(true);
    expect(actor.state.state).toBe(state);
    expect(actor.state.observation.completed).toBe(1n);
    expect(actor.state.attention).toBe(state === "blocked" ? "needs_input" : "finished");
    actor.acknowledge(1n, null);
    observation.observed_at = 3;
    expect(actor.observeSnapshot(observation, true, 0)).toBe(false);
    expect(actor.state.observation.unread()).toBe(false);
    expect(actor.state.state).toBe(state);
  }
});
test("delayed hook endings and transcript confirmations cannot stop resumed work", () => {
  const actor = new Registry().get("claude", "a");
  actor.observeHook(hook("prompt", "a", { turn: "old" }), 1n, false, 10);
  actor.observeHook(hook("stop", "a", { turn: "old" }), 2n, false, 20);
  expect(actor.state.observation.pending_stop).toBe(true);
  actor.observeHook(hook("prompt", "a", { turn: "new" }), 3n, false, 30);
  expect(actor.confirmStop(2n, "completed", 40)).toBe(false);
  for (const kind of ["stop", "interrupt"]) {
    expect(actor.observeHook(hook(kind, "a", { turn: "old" }), 4n, false, 50)).toBe(false);
    expect(actor.state.state).toBe("working");
    expect(actor.state.turnId()).toBe("new");
    expect(actor.observed_at).toBe(30);
    expect(actor.state.observation.pending_stop).toBe(false);
    expect(actor.state.observation.completed).toBe(0n);
  }
  actor.observeHook(hook("stop", "a", { turn: "new" }), 5n, false, 60);
  expect(actor.confirmStop(5n, "completed", 70)).toBe(true);
  expect(actor.state.observation.completed).toBe(1n);
});
test("hook models replace the transcript model and survive events without one", () => {
  const actor = new Registry().get("codex", "a");
  actor.observeHook(hook("prompt", "a", { model: "gpt-6-astra" }), 1n, false, 10);
  expect(actor.model.id.text()).toBe("gpt-6-astra");
  expect(actor.model_from_hook).toBe(true);
  actor.observeHook(hook("tool_start", "a", { tool: "Bash" }), 2n, false, 20);
  expect(actor.model.id.text()).toBe("gpt-6-astra");
  actor.observeHook(hook("prompt", "a", { model: "gpt-6-luna" }), 3n, false, 30);
  expect(actor.model.id.text()).toBe("gpt-6-luna");
  actor.observeHook(hook("prompt", "b", { model: "gpt-6-sol" }), 4n, false, 40);
  expect(actor.model.id.text()).toBe("gpt-6-luna");
});
test("Codex hooks cannot establish or switch a pane identity", () => {
  const registry = new Registry(),
    binding = new Attachment(),
    event = hook("session_start", "a");
  expect(registry.routeHook(binding, "codex", event, false)).toBeNull();
  expect(registry.items.length).toBe(0);
  const a = registry.get("codex", "a"),
    b = registry.get("codex", "b");
  binding.select(a);
  binding.select(b);
  b.state.state = "done";
  expect(registry.routeHook(binding, "codex", event, false)).toBe(a);
  expect(binding.actor).toBe(b);
  binding.detach();
  expect(registry.routeHook(binding, "codex", event, false)).toBeNull();
});

function compactHook(kind: "compact_start" | "compact_end" | "session_start" | "tool_start") {
  return {
    kind,
    session: "",
    turn: "",
    prompt: "",
    transcript: "",
    cwd: "",
    model: "",
    tool: "",
    description: "",
    target: "",
  } as any;
}

test("compaction hooks partition usage and preserve the summary through repeated or stale events", () => {
  const actor = new Actor({
    id: 1,
    state: new Agent({ provider: "codex", state: "working" }),
  });
  actor.state.setActivity("Reading source");
  actor.activity_timeline.checkpoint("", parseLabel("Reading source")!, new LiveView(), 1);
  actor.live_usage = new LiveView({
    known: true,
    tokens: new Tokens({ input: 100n }),
  });
  actor.observeHook(compactHook("compact_start"), 1n, true, 2000);
  expect(actor.state.compacting_since).toBe(2000);
  expect(actor.state.activity.text()).toBe("Reading source");
  expect(actor.activity_timeline.points[1].label.text()).toBe("Compacting context");
  expect(actor.activity_timeline.points[0].usage.tokens.input).toBe(100n);
  actor.observeHook(compactHook("compact_start"), 2n, true, 3000);
  actor.observeHook(compactHook("compact_end"), 1n, true, 4000);
  expect(actor.state.compacting).toBe(true);
  expect(actor.state.compacting_since).toBe(2000);
  expect(actor.activity_timeline.len).toBe(2);
  expect(actor.activity_timeline.points[1].at).toBe(2);
  actor.live_usage.tokens.input = 160n;
  actor.observeHook(compactHook("compact_end"), 3n, true, 5000);
  expect(actor.state.compacting_since).toBe(0);
  expect(actor.activity_timeline.points[2].label.text()).toBe("Reading source");
  expect(actor.activity_timeline.points[1].usage.tokens.input).toBe(60n);
  expect(actor.activity_timeline.pending(actor.live_usage).tokens.input).toBe(0n);
});

test("terminal compaction supplements protocol state without clearing hook compaction", () => {
  const actor = new Actor({
    id: 1,
    state: new Agent({ provider: "codex", state: "working", last_seq: 100n }),
  });
  actor.state.observation.source = "protocol";
  actor.observeCompactionScreen(true, 1000);
  expect(actor.state.compacting).toBe(true);
  expect(actor.authoritative(1001)).toBe(true);
  expect(actor.activity_timeline.len).toBe(1);
  actor.observeCompactionScreen(null, 2000);
  expect(actor.state.compacting).toBe(true);
  actor.observeHook(compactHook("session_start"), 101n, true, 2100);
  actor.live_usage = new LiveView({
    known: true,
    tokens: new Tokens({ input: 60n }),
  });
  actor.observeCompactionScreen(false, 3000);
  expect(actor.state.compacting).toBe(false);
  actor.live_usage.tokens.input = 100n;
  expect(actor.activity_timeline.pending(actor.live_usage).tokens.input).toBe(60n);
  actor.observeHook(compactHook("compact_start"), 101n, true, 4000);
  actor.observeCompactionScreen(false, 5000);
  expect(actor.state.compacting).toBe(true);
  actor.observeHook(compactHook("tool_start"), 102n, true, 6000);
  expect(actor.state.compacting).toBe(false);
});

test("protocol compaction preserves activity and rejects stale endings", () => {
  const actor = new Actor({ id: 1, state: new Agent({ provider: "opencode2" }) });
  const first = snapshot("working", 1000);
  actor.observeSnapshot(first, true, 1000);
  actor.state.setActivity("Running unit tests");
  const compact = snapshot("working", 2000);
  compact.compacting = true;
  actor.observeSnapshot(compact, true, 2000);
  expect(actor.state.compacting).toBe(true);
  expect(actor.state.compacting_since).toBe(2000);
  expect(actor.state.activity.text()).toBe("Running unit tests");
  expect(actor.activity_timeline.points[0].label.text()).toBe("Compacting context");
  compact.observed_at = 3000;
  actor.observeSnapshot(compact, true, 3000);
  actor.observeCompactionScreen(false, 3500);
  expect(actor.state.compacting_since).toBe(2000);
  expect(actor.activity_timeline.len).toBe(1);
  const end = snapshot("working", 2500);
  end.compacting = false;
  actor.observeSnapshot(end, true, 4000);
  expect(actor.state.compacting).toBe(true);
  end.observed_at = 5000;
  actor.observeSnapshot(end, true, 5000);
  expect(actor.state.compacting).toBe(false);
  expect(actor.state.compacting_since).toBe(0);
  expect(actor.activity_timeline.points[1].label.text()).toBe("Running unit tests");
  compact.observed_at = 6000;
  actor.observeSnapshot(compact, true, 6000);
  actor.observeSnapshot(snapshot("idle", 7000), true, 7000);
  expect(actor.state.compacting).toBe(false);
  expect(actor.state.compacting_since).toBe(0);
});

test("a restored compaction keeps its start, and one that ends with the turn clears it", () => {
  const actor = new Actor({
    id: 1,
    state: new Agent({ provider: "codex", state: "working", compacting: true, compacting_since: 1000 }),
  });
  actor.restoreCompaction(false, 9000);
  expect(actor.state.compacting_since).toBe(1000);
  actor.state.abandonTurn(9500);
  expect(actor.state.compacting_since).toBe(0);
  actor.state.state = "working";
  actor.observeCompactionScreen(true, 10_000);
  expect(actor.state.compacting_since).toBe(10_000);
});

test("selection preserves conversation receipts and shared acknowledgement", () => {
  const registry = new Registry();
  const a = registry.get("codex", "a");
  const b = registry.get("codex", "b");
  const first = new Attachment();
  const second = new Attachment();
  first.select(a);
  second.select(a);
  a.state.observation.finish("completed", "protocol");
  const old = first.generation;
  first.select(b);
  expect(first.matches(old, a.id)).toBe(false);
  expect(first.agent().observation.completed).toBe(0n);
  expect(second.agent().observation.unread()).toBe(true);
  a.acknowledge(1n, null);
  first.select(a);
  expect(first.agent().observation.unread()).toBe(false);
  expect(second.agent().observation.unread()).toBe(false);
  expect(a).not.toBe(registry.get("claude", "a"));
});

test("known background hooks route to their actor and process replacement revokes routing", () => {
  const registry = new Registry();
  const binding = new Attachment();
  const actor = registry.get("claude", "a");
  binding.select(actor);
  binding.select(registry.get("claude", "b"));
  const hook = new Hooks().decode({
    hook_event_name: "UserPromptSubmit",
    session_id: "a",
  })!;
  expect(registry.routeHook(binding, "claude", hook, true)).toBe(actor);
  actor.observeHook(hook, 1n, false, 100);
  expect(actor.state.state).toBe("working");
  expect(binding.agent().sessionId()).toBe("b");
  binding.detach();
  expect(registry.routeHook(binding, "claude", hook, true)).toBeNull();
});

test("a second attachment does not erase a stop awaiting transcript confirmation", () => {
  const registry = new Registry();
  const actor = registry.get("claude", "shared");
  const hooks = new Hooks();
  const stop = hooks.decode({ hook_event_name: "Stop", session_id: "shared" })!;
  actor.observeHook(stop, 10n, false, 100);
  const start = hooks.decode({
    hook_event_name: "SessionStart",
    session_id: "shared",
  })!;
  const binding = new Attachment();
  expect(registry.routeHook(binding, "claude", start, true)).toBe(actor);
  actor.observeHook(start, 11n, false, 101, "attached");
  expect(actor.state.observation.pending_stop).toBe(true);
  expect(actor.confirmStop(10n, "completed", 102)).toBe(true);
  expect(actor.state.observation.completed).toBe(1n);
  expect(actor.confirmStop(10n, "completed", 103)).toBe(false);
});

test("child metadata is ordered by the observer's stamp and aged on the daemon clock", () => {
  const registry = new Registry();
  const session = "01901234-1234-1234-1234-123456789abc";
  const parent = registry.get("codex", session);
  const snapshot = new Snapshot({ pane: 0, pid: 0, actor: 0, generation: 0n }, session, "working");
  snapshot.children = [
    Object.assign(new Child(), {
      session: "01901234-1234-1234-1234-123456789abd",
      name: new Text("Child"),
      state: "working" as const,
    }),
  ];
  snapshot.children_complete = true;
  snapshot.observed_at = 10;
  registry.observeChildren(parent, snapshot, 50000000);
  const child = registry.find("codex", snapshot.children[0].session)!;
  expect(child.state.metadata_protocol_at).toBe(10);
  expect(child.state.metadata_at).toBe(50000000);
  snapshot.observed_at = 9;
  registry.observeChildren(parent, snapshot, 50000001);
  expect(child.state.metadata_at).toBe(50000000);
});

test("a Claude subagent counts from its launch until a Stop's list leaves it out", () => {
  const registry = new Registry();
  const parent = registry.get("claude", "parent");
  const hooks = new Hooks();
  const lines = [
    {
      hook_event_name: "UserPromptSubmit",
      session_id: "parent",
      transcript_path: "/p/parent.jsonl",
    },
    {
      hook_event_name: "PostToolUse",
      session_id: "parent",
      tool_name: "Agent",
      tool_input: { description: "Lane A", subagent_type: "general-purpose" },
      tool_response: { status: "async_launched", agentId: "a1" },
    },
    {
      hook_event_name: "PostToolUse",
      session_id: "parent",
      tool_name: "Agent",
      tool_input: { description: "Lane B", subagent_type: "general-purpose" },
      tool_response: { status: "async_launched", agentId: "a2" },
    },
    {
      hook_event_name: "Stop",
      session_id: "parent",
      background_tasks: [
        {
          id: "a2",
          type: "subagent",
          status: "running",
          description: "Lane B",
          agent_type: "general-purpose",
        },
      ],
    },
  ].map(value => hooks.decode(value)!);
  registry.observeHook(parent, lines[0], 1n, false, 100);
  registry.observeHook(parent, lines[1], 2n, false, 200);
  expect(parent.state.state).toBe("working");
  expect(parent.state.subagents).toEqual({
    running: 1,
    blocked: 0,
    waiting: false,
  });
  expect(parent.children_observed_at).toBe(200);
  const a1 = registry.find("claude", "a1")!;
  expect(a1.parent).toBe(parent.id);
  expect(a1.state.state).toBe("working");
  expect(a1.state.activity.text()).toBe("Lane A");
  expect(a1.state.transcriptPath()).toBe("/p/parent/subagents/agent-a1.jsonl");
  registry.observeHook(parent, lines[1], 3n, false, 300);
  expect(parent.state.subagents.running).toBe(1);
  registry.observeHook(parent, lines[2], 4n, false, 400);
  expect(parent.state.subagents.running).toBe(2);
  registry.observeHook(parent, lines[3], 5n, false, 500);
  expect(parent.state.subagents).toEqual({
    running: 1,
    blocked: 0,
    waiting: true,
  });
  expect(a1.state.state).toBe("idle");
});

test("a Claude subagent ends at its SubagentStop, without its parent's Stop", () => {
  const registry = new Registry();
  const parent = registry.get("claude", "parent");
  const hooks = new Hooks();
  const running = [{ id: "a1", type: "subagent", status: "running", description: "Lane A" }];
  const [prompt, launch, stop, inside, foreground, ended, resumed] = [
    { hook_event_name: "UserPromptSubmit", session_id: "parent" },
    {
      hook_event_name: "PostToolUse",
      session_id: "parent",
      tool_name: "Agent",
      tool_input: { description: "Lane A", subagent_type: "general-purpose" },
      tool_response: { status: "async_launched", agentId: "a1" },
    },
    { hook_event_name: "Stop", session_id: "parent", background_tasks: running },
    { hook_event_name: "PreToolUse", session_id: "parent", agent_id: "a1", tool_name: "Bash" },
    { hook_event_name: "SubagentStart", session_id: "parent", agent_id: "f1", agent_type: "Explore" },
    {
      hook_event_name: "SubagentStop",
      session_id: "parent",
      agent_id: "a1",
      agent_type: "general-purpose",
      background_tasks: running,
    },
    { hook_event_name: "SubagentStart", session_id: "parent", agent_id: "a1", agent_type: "general-purpose" },
  ].map(value => hooks.decode(value));
  expect(inside).toBeNull();
  expect(ended).toMatchObject({ kind: "subagent_stop", subagent: "a1", subagent_type: "general-purpose" });
  registry.observeHook(parent, prompt!, 1n, false, 100);
  registry.observeHook(parent, launch!, 2n, false, 200);
  registry.observeHook(parent, stop!, 3n, false, 300);
  const a1 = registry.find("claude", "a1")!;
  expect(parent.state.subagents).toEqual({ running: 1, blocked: 0, waiting: true });
  expect(registry.observeHook(parent, foreground!, 4n, false, 400)).toBe(false);
  expect(registry.find("claude", "f1")).toBeNull();
  registry.observeHook(parent, ended!, 5n, false, 500);
  expect(a1.state.state).toBe("idle");
  expect(parent.state.state).toBe("working");
  expect(parent.state.last_seq).toBe(3n);
  expect(parent.state.subagents.running).toBe(0);
  registry.observeHook(parent, resumed!, 6n, false, 600);
  expect(a1.state.state).toBe("working");
  expect(parent.state.subagents.running).toBe(1);
});

/** A Claude parent waiting on background subagent a1, and the hooks a1 sends. */
function waitingOnAgent() {
  const registry = new Registry();
  const parent = registry.get("claude", "parent");
  const hooks = new Hooks();
  const decode = (value: object) => hooks.decode({ session_id: "parent", ...value })!;
  const from = (agent_id: string, hook_event_name: string, more: object = {}) =>
    decode({ hook_event_name, agent_id, agent_type: "general-purpose", tool_name: "Bash", ...more });
  const running = [{ id: "a1", type: "subagent", status: "running", description: "Lane A" }];
  registry.observeHook(parent, decode({ hook_event_name: "UserPromptSubmit" }), 1n, false, 100);
  registry.observeHook(
    parent,
    decode({
      hook_event_name: "PostToolUse",
      tool_name: "Agent",
      tool_input: { description: "Lane A", subagent_type: "general-purpose" },
      tool_response: { status: "async_launched", agentId: "a1" },
    }),
    2n,
    false,
    200,
  );
  registry.observeHook(parent, decode({ hook_event_name: "Stop", background_tasks: running }), 3n, false, 300);
  const notification = decode({ hook_event_name: "Notification", notification_type: "permission_prompt" });
  return { registry, parent, decode, from, notification, running };
}

test("a Claude parent waits on its subagent again once the subagent's prompt is answered", () => {
  const { registry, parent, from, notification } = waitingOnAgent();
  expect(parent.state.subagents.waiting).toBe(true);
  expect(registry.observeHook(parent, from("a1", "PermissionRequest"), 4n, false, 400)).toBe(false);
  // The prompt shows on the parent's screen, under a notification that names no agent.
  expect(registry.observeHook(parent, notification, 5n, false, 500)).toBe(true);
  expect(parent.state.state).toBe("blocked");
  expect(parent.state.attention).toBe("needs_input");
  registry.observeHook(parent, from("a1", "PostToolUse"), 6n, false, 600);
  expect(parent.state.state).toBe("working");
  expect(parent.state.subagents).toMatchObject({ running: 1, waiting: true });
  expect(parent.state.attention).toBe("none");
  expect(parent.state.last_seq).toBe(5n);
});

test("a Claude parent stays blocked until every subagent it shows a prompt for goes on", () => {
  const { registry, parent, from, notification } = waitingOnAgent();
  registry.observeHook(parent, from("a1", "PermissionRequest"), 4n, false, 400);
  registry.observeHook(parent, notification, 5n, false, 500);
  registry.observeHook(parent, from("a2", "PermissionRequest"), 6n, false, 600);
  registry.observeHook(parent, notification, 7n, false, 700);
  registry.observeHook(parent, from("a2", "PostToolUseFailure"), 8n, false, 800);
  expect(parent.state.state).toBe("blocked");
  registry.observeHook(parent, from("a1", "PostToolUse"), 9n, false, 900);
  expect(parent.state.state).toBe("working");
});

test("a Claude subagent's other tool calls leave its prompt open", () => {
  const { registry, parent, from, notification } = waitingOnAgent();
  const fetch = { tool_name: "WebFetch", tool_input: { url: "https://example.com" } };
  registry.observeHook(parent, from("a1", "PermissionRequest", fetch), 4n, false, 400);
  registry.observeHook(parent, notification, 5n, false, 500);
  registry.observeHook(
    parent,
    from("a1", "PostToolUse", { tool_name: "Grep", tool_input: { pattern: "x" } }),
    6n,
    false,
    600,
  );
  expect(parent.state.state).toBe("blocked");
  registry.observeHook(parent, from("a1", "PostToolUse", fetch), 7n, false, 700);
  expect(parent.state.state).toBe("working");
});

test("a Claude subagent that stops at its prompt ends its parent's block", () => {
  const { registry, parent, from, notification, running } = waitingOnAgent();
  registry.observeHook(parent, from("a1", "PermissionRequest"), 4n, false, 400);
  registry.observeHook(parent, notification, 5n, false, 500);
  registry.observeHook(parent, from("a1", "SubagentStop", { background_tasks: running }), 6n, false, 600);
  expect(parent.state.state).toBe("working");
  expect(parent.state.subagents).toMatchObject({ running: 0, waiting: false });
});

test("a Claude subagent's tool leaves its parent's own permission prompt alone", () => {
  const { registry, parent, decode, from, notification } = waitingOnAgent();
  registry.observeHook(parent, from("a1", "PermissionRequest"), 4n, false, 400);
  registry.observeHook(parent, decode({ hook_event_name: "PermissionRequest", tool_name: "Bash" }), 5n, false, 500);
  registry.observeHook(parent, notification, 6n, false, 600);
  registry.observeHook(parent, from("a1", "PostToolUse"), 7n, false, 700);
  expect(parent.state.state).toBe("blocked");
  expect(parent.state.attention).toBe("needs_input");
});

test("a Claude subagent's own prompt leaves one its parent already waits on alone", () => {
  const { registry, parent, decode, from } = waitingOnAgent();
  registry.observeHook(parent, decode({ hook_event_name: "PermissionRequest", tool_name: "Bash" }), 4n, false, 400);
  registry.observeHook(parent, from("a1", "PermissionRequest"), 5n, false, 500);
  registry.observeHook(parent, from("a1", "PostToolUse"), 6n, false, 600);
  expect(parent.state.state).toBe("blocked");
  expect(parent.state.attention).toBe("needs_input");
  registry.observeHook(parent, decode({ hook_event_name: "PostToolUse", tool_name: "Bash" }), 7n, false, 700);
  expect(parent.state.state).toBe("working");
});

test("a Claude subagent's parallel calls arrive in any order, each by its own", () => {
  const asked = { tool_name: "WebFetch", tool_input: { url: "https://example.com" } },
    other = { tool_name: "Grep", tool_input: { pattern: "x" } };
  // Each hook with the number its sender gave it, in the order they arrive,
  // and whether the parent still waits on an answer after them.
  const cases: [name: string, hooks: [string, string, object, bigint][], blocked: boolean][] = [
    [
      "another call's newer end before the answer",
      [
        ["a1", "PermissionRequest", asked, 4n],
        ["a1", "PostToolUse", other, 8n],
        ["a1", "PostToolUse", asked, 7n],
      ],
      false,
    ],
    [
      "another call's newer end before the prompt",
      [
        ["a1", "PostToolUse", other, 8n],
        ["a1", "PermissionRequest", asked, 4n],
        ["a1", "PostToolUse", asked, 9n],
      ],
      false,
    ],
    [
      "a prompt after its own answer",
      [
        ["a1", "PostToolUse", asked, 7n],
        ["a1", "PermissionRequest", asked, 4n],
        ["a2", "PermissionRequest", other, 8n],
        ["a2", "PostToolUse", other, 9n],
      ],
      false,
    ],
    [
      "the last run's end after the same call asks again",
      [
        ["a1", "PermissionRequest", asked, 8n],
        ["a1", "PostToolUse", asked, 6n],
      ],
      true,
    ],
  ];
  for (const [name, hooks, blocked] of cases) {
    const { registry, parent, from, notification } = waitingOnAgent();
    const prompt = hooks.findLastIndex(([, kind]) => kind === "PermissionRequest");
    for (const [i, [agent, kind, call, seq]] of hooks.entries()) {
      registry.observeHook(parent, from(agent, kind, call), seq, false, 400 + i);
      // The parent's screen shows the last prompt.
      if (i === prompt) registry.observeHook(parent, notification, 20n, false, 450);
    }
    expect([name, parent.state.state]).toEqual([name, blocked ? "blocked" : "working"]);
  }
});

test("a Claude session's end ends the subagents its last Stop listed", () => {
  const registry = new Registry();
  const parent = registry.get("claude", "parent");
  const hooks = new Hooks();
  const stop = hooks.decode({
    hook_event_name: "Stop",
    session_id: "parent",
    background_tasks: [{ id: "a1", type: "subagent", status: "running", description: "Lane A" }],
  })!;
  const end = hooks.decode({
    hook_event_name: "SessionEnd",
    session_id: "parent",
  })!;
  registry.observeHook(parent, stop, 1n, false, 100);
  expect(registry.find("claude", "a1")!.state.state).toBe("working");
  registry.observeHook(parent, end, 2n, false, 200);
  expect(parent.state.state).toBe("done");
  expect(parent.state.subagents).toEqual({
    running: 0,
    blocked: 0,
    waiting: false,
  });
  expect(registry.find("claude", "a1")!.state.state).toBe("idle");
});

test("a pause ends once the Claude process that held it is gone", () => {
  const actor = new Registry().get("claude", "s");
  expect(actor.checkPause()).toBe(false);
  actor.state.paused = true;
  actor.paused_for_wakeup = true;
  actor.pid = process.pid;
  expect(actor.checkPause()).toBe(true);
  expect(actor.state.paused).toBe(false);
});

const pauseHookRecords = [
  { hook_event_name: "UserPromptSubmit", session_id: "s" },
  {
    hook_event_name: "Stop",
    session_id: "s",
    background_tasks: [{ id: "b1", type: "shell", status: "running", command: "bun run evals/run.ts" }],
    session_crons: [],
  },
  {
    hook_event_name: "Stop",
    session_id: "s",
    background_tasks: [],
    session_crons: [{ id: "c1", schedule: "*/30 * * * *", recurring: true, prompt: "failsafe" }],
  },
  {
    hook_event_name: "Stop",
    session_id: "s",
    background_tasks: [],
    session_crons: [{ id: "c2", schedule: "17 13 5 10 *", recurring: false, prompt: "check CI" }],
  },
  {
    hook_event_name: "Stop",
    session_id: "s",
    background_tasks: [
      { id: "m1", type: "shell", status: "running" },
      { id: "a1", type: "subagent", status: "running", description: "Lane A" },
    ],
  },
  { hook_event_name: "SessionStart", session_id: "s", source: "resume" },
];

test("a Claude Stop pauses a conversation its shells or a wakeup can wake", () => {
  const registry = new Registry();
  const actor = registry.get("claude", "s");
  const hooks = pauseHookRecords.map(value => new Hooks().decode(value)!);
  const observe = (index: number, seq: bigint, now: number) =>
    registry.observeHook(actor, hooks[index], seq, false, now);
  // A process that can't be watched never pauses.
  observe(0, 1n, 100);
  observe(1, 2n, 200);
  expect(actor.state.paused).toBe(false);
  actor.pid = 4242;
  observe(0, 3n, 300);
  // Its turn ends while a background command runs: finished, and paused.
  observe(1, 4n, 400);
  expect(actor.state.paused).toBe(true);
  expect(actor.paused_for_wakeup).toBe(false);
  expect(actor.confirmStop(4n, "completed", 410)).toBe(true);
  expect(actor.state.state).toBe("idle");
  expect(actor.state.attention).toBe("finished");
  expect(actor.state.paused).toBe(true);
  expect(actor.observeTranscriptTurn(0)).toBe(false);
  expect(actor.state.paused).toBe(true);
  expect(actor.observeTranscriptTurn(1)).toBe(true);
  expect(actor.state.paused).toBe(false);
  // A shell wakes it and the turn pauses again; any hook ends a pause.
  observe(0, 5n, 500);
  observe(1, 6n, 600);
  expect(actor.state.paused).toBe(true);
  observe(0, 7n, 700);
  expect(actor.state.paused).toBe(false);
  expect(actor.state.state).toBe("working");
  // A recurring cron is not waited on.
  observe(2, 8n, 800);
  expect(actor.state.paused).toBe(false);
  expect(actor.shells.len).toBe(0);
  // A one-shot wakeup is.
  observe(0, 9n, 900);
  observe(3, 10n, 1000);
  expect(actor.state.paused).toBe(true);
  expect(actor.paused_for_wakeup).toBe(true);
  // A resumed session runs none of the old process's tasks.
  observe(5, 11n, 1100);
  expect(actor.state.paused).toBe(false);
  // Running subagents keep it working instead.
  observe(0, 12n, 1200);
  observe(4, 13n, 1300);
  expect(actor.state.paused).toBe(false);
  expect(actor.state.subagents.waiting).toBe(true);
});

const shellHookRecords = [
  { hook_event_name: "UserPromptSubmit", session_id: "s" },
  {
    hook_event_name: "Stop",
    session_id: "s",
    background_tasks: [
      { id: "m1", type: "shell", status: "running", command: "tail -F ci.log" },
      { id: "b1", type: "shell", status: "running", command: "bun test" },
    ],
  },
  {
    hook_event_name: "Stop",
    session_id: "s",
    background_tasks: [{ id: "m2", type: "shell", status: "running" }],
    session_crons: [{ id: "c1", schedule: "0 9 * * *", recurring: false, prompt: "go" }],
  },
];

test("a pause ends when the transcript reports its last shell ended", () => {
  const registry = new Registry();
  const actor = registry.get("claude", "s");
  actor.pid = 4242;
  const hooks = shellHookRecords.map(value => new Hooks().decode(value)!);
  registry.observeHook(actor, hooks[0], 1n, false, 100);
  registry.observeHook(actor, hooks[1], 2n, false, 200);
  expect(actor.state.paused).toBe(true);
  // Its command ended: the Monitor can still wake it.
  const ended = new Ended();
  ended.add("b1");
  expect(actor.observeTaskEnds(ended)).toBe(false);
  expect(actor.state.paused).toBe(true);
  // The Monitor was stopped from Claude's task list, which wakes nothing.
  ended.add("m1");
  expect(actor.observeTaskEnds(ended)).toBe(true);
  expect(actor.state.paused).toBe(false);
  // A scheduled wakeup holds the pause whatever its shells do.
  registry.observeHook(actor, hooks[0], 3n, false, 300);
  registry.observeHook(actor, hooks[2], 4n, false, 400);
  expect(actor.state.paused).toBe(true);
  ended.add("m2");
  expect(actor.observeTaskEnds(ended)).toBe(false);
  expect(actor.state.paused).toBe(true);
  expect(actor.shells.len).toBe(0);
});

const parentHookRecords = [
  {
    hook_event_name: "UserPromptSubmit",
    session_id: "parent",
  },
  {
    hook_event_name: "Stop",
    session_id: "parent",
    background_tasks: [
      {
        id: "a1",
        type: "subagent",
        status: "running",
        description: "Lane A: sidebar",
        agent_type: "general-purpose",
      },
      {
        id: "a2",
        type: "subagent",
        status: "running",
        description: "Lane B: cards",
        agent_type: "Explore",
      },
      {
        id: "b1",
        type: "shell",
        status: "running",
        description: "Run tests",
        command: "bun test",
      },
    ],
  },
  {
    hook_event_name: "PreToolUse",
    session_id: "parent",
    tool_name: "Bash",
  },
  {
    hook_event_name: "Stop",
    session_id: "parent",
    background_tasks: [
      {
        id: "a2",
        type: "subagent",
        status: "running",
        description: "Lane B: cards",
        agent_type: "Explore",
      },
    ],
  },
  {
    hook_event_name: "Stop",
    session_id: "parent",
    background_tasks: [],
  },
];

test("a Claude parent works on while its Stop lists subagents, which become its children", () => {
  const registry = new Registry();
  const parent = registry.get("claude", "parent");
  parent.workspace = 3;
  const hooks = parentHookRecords.map(value => new Hooks().decode(value)!);
  const observe = (index: number, seq: bigint, now: number) =>
    registry.observeHook(parent, hooks[index], seq, false, now);
  observe(0, 1n, 100);
  expect(observe(1, 2n, 200)).toBe(false);
  expect(parent.state.state).toBe("working");
  expect(parent.state.subagents).toEqual({
    running: 2,
    blocked: 0,
    waiting: true,
  });
  expect(parent.confirmStop(2n, "completed", 210)).toBe(false);
  expect(parent.state.observation.completed).toBe(0n);
  expect(parent.children_observed_at).toBe(200);
  expect(parent.background_tasks.len).toBe(1);
  const a1 = registry.find("claude", "a1")!;
  const a2 = registry.find("claude", "a2")!;
  expect(a1.parent).toBe(parent.id);
  expect(a1.workspace).toBe(parent.workspace);
  expect(a1.state.state).toBe("working");
  expect(a1.state.activity.text()).toBe("Lane A: sidebar");
  expect(a2.role.text()).toBe("Explore");
  expect(a2.observed_at).toBe(200);
  observe(2, 3n, 300);
  expect(parent.state.subagents).toEqual({
    running: 2,
    blocked: 0,
    waiting: false,
  });
  expect(observe(3, 4n, 400)).toBe(false);
  expect(parent.state.subagents).toEqual({
    running: 1,
    blocked: 0,
    waiting: true,
  });
  expect(a1.state.state).toBe("idle");
  expect(a2.state.state).toBe("working");
  observe(1, 4n, 450);
  expect(a1.state.state).toBe("idle");
  observe(4, 5n, 500);
  expect(parent.state.subagents).toEqual({
    running: 0,
    blocked: 0,
    waiting: false,
  });
  expect(a2.state.state).toBe("idle");
  expect(parent.state.observation.pending_stop).toBe(true);
  expect(parent.confirmStop(5n, "completed", 510)).toBe(true);
  expect(parent.state.state).toBe("idle");
  expect(parent.state.observation.completed).toBe(1n);
});

test("attention receipts compare normalized timestamps and leave newer input unread", () => {
  const actor = new Registry().get("codex", "s");
  actor.state.attention = "needs_input";
  actor.state.changed_at = 100;
  actor.acknowledge(0n, 99n);
  expect(actor.state.attention).toBe("needs_input");
  actor.acknowledge(0n, 100n);
  expect(actor.state.snapshot().attention).toBe("none");
});
test("a failed turn Corgi will start again keeps its agent at work, unfinished", () => {
  const registry = new Registry(),
    failed = snapshot("idle"),
    actor = registry.get("codex", failed.session);
  failed.turn = new Text("failed");
  failed.outcome = "failed";
  expect(actor.observeSnapshot(failed, false, 100, true)).toBe(false);
  expect(actor.state).toMatchObject({ state: "working", attention: "none" });
  expect(actor.state.observation.completed).toBe(0n);
  // Once it won't, the failure ends the turn as usual.
  failed.observed_at++;
  actor.observeSnapshot(failed, false, 200);
  expect(actor.state).toMatchObject({ state: "idle", attention: "finished" });
  expect(actor.state.observation).toMatchObject({ completed: 1n, outcome: "failed" });
});
