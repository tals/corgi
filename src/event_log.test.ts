import { expect, test } from "bun:test";
import { Registry } from "./conversations";
import * as eventLog from "./event_log";
import { Hooks } from "./providers/common";
import { Session } from "./headless";
import { FakeClient } from "./fixtures/headless_client";

test("the oldest event is overwritten and pages cross the wrap in order", () => {
  const log = new eventLog.Log();
  expect(log.page(null, 10).entries).toEqual([]);
  for (let i = 0; i < eventLog.capacity + 2; ++i) log.append(String(i), "daemon");
  const all = log.page(null, 2 ** 32 - 1);
  expect(all.entries).toHaveLength(10_000);
  expect(all.entries[0].message).toBe("2");
  expect(log.page(0, 2).entries.map(e => e.message)).toEqual(["2", "3"]);
  expect(log.page(null, 4).entries.map(e => e.message)).toEqual(["9998", "9999", "10000", "10001"]);
});

test("search pages count words across fields and keep the same matching entry as the ring rolls", () => {
  const log = new eventLog.Log();
  const subject = (id: number): eventLog.Subject => ({ kind: "conversation", id, name: "Révision", provider: "codex" });
  for (let i = 0; i < eventLog.capacity; i++) {
    if (i % 7 === 0) log.append("finished a turn", "hook", subject(i));
    else log.append("pane opened", "daemon");
  }
  const query = "RÉVISION FINISHED hook codex",
    last = log.page(null, 3, query);
  expect(last.found).toBe(1429);
  expect(last.entries.map(e => e.subject?.id)).toEqual([9982, 9989, 9996]);
  const older = log.page(last.end, 3, query, -3);
  expect(older.entries[2].subject?.id).toBe(9975);
  log.append("finished a turn", "hook", subject(10000));
  expect(log.page(older.end, 3, query).entries).toEqual(older.entries);
  expect(log.page(older.end, 3, query, 3).entries).toEqual(last.entries);
  expect(log.page(0, 1, query).entries[0].subject?.id).toBe(7);
  expect(log.page(null, 3, "missing")).toMatchObject({ found: 0, entries: [] });
  const stamp = eventLog.timestamp(last.entries[0]).slice(0, 10);
  expect(log.page(null, 1, stamp).found).toBeGreaterThan(0);
});

test("a prompt can be found by a title that arrived after the prompt", () => {
  const log = new eventLog.Log();
  log.append("received a user message", "hook", { kind: "conversation", id: 2, provider: "claude", name: "" });
  log.append("detected as working", "screen", { kind: "pane", id: 2, provider: "claude", name: "" });
  const names = new Map([[2, "Review\nchanges"]]);
  expect(log.page(null, 10, "review claude", 0, names).entries.map(e => e.subject?.name)).toEqual(["Review changes"]);
  expect(log.page(null, 10).entries.map(e => e.subject?.name)).toEqual(["Review changes", ""]);
});

test("only accepted messages, state changes and confirmed completions reach the log", () => {
  const actor = new Registry().get("claude", "sample"),
    hooks = new Hooks(),
    prompt = hooks.decode({ hook_event_name: "UserPromptSubmit", session_id: "sample", prompt: "private prompt" })!,
    stop = hooks.decode({ hook_event_name: "Stop", session_id: "sample" })!,
    before = eventLog.recent.page(null, 0).next;
  actor.state.setName("Review");
  actor.observeHook(prompt, 1n, true, 100);
  actor.observeHook(prompt, 1n, true, 100);
  actor.observeHook({ ...prompt, continuation: true }, 2n, true, 101);
  actor.observeHook(stop, 3n, true, 103);
  actor.confirmStop(2n, "completed", 104);
  actor.confirmStop(3n, "completed", 105);
  actor.confirmStop(3n, "completed", 106);
  const page = eventLog.recent.page(null, eventLog.recent.page(null, 0).next - before);
  expect(page.entries.map(e => [e.message, e.source])).toEqual([
    ["received a user message", "hook"],
    ["detected as working", "hook"],
    ["finished a turn", "transcript"],
  ]);
  expect(page.entries.every(e => e.at > 0 && e.subject?.name === "Review" && e.subject.provider === "claude")).toBe(
    true,
  );
  expect(JSON.stringify(page.entries)).not.toContain("private prompt");
});

test("headless prompts and turn outcomes are recorded even before a viewer attaches", () => {
  const s = new Session(7, "codex", "/tmp", new FakeClient()),
    registry = new Registry();
  s.send({ kind: "prompt", text: "private prompt" });
  s.apply(registry, { kind: "turn", session: "a", turn: "t", phase: "started" });
  s.apply(registry, { kind: "turn", session: "a", turn: "t", phase: "ended", outcome: "failed" });
  s.markExited();
  expect(eventLog.recent.page(null, 4).entries.map(e => `${eventLog.reference(e.subject!)} ${e.message}`)).toEqual([
    "codex session 7 was sent a user message",
    "codex conversation 1 detected as working",
    "codex conversation 1 turn failed",
    "codex session 7 detected as done",
  ]);
});
