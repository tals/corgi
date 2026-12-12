import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { png_base64 } from "./assets/corgi_badge";
import * as errors from "./errors";
import * as fileAccess from "./file_access";
import * as fileSource from "./file_source";
import { Source } from "./file_source";
import { blink } from "./gif.test";
import * as jobs from "./jobs";
import * as protocol from "./protocol";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
// Line indexes go to a folder of their own, not the user's.
const indexes = mkdtempSync(join(tmpdir(), "corgi-lines-"));
beforeAll(() => {
  process.env.CORGI_LINE_INDEX_DIR = indexes;
});
afterAll(() => {
  delete process.env.CORGI_LINE_INDEX_DIR;
  rmSync(indexes, { recursive: true, force: true });
});
function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), "corgi-access-"));
  dirs.push(dir);
  return dir;
}
/** Another computer's files as a daemon here answers for them, each
 * request crossing as JSON and decoded as the daemon decodes it; a scan
 * for a line runs as a job there. */
function daemon(): { files: fileAccess.Files; asked: string[]; jobs: jobs.Jobs } {
  const asked: string[] = [],
    all = new jobs.Jobs(),
    owner = {};
  const files = fileAccess.remote(async (op, payload) => {
    asked.push(op);
    const wire = JSON.parse(JSON.stringify(payload));
    const answer =
      op === "file.scan"
        ? all.begin(owner, job => fileAccess.scan(protocol.decode("file.scan", wire), job), wire.wait)
        : op === "job.poll"
          ? all.poll(owner, wire.job, wire.wait)
          : op === "job.cancel"
            ? Promise.resolve(all.cancel(owner, wire.job) ?? {})
            : fileAccess.answer(protocol.decoded(op, wire) as any);
    return JSON.parse(JSON.stringify(await answer));
  });
  return { files, asked, jobs: all };
}
const numbered = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => `line ${from + i}`).join("\n") + "\n";
const rows = (s: Source) => Array.from({ length: s.count }, (_, i) => s.line(i));

test("finds a pane's file from its folder or home, as a diff names it too, and only files", async () => {
  const dir = folder();
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "a.ts"), "x");
  const here = fileAccess.local(dir),
    file = join(dir, "src", "a.ts");
  expect(await here.find("src/a.ts", dir)).toMatchObject({ path: file, size: 1 });
  expect((await here.find("~/src/a.ts", "/")).path).toBe(file);
  expect((await here.find("b/src/a.ts", dir)).path).toBe(file);
  expect(here.find("src", dir)).rejects.toThrow("NotAFile");
  expect(here.open(join(dir, "src"))).rejects.toThrow("NotAFile");
  expect(here.find("nope.ts", dir)).rejects.toThrow();
  // Another computer's daemon finds it the same way.
  expect(await daemon().files.find("src/a.ts", dir)).toEqual(await here.find("src/a.ts", dir));
});

test("reads another computer's file through its daemon, a megabyte a request", async () => {
  const dir = folder(),
    path = join(dir, "big.ts"),
    text = Buffer.alloc(fileAccess.read_limit * 2 + 100, "abc\n");
  writeFileSync(path, text);
  const { files, asked } = daemon();
  const h = await files.open(path);
  expect(Buffer.from(await h.read(0, text.length)).equals(text)).toBe(true);
  expect(asked.filter(op => op === "file.read")).toHaveLength(3);
  expect(h.now).toBeNull();
  const go = () => {},
    whole = { budget: Infinity };
  expect(await h.find(1, whole)).toEqual({ kind: "found", at: 0 });
  expect(await h.find(3, whole)).toEqual({ kind: "found", at: 8 });
  expect(await h.find(text.length, whole)).toEqual({ kind: "missing", size: text.length });
  expect(await h.newlines(0, 40, go)).toBe(10);
  const local = await fileAccess.here.open(path);
  expect(await h.info()).toEqual(await local.info());
  await local.close();
  expect(files.open(join(dir, "gone.ts"))).rejects.toThrow();
  // It sends no change notices: a reader polls.
  expect(files.watch(path, go, go)).toBeNull();
});

