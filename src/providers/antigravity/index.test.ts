import { test, expect } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, openSync, closeSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { Snapshot } from "../snapshot";
import { Stdio } from "../stdio";
import { Antigravity } from "./headless";
import { customizations, directory } from "./config";
import { decode, integration } from "./hooks";
import { context } from "./status";
import { catalog } from "./launcher";
import { entries } from "./history";
import { database } from "./summaries";
import { metadata } from "./observer";
import { selected } from "./presence";
import { path, transcript } from "./transcript";
import { Tail } from "../../usage/worker";
import * as prices from "../../usage/prices";
import { Agent } from "../../agents";
import { Registry } from "../../conversations";
import { Tracker, PromptWatch } from "../../detection";
import type { Known } from "../adapter";
import * as json from "../../json";
import { conversations } from "./search";
import { Watcher } from "./screen";
import { adapter } from "./index";

const session = "a53504fb-0568-49bf-af86-c5844676936b",
  child = "2e83ed1b-33d2-4b63-8b28-6ab52910e832";

test("Antigravity hooks distinguish turn boundaries, tool attempts and successful writes", () => {
  const hook = (event: string, fields: Record<string, unknown> = {}) =>
    decode({ conversationId: session, hookEventName: event, ...fields });
  expect(hook("PreInvocation", { initialNumSteps: 0, lastUserInput: "fix tests" })).toMatchObject({
    kind: "prompt",
    prompt: "step-0",
    initial_request: "fix tests",
    continuation: false,
  });
  expect(hook("PreInvocation", { initialNumSteps: 0, invocationNum: 2, lastUserInput: "fix tests" })).toMatchObject({
    kind: "prompt",
    prompt: "step-0:2",
    initial_request: "",
    continuation: true,
  });
  expect(hook("Stop", { terminationReason: "USER_CANCELED", fullyIdle: false })).toMatchObject({
    outcome: "interrupted",
    awaiting_async_work: false,
  });
  expect(hook("Stop", { terminationReason: "MAX_INVOCATIONS", fullyIdle: false })).toMatchObject({
    outcome: "failed",
    awaiting_async_work: false,
  });
  expect(hook("Stop", { terminationReason: "NO_TOOL_CALL", fullyIdle: false })).toMatchObject({
    outcome: "completed",
    awaiting_async_work: true,
  });
  expect(hook("Stop", { terminationReason: "NO_TOOL_CALL", fullyIdle: true })?.awaiting_async_work).toBe(false);
  expect(hook("Stop", { terminationReason: "NO_TOOL_CALL" })?.awaiting_async_work).toBe(false);
  const toolCall = { name: "write_to_file", args: { TargetFile: "/tmp/file" } };
  expect(hook("PreToolUse", { toolCall })).toMatchObject({ kind: "tool_start", confirm: "screen", writes: [] });
  expect(hook("PostToolUse", { toolCall })?.writes).toEqual(["/tmp/file"]);
  expect(hook("PostToolUse", { toolCall, error: "write failed" })).toMatchObject({ kind: "tool_failure", writes: [] });
  expect(
    hook("PreToolUse", {
      toolCall: { id: "call_1", name: "invoke_subagent", args: { Role: "Researcher", TypeName: "research" } },
    }),
  ).toMatchObject({
    kind: "tool_start",
    tool: "invoke_subagent",
    tool_call_id: "call_1",
    subagent_name: "Researcher",
    subagent_type: "research",
  });
  expect(decode({ conversationId: "../../file", hookEventName: "SessionStart" })).toBeNull();
});

