/** Isolated real Corgi runtime used by the integration scenarios. */
import { colors } from "../src/palette";
import * as preferences from "../src/preferences";
import { adapter, Provider } from "../src/providers";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  EXE,
  ROOT,
  TestCase,
  deadline,
  run,
  sleep,
  tempDir,
  quote,
  versioned,
  waitUntil,
  writeExecutable,
} from "./support";
import * as errors from "../src/errors";
import * as rpc from "../src/rpc";
import * as rpc_http from "../src/rpc_http";
import { Viewer, pump } from "./viewer_client";
import { NATIVE_PROVIDER, write_ordinary_agent } from "./provider_sim";
import { Scope } from "../scripts/process_scope";
export { EXE, ROOT, Viewer };
export const FAKE = NATIVE_PROVIDER;
const TOKENS = [
  "bg",
  "surface",
  "selected",
  "line",
  "faint",
  "muted",
  "text",
  "strong",
  "accent",
  "warm",
  "hot",
] as const;
/** The palette's tokens as SGR "R;G;B" parameters. */
export const PALETTE = Object.fromEntries(TOKENS.map(name => [name, colors[name].join(";")])) as Record<
  (typeof TOKENS)[number],
  string
>;

export function screen_text(data: string, cols = 80, rows = 24): string[] {
  let grid = Array.from({ length: rows }, () => Array(cols).fill(" "));
  let x = 0,
    y = 0,
    i = 0,
    saved = [0, 0];
  while (i < data.length) {
    if (data.startsWith("\x1b7", i)) {
      saved = [x, y];
      i += 2;
      continue;
    }
    if (data.startsWith("\x1b8", i)) {
      [x, y] = saved;
      i += 2;
      continue;
    }
    if (data.startsWith("\x1b]", i)) {
      const match = /^\x1b\].*?(?:\x07|\x1b\\)/s.exec(data.slice(i));
      if (!match) throw new Error("Unterminated OSC");
      i += match[0].length;
      continue;
    }
    if (data[i] === "\x1b") {
      const match = /^\x1b\[([0-9;:?]*)([@-~])/.exec(data.slice(i));
      if (!match) throw new Error(`Unexpected frame escape ${JSON.stringify(data.slice(i, i + 50))}`);
      const [, args, kind] = match;
      if (kind === "H" || kind === "f") {
        const values = args.split(";").map(v => Number(v || 1));
        y = values[0] - 1;
        x = (values[1] ?? 1) - 1;
      } else if (kind === "J" && args === "2") grid = Array.from({ length: rows }, () => Array(cols).fill(" "));
      i += match[0].length;
      continue;
    }
    const char = String.fromCodePoint(data.codePointAt(i)!);
    if (char === "\r") x = 0;
    else if (char === "\n") y++;
    else if (char >= " ") {
      if (x >= 0 && x < cols && y >= 0 && y < rows) grid[y][x] = char;
      x += /\p{Mark}/u.test(char) ? 0 : Bun.stringWidth(char);
    }
    i += char.length;
  }
  return grid.map(row => row.join(""));
}
/** The tab row past the sidebar: each tab's number and label (`▐3▌claude`),
 * the drop marker as a "│" label, and the add button as a "+" one. */
