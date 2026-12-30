import { stringify } from "./json";
import { afterEach, expect, spyOn, test } from "bun:test";
import { Server } from "./server";
import { Pane, Launch } from "./runtime";
import { Terminal } from "./pane/terminal";
import { paneRequest, Worker } from "./providers/codex/observer";
import { Snapshot, Turn } from "./providers/snapshot";
import { Text } from "./providers/common";
import { Provider } from "./providers";
import * as sim from "./providers/sim";
import { Path } from "./bounded_text";
import * as codex from "./providers/codex";
import { Client as CodexClient } from "./providers/codex/socket";
import * as checklist from "./activity/checklist";
import * as tools from "./activity/tools";
import { Ended } from "./activity/background_tasks";
import * as omp from "./providers/omp";
import * as agents from "./agents";
import * as launch_service from "./launch_service";
import { Result as UsageResult } from "./usage/worker";
import { Counts } from "./usage/tokens";
import { Tokens, View as LiveUsage } from "./usage/live";
import { Model } from "./providers/model";
import { Reading } from "./usage/context_window";
import { per_session } from "./held_hooks";
import { Workspace } from "./workspace";
import {
  snapshotActor,
  missed,
  reattachFromTitle,
  retitled,
  claimPane,
  detectPane,
  hook,
  stop,
  start,
  tick,
  pause,
  unpause,
} from "./observer_service";

const id = "11111111-1111-4111-8111-111111111111";
class ObserverTerminal extends Terminal {
  private observedTitle = id;
  private observedPid = 42;
  private observedRevision = 1n;
  titleReads = 0;
  override titleInfo() {
    this.titleReads++;
    return { text: this.observedTitle, pid: this.observedPid, revision: this.observedRevision };
  }
  override get title() {
    return this.observedTitle;
  }
  set title(value: string) {
    this.observedTitle = value;
  }
  override get title_pid() {
    return this.observedPid;
  }
  set title_pid(value: number) {
    this.observedPid = value;
  }
  override get title_revision() {
    return this.observedRevision;
  }
  set title_revision(value: bigint) {
    this.observedRevision = value;
  }
}
function fixture() {
  const server = new Server("/tmp/corgi-observer-test.sock", "corgi", "test");
  const terminal = new ObserverTerminal(60, 8);
  terminal.title = id;
  terminal.title_pid = 42;
  terminal.title_revision = 1n;
  const pane = new Pane(1, terminal, "/tmp");
  pane.detection.pid = 42;
  pane.attachment.provisional.provider = "codex";
  server.runtime.panes.push(pane);
  afterEach(() => {
    stop(server);
    terminal.destroy();
  });
  return { server, pane, terminal, registry: server.runtime.conversations };
}

test("Codex title observation reads current identity once per reconciliation", () => {
  const { server, pane, terminal } = fixture();
  pane.attachment.provisional.provider = "codex";
  const worker = new Worker();
  worker.reconcile(server.runtime);
  expect(terminal.titleReads).toBe(1);
  expect(worker.requests).toMatchObject([{ pane: 1, pid: 42 }]);
  expect(worker.requests[0].prefix.text()).toBe(id);
  terminal.title_pid = 41;
  worker.reconcile(server.runtime);
  expect(worker.requests).toEqual([]);
  terminal.title_pid = 42;
  terminal.title_revision = 3n;
  terminal.title = "22222222-2222-4222-8222-222222222222";
  worker.reconcile(server.runtime);
  expect(terminal.titleReads).toBe(3);
  expect(worker.requests[0].current?.(pane)).toBe(true);
  expect(worker.requests[0].prefix.text()).toBe(terminal.title);
});

test("Codex polls panes and background conversations beyond the first batch", async () => {
  const { server, pane, terminal, registry } = fixture();
  const latest = "22222222-2222-4222-8222-222222222222";
  const latestTerminal = new ObserverTerminal(60, 8);
  const worker = new Worker();
  let name = "First title";
  const client = spyOn(CodexClient, "open").mockResolvedValue({
    close() {},
    async call(method: string, params: { threadId: string }) {
      if (method === "thread/loaded/list") return { result: { data: [id, latest], nextCursor: null } };
      if (method === "thread/read")
        return { result: { thread: { id: params.threadId, name, status: { type: "idle" } } } };
      return { result: { data: [], nextCursor: null } };
    },
  } as CodexClient);
  try {
    for (let i = 2; i <= 65; i++) {
      const other = new Pane(i, i === 65 ? latestTerminal : terminal, "/tmp");
      other.detection.pid = pane.detection.pid;
      other.attachment.provisional.provider = "codex";
      server.runtime.panes.push(other);
    }
    latestTerminal.title = latest;
    const child = registry.get("codex", "33333333-3333-4333-8333-333333333333");
    child.state.state = "working";

    worker.reconcile(server.runtime);
    expect(worker.requests).toHaveLength(64);
    await worker.run();
    expect(worker.take().some(result => result.session === latest)).toBe(false);

    worker.reconcile(server.runtime);
    worker.reconcile(server.runtime);
    await worker.run();
    const results = worker.take();
    expect(results.find(result => result.request.pane === 65)?.name.text()).toBe(name);
    expect(results.some(result => result.request.actor === child.id)).toBe(true);

    name = "Updated title";
    const updates: string[] = [];
    for (let i = 0; i < 2; i++) {
      worker.reconcile(server.runtime);
      await worker.run();
      updates.push(
        ...worker
          .take()
          .filter(result => result.session === latest)
          .map(result => result.name.text()),
      );
    }
    expect(updates).toContain(name);
  } finally {
    client.mockRestore();
    latestTerminal.destroy();
  }
});

test("foreground detection shares its title read with local reattachment", () => {
  const { server, pane, terminal, registry } = fixture();
  const actor = registry.get("codex", id);
  detectPane(server, pane, { provider: "codex", pid: 42 });
  expect(pane.attachment.actor).toBe(actor);
  expect(terminal.titleReads).toBe(1);
});

test("foreground detection checks installation again when the agent keeps its PID", async () => {
  const { server, pane } = fixture(),
    found = spyOn(launch_service, "agentRan").mockImplementation(() => {});
  try {
    for (let i = 0; i < 3; i++) detectPane(server, pane, { provider: "codex", pid: 42 });
    await new Promise(resolve => setImmediate(resolve));
    expect(found).toHaveBeenCalledTimes(3);
    expect(found).toHaveBeenLastCalledWith(server, "codex", 42);
  } finally {
    found.mockRestore();
  }
});

test("agent detection consumes a staged restore before hooks can save its state", () => {
  const { server, pane } = fixture();
  pane.manual_resume = true;
  pane.manual_command = "codex 'initial prompt'";
  pane.recovery_command = pane.manual_command;
  detectPane(server, pane, null);
  expect(pane.manual_resume).toBe(true);
  const durable = server.runtime.durable;
  detectPane(server, pane, { provider: "codex", pid: 42 });
  expect(pane.manual_resume).toBe(false);
  expect(pane.manual_command).toBeNull();
  expect(pane.recovery_command).toBeNull();
  expect(server.runtime.durable).toBeGreaterThan(durable);
});

