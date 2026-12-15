/** Shared process primitives for Bun integration tests. All deadlines are bounded. */
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { afterAll, describe, test } from "bun:test";
import { Scope } from "../scripts/process_scope";
import * as protocol from "../src/protocol";
import * as rpc from "../src/rpc";
import type * as stream from "node:stream";

export const ROOT = resolve(import.meta.dir, "..");
export const EXE = process.env.CORGI_TEST_BIN || `${ROOT}/dist/corgi-test`;
export const sleep = (seconds: number) => Bun.sleep(seconds * 1000);
export const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
export const shellJoin = (argv: string[]) => argv.map(quote).join(" ");
export function tempDir(prefix = "corgi-test-") {
  const name = mkdtempSync(`/tmp/${prefix}`);
  return {
    name,
    cleanup: () => rmSync(name, { recursive: true, force: true }),
  };
}
export function writeExecutable(path: string, source: string) {
  mkdirSync(dirname(path), { recursive: true });
  if (!source.startsWith("#!")) source = `#!${process.execPath}\n${source}`;
  else source = source.replace(/^#!\/usr\/bin\/env bun\b/, `#!${process.execPath}`);
  writeFileSync(path, source, { mode: 0o700 });
  return path;
}
export async function deadline<T>(promise: Promise<T>, milliseconds: number, message = "Timed out"): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer!);
  }
}
/** The first truthy result of `predicate`, checked every `intervalMs` ms for up to `seconds`. */
export async function waitUntil<T>(
  predicate: () => T | Promise<T>,
  seconds: number,
  message: string | (() => string) = "Condition timed out",
  intervalMs = 30,
): Promise<T> {
  const end = performance.now() + seconds * 1000;
  for (;;) {
    const value = await predicate();
    if (value) return value;
    if (performance.now() >= end) throw new Error(typeof message === "string" ? message : message());
    await Bun.sleep(intervalMs);
  }
}
export async function run(
  argv: string[],
  options: {
    env?: Record<string, string | undefined>;
    cwd?: string;
    input?: string | Uint8Array;
    timeout?: number;
    check?: boolean;
  } = {},
) {
  const proc = Bun.spawn(argv, {
    env: options.env,
    cwd: options.cwd,
    stdin:
      options.input === undefined
        ? "ignore"
        : new Blob([typeof options.input === "string" ? options.input : new Uint8Array(options.input)]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = new Response(proc.stdout).text(),
    stderr = new Response(proc.stderr).text();
  try {
    const [out, err, code] = await deadline(
      Promise.all([stdout, stderr, proc.exited]),
      options.timeout ?? 8000,
      `Command timed out: ${argv[0]}`,
    );
    if (options.check !== false) assert.equal(code, 0, `${shellJoin(argv)}: ${code}\n${err}\n${out}`);
    return { stdout: out, stderr: err, code };
  } catch (error) {
    proc.kill("SIGKILL");
    await proc.exited;
    throw error;
  }
}

/** Makes `dir` a repository on main whose one commit, "base", is empty. */
export async function gitRepository(dir: string, env: Record<string, string | undefined>) {
  for (const args of [
    ["init", "-b", "main"],
    ["config", "user.name", "Test"],
    ["config", "user.email", "test@example.invalid"],
    ["config", "commit.gpgsign", "false"],
    ["commit", "--allow-empty", "-m", "base"],
  ])
    await run(["git", "-C", dir, ...args], { env });
}

/** Queues whole lines without losing coalesced or fragmented stream chunks. */
export class Lines {
  private buffer = "";
  private lines: string[] = [];
  private waiting: {
    resolve: (line: string) => void;
    reject: (error: Error) => void;
  }[] = [];
  private ended: Error | null = null;
  feed(chunk: string) {
    this.buffer += chunk;
    let end: number;
    while ((end = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 1);
      const waiter = this.waiting.shift();
      if (waiter) waiter.resolve(line);
      else this.lines.push(line);
    }
  }
  /** Drops complete lines nobody has read; returns whether there were any. */
  discard() {
    return this.lines.splice(0).length > 0;
  }
  end(error = new Error("Stream ended before the next line")) {
    this.ended = error;
    for (const waiter of this.waiting.splice(0)) waiter.reject(error);
  }
  next(timeout = 5000): Promise<string> {
    if (this.lines.length) return Promise.resolve(this.lines.shift()!);
    if (this.ended) return Promise.reject(this.ended);
    let waiter: (typeof this.waiting)[number];
    return deadline(
      new Promise<string>((resolve, reject) => {
        waiter = { resolve, reject };
        this.waiting.push(waiter);
      }),
      timeout,
      "Timed out waiting for a complete line",
    ).finally(() => {
      const index = this.waiting.indexOf(waiter);
      if (index >= 0) this.waiting.splice(index, 1);
    });
  }
}
/** `value` with the protocol versions its op carries, unless it sets them itself. */
export function versioned<T extends { op: string }>(value: T) {
  return { ...protocol.versions(value.op), ...value };
}
/** `socket`'s bytes as lines, for tests of the daemon's wire itself. */
export function lines(socket: stream.Duplex): Lines {
  const lines = new Lines();
  socket.on("data", (chunk: Buffer) => lines.feed(chunk.toString()));
  // Close follows an error, which it carries.
  socket.on("error", () => {});
  socket.on("close", () => lines.end(socket.errored ?? undefined));
  return lines;
}
/** What a daemon connection pushes, read in order. */
export class Events {
  private queued: any[] = [];
  private waiting: { resolve: (event: any) => void; reject: (error: Error) => void }[] = [];
  private ended: Error | null = null;
  constructor(connection: rpc.Connection) {
    connection.onEvent(event => {
      const waiter = this.waiting.shift();
      if (waiter) waiter.resolve(event);
      else this.queued.push(event);
    });
    connection.onClose(() => {
      this.ended = connection.failure ?? Error("ConnectionClosed");
      for (const waiter of this.waiting.splice(0)) waiter.reject(this.ended);
    });
  }
  next(timeout = 5000): Promise<any> {
    if (this.queued.length) return Promise.resolve(this.queued.shift());
    if (this.ended) return Promise.reject(this.ended);
    let waiter: (typeof this.waiting)[number];
    return deadline(
      new Promise<any>((resolve, reject) => {
        waiter = { resolve, reject };
        this.waiting.push(waiter);
      }),
      timeout,
      "Timed out waiting for a pushed event",
    ).finally(() => {
      const index = this.waiting.indexOf(waiter);
      if (index >= 0) this.waiting.splice(index, 1);
    });
  }
}
export class Pty {
  terminal: Bun.Terminal;
  proc!: ReturnType<typeof Bun.spawn>;
  output = "";
  private decoder = new TextDecoder();
  constructor(cols = 80, rows = 24) {
    this.terminal = new Bun.Terminal({
      cols,
      rows,
      data: (_terminal, data) => {
        this.output += this.decoder.decode(data, { stream: true });
      },
    });
  }
  static async spawn(
    argv: string[],
    options: {
      env?: Record<string, string | undefined>;
      cwd?: string;
      cols?: number;
      rows?: number;
    } = {},
  ) {
    const pty = new Pty(options.cols, options.rows);
    pty.start(argv, options);
    return pty;
  }
  start(argv: string[], options: { env?: Record<string, string | undefined>; cwd?: string } = {}) {
    this.proc = Bun.spawn(argv, { ...options, terminal: this.terminal });
    return this.proc;
  }
  write(data: string | Uint8Array) {
    this.terminal.write(data);
  }
  resize(cols: number, rows: number) {
    this.terminal.resize(cols, rows);
  }
  async waitFor(predicate: string | RegExp | ((output: string) => unknown), timeout = 5000) {
    const until = Date.now() + timeout;
    do {
      const result =
        typeof predicate === "string"
          ? this.output.includes(predicate)
          : predicate instanceof RegExp
            ? predicate.test(this.output)
            : predicate(this.output);
      if (result) return this.output;
      await Bun.sleep(10);
    } while (Date.now() < until);
    // The latest output says where it stalled; CI annotations cut off long messages
    // and can split astral code points into lone surrogates that crash the Actions runner.
    const tail = Bun.stripANSI(this.output)
      .slice(-2000)
      .toWellFormed()
      .replace(/[\u{10000}-\u{10FFFF}]/gu, ch => `\\u{${ch.codePointAt(0)!.toString(16)}}`);
    throw new Error(`PTY output timed out:\n${tail}`);
  }
  /** Reuse the slave PTY to inspect all flags, speeds and control characters. */
  async settings() {
    const offset = this.output.length;
    const proc = Bun.spawn(["/bin/stty", "-g"], { terminal: this.terminal });
    assert.equal(await deadline(proc.exited, 3000, "stty timed out"), 0);
    await this.waitFor(output => output.slice(offset).includes("\n"), 3000);
    return this.output.slice(offset).trim();
  }
  async close() {
    if (this.proc && this.proc.exitCode === null) {
      this.proc.kill();
      try {
        await deadline(this.proc.exited, 3000);
      } catch {
        this.proc.kill("SIGKILL");
        await this.proc.exited;
      }
    }
    this.terminal.close();
  }
}

/** Small assertion/lifecycle adapter keeps the original scenario names reviewable. */
export class TestCase {
  [key: string]: any;
  private cleanups: (() => unknown | Promise<unknown>)[] = [];
  async setUp() {}
  async tearDown() {}
  addCleanup(fn: (...args: any[]) => unknown, ...args: any[]) {
    this.cleanups.push(() => fn(...args));
  }
  async doCleanups() {
    const failures: unknown[] = [];
    for (const fn of this.cleanups.splice(0).reverse()) {
      try {
        await fn();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, "Test cleanup failed");
  }
  fail(message?: unknown): never {
    throw new assert.AssertionError({
      message: typeof message === "string" ? message : JSON.stringify(message),
    });
  }
  assertEqual(actual: unknown, expected: unknown, message?: unknown) {
    assert.deepStrictEqual(actual, expected, message as string);
  }
  assertNotEqual(actual: unknown, expected: unknown, message?: unknown) {
    assert.notDeepStrictEqual(actual, expected, message as string);
  }
  assertTrue(value: unknown, message?: unknown) {
    assert.ok(truthy(value), message as string);
  }
  assertFalse(value: unknown, message?: unknown) {
    assert.ok(!truthy(value), message as string);
  }
  assertIn(item: any, collection: any, message?: unknown) {
    assert.ok(
      contains(collection, item),
      (message as string) ?? `${JSON.stringify(item)} not in ${JSON.stringify(collection)}`,
    );
  }
  assertNotIn(item: any, collection: any, message?: unknown) {
    assert.ok(
      !contains(collection, item),
      (message as string) ?? `${JSON.stringify(item)} unexpectedly in ${JSON.stringify(collection)}`,
    );
  }
  assertIsNone(value: unknown, message?: unknown) {
    assert.ok(value == null, message as string);
  }
  assertIsNotNone(value: unknown, message?: unknown) {
    assert.ok(value != null, message as string);
  }
  assertGreater(a: any, b: any, message?: unknown) {
    assert.ok(a > b, (message as string) ?? `${a} <= ${b}`);
  }
  assertGreaterEqual(a: any, b: any, message?: unknown) {
    assert.ok(a >= b, (message as string) ?? `${a} < ${b}`);
  }
  assertLess(a: any, b: any, message?: unknown) {
    assert.ok(a < b, (message as string) ?? `${a} >= ${b}`);
  }
  assertLessEqual(a: any, b: any, message?: unknown) {
    assert.ok(a <= b, (message as string) ?? `${a} > ${b}`);
  }
  assertRegex(value: string, expression: string | RegExp, message?: unknown) {
    assert.match(value, typeof expression === "string" ? new RegExp(expression) : expression, message as string);
  }
}
function truthy(value: any): boolean {
  if (value && typeof value.then === "function")
    throw new Error("Assertion received a Promise; await the operation first");
  if (Array.isArray(value) || ArrayBuffer.isView(value)) return (value as any).length !== 0;
  if (value instanceof Map || value instanceof Set) return value.size !== 0;
  if (value && Object.getPrototypeOf(value) === Object.prototype) return Object.keys(value).length !== 0;
  return Boolean(value);
}
function contains(collection: any, item: any) {
  if (typeof collection === "string") return collection.includes(item);
  if (Array.isArray(collection)) return collection.some(value => isDeepStrictEqual(value, item));
  if (collection instanceof Set || collection instanceof Map) return collection.has(item);
  return Object.hasOwn(collection, item);
}
// Each concurrent case runs a whole Corgi, and a bare `bun test` starts 20 at once.
export function slotLimit(env: Record<string, string | undefined> = process.env) {
  const value = Math.floor(Number(env.CORGI_TEST_CONCURRENCY));
  return Number.isFinite(value) && value > 0 ? value : 2;
}
function semaphore(limit: number) {
  let free = limit;
  const waiters: (() => void)[] = [];
  return async (run: () => Promise<void>) => {
    if (free > 0) free--;
    else await new Promise<void>(resolve => waiters.push(resolve));
    try {
      await run();
    } finally {
      const next = waiters.shift();
      if (next) next();
      else free++;
    }
  };
}
const globalSlot = semaphore(slotLimit());
export function inSlot(run: () => Promise<void>) {
  return globalSlot(run);
}
export function registerCase(
  name: string,
  Suite: new () => TestCase,
  options: {
    timeout?: number;
    inherited?: boolean;
    skip?: boolean | string;
    skipTests?: Record<string, string>;
    /** Cases share no state beyond their own runtime, so they may overlap. */
    concurrent?: boolean;
    /** Optional per-suite cap below the global concurrency limit (e.g. heavy multi-daemon suites on macOS). */
    maxConcurrency?: number;
    /** Slow tests to register first so concurrent suites avoid tail stragglers. */
    first?: string[];
  } = {},
) {
  const names = new Set<string>();
  for (
    let proto = Suite.prototype;
    proto && proto !== TestCase.prototype;
    proto = options.inherited === false ? null : Object.getPrototypeOf(proto)
  ) {
    for (const key of Object.getOwnPropertyNames(proto))
      if (key.startsWith("test_") && typeof proto[key] === "function") names.add(key);
  }
  const priority = new Map((options.first ?? []).map((n, i) => [n, i]));
  const ordered = [...names].sort((a, b) => {
    const pa = priority.get(a) ?? Infinity,
      pb = priority.get(b) ?? Infinity;
    return pa !== pb ? pa - pb : a < b ? -1 : a > b ? 1 : 0;
  });
  const suiteSlot =
    options.concurrent && options.maxConcurrency && options.maxConcurrency > 0
      ? semaphore(options.maxConcurrency)
      : null;
  describe(name, () => {
    for (const method of ordered) {
      const register =
        options.skip || options.skipTests?.[method]
          ? options.concurrent
            ? test.concurrent.skip
            : test.skip
          : options.concurrent
            ? test.concurrent
            : test;
      const run = async () => {
        const instance = new Suite();
        instance.usePooledScope = true;
        try {
          await instance.setUp();
          await instance[method]();
        } finally {
          try {
            await instance.doCleanups();
          } finally {
            await instance.tearDown();
          }
        }
      };
      register(
        method,
        options.concurrent ? () => (suiteSlot ? suiteSlot(() => inSlot(run)) : inSlot(run)) : run,
        options.timeout ?? 120_000,
      );
    }
    afterAll(async () => {
      const { drainViewerPool } = await import("./viewer_client");
      try {
        await drainViewerPool();
      } finally {
        await Scope.drainPool();
      }
    });
  });
}

// Viewer frames and mouse input, shared by the selection and link suites.
/** An SGR mouse report: `button` pressed, or with `release` released, on the 0-based cell `x`, `y`. */
export function mouse(button: number, x: number, y: number, release = false) {
  return `\x1b[<${button};${x + 1};${y + 1}${release ? "m" : "M"}`;
}
/** What the last OSC 52 effect in the viewer's last reply copied, if any. */
export function copied(state: any): string | null {
  let text: string | null = null;
  for (const effect of state.effects) {
    const data: string | undefined = effect.write_terminal;
    if (data?.includes("\x1b]52;c;"))
      text = Buffer.from(data.split("52;c;", 2)[1].split("\x07", 1)[0], "base64").toString();
  }
  return text;
}
/** The text a `cols` × `rows` viewer frame draws selected, rows run together:
 * cells from column `left` whose colors are those of the plain cell at
 * `plain`, swapped. */
export function highlighted(
  data: string,
  size: { cols: number; rows: number },
  left: number,
  plain: { x: number; y: number },
): string {
  const { cols, rows } = size;
  const grid = Array.from({ length: rows }, () => Array.from({ length: cols }, () => ({ char: " ", fg: "", bg: "" })));
  let x = 0,
    y = 0,
    i = 0,
    fg = "",
    bg = "",
    saved = [0, 0];
  while (i < data.length) {
    if (data.startsWith("\x1b7", i) || data.startsWith("\x1b8", i)) {
      if (data[i + 1] === "7") saved = [x, y];
      else [x, y] = saved;
      i += 2;
      continue;
    }
    if (data.startsWith("\x1b]", i)) {
      i += /^\x1b\].*?(?:\x07|\x1b\\)/s.exec(data.slice(i))![0].length;
      continue;
    }
    if (data[i] === "\x1b") {
      const [match, args, kind] = /^\x1b\[([0-9;:?]*)([@-~])/.exec(data.slice(i))!;
      if (kind === "H" || kind === "f") {
        const values = args.split(";").map(v => Number(v || 1));
        y = values[0] - 1;
        x = (values[1] ?? 1) - 1;
      } else if (kind === "m") {
        const params = args.split(";");
        if (params[0] === "" || params[0] === "0") fg = bg = "";
        for (let k = 0; k < params.length; k++) {
          if (params[k + 1] !== "2" || (params[k] !== "38" && params[k] !== "48")) continue;
          const color = params.slice(k + 2, k + 5).join(";");
          if (params[k] === "38") fg = color;
          else bg = color;
          k += 4;
        }
      }
      i += match.length;
      continue;
    }
    const char = String.fromCodePoint(data.codePointAt(i)!);
    if (char === "\r") x = 0;
    else if (char === "\n") y++;
    else if (char >= " ") {
      const width = /\p{Mark}/u.test(char) ? 0 : Bun.stringWidth(char);
      if (x >= 0 && x < cols && y >= 0 && y < rows) grid[y][x] = { char, fg, bg };
      // A wide character's second cell adds no text.
      if (width === 2 && x + 1 < cols && y >= 0 && y < rows) grid[y][x + 1] = { char: "", fg, bg };
      x += width;
    }
    i += char.length;
  }
  const ref = grid[plain.y][plain.x];
  return grid
    .flatMap(row => row.slice(left).filter(cell => cell.fg === ref.bg && cell.bg === ref.fg))
    .map(cell => cell.char)
    .join("");
}
/** `count` presses and releases on one screen cell within the double-click
 * window, since the viewer's clock only moves when advanced. A double- or
 * triple-click then waits out the window, when a double-click's word is
 * copied; the state carries the effects of both replies. */
export async function clicks(
  viewer: { input(data: string): Promise<any>; advance(seconds: number): Promise<any> },
  x: number,
  y: number,
  count: number,
  button = 0,
): Promise<any> {
  const clicked = await viewer.input((mouse(button, x, y) + mouse(button, x, y, true)).repeat(count));
  if (count < 2) return clicked;
  const settled = await viewer.advance(0.31);
  return { ...settled, effects: [...clicked.effects, ...settled.effects] };
}
