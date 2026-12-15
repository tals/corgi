/** Disposable subprocesses belong to a scope, even after detaching or reloading. */
import { randomUUID } from "node:crypto";

const variable = "CORGI_PROCESS_SCOPE";
type Process = { pid: number; born: string; command: string };
/** Each process is its pid and the start of its command line. */
export type Report = { reaped: string[]; remaining: string[] };

async function bounded<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Process scope watchdog timed out")), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer!);
  }
}

/** A separate watchdog keeps working when the owning test is killed. */
class Watchdog {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private readonly pending = new Map<string, { resolve: (value: string) => void; reject: (error: Error) => void }>();
  private readonly decoder = new TextDecoder();
  private reading = false;
  private active = 0;
  private evicted = false;
  private closed: Error | null = null;
  private stopping: Promise<void> | null = null;
  private buffer = "";
  private constructor(
    private readonly child: Bun.Subprocess<"pipe", "pipe", "inherit">,
    reader: ReadableStreamDefaultReader<Uint8Array>,
    private readonly onExit: () => void,
  ) {
    this.reader = reader;
  }
  static async spawn(onExit: () => void): Promise<Watchdog> {
    const guardEnv = { ...process.env };
    // Ancestor scopes reap the work, not the watchdogs protecting it.
    delete guardEnv[variable];
    const child = Bun.spawn([process.execPath, import.meta.path, "--pool"], {
      env: guardEnv,
      detached: true,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "inherit",
    });
    const reader = child.stdout.getReader();
    const decoder = new TextDecoder();
    let initial = "";
    try {
      await bounded(
        (async () => {
          while (!initial.includes("\n")) {
            const chunk = await reader.read();
            if (chunk.done) throw new Error("Process scope watchdog did not start");
            initial += decoder.decode(chunk.value, { stream: true });
          }
        })(),
        5000,
      );
      const nl = initial.indexOf("\n");
      if (initial.slice(0, nl) !== "ready") throw new Error("Process scope watchdog did not start");
      child.unref();
      const watchdog = new Watchdog(child, reader, onExit);
      watchdog.buffer = initial.slice(nl + 1);
      void child.exited.then(() => {
        if (!watchdog.closed) watchdog.fail(new Error("Process scope watchdog exited"));
        onExit();
      });
      return watchdog;
    } catch (error) {
      child.kill("SIGKILL");
      await child.exited;
      throw error;
    }
  }
  get alive() {
    return !this.closed && this.child.exitCode === null;
  }
  private drainBuffer() {
    let nl: number;
    while ((nl = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, nl);
      this.buffer = this.buffer.slice(nl + 1);
      const space = line.indexOf(" ");
      const key = space >= 0 ? line.slice(0, space) : line;
      const rest = space >= 0 ? line.slice(space + 1) : "";
      const waiter = this.pending.get(key);
      if (waiter) {
        this.pending.delete(key);
        waiter.resolve(rest);
      }
    }
  }
  private ensureReading() {
    if (this.reading || this.closed || !this.pending.size) return;
    this.reading = true;
    void (async () => {
      try {
        while (this.pending.size && !this.closed) {
          const chunk = await this.reader.read();
          if (chunk.done) {
            this.fail(new Error("Process scope watchdog failed"));
            this.onExit();
            return;
          }
          this.buffer += this.decoder.decode(chunk.value, { stream: true });
          this.drainBuffer();
        }
      } catch (error) {
        this.fail(error instanceof Error ? error : new Error(String(error)));
        this.onExit();
        void this.shutdown();
      } finally {
        this.reading = false;
        if (this.pending.size && !this.closed) this.ensureReading();
      }
    })();
  }
  private fail(error: Error) {
    this.closed = error;
    for (const waiter of this.pending.values()) waiter.reject(error);
    this.pending.clear();
    if (!this.stopping) this.child.unref();
  }
  private request(key: string, command: string, ms: number): Promise<string> {
    if (this.closed) return Promise.reject(this.closed);
    return bounded(
      new Promise<string>((resolve, reject) => {
        this.pending.set(key, { resolve, reject });
        this.child.ref();
        try {
          this.child.stdin.write(command + "\n");
          void Promise.resolve(this.child.stdin.flush()).catch(error => {
            const err = error instanceof Error ? error : new Error(String(error));
            this.fail(err);
            this.onExit();
            void this.shutdown();
          });
          this.drainBuffer();
          this.ensureReading();
        } catch (error) {
          const err = error instanceof Error ? error : new Error(String(error));
          this.pending.delete(key);
          this.fail(err);
          this.onExit();
          void this.shutdown();
          reject(err);
        }
      }),
      ms,
    )
      .catch(error => {
        if (!this.closed) {
          this.evicted = true;
          this.onExit();
          if (this.active <= 1) void this.shutdown();
        }
        throw error;
      })
      .finally(() => {
        this.pending.delete(key);
        if (!this.pending.size && !this.stopping) this.child.unref();
      });
  }
  async add(id: string): Promise<void> {
    this.active++;
    try {
      const reply = await this.request(`ok:${id}`, `add ${id}`, 5000);
      if (reply !== "ok") throw new Error("Process scope watchdog did not register scope");
    } catch (error) {
      this.active = Math.max(0, this.active - 1);
      if (this.active === 0) void this.shutdown();
      throw error;
    }
  }
  async finish(id: string): Promise<Report> {
    try {
      const output = await this.request(`done:${id}`, `finish ${id}`, 15_000);
      const report = JSON.parse(output) as Report;
      if (!Array.isArray(report.reaped) || !Array.isArray(report.remaining))
        throw new Error("Invalid process scope report");
      if (report.remaining.length) throw new Error(`Process scope watchdog failed: ${report.remaining.join(", ")}`);
      return report;
    } finally {
      this.active = Math.max(0, this.active - 1);
      if (this.evicted && this.active === 0) void this.shutdown();
    }
  }
  shutdown(): Promise<void> {
    return (this.stopping ??= (async () => {
      if (!this.closed) this.fail(new Error("Process scope watchdog closed"));
      this.onExit();
      this.child.ref();
      try {
        await this.child.stdin.end();
        await bounded(this.child.exited, 10_000);
      } catch {
        this.child.kill("SIGKILL");
        await this.child.exited;
      }
    })());
  }
}

