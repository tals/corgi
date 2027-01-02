import { test, expect } from "bun:test";
import { Inventory, Ended, classify, capacity } from "./background_tasks";
import * as claudeConversation from "../providers/claude/conversation";
test("provider tasks retain identity, descriptions and bounded categories", () => {
  const inventory = claudeConversation.inventory(
    [
      {
        id: "1",
        type: "shell",
        status: "running",
        description: "Check parser",
        command: "bun test",
      },
      { id: "1", type: "shell", command: "bun test" },
      { id: "2", type: "subagent", description: "Ignore" },
      { id: "3", type: "shell", status: "completed", command: "bun build" },
    ],
    123,
  )!;
  expect(inventory.len).toBe(1);
  expect(inventory.items[0].label.text()).toBe("Check parser");
  expect(inventory.items[0].group).toBe("tests");
  expect(inventory.live).toBe(false);
  for (const [command, group] of [
    ["./scripts/zig build test", "tests"],
    ["bun run dev", "servers"],
    ["python3 -m pytest tests", "tests"],
    ["python3 -m http.server 8000", "servers"],
    ["echo 'test server'", "commands"],
    ["JOBS=4 CI=1 bun run test:parallel", "tests"],
    ["bun run build:release", "builds"],
    ["PORT=3000 npm run dev:web", "servers"],
    ["FOO=bar", "commands"],
    // Servers however they're started, and any step that is one.
    ["npm start", "servers"],
    ["npx -y vite --port 3000", "servers"],
    ["node --inspect dist/server.js", "servers"],
    ["python manage.py runserver", "servers"],
    ["python -m uvicorn app:app", "servers"],
    ["uv run uvicorn app:app --reload", "servers"],
    ["pnpm --filter web dev", "servers"],
    ["yarn workspace web start", "servers"],
    ["docker compose up", "servers"],
    ['cd "/my app" && npm run dev > dev.log 2>&1', "servers"],
    ["nohup npm run dev &", "servers"],
    ["npm run build && npm start 2>&1 | tee log", "servers"],
    // Runs that end, though they mention one.
    ["docker compose up -d", "commands"],
    ["docker compose up --detach --build", "commands"],
    ["docker compose -f dev.yml up --wait", "commands"],
    ["systemctl start nginx", "commands"],
    ["npm install vite", "commands"],
    ["cat server.js", "commands"],
    ["ssh box 'npm start'", "commands"],
    ["cargo test --package server", "tests"],
    ["npx vite build", "builds"],
    ["cd web && npx vitest run", "tests"],
    ["bun test && echo done", "tests"],
  ] as const)
    expect(classify(command)).toBe(group);
  for (let i = 0; i < capacity + 1; i++) inventory.append(`task-${i}`, "Build", "bun run build");
  expect(inventory.len).toBe(capacity);
  expect(inventory.truncated).toBe(true);
});
test("task labels summarize commands and bound provider prose", () => {
  const inventory = new Inventory();
  for (const [i, [description, command, label]] of [
    ["", "./scripts/zig build test -Doptimize=ReleaseSafe -Dcodesign=false", "Running tests"],
    ["", "bun run dev --host 0.0.0.0 --port 3000", "Running development server"],
    ["", "python3 -c 'a very long inline program'", "Running Python task"],
    ["", "sh -c 'cd /long/path && complex-command --many-flags'", "Running shell task"],
    ["Check parser", "bun test", "Check parser"],
    ["bun test", "bun test", "Running tests"],
    ["Run the parser tests and validate all generated fixtures", "bun test", "Run the parser tests and validate…"],
  ].entries()) {
    inventory.append(String(i), description, command);
    expect(inventory.items[i].label.text()).toBe(label);
  }
});
test("a Claude Stop lists the shells that can wake it, and the transcript ends them", () => {
  const monitors = new Set(["m1", "m2", "b1", "w1"]);
  const shells = claudeConversation.shells(
    [
      { id: "m1", type: "shell", status: "running", command: "tail -F build.log" },
      { id: "m2", type: "shell", status: "completed" },
      { id: "m1", type: "shell", status: "running" },
      { id: "b1", type: "shell", status: "pending", command: "bun test" },
      { id: "a1", type: "subagent", status: "running" },
      { id: "", type: "shell", status: "running" },
      // A server no Monitor started may never end.
      { id: "s1", type: "shell", status: "running", command: "bun run dev" },
      // A Monitor wakes it whatever it runs.
      { id: "w1", type: "shell", status: "running", command: "bun run dev" },
      // A plain background command wakes it when it ends.
      { id: "r1", type: "shell", status: "running", command: "JOBS=4 bun run test:parallel" },
    ],
    monitors,
  );
  expect(shells.slice().map(id => id.text())).toEqual(["m1", "b1", "w1", "r1"]);
  const ended = new Ended();
  ended.add("x1");
  shells.drop(ended);
  expect(shells.len).toBe(4);
  ended.add("m1");
  ended.add("b1");
  ended.add("w1");
  ended.add("r1");
  shells.drop(ended);
  expect(shells.len).toBe(0);
  expect(claudeConversation.shells(null, monitors).len).toBe(0);
  for (let i = 0; i < Ended.limit + 1; i++) ended.add(`t${i}`);
  expect(ended.len).toBe(Ended.limit);
  expect(ended.listed("x1")).toBe(false);
  expect(ended.listed("t0")).toBe(false);
  expect(ended.listed("t1")).toBe(true);
  expect(ended.listed("t16")).toBe(true);
});