test("Antigravity hook installation preserves other hooks and explicit disables", () => {
  const account = mkdtempSync(join(tmpdir(), "corgi-agy-test-")),
    file = join(customizations(account), "hooks.json");
  try {
    expect(integration("install", account)[0].outcome).toBe("added");
    expect(integration("install", account)[0].outcome).toBe("present");
    const root = JSON.parse(readFileSync(file, "utf8")),
      group = root["Reporting to Corgi"];
    expect(group.PreToolUse[0].hooks[0].command).toEndWith("hook antigravity; fi");
    root.Example = { Stop: [] };
    group.enabled = false;
    writeFileSync(file, JSON.stringify(root));
    expect(integration("install", account)[0].outcome).toBe("partial");
    expect(integration("status", account)[0].outcome).toBe("partial");
    expect(integration("uninstall", account)[0].outcome).toBe("removed");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ Example: { Stop: [] } });
    root["Reporting to Corgi"] = { Stop: [] };
    writeFileSync(file, JSON.stringify(root));
    expect(integration("install", account)[0].outcome).toBe("failed");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(root);
  } finally {
    rmSync(account, { recursive: true, force: true });
  }
});

test("Antigravity decodes its context percentage independently of lifetime token totals", () => {
  const report = (used_percentage: number, current_usage: object | null) =>
    context({
      conversation_id: session,
      model: { id: "Gemini" },
      context_window: { context_window_size: 1048576, used_percentage, total_input_tokens: 900000, current_usage },
    });
  expect(report(12.5, { input_tokens: 1000 })).toMatchObject({
    session,
    reading: { used: 131072n, window: 1048576n },
  });
  expect(report(0, { input_tokens: 0 })?.reading.used).toBe(0n);
  expect(report(0, null)).toBeNull();
  expect(report(NaN, null)).toBeNull();
  expect(report(101, null)).toBeNull();
});