test("a bridge claim runs the existing screen watcher without a local agent or conversation", () => {
  const { server, pane, terminal, registry } = fixture();
  pane.launch = new Launch({ provider: "codex" });
  pane.attachment.select(registry.get("codex", id));
  claimPane(server, { pane: 1, provider: "claude", owner: process.pid });
  terminal.feed("Working (esc to interrupt)");
  terminal.title = "⠋ Remote task";
  for (let i = 0; i < 3; i++) detectPane(server, pane, null);
  expect(pane.agent()).toMatchObject({ provider: "claude", state: "working", attention: "none" });
  expect(pane.detection.pid).toBe(0);
  expect(pane.attachment.actor).toBeNull();
  expect(pane.resumeLaunch()).toBeNull();
  expect(pane.account()).toBe("");
  terminal.feed("\x1b[2J\x1b[HEnter to confirm · Esc to cancel");
  for (let i = 0; i < 2; i++) detectPane(server, pane, null);
  expect(pane.agent()).toMatchObject({ state: "blocked", attention: "needs_input" });
  const generation = pane.attachment.generation;
  claimPane(server, { pane: 1, provider: "claude", owner: process.pid });
  expect(pane.attachment.generation).toBe(generation);
  hook(server, {
    pane: 1,
    provider: "claude",
    event: { hook_event_name: "SessionStart", session_id: "remote-session" },
    pid: 42,
    seq: 1n,
    background: false,
  });
  expect(pane.attachment.actor).toBeNull();
  expect(registry.find("claude", "remote-session")).toBeNull();
  claimPane(server, { pane: 1, provider: null, owner: process.pid });
  expect(pane.detection.claim).toBeNull();
  expect(pane.agent()).toMatchObject({ provider: null, state: "unknown", attention: "none" });
  expect(pane.agent().observation.completed).toBe(0n);
});

test("child settlement cannot be discarded by newer parent or sibling hooks", () => {
  const { server, pane, registry } = fixture();
  pane.detection.pid = 0;
  pane.dormant = true;
  const parent = registry.get("omp", "parent");
  pane.attachment.select(parent);
  const send = (seq: bigint, event: object) =>
    hook(server, { pane: 1, provider: "omp", event: { session: "parent", ...event }, seq, pid: 0, background: false });
  send(1n, { event: "UserPromptSubmit", turn: "parent-turn" });
  send(2n, { event: "SubagentStart", subagent: "child", subagent_name: "Audit" });
  send(5n, { event: "SubagentStart", subagent: "sibling" });
  send(4n, { event: "PreToolUse", turn: "parent-turn", tool: "read" });
  send(3n, { event: "SubagentStop", subagent: "child", outcome: "completed" });
  expect(registry.find("omp", "child")!.state.state).toBe("idle");
  expect(parent.state.last_seq).toBe(4n);
  expect(parent.state.subagents.running).toBe(1);
  send(2n, { event: "SubagentStart", subagent: "child" });
  expect(registry.find("omp", "child")!.state.state).toBe("idle");
  send(6n, { event: "SubagentStart", subagent: "child" });
  send(3n, { event: "SubagentStop", subagent: "child", outcome: "completed" });
  expect(registry.find("omp", "child")!.state.state).toBe("working");
  send(7n, { event: "SubagentStop", subagent: "child", outcome: "completed" });
  expect(registry.find("omp", "child")!.state.state).toBe("idle");
});

test("delayed child hooks cannot override a newer complete sibling list", () => {
  const { server, pane, registry } = fixture();
  pane.detection.pid = 0;
  pane.dormant = true;
  const parent = registry.get("claude", "parent");
  pane.attachment.select(parent);
  for (const id of ["a", "b"]) {
    const child = registry.get("claude", id);
    registry.linkChild(parent, child);
    child.state.state = "working";
  }
  const send = (seq: bigint, event: object) =>
    hook(server, {
      pane: 1,
      provider: "claude",
      seq,
      pid: 0,
      background: false,
      event: { session_id: "parent", ...event },
    });
  const stop = (agent_id: string, listed: string[]) => ({
    hook_event_name: "SubagentStop",
    agent_id,
    background_tasks: listed.map(id => ({ id, type: "subagent", status: "running" })),
  });
  send(4n, stop("b", ["b"]));
  send(3n, stop("a", ["a", "b"]));
  expect(registry.find("claude", "a")!.state.state).toBe("idle");
  expect(registry.find("claude", "b")!.state.state).toBe("idle");
  expect(parent.state.subagents.running).toBe(0);
  send(3n, { hook_event_name: "SubagentStart", agent_id: "a" });
  expect(registry.find("claude", "a")!.state.state).toBe("idle");
  expect(parent.state.subagents.running).toBe(0);
});

test("only a claim's live owner can replace or clear it, and owner loss returns to local detection", () => {
  const { server, pane, terminal } = fixture();
  claimPane(server, { pane: 1, provider: "codex", owner: process.pid });
  for (const provider of [null, "claude"] as const)
    expect(() => claimPane(server, { pane: 1, provider, owner: process.ppid })).toThrow("AgentClaimed");
  terminal.feed("› ");
  for (let i = 0; i < 3; i++) detectPane(server, pane, null);
  terminal.feed("\x1b[2J\x1b[H• Working (20s • esc to interrupt)\r\n› Ask Codex to do anything");
  for (let i = 0; i < 3; i++) detectPane(server, pane, null);
  expect(pane.agent().state).toBe("working");
  pane.detection.claim!.parent = -1;
  detectPane(server, pane, { provider: "claude", pid: 123 });
  expect(pane.detection.claim).toBeNull();
  expect(pane.detection.pid).toBe(123);
  expect(pane.agent().provider).toBe("claude");
  expect(pane.agent().observation.completed).toBe(0n);
  expect(pane.attachment.actor).toBeNull();
});

test("claimed screen completions retain their receipts through clear, replacement and owner loss", () => {
  const { server, pane, terminal } = fixture();
  const show = (text: string, title: string) => {
    terminal.feed("\x1b[2J\x1b[H" + text);
    terminal.title = title;
    for (let i = 0; i < 3; i++) detectPane(server, pane, null);
  };
  claimPane(server, { pane: 1, provider: "claude", owner: process.pid });
  show("Working (esc to interrupt)", "⠋ Remote task");
  show("", "✳ Ready");
  expect(pane.agent()).toMatchObject({ state: "idle", attention: "finished" });
  expect(pane.agent().observation).toMatchObject({ completed: 1n, read: 0n, source: "screen" });
  expect(server.bell_kind).toBe("finished");
  const generation = pane.attachment.generation;
  claimPane(server, { pane: 1, provider: null, owner: process.pid });
  expect(pane.attachment.generation).toBeGreaterThan(generation);
  expect(pane.agent()).toMatchObject({ provider: null, attention: "finished" });
  expect(pane.agent().observation.completed).toBe(1n);
  claimPane(server, { pane: 1, provider: "codex", owner: process.pid });
  expect(pane.agent().observation.unread()).toBe(true);
  show("Working (esc to interrupt)", "");
  expect(pane.detection.screen_worked).toBe(true);
  pane.detection.claim!.parent = -1;
  detectPane(server, pane, null);
  expect(pane.agent()).toMatchObject({ provider: null, attention: "finished" });
  expect(pane.agent().observation.completed).toBe(1n);
  expect(pane.detection.screen_worked).toBe(false);
});