const watchdogs = new Map<string, Promise<Watchdog>>();
async function sharedWatchdog(): Promise<Watchdog> {
  const key = process.env.PATH ?? "";
  for (;;) {
    let entry = watchdogs.get(key);
    if (!entry) {
      entry = Watchdog.spawn(() => {
        if (watchdogs.get(key) === entry) watchdogs.delete(key);
      }).catch(error => {
        if (watchdogs.get(key) === entry) watchdogs.delete(key);
        throw error;
      });
      watchdogs.set(key, entry);
    }
    const watchdog = await entry;
    if (watchdog.alive) return watchdog;
    if (watchdogs.get(key) === entry) watchdogs.delete(key);
  }
}

export class Scope {
  private result: Promise<Report> | null = null;
  private constructor(
    readonly env: Record<string, string | undefined>,
    private readonly watchdog: Watchdog,
    private readonly id: string,
    private readonly ownsWatchdog: boolean,
  ) {}
  static async start(base: Record<string, string | undefined> = process.env) {
    const id = randomUUID();
    const env = { ...base, [variable]: [base[variable] ?? process.env[variable], id].filter(Boolean).join(",") };
    const watchdog = await Watchdog.spawn(() => {});
    try {
      await watchdog.add(id);
    } catch (error) {
      await watchdog.shutdown();
      throw error;
    }
    return new Scope(env, watchdog, id, true);
  }
  /** Like `start`, sharing one persistent watchdog per worker; call `drainPool()` when done. */
  static async pooled(base: Record<string, string | undefined> = process.env) {
    const id = randomUUID();
    const env = { ...base, [variable]: [base[variable] ?? process.env[variable], id].filter(Boolean).join(",") };
    const watchdog = await sharedWatchdog();
    await watchdog.add(id);
    return new Scope(env, watchdog, id, false);
  }
  static async drainPool() {
    const entries = [...watchdogs.values()];
    watchdogs.clear();
    await Promise.all(
      entries.map(async entry => {
        const watchdog = await entry.catch(() => null);
        await watchdog?.shutdown();
      }),
    );
  }
  close(): Promise<Report> {
    return (this.result ??= this.watchdog.finish(this.id).finally(() => {
      if (this.ownsWatchdog) return this.watchdog.shutdown();
    }));
  }
  async assertClean() {
    const report = await this.close();
    if (report.remaining.length) throw new Error(`Processes survived cleanup: ${report.remaining.join(", ")}`);
    if (report.reaped.length) throw new Error(`Leaked processes were reaped: ${report.reaped.join(", ")}`);
  }
}

