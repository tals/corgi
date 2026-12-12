import { afterEach, expect, setSystemTime, test } from "bun:test";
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

test("take hands off peeked lookup results once, coalesces in-flight checks, and bounds retained head buffers", async () => {
  const calls: string[] = [];
  const files: fileAccess.Files = {
    ...fileAccess.here,
    async find(path) {
      calls.push(`find:${path}`);
      return { path: `/w/${path}`, size: 4, mtime: 1, id: `1:${calls.length}`, binary: true };
    },
    async peek(path) {
      calls.push(`peek:${path}`);
      const head = Buffer.from(`export const n = "${path}";\n`);
      return { path: `/w/${path}`, size: head.length, mtime: 1, id: `2:${calls.length}`, binary: false, head };
    },
  };
  const resolver = new fileRef.Resolver(
    () => {},
    files,
    path => !path.endsWith(".png"),
  );
  const ref = (name: string) => ({ path: name, line: null, end_line: null, column: null });
  // Image paths bypass peek and stay on metadata-only find.
  resolver.get(ref("shot.png"), "/w", 0);
  await Promise.all(resolver.checks);
  expect(calls).toEqual(["find:shot.png"]);
  calls.length = 0;

  for (let i = 0; i < 10; i++) {
    resolver.get(ref(`f${i}.ts`), "/w", i);
    await Promise.all(resolver.checks);
  }
  expect(calls.every(c => c.startsWith("peek:"))).toBe(true);
  // Oldest entries past the 8-buffer cap drop their head bytes while keeping metadata.
  const oldest = await resolver.take(ref("f0.ts"), "/w", 10);
  expect(oldest?.path).toBe("/w/f0.ts");
  expect(oldest?.head).toBeUndefined();
  expect(resolver.take(ref("f0.ts"), "/w", 10)).toBeUndefined();
  // Recent entries retain their prefetched head bytes for one-shot consumption.
  const newest = await resolver.take(ref("f9.ts"), "/w", 10);
  expect(Buffer.from(newest?.head ?? []).toString()).toBe('export const n = "f9.ts";\n');
  expect(resolver.take(ref("f9.ts"), "/w", 10)).toBeUndefined();
  // An expired entry's unconsumed lookup is dropped rather than handed out stale.
  expect(resolver.take(ref("f8.ts"), "/w", 8 + fileRef.fresh_ms)).toBeUndefined();
  expect(resolver.take(ref("f8.ts"), "/w", 10)).toBeUndefined();
  // Starting a re-check clears stale found and lets one caller claim the in-flight promise.
  resolver.get(ref("f7.ts"), "/w", 7 + fileRef.fresh_ms);
  const inflight = resolver.take(ref("f7.ts"), "/w", 7 + fileRef.fresh_ms);
  expect(inflight).toBeInstanceOf(Promise);
  expect(resolver.take(ref("f7.ts"), "/w", 7 + fileRef.fresh_ms)).toBeUndefined();
  expect((await inflight)?.path).toBe("/w/f7.ts");
  await Promise.all(resolver.checks);
  expect(resolver.take(ref("f7.ts"), "/w", 7 + fileRef.fresh_ms)).toBeUndefined();
});

test("an evicted in-flight check does not take a prefetch slot or strip live entries", async () => {
  const gate = Promise.withResolvers<void>();
  let calls = 0;
  const files: fileAccess.Files = {
    ...fileAccess.here,
    async peek(path) {
      calls++;
      if (path === "slow.ts") await gate.promise;
      return { path: `/${path}`, size: 4, mtime: 1, id: `1:${calls}`, binary: false, head: Buffer.from("code") };
    },
  };
  const resolver = new fileRef.Resolver(
    () => {},
    files,
    () => true,
  );
  const ref = (name: string) => ({ path: name, line: null, end_line: null, column: null });
  resolver.get(ref("slow.ts"), "/w", 0);
  for (let i = 0; i < 512; i++) {
    resolver.get(ref(`n${i}.ts`), "/w", 0);
    await Promise.all([...resolver.checks].slice(1));
  }
  gate.resolve();
  await Promise.all(resolver.checks);
  for (let i = 504; i < 512; i++) expect((await resolver.take(ref(`n${i}.ts`), "/w", 0))?.head).toBeDefined();
});

test("evicting a settled prefetched entry frees its slot and slow live lookups stay fresh on settle", async () => {
  const gate = Promise.withResolvers<void>();
  let calls = 0;
  const files: fileAccess.Files = {
    ...fileAccess.here,
    async peek(path) {
      calls++;
      if (path === "slow.ts") await gate.promise;
      return { path: `/${path}`, size: 4, mtime: 1, id: `1:${calls}`, binary: false, head: Buffer.from("code") };
    },
  };
  const resolver = new fileRef.Resolver(
    () => {},
    files,
    () => true,
  );
  const ref = (name: string) => ({ path: name, line: null, end_line: null, column: null });
  // Fill 512 entries so the first entry (which held a head) is evicted when the 513th arrives.
  for (let i = 0; i < 513; i++) {
    resolver.get(ref(`e${i}.ts`), "/w", 0);
    await Promise.all(resolver.checks);
  }
  expect(resolver.take(ref("e0.ts"), "/w", 0)).toBeUndefined();
  expect((await resolver.take(ref("e512.ts"), "/w", 0))?.head).toBeDefined();

  // A live lookup whose clock advances past fresh_ms before settling still hands off its result once settled.
  try {
    setSystemTime(new Date(10_000));
    resolver.get(ref("slow.ts"), "/w");
    setSystemTime(new Date(10_000 + fileRef.fresh_ms + 500));
    gate.resolve();
    await Promise.all(resolver.checks);
    const settled = await resolver.take(ref("slow.ts"), "/w");
    expect(settled?.path).toBe("/slow.ts");
    expect(settled?.head).toBeDefined();
  } finally {
    setSystemTime();
  }
});