test("Antigravity installs a silent context reporter alongside the default status and respects user settings", () => {
  const home = mkdtempSync(join(tmpdir(), "corgi-agy-status-")),
    file = join(directory(home), "settings.json"),
    run = (op: "install" | "status" | "uninstall") =>
      integration(op, home).find(s => s.item === "context meter")!.outcome;
  try {
    mkdirSync(directory(home), { recursive: true });
    writeFileSync(file, JSON.stringify({ editorMode: "vim" }));
    expect(run("install")).toBe("added");
    expect(run("install")).toBe("present");
    const ours = JSON.parse(readFileSync(file, "utf8"));
    expect(ours.statusLine.stack_with_default).toBe(true);
    expect(run("uninstall")).toBe("removed");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ editorMode: "vim" });
    for (const statusLine of [{ command: "my-status" }, { enabled: false }]) {
      const original = JSON.stringify({ statusLine, editorMode: "vim" });
      writeFileSync(file, original);
      expect(run("install")).toBe("partial");
      expect(run("uninstall")).toBe("absent");
      expect(readFileSync(file, "utf8")).toBe(original);
    }
    ours.statusLine.enabled = false;
    writeFileSync(file, JSON.stringify(ours));
    expect(run("install")).toBe("partial");
    expect(run("uninstall")).toBe("removed");
    expect(JSON.parse(readFileSync(file, "utf8")).statusLine).toEqual({ enabled: false });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("Antigravity recognizes compaction only at the live composer", () => {
  const watcher = new Watcher(),
    status = "⣻  Compacting conversation… (2s · esc to cancel)",
    composer = "────────────\n>\n────────────";
  expect(watcher.reading("", status + "\n" + composer + "\nesc to cancel")).toBe("compacting");
  expect(watcher.reading("", status + "\n" + composer + "\n? for shortcuts")).toBe("idle");
  expect(watcher.reading("", status + "\n" + composer + "\nOld turn\n" + composer + "\n? for shortcuts")).toBe("idle");
  expect(watcher.reading("", "Conversation compacted\n" + composer + "\n? for shortcuts")).toBe("idle");
});

test("Antigravity reads working, compaction, and stable progress descriptions above the composer", () => {
  const watcher = new Watcher(),
    composer = "────────────\n>\n────────────",
    tip = "└ Tip: Use /help to see all commands.";
  expect(watcher.reading("", "Mentioned ? for shortcuts\n⣾  Running command...\n" + composer + "\nesc to cancel")).toBe(
    "working",
  );
  expect(watcher.reading("", "⣿ Checking lightbox keyframes.\n" + tip + "\n" + composer + "\nesc to cancel")).toBe(
    "working",
  );
  expect(
    watcher.reading(
      "",
      "⣻  Compacting conversation… (2s · esc to cancel)\n" + tip + "\n" + composer + "\nesc to cancel",
    ),
  ).toBe("compacting");
  expect(watcher.reading("", "Mentioned ? for shortcuts\n" + composer + "\nesc to cancel")).toBeNull();
  expect(
    watcher.reading("", "Requesting permission for: run_command\nesc to cancel\n" + composer + "\n? for shortcuts"),
  ).toBe("idle");
  expect(watcher.reading("", "Requesting permission for: run_command\nYes, and always allow\nesc to cancel")).toBe(
    "blocked",
  );
  const trust = [
    "Do you trust the contents of this project?",
    "> Yes, I trust this folder",
    "  No, exit",
    "  ↑/↓ Navigate · enter Confirm",
  ].join("\n");
  expect(watcher.reading("", trust)).toBe("blocked");
  expect(watcher.reading("", trust + "\n" + composer + "\n? for shortcuts")).toBe("idle");

  // Live spinner progress requires two matching reads, ignores generic states, and strips timers.
  const memory = { candidate: null, confirmations: 0, ready: true, idle_since: 0, interrupt_key_at: 0 },
    known = {
      state: "working" as const,
      authoritative: true,
      pending_stop: false,
      permission_review: false,
      prompt: { seen: false, covered: 0, open: 0 },
    },
    read = (screen: string) => watcher.read({ id: 7, title: "", text: () => screen }, memory, known, 1000);
  const firstFrame =
      "⠋ Event listener binding logic attaches triggers. (12s)\n" + tip + "\n" + composer + "\nesc to cancel",
    secondFrame =
      "⠙ Event listener binding logic attaches triggers. (13s)\n" + tip + "\n" + composer + "\nesc to cancel";
  expect(read(firstFrame).progress).toBeNull();
  expect(read(secondFrame).progress).toBe("Event listener binding logic attaches triggers.");
  // Generic spinner text does not emit progress and resets confirmation.
  const generic = "⠹ Thinking... (14s)\n" + composer + "\nesc to cancel";
  expect(read(generic).progress).toBeNull();
  expect(read(generic).progress).toBeNull();
  expect(read(firstFrame).progress).toBeNull();
  expect(read(secondFrame).progress).toBe("Event listener binding logic attaches triggers.");
});

test("Antigravity history, child metadata and transcript search use the same conversation IDs", async () => {
  const account = mkdtempSync(join(tmpdir(), "corgi-agy-test-")),
    root = directory(account);
  mkdirSync(root, { recursive: true });
  const db = new Database(database(root));
  try {
    db.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0");
    db.exec(
      "CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, preview TEXT, workspace_uris TEXT, last_modified_time TEXT, parent_conversation_id TEXT, step_count INTEGER, agent_name TEXT, status TEXT, not_fully_idle INTEGER, killed INTEGER)",
    );
    const row = db.query(
      "INSERT INTO conversation_summaries VALUES (?,?,?,?,'2025-01-01T00:00:00Z',?,3,'reviewer',?,?,?)",
    );
    row.run(session, "Review", "preview", '["file:///tmp/my%20project"]', "", "CASCADE_RUN_STATUS_IDLE", 0, 0);
    row.run(child, "Read tests", "details", '["file:///tmp/my%20project"]', session, "CASCADE_RUN_STATUS_IDLE", 1, 0);
    expect(entries(root, account, () => false)).toMatchObject([
      { session, cwd: "/tmp/my project", title: "Review", updated_at: 1735689600 },
    ]);
    const snapshot = new Snapshot({ pane: 1, pid: 1, actor: 0, generation: 1n }, session, "idle");
    metadata(db, root, snapshot);
    expect(snapshot.killed).toBe(false);
    expect(snapshot.children_complete).toBe(true);
    expect(snapshot.children.map(c => [c.session, c.state, c.role.text(), c.killed])).toEqual([
      [child, "working", "reviewer", false],
    ]);
    expect(snapshot.subagents.running).toBe(1);
    const file = path(root, session);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(
      file,
      [
        { type: "USER_INPUT", content: "<USER_REQUEST>Find penguins</USER_REQUEST>\nprivate metadata" },
        {
          type: "PLANNER_RESPONSE",
          content: "Two penguins",
          tool_calls: [{ id: "1", name: "view_file", args: { AbsolutePath: "/tmp/my project/penguins" } }],
        },
      ]
        .map(v => JSON.stringify(v))
        .join("\n") + "\n",
    );
    const found = await conversations.discover(root, {
      known: () => undefined,
      skipped: () => false,
      seen: () => null,
      exclude() {},
      warn() {},
      claim: () => true,
      checking() {},
      checked() {},
    });
    expect(found.map(f => f.session)).toEqual([session]);
    expect((await conversations.read(found[0], false)).messages.map(m => m.text)).toEqual([
      "Find penguins",
      "Two penguins",
    ]);
    expect((await conversations.read(found[0], true)).tools?.map(m => m.role)).toContain("tool");
  } finally {
    db.close();
    rmSync(account, { recursive: true, force: true });
  }
});

test.skipIf(process.platform !== "linux" && process.platform !== "darwin")(
  "Antigravity session selection follows open descriptors",
  async () => {
    const account = mkdtempSync(join(tmpdir(), "corgi-agy-test-")),
      dir = join(directory(account), "presence");
    mkdirSync(dir, { recursive: true });
    try {
      for (const id of [session, child]) {
        const fd = openSync(join(dir, id + ".lock"), "w");
        try {
          expect(await selected(process.pid, account)).toBe(id);
        } finally {
          closeSync(fd);
        }
      }
      expect(await selected(process.pid, account)).toBeNull();
    } finally {
      rmSync(account, { recursive: true, force: true });
    }
  },
);

test("Antigravity transcript usage counts cached input and deduplicates repeated steps", () => {
  const reader = transcript.reader(() => []),
    t = new Tail(),
    req = { actor: 1, workspace: 1, since: 0, agent: new Agent(), child: false, tracked_since: 0 };
  const record = {
    step_index: 8,
    type: "PLANNER_RESPONSE",
    model: "gemini-high",
    created_at: "2025-01-01T00:00:00Z",
    input_tokens: 35,
    cache_read_tokens: 15,
    output_tokens: 8,
    tool_calls: [{ name: "view_file" }],
  };
  const stamp = reader.timestamp!(record);
  expect(stamp).toBe(1735689600000);
  expect(reader.record(t, req, record, true, stamp)).toMatchObject({
    input: 50n,
    cached_input: 15n,
    output: 8n,
    tools: 1n,
  });
  expect(reader.record(t, req, record, true, stamp)).toMatchObject({
    input: 0n,
    cached_input: 0n,
    output: 0n,
    tools: 0n,
  });
  expect(t.live.meter.value.tokens.total()).toBe(58n);
});

test("Antigravity keeps a tool active between its start and finish hooks while the transcript advances", () => {
  const actor = new Registry().get("antigravity", session),
    tail = new Tail(),
    reader = transcript.reader(() => []),
    toolCall = { name: "run_command", args: { CommandLine: "bun test" } };
  const hook = (event: string, fields: Record<string, unknown>) =>
    decode({ conversationId: session, hookEventName: event, ...fields })!;
  actor.observeHook(hook("PreInvocation", { initialNumSteps: 0 }), 1n, false, 100);
  tail.progress.bind(actor.state.turnId());
  actor.observeHook(hook("PreToolUse", { toolCall }), 2n, false, 200);
  expect(actor.state.tool_active).toBe(true);
  const counts = reader.record(
    tail,
    { actor: 1, workspace: 1, since: 0, agent: actor.state, child: false, tracked_since: 0 },
    { type: "PLANNER_RESPONSE", step_index: 1, content: "Running tests", tool_calls: [toolCall] },
    true,
    300,
  );
  expect(counts.tools).toBe(1n);
  actor.observeTools(tail.progress.view());
  expect(actor.state.tool_active).toBe(true);
  actor.observeHook(hook("PostToolUse", { toolCall }), 3n, false, 400);
  expect(actor.state.tool_active).toBe(false);
});

test("Antigravity update_steps hooks update the actor checklist and outrank older transcript reads", () => {
  const actor = new Registry().get("antigravity", session),
    tail = new Tail(),
    reader = transcript.reader(() => []),
    req = { actor: 1, workspace: 1, since: 0, agent: actor.state, child: false, tracked_since: 0 },
    send = (event: string, fields: Record<string, unknown>, seq: number) =>
      actor.observeHook(decode({ conversationId: session, hookEventName: event, ...fields })!, BigInt(seq), false, seq);
  const steps = [
    { title: "Build UI", status: "in_progress" },
    { title: "Run tests", status: "pending" },
  ];
  send("PreToolUse", { toolCall: { name: "update_steps", args: { steps } } }, 1000);
  expect(actor.checklist.items).toEqual([]);
  send("PostToolUse", { toolCall: { name: "update_steps", args: { steps } }, error: "rejected" }, 1500);
  expect(actor.checklist.items).toEqual([]);
  send("PostToolUse", { toolCall: { name: "update_steps", args: { steps } } }, 2000);
  expect(actor.checklist.items).toEqual([
    { text: "Build UI", status: "active", group: "" },
    { text: "Run tests", status: "pending", group: "" },
  ]);
  expect(actor.checklist.at).toBe(2000);
  // An earlier transcript timestamp does not replace the newer hook checklist.
  reader.record(
    tail,
    req,
    {
      step_index: 1,
      type: "PLANNER_RESPONSE",
      tool_calls: [{ name: "update_steps", args: { steps: JSON.stringify([{ title: "Old", status: "pending" }]) } }],
    },
    true,
    1,
  );
  reader.record(tail, req, { step_index: 2, type: "GENERIC", source: "MODEL", status: "DONE", content: "OK" }, true, 2);
  actor.observeChecklist(tail.checklist!);
  expect(actor.checklist.items[0].text).toBe("Build UI");
  expect(actor.checklist.at).toBe(2000);
  // Clearing via an empty step list replaces the checklist.
  send("PostToolUse", { toolCall: { name: "update_steps", args: { steps: [] } } }, 3000);
  expect(actor.checklist.items).toEqual([]);
  expect(actor.checklist.at).toBe(3000);
});

test("Antigravity pauses when a completed Stop still awaits background work and resumes on wake", () => {
  const registry = new Registry(),
    actor = registry.get("antigravity", session),
    send = (event: string, fields: Record<string, unknown>, seq: number) => {
      const hook = decode({ conversationId: session, hookEventName: event, ...fields });
      expect(hook).not.toBeNull();
      return registry.observeHook(actor, hook!, BigInt(seq), false, seq);
    };
  send("PreInvocation", { initialNumSteps: 0 }, 100);
  // Mid-turn continuations do not reset activity or turn identity.
  actor.state.setActivity("Running tests");
  expect(send("PreInvocation", { initialNumSteps: 0, invocationNum: 2 }, 150)).toBe(false);
  expect(actor.state.activity.text()).toBe("Running tests");
  expect(actor.state.turnId()).toBe("step-0");
  // Pausing on background work suppresses the finished bell.
  expect(send("Stop", { terminationReason: "NO_TOOL_CALL", fullyIdle: false }, 200)).toBe(false);
  expect(actor.state.state).toBe("idle");
  expect(actor.state.paused).toBe(true);
  expect(actor.paused_at).toBe(200n);
  expect(actor.paused_for_wakeup).toBe(true);
  // Waking via a continuation PreInvocation (invocationNum > 0) resumes work and lets the real Stop ring.
  send("PreInvocation", { initialNumSteps: 3 }, 300);
  expect(send("Stop", { terminationReason: "NO_TOOL_CALL", fullyIdle: false }, 400)).toBe(false);
  expect(actor.state.paused).toBe(true);
  send("PreInvocation", { initialNumSteps: 3, invocationNum: 1 }, 450);
  expect(actor.state.paused).toBe(false);
  expect(actor.state.state).toBe("working");
  expect(actor.state.turnId()).toBe("step-3:1");
  expect(send("Stop", { terminationReason: "NO_TOOL_CALL", fullyIdle: true }, 500)).toBe(true);
  expect(actor.state.paused).toBe(false);
  expect(actor.state.state).toBe("idle");
  // Waking via PostToolUse also clears the pause and returns to working.
  send("PreInvocation", { initialNumSteps: 6 }, 550);
  expect(send("Stop", { terminationReason: "NO_TOOL_CALL", fullyIdle: false }, 600)).toBe(false);
  expect(actor.state.paused).toBe(true);
  send("PostToolUse", { toolCall: { name: "run_command", args: { CommandLine: "bun test" } } }, 650);
  expect(actor.state.paused).toBe(false);
  expect(actor.state.state).toBe("working");
  send("Stop", { terminationReason: "NO_TOOL_CALL", fullyIdle: true }, 680);
  expect(actor.state.paused).toBe(false);
  expect(actor.state.state).toBe("idle");
  // Interrupted and failed stops do not pause even if fullyIdle is false.
  for (const [reason, seq] of [
    ["USER_CANCELED", 700],
    ["ERROR", 900],
  ] as const) {
    send("PreInvocation", { initialNumSteps: seq }, seq);
    send("Stop", { terminationReason: reason, fullyIdle: false }, seq + 100);
    expect(actor.state.paused).toBe(false);
    expect(actor.state.state).toBe("idle");
  }
  // A watched pane suppresses the finished bell even on a full Stop.
  send("PreInvocation", { initialNumSteps: 1100 }, 1100);
  const stop = decode({
    conversationId: session,
    hookEventName: "Stop",
    terminationReason: "NO_TOOL_CALL",
    fullyIdle: true,
  });
  expect(registry.observeHook(actor, stop!, 1200n, true, 1200)).toBe(false);
  expect(actor.state.state).toBe("idle");
});

test("Antigravity metadata ignores parent not_fully_idle, clears pause on killed, and reads child not_fully_idle", () => {
  const account = mkdtempSync(join(tmpdir(), "corgi-agy-idle-")),
    root = directory(account);
  mkdirSync(root, { recursive: true });
  const db = new Database(database(root));
  try {
    db.exec(
      "CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT, agent_name TEXT, workspace_uris TEXT, last_modified_time TEXT, parent_conversation_id TEXT, status TEXT, not_fully_idle INTEGER, killed INTEGER)",
    );
    const set = db.query(
      "INSERT OR REPLACE INTO conversation_summaries VALUES (?, 'Work', 'self', '[]', '2025-01-01T00:00:00Z', ?, ?, ?, ?)",
    );
    const read = () => {
      const snap = new Snapshot({ pane: 1, pid: 1, actor: 0, generation: 1n }, session, "unknown");
      snap.lifecycle = false;
      metadata(db, root, snap);
      return snap;
    };
    set.run(session, "", "CASCADE_RUN_STATUS_IDLE", 1, 0);
    expect(read().killed).toBe(false);
    set.run(session, "", "CASCADE_RUN_STATUS_IDLE", 0, 0);
    expect(read().killed).toBe(false);
    set.run(session, "", "CASCADE_RUN_STATUS_RUNNING", 1, 0);
    expect(read().killed).toBe(false);
    set.run(session, "", "CASCADE_RUN_STATUS_RUNNING", 1, 1);
    expect(read().killed).toBe(true);
    set.run(session, "", "CASCADE_RUN_STATUS_IDLE", 0, 0);
    set.run(child, session, "CASCADE_RUN_STATUS_IDLE", 1, 0);
    expect(read().children.map(c => [c.session, c.state, c.killed])).toEqual([[child, "working", false]]);
    set.run(child, session, "CASCADE_RUN_STATUS_IDLE", 1, 1);
    expect(read().children.map(c => [c.session, c.state, c.killed])).toEqual([[child, "idle", true]]);
  } finally {
    db.close();
    rmSync(account, { recursive: true, force: true });
  }
});

test("Antigravity's model list preserves separate effort variants", () => {
  expect(catalog("gemini-low\tGemini (Low)\ngemini-high\tGemini (High)\ninvalid line", true).map(m => m.id)).toEqual([
    "gemini-low",
    "gemini-high",
  ]);
});

test("Antigravity ACP queues prompts through setup, scopes approvals, and closes a cancelled turn", () => {
  class Pipe extends Stdio {
    incoming: unknown[] = [];
    sent: unknown[] = [];
    override read() {
      return this.incoming.splice(0);
    }
    override write(v: unknown) {
      this.sent.push(v);
    }
  }
  const io = new Pipe(),
    client = new Antigravity(io, { cwd: "/tmp", instructions: "concise", model: "gemini-low", effort: "low" });
  const response = (id: string, result: unknown) => {
    io.incoming.push({ id, result });
    return client.take();
  };
  client.send({ kind: "prompt", text: "first" });
  client.send({ kind: "prompt", text: "second" });
  response("init", {});
  expect(io.sent.at(-1)).toMatchObject({
    method: "session/new",
    params: { cwd: "/tmp", _meta: { antigravity: { systemPrompt: { append: "concise" } } } },
  });
  response("new", { sessionId: session });
  expect(io.sent.at(-1)).toMatchObject({ method: "session/set_model", params: { modelId: "gemini-low" } });
  response("model", {});
  expect(io.sent.at(-1)).toMatchObject({ method: "session/set_config_option", params: { value: "low" } });
  expect(response("effort", {}).map(e => e.kind)).toEqual(["conversation", "ready", "turn"]);
  io.incoming.push({
    id: 7,
    method: "session/request_permission",
    params: {
      sessionId: session,
      toolCall: { title: "read file", kind: "read" },
      options: [
        { kind: "allow_always", optionId: "always" },
        { kind: "allow_once", optionId: "once" },
      ],
    },
  });
  expect(client.take()).toMatchObject([{ kind: "request", id: "7" }]);
  client.send({ kind: "answer", request: "7", allow: true });
  expect(io.sent.at(-1)).toMatchObject({ id: 7, result: { outcome: { optionId: "once" } } });
  expect(() => client.send({ kind: "answer", request: "7", allow: true })).toThrow("NoRequest");
  io.incoming.push({
    method: "session/update",
    params: { sessionId: session, update: { sessionUpdate: "agent_message_chunk", content: { text: "hello" } } },
  });
  expect(
    response("turn-1", {
      stopReason: "end_turn",
      usage: { inputTokens: 11, cachedReadTokens: 15, outputTokens: 3 },
    }).map(e => e.kind),
  ).toEqual(["partial", "message", "usage", "turn", "turn"]);
  expect(io.sent.at(-1)).toMatchObject({ id: "turn-2", params: { prompt: [{ type: "text", text: "second" }] } });
  const restored = Antigravity.restore(json.clone(client.save(false)), false);
  expect(restored.save(false).state).toMatchObject({
    turn: "turn-2",
    tokens: { input: 26n, cached_input: 15n, output: 3n },
  });
  restored.close();
  client.send({ kind: "interrupt" });
  expect(io.sent.at(-1)).toMatchObject({ method: "session/cancel", params: { sessionId: session } });
  expect(response("turn-2", { stopReason: "cancelled" })).toMatchObject([
    { kind: "turn", phase: "ended", outcome: "interrupted" },
  ]);
});

test("Antigravity YOLO disables default auto mode without clobbering explicit mode or settings", async () => {
  expect(adapter.launch.start({ permissions: "bypass", model: null, args: [] })).toEqual([
    "--dangerously-skip-permissions",
    "--settings",
    '{"agentMode":""}',
  ]);
  expect(adapter.launch.start({ permissions: "bypass", model: "gemini-4-neon", args: ["--effort", "high"] })).toEqual([
    "--dangerously-skip-permissions",
    "--model",
    "gemini-4-neon",
    "--settings",
    '{"agentMode":""}',
    "--effort",
    "high",
  ]);
  expect(adapter.launch.start({ permissions: "default", model: null, args: [] })).toEqual([]);
  expect(
    adapter.launch.start({ permissions: "bypass", model: null, args: ["--settings", '{"editorMode":"vim"}'] }),
  ).toEqual(["--dangerously-skip-permissions", "--settings", '{"agentMode":"","editorMode":"vim"}']);
  expect(
    adapter.launch.start({ permissions: "bypass", model: null, args: ["--settings", '{"agentMode":"auto"}'] }),
  ).toEqual(["--dangerously-skip-permissions", "--settings", '{"agentMode":"auto"}']);
  expect(adapter.launch.start({ permissions: "bypass", model: null, args: ["--mode", "plan"] })).toEqual([
    "--dangerously-skip-permissions",
    "--mode",
    "plan",
  ]);
  const dir = mkdtempSync(join(tmpdir(), "corgi-agy-settings-"));
  try {
    const file = join(dir, "custom.json");
    writeFileSync(file, '{"editorMode":"vim"}');
    const started = adapter.launch.start({ permissions: "bypass", model: null, args: ["--settings", file] });
    expect(started).toEqual(["--dangerously-skip-permissions", "--settings", file]);
    expect((await adapter.launch.prepare!(started, "agy"))?.args).toEqual([
      "--settings",
      '{"agentMode":"","editorMode":"vim"}',
      "--dangerously-skip-permissions",
    ]);
    writeFileSync(file, '{"agentMode":"plan","editorMode":"vim"}');
    expect((await adapter.launch.prepare!(started, "agy"))?.args).toEqual(started);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Antigravity registers Gemini model prices for equivalent token counts", () => {
  for (const [model, cost] of [
    ["gemini-4-neon-high", 3000n],
    ["gemini-4-carbon-medium", 4000n],
    ["gemini-4-argon-low", 4000n],
    ["gemini-4-hydrogen-xhigh", 1500n],
    ["gemini-3.8-flash-high", 750n],
  ] as const)
    expect(prices.lookup(model)?.input).toBe(cost);
});

test("Antigravity's screen settles a working turn when a Stop hook is missed", () => {
  const watcher = adapter.watch(""),
    memory = new Tracker(),
    known = (overrides: Partial<Known> = {}): Known => ({
      state: "working",
      authoritative: true,
      pending_stop: false,
      permission_review: false,
      prompt: new PromptWatch(),
      ...overrides,
    }),
    composer = "────────────\n>\n────────────",
    idle = { id: 1, title: "", text: () => "Done\n" + composer + "\n? for shortcuts" },
    working = {
      id: 1,
      title: "",
      text: () => "Mentioned ? for shortcuts\n⣾  Running command...\n" + composer + "\nesc to cancel",
    };
  // Brief idle readings reset if the screen returns to working.
  expect(watcher.read(idle, memory, known(), 100).interrupted).toBe(false);
  expect(watcher.read(working, memory, known(), 100 + 1000000).interrupted).toBe(false);
  expect(memory.idle_since).toBe(0);
  // Sustained idle settles a turn whose Stop hook was dropped.
  expect(watcher.read(idle, memory, known(), 2000000).interrupted).toBe(false);
  expect(watcher.read(idle, memory, known(), 2000000 + 1500000).interrupted).toBe(true);
  expect(memory.idle_since).toBe(0);
  // An interrupt key settles after the shorter confirmation window.
  memory.interrupt_key_at = 4000000;
  expect(watcher.read(idle, memory, known(), 4000000).interrupted).toBe(false);
  expect(watcher.read(idle, memory, known(), 4000000 + 250000).interrupted).toBe(true);
  expect(memory.interrupt_key_at).toBe(0);
  // Paused/idle turns and pending stops are untouched.
  expect(watcher.read(idle, memory, known({ state: "idle" }), 5000000).interrupted).toBe(false);
  expect(watcher.read(idle, memory, known({ pending_stop: true }), 5000000 + 2000000).interrupted).toBe(false);
  expect(memory.idle_since).toBe(0);
});
