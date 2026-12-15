/** Drives the real viewer through its test-only stdio interface. */
import { EXE, Lines, deadline } from "./support";
export { EXE } from "./support";

type PooledProcess = {
  proc: Bun.Subprocess<"pipe", "pipe", "pipe">;
  stderr: Promise<string>;
  lines: Lines;
  reader: Promise<void>;
  dead: boolean;
  dirty: boolean;
};

const MAX_IDLE_VIEWERS = 6;
const idleViewers: PooledProcess[] = [];

function spawnPooled(): PooledProcess {
  const env = { ...process.env };
  delete env.CORGI_PANE;
  delete env.CORGI_ENV_DIR;
  const proc = Bun.spawn([EXE, "__viewer-test", "--pool"], {
    env,
    cwd: "/tmp",
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  const stderr = new Response(proc.stderr).text();
  const lines = new Lines();
  const entry: PooledProcess = { proc, stderr, lines, reader: Promise.resolve(), dead: false, dirty: false };
  entry.reader = (async () => {
    const decoder = new TextDecoder();
    try {
      for await (const chunk of proc.stdout) lines.feed(decoder.decode(chunk, { stream: true }));
      lines.feed(decoder.decode());
      entry.dead = true;
      lines.end(new Error(`Viewer exited: ${await stderr}`));
    } catch (error) {
      entry.dead = true;
      lines.end(error as Error);
    }
  })();
  return entry;
}

function spawnDedicated(test: any): PooledProcess {
  const proc = Bun.spawn([EXE, "__viewer-test"], {
    env: test.env,
    cwd: test.temp.name,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  const stderr = new Response(proc.stderr).text();
  const lines = new Lines();
  const entry: PooledProcess = { proc, stderr, lines, reader: Promise.resolve(), dead: false, dirty: true };
  entry.reader = (async () => {
    const decoder = new TextDecoder();
    try {
      for await (const chunk of proc.stdout) lines.feed(decoder.decode(chunk, { stream: true }));
      lines.feed(decoder.decode());
      entry.dead = true;
      lines.end(new Error(`Viewer exited: ${await stderr}`));
    } catch (error) {
      entry.dead = true;
      lines.end(error as Error);
    }
  })();
  return entry;
}

function acquirePooled(): PooledProcess {
  while (idleViewers.length) {
    const entry = idleViewers.pop()!;
    if (!entry.dead && entry.proc.exitCode === null) {
      entry.proc.ref();
      return entry;
    }
    try {
      (entry.proc.stdin as Bun.FileSink).end();
    } catch {}
  }
  return spawnPooled();
}

async function killPooled(entry: PooledProcess) {
  entry.dead = true;
  if (entry.proc.exitCode === null) entry.proc.kill();
  try {
    await deadline(entry.proc.exited, 3000);
  } catch {
    entry.proc.kill("SIGKILL");
    await entry.proc.exited;
  }
  try {
    (entry.proc.stdin as Bun.FileSink).end();
  } catch {}
  await entry.reader;
}

/** Stops idle pooled viewer processes before a worker or suite finishes. */
export async function drainViewerPool() {
  const entries = idleViewers.splice(0);
  await Promise.all(
    entries.map(async entry => {
      entry.proc.ref();
      try {
        (entry.proc.stdin as Bun.FileSink).end();
        await deadline(entry.proc.exited, 2000);
        await entry.reader;
      } catch {
        await killPooled(entry);
      }
    }),
  );
}

export class Viewer {
  events: any[] = [];
  state: any;
  closed = false;
  proc: Bun.Subprocess<"pipe", "pipe", "pipe">;
  readonly stderr: Promise<string>;
  private poolEntry: PooledProcess;
  private pooled: boolean;
  private lines: Lines;
  private queue = Promise.resolve();
  private inFlight = 0;
  private closing: Promise<void> | null = null;
  private constructor(
    public test: any,
    pooled: boolean,
  ) {
    this.pooled = pooled;
    const entry = (this.poolEntry = pooled ? acquirePooled() : spawnDedicated(test));
    this.proc = entry.proc;
    this.stderr = entry.stderr;
    this.lines = entry.lines;
    test.viewers.push(this);
  }
  static async create(test: any, cols = 100, rows = 30) {
    // Tests that customize PATH (e.g. fake `cmux`/`tmux`/shims) run in a dedicated
    // viewer so Bun.which() and child lookups see the test's exact startup PATH.
    const pooled = test.env.PATH === process.env.PATH;
    const viewer = new Viewer(test, pooled);
    try {
      if (pooled) {
        const socket = test.env.CORGI_SOCKET ?? test.path;
        const { CORGI_PROCESS_SCOPE: _, ...viewerEnv } = test.env;
        const open = JSON.stringify({ op: "open", socket, cwd: test.temp.name, env: viewerEnv }) + "\n";
        (viewer.proc.stdin as Bun.FileSink).write(open);
      }
      await viewer.request({ op: "size", cols, rows });
      return viewer;
    } catch (error) {
      await viewer.close();
      throw error;
    }
  }
  request(request: object): Promise<any> {
    const operation = this.queue.then(async () => {
      if (this.closed) throw new Error("Viewer is closed");
      this.inFlight++;
      try {
        (this.proc.stdin as Bun.FileSink).write(JSON.stringify(request) + "\n");
        await (this.proc.stdin as Bun.FileSink).flush();
        this.state = JSON.parse(await this.lines.next(5000));
        this.events = this.events.filter(event => !event._display);
        for (const effect of this.state.effects)
          if ("write_terminal" in effect) this.events.push({ type: "frame", data: effect.write_terminal });
        if (this.state.rang) this.events.push({ type: "bell", kind: this.state.bell_kind });
        this.events.push({
          type: "frame",
          data: this.state.data,
          _display: true,
        });
        if (this.state.detached) this.events.push({ type: "detach" });
        this.events = this.events.slice(-256);
        return this.state;
      } catch (error) {
        this.poolEntry.dirty = true;
        throw error;
      } finally {
        this.inFlight--;
      }
    });
    this.queue = operation.then(
      () => {},
      () => {},
    );
    return operation;
  }
  input(data: string) {
    return this.request({ op: "input", data });
  }
  action(name: string, value = "") {
    return this.request({ op: "action", name, value });
  }
  poll() {
    return this.request({ op: "poll" });
  }
  /** Lets `seconds` pass on the viewer's clock (hover cards, debounce), then renders. */
  advance(seconds: number) {
    return this.request({ op: "advance", ms: Math.round(seconds * 1000) });
  }
  focus(pane: number) {
    return this.request({ op: "focus", pane });
  }
  close(): Promise<void> {
    this.closed = true;
    return (this.closing ??= (async () => {
      const entry = this.poolEntry;
      if (!this.pooled || entry.dead || entry.dirty || this.inFlight > 0 || entry.proc.exitCode !== null) {
        await killPooled(entry);
        return;
      }
      if (idleViewers.length < MAX_IDLE_VIEWERS && !this.lines.discard()) {
        try {
          (entry.proc.stdin as Bun.FileSink).write('{"op":"close"}\n');
          await (entry.proc.stdin as Bun.FileSink).flush();
          const reply = JSON.parse(await this.lines.next(2000));
          if (
            reply.closed === true &&
            !entry.dead &&
            !entry.dirty &&
            entry.proc.exitCode === null &&
            idleViewers.length < MAX_IDLE_VIEWERS
          ) {
            entry.proc.unref();
            idleViewers.push(entry);
            return;
          }
        } catch {}
      }
      await killPooled(entry);
    })());
  }
}
export async function pump(runtime: any) {
  if (runtime.client && !runtime.client.closed && !runtime.client.state.detached) await runtime.client.poll();
}
