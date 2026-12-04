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
