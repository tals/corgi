import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import * as fileAccess from "./file_access";
import * as fileRef from "./file_ref";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("reads a found path's line, range and column", () => {
  expect(fileRef.parse("src/a.ts", true)).toEqual({ path: "src/a.ts", line: null, end_line: null, column: null });
  expect(fileRef.parse("src/a.ts:12", true)).toEqual({ path: "src/a.ts", line: 12, end_line: null, column: null });
  expect(fileRef.parse("src/a.ts:12:3", true)).toEqual({ path: "src/a.ts", line: 12, end_line: null, column: 3 });
  expect(fileRef.parse("~/x.py:4", true)).toEqual({ path: "~/x.py", line: 4, end_line: null, column: null });
  expect(fileRef.parse("src/providers/antigravity/account.ts:313-316", true)).toEqual({
    path: "src/providers/antigravity/account.ts",
    line: 313,
    end_line: 316,
    column: null,
  });
  expect(fileRef.parse("src/a.ts:313:4-316:8", true)).toEqual({
    path: "src/a.ts",
    line: 313,
    end_line: 316,
    column: 4,
  });
  expect(fileRef.parse("src/a.ts:313:4-L316", true)).toEqual({
    path: "src/a.ts",
    line: 313,
    end_line: 316,
    column: 4,
  });
  expect(fileRef.parse("src/a.ts:313:4-12", true)).toEqual({
    path: "src/a.ts",
    line: 313,
    end_line: null,
    column: 4,
  });
  // Degenerate or reversed ranges collapse to the starting line.
  expect(fileRef.parse("src/a.ts:313-313", true)).toEqual({
    path: "src/a.ts",
    line: 313,
    end_line: null,
    column: null,
  });
  expect(fileRef.parse("src/a.ts:316-313", true)).toEqual({
    path: "src/a.ts",
    line: 316,
    end_line: null,
    column: null,
  });
});

test("reads file links on this machine, with lines or ranges after the path or in the fragment", () => {
  expect(fileRef.parse("file:///tmp/a%20b.ts", false)).toEqual({
    path: "/tmp/a b.ts",
    line: null,
    end_line: null,
    column: null,
  });
  expect(fileRef.parse("file:///tmp/a.ts:7:2", false)).toEqual({
    path: "/tmp/a.ts",
    line: 7,
    end_line: null,
    column: 2,
  });
  expect(fileRef.parse("file:///tmp/a.ts:313-316", false)).toEqual({
    path: "/tmp/a.ts",
    line: 313,
    end_line: 316,
    column: null,
  });
  expect(fileRef.parse("file:///tmp/a.ts:313:4-316:8", false)).toEqual({
    path: "/tmp/a.ts",
    line: 313,
    end_line: 316,
    column: 4,
  });
  expect(fileRef.parse("file:///tmp/a.ts#L9", false)).toEqual({
    path: "/tmp/a.ts",
    line: 9,
    end_line: null,
    column: null,
  });
  expect(fileRef.parse("file:///tmp/a.ts#L313-L316", false)).toEqual({
    path: "/tmp/a.ts",
    line: 313,
    end_line: 316,
    column: null,
  });
  expect(fileRef.parse("file:///tmp/a.ts#L313-316", false)).toEqual({
    path: "/tmp/a.ts",
    line: 313,
    end_line: 316,
    column: null,
  });
  expect(fileRef.parse("file:///tmp/a.ts#313-316", false)).toEqual({
    path: "/tmp/a.ts",
    line: 313,
    end_line: 316,
    column: null,
  });
  expect(fileRef.parse("file:///tmp/a.ts#L313C4-L316C8", false)).toEqual({
    path: "/tmp/a.ts",
    line: 313,
    end_line: 316,
    column: 4,
  });
  expect(fileRef.parse("file:///tmp/a.ts#L313:4-316:8", false)).toEqual({
    path: "/tmp/a.ts",
    line: 313,
    end_line: 316,
    column: 4,
  });
  expect(fileRef.parse("file:///tmp/a.ts#L313C4-C8", false)).toEqual({
    path: "/tmp/a.ts",
    line: 313,
    end_line: null,
    column: 4,
  });
  expect(fileRef.parse("file:///tmp/a.ts#L313-L313", false)).toEqual({
    path: "/tmp/a.ts",
    line: 313,
    end_line: null,
    column: null,
  });
  expect(fileRef.parse("file:///tmp/a.ts#heading-name", false)).toEqual({
    path: "/tmp/a.ts",
    line: null,
    end_line: null,
    column: null,
  });
  // Lines count from 1: a line 0 names none.
  expect(fileRef.parse("file:///tmp/a.log#L0", false)).toEqual({
    path: "/tmp/a.log",
    line: null,
    end_line: null,
    column: null,
  });
  expect(fileRef.parse("file:///tmp/a.log:0:0", false)).toEqual({
    path: "/tmp/a.log",
    line: null,
    end_line: null,
    column: null,
  });
  expect(fileRef.parse(`file://${hostname()}/tmp/a.ts`, false)?.path).toBe("/tmp/a.ts");
  expect(fileRef.parse("file://elsewhere.example/tmp/a.ts", false)).toBeNull();
  expect(fileRef.parse("https://example.com/a.ts", false)).toBeNull();
  // Another computer's daemon checks a link names its file.
  expect(fileRef.parse("file://elsewhere.example/tmp/a.ts", false, null)?.path).toBe("/tmp/a.ts");
});