test("autodetected local agents complete screen-only turns without a claim", () => {
  for (const provider of ["claude", "codex"] as const) {
    const { server, pane, terminal } = fixture();
    const job = { provider, pid: 42 };
    terminal.title = "⠋ Task";
    terminal.feed("Working (esc to interrupt)");
    for (let i = 0; i < 3; i++) detectPane(server, pane, job);
    expect(pane.agent().state).toBe("working");
    expect(pane.detection.claim).toBeNull();
    expect(pane.detection.screen_only).toBe(true);
    terminal.title = "✳ Ready";
    terminal.feed("\x1b[2J\x1b[H› ");
    for (let i = 0; i < 3; i++) detectPane(server, pane, job);
    expect(pane.agent()).toMatchObject({ state: "idle", attention: "finished" });
    expect(pane.agent().observation).toMatchObject({ completed: 1n, read: 0n, source: "screen" });
    expect(server.bell_kind).toBe("finished");
    detectPane(server, pane, null);
    detectPane(server, pane, null);
    expect(pane.agent().provider).toBeNull();
    expect(pane.agent().observation.completed).toBe(1n);
    expect(pane.agent().observation.unread()).toBe(true);
  }
});

test("identity without structured evidence keeps screen-only lifecycle on its actor", () => {
  const { server, pane, terminal, registry } = fixture();
  const actor = registry.get("codex", id),
    job = { provider: "codex" as const, pid: 42 };
  terminal.feed("Working (esc to interrupt)");
  for (let i = 0; i < 3; i++) detectPane(server, pane, job);
  expect(pane.attachment.actor).toBe(actor);
  expect(actor.state.state).toBe("working");
  terminal.feed("\x1b[2J\x1b[H› ");
  for (let i = 0; i < 3; i++) detectPane(server, pane, job);
  expect(actor.state).toMatchObject({ state: "idle", attention: "finished", last_seq: 0n });
  expect(actor.state.observation.completed).toBe(1n);
  expect(pane.attachment.provisional.observation.completed).toBe(0n);
  expect(server.bell_kind).toBe("finished");
});

test("expired structured evidence permits screen status but never switches to inferred completion", () => {
  const { server, pane, terminal, registry } = fixture();
  const actor = registry.get("codex", id),
    job = { provider: "codex" as const, pid: 42 };
  actor.state.last_seq = 100n;
  actor.state.observation.source = "protocol";
  const show = (text: string) => {
    terminal.feed("\x1b[2J\x1b[H" + text);
    for (let i = 0; i < 3; i++) detectPane(server, pane, job);
  };
  show("› ");
  expect(pane.detection.structured).toBe(true);
  show("Working (esc to interrupt)");
  expect(actor.state.state).toBe("working");
  show("› ");
  expect(actor.state.state).toBe("idle");
  expect(actor.state.observation.completed).toBe(0n);
  expect(pane.detection.screen_worked).toBe(false);
  expect(server.bell_kind).toBe("none");
});

test("claims reject missing panes, dead owners and ended terminals", () => {
  const { server, terminal } = fixture();
  expect(() => claimPane(server, { pane: 2, provider: "claude", owner: process.pid })).toThrow("NoPane");
  for (const owner of [0, 1, 2147483647])
    expect(() => claimPane(server, { pane: 1, provider: "claude", owner })).toThrow("InvalidOwner");
  terminal.exited = true;
  expect(() => claimPane(server, { pane: 1, provider: "claude", owner: process.pid })).toThrow("PaneExited");
});

test("Codex claims cannot reattach local conversation identity from a remote title", () => {
  const { server, pane, registry } = fixture();
  registry.get("codex", id);
  claimPane(server, { pane: 1, provider: "codex", owner: process.pid });
  reattachFromTitle(server, pane, "codex", 42);
  for (let i = 0; i < 3; i++) detectPane(server, pane, { provider: "codex", pid: 42 });
  expect(pane.attachment.actor).toBeNull();
  expect(pane.agent().sessionId()).toBe("");
});

test("Codex selection rejects delayed ABA observations while detached actors remain addressable", () => {
  const { server, pane, terminal, registry } = fixture();
  const snapshot = new Snapshot(paneRequest(pane, new Text(id), terminal.title_revision), id, "working");
  const actor = snapshotActor(server, "codex", snapshot)!;
  snapshot.request.generation = pane.attachment.generation;
  terminal.title = `codex | ${id} | Working`;
  expect(snapshotActor(server, "codex", snapshot)).toBe(actor);
  pane.attachment.select(registry.get("codex", "22222222-2222-4222-8222-222222222222"));
  pane.attachment.select(actor);
  expect(snapshotActor(server, "codex", snapshot)).toBeNull();
  snapshot.request.generation = pane.attachment.generation;
  terminal.title = id;
  terminal.title_revision = terminal.title_revision + 2n;
  expect(snapshotActor(server, "codex", snapshot)).toBeNull();
  snapshot.request = paneRequest(pane, new Text(id), terminal.title_revision);
  expect(snapshotActor(server, "codex", snapshot)).toBe(actor);
  snapshot.request.actor = actor.id;
  pane.attachment.detach();
  terminal.exited = true;
  expect(snapshotActor(server, "codex", snapshot)).toBe(actor);
});

test("local Codex reattachment requires current unambiguous identity and preserves observations", () => {
  const { server, pane, terminal, registry } = fixture();
  const actor = registry.get("codex", id);
  actor.state.setName("App server name");
  actor.state.state = "working";
  actor.state.metadata_protocol_at = 123;
  actor.state.observation.source = "protocol";
  actor.state.observation.completed = 2n;
  actor.state.observation.read = 1n;
  const before = stringify(actor.state);
  terminal.title_pid = 41;
  reattachFromTitle(server, pane, "codex", 42);
  expect(pane.attachment.actor).toBeNull();
  terminal.title_pid = 42;
  reattachFromTitle(server, pane, "codex", 42);
  expect(pane.attachment.actor).toBe(actor);
  expect(stringify(actor.state)).toBe(before);
  expect(pane.attachment.knows(actor.id)).toBe(true);
  const generation = pane.attachment.generation;
  reattachFromTitle(server, pane, "codex", 42);
  expect(pane.attachment.generation).toBe(generation);
  pane.attachment.detach();
  registry.get("codex", "11111111-1111-4111-8111-111111111112");
  terminal.title = "11111111-1111-4111-8111-11111...";
  reattachFromTitle(server, pane, "codex", 42);
  expect(pane.attachment.actor).toBeNull();
  terminal.title = "22222222-2222-4222-8222-222222222222";
  reattachFromTitle(server, pane, "codex", 42);
  expect(pane.attachment.actor).toBeNull();
  terminal.title = id;
  terminal.exited = true;
  reattachFromTitle(server, pane, "codex", 42);
  expect(pane.attachment.actor).toBeNull();
});