test("a file peek reads another computer's code and follows its log, through a line its text named and a rotation", async () => {
  const dir = folder(),
    code = join(dir, "app.ts"),
    log = join(dir, "app.log");
  writeFileSync(code, "one\ntwo\n");
  writeFileSync(log, numbered(1, 300_000));
  const { files, asked } = daemon();
  const c = await Source.open(code, { files, follow: false });
  const s = await Source.open(log, { files, follow: false, line: 123_456 });
  // Code within `read_limit` opens in one `file.read`, and a large log at a line in three: a block's parts are asked for together.
  expect(asked.splice(0)).toEqual(["file.read", "file.read", "file.scan", ...Array(4).fill("file.read")]);
  try {
    expect([c.mode, c.lines]).toEqual(["code", ["one", "two"]]);
    writeFileSync(code, "one\ntwo\nthree\n");
    await c.refresh();
    expect(c.lines).toEqual(["one", "two", "three"]);
    expect(s.line(s.rowOf(123_456)!)).toBe("line 123456");
    appendFileSync(log, numbered(300_001, 300_002));
    await s.refresh();
    expect(s.added).toBe(2);
    await s.toEnd();
    appendFileSync(log, numbered(300_003, 300_003));
    await s.refresh();
    expect(s.line(s.count - 1)).toBe("line 300003");
    renameSync(log, log + ".1");
    writeFileSync(log, "fresh\n");
    await s.refresh();
    expect(rows(s)).toEqual(["fresh"]);
    // A poll that finds nothing new takes one round trip.
    asked.splice(0);
    await s.refresh();
    expect(asked).toEqual(["file.stat"]);
  } finally {
    await c.close();
    await s.close();
  }
});

test("another computer's log rotated between its lookup and reads is read anew, not mixed with the old", async () => {
  const dir = folder(),
    log = join(dir, "app.log");
  let generation = 0;
  const rotate = (lines: number) => {
    renameSync(log, `${log}.${++generation}`);
    writeFileSync(log, numbered(1, lines).replaceAll("line", `new${generation}`));
  };
  // Rotates the log as the next read, after the lookup that found it, reaches the daemon.
  let before: number | null = null;
  const files = fileAccess.remote(async (op, payload) => {
    if (op === "file.read" && (payload as { id?: string }).id && before !== null) {
      rotate(before);
      before = null;
    }
    const wire = JSON.parse(JSON.stringify(payload));
    return JSON.parse(JSON.stringify(await fileAccess.answer(protocol.decoded(op, wire) as any)));
  });
  writeFileSync(log, numbered(1, 100_000));
  // As it opens.
  before = 50_000;
  const s = await Source.open(log, { files, follow: false });
  try {
    expect(s.line(s.count - 1)).toBe("new1 50000");
    expect(rows(s).every(row => row.startsWith("new1 "))).toBe(true);
    // As it follows growth.
    appendFileSync(log, numbered(50_001, 50_010).replaceAll("line", "new1"));
    before = 30_000;
    await s.refresh(false);
    expect(s.line(s.count - 1)).toBe("new2 30000");
    expect(rows(s).every(row => row.startsWith("new2 "))).toBe(true);
    // As it reads further back.
    before = 20_000;
    await s.earlier();
    expect(s.line(s.count - 1)).toBe("new3 20000");
    expect(rows(s).every(row => row.startsWith("new3 "))).toBe(true);
    expect(s.error).toBeNull();
  } finally {
    await s.close();
  }
});

test("another computer's files cross its link in smaller amounts: less read whole, a binary file's first block, and growth past a block starts again at the end", async () => {
  const dir = folder(),
    code = join(dir, "big.ts"),
    bin = join(dir, "photo.jpg"),
    log = join(dir, "app.log");
  writeFileSync(code, numbered(1, 100_000));
  writeFileSync(bin, Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0]), Buffer.alloc(512 << 10, 1)]));
  writeFileSync(log, "start\n");
  const { files, asked } = daemon();
  const opened: Source[] = [];
  try {
    const c = await Source.open(code, { files, follow: false });
    opened.push(c);
    expect(c.mode).toBe("tail");
    asked.splice(0);
    // Read here, the same file is code.
    const local = await Source.open(code, { follow: false });
    opened.push(local);
    expect(local.mode).toBe("code");
    const b = await Source.open(bin, { files, follow: false });
    opened.push(b);
    expect([b.binary, b.size]).toEqual([true, (512 << 10) + 5]);
    // Initial `file.read` sniffs binary on the daemon and stops without pulling a 256 KiB block.
    expect(asked).toEqual(["file.read"]);
    const s = await Source.open(log, { files, follow: false });
    opened.push(s);
    appendFileSync(log, numbered(1, 30_000));
    await s.refresh();
    expect(s.restarts).toBe(1);
    expect(s.line(s.count - 1)).toBe("line 30000");
  } finally {
    for (const s of opened) await s.close();
  }
});