async function members(ids: string | Set<string>, pids?: number[]): Promise<Process[]> {
  const selection = pids === undefined ? ["-A"] : ["-p", pids.join(",")];
  const ps = Bun.spawn(["ps", "eww", ...selection, "-o", "pid=,stat=,lstart=,command="], {
    env: { ...process.env, LC_ALL: "C" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [output, error, code] = await Promise.all([
    new Response(ps.stdout).text(),
    new Response(ps.stderr).text(),
    ps.exited,
  ]);
  if (code === 1 && pids !== undefined && !output.trim() && !error.trim()) return [];
  if (code) throw new Error(`Cannot inspect scoped processes: ${error}`);
  const result: Process[] = [];
  for (const line of output.split("\n")) {
    const scope = /(?:^|\s)CORGI_PROCESS_SCOPE=([^\s]*)/.exec(line)?.[1];
    if (!scope) continue;
    const parts = scope.split(",");
    const matched = typeof ids === "string" ? parts.includes(ids) : parts.some(part => ids.has(part));
    if (!matched) continue;
    const match = /^\s*(\d+)\s+(\S+)\s+(\w+\s+\w+\s+\d+\s+[\d:]+\s+\d+)\s+(.*)$/.exec(line);
    // ps eww appends the environment to the command line.
    if (match && !match[2].includes("Z"))
      result.push({ pid: Number(match[1]), born: match[3], command: match[4].slice(0, 80) });
  }
  return result;
}

function describe(process: Process) {
  return `${process.pid} (${process.command})`;
}

async function reap(ids: string | Set<string>, graceful: boolean): Promise<Report> {
  const reaped = new Map<number, string>();
  const signaled = new Map<number, string>();
  const start = Date.now();
  const grace = graceful ? 1000 : 0;
  for (;;) {
    const current = await members(ids);
    if (!current.length) return { reaped: [...reaped.values()], remaining: [] };
    const elapsed = Date.now() - start;
    // A scan slowed by load can use up the budget; what it found still gets SIGKILL first.
    if (elapsed >= grace) {
      const signal = elapsed >= grace + 2000 ? "SIGKILL" : "SIGTERM";
      const pids = current.map(p => p.pid);
      const live = await members(ids, pids);
      for (const member of current) {
        const identity = `${member.born}:${signal}`;
        if (signaled.get(member.pid) === identity) continue;
        if (!live.some(p => p.pid === member.pid && p.born === member.born)) continue;
        try {
          process.kill(member.pid, signal);
          signaled.set(member.pid, identity);
          reaped.set(member.pid, describe(member));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
        }
      }
    }
    if (elapsed >= grace + 7000) return { reaped: [...reaped.values()], remaining: current.map(describe) };
    await Bun.sleep(100);
  }
}

if (import.meta.main) {
  process.stdout.on("error", () => {});
  if (process.argv[2] === "--pool") {
    process.stdout.write("ready\n");
    const active = new Set<string>();
    const inflight = new Set<Promise<void>>();
    let buffer = "";
    const decoder = new TextDecoder();
    for await (const chunk of Bun.stdin.stream()) {
      buffer += decoder.decode(chunk, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        const parts = line.split(" ");
        const command = parts[0];
        if (command === "add") {
          const id = parts[1];
          if (!/^[\da-f-]{36}$/.test(id ?? "")) continue;
          active.add(id);
          process.stdout.write(`ok:${id} ok\n`);
        } else if (command === "finish") {
          const id = parts[1];
          if (!/^[\da-f-]{36}$/.test(id ?? "")) continue;
          active.delete(id);
          const task = reap(id, true)
            .then(report => {
              process.stdout.write(`done:${id} ${JSON.stringify(report)}\n`);
            })
            .catch(() => {
              process.stdout.write(`done:${id} ${JSON.stringify({ reaped: [], remaining: [id] })}\n`);
            })
            .finally(() => {
              inflight.delete(task);
            });
          inflight.add(task);
        }
      }
    }
    const remaining = new Set(active);
    await Promise.all([
      ...inflight,
      ...(remaining.size ? [reap(remaining, false).catch(() => ({ reaped: [], remaining: [...remaining] }))] : []),
    ]);
  } else {
    const id = process.argv[2];
    if (!/^[\da-f-]{36}$/.test(id ?? "")) throw new Error("Invalid process scope");
    process.stdout.write("ready\n");
    let graceful = false;
    for await (const chunk of Bun.stdin.stream()) if (chunk.length) graceful = true;
    const report = await reap(id, graceful);
    process.stdout.write(JSON.stringify(report));
    process.exitCode = report.remaining.length ? 1 : 0;
  }
}