export function tab_row(row: string): { number: string; label: string }[] {
  return row
    .slice(28)
    .replace(/│/g, "▐│▐")
    .split("▐")
    .map(part => part.trim())
    .filter(part => part.length > 0)
    .map(part => {
      if (part === "│" || part === "+▌") return { number: "", label: part[0] };
      const [, number, label] = /^(\d*)▌?(.*)$/.exec(part)!;
      return { number, label: label.trim() };
    });
}
/** The agent list's rows of the sidebar border, where its scrollbar thumb shows. */
export function scrollbar(screen: string[]): string {
  const top = Math.floor((screen.length - 1) / 2) + 2;
  return screen
    .slice(top)
    .map(row => [...row][27])
    .join("");
}
export function layout_tree(workspace: any, tab = 0): any {
  const model = workspace.model;
  function tree(index: number): any {
    const node = model.nodes[index];
    return "pane" in node
      ? node
      : {
          split: {
            ...node.split,
            first: tree(node.split.first),
            second: tree(node.split.second),
          },
        };
  }
  return tree(model.tabs[tab].root);
}
export function running(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
export class Runtime extends TestCase {
  temp!: ReturnType<typeof tempDir>;
  path!: string;
  /** The daemon at `path`, one HTTP request at a time. */
  http!: rpc_http.Client;
  env!: Record<string, string | undefined>;
  extraEnv: Record<string, string | undefined> = {};
  client: Viewer | null = null;
  viewers: Viewer[] = [];
  proc: any = null;
  pty: any = null;
  private started = false;
  private scope: Scope | null = null;
  #daemonProc: Bun.Subprocess | null = null;
  // Private names: subclasses define their own `calls()` and `call()`.
  #callQueue: Promise<unknown> = Promise.resolve();
  #changes: rpc.Connection | null = null;
  /** Session pushes since the last wait for one. */
  #pushes = 0;
  #pushed: (() => void) | null = null;
  async setUp() {
    this.scope = this.usePooledScope ? await Scope.pooled() : await Scope.start();
    this.temp = tempDir();
    this.path = join(this.temp.name, "control.sock");
    this.http = new rpc_http.Client(this.path);
    const fake = writeExecutable(join(this.temp.name, "provider"), FAKE);
    this.env = {
      ...this.scope.env,
      HOME: this.temp.name,
      XDG_CONFIG_HOME: join(this.temp.name, ".config"),
      XDG_STATE_HOME: join(this.temp.name, ".local/state"),
      XDG_RUNTIME_DIR: join(this.temp.name, "runtime"),
      CODEX_HOME: join(this.temp.name, ".codex"),
      CLAUDE_CONFIG_DIR: join(this.temp.name, ".claude"),
      CORGI_SOCKET: this.path,
      CORGI_TRICKS_DIR: join(this.temp.name, ".config/corgi/tricks"),
      // The daemon stops if this process dies before tearing it down.
      CORGI_TEST_OWNER: String(process.pid),
      CORGI_BELL: "off",
      ...Object.fromEntries(
        Provider.all.map(id => [
          `CORGI_${id.toUpperCase()}_BIN`,
          join(this.temp.name, adapter(id).command + "-not-installed"),
        ]),
      ),
      CORGI_CODEX_BIN: fake,
      CORGI_CLAUDE_BIN: fake,
      // Test builds look for system installs here instead of /usr, /opt and /Applications.
      CORGI_TEST_SYSTEM_ROOT: join(this.temp.name, "system"),
      SHELL: "/bin/sh",
      // Keep pointer expectations independent of the terminal running Bun.
      TERM_PROGRAM: "ghostty",
    };
    delete this.env.CODEX_THREAD_ID;
    delete this.env.CLAUDE_CODE_SESSION_KIND;
    delete this.env.CORGI_PANE;
    delete this.env.XDG_CACHE_HOME;
    delete this.env.XDG_DATA_HOME;
    delete this.env.MISE_DATA_DIR;
    // A developer environment's own files must not stand in for the test's.
    delete this.env.CORGI_ENV_DIR;
    Object.assign(this.env, this.extraEnv);
    preferences.update({ onboarding_complete: true }, preferences.paths(this.env));
    this.client = null;
    this.viewers = [];
    this.proc = null;
    if (this.configure) await this.configure();
    await this.#startDaemon();
    this.started = true;
  }
  async #startDaemon() {
    // A subclass `configure()` may have already started the daemon.
    if (existsSync(this.path)) {
      try {
        await this.http.post(versioned({ op: "ping" }), 500, 0);
        return;
      } catch {}
    }
    const log = join(this.temp.name, "server.log");
    const fd = openSync(log, "a", 0o600);
    let proc: Bun.Subprocess;
    try {
      const env = { ...this.env, CORGI_APP_EXE: EXE, CORGI_MACHINE: undefined };
      proc = Bun.spawn([EXE, "serve"], {
        env,
        cwd: this.temp.name,
        detached: true,
        stdin: "ignore",
        stdout: fd,
        stderr: fd,
      });
      proc.unref();
    } finally {
      closeSync(fd);
    }
    this.#daemonProc = proc;
    try {
      const ready = await waitUntil(
        async () => {
          if (proc.exitCode !== null) return "exited";
          if (!existsSync(this.path)) return false;
          try {
            await this.http.post(versioned({ op: "ping" }), 1000, 0);
            return "ready";
          } catch {
            return false;
          }
        },
        10,
        "Daemon failed to start",
        15,
      );
      if (ready === "ready") return;
    } catch {}
    if (proc.exitCode === null) {
      proc.ref();
      proc.kill();
      try {
        await deadline(proc.exited, 2000);
      } catch {
        proc.kill("SIGKILL");
        await proc.exited;
      }
    }
    const tail = existsSync(log) ? readFileSync(log, "utf8").split("\n").slice(-40).join("\n") : "(no server.log)";
    throw new Error(`Daemon failed to start (exit=${proc.exitCode})\nserver.log tail:\n${tail}`);
  }
  async #stopDaemon(): Promise<boolean> {
    this.#disconnect();
    const pid = await this.http.post(versioned({ op: "hello" }), 8000).then(
      (hello: any) => (hello.err ? 0 : (hello.server_pid as number)),
      () => 0,
    );
    if (!pid) {
      if (this.#daemonProc && this.#daemonProc.exitCode === null) {
        this.#daemonProc.ref();
        try {
          await deadline(this.#daemonProc.exited, 2000);
        } catch {
          const orphan = this.#daemonProc.pid;
          this.#daemonProc.kill();
          try {
            await deadline(this.#daemonProc.exited, 2000);
          } catch {
            this.#daemonProc.kill("SIGKILL");
            await this.#daemonProc.exited;
          }
          this.#daemonProc = null;
          throw new Error(`Daemon ${orphan} did not answer hello`);
        }
      }
      this.#daemonProc = null;
      return true;
    }
    try {
      const reply: any = await this.http.post(versioned({ op: "shutdown" }), 8000);
      if (reply.err && reply.err !== "ServerShutdown") throw new Error(`shutdown: ${reply.err}`);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (
        code !== "ENOENT" &&
        code !== "ECONNREFUSED" &&
        code !== "ECONNRESET" &&
        code !== "EPIPE" &&
        code !== "ECONNABORTED" &&
        !errors.is(error, "IncompleteHttpReply")
      )
        throw error;
    }
    if (this.#daemonProc && this.#daemonProc.pid === pid) {
      this.#daemonProc.ref();
      await deadline(this.#daemonProc.exited, 5000, `Daemon ${pid} survived shutdown`);
      this.#daemonProc = null;
      return true;
    }
    await waitUntil(() => !running(pid), 5, `Daemon ${pid} survived shutdown`, 5);
    this.#daemonProc = null;
    return true;
  }
  /** config.json, where viewers keep shortcuts and the other settings a person chooses. */
  configFile(): string {
    return preferences.configPath(this.env);
  }
  /** Updates preferences through the preferences subsystem, writing each setting to its file. */
  writeConfig(changes: Partial<preferences.Preferences>): void {
    preferences.update(changes, preferences.paths(this.env));
  }
  async tearDown() {
    const failures: unknown[] = [];
    for (const viewer of this.viewers ?? [])
      try {
        await viewer.close();
      } catch (error) {
        failures.push(error);
      }
    try {
      if (this.pty) await this.pty.close();
      else if (this.proc && this.proc.exitCode === null) {
        this.proc.kill("SIGKILL");
        await this.proc.exited;
      }
    } catch (error) {
      failures.push(error);
    }
    if (this.env) {
      const log = join(this.temp.name, "server.log");
      if (this.started || this.#daemonProc || existsSync(this.path)) {
        // server.log is complete once the daemon has exited, which is after
        // shutdown returns. It may already be gone.
        try {
          await this.#stopDaemon();
        } catch (error) {
          const tail = existsSync(log)
            ? readFileSync(log, "utf8").split("\n").slice(-40).join("\n")
            : "(no server.log)";
          failures.push(new Error(`${error}\nserver.log tail:\n${tail}`));
        }
      }
      this.#disconnect();
      if (existsSync(log))
        try {
          this.assertNotIn("panic:", readFileSync(log, "utf8"));
        } catch (error) {
          failures.push(error);
        }
    }
    if (this.scope) {
      try {
        await this.scope.assertClean();
      } catch (error) {
        failures.push(error);
      }
    }
    if (!failures.length) this.temp?.cleanup();
    else if (this.temp) failures.push(new Error(`Runtime diagnostics retained at ${this.temp.name}`));
    if (failures.length) throw new AggregateError(failures, "Runtime cleanup failed");
  }
  async run_cli(...args: string[]) {
    // A daemon that stops takes the kept connections with it.
    if (args[0] === "shutdown") this.#disconnect();
    // Started from the runner's folder, the daemon would open its home
    // workspace, and its shells, in this checkout.
    return (await run([EXE, ...args], { env: this.env, cwd: this.temp.name })).stdout;
  }
  #disconnect() {
    this.#changes?.close();
    this.#changes = null;
  }
  /** Resolves when the daemon pushes a changed session, or after `ms`. */
  async #changed(ms: number) {
    const end = performance.now() + ms;
    try {
      if (!this.#changes || this.#changes.disconnected) {
        const changes = new rpc.Connection(this.path, { timeout_ms: ms });
        changes.onEvent(event => {
          if (event.type !== "session") return;
          this.#pushes++;
          this.#pushed?.();
        });
        // Another wait may have subscribed meanwhile.
        if (this.#changes && !this.#changes.disconnected) changes.close();
        else {
          this.#changes = changes;
          this.#pushes = 0;
          await changes.rawRequest(versioned({ op: "session.subscribe" }));
          return;
        }
      }
      // A push is only a wakeup, and pushes since the last wait mean the
      // state has already changed.
      if (this.#pushes) {
        this.#pushes = 0;
        return;
      }
      const pushed = Promise.withResolvers<void>(),
        unwatch = this.#changes.onClose(pushed.resolve);
      this.#pushed = pushed.resolve;
      // A push ends the wait; without one, it times out.
      const timer = setTimeout(pushed.resolve, ms);
      await pushed.promise;
      clearTimeout(timer);
      this.#pushed = null;
      unwatch();
      this.#pushes = 0;
      if (!this.#changes.disconnected) return;
    } catch {}
    // No daemon to subscribe to (stopped or restarting): wait out the rest.
    await sleep(Math.max(0, end - performance.now()) / 1000);
  }
  /** Like `corgi rpc`, with the versions its op carries: a reply with `err` throws. Calls go one at a time, in order, each its own HTTP request, which a daemon of any build answers. */
  #call(value: any): Promise<any> {
    const result = this.#callQueue.then(async () => {
      let reply: any;
      try {
        reply = await this.http.post(versioned(value), value.op === "server.reload" ? 30_000 : 8000);
      } catch (error) {
        const log = join(this.temp.name, "server.log");
        const tail = existsSync(log) ? readFileSync(log, "utf8").split("\n").slice(-20).join("\n") : "(no server.log)";
        throw new Error(
          `rpc ${value.op} on ${this.path} failed (daemon exit=${this.#daemonProc?.exitCode ?? "unknown"}, signal=${this.#daemonProc?.signalCode ?? "none"}): ${error}\nserver.log tail:\n${tail}`,
          { cause: error },
        );
      }
      if (reply.err) throw new Error(`rpc ${JSON.stringify(value)}: ${reply.err}`);
      return reply;
    });
    this.#callQueue = result.catch(() => {});
    return result;
  }
  /** Waits until the daemon's workers have read everything written so far and it has applied their results (test builds only). */
  async settle() {
    const result = await this.rpc({ op: "test.settle" });
    this.assertTrue(result.ok, JSON.stringify(result));
  }
  /** Lets `seconds` pass on the daemon's policy clock (cooldowns, retries, rescans) without waiting, and settles before and after. */
  async advance(seconds: number) {
    await this.settle();
    const result = await this.rpc({
      op: "test.advance",
      ms: Math.round(seconds * 1000),
    });
    this.assertTrue(result.ok, JSON.stringify(result));
    await this.settle();
  }
  async rpc(value: any) {
    await pump(this);
    const result = await this.#call(value);
    await pump(this);
    return result;
  }
  /** Has the fake provider behind headless session `session` run a test
   * command, sent as a prompt to its thread `t`. */
  headless_command(session: string, text: string, provider = "codex") {
    return this.rpc({ op: "headless.send", provider, session, input: { kind: "prompt", text } });
  }
  /** Answers the approval the fake provider asks for. */
  headless_answer(session: string, provider: string, allow = true) {
    const request = provider === "codex" ? "900" : "permission-1";
    return this.rpc({ op: "headless.send", provider, session, input: { kind: "answer", request, allow } });
  }
  async command(operation: string, payload: any = {}) {
    return (
      await this.rpc({
        op: "session.command",
        command: { [operation]: payload },
      })
    ).result;
  }
  /** The text `pane`'s screen shows. */
  async screen(pane: number): Promise<string> {
    return (await this.command("pane.read", { target: pane, view: "screen" })).text;
  }
  /** Has `provider`'s hook report that the agent in `pane` started session `session`. */
  session_start(pane: number, session: string, provider = "claude") {
    return this.rpc({
      op: "hook",
      pane,
      provider,
      seq: 1,
      event: { hook_event_name: "SessionStart", session_id: session },
    });
  }
  raw_rpc(value: any): Promise<any> {
    return this.http.post(versioned(value), 8000);
  }
  session() {
    return this.rpc({ op: "session.snapshot" });
  }
  async open_pane(options: any = {}) {
    options = { ...options };
    const views = (await this.rpc({ op: "viewer.list" })).viewers;
    const workspace = views.length ? views[0].workspace : (await this.session()).workspaces[0].id;
    if (views.length && views[0].pane) options.from ??= views[0].pane;
    const result = await this.command("pane.create", { workspace, ...options });
    if (!views.length) this.client = await Viewer.create(this, 80, 24);
    try {
      await this.rpc({ op: "focus", pane: result.pane });
    } catch (error) {
      // A command can exit before the focus arrives.
      if ((await this.session()).panes.some((p: any) => p.id === result.pane)) throw error;
    }
    return result;
  }
  async split_pane(direction = "right", options: any = {}) {
    const view = (await this.rpc({ op: "viewer.list" })).viewers[0];
    const result = await this.command("pane.split", {
      target: view.pane,
      direction,
      ...options,
    });
    await this.rpc({ op: "focus", pane: result.pane, viewer: view.id });
    return result;
  }
  async until<T>(predicate: () => T | Promise<T>, timeout: number | { timeout: number } = 4): Promise<T> {
    const end = performance.now() + (typeof timeout === "number" ? timeout : timeout.timeout) * 1000;
    while (performance.now() < end) {
      await pump(this);
      const value = await predicate();
      if (value) return value;
      await this.#changed(100);
    }
    this.fail("condition timed out");
  }
  /** Like `until`, letting `step` seconds of policy-clock time pass between checks. */
  async untilAdvancing<T>(step: number, predicate: () => T | Promise<T>, timeout = 10): Promise<T> {
    return this.until(async () => {
      const value = await predicate();
      if (!value) await this.advance(step);
      return value;
    }, timeout);
  }
  async panes() {
    const snapshot = await this.session();
    return snapshot.panes.map((p: any) => ({
      ...p.agent,
      ...p,
      unread: p.agent.observation.completed > p.agent.observation.read,
      completed: p.agent.observation.completed,
      read: p.agent.observation.read,
      pending_stop: p.agent.observation.pending_stop,
      source: p.agent.observation.source,
      focused: this.client !== null && p.id === this.client.state.pane,
    }));
  }
  async tab_count() {
    const snapshot = await this.session();
    return this.client
      ? snapshot.workspaces.find((ws: any) => ws.id === this.client!.state.workspace).model.tabs.length
      : snapshot.workspaces.reduce((n: number, ws: any) => n + ws.model.tabs.length, 0);
  }
  async attach() {
    if (!this.client || this.client.closed || this.client.state.detached) {
      if (this.client) await this.client.close();
      this.client = await Viewer.create(this, 80, 24);
    } else await this.client.request({ op: "size", cols: 80, rows: 24 });
  }
  async reconnect() {
    await this.client!.close();
    this.client = null;
    await this.attach();
    await this.get_type("frame");
  }
  write(value: any) {
    return this.client!.request(value);
  }
  async message() {
    if (!this.client!.events.length) {
      await sleep(0.03);
      await this.client!.poll();
    }
    return this.client!.events.shift();
  }
  async get_type(kind: string) {
    for (let i = 0; i < 300; i++) {
      const value = await this.message();
      if (value.type === kind) return value;
    }
    this.fail(`missing message ${kind}`);
  }
  input(text: string) {
    return this.write({ op: "input", data: text });
  }
  async workspaces() {
    return (await this.session()).workspaces.map((ws: any) => ({
      ...ws,
      active: this.client !== null && ws.id === this.client.state.workspace,
    }));
  }
  async new_workspace(args: any = {}) {
    const result = await this.command("workspace.create", {
      cwd: this.temp.name,
      ...args,
    });
    if (this.client)
      await this.client.request({
        op: "workspace",
        workspace: result.workspace,
      });
    return result;
  }
  click(x: number, y: number) {
    return this.input(`\x1b[<0;${x};${y}M\x1b[<0;${x};${y}m`);
  }
  async frame_with(text: string, cols = 80, rows = 24, row: number | null = null) {
    for (let i = 0; i < 100; i++) {
      const screen = screen_text((await this.get_type("frame")).data, cols, rows);
      if ((row === null ? screen : screen.slice(row, row + 1)).some(line => line.includes(text))) return screen;
    }
    this.fail(`missing visible text ${text}`);
  }
  /** Waits for the agent list's scrollbar, read down the sidebar border, to show `bar`. */
  async scrollbar_with(bar: string, cols = 80, rows = 24) {
    let seen = "";
    for (let i = 0; i < 100; i++) {
      const screen = screen_text((await this.get_type("frame")).data, cols, rows);
      seen = scrollbar(screen);
      if (seen === bar) return screen;
    }
    this.fail(`missing scrollbar ${bar}, saw ${seen}`);
  }
  tab_frame(text: string, cols = 80, rows = 24) {
    return this.frame_with(text, cols, rows, 0);
  }
  async agent_frame(provider: string, icon: string, activity = "", color: string | null = null) {
    for (let i = 0; i < 100; i++) {
      const data = (await this.get_type("frame")).data,
        screen = screen_text(data);
      if (color && !data.includes(`\x1b[38;2;${color}m${icon}`)) continue;
      for (let y = 13; y < screen.length - 2; y++) {
        // Column 0 is kept for the focused list's box; column 1 holds the focused agent's bar.
        if (!screen[y].slice(2, 27).startsWith(`${icon} `)) continue;
        const actual = screen[y + 1].slice(2, 5).trim();
        if (activity === "thinking" ? !"⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏".includes(actual) : actual !== activity) continue;
        // The sidebar names an unnamed agent for its provider, as "Claude".
        if (screen[y].slice(5, 27).trim() === adapter(provider as Provider).name) return screen;
      }
    }
    this.fail(`missing two-line agent entry ${provider}`);
  }
  /** Waits for the tab row to read `labels`, a word per tab naming its label
   * or, for an untitled one, its number. */
  async tabs_are(labels: string) {
    const words = [...labels.split(" "), "+"];
    for (let i = 0; i < 100; i++) {
      const screen = screen_text((await this.get_type("frame")).data);
      const tabs = tab_row(screen[0]);
      if (tabs.length === words.length && tabs.every((t, j) => words[j] === t.label || words[j] === t.number))
        return screen;
    }
    this.fail(`missing tab labels ${labels}`);
  }
  async click_text(screen: string[], text: string) {
    for (const [y, row] of screen.entries())
      if (row.includes(text)) {
        await this.click((text === " + " ? row.lastIndexOf(text) : row.indexOf(text)) + 1, y + 1);
        return;
      }
    this.fail(`missing mouse target ${text}`);
  }
  right_click_tab(screen: string[], title: string) {
    const x = screen[0].indexOf(title) + 1;
    return this.input(`\x1b[<2;${x};1M\x1b[<2;${x};1m`);
  }
  async viewer(cols = 80, rows = 24) {
    const viewer = await Viewer.create(this, cols, rows);
    return [viewer, viewer];
  }
  async viewer_frame(viewer: Viewer, text: string, cols = 80, rows = 24) {
    for (let i = 0; i < 100; i++) {
      const screen = screen_text((await viewer.poll()).data, cols, rows);
      if (screen.some(row => row.includes(text))) return screen;
      await sleep(0.03);
    }
    this.fail(`missing viewer frame ${text}`);
  }
  async restart_runtime() {
    if (this.client) {
      await this.client.close();
      this.client = null;
    }
    await this.#stopDaemon();
    await this.#startDaemon();
  }
  async ordinary_agent(provider: string, hooks = false, initializing = false) {
    write_ordinary_agent(join(this.temp.name, provider));
    if (hooks) {
      mkdirSync(this.env[provider === "codex" ? "CODEX_HOME" : "CLAUDE_CONFIG_DIR"]!, { recursive: true });
      await this.restart_runtime();
    }
    const pane = (await this.open_pane({ cwd: this.temp.name })).pane;
    await this.command("pane.input", {
      target: pane,
      data: `PATH=${quote(this.temp.name)}:$PATH ${provider}${initializing ? " --loading" : ""}\r`,
    });
    await this.until(async () => (await this.panes()).some((p: any) => p.id === pane && p.provider === provider));
    return pane;
  }
}