test("a daemon reads only the file it was asked for, without waiting on a FIFO, and scans for a line as a job", async () => {
  const dir = folder(),
    fifo = join(dir, "pipe"),
    log = join(dir, "deep.log");
  Bun.spawnSync(["mkfifo", fifo]);
  writeFileSync(log, numbered(1, 1000));
  const { id, size } = await fileAccess.here.find(log);
  const ask = (op: fileAccess.Op, payload: object) => fileAccess.answer(protocol.decoded(op, payload) as any);
  expect(ask("file.read", { path: fifo, id, at: 0, length: 10 })).rejects.toThrow("NotAFile");
  expect(ask("file.read", { path: dir, id, at: 0, length: 10 })).rejects.toThrow("NotAFile");
  expect(ask("file.thumbnail", { path: fifo, width: 10, height: 10, pixels: 100 })).rejects.toThrow("NotAFile");
  // Its path names another file than the one it was found to be.
  expect(ask("file.read", { path: log, id: "0:0", at: 0, length: 10 })).rejects.toThrow("FileChanged");
  const all = new jobs.Jobs(),
    owner = {},
    scan = (payload: object, wait = 1000) =>
      all.begin(owner, job => fileAccess.scan(protocol.decode("file.scan", payload), job), wait);
  expect(scan({ path: log, id: "0:0", line: 500, budget: 1 << 30 })).resolves.toMatchObject({
    done: true,
    error: "FileChanged",
  });
  const found = await scan({ path: log, id, line: 500, budget: 1 << 30 });
  expect(found).toMatchObject({ done: true, results: [{ kind: "found", at: 4383 }] });
  // Without a budget, a line past where the index's scan stopped is far, from there; one it passed is found.
  expect((await scan({ path: log, id, line: 900, budget: 0 })).results).toEqual([{ kind: "far", bytes: size - 4383 }]);
  expect((await scan({ path: log, id, line: 400, budget: 0 })).results).toEqual([{ kind: "found", at: 3483 }]);
  // Past what the index knows of a larger one, a line is far without a budget.
  // Its lines differ from the other files', so an index of one of them, were its inode reused, is seen as stale.
  const slow = join(dir, "slow.log");
  writeFileSync(slow, Array.from({ length: 400_000 }, (_, i) => `slow ${i + 1}`).join("\n") + "\n");
  const { id: slow_id, size: slow_size } = await fileAccess.here.find(slow);
  expect((await scan({ path: slow, id: slow_id, line: 399_999, budget: 0 })).results).toEqual([
    { kind: "far", bytes: slow_size },
  ]);
  // The scan's progress reaches a poll, and a cancel stops it.
  const begun = await scan({ path: slow, id: slow_id, line: 399_999, budget: 1 << 30 }, 0);
  const stops: string[] = [];
  const stopped = all.begin(
    owner,
    job =>
      new Promise((_, reject) =>
        job.signal.addEventListener("abort", () => {
          stops.push((job.signal.reason as Error).message);
          reject(job.signal.reason);
        }),
      ),
    0,
  );
  all.cancel(owner, (await stopped).job);
  expect(stops).toEqual(["Cancelled"]);
  let news = begun;
  while (!news.done) news = { job: begun.job, ...(await all.poll(owner, begun.job, 1000)) };
  expect(news.results).toEqual([{ kind: "found", at: expect.any(Number) }]);
  expect(news.progress).toMatchObject({ lines: 399_998, size: expect.any(Number) });
});

