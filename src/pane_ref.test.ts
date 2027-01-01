import { expect, test } from "bun:test";
import { matches, parse } from "./pane_ref";

const id = "0f315d2b-dd8d-4ce2-93db-6831458ca975";

test("a pane's number and a whole session ID of a known provider are references", () => {
  expect(parse("pane 945")).toEqual({ pane: 945 });
  expect(parse("Pane 1")).toEqual({ pane: 1 });
  expect(parse("session 12")).toEqual({ pane: 12 });
  expect(parse("Session 12")).toEqual({ pane: 12 });
  // The first number of a list keeps its word.
  expect(parse("panes 12")).toEqual({ pane: 12 });
  expect(parse("Sessions 12 on work")).toEqual({ pane: 12, on: "work" });
  expect(parse("pane 12 on my-server.lan")).toEqual({ pane: 12, on: "my-server.lan" });
  expect(parse(`claude:${id}`)).toEqual({ provider: "claude", session: id });
  expect(parse("opencode2:ses_01J9ZK3V5Q8W2N4R6T8Y0ABCDE")).toEqual({
    provider: "opencode2",
    session: "ses_01J9ZK3V5Q8W2N4R6T8Y0ABCDE",
  });
});

test.each([
  `foo:${id}`,
  "claude:0f315d2b",
  "pane 0",
  "pane 007",
  "PANE 3",
  "https://example.com/",
  "file:///tmp/shot.png",
  "src/app.ts:42",
])("%s is no reference", uri => {
  expect(parse(uri)).toBeNull();
});

test("an unknown provider's conversation still isn't a file's name", () => {
  expect(matches(`foo:${id}`)).toBe(true);
  expect(matches("Makefile:42")).toBe(false);
});