test("resolves from the pane's folder and home, and tries a diff's a/ and b/ off", () => {
  expect(fileRef.absolute("src/a.ts", "/work", "/home/me")).toBe("/work/src/a.ts");
  expect(fileRef.absolute("../a.ts", "/work/sub", "/home/me")).toBe("/work/a.ts");
  expect(fileRef.absolute("~/notes.md", "/work", "/home/me")).toBe("/home/me/notes.md");
  expect(fileRef.absolute("/etc/hosts", "/work", "/home/me")).toBe("/etc/hosts");
  expect(fileRef.candidates("b/src/a.ts", "/work", "/home/me")).toEqual(["/work/b/src/a.ts", "/work/src/a.ts"]);
});

test("checks names in the background and only files count", async () => {
  const dir = mkdtempSync(join(tmpdir(), "corgi-ref-"));
  dirs.push(dir);
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "a.ts"), "x");
  let woke = 0;
  const resolver = new fileRef.Resolver(() => woke++, fileAccess.local("/nowhere"));
  const ask = (path: string) => resolver.get({ path, line: null, end_line: null, column: null }, dir, 0);
  expect(ask("src/a.ts").kind).toBe("pending");
  expect(ask("src").kind).toBe("pending");
  expect(ask("nope.ts").kind).toBe("pending");
  await Promise.all(resolver.checks);
  expect(ask("src/a.ts")).toEqual({ kind: "file", path: join(dir, "src", "a.ts"), size: 1, binary: false });
  expect(ask("src").kind).toBe("missing");
  expect(ask("nope.ts").kind).toBe("missing");
  expect(woke).toBe(3);
  expect(resolver.get({ path: "a/src/a.ts", line: 3, end_line: null, column: null }, dir, 0).kind).toBe("pending");
  await Promise.all(resolver.checks);
  expect(resolver.get({ path: "a/src/a.ts", line: 3, end_line: null, column: null }, dir, 0).kind).toBe("file");
});

test("a slow background check stays fresh after answering rather than expiring while in flight", async () => {
  let clock = 0,
    calls = 0;
  const gate = Promise.withResolvers<void>();
  const files: fileAccess.Files = {
    ...fileAccess.here,
    async find(path) {
      calls++;
      if (calls === 1) await gate.promise;
      return { path, size: 10, mtime: 0, id: "1", binary: false };
    },
  };
  const resolver = new fileRef.Resolver(
    () => {},
    files,
    () => clock,
  );
  const ref = { path: "/work/a.ts", line: null, end_line: null, column: null };
  expect(resolver.get(ref, "/work").kind).toBe("pending");
  expect(calls).toBe(1);
  // Stat takes longer than fresh_ms to return.
  clock = fileRef.fresh_ms + 500;
  gate.resolve();
  await Promise.all(resolver.checks);
  // Immediately after completing (and until fresh_ms later), it stays cached instead of re-checking.
  expect(resolver.get(ref, "/work").kind).toBe("file");
  expect(calls).toBe(1);
  clock += fileRef.fresh_ms - 1;
  expect(resolver.get(ref, "/work").kind).toBe("file");
  expect(calls).toBe(1);
  clock += 1;
  expect(resolver.get(ref, "/work").kind).toBe("file");
  expect(calls).toBe(2);
});