test("a thumbnail too big for a daemon's reply is sent as large as fits it, or still", async () => {
  const box = { width: 640, height: 480 },
    pixels = fileAccess.remote_limits.frames;
  const base64 = (p: { png: Uint8Array; frames: { png: Uint8Array }[] }) =>
    [p.png, ...p.frames.map(f => f.png)].reduce((sum, png) => sum + Buffer.from(png).toString("base64").length, 0);
  const photo = await new Bun.Image(Buffer.from(png_base64, "base64")).resize(2400, 1800).png().buffer();
  const whole = await fileAccess.sendable(photo, box, pixels, Infinity);
  const half = Math.floor(base64(whole) / 2);
  const smaller = await fileAccess.sendable(photo, box, pixels, half);
  expect(base64(smaller)).toBeLessThanOrEqual(half);
  // Made at a few sizes about the estimate, not shrunk well past it.
  expect(base64(smaller)).toBeGreaterThan(half * 0.7);
  expect(smaller.width).toBeLessThan(whole.width);
  expect(smaller.width / smaller.height).toBeCloseTo(whole.width / whole.height, 1);

  const playing = await fileAccess.sendable(blink, box, pixels, Infinity);
  expect(playing.frames.length).toBeGreaterThan(0);
  // Its frames made smaller don't fit either, so its first shows.
  const still = await fileAccess.sendable(blink, box, pixels, base64(playing) - 1);
  expect(still).toMatchObject({ width: playing.width, height: playing.height, frames: [] });

  await expect(fileAccess.sendable(photo, box, pixels, 10)).rejects.toThrow("TooLarge");
  // A daemon's own replies stay under it.
  expect(fileAccess.thumbnail_limit).toBeLessThan(4 << 20);
});

test("finds binary files by their head, including PDFs, both here and through a daemon", async () => {
  const dir = folder();
  writeFileSync(join(dir, "notes.txt"), "hello world\n");
  writeFileSync(join(dir, "empty.bin"), "");
  writeFileSync(join(dir, "blob.bin"), new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x00, 0x01]));
  writeFileSync(join(dir, "doc.pdf"), "%PDF-1.7\n1 0 obj\n<<>>\nendobj\n");
  const here = fileAccess.local(dir);
  const { files: remote } = daemon();
  for (const files of [here, remote]) {
    expect((await files.find("notes.txt", dir)).binary).toBe(false);
    expect((await files.find("empty.bin", dir)).binary).toBe(false);
    expect((await files.find("blob.bin", dir)).binary).toBe(true);
    expect((await files.find("doc.pdf", dir)).binary).toBe(true);
  }
});

test.if(process.platform === "linux")("reads a file in /proc, which gives no size, to its end", async () => {
  const s = await Source.open("/proc/self/status", { follow: false });
  const { files } = daemon();
  const r = await Source.open("/proc/self/status", { files, follow: false });
  try {
    expect(s.mode).toBe("code");
    expect(s.lines.some(line => line.startsWith("Pid:"))).toBe(true);
    expect(r.mode).toBe("code");
    expect(r.lines.some(line => line.startsWith("Pid:"))).toBe(true);
  } finally {
    await s.close();
    await r.close();
  }
});

