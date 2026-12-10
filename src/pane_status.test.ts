import { expect, test } from "bun:test";
import * as paneStatus from "./pane_status";

test("pane status resolves omitted state and attention from each other", () => {
  expect(paneStatus.resolve(null, null)).toEqual({ state: "idle", attention: "none" });
  expect(paneStatus.resolve(null, "needs_input")).toEqual({ state: "blocked", attention: "needs_input" });
  expect(paneStatus.resolve(null, "finished")).toEqual({ state: "idle", attention: "finished" });
  expect(paneStatus.resolve(null, "none")).toEqual({ state: "idle", attention: "none" });
  expect(paneStatus.resolve("blocked", null)).toEqual({ state: "blocked", attention: "needs_input" });
  expect(paneStatus.resolve("working", null)).toEqual({ state: "working", attention: "none" });
  expect(paneStatus.resolve("idle", null)).toEqual({ state: "idle", attention: "none" });
  expect(paneStatus.resolve("idle", "needs_input")).toEqual({ state: "idle", attention: "needs_input" });
  expect(paneStatus.resolve("blocked", "none")).toEqual({ state: "blocked", attention: "none" });
});

test("pane status cleans text and name to bounded single lines and picks fallback titles", () => {
  expect(paneStatus.cleanText("  3 questions\nsecond line  ")).toBe("3 questions");
  expect(paneStatus.cleanText("hi\x07there\x85next\x9b31mred")).toBe("hi there next 31mred");
  expect(paneStatus.cleanName("  Whistle 🔔\nmore")).toBe("Whistle 🔔");
  const base = { id: 4, label: "", command: "", cwd: "", status: null as paneStatus.View | null };
  expect(paneStatus.title(base)).toBe("pane 4");
  expect(paneStatus.title({ ...base, cwd: "/" })).toBe("/");
  expect(paneStatus.title({ ...base, cwd: "/home/me/app" })).toBe("app");
  expect(paneStatus.title({ ...base, cwd: "/home/me/app", command: "whistle" })).toBe("whistle");
  expect(paneStatus.title({ ...base, command: "whistle" }, "Inbox")).toBe("Inbox");
  expect(
    paneStatus.title(
      {
        ...base,
        command: "whistle",
        status: { state: "blocked", attention: "needs_input", text: "", name: "Whistle", changed_at: 1, unread: false },
      },
      "Inbox",
    ),
  ).toBe("Whistle");
  expect(
    paneStatus.title(
      {
        ...base,
        label: "Pinned label",
        status: { state: "blocked", attention: "needs_input", text: "", name: "Whistle", changed_at: 1, unread: false },
      },
      "Inbox",
    ),
  ).toBe("Pinned label");
});

test("pane status binds liveness to owner PID and parent PID and roundtrips views", () => {
  const created = paneStatus.create(
    process.pid,
    { state: "idle", attention: "finished", text: "Tests passed", name: "Runner" },
    12345,
  );
  expect(created).toMatchObject({
    owner: process.pid,
    parent: process.ppid,
    state: "idle",
    attention: "finished",
    text: "Tests passed",
    name: "Runner",
    changed_at: 12345,
    unread: true,
  });
  expect(paneStatus.alive(created)).toBe(true);
  expect(paneStatus.alive({ ...created, parent: -1 })).toBe(false);
  expect(() => paneStatus.create(1, { state: "idle", attention: "none", text: "", name: "" }, 1)).toThrow(
    "InvalidOwner",
  );
  const wire = paneStatus.view(created);
  expect(wire).toEqual({
    state: "idle",
    attention: "finished",
    text: "Tests passed",
    name: "Runner",
    changed_at: 12345,
    unread: true,
  });
  expect(paneStatus.parseView(wire)).toEqual(wire);
  expect(paneStatus.parseView(null)).toBeNull();
  expect(paneStatus.restore(created)).toEqual(created);
  expect(() => paneStatus.restore({ ...created, owner: 0 })).toThrow("Overflow");
  expect(() => paneStatus.restore({ ...created, owner: 1.5 })).toThrow("Overflow");
  expect(() => paneStatus.restore({ ...created, parent: -1 })).toThrow("Overflow");
  expect(() => paneStatus.restore({ ...created, changed_at: Number.NaN })).toThrow("Overflow");
  expect(() => paneStatus.restore({ ...created, state: "bogus" })).toThrow("InvalidEnumTag");
});