test("a Codex side conversation in the title leaves the pane on the conversation it forked", () => {
  const { server, pane, terminal, registry } = fixture();
  const fork = "33333333-3333-4333-8333-333333333333",
    next = "44444444-4444-4444-8444-444444444444",
    gone = "55555555-5555-4555-8555-555555555555";
  const main = registry.get("codex", id);
  const show = (session: string) => {
    terminal.title = `codex | ${session} | project`;
    terminal.title_revision++;
    retitled(server.runtime, pane, "codex", codex.titleSession(terminal.title));
  };
  const request = () => paneRequest(pane, codex.titleSession(terminal.title)!, terminal.title_revision);
  const observe = (session: string, ephemeral: boolean) => {
    const snapshot = new Snapshot(request(), session, "idle");
    snapshot.ephemeral = ephemeral;
    return snapshotActor(server, "codex", snapshot);
  };
  pane.attachment.select(main);
  show(id);
  show(fork);
  expect(pane.attachment.actor).toBe(main);
  expect(observe(fork, true)).toBeNull();
  expect(pane.attachment).toMatchObject({ actor: main, side: true });
  expect(registry.find("codex", fork)).toBeNull();
  const worker = new Worker();
  worker.reconcile(server.runtime);
  expect(worker.requests.map(r => [r.pane, r.actor, r.prefix.text()])).toEqual([[0, main.id, id]]);
  missed(server, "codex", { ...request(), session: pane.agent().sessionId() });
  expect(pane.attachment.actor).toBe(main);

  show(id);
  expect(pane.attachment).toMatchObject({ actor: main, side: false });
  // A new thread replaces the conversation once the observer reads it.
  show(next);
  expect(pane.attachment.actor).toBe(main);
  const started = observe(next, false)!;
  expect(started.state.sessionId()).toBe(next);
  expect(pane.attachment.actor).toBe(started);
  // A known conversation in the title takes over at once.
  show(id);
  reattachFromTitle(server, pane, "codex", 42);
  expect(pane.attachment.actor).toBe(main);
  // So does no conversation, when the daemon doesn't have the thread.
  show(gone);
  expect(pane.attachment.actor).toBe(main);
  missed(server, "codex", { ...request(), session: pane.agent().sessionId() });
  expect(pane.attachment.actor).toBeNull();
});

test("transcript checklists cannot replace newer hooks and stay with their own conversation", async () => {
  const { server, pane, terminal, registry } = fixture();
  terminal.exited = true;
  const actor = registry.get("omp", "todo-parent"),
    child = registry.get("omp", "todo-child");
  registry.linkChild(actor, child);
  pane.attachment.select(actor);
  const workers = start(server);
  workers.transcripts.stop();
  workers.usage.stop();
  workers.summaries.stop();
  for (const { observer } of workers.observers.values()) observer.stop();
  workers.observers.clear();
  workers.settling = 1;
  const phases = [{ name: "Live", tasks: [{ content: "Current", status: "in_progress" }] }];
  actor.observeHook(omp.decode({ event: "Todos", session: "todo-parent", todos: { phases } }), 1n, false, 2000);
  const live = actor.checklist;
  const apply = async (id: number, at: number, items: checklist.Item[]) => {
    const result = new UsageResult();
    result.actor = id;
    result.checklist = new checklist.List(items, false, at);
    workers.usage.results.push(result);
    await tick(server);
  };
  await apply(actor.id, 1000, []);
  expect(actor.checklist).toBe(live);
  await apply(actor.id, 3000, [...live.items]);
  expect(actor.checklist.at).toBe(3000);
  await apply(actor.id, 2500, []);
  expect(actor.checklist.items).toEqual(live.items);
  await apply(child.id, 3000, [{ text: "Independent", status: "blocked", group: "Child" }]);
  expect(child.checklist.items[0].group).toBe("Child");
  expect(actor.checklist.items).toEqual(live.items);
  await apply(actor.id, 4000, []);
  expect(actor.checklist.items).toEqual([]);
  expect(actor.checklist.at).toBe(4000);
  await apply(actor.id, 3500, [...live.items]);
  expect(actor.checklist.items).toEqual([]);
});

test("meter samples keep their own order across hooks and transcripts", async () => {
  afterEach(
    Provider.register({
      ...sim.adapter,
      context: v => (v instanceof Reading ? { session: id, reading: v } : null),
    }),
  );
  const { server, registry, pane } = fixture();
  pane.detection.pid = 0;
  pane.attachment.select(registry.get(sim.sim, "other"));
  const send = (seq: bigint, event: object) =>
    hook(server, { provider: sim.sim, pane: 1, pid: 0, background: false, seq, event });
  const reading = (used: bigint, at = 0) => Object.assign(new Reading(), { used, window: 100n, at });
  send(3000n, { session_id: id, hook_event_name: "UserPromptSubmit" });
  for (let i = 0; i <= per_session; i++) send(4000n + BigInt(i), reading(20n));
  send(5020n, reading(25n));
  send(5010n, reading(50n));
  expect(pane.attachment.hook_seq).toBe(0n);
  expect(registry.find(sim.sim, id)).toBeNull();
  const selection = new Snapshot(
    { pane: pane.id, pid: 0, generation: pane.attachment.generation, actor: 0 },
    id,
    "idle",
  );
  selection.lifecycle = false;
  const actor = snapshotActor(server, sim.sim, selection)!;
  expect(actor.context.used).toBe(25n);
  expect(actor.state.state).toBe("working");
  expect(actor.state.last_seq).toBe(3000n);
  const poll = async (sample: Reading) => {
    const result = new UsageResult();
    result.actor = actor.id;
    result.context = sample;
    start(server).usage.results.push(result);
    await pause(server);
  };
  await poll(new Reading());
  await poll(reading(60n, 5));
  expect(actor.context.used).toBe(25n);
  await poll(reading(10n, 7));
  await poll(reading(12n, 7));
  send(6999n, reading(80n));
  expect(actor.context.used).toBe(12n);
  send(7001n, reading(11n));
  expect(actor.context.used).toBe(11n);
  await poll(reading(13n, 7));
  expect(actor.context.used).toBe(11n);
});

test("local Codex identity attaches without lifecycle authority and admits only matching hooks", () => {
  const { server, pane, terminal, registry } = fixture();
  const request = paneRequest(pane, new Text(id), terminal.title_revision);
  const identity = new Snapshot(request, id, "unknown");
  identity.lifecycle = false;
  identity.transcript = new Path("/tmp/rollout.jsonl");
  const actor = snapshotActor(server, "codex", identity)!;
  actor.observeSnapshot(identity, false, 100);
  expect(pane.attachment.actor).toBe(actor);
  expect(actor.state.last_seq).toBe(0n);
  expect(actor.authoritative(100)).toBe(false);
  const event = codex.adapter.hook({ hook_event_name: "UserPromptSubmit", session_id: id, turn_id: "turn" })!;
  const watcher = codex.adapter.watch("");
  const route = watcher.route(event as any, 1, session => (session === id ? 1 : null))!;
  expect(route.binds).toBe(false);
  expect(registry.routeHook(pane.attachment, "codex", event, route.binds)).toBe(actor);
  expect(registry.routeHook(pane.attachment, "codex", { ...event, session: "other" }, false)).toBeNull();
  actor.observeHook(event, 101n, false, 101);
  expect(actor.state.state).toBe("working");
  const before = stringify(actor.state);
  identity.observed_at = 200;
  actor.observeSnapshot(identity, false, 200);
  expect(stringify(actor.state)).toBe(before);
  terminal.title_revision++;
  expect(snapshotActor(server, "codex", identity)).toBeNull();
});
/** A pane showing a conversation in a workspace no one watches. `poll` applies
 * one usage result, and says whether it counted as a change to show and to save. */
