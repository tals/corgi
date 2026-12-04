import { expect, test } from "bun:test";
import { List, type Item } from "../../activity/checklist";
import { decode } from "./hooks";
import { parse } from "./steps";

const session = "a53504fb-0568-49bf-af86-c5844676936b";

test("Antigravity checklists map every update_steps status from arrays and compact JSON strings", () => {
  const input = [
    { title: "Plan", status: "pending" },
    { title: "Build", status: "in_progress" },
    { title: "Blocked build", status: "failed" },
    { title: "Setup", status: "done" },
    { title: "Optional", status: "skipped" },
  ];
  const expected: Item[] = [
    { text: "Plan", status: "pending", group: "" },
    { text: "Build", status: "active", group: "" },
    { text: "Blocked build", status: "blocked", group: "" },
    { text: "Setup", status: "done", group: "" },
    { text: "Optional", status: "dropped", group: "" },
  ];
  for (const args of [{ steps: input }, { steps: JSON.stringify(input) }]) {
    const list = parse(args, 7);
    expect(list?.items).toEqual(expected);
    expect(list?.partial).toBe(false);
    expect(list?.at).toBe(7);
  }
  expect(parse({ steps: [] })).toEqual(new List());
  expect(parse({ steps: "[]" })).toEqual(new List());
  for (const bad of [undefined, {}, { steps: null }, { steps: "{}" }, { steps: "[truncated" }, { steps: 42 }])
    expect(parse(bad)).toBeNull();
});

test("Antigravity step statuses require strict enum equality and unreadable entries mark the list partial", () => {
  const invalid: unknown[] = [
    ["pending"],
    {},
    { toString: () => "pending" },
    { toString: null, valueOf: null },
    null,
    0,
    true,
    "toString",
    "constructor",
    "unknown",
  ];
  const list = parse({
    steps: [null, "bad step", [], { title: {}, status: "pending" }, { title: " Keep\n going ", status: "pending" }],
  });
  expect(list).toEqual(new List([{ text: "Keep going", status: "pending", group: "" }]));
  for (const status of invalid) {
    const unread = parse({ steps: [{ title: "Invalid", status }] });
    expect(unread?.items).toEqual([]);
    expect(unread?.partial).toBe(true);
  }
});

test("Antigravity checklist hooks apply only on successful update_steps finishes", () => {
  const stepList = [
    { title: " Setup\n ", status: "done" },
    { title: " Build\tUI ", status: "in_progress" },
  ];
  const toolCall = { name: "update_steps", args: { steps: stepList } };
  expect(decode({ conversationId: session, hookEventName: "PreToolUse", toolCall })?.checklist).toBeNull();
  expect(
    decode({ conversationId: session, hookEventName: "PostToolUse", toolCall, error: "invalid" })?.checklist,
  ).toBeNull();
  expect(
    decode({
      conversationId: session,
      hookEventName: "PostToolUse",
      toolCall: { name: "update_steps", args: { steps: "bad" } },
    })?.checklist,
  ).toBeNull();
  const hook = decode({ conversationId: session, hookEventName: "PostToolUse", toolCall });
  expect(hook?.kind).toBe("tool_finish");
  expect(hook?.checklist).toEqual(
    new List([
      { text: "Setup", status: "done", group: "" },
      { text: "Build UI", status: "active", group: "" },
    ]),
  );
  expect(
    decode({
      conversationId: session,
      hookEventName: "PostToolUse",
      toolCall: { name: "update_steps", args: { steps: [] } },
    })?.checklist,
  ).toEqual(new List());
});
