import { Database } from "bun:sqlite";
import { afterEach, expect, spyOn, test } from "bun:test";
import { openSync, closeSync, mkdirSync, mkdtempSync, realpathSync, rmSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as observers from "../../observer_service";
import { Terminal } from "../../pane/terminal";
import { Pane, Launch } from "../../runtime";
import { Server } from "../../server";
import { childrenAvailable, conversation } from "../../subagent_tooltip";
import { Snapshot } from "../snapshot";
import { directory } from "./config";
import { database } from "./summaries";
import { decode } from "./hooks";
import { Worker, metadata } from "./observer";
import { selected, selectedAll } from "./presence";

const first = "11111111-1111-4111-8111-111111111111",
  second = "22222222-2222-4222-8222-222222222222";
const supported = test.skipIf(process.platform !== "linux" && process.platform !== "darwin");

function fixture() {
  const account = realpathSync(mkdtempSync(join(tmpdir(), "corgi-agy-observer-"))),
    root = directory(account),
    presence = join(root, "presence"),
    server = new Server(join(account, "corgi.sock"), "corgi", "test"),
    terminal = new Terminal(80, 24),
    pane = new Pane(1, terminal, account),
    worker = new Worker(account);
  mkdirSync(presence, { recursive: true });
  pane.detection.pid = process.pid;
  pane.launch = new Launch({ provider: "antigravity", env: [["HOME", account]] });
  pane.attachment.provisional.provider = "antigravity";
  server.runtime.panes.push(pane);
  let fd: number | null = null;
  const lock = (session: string | null) => {
    if (fd !== null) closeSync(fd);
    fd = session === null ? null : openSync(join(presence, session + ".lock"), "w");
  };
  const poll = async () => {
    worker.reconcile(server.runtime);
    await worker.run();
  };
  afterEach(() => {
    lock(null);
    worker.stop();
    observers.stop(server);
    terminal.destroy();
    rmSync(account, { force: true, recursive: true });
  });
  return { root, account, server, pane, worker, lock, poll };
}

supported(
  "Antigravity clears a lost selection and its resume target, even before the session index exists",
  async () => {
    const { root, server, pane, worker, lock, poll, account } = fixture();
    // agy sometimes creates the index before its schema exists.
    new Database(database(root)).close();
    lock(first);
    await poll();
    expect(observers.snapshotActor(server, "antigravity", worker.take()[0])?.state.sessionId()).toBe(first);
    expect(pane.resume_hint.args()).toEqual(["--conversation", first]);
    expect(await selected(2147483647, account)).toBeUndefined();
    expect(await selectedAll([process.pid, 2147483647], account)).toEqual(
      new Map<number, string | null | undefined>([
        [process.pid, first],
        [2147483647, undefined],
      ]),
    );

    lock(null);
    await poll();
    const [lost] = worker.takeMissed();
    observers.missed(server, "antigravity", lost);
    expect(pane.attachment.actor).toBeNull();
    expect(pane.agent().provider).toBe("antigravity");
    expect(pane.resume_hint.args()).toBeNull();

    lock(second);
    await poll();
    expect(observers.snapshotActor(server, "antigravity", worker.take()[0])?.state.sessionId()).toBe(second);
    observers.missed(server, "antigravity", lost);
    expect(pane.agent().sessionId()).toBe(second);
    expect(pane.resume_hint.args()).toEqual(["--conversation", second]);
  },
);

supported("a queued selection cannot attach to a replacement foreground process or provider", async () => {
  const { server, pane, worker, lock, poll } = fixture();
  lock(first);
  await poll();
  const [snapshot] = worker.take();
  pane.detection.pid++;
  expect(observers.snapshotActor(server, "antigravity", snapshot)).toBeNull();
  pane.detection.pid--;
  pane.attachment.provisional.provider = "codex";
  expect(observers.snapshotActor(server, "antigravity", snapshot)).toBeNull();
  expect(pane.attachment.actor).toBeNull();
  expect(pane.resume_hint.args()).toBeNull();
});

supported("an in-flight presence lookup keeps the original pane generation", async () => {
  const { server, pane, worker, lock, poll } = fixture();
  lock(first);
  await poll();
  observers.snapshotActor(server, "antigravity", worker.take()[0]);
  worker.reconcile(server.runtime);
  const lookup = worker.run();
  const replacement = server.runtime.conversations.get("antigravity", second);
  pane.attachment.select(replacement);
  worker.reconcile(server.runtime);
  await lookup;
  const snapshots = worker.take();
  expect(snapshots).toHaveLength(1);
  expect(observers.snapshotActor(server, "antigravity", snapshots[0])).toBeNull();
  expect(pane.attachment.actor).toBe(replacement);
});

supported("Antigravity retries a failed presence inspection before expiring its last known selection", async () => {
  const { root, server, pane, worker, lock, poll } = fixture(),
    at = Date.now(),
    now = spyOn(Date, "now").mockReturnValue(at);
  try {
    lock(first);
    await poll();
    observers.snapshotActor(server, "antigravity", worker.take()[0]);
    // Quiet successful polls refresh the last-seen clock, and a single stale failure never expires immediately.
    now.mockReturnValue(at + 4000);
    await poll();
    renameSync(root, root + ".offline");
    writeFileSync(root, "");
    now.mockReturnValue(at + 15000);
    await poll();
    expect(worker.takeMissed()).toEqual([]);
    // A second failure past the grace window retires the selection.
    now.mockReturnValue(at + 16000);
    await poll();
    const [miss] = worker.takeMissed();
    observers.missed(server, "antigravity", miss);
    expect(pane.attachment.actor).toBeNull();
    expect(pane.resume_hint.args()).toBeNull();
  } finally {
    now.mockRestore();
  }
});

supported("a lost or replaced Antigravity selection supersedes queued observations", async () => {
  const { server, pane, worker, lock, poll } = fixture();
  lock(first);
  await poll();
  lock(null);
  await poll();
  expect(worker.take()).toEqual([]);
  lock(first);
  await poll();
  observers.snapshotActor(server, "antigravity", worker.take()[0]);
  lock(null);
  await poll();
  lock(second);
  await poll();
  expect(worker.takeMissed()).toEqual([]);
  observers.snapshotActor(server, "antigravity", worker.take()[0]);
  expect(pane.agent().sessionId()).toBe(second);
  expect(pane.resume_hint.args()).toEqual(["--conversation", second]);
});

supported("a duplicate Antigravity pane never binds a stale --conversation argument", async () => {
  const { server, account, pane, worker, lock, poll } = fixture(),
    script = join(account, "agy.ts");
  writeFileSync(script, 'console.log("ready"); setInterval(() => {}, 60000);');
  const cli = Bun.spawn([process.execPath, script, "--conversation", first], { stdout: "pipe" });
  try {
    await cli.stdout.getReader().read();
    pane.detection.pid = cli.pid;
    pane.terminal.feed("⚠ Conversation already open");
    // The original CLI owns the requested lock. This CLI could since have resumed any other occupied session.
    lock(first);
    await poll();
    expect(worker.take()).toEqual([]);
    const initial = server.runtime.conversations.get("antigravity", first);
    pane.attachment.select(initial);
    pane.resume_hint.observe(initial.state);
    await poll();
    const [lost] = worker.takeMissed();
    observers.missed(server, "antigravity", lost);
    expect(pane.attachment.actor).toBeNull();
    expect(pane.resume_hint.args()).toBeNull();
    await poll();
    expect(worker.take()).toEqual([]);
  } finally {
    cli.kill();
    await cli.exited;
  }
});

supported("a stable Antigravity subagent stays visible throughout a long-running turn", async () => {
  const { root, server, pane, worker, lock, poll } = fixture();
  const db = new Database(database(root)),
    at = Date.now(),
    now = spyOn(Date, "now").mockReturnValue(at),
    registry = server.runtime.conversations;
  try {
    db.exec("PRAGMA journal_mode=WAL");
    db.exec(
      "CREATE TABLE conversation_summaries (conversation_id TEXT, parent_conversation_id TEXT, title TEXT, agent_name TEXT, workspace_uris TEXT, status TEXT, killed INTEGER, last_modified_time TEXT)",
    );
    const row = db.query(
      "INSERT INTO conversation_summaries VALUES (?, ?, '', '', '[]', 'CASCADE_RUN_STATUS_RUNNING', 0, '2025-01-01')",
    );
    row.run(first, "");
    row.run(second, first);
    const grandchild = "33333333-3333-4333-8333-333333333333";
    row.run(grandchild, second);
    lock(first);
    for (let elapsed = 0; elapsed <= 30000; elapsed += 5000) {
      now.mockReturnValue(at + elapsed);
      await poll();
      for (const snapshot of worker.take()) {
        const actor = observers.snapshotActor(server, "antigravity", snapshot)!;
        actor.observeSnapshot(snapshot, false, Date.now() * 1000);
        registry.observeChildren(actor, snapshot, Date.now() * 1000);
      }
      const rows = registry.items.map(a => conversation({ ...a, agent: a.state }));
      expect(childrenAvailable(rows, pane.attachment.actor!.id, Date.now() * 1000)).toBe(true);
      expect(pane.agent().subagents.running).toBe(2);
      expect(registry.find("antigravity", grandchild)?.parent).toBe(registry.find("antigravity", second)?.id);
    }
    // The WAL changes between heartbeat polls.
    await poll();
    expect(worker.take()).toEqual([]);
    db.query("UPDATE conversation_summaries SET status = 'CASCADE_RUN_STATUS_IDLE' WHERE conversation_id = ?").run(
      second,
    );
    now.mockReturnValue(at + 31000);
    await poll();
    expect(worker.take()).toMatchObject([
      {
        subagents: { running: 1 },
        children: [
          { session: second, state: "idle" },
          { session: grandchild, state: "working" },
        ],
      },
    ]);
  } finally {
    now.mockRestore();
    db.close();
  }
});

supported(
  "Antigravity holds an async pause while agy runs, survives PID restoration, and clears on a killed session or process exit",
  async () => {
    const { root, account, server, pane, worker, poll } = fixture(),
      script = join(account, "agy"),
      lockFile = join(root, "presence", first + ".lock");
    writeFileSync(script, '#!/bin/sh\nexec 3>"$1"\necho ready\nwhile :; do sleep 0.2; done\n', { mode: 0o755 });
    const cli = Bun.spawn([script, lockFile], { stdout: "pipe", stderr: "ignore" }),
      db = new Database(database(root)),
      at = Date.now(),
      now = spyOn(Date, "now").mockReturnValue(at);
    try {
      await cli.stdout.getReader().read();
      db.exec("PRAGMA journal_mode=WAL");
      db.exec(
        "CREATE TABLE conversation_summaries (conversation_id TEXT, parent_conversation_id TEXT, title TEXT, agent_name TEXT, workspace_uris TEXT, status TEXT, not_fully_idle INTEGER, killed INTEGER, last_modified_time TEXT)",
      );
      db.query(
        "INSERT INTO conversation_summaries VALUES (?, '', 'Task', '', '[]', 'CASCADE_RUN_STATUS_IDLE', 0, 0, '2025-01-01')",
      ).run(first);
      pane.detection.pid = cli.pid;
      await poll();
      const snap = worker.take()[0];
      const actor = observers.snapshotActor(server, "antigravity", snap)!;
      expect(actor.pid).toBe(cli.pid);
      actor.observeSnapshot(snap, false, at * 1000);
      const send = (event: string, fields: Record<string, unknown>, ms: number) =>
        server.runtime.conversations.observeHook(
          actor,
          decode({ conversationId: first, hookEventName: event, ...fields })!,
          BigInt(ms * 1000),
          false,
          ms * 1000,
        );
      send("PreInvocation", { initialNumSteps: 0 }, at + 100);
      expect(send("Stop", { terminationReason: "NO_TOOL_CALL", fullyIdle: false }, at + 200)).toBe(false);
      expect(actor.state.paused).toBe(true);
      expect(actor.checkPause()).toBe(false);
      expect(actor.state.paused).toBe(true);
      // A lagged session index still showing not_fully_idle = 0 from before the pause does not clear it.
      now.mockReturnValue(at + 5500);
      await poll();
      for (const next of worker.take()) actor.observeSnapshot(next, false, (at + 5500) * 1000);
      expect(actor.state.paused).toBe(true);
      // Simulating a live reload clears actor.pid; detectPane restores it from the live foreground job.
      actor.pid = 0;
      observers.detectPane(server, pane, { pid: cli.pid, provider: "antigravity" });
      expect(actor.pid).toBe(cli.pid);
      expect(actor.checkPause()).toBe(false);
      expect(actor.state.paused).toBe(true);
      // Once the session index flushes not_fully_idle = 1, another agy process reconciling the shared
      // DB back to not_fully_idle = 0 must not clear the live pause.
      db.query("UPDATE conversation_summaries SET not_fully_idle = 1 WHERE conversation_id = ?").run(first);
      now.mockReturnValue(at + 6000);
      await poll();
      for (const next of worker.take()) actor.observeSnapshot(next, false, (at + 6000) * 1000);
      expect(actor.state.paused).toBe(true);
      db.query("UPDATE conversation_summaries SET not_fully_idle = 0 WHERE conversation_id = ?").run(first);
      now.mockReturnValue(at + 7000);
      await poll();
      for (const next of worker.take()) actor.observeSnapshot(next, false, (at + 7000) * 1000);
      expect(actor.state.paused).toBe(true);
      // A wakeup hook clears the pause immediately.
      send("PreInvocation", { initialNumSteps: 4, invocationNum: 1 }, at + 7500);
      expect(actor.state.paused).toBe(false);
      // A killed row clears a pause immediately even if its last_modified_time predates the pause.
      send("Stop", { terminationReason: "NO_TOOL_CALL", fullyIdle: false }, at + 8100);
      expect(actor.state.paused).toBe(true);
      db.query("UPDATE conversation_summaries SET killed = 1 WHERE conversation_id = ?").run(first);
      now.mockReturnValue(at + 9000);
      await poll();
      for (const next of worker.take()) actor.observeSnapshot(next, false, (at + 9000) * 1000);
      expect(actor.state.paused).toBe(false);
      // A pause also ends as soon as the agy process holding it exits.
      db.query("UPDATE conversation_summaries SET killed = 0 WHERE conversation_id = ?").run(first);
      send("PreInvocation", { initialNumSteps: 8 }, at + 10000);
      send("Stop", { terminationReason: "NO_TOOL_CALL", fullyIdle: false }, at + 10100);
      expect(actor.state.paused).toBe(true);
      cli.kill("SIGKILL");
      await cli.exited;
      expect(actor.checkPause()).toBe(true);
      expect(actor.state.paused).toBe(false);
    } finally {
      now.mockRestore();
      db.close();
      cli.kill("SIGKILL");
      await cli.exited;
    }
  },
);

supported(
  "Antigravity tracks subagents immediately from hooks, survives DB reconciliation clobbers, and clears on kill or exit",
  async () => {
    const third = "33333333-3333-4333-8333-333333333333",
      fourth = "44444444-4444-4444-8444-444444444444",
      topLevel = "55555555-5555-4555-8555-555555555555";
    const { root, account, server, pane, worker, poll } = fixture(),
      script = join(account, "agy"),
      lockFile = join(root, "presence", first + ".lock");
    writeFileSync(script, '#!/bin/sh\nexec 3>"$1"\necho ready\nwhile :; do sleep 0.2; done\n', { mode: 0o755 });
    const cli = Bun.spawn([script, lockFile], { stdout: "pipe", stderr: "ignore" }),
      db = new Database(database(root)),
      at = Date.now(),
      now = spyOn(Date, "now").mockReturnValue(at),
      registry = server.runtime.conversations;
    try {
      await cli.stdout.getReader().read();
      db.exec("PRAGMA journal_mode=WAL");
      db.exec(
        "CREATE TABLE conversation_summaries (conversation_id TEXT, parent_conversation_id TEXT, title TEXT, agent_name TEXT, workspace_uris TEXT, status TEXT, not_fully_idle INTEGER, killed INTEGER, last_modified_time TEXT)",
      );
      db.query(
        "INSERT INTO conversation_summaries VALUES (?, '', 'Parent Task', '', '[]', 'CASCADE_RUN_STATUS_IDLE', 0, 0, '2025-01-01')",
      ).run(first);
      db.query(
        "INSERT INTO conversation_summaries VALUES (?, '', 'Other Tab', '', '[]', 'CASCADE_RUN_STATUS_IDLE', 0, 0, '2025-01-01')",
      ).run(topLevel);
      const pollWithPid = async () => {
        pane.detection.pid = cli.pid;
        await poll();
        for (const snap of worker.take()) {
          const actor = observers.snapshotActor(server, "antigravity", snap)!;
          actor.observeSnapshot(snap, false, Date.now() * 1000);
          observers.observeChildren(server, actor, snap, Date.now() * 1000);
        }
        pane.detection.pid = 0;
      };
      await pollWithPid();
      const parent = pane.attachment.actor!;
      const hook = (seq: number, event: Record<string, unknown>) =>
        observers.hook(server, {
          pane: pane.id,
          provider: "antigravity",
          event,
          pid: cli.pid,
          seq: BigInt((at + seq) * 1000),
          background: false,
        });

      // Parent launches a subagent; its hooks arrive immediately before conversation_summaries.db has a row.
      hook(100, { conversationId: first, hookEventName: "PreInvocation", initialNumSteps: 0 });
      hook(200, {
        conversationId: first,
        hookEventName: "PreToolUse",
        toolCall: {
          id: "call_sub_1",
          name: "invoke_subagent",
          args: { TypeName: "self", Role: "Reconciliation Investigator" },
        },
      });
      hook(300, {
        conversationId: first,
        hookEventName: "PostToolUse",
        toolCall: {
          id: "call_sub_1",
          name: "invoke_subagent",
          args: { TypeName: "self", Role: "Reconciliation Investigator" },
        },
      });
      hook(310, {
        conversationId: second,
        hookEventName: "SessionStart",
        modelName: "gemini-4-neon",
        transcriptPath: "/tmp/child.jsonl",
      });
      // Out-of-order parent hook with higher seq must not discard a slightly earlier child hook.
      hook(400, { conversationId: first, hookEventName: "Stop", terminationReason: "NO_TOOL_CALL", fullyIdle: false });
      hook(350, {
        conversationId: second,
        hookEventName: "PreToolUse",
        toolCall: { id: "call_cmd", name: "run_command", args: { toolSummary: "Check sqlite WAL" } },
      });

      const sub = registry.find("antigravity", second)!;
      expect(sub.parent).toBe(parent.id);
      expect(sub.role.text()).toBe("self");
      expect(sub.state.name.text()).toBe("Reconciliation Investigator");
      expect(sub.state.state).toBe("working");
      expect(sub.state.activity.text()).toBe("Check sqlite WAL");
      expect(parent.state.paused).toBe(true);
      expect(parent.state.subagents.running).toBe(1);

      // A top-level conversation (/resume) on the same pane is never mistaken for a subagent.
      hook(410, { conversationId: topLevel, hookEventName: "SessionStart" });
      expect(registry.find("antigravity", topLevel)).toBeNull();

      // Another agy process reconciles the shared DB and clobbers both parent and running subagent to IDLE/0.
      db.query(
        "INSERT INTO conversation_summaries VALUES (?, ?, '', 'self', '[]', 'CASCADE_RUN_STATUS_IDLE', 0, 0, '2025-01-01')",
      ).run(second, first);
      now.mockReturnValue(at + 6000);
      await pollWithPid();
      expect(parent.state.paused).toBe(true);
      expect(sub.state.state).toBe("working");
      expect(sub.state.name.text()).toBe("Reconciliation Investigator");
      expect(parent.state.subagents.running).toBe(1);
      const rows = registry.items.map(a => conversation({ ...a, agent: a.state }));
      expect(childrenAvailable(rows, parent.id, (at + 20000) * 1000)).toBe(true);

      // A subagent paused on its own background work stays working; asking blocks it; full Stop idles it.
      hook(500, { conversationId: second, hookEventName: "Stop", terminationReason: "NO_TOOL_CALL", fullyIdle: false });
      expect(sub.state.state).toBe("working");
      expect(parent.state.subagents.running).toBe(1);
      hook(520, {
        conversationId: second,
        hookEventName: "PreToolUse",
        toolCall: { id: "call_ask", name: "ask_question", args: {} },
      });
      expect(sub.state.state).toBe("blocked");
      expect(parent.state.subagents).toEqual({ running: 0, blocked: 1, waiting: false });
      hook(530, {
        conversationId: second,
        hookEventName: "PostToolUse",
        toolCall: { id: "call_ask", name: "ask_question", args: {} },
      });
      expect(sub.state.state).toBe("working");
      expect(parent.state.subagents).toEqual({ running: 1, blocked: 0, waiting: false });
      hook(540, { conversationId: second, hookEventName: "Stop", terminationReason: "NO_TOOL_CALL", fullyIdle: true });
      expect(sub.state.state).toBe("idle");
      expect(parent.state.subagents.running).toBe(0);

      // Resuming the subagent via send_message brings it back, and killed=1 in DB clears it without a Stop hook.
      hook(600, { conversationId: second, hookEventName: "PreInvocation", initialNumSteps: 10 });
      expect(sub.state.state).toBe("working");
      expect(parent.state.subagents.running).toBe(1);
      db.query("UPDATE conversation_summaries SET killed = 1 WHERE conversation_id = ?").run(second);
      now.mockReturnValue(at + 12000);
      await pollWithPid();
      expect(sub.state.state).toBe("idle");
      expect(parent.state.subagents.running).toBe(0);

      // A child discovered via DB (e.g. spawned by run_workflow without invoke_subagent) is linked and tracked.
      db.query(
        "INSERT INTO conversation_summaries VALUES (?, ?, 'Workflow Step', 'research', '[]', 'CASCADE_RUN_STATUS_IDLE', 1, 0, '2025-01-01')",
      ).run(third, first);
      hook(700, { conversationId: third, hookEventName: "PreInvocation", initialNumSteps: 0 });
      const workflowChild = registry.find("antigravity", third)!;
      expect(workflowChild.parent).toBe(parent.id);
      expect(workflowChild.role.text()).toBe("research");
      expect(workflowChild.state.name.text()).toBe("Workflow Step");
      expect(workflowChild.state.state).toBe("working");
      expect(parent.state.subagents.running).toBe(1);

      // A grandchild can ask a question before either its index row or a later hook arrives.
      hook(800, { conversationId: first, hookEventName: "PreInvocation", initialNumSteps: 12 });
      hook(750, {
        conversationId: fourth,
        hookEventName: "PreToolUse",
        toolCall: { id: "question", name: "ask_question", args: {} },
      });
      expect(registry.find("antigravity", fourth)).toBeNull();
      db.query(
        "INSERT INTO conversation_summaries VALUES (?, ?, 'Review changes', 'research', '[]', 'CASCADE_RUN_STATUS_IDLE', 0, 0, '2025-01-01')",
      ).run(fourth, third);
      now.mockReturnValue(at + 18000);
      await pollWithPid();
      const grandchild = registry.find("antigravity", fourth)!;
      expect(grandchild.parent).toBe(workflowChild.id);
      expect(grandchild.state.state).toBe("blocked");
      expect(workflowChild.state.subagents.blocked).toBe(1);
      expect(parent.state.subagents).toMatchObject({ running: 1, blocked: 1 });

      // A late index row can correct a launch whose hooks provisionally placed it directly under the root.
      db.query("UPDATE conversation_summaries SET parent_conversation_id = ? WHERE conversation_id = ?").run(
        third,
        second,
      );
      now.mockReturnValue(at + 18500);
      await pollWithPid();
      expect(sub.parent).toBe(workflowChild.id);
      expect(sub.state.state).toBe("idle");

      // Exiting agy clears both the parent's idle pause and still-running subagents on the same tick.
      hook(850, { conversationId: first, hookEventName: "Stop", terminationReason: "NO_TOOL_CALL", fullyIdle: false });
      expect(parent.state.paused).toBe(true);
      cli.kill("SIGKILL");
      await cli.exited;
      await observers.tick(server);
      expect(parent.state.paused).toBe(false);
      expect(workflowChild.state.state).toBe("idle");
      expect(registry.find("antigravity", fourth)?.state.state).toBe("idle");
      expect(parent.state.subagents.running).toBe(0);
      expect(parent.state.subagents.blocked).toBe(0);
    } finally {
      now.mockRestore();
      db.close();
      cli.kill("SIGKILL");
      await cli.exited;
    }
  },
);

test("Antigravity resolves untitled subagent roles from raw_summary for parallel launches and DB polls", () => {
  const { server, pane, root } = fixture();
  const varint = (n: number) => (n < 128 ? [n] : [(n & 0x7f) | 0x80, n >> 7]);
  const encodeField = (field: number, data: Uint8Array) =>
    Buffer.concat([Buffer.from([...varint(field * 8 + 2), ...varint(data.length)]), data]);
  const rawSummary = (type: string, role: string) =>
    encodeField(
      17,
      encodeField(8, Buffer.concat([encodeField(1, Buffer.from(type)), encodeField(2, Buffer.from(role))])),
    );
  const parentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    childA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    childB = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const db = new Database(database(root));
  try {
    db.exec(
      "CREATE TABLE conversation_summaries (conversation_id TEXT, parent_conversation_id TEXT, title TEXT, agent_name TEXT, workspace_uris TEXT, status TEXT, not_fully_idle INTEGER, killed INTEGER, raw_summary BLOB, last_modified_time TEXT)",
    );
    const insert = db.query(
      "INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, '[]', 'CASCADE_RUN_STATUS_RUNNING', 0, 0, ?, '2025-01-01')",
    );
    insert.run(parentId, "", "Parent Task", "", null);
    insert.run(childA, parentId, "", "research", rawSummary("research", "Test Fidelity Reviewer"));
    insert.run(childB, parentId, "", "research", rawSummary("research", "Flakiness Reviewer"));

    const snap = new Snapshot({ pane: pane.id, pid: 1, actor: 0, generation: 1n }, parentId, "unknown");
    metadata(db, root, snap);
    expect(snap.children.map(c => [c.session, c.role.text(), c.name.text()])).toEqual([
      [childA, "research", "Test Fidelity Reviewer"],
      [childB, "research", "Flakiness Reviewer"],
    ]);

    pane.detection.pid = 0;
    const parent = server.runtime.conversations.get("antigravity", parentId);
    pane.attachment.select(parent);
    const hook = (seq: bigint, event: Record<string, unknown>) =>
      observers.hook(server, {
        pane: pane.id,
        provider: "antigravity",
        event,
        pid: process.pid,
        seq,
        background: false,
      });
    hook(10n, {
      conversationId: parentId,
      hookEventName: "PreToolUse",
      toolCall: { id: "c1", name: "invoke_subagent", args: { TypeName: "research", Role: "Test Fidelity Reviewer" } },
    });
    hook(20n, {
      conversationId: parentId,
      hookEventName: "PreToolUse",
      toolCall: { id: "c2", name: "invoke_subagent", args: { TypeName: "research", Role: "Flakiness Reviewer" } },
    });
    hook(30n, { conversationId: childA, hookEventName: "SessionStart" });
    hook(40n, { conversationId: childB, hookEventName: "SessionStart" });
    expect(server.runtime.conversations.find("antigravity", childA)?.state.name.text()).toBe("Test Fidelity Reviewer");
    expect(server.runtime.conversations.find("antigravity", childB)?.state.name.text()).toBe("Flakiness Reviewer");
  } finally {
    db.close();
  }
});