function counted(provider: Provider = "claude") {
  const { server, pane, terminal, registry } = fixture(),
    { runtime } = server,
    workspace = new Workspace(1, "/tmp"),
    actor = registry.get(provider, "counted"),
    workers = start(server);
  terminal.exited = true;
  runtime.workspaces.items.push(workspace);
  actor.workspace = workspace.id;
  pane.attachment.select(actor);
  workers.transcripts.stop();
  workers.usage.stop();
  workers.summaries.stop();
  for (const { observer } of workers.observers.values()) observer.stop();
  workers.observers.clear();
  const poll = async (fields: Partial<UsageResult> = {}) => {
    const { revision, durable } = runtime;
    // Every tick is due, however soon after the last.
    workers.detected = 0;
    workers.usage.results.push(
      Object.assign(
        new UsageResult(),
        { actor: actor.id, workspace: workspace.id, since: workspace.away.since },
        fields,
      ),
    );
    await tick(server);
    expect(runtime.revision !== revision).toBe(runtime.durable !== durable);
    return runtime.durable !== durable;
  };
  return { server, pane, registry, workspace, actor, poll };
}
type Counted = ReturnType<typeof counted>;
const model = (name: string) => new Model({ id: new Text(name) }),
  reading = (fields: Partial<Reading>) => Object.assign(new Reading(), fields),
  progress = (fields: Partial<tools.View>) => Object.assign(new tools.View(), fields),
  ended = (...ids: string[]) => {
    const list = new Ended();
    for (const shell of ids) list.add(shell);
    return list;
  };
/** What a transcript says on one pass and then the next, made anew each time as
 * the worker makes them, and what the conversation shows for the second. */
const news: {
  name: string;
  provider?: Provider;
  setup?: (f: Counted) => void;
  before?: () => Partial<UsageResult>;
  after: () => Partial<UsageResult>;
  shows: (f: Counted) => unknown;
  as: unknown;
}[] = [
  {
    name: "another model",
    before: () => ({ model: model("one") }),
    after: () => ({ model: model("two") }),
    shows: f => f.actor.model.id.text(),
    as: "two",
  },
  {
    name: "more tokens",
    before: () => ({ live: new LiveUsage({ known: true, tokens: new Tokens({ output: 5n }) }) }),
    after: () => ({ live: new LiveUsage({ known: true, tokens: new Tokens({ output: 6n }) }) }),
    shows: f => f.actor.live_usage.tokens.output,
    as: 6n,
  },
  {
    name: "a quieter last few minutes",
    before: () => ({ live: new LiveUsage({ known: true, recent_tokens: 5n }) }),
    after: () => ({ live: new LiveUsage({ known: true, recent_tokens: 0n }) }),
    shows: f => f.actor.live_usage.recent_tokens,
    as: 0n,
  },
  {
    name: "a fuller context",
    before: () => ({ context: reading({ used: 60n, window: 100n, at: 5 }) }),
    after: () => ({ context: reading({ used: 61n, window: 100n, at: 5 }) }),
    shows: f => f.actor.context.used,
    as: 61n,
  },
  {
    name: "where its model compacts",
    before: () => ({ context: reading({ model: model("one") }) }),
    after: () => ({ context: reading({ model: model("one"), auto_compaction: 80n }) }),
    shows: f => f.registry.compaction_points.get("one"),
    as: 80n,
  },
  {
    name: "a finished checklist item",
    before: () => ({ checklist: new checklist.List([{ text: "Ship", status: "active", group: "" }], false, 1000) }),
    after: () => ({ checklist: new checklist.List([{ text: "Ship", status: "done", group: "" }], false, 2000) }),
    shows: f => f.actor.checklist.items[0].status,
    as: "done",
  },
  {
    name: "a finished turn's tool",
    provider: "codex",
    setup: f => {
      f.actor.state.state = "working";
      f.actor.state.setTurn("turn");
    },
    before: () => ({ progress: progress({ turn: new Text("turn"), running: 1 }) }),
    after: () => ({ progress: progress({ turn: new Text("turn"), running: 1, ended: true }) }),
    shows: f => f.actor.state.tool_active,
    as: false,
  },
  {
    name: "a turn after a pause",
    provider: sim.sim,
    setup: f => {
      // Its process still runs, so only the transcript ends the pause.
      afterEach(Provider.register({ ...sim.adapter, conversation: { holds: () => true } }));
      f.actor.pause(1000n, true);
    },
    before: () => ({ spoke_at: 1 }),
    after: () => ({ spoke_at: 2 }),
    shows: f => f.actor.state.paused,
    as: false,
  },
  {
    name: "one of two background shells ending",
    setup: f => {
      f.actor.shells.items = [new Text("one"), new Text("two")];
    },
    after: () => ({ ended: ended("one") }),
    shows: f => f.actor.shells.slice().map(shell => shell.text()),
    as: ["two"],
  },
  {
    name: "a new name",
    before: () => ({ name: new Text("Old") }),
    after: () => ({ name: new Text("New") }),
    shows: f => f.actor.state.displayName(),
    as: "New",
  },
  {
    name: "a new phase of work",
    provider: "omp",
    setup: f => {
      f.actor.state.state = "working";
    },
    before: () => ({ update: new Text("Reading"), update_at: 1000 }),
    after: () => ({ update: new Text("Writing"), update_at: 2000 }),
    shows: f => f.actor.activity_timeline.points.map(point => point.label.text()),
    as: ["Reading", "Writing"],
  },
];
test.each(news)("a usage result with $name is a change, and one that repeats it is not", async item => {
  const f = counted(item.provider),
    before = item.before ?? (() => ({}));
  item.setup?.(f);
  await f.poll(before());
  expect(await f.poll(before())).toBe(false);
  expect(item.shows(f)).not.toEqual(item.as);
  expect(await f.poll(item.after())).toBe(true);
  expect(item.shows(f)).toEqual(item.as);
  expect(await f.poll(item.after())).toBe(false);
});
/** Conversations with one model. `pass` applies what each transcript says, that it last
 * compacted at a size or, at 0n, never, and says which of them counted as a change. */