test("initial file.read opens small text files in 1 RTT while file.stat stays strictly metadata-only", async () => {
  const dir = folder();
  const small = join(dir, "small.ts"),
    medium = join(dir, "medium.ts"),
    exact = join(dir, "exact.ts"),
    over = join(dir, "over.ts"),
    large = join(dir, "large.ts"),
    empty = join(dir, "empty.ts"),
    pdf = join(dir, "doc.pdf"),
    bin = join(dir, "blob.bin"),
    sub = join(dir, "sub");
  writeFileSync(small, "const ok = 1;\n");
  writeFileSync(medium, "m".repeat(16_384));
  writeFileSync(exact, "e".repeat(fileAccess.read_limit));
  writeFileSync(over, "o".repeat(fileAccess.read_limit + 1));
  writeFileSync(large, "a".repeat(fileAccess.read_limit + 64) + "\n");
  writeFileSync(empty, "");
  writeFileSync(pdf, "%PDF-1.7\n1 0 obj\n<<>>\nendobj\n");
  writeFileSync(bin, new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x00, 0x01]));
  mkdirSync(sub);

  const seen: { op: string; id?: string; has_data?: boolean; bytes?: number }[] = [];
  const files = fileAccess.remote(async (op, payload) => {
    const wire = JSON.parse(JSON.stringify(payload));
    const entry: { op: string; id?: string; has_data?: boolean; bytes?: number } = { op, id: wire.id };
    seen.push(entry);
    const reply = JSON.parse(JSON.stringify(await fileAccess.answer(protocol.decoded(op, wire) as any)));
    entry.has_data = "data" in reply;
    if (typeof reply.data === "string") entry.bytes = Buffer.from(reply.data, "base64").length;
    return reply;
  });

  // `file.stat` stays metadata-only and never sends a `data` field.
  const statted = await files.find("small.ts", dir);
  expect(statted.head).toBeUndefined();
  expect(seen.splice(0)).toEqual([{ op: "file.stat", id: undefined, has_data: false }]);

  // Initial `file.read` (`id: ""`) resolves from `cwd` (including diff `a/` prefix) and returns small text bytes in 1 RTT.
  const peeked_small = await files.peek!("a/small.ts", dir);
  expect(peeked_small.path).toBe(small);
  expect(Buffer.from(peeked_small.head ?? []).toString()).toBe("const ok = 1;\n");
  expect(seen.splice(0)).toEqual([{ op: "file.read", id: "", has_data: true, bytes: 14 }]);
  const s1 = await Source.open(peeked_small.path, { files, follow: false, found: peeked_small });
  try {
    expect(s1.lines).toEqual(["const ok = 1;"]);
    expect(seen.splice(0)).toEqual([]);
    // Refresh polls use metadata-only `file.stat`.
    await s1.refresh();
    expect(seen.splice(0)).toEqual([{ op: "file.stat", id: undefined, has_data: false }]);
  } finally {
    await s1.close();
  }

  // Multi-chunk inline reads past sniff_bytes (8192) and at the exact read_limit boundary stay 1 RTT; +1 drops inline bytes.
  const peeked_medium = await files.peek!("medium.ts", dir);
  expect(peeked_medium.head?.length).toBe(16_384);
  expect(Buffer.from(peeked_medium.head!).toString()).toBe("m".repeat(16_384));
  const peeked_exact = await files.peek!("exact.ts", dir);
  expect(peeked_exact.head?.length).toBe(fileAccess.read_limit);
  const peeked_over = await files.peek!("over.ts", dir);
  expect(peeked_over.head).toBeUndefined();
  expect(seen.splice(0).map(e => [e.op, e.bytes])).toEqual([
    ["file.read", 16_384],
    ["file.read", fileAccess.read_limit],
    ["file.read", 0],
  ]);

  // Direct `file.read` (`id: ""`) handles directories, FIFOs, NUL-free PDFs, `at > 0` slices, `length: 0`, and huge offsets safely.
  const readReq = (payload: object) =>
    fileAccess.answer({ op: "file.read", payload: protocol.decode("file.read", payload) });
  const fifo = join(dir, "pipe");
  Bun.spawnSync(["mkfifo", fifo]);
  await expect(readReq({ path: "sub", cwd: dir, at: 0, length: 64 })).rejects.toThrow("NotAFile");
  await expect(readReq({ path: "pipe", cwd: dir, at: 0, length: 64 })).rejects.toThrow("NotAFile");
  expect(await readReq({ path: "doc.pdf", cwd: dir, at: 0, length: 64 })).toMatchObject({ binary: true, data: "" });
  expect(await readReq({ path: "small.ts", cwd: dir, at: 6, length: 4 })).toMatchObject({
    binary: false,
    data: Buffer.from("ok =").toString("base64"),
  });
  expect(await readReq({ path: "blob.bin", cwd: dir, at: 2, length: 4 })).toMatchObject({ binary: true, data: "" });
  expect(await readReq({ path: "small.ts", cwd: dir, at: 0, length: 0 })).toMatchObject({ binary: false, data: "" });
  expect(await readReq({ path: "small.ts", cwd: dir, at: 9_007_199_254_740_993n, length: 4 })).toMatchObject({
    binary: false,
    data: "",
  });
  if (process.platform === "linux") {
    const proc_slice = (await readReq({ path: "/proc/self/status", at: 4, length: 16 })) as {
      binary: boolean;
      data: string;
    };
    expect(proc_slice.binary).toBe(false);
    expect(Buffer.from(proc_slice.data, "base64").length).toBe(16);
  }
  // Older viewer `file.read` (explicit `id`, omitted `cwd`) works unchanged against the new daemon.
  expect(await readReq({ path: small, id: statted.id, at: 0, length: 5 })).toEqual({
    data: Buffer.from("const").toString("base64"),
  });

  // Non-canonical paths still open in 1 RTT without discarding the prefetched head.
  const non_canonical = await Source.open(join(dir, ".", "small.ts"), { files, follow: false });
  try {
    expect(non_canonical.path).toBe(small);
    expect(non_canonical.lines).toEqual(["const ok = 1;"]);
    expect(seen.splice(0).map(e => e.op)).toEqual(["file.read"]);
  } finally {
    await non_canonical.close();
  }

  // Prefetched bytes are invalidated by a second `info()` poll or a `newlines()` call,
  // and reading at or past `head.length` contacts the daemon rather than swallowing growth.
  const seeded_info = await files.peek!("small.ts", dir);
  const h_info = await files.open(small, seeded_info);
  await h_info.info();
  writeFileSync(small, "const ok = 2;\n");
  await h_info.info();
  expect(Buffer.from(await h_info.read(0, 14)).toString()).toBe("const ok = 2;\n");
  await h_info.close();
  const seeded_nl = await files.peek!("small.ts", dir);
  const h_nl = await files.open(small, seeded_nl);
  writeFileSync(small, "const ok = 1;\n");
  expect(await h_nl.newlines(0, 14, () => {})).toBe(1);
  expect(Buffer.from(await h_nl.read(0, 14)).toString()).toBe("const ok = 1;\n");
  await h_nl.close();
  const seeded_eof = await files.peek!("small.ts", dir);
  const h_eof = await files.open(small, seeded_eof);
  appendFileSync(small, "more\n");
  expect(Buffer.from(await h_eof.read(seeded_eof.head!.length, 10)).toString()).toBe("more\n");
  await h_eof.close();
  writeFileSync(small, "const ok = 1;\n");
  seen.splice(0);

  // Binary, empty, and oversized files return empty `data` (0 bytes) on initial `file.read`.
  expect((await files.peek!("blob.bin", dir)).head).toBeUndefined();
  expect((await files.peek!("empty.ts", dir)).head).toBeUndefined();
  const peeked_large = await files.peek!("large.ts", dir);
  expect(peeked_large.head).toBeUndefined();
  expect(seen.splice(0).map(e => [e.op, e.bytes])).toEqual([
    ["file.read", 0],
    ["file.read", 0],
    ["file.read", 0],
  ]);

  // Large file reusing `found` skips `file.stat` and fetches chunks directly with `id`.
  const s2 = await Source.open(peeked_large.path, { files, follow: false, found: peeked_large });
  try {
    expect(s2.lines[0].length).toBe(fileAccess.read_limit + 64);
    expect(seen.splice(0).map(e => [e.op, Boolean(e.id)])).toEqual([
      ["file.read", true],
      ["file.read", true],
    ]);
  } finally {
    await s2.close();
  }

  // Rotation between initial lookup and chunk read retries without the stale `found`.
  const stale = await files.peek!("large.ts", dir);
  seen.splice(0);
  renameSync(large, large + ".old");
  writeFileSync(large, "replaced\n");
  const s3 = await Source.open(stale.path, { files, follow: false, found: stale });
  try {
    expect(s3.lines).toEqual(["replaced"]);
    expect(seen.map(e => [e.op, Boolean(e.id)])).toEqual([
      ["file.read", true],
      ["file.read", true],
      ["file.read", false],
    ]);
  } finally {
    await s3.close();
  }

  // Small `.log` opens in 1 RTT without a line; with a line, `file.scan` clears prefetched bytes before reading.
  const tiny_log = join(dir, "tiny.log");
  writeFileSync(tiny_log, "alpha\nbeta\ngamma\n");
  seen.splice(0);
  const s4 = await Source.open(tiny_log, { files, follow: false });
  try {
    expect(s4.mode).toBe("tail");
    expect(rows(s4)).toEqual(["alpha", "beta", "gamma"]);
    expect(seen.map(e => e.op)).toEqual(["file.read"]);
  } finally {
    await s4.close();
  }
  const log_found = await files.peek!("tiny.log", dir);
  expect(log_found.head).toBeDefined();
  writeFileSync(tiny_log, "00000\n11111\n22222\n");
  const { files: scan_files } = daemon();
  const s5 = await Source.open(tiny_log, { files: scan_files, follow: false, line: 2, found: log_found });
  try {
    expect(s5.line(s5.rowOf(2)!)).toBe("11111");
  } finally {
    await s5.close();
  }

  // Unreadable file fails gracefully with EACCES directly on initial `file.read` and does not latch old-daemon fallback.
  if (process.getuid?.() !== 0) {
    const secret = join(dir, "secret.ts");
    writeFileSync(secret, "hidden\n");
    chmodSync(secret, 0o000);
    try {
      const fresh_seen: string[] = [];
      const fresh_files = fileAccess.remote(async (op, payload) => {
        fresh_seen.push(op);
        const wire = JSON.parse(JSON.stringify(payload));
        try {
          return JSON.parse(JSON.stringify(await fileAccess.answer(protocol.decoded(op, wire) as any)));
        } catch (error) {
          throw errors.fromReply({ err: error instanceof Error ? error.message : String(error) });
        }
      });
      // Missing relative path and unreadable relative/diff paths on a new daemon never disable 1-RTT `file.read`.
      await expect(fresh_files.peek!("nope.ts", dir)).rejects.toThrow("ENOENT");
      await expect(fresh_files.peek!("secret.ts", dir)).rejects.toThrow("EACCES");
      await expect(fresh_files.peek!("a/secret.ts", dir)).rejects.toThrow("EACCES");
      await expect(Source.open(secret, { files, follow: false })).rejects.toThrow("EACCES");
      fresh_seen.length = 0;
      const after = await fresh_files.peek!("small.ts", dir);
      expect(Buffer.from(after.head ?? []).toString()).toBe("const ok = 1;\n");
      expect(fresh_seen).toEqual(["file.read"]);
    } finally {
      chmodSync(secret, 0o600);
    }
  }

  // Older daemon compatibility: simulates real `server.ts` + `errors.fromReply` errors (no `.code`)
  // across FileChanged (abs), ENOENT (relative and diff `a/`), NotAFile (dir collision), and ENOTDIR (file collision),
  // and remembers the fallback so subsequent peeks go straight to `file.stat` while skipping duplicate stats.
  for (const [label, target, cwd, err_override] of [
    ["absolute", small, "", null],
    ["relative", "small.ts", dir, null],
    ["diff-prefix", "a/small.ts", dir, null],
    ["dir-collision", "small.ts", dir, "NotAFile"],
    ["file-collision", "a/small.ts", dir, "ENOTDIR: not a directory, open 'a/small.ts'"],
  ] as const) {
    const old_seen: string[] = [];
    const old_files = fileAccess.remote(async (op, payload) => {
      old_seen.push(op);
      const wire = JSON.parse(JSON.stringify(payload));
      try {
        if (op === "file.read" && wire.id === "") {
          if (err_override) throw Error(err_override);
          // Simulate pre-PR daemon: ignores `cwd` and always checks `id` against `h.info().id`.
          const h = await fileAccess.here.open(wire.path);
          try {
            if ((await h.info()).id !== wire.id) throw Error("FileChanged");
            return { data: "" };
          } finally {
            await h.close();
          }
        }
        return JSON.parse(JSON.stringify(await fileAccess.answer(protocol.decoded(op, wire) as any)));
      } catch (error) {
        throw errors.fromReply({ err: error instanceof Error ? error.message : String(error) });
      }
    });
    const first_found = await old_files.peek!(target, cwd);
    expect(first_found.path, label).toBe(small);
    expect(first_found.head, label).toBeUndefined();
    const opened = await Source.open(first_found.path, { files: old_files, follow: false, found: first_found });
    try {
      expect(opened.lines, label).toEqual(["const ok = 1;"]);
      expect(old_seen, label).toEqual(["file.read", "file.stat", "file.read"]);
      // Second lookup remembers the older daemon and skips the probe `file.read`.
      old_seen.length = 0;
      const second_found = await old_files.peek!(target, cwd);
      expect(second_found.path, label).toBe(small);
      expect(old_seen, label).toEqual(["file.stat"]);
    } finally {
      await opened.close();
    }
  }
});
