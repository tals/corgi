import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { teamMod } from "./team_mod";
import { adapter } from "./index";

function installed() {
  const root = mkdtempSync(join(tmpdir(), "corgi-claude-team-"));
  const { path, outcome } = teamMod(root, "install");
  expect(outcome).toBe("added");
  return {
    root,
    path,
    [Symbol.dispose]() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("installs, repairs and removes the Claude mod alongside user files", () => {
  using mod = installed();
  const entry = join(mod.path, "hooks/register.js");
  expect(teamMod(mod.root, "status").outcome).toBe("present");
  expect(teamMod(mod.root, "install").outcome).toBe("present");
  writeFileSync(entry, "// Corgi's Claude team completion mod.\n");
  expect(teamMod(mod.root, "status").outcome).toBe("partial");
  expect(teamMod(mod.root, "install").outcome).toBe("added");
  writeFileSync(join(mod.path, "notes"), "keep");
  expect(teamMod(mod.root, "uninstall").outcome).toBe("removed");
  expect(readFileSync(join(mod.path, "notes"), "utf8")).toBe("keep");
  expect(teamMod(mod.root, "status").outcome).toBe("absent");
});

test.each(["leader", "reviewer"])("reports one team completion when %s finishes first", async first => {
  using mod = installed();
  const { register } = await import(join(mod.path, "hooks/register.js"));
  const handlers = new Map();
  register((name: string, ...args: unknown[]) => handlers.set(name, args.at(-1)));
  const sent: unknown[] = [];
  const reviewer = { id: "a1", name: "reviewer", teammateId: "reviewer@team", status: "running" };
  const api = {
    agent: { list: () => [reviewer] },
    process: { run: (_args: string[], options: { stdin: string }) => sent.push(JSON.parse(options.stdin)) },
    env: { get: () => "configured" },
  };
  const fire = async (name: string, event: object) => {
    const handler = handlers.get(name);
    if (name === "turn.step") return handler(api, event, async function* () {}).next();
    return handler(api, event, (e: object) => e);
  };
  const stop = {
    hook_event_name: "Stop",
    session_id: "leader",
    prompt_id: "prompt",
    background_tasks: [{ type: "teammate", status: "running" }],
  };
  let turn = "initial";
  const complete = () => fire("turn.complete", { turnId: turn, reason: "answer" });
  await fire("turn.step", { turnId: turn, index: 0 });
  await fire("turn.step", { agentId: "a1", index: 0 });
  await fire("turn.step", { turnId: turn, index: 1 });
  await fire("classic.Stop", stop); // A hook asks for another answer.
  expect(adapter.hook!(stop)?.outcome).toBeNull();
  await fire("classic.Stop", stop);
  if (first === "reviewer") reviewer.status = "idle";
  await complete();
  await fire("turn.complete", { reason: "answer", agentId: "a1" });
  expect(sent).toBeEmpty();
  reviewer.status = "idle";
  await fire("session.receive", {
    origin: { teammate: "reviewer" },
    text: '{"type":"idle_notification","from":"reviewer"}',
  });
  await complete(); // The previous leader reply cannot answer the newly delivered message.
  turn = "follow-up";
  await fire("turn.step", { turnId: turn, index: 0 });
  await fire("classic.Stop", stop);
  await fire("turn.complete", { turnId: "initial", reason: "answer" });
  expect(sent).toBeEmpty();
  await complete();
  expect(sent).toHaveLength(1);
  expect(adapter.hook!(sent[0])).toMatchObject({
    kind: "stop",
    session: "leader",
    turn: "prompt",
    outcome: "completed",
  });
  await fire("turn.step", { turnId: turn, index: 0 });
  await fire("classic.Stop", {
    ...stop,
    background_tasks: [...stop.background_tasks, { type: "shell", status: "running" }],
  });
  await complete();
  expect(sent).toHaveLength(1);
});

async function team(roster: object[]) {
  const mod = installed();
  const { register } = await import(join(mod.path, "hooks/register.js"));
  const handlers = new Map();
  register((name: string, ...args: unknown[]) => handlers.set(name, args.at(-1)));
  const sent: unknown[] = [];
  const api = {
    agent: { list: () => roster },
    process: { run: (_args: string[], options: { stdin: string }) => sent.push(JSON.parse(options.stdin)) },
    env: { get: () => "configured" },
  };
  const fire = async (name: string, event: object) => {
    const handler = handlers.get(name);
    if (name === "turn.step") return handler(api, event, async function* () {}).next();
    return handler(api, event, (e: object) => e);
  };
  // A leader turn ends with an answer.
  const end = async (turnId: string, tasks: object[] = [{ type: "teammate", status: "running" }]) => {
    await fire("classic.Stop", {
      hook_event_name: "Stop",
      session_id: "leader",
      prompt_id: turnId,
      background_tasks: tasks,
    });
    await fire("turn.complete", { turnId, reason: "answer" });
  };
  // One leader turn with a single model request.
  const turn = async (turnId: string, tasks?: object[]) => {
    await fire("turn.step", { turnId, index: 0 });
    await end(turnId, tasks);
  };
  return {
    fire,
    end,
    turn,
    sent,
    [Symbol.dispose]() {
      mod[Symbol.dispose]();
    },
  };
}

test.each(["running", "idle"])("reports the leader done when a subagent's teammate is %s", async status => {
  using t = await team([{ id: "a2", name: "reviewer", teammateId: "reviewer@team", status, parentId: "a1" }]);
  const busy = [
    { type: "subagent", status: "running" },
    { type: "teammate", status: "running" },
  ];
  // Its idle notification goes to the subagent, so the leader never receives it.
  await t.fire("turn.step", { agentId: "a2", index: 0 });
  await t.turn("t1", busy);
  expect(t.sent).toBeEmpty();
  await t.turn("t2");
  expect(t.sent).toHaveLength(1);
  expect(adapter.hook!(t.sent[0])).toMatchObject({ kind: "stop", session: "leader", turn: "t2", outcome: "completed" });
  await t.fire("turn.complete", { turnId: "t2", reason: "answer" });
  expect(t.sent).toHaveLength(1);
  await t.turn("t3", busy); // A message revived the subagent.
  expect(t.sent).toHaveLength(1);
  await t.turn("t4"); // It finished again.
  expect(t.sent).toHaveLength(2);
  expect(adapter.hook!(t.sent[1])).toMatchObject({ turn: "t4", outcome: "completed" });
});

test.each(["running", "idle"])(
  "keeps the leader busy when a subagent's teammate in its own pane is %s",
  async status => {
    using t = await team([
      { id: "reviewer@team", name: "reviewer", teammateId: "reviewer@team", status, parentId: "a1" },
    ]);
    await t.turn("t1");
    expect(t.sent).toBeEmpty();
  },
);

test("waits only for the leader's own teammates in a mixed team", async () => {
  const own = { id: "a3", name: "writer", teammateId: "writer@team", status: "running" };
  using t = await team([
    own,
    { id: "a2", name: "reviewer", teammateId: "reviewer@team", status: "running", parentId: "a1" },
  ]);
  await t.fire("turn.step", { agentId: "a3", index: 0 });
  await t.fire("turn.step", { agentId: "a2", index: 0 });
  await t.turn("t1");
  expect(t.sent).toBeEmpty();
  own.status = "idle";
  // The leader's request started before the notification arrived, so this turn cannot answer it.
  await t.fire("turn.step", { turnId: "t2", index: 0 });
  await t.fire("session.receive", {
    origin: { teammate: "writer" },
    text: '{"type":"idle_notification","from":"writer"}',
  });
  await t.end("t2");
  expect(t.sent).toBeEmpty();
  await t.turn("t3");
  expect(t.sent).toHaveLength(1);
  expect(adapter.hook!(t.sent[0])).toMatchObject({ turn: "t3", outcome: "completed" });
});