function sharing() {
  const f = counted(),
    /** Another conversation a pane shows, without which it would be forgotten. */
    shown = (session: string) => {
      const pane = new Pane(f.server.runtime.panes.length + 1, f.pane.terminal, "/tmp"),
        actor = f.registry.get("claude", session);
      pane.attachment.select(actor);
      f.server.runtime.panes.push(pane);
      return actor;
    },
    ids = [f.actor.id, shown("second").id];
  return {
    ...f,
    shown,
    learned: () => f.registry.compaction_points.get("one"),
    pass: async (...sizes: bigint[]) => {
      const changes: boolean[] = [];
      for (const [i, auto_compaction] of sizes.entries())
        changes.push(await f.poll({ actor: ids[i], context: reading({ model: model("one"), auto_compaction }) }));
      return changes;
    },
  };
}
test("conversations that compacted at different sizes stop changing what their model learned", async () => {
  const f = sharing();
  expect(await f.pass(80n, 90n)).toEqual([true, true]);
  for (let i = 0; i < 3; i++) {
    expect(await f.pass(80n, 90n)).toEqual([false, false]);
    expect(f.learned()).toBe(90n);
  }
});
test("a new compaction in either conversation is what their model learned last", async () => {
  const f = sharing();
  await f.pass(80n, 90n);
  expect(await f.pass(70n, 90n)).toEqual([true, false]);
  expect(f.learned()).toBe(70n);
  expect(await f.pass(70n, 95n)).toEqual([false, true]);
  expect(f.learned()).toBe(95n);
  // A transcript read afresh has no compaction yet, which is no news of the model.
  expect(await f.pass(0n, 95n)).toEqual([false, false]);
  expect(f.learned()).toBe(95n);
});
test("a conversation that never compacted shows the size its model learned last", async () => {
  const f = sharing(),
    fresh = f.shown("fresh"),
    limit = () => fresh.context.view(f.registry.compaction_points).compacts_at,
    say = () => f.poll({ actor: fresh.id, context: reading({ model: model("one"), used: 5n, window: 100n, at: 5 }) });
  await say();
  expect(limit()).toBe(0n);
  await f.pass(80n, 90n);
  await say();
  expect(limit()).toBe(90n);
  await f.pass(70n, 90n);
  expect(limit()).toBe(70n);
});
test("a compaction read before its model is known is learned once the model is", async () => {
  const f = counted();
  await f.poll({ context: reading({ auto_compaction: 80n }) });
  expect(await f.poll({ context: reading({ model: model("one"), auto_compaction: 80n }) })).toBe(true);
  expect(f.registry.compaction_points.get("one")).toBe(80n);
});
test("every token counted while away is a change, the same count twice too", async () => {
  const f = counted(),
    delta = () => new Counts({ input: 3n, tokens_known: true });
  await f.poll();
  expect(await f.poll()).toBe(false);
  expect(await f.poll({ delta: delta() })).toBe(true);
  expect(await f.poll({ delta: delta() })).toBe(true);
  expect(f.workspace.away.counts.input).toBe(6n);
  expect(await f.poll({ delta: new Counts({ tools: 1n }) })).toBe(true);
  expect(f.workspace.away.counts.tools).toBe(1n);
});
test.each([
  ["working", "working"],
  ["done", "idle"],
] as const)("a %s transcript that goes on in a new session is a change where its pane follows it", async (was, is) => {
  const f = counted();
  f.actor.state.state = was;
  await f.poll();
  expect(await f.poll()).toBe(false);
  expect(await f.poll({ continued: new Text("next") })).toBe(true);
  expect(f.pane.agent().sessionId()).toBe("next");
  expect(f.pane.agent().state).toBe(is);
  expect<string>(f.actor.state.state).toBe("done");
});
/** A conversation no pane shows any more, and one waiting to be resumed that it may go on in. */
function detached() {
  const f = counted();
  f.pane.attachment.select(f.registry.get("claude", "other"));
  f.pane.resume_hint.provider = "claude";
  f.pane.resume_hint.session = new Text("next");
  return f;
}
test("a transcript that goes on in a new session is a change with no pane showing the old one", async () => {
  const f = detached(),
    go = () => f.poll({ continued: new Text("next") });
  await f.poll();
  expect(await f.poll()).toBe(false);
  expect(await go()).toBe(true);
  expect(f.registry.find("claude", "next")?.workspace).toBe(f.workspace.id);
  expect(f.pane.agent().sessionId()).toBe("other");
  expect(await go()).toBe(false);
});
test("a transcript that goes on in a session already known is a change when that session takes its state", async () => {
  const f = detached(),
    next = f.registry.get("claude", "next");
  next.workspace = f.workspace.id;
  f.actor.state.state = "working";
  await f.poll();
  expect(await f.poll()).toBe(false);
  const go = await f.poll({ continued: new Text("next") });
  expect(next.state.state).toBe("working");
  expect(go).toBe(true);
});
test("pausing for a handoff applies the usage counted since the last tick", async () => {
  const { server, pane, terminal, registry } = fixture();
  terminal.exited = true;
  const workspace = new Workspace(1, "/tmp"),
    actor = registry.get("claude", "away-usage");
  server.runtime.workspaces.items.push(workspace);
  actor.workspace = workspace.id;
  pane.attachment.select(actor);
  const workers = start(server);
  workers.transcripts.stop();
  workers.usage.stop();
  workers.summaries.stop();
  for (const { observer } of workers.observers.values()) observer.stop();
  workers.observers.clear();
  const result = new UsageResult();
  result.actor = actor.id;
  result.workspace = workspace.id;
  result.since = workspace.away.since;
  result.delta = new Counts({ input: 10n, output: 1n, tokens_known: true });
  workers.usage.results.push(result);
  await pause(server);
  expect(workspace.away.counts.input).toBe(10n);
  expect(workspace.away.counts.output).toBe(1n);
  expect(workers.usage.capture()).toEqual([]);
  unpause(server);
  expect(workers.usage.paused).toBe(false);
});
test("a handoff whose usage results fail to apply leaves both workers running", async () => {
  const { server, pane, terminal, registry } = fixture();
  terminal.exited = true;
  const workspace = new Workspace(1, "/tmp"),
    actor = registry.get("claude", "bad-continuation");
  server.runtime.workspaces.items.push(workspace);
  actor.workspace = workspace.id;
  pane.attachment.select(actor);
  const workers = start(server);
  workers.transcripts.stop();
  workers.usage.stop();
  workers.summaries.stop();
  for (const { observer } of workers.observers.values()) observer.stop();
  workers.observers.clear();
  const result = new UsageResult();
  result.actor = actor.id;
  result.workspace = workspace.id;
  result.since = workspace.away.since;
  // A transcript can name a continuation that is not a session.
  result.continued = new agents.Text("bad\x01session");
  workers.usage.results.push(result);
  await expect(pause(server)).rejects.toThrow("InvalidSession");
  expect(workers.usage.pausing || workers.usage.paused).toBe(false);
  expect(workers.summaries.pausing || workers.summaries.paused).toBe(false);
});

test("hooks sent before a pane knows its Codex conversation catch it up once it does", () => {
  const { server, pane, terminal, registry } = fixture();
  const job = { provider: "codex" as const, pid: 42 },
    detect = (screen: string) => {
      terminal.feed("\x1b[2J\x1b[H" + screen);
      for (let i = 0; i < 3; i++) detectPane(server, pane, job);
    },
    send = (seq: bigint, name: string) =>
      hook(server, {
        pane: 1,
        provider: "codex",
        event: { hook_event_name: name, session_id: id, turn_id: "turn" },
        seq,
        pid: 42,
        background: false,
      });
  detect("Working (esc to interrupt)");
  send(1n, "UserPromptSubmit");
  expect(registry.find("codex", id)).toBeNull();
  expect(start(server).held.size).toBe(1);
  detect("Working (esc to interrupt)");
  const identity = new Snapshot(paneRequest(pane, new Text(id), terminal.title_revision), id, "unknown");
  identity.lifecycle = false;
  const actor = snapshotActor(server, "codex", identity)!;
  expect(actor.state).toMatchObject({ state: "working", last_seq: 1n, observation: { source: "hook" } });
  expect(actor.state.turnId()).toBe("turn");
  expect(start(server).held.size).toBe(0);
  // Its hooks speak for it now, so an idle-looking screen doesn't end the turn.
  detect("› ");
  expect(actor.state.state).toBe("working");
  expect(actor.state.observation.completed).toBe(0n);
  send(5n, "Stop");
  expect(actor.state.observation.pending_stop).toBe(true);
});

/** A Codex pane whose title names `id` before Corgi knows that conversation. */
function untitled() {
  const { server, pane, terminal } = fixture();
  const job = { provider: "codex" as const, pid: 42 };
  return {
    server,
    pane,
    detect(screen: string) {
      terminal.feed("\x1b[2J\x1b[H" + screen);
      for (let i = 0; i < 3; i++) detectPane(server, pane, job);
    },
    send(seq: bigint, name: string, turn = "turn") {
      hook(server, {
        pane: 1,
        provider: "codex",
        event: { hook_event_name: name, session_id: id, turn_id: turn },
        seq,
        pid: 42,
        background: false,
      });
    },
    snapshot(state: "idle" | "unknown") {
      const request = paneRequest(pane, new Text(id), terminal.title_revision);
      return new Snapshot(request, id, state);
    },
  };
}
const micros = () => BigInt(Date.now() * 1000);

test("a resumed Codex conversation's hooks sent before its title leave its last turn as history", () => {
  const { server, detect, send, snapshot } = untitled();
  detect("› ");
  send(micros() - 1000n, "SessionStart");
  detect("› ");
  const read = snapshot("idle");
  read.turn = new Turn("earlier");
  read.outcome = "completed";
  const actor = snapshotActor(server, "codex", read)!;
  expect(actor.observeSnapshot(read, false, Date.now() * 1000)).toBe(false);
  expect(actor.state).toMatchObject({ state: "idle", attention: "none", observation: { completed: 0n } });
  expect(actor.state.turnId()).toBe("earlier");
});

test("a first Codex turn the screen saw finish before its title counts once", () => {
  const { server, pane, detect, send, snapshot } = untitled();
  const sent = micros();
  detect("› ");
  send(sent - 3000n, "SessionStart");
  send(sent - 2000n, "UserPromptSubmit");
  detect("Working (esc to interrupt)");
  send(sent - 1000n, "Stop");
  detect("› ");
  expect(pane.attachment.provisional.observation.completed).toBe(1n);
  const read = snapshot("unknown");
  read.lifecycle = false;
  const actor = snapshotActor(server, "codex", read)!;
  expect(actor.state).toMatchObject({ state: "idle", observation: { completed: 1n, pending_stop: false } });
  detect("› ");
  expect(actor.state).toMatchObject({ state: "idle", observation: { completed: 1n } });
  // A hook sent after the screen saw that turn finish still catches the pane up.
  send(micros() + 1n, "UserPromptSubmit", "next");
  detect("› ");
  const next = snapshot("unknown");
  next.lifecycle = false;
  expect(snapshotActor(server, "codex", next)).toBe(actor);
  expect(actor.state).toMatchObject({ state: "working", observation: { completed: 1n, source: "hook" } });
  expect(actor.state.turnId()).toBe("next");
});

test("UserPromptSubmit raises a conversation in recent_order while stop, tool and continuation events do not", () => {
  const server = new Server("/tmp/corgi-observer-test.sock", "corgi", "test");
  const ws = new Workspace(1, "/tmp", "demo");
  server.runtime.workspaces.items.push(ws);
  const make = () => {
    const id = ws.model.newTab("");
    const pane = new Pane(id, Terminal.create(20, 4), ws.cwd);
    server.runtime.panes.push(pane);
    return pane;
  };
  const first = make(),
    second = make();
  try {
    const firstActor = server.runtime.conversations.get("claude", "session-1"),
      secondActor = server.runtime.conversations.get("claude", "session-2");
    first.attachment.select(firstActor);
    second.attachment.select(secondActor);
    server.runtime.raiseEntered();
    expect(ws.recent_order.slice()).toEqual([{ pane: second.id }, { pane: first.id }]);
    const now = micros();
    // Non-prompt hooks leave recent_order untouched.
    for (const [offset, hook_event_name] of [
      [1n, "PreToolUse"],
      [2n, "Stop"],
      [3n, "PreCompact"],
    ] as const) {
      hook(server, {
        provider: "claude",
        pane: first.id,
        pid: 1,
        seq: now + offset,
        event: { session_id: "session-1", hook_event_name, tool_name: "Bash" },
        background: false,
      });
    }
    expect(ws.recent_order.slice()).toEqual([{ pane: second.id }, { pane: first.id }]);
    // A user message bubbles the conversation to the top.
    hook(server, {
      provider: "claude",
      pane: first.id,
      pid: 1,
      seq: now + 10n,
      event: { session_id: "session-1", hook_event_name: "UserPromptSubmit" },
      background: false,
    });
    expect(ws.recent_order.slice()).toEqual([{ pane: first.id }, { pane: second.id }]);
    // A duplicate/old sequence does not reorder.
    hook(server, {
      provider: "claude",
      pane: second.id,
      pid: 2,
      seq: now + 20n,
      event: { session_id: "session-2", hook_event_name: "UserPromptSubmit" },
      background: false,
    });
    expect(ws.recent_order.slice()).toEqual([{ pane: second.id }, { pane: first.id }]);
    hook(server, {
      provider: "claude",
      pane: first.id,
      pid: 1,
      seq: now + 5n,
      event: { session_id: "session-1", hook_event_name: "UserPromptSubmit" },
      background: false,
    });
    expect(ws.recent_order.slice()).toEqual([{ pane: second.id }, { pane: first.id }]);
  } finally {
    server.runtime.destroy();
  }
});

test("Antigravity live screen progress feeds summaries without ping-ponging with unchanged transcript polls", async () => {
  const { server, pane, terminal } = fixture(),
    agySession = "221da90c-20f4-462d-a39e-15edf4499261",
    job = { provider: "antigravity" as const, pid: 42 },
    composer = "────────────\r\n>\r\n────────────",
    tip = "└ Tip: Use /help to see all commands.";
  const workspace = new Workspace(1, "/tmp");
  server.runtime.workspaces.items.push(workspace);
  const actor = server.runtime.conversations.get("antigravity", agySession);
  pane.attachment.select(actor);
  actor.workspace = workspace.id;
  hook(server, {
    pane: pane.id,
    provider: "antigravity",
    event: { hookEventName: "PreInvocation", conversationId: agySession, initialNumSteps: 7, invocationNum: 0 },
    seq: 1n,
    pid: 42,
    background: false,
  });
  const show = (screen: string) => {
    terminal.feed("\x1b[2J\x1b[H" + screen);
    detectPane(server, pane, job);
  };
  const live = "Event listener binding logic attaches triggers.";
  show(`⠋ ${live}\r\n${tip}\r\n${composer}\r\nesc to cancel`);
  show(`⠙ ${live}\r\n${tip}\r\n${composer}\r\nesc to cancel`);
  const workers = start(server),
    slot = workers.summaries.slots.find(s => s?.request.actor === actor.id)!;
  expect(slot).toBeDefined();
  expect(slot.commentary.text()).toBe("Latest agent update: " + live);
  expect(actor.state.activity.text()).toBe(live);

  // The transcript can deliver an older, previously unseen update while the spinner is live.
  const older = new UsageResult();
  older.actor = actor.id;
  older.workspace = actor.workspace;
  older.progress = new tools.View();
  older.progress.turn = new Text(actor.state.turnId());
  older.progress.evidence = new Text("Recent completed tools (oldest to newest):\nread_file: src/index.css\n");
  older.progress.commentary = new Text("Latest agent update: Earlier transcript summary.");
  // show() drives foreground detection explicitly for this fixture’s synthetic PTY.
  spyOn(pane, "detectionDue").mockReturnValue(false);
  const pollTranscript = async () => {
    workers.detected = 0;
    workers.usage.results.push(older);
    await tick(server);
  };
  await pollTranscript();
  expect(slot.commentary.text()).toBe("Latest agent update: " + live);

  const nextLive = "Verifying viewport-width units across mobile gutters.";
  show(`⠹ ${nextLive}\r\n${tip}\r\n${composer}\r\nesc to cancel`);
  // A transcript poll during the first unconfirmed frame of a new live line must not revert commentary.
  await pollTranscript();
  expect(slot.commentary.text()).toBe("Latest agent update: " + live);
  show(`⠸ ${nextLive}\r\n${tip}\r\n${composer}\r\nesc to cancel`);
  expect(slot.commentary.text()).toBe("Latest agent update: " + nextLive);

  // Another poll with the same older transcript commentary must not clobber the newer live screen progress.
  await pollTranscript();
  expect(slot.commentary.text()).toBe("Latest agent update: " + nextLive);
  expect(slot.request.evidence.text()).toContain("read_file: src/index.css");
  expect(slot.request.evidence.text()).toContain(nextLive);

  show(`⠸ Thinking...\r\n${composer}\r\nesc to cancel`);
  await pollTranscript();
  expect(slot.commentary.text()).toBe("Latest agent update: Earlier transcript summary.");
});

/** Each ringing call to `server.attention`, with the state it rang for. */
function rings(server: Server) {
  const spy = spyOn(server, "attention");
  afterEach(() => spy.mockRestore());
  return () => spy.mock.calls.filter(([ding]) => ding).map(([, state]) => state);
}

function observedCodex() {
  const { server, pane, terminal, registry } = fixture();
  terminal.exited = true;
  const actor = registry.get("codex", id);
  pane.attachment.select(actor);
  const workers = start(server);
  workers.transcripts.stop();
  workers.usage.stop();
  workers.summaries.stop();
  for (const { observer } of workers.observers.values()) observer.stop();
  workers.observers.clear();
  workers.settling = 1;
  const queue: Snapshot[] = [];
  workers.observers.set("codex\0", {
    provider: "codex",
    account: "",
    observer: {
      running: true,
      stopping: false,
      reconcile() {},
      run: async () => {},
      take: () => queue.splice(0),
      takeMissed: () => [],
      stop() {},
    },
  });
  let at = Date.now() * 1000;
  const rang = rings(server),
    observe = async (state: "idle" | "working" | "blocked", turn = "turn-1", outcome: Snapshot["outcome"] = null) => {
      const snapshot = new Snapshot(
        { pane: pane.id, pid: 42, generation: pane.attachment.generation, actor: actor.id },
        id,
        state,
      );
      snapshot.turn = new Turn(turn);
      snapshot.outcome = outcome;
      snapshot.observed_at = at += 1000;
      queue.push(snapshot);
      await tick(server);
    };
  return { server, pane, terminal, actor, observe, rang };
}

test("a Codex question first reported by a hook stays quiet when snapshots disagree", async () => {
  const { server, actor, observe, rang } = observedCodex();
  await observe("working");
  hook(server, {
    pane: 1,
    provider: "codex",
    seq: BigInt(actor.state.last_seq) + 1n,
    pid: 0,
    background: false,
    event: { hook_event_name: "PreToolUse", session_id: id, tool_name: "request_user_input" },
  });
  expect(rang()).toEqual(["blocked"]);
  await observe("working");
  expect(actor.state.state).toBe("working");
  await observe("blocked");
  expect(actor.state.attention).toBe("needs_input");
  expect(rang()).toEqual(["blocked"]);
});

for (const state of ["blocked", "working"] as const)
  test(`watching a ${state} snapshot lets the next question ring without an acknowledgement`, async () => {
    const { server, pane, terminal, observe, rang } = observedCodex();
    pane.detection.pid = 0;
    terminal.exited = false;
    const due = spyOn(pane, "detectionDue").mockReturnValue(false);
    afterEach(() => due.mockRestore());
    await observe("working");
    await observe("blocked");
    server.clients.push({ dead: false, viewer: true, watched: true, view_focus: pane.id, touched: Date.now() } as any);
    await observe(state);
    server.clients.pop();
    await observe("working");
    await observe("blocked");
    expect(rang()).toEqual(["blocked", "blocked"]);
  });

test("a conversation whose snapshots flap while it waits rings for input once until seen or idle", async () => {
  const { actor, observe, rang } = observedCodex();
  await observe("working");
  await observe("blocked");
  await observe("working");
  await observe("blocked");
  await observe("working");
  await observe("blocked");
  expect(rang()).toEqual(["blocked"]);
  expect(actor.state.attention).toBe("needs_input");
  actor.acknowledge(0n, BigInt(actor.state.changed_at));
  await observe("working");
  await observe("blocked");
  expect(rang()).toEqual(["blocked", "blocked"]);
  await observe("idle");
  await observe("blocked");
  expect(rang()).toEqual(["blocked", "blocked", "blocked"]);
  await observe("idle", "turn-1", "completed");
  await observe("working", "turn-2");
  await observe("idle", "turn-2", "completed");
  expect(rang()).toEqual(["blocked", "blocked", "blocked", "idle", "idle"]);
});

test("Claude hooks that flap while it waits ring for input once until prompted again", () => {
  const { server, pane, registry } = fixture();
  pane.detection.pid = 0;
  pane.attachment.provisional.provider = "claude";
  const rang = rings(server),
    send = (seq: bigint, event: object) =>
      hook(server, {
        pane: 1,
        provider: "claude",
        event: { session_id: "flapping", ...event },
        seq,
        pid: 0,
        background: false,
      });
  const ask = { hook_event_name: "Notification", notification_type: "permission_prompt" };
  send(1n, { hook_event_name: "SessionStart" });
  send(2n, { hook_event_name: "UserPromptSubmit" });
  send(3n, ask);
  send(4n, { hook_event_name: "PostToolUse", tool_name: "Bash" });
  send(5n, ask);
  const actor = registry.find("claude", "flapping")!;
  expect(actor.state).toMatchObject({ state: "blocked", attention: "needs_input" });
  expect(rang()).toEqual(["blocked"]);
  send(6n, { hook_event_name: "UserPromptSubmit" });
  server.clients.push({ dead: false, viewer: true, watched: true, view_focus: pane.id, touched: Date.now() } as any);
  send(7n, ask);
  expect(rang()).toEqual(["blocked", "blocked"]);
  expect(actor.state.attention).toBe("none");
  send(8n, { hook_event_name: "PostToolUse", tool_name: "Bash" });
  server.clients.pop();
  send(9n, ask);
  expect(rang()).toEqual(["blocked", "blocked", "blocked"]);
});

test("a screen that flaps while it waits rings for input once until seen", () => {
  const { server, pane, terminal } = fixture();
  claimPane(server, { pane: 1, provider: "claude", owner: process.pid });
  const rang = rings(server),
    show = (screen: string) => {
      terminal.feed("\x1b[2J\x1b[H" + screen);
      for (let i = 0; i < 3; i++) detectPane(server, pane, null);
    };
  show("Working (esc to interrupt)");
  show("Enter to confirm · Esc to cancel");
  show("Working (esc to interrupt)");
  show("Enter to confirm · Esc to cancel");
  expect(pane.agent()).toMatchObject({ state: "blocked", attention: "needs_input" });
  expect(rang()).toEqual(["blocked"]);
  pane.agent().seen(0n, BigInt(pane.agent().changed_at));
  show("Working (esc to interrupt)");
  show("Enter to confirm · Esc to cancel");
  expect(rang()).toEqual(["blocked", "blocked"]);
});
