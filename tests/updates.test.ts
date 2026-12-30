// Copies of the test binary play four releases in isolated runtimes; no host
// installation is touched. A test build at releases/<v>/corgi is release <v>.
import { beforeAll, afterAll, test, expect } from "bun:test";
import { generateKeyPairSync, sign, createHash } from "node:crypto";
import { constants, existsSync, closeSync, openSync } from "node:fs";
import {
  chmod,
  copyFile,
  link,
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  symlink,
  utimes,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { hostname } from "node:os";
import { createServer } from "node:net";
import { EXE, Lines, Pty, deadline, inSlot, versioned, quote, waitUntil } from "./support";
import { running } from "./runtime";
import { channelKeys, installer, targets as releaseTargets } from "../scripts/publish.ts";
import { Scope } from "../scripts/process_scope";
import { flock } from "../src/native_bridge";
import * as current_release from "../src/current_release";
import * as preferences from "../src/preferences";
import * as rpc_http from "../src/rpc_http";
import * as text from "../src/text";
import * as updates from "../src/updates";

let base: string;
let templateExe: string;
let templateLauncher: string;
let templatePhysicalRoot: string;
let templateBin: string;
let nextId = 0;

const keys = generateKeyPairSync("ed25519");
const publicKey = Buffer.from(keys.publicKey.export({ type: "spki", format: "der" }))
  .subarray(-32)
  .toString("hex");
const binaries = new Map<string, Uint8Array>();
const shas = new Map<string, string>();
const infos = new Map<string, { version: string; commit: string; source_hash: string; update_abi: string }>();
const contexts = new Map<string, Context>();

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

async function cloneFile(src: string, dst: string) {
  // On macOS proc_pidpath can name another hard link to a running binary.
  // Give each installation its own inode so account commands stay in their test.
  if (process.platform !== "darwin") {
    try {
      await link(src, dst);
      return;
    } catch {}
  }
  await copyFile(src, dst, constants.COPYFILE_FICLONE);
}

function buildManifest(feedUrl: string, v: string): string {
  const info = infos.get(v)!,
    binary = binaries.get(v)!;
  const target = { url: `${feedUrl}/releases/${v}/corgi`, sha256: shas.get(v)!, size: binary.length };
  const payload = JSON.stringify({
    schema_version: 1,
    commit: info.commit,
    version: v,
    update_abi: info.update_abi,
    targets: Object.fromEntries(releaseTargets.map(t => [t.name, target])),
  });
  return JSON.stringify({ payload, signature: sign(null, Buffer.from(payload), keys.privateKey).toString("hex") });
}

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const rawPath = new URL(req.url).pathname;
    const match = /^\/(t\d+)(\/.*)$/.exec(rawPath);
    if (!match) return new Response("missing", { status: 404 });
    const ctx = contexts.get(match[1]);
    if (!ctx) return new Response("missing", { status: 404 });
    const path = match[2];
    ctx.requests++;
    if (ctx.unavailable) return new Response("unavailable", { status: 503 });
    ctx.agents.push({ path, agent: req.headers.get("user-agent") ?? "" });
    // Both stable feeds, as CORGI_OLD_EXE may read either.
    const key = path.slice(1),
      offered = channelKeys("stable").includes(key)
        ? ctx.latest
        : channelKeys("test").includes(key)
          ? ctx.latestTest
          : null;
    if (offered) {
      const envelope = JSON.parse(ctx.manifests.get(offered)!);
      if (ctx.badAbi) {
        const payload = JSON.parse(envelope.payload);
        payload.update_abi = "incompatible";
        envelope.payload = JSON.stringify(payload);
        envelope.signature = sign(null, Buffer.from(envelope.payload), keys.privateKey).toString("hex");
      }
      if (ctx.invalid) envelope.signature = "00".repeat(64);
      return Response.json(envelope);
    }
    const v = path.split("/")[2];
    // A release's own manifest, which a plugin's pin names.
    if (path === `/releases/${v}/manifest.json` && ctx.manifests.has(v)) return new Response(ctx.manifests.get(v)!);
    if (path.endsWith("/corgi")) {
      ctx.downloads.push(v);
      await ctx.beforeDownload?.();
      const binary = binaries.get(v);
      return new Response(ctx.corrupt ? new Uint8Array([0, 1]) : binary && new Uint8Array(binary));
    }
    return new Response("missing", { status: 404 });
  },
});

const serverUrl = `http://127.0.0.1:${server.port}`;
const fixture = (v: string) => join(base, "releases", v, "corgi");
async function usesLegacyAccounts(c: Context) {
  const probe = await c.exec([fixture("1.0.0"), "__handoff-info"], c.env, false);
  return probe.code !== 0 || !JSON.parse(probe.out).account_formats;
}
const waitFor = (fn: () => Promise<boolean>) => waitUntil(fn, 15, "Timed out");

async function execRaw(argv: string[], extraEnv: Record<string, string | undefined>, ok = true) {
  const p = Bun.spawn(argv, { env: extraEnv, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  if (ok && code) throw new Error(`${argv.join(" ")}: ${code}\n${out}\n${err}`);
  return { out, err, code };
}

class Context {
  readonly id = `t${++nextId}`;
  readonly url = `${serverUrl}/${this.id}`;
  readonly manifests = new Map<string, string>();
  latest = "1.0.1";
  latestTest: string | null = null;
  invalid = false;
  corrupt = false;
  unavailable = false;
  badAbi = false;
  requests = 0;
  /** The releases whose binaries were served. */
  downloads: string[] = [];
  /** What each request's User-Agent said, by path. */
  agents: { path: string; agent: string }[] = [];
  beforeDownload: (() => Promise<void>) | null = null;
  home!: string;
  root!: string;
  bin!: string;
  socket!: string;
  env!: Record<string, string>;
  scope!: Scope;

  static async create(): Promise<Context> {
    const ctx = new Context();
    contexts.set(ctx.id, ctx);
    try {
      for (const v of ["1.0.0", "1.0.1", "1.0.2", "1.0.3"]) ctx.manifests.set(v, buildManifest(ctx.url, v));
      ctx.scope = await Scope.pooled();
      ctx.home = await mkdtemp("/tmp/cu-");
      ctx.root = join(ctx.home, "install");
      ctx.bin = join(ctx.home, "bin/corgi");
      ctx.socket = join(ctx.home, "runtime/control.sock");
      ctx.env = {
        ...ctx.scope.env,
        HOME: ctx.home,
        // Keep the launcher from probing providers installed on the host.
        PATH: "/usr/bin:/bin",
        CORGI_TEST_SYSTEM_ROOT: join(ctx.home, "system"),
        XDG_CONFIG_HOME: join(ctx.home, "config"),
        XDG_STATE_HOME: join(ctx.home, "state"),
        XDG_RUNTIME_DIR: join(ctx.home, "runtime"),
        CODEX_HOME: join(ctx.home, ".codex"),
        CLAUDE_CONFIG_DIR: join(ctx.home, ".claude"),
        CORGI_SOCKET: ctx.socket,
        SHELL: "/bin/sh",
        CORGI_PANE: "",
        CORGI_TEST_UPDATE_URL: ctx.url,
        CORGI_TEST_UPDATE_KEY: publicKey,
      } as Record<string, string>;
      delete ctx.env.CORGI_PANE;
      delete ctx.env.XDG_CACHE_HOME;
      delete ctx.env.XDG_DATA_HOME;
      delete ctx.env.MISE_DATA_DIR;
      // Clone the template installation built in beforeAll.
      await mkdir(join(ctx.root, "releases/1.0.0"), { recursive: true, mode: 0o700 });
      await mkdir(dirname(ctx.bin), { recursive: true });
      await cloneFile(templateExe, join(ctx.root, "releases/1.0.0/corgi"));
      await writeFile(join(ctx.root, "releases/1.0.0/manifest.json"), ctx.manifests.get("1.0.0")!);
      await writeFile(join(ctx.root, "current"), "1.0.0");
      await writeFile(join(ctx.root, "auto-off"), "");
      await writeFile(join(ctx.root, "launcher"), ctx.bin);
      const physicalRoot = await realpath(ctx.root);
      const launcher = templateLauncher.replaceAll(templatePhysicalRoot, physicalRoot).replaceAll(templateBin, ctx.bin);
      await writeFile(ctx.bin, launcher, { mode: 0o755 });
      return ctx;
    } catch (error) {
      await ctx.close().catch(() => {});
      throw error;
    }
  }

  async exec(argv: string[], extraEnv = this.env, ok = true) {
    return execRaw(argv, extraEnv, ok);
  }
  async cli(args: string[], ok = true) {
    return this.exec([this.bin, ...args], this.env, ok);
  }
  async rpc(value: { op: string; [field: string]: unknown }, sock = this.socket): Promise<any> {
    if (process.env.CORGI_OLD_EXE) {
      const runtime = sock === this.socket ? this.env : { ...this.env, CORGI_SOCKET: sock };
      return JSON.parse((await this.exec([this.bin, "rpc", JSON.stringify(versioned(value))], runtime)).out);
    }
    const reply: any = await new rpc_http.Client(sock).post(versioned(value), 8000);
    if (reply?.err) throw new Error(`rpc ${JSON.stringify(value)}: ${reply.err}`);
    return reply;
  }
  async namedSplit(runtime = this.env) {
    const send = (value: { op: string; [field: string]: unknown }) => this.rpc(value, runtime.CORGI_SOCKET);
    const workspace = (await send({ op: "session.snapshot" })).workspaces[0].id;
    const pane = (
      await send({
        op: "session.command",
        command: { "pane.create": { workspace, cwd: this.home, command: "exec /bin/sh" } },
      })
    ).result.pane;
    await send({
      op: "session.command",
      command: { "pane.split": { target: pane, direction: "right", cwd: this.home, command: "exec /bin/sh" } },
    });
    const snapshot = await send({ op: "session.snapshot" });
    expect(snapshot.panes).toHaveLength(2);
    expect(snapshot.workspaces[0].model.tabs).toHaveLength(1);
    await send({
      op: "session.command",
      command: { "tab.rename": { target: snapshot.panes[0].tab, name: "Dev server" } },
    });
    return snapshot.server_pid as number;
  }
  async layout(runtime = this.env) {
    const { protocol } = await this.rpc({ op: "hello", protocol: 1 }, runtime.CORGI_SOCKET);
    const model = (await this.rpc({ op: "session.snapshot", protocol }, runtime.CORGI_SOCKET)).workspaces[0].model;
    return { tabs: model.tabs, nodes: model.nodes };
  }
  async saveAndStop(pid: number, runtime = this.env) {
    const { path } = await this.rpc({ op: "recovery.save" }, runtime.CORGI_SOCKET);
    await this.exec([this.bin, "shutdown"], runtime);
    await waitFor(async () => !running(pid));
    return path as string;
  }
  async stopDaemon(sock = this.socket) {
    if (!sock || !existsSync(sock)) return;
    if (process.env.CORGI_OLD_EXE) {
      if (!this.bin || !existsSync(this.bin)) return;
      const runtime = sock === this.socket ? this.env : { ...this.env, CORGI_SOCKET: sock };
      await this.exec([this.bin, "shutdown"], runtime, false);
      return;
    }
    const http = new rpc_http.Client(sock);
    const pid = await http.post(versioned({ op: "hello" }), 8000, 0).then(
      (hello: any) => (hello?.err ? 0 : (hello.server_pid as number)),
      () => 0,
    );
    if (!pid) return;
    await http.post(versioned({ op: "shutdown" }), 8000, 0).catch(() => {});
    await waitUntil(() => !running(pid), 5, `Daemon ${pid} survived shutdown`, 10).catch(() => {});
  }
  /** An older updater that reloads into the staged release and stops before
   * making it current: the daemon runs 1.0.1 while `current` still says 1.0.0. */
  async interruptedUpdate(): Promise<number> {
    await this.cli(["start"]);
    await this.cli(["update", "--download-only"]);
    // An updater holds the install's activation lock until it stops.
    const lock = openSync(join(this.root, "activation.lock"), "a", 0o600);
    try {
      expect(flock(lock)).toBe(true);
      await this.cli(["reload", join(this.root, "releases/1.0.1/corgi")]);
    } finally {
      closeSync(lock);
    }
    const hello = await this.rpc({ op: "hello" });
    expect(hello.release_version).toBe("1.0.1");
    expect(await readFile(join(this.root, "current"), "utf8")).toBe("1.0.0");
    return hello.server_pid;
  }
  /** Whether this release's own client finds the daemon done updating. */
  async settled(): Promise<boolean> {
    const reply = await this.cli(["rpc", JSON.stringify(versioned({ op: "hello" }))], false);
    return reply.code === 0 && JSON.parse(reply.out).type === "hello";
  }
  /** Release `v` as a viewer whose saved machine "work" is this test's
   * installation, through an ssh that runs the machine's commands here. */
  async machineViewer(v: string) {
    const state = join(this.home, "viewer"),
      tools = join(this.home, "viewer-bin");
    await mkdir(join(state, "corgi/remote"), { recursive: true, mode: 0o700 });
    await mkdir(tools, { recursive: true });
    await writeFile(
      join(tools, "ssh"),
      `#!/bin/sh\nfor last; do :; done\nexport PATH=${quote(this.env.PATH)} XDG_STATE_HOME=${quote(this.env.XDG_STATE_HOME)}\nexec /bin/sh -c "$last"\n`,
      { mode: 0o755 },
    );
    await writeFile(
      join(state, "corgi/remote/machines.json"),
      JSON.stringify({
        version: 1,
        machines: [{ name: "work", target: "work", executable: this.bin, socket: this.socket, home: this.home }],
      }),
    );
    const viewer = { ...this.env, XDG_STATE_HOME: state, PATH: `${tools}:${this.env.PATH}`, CORGI_MACHINE_SYNC: "1" };
    const info = infos.get(v)!;
    const revision = JSON.stringify([info.version, info.commit, info.source_hash]);
    return async () => {
      const { out, err, code } = await this.exec(
        [fixture(v), "__machine-sync", "work", "work", this.socket, revision],
        viewer,
        false,
      );
      const events = out
        .trim()
        .split("\n")
        .map(line => JSON.parse(line));
      if (code) throw new Error(`machine sync: ${code}\n${out}\n${err}`);
      return events;
    };
  }
  /** A shell in the machine's runtime, whose process an update must keep. */
  async shellPid(): Promise<number> {
    await this.cli(["start"]);
    const session = await this.rpc({ op: "session.snapshot" });
    await this.rpc({
      op: "session.command",
      command: { "pane.create": { workspace: session.workspaces[0].id, cwd: this.home, command: "exec /bin/sh" } },
    });
    return (await this.rpc({ op: "session.snapshot" })).panes[0].pid;
  }
  async runsRelease(v: string, pid: number) {
    expect((await readFile(join(this.root, "current"), "utf8")).trim()).toBe(v);
    const hello = await this.rpc({ op: "hello" });
    expect(hello.release_version).toBe(v);
    expect(hello.executable).toBe(await realpath(join(this.root, `releases/${v}/corgi`)));
    expect((await this.rpc({ op: "session.snapshot" })).panes[0].pid).toBe(pid);
  }
  async close() {
    contexts.delete(this.id);
    try {
      if (this.root) await writeFile(join(this.root, "auto-off"), "").catch(() => {});
      await this.stopDaemon(this.socket);
    } finally {
      try {
        await this.scope?.assertClean();
      } finally {
        if (this.home) await rm(this.home, { recursive: true, force: true });
      }
    }
  }
}

function updateTest(
  name: string,
  fn: (c: Context) => Promise<void>,
  options: { skip?: boolean; timeout?: number } = {},
) {
  const register = options.skip ? test.concurrent.skip : test.concurrent;
  register(
    name,
    () =>
      inSlot(async () => {
        const ctx = await Context.create();
        try {
          await fn(ctx);
        } finally {
          await ctx.close();
        }
      }),
    options.timeout ?? 30_000,
  );
}

beforeAll(async () => {
  base = await mkdtemp("/tmp/corgi-updates-");
  const current = await readFile(EXE);
  const currentSha = sha(current);
  const old = process.env.CORGI_OLD_EXE ? await readFile(process.env.CORGI_OLD_EXE) : null;
  const oldSha = old ? sha(old) : null;
  const probeEnv = {
    ...process.env,
    CORGI_TEST_UPDATE_URL: `${serverUrl}/t0`,
    CORGI_TEST_UPDATE_KEY: publicKey,
  } as Record<string, string>;
  let firstCurrentFixture: string | null = null;
  for (const v of ["1.0.0", "1.0.1", "1.0.2", "1.0.3"]) {
    const isOld = v === "1.0.0" && old !== null;
    const binary = isOld ? old! : current;
    await mkdir(dirname(fixture(v)), { recursive: true });
    if (!isOld && firstCurrentFixture) {
      await cloneFile(firstCurrentFixture, fixture(v));
    } else {
      await writeFile(fixture(v), binary, { mode: 0o555 });
      if (!isOld) firstCurrentFixture = fixture(v);
    }
    binaries.set(v, binary);
    shas.set(v, isOld ? oldSha! : currentSha);
    const info = JSON.parse((await execRaw([fixture(v), "__update-info"], probeEnv)).out);
    if (info.version !== v || !info.test_mode)
      throw new Error(`${EXE} is not a -Dtest-build binary; set CORGI_TEST_BIN (see tests/README.md)`);
    infos.set(v, info);
  }
  // Build one template installation via the real __install + installer launcher once.
  const tplHome = join(base, "template");
  const tplRoot = join(tplHome, "install");
  templateBin = join(tplHome, "bin/corgi");
  await mkdir(tplHome, { recursive: true });
  const manifest = join(tplHome, "manifest.json");
  await writeFile(manifest, buildManifest(`${serverUrl}/t0`, "1.0.0"));
  await execRaw([fixture("1.0.0"), "__install", tplRoot, manifest], probeEnv);
  const script = installer(`${serverUrl}/t0`, "1.0.0", {
    "macos-aarch64": { sha256: "", size: 1 },
    "linux-x86_64": { sha256: "", size: 1 },
    "linux-aarch64": { sha256: "", size: 1 },
  });
  await execRaw(["/bin/sh", "-c", script.replace(/\nmain "\$@"\n$/, "\nwrite_launcher\n")], {
    ...probeEnv,
    HOME: tplHome,
    CORGI_INSTALL_ROOT: tplRoot,
    CORGI_INSTALL_BIN: templateBin,
  });
  await execRaw([templateBin, "update", "auto", "off"], probeEnv);
  templateExe = join(tplRoot, "releases/1.0.0/corgi");
  await chmod(templateExe, 0o500);
  templatePhysicalRoot = await realpath(tplRoot);
  templateLauncher = await readFile(templateBin, "utf8");
}, 30_000);

afterAll(async () => {
  server.stop(true);
  await Scope.drainPool();
  await rm(base, { recursive: true, force: true });
});

updateTest("explicit update preserves real pane PID and supports rollback", async c => {
  await c.cli(["start"]);
  const oldProtocol = (await c.rpc({ op: "hello", protocol: 1 })).protocol;
  const session = await c.rpc({ op: "session.snapshot", protocol: oldProtocol });
  await c.rpc({
    op: "session.command",
    protocol: oldProtocol,
    command: { "pane.create": { workspace: session.workspaces[0].id, cwd: c.home, command: "exec /bin/sh" } },
  });
  const before = await c.rpc({ op: "session.snapshot", protocol: oldProtocol });
  const pane = before.panes[0].id;
  await c.rpc({
    op: "session.command",
    protocol: oldProtocol,
    command: { "pane.input": { target: pane, data: "printf 'BEFORE_UPDATE\\n'\r" } },
  });
  await waitFor(async () =>
    (
      await c.rpc({
        op: "session.command",
        protocol: oldProtocol,
        command: { "pane.read": { target: pane, view: "screen" } },
      })
    ).result.text.includes("BEFORE_UPDATE"),
  );
  await c.cli(["update"]);
  const after = await c.rpc({ op: "session.snapshot" });
  expect(after.server_pid).not.toBe(before.server_pid);
  expect(after.panes[0].pid).toBe(before.panes[0].pid);
  await c.rpc({
    op: "session.command",
    command: { "pane.input": { target: pane, data: "printf 'AFTER_UPDATE\\n'\r" } },
  });
  await waitFor(async () =>
    (
      await c.rpc({ op: "session.command", command: { "pane.read": { target: pane, view: "screen" } } })
    ).result.text.includes("AFTER_UPDATE"),
  );
  expect(await readFile(join(c.root, "current"), "utf8")).toBe("1.0.1");
  await c.cli(["update", "rollback"]);
  expect(await readFile(join(c.root, "current"), "utf8")).toBe("1.0.0");
  expect(await readFile(join(c.root, "suppressed"), "utf8")).toBe("1.0.1");
  const rollbackProtocol = (await c.rpc({ op: "hello", protocol: 1 })).protocol;
  expect((await c.rpc({ op: "session.snapshot", protocol: rollbackProtocol })).panes[0].pid).toBe(before.panes[0].pid);
});

for (const stopped of [false, true]) {
  updateTest(
    "rollback transfers the sidebar scope and order " + (stopped ? "with the daemon stopped" : "during live handoff"),
    async c => {
      await c.cli(["update"]);
      const where = preferences.paths(c.env);
      preferences.update(
        {
          sidebar: { mode: "dual", scope: "all", sort: "manual" },
          sidebar_width: 42,
        },
        where,
      );
      const probe = JSON.parse((await c.exec([fixture("1.0.0"), "__handoff-info"])).out);
      const before = JSON.parse(await readFile(where.viewer, "utf8"));
      if (stopped) {
        const active = await c.rpc({ op: "hello" });
        await c.cli(["shutdown"]);
        await waitFor(async () => !running(active.server_pid));
      }
      await c.cli(["update", "rollback"]);
      const after = JSON.parse(await readFile(where.viewer, "utf8"));
      if (probe.viewer_formats?.includes(before.format)) {
        expect(after).toEqual(before);
        expect(preferences.read(where).sidebar).toEqual({ mode: "dual", scope: "all", sort: "manual" });
        return;
      }
      expect(after).toEqual({ format: "7f791e9ff70d", sidebar_width: 42, agents: "all", agent_sort: "manual" });
      expect(JSON.parse(await readFile(where.config, "utf8"))).toEqual({});
      await writeFile(where.viewer, JSON.stringify({ ...after, agents: "workspace", agent_sort: "activity" }));
      await c.cli(["update"]);
      preferences.migrate(where);
      expect(preferences.read(where).agentListMode()).toEqual({ render: "dual_workspace", sort: "activity" });
      expect(JSON.parse(await readFile(where.config, "utf8"))).toEqual({
        sidebar: { mode: "dual", scope: "workspace", sort: "activity" },
      });
    },
    { timeout: 60_000 },
  );
}

for (const stopped of [false, true]) {
  updateTest(
    "a launcher account edit survives an upgrade " + (stopped ? "with a stopped daemon" : "during live handoff"),
    async c => {
      if (!stopped) await c.cli(["start"]);
      await c.cli(["update", "--download-only"]);
      const file = join(c.env.XDG_STATE_HOME, "corgi/accounts.json"),
        options = { flags: "--work", env: [["MODE", "work"]] };
      await mkdir(dirname(file), { recursive: true });
      await mkdir(join(c.home, "work"));
      const dir = await realpath(join(c.home, "work"));
      const legacy = {
        accounts: [{ provider: "claude", name: "work", dir, managed: false }],
        launch: [{ provider: "claude", account: dir, options }],
      };
      await writeFile(file, JSON.stringify(legacy));
      // Without a previous binary the launcher already uses the current format.
      if (!(await usesLegacyAccounts(c))) await c.cli(["account", "refresh"]);
      const original = await readFile(file, "utf8");
      const target = join(c.root, "releases/1.0.1/corgi");
      // Pause after the incoming daemon answers but before the updater switches the launcher.
      const lock = openSync(join(c.root, "activation.lock"), "a", 0o600);
      try {
        expect(flock(lock)).toBe(true);
        if (stopped) await c.exec([target, "__update-start", "--http"]);
        else await c.cli(["reload", target]);
        expect(await readFile(join(c.root, "current"), "utf8")).toBe("1.0.0");
        expect(await readFile(file, "utf8")).toBe(original);
        await c.cli(["account", "rename", "codex/default", "personal"]);
      } finally {
        closeSync(lock);
      }
      await c.cli(["update"]);
      await waitFor(async () => !!JSON.parse(await readFile(file, "utf8")).format);
      expect(JSON.parse(await readFile(file, "utf8")).accounts).toEqual({
        work: { provider: "claude", dir, ...options },
        "codex/default": { provider: "codex", dir: "", label: "personal" },
      });
    },
  );
}

updateTest("a first account saved while the launcher is switching also migrates", async c => {
  await c.cli(["update", "--download-only"]);
  const target = join(c.root, "releases/1.0.1/corgi"),
    file = join(c.env.XDG_STATE_HOME, "corgi/accounts.json");
  await c.exec([target, "__update-start", "--http"]);
  expect((await c.exec([target, "account", "rename", "codex/default", "early"], c.env, false)).code).not.toBe(0);
  expect(await Bun.file(file).exists()).toBe(false);
  // What the previous CLI writes when rename creates the file.
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({ accounts: [], defaults: { codex: "personal" } }));
  await c.cli(["update"]);
  await waitFor(async () => !!JSON.parse(await readFile(file, "utf8")).format);
  expect(JSON.parse(await readFile(file, "utf8")).accounts["codex/default"].label).toBe("personal");
});

async function pause(script: string, setup: string, ready: string, resume: string) {
  await writeFile(
    script,
    `#!/bin/sh
${setup}
touch ${quote(ready)}
while [ ! -f ${quote(resume)} ]; do sleep 0.05; done
`,
    { mode: 0o755 },
  );
}

async function slowLogout(c: Context) {
  const folder = join(c.env.XDG_STATE_HOME, "corgi", "accounts", "claude", "1"),
    file = join(c.env.XDG_STATE_HOME, "corgi", "accounts.json"),
    logout = join(c.home, "claude"),
    selected = join(c.home, "selected"),
    run = join(c.home, "run"),
    started = join(c.home, "started"),
    finish = join(c.home, "finish");
  await mkdir(folder, { recursive: true });
  const dir = await realpath(folder),
    work = await realpath(c.home),
    id = await stat(dir, { bigint: true }),
    created = `${id.dev}:${id.ino}:${id.birthtimeNs}`;
  const legacy = {
    accounts: [
      { provider: "claude", name: "slow", dir, managed: true, created },
      { provider: "claude", name: "work", dir: work, managed: false },
    ],
  };
  await writeFile(file, JSON.stringify(legacy));
  await pause(join(c.home, "cat"), '/bin/cat "$@"', selected, run);
  await pause(logout, '[ "$1 $2" = "auth logout" ] || exit 0', started, finish);
  return { dir, work, file, legacy, logout, selected, run, started, finish };
}

updateTest("account migration waits for a command already running from the previous release", async c => {
  await c.cli(["update", "--download-only"]);
  const oldWriter = await usesLegacyAccounts(c);
  const { dir, work, file, legacy, logout, selected, run, started, finish } = await slowLogout(c);
  // Pause the installed launcher after it reads current, then the CLI during logout.
  const alias = join(c.home, "corgi-link");
  await symlink(c.bin, alias);
  const removing = c.exec(
    [alias, "--machine", "local", "account", "remove", "slow"],
    { ...c.env, PATH: c.home + ":" + c.env.PATH, CORGI_CLAUDE_BIN: logout },
    false,
  );
  async function stillReadable() {
    expect((await c.cli(["account", "refresh"], false)).err).toContain("finish using accounts.json");
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual(legacy);
  }
  let result;
  try {
    await waitFor(() => Bun.file(selected).exists());
    await c.cli(["update"]);
    await stillReadable();
    await writeFile(run, "go");
    if (oldWriter) {
      await waitFor(() => Bun.file(started).exists());
      await stillReadable();
    }
  } finally {
    await writeFile(run, "go");
    await writeFile(finish, "go");
    result = await removing;
  }
  if (oldWriter) expect(result.code).toBe(0);
  else {
    // A newer CLI whose release is no longer current must stop before logout.
    expect(result.err).toContain("finish using accounts.json");
    expect(await Bun.file(started).exists()).toBe(false);
    expect(existsSync(dir)).toBe(true);
  }
  await waitFor(async () => !!JSON.parse(await readFile(file, "utf8")).format);
  expect(JSON.parse(await readFile(file, "utf8")).accounts).toEqual({
    work: { provider: "claude", dir: work },
    ...(!oldWriter && { slow: { provider: "claude", dir } }),
  });
});

updateTest("rollback waits for the first standalone account sign-in to finish", async c => {
  await c.cli(["update"]);
  const agent = join(c.home, "claude"),
    file = join(c.env.XDG_STATE_HOME, "corgi/accounts.json"),
    selected = join(c.home, "selected"),
    run = join(c.home, "run"),
    finish = join(c.home, "finish");
  await pause(join(c.home, "cat"), '/bin/cat "$@"', selected, run);
  await writeFile(
    agent,
    `#!/bin/sh
login="$CLAUDE_CONFIG_DIR/.claude.json"
if [ "$1 $2" = "auth logout" ]; then exit 0; fi
if [ "$1 $2" = "auth status" ]; then grep -q oauthAccount "$login"; exit $?; fi
if grep -q oauthAccount "$login" 2>/dev/null; then echo "Agent running"; exec sleep 30; fi
echo "Select login method:"
while [ ! -f ${quote(finish)} ]; do sleep 0.05; done
echo '{"oauthAccount":{"emailAddress":"work@example.com","accountUuid":"work","organizationUuid":"org"},"hasCompletedOnboarding":true}' > "$login"
exec sleep 30
`,
    { mode: 0o755 },
  );
  const terminal = await Pty.spawn([c.bin, "account", "add", "claude", "work"], {
    env: { ...c.env, CORGI_CLAUDE_BIN: agent },
    cols: 160,
    rows: 40,
  });
  const lock = openSync(join(c.root, "activation.lock"), "a", 0o600);
  let rollback, result;
  try {
    await terminal.waitFor("Select login method");
    expect(flock(lock)).toBe(false);
    // Another launcher selecting the same release cannot interrupt adoption.
    rollback = c.exec([c.bin, "update", "rollback"], { ...c.env, PATH: c.home + ":" + c.env.PATH }, false);
    await waitFor(() => Bun.file(selected).exists());
    await writeFile(finish, "go");
    await terminal.waitFor("Agent running", 15000);
    expect(flock(lock)).toBe(true);
    expect(JSON.parse(await readFile(file, "utf8")).accounts.work.provider).toBe("claude");
  } finally {
    closeSync(lock);
    await writeFile(run, "go");
    await terminal.close();
    result = await rollback;
  }
  expect(result?.code).toBe(0);
  expect((await c.cli(["account", "list"])).out).toContain("work@example.com");
});

updateTest("rollback waits for a standalone account removal to finish", async c => {
  await c.cli(["update"]);
  const { dir, file, logout, started, finish } = await slowLogout(c);
  const removing = c.exec([c.bin, "account", "remove", "slow"], { ...c.env, CORGI_CLAUDE_BIN: logout });
  const lock = openSync(join(c.root, "activation.lock"), "a", 0o600);
  try {
    await waitFor(() => Bun.file(started).exists());
    expect(flock(lock)).toBe(false);
  } finally {
    closeSync(lock);
    await writeFile(finish, "go");
    await removing;
  }
  await c.cli(["update", "rollback"]);
  expect(existsSync(dir)).toBe(false);
  expect(await readFile(file, "utf8")).not.toContain("slow");
});

updateTest("offline refresh leaves a stopped rollback's account export alone", async c => {
  await c.cli(["update", "--download-only"]);
  await writeFile(join(c.root, "current"), "1.0.1");
  const file = join(c.env.XDG_STATE_HOME, "corgi/accounts.json"),
    legacy = JSON.stringify({ accounts: [], defaults: { codex: "personal" } });
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, legacy);
  const lock = openSync(join(c.root, "activation.lock"), "a", 0o600);
  let rename;
  try {
    expect(flock(lock)).toBe(true);
    rename = c.cli(["account", "rename", "codex/default", "new"], false);
    await waitFor(() => Bun.file(join(dirname(file), "accounts.lock")).exists());
    expect((await c.cli(["account", "refresh"], false)).err).toContain("finish using accounts.json");
    expect(await readFile(file, "utf8")).toBe(legacy);
    // The previous CLI gets the last edit before the switch completes.
    await writeFile(file, JSON.stringify({ accounts: [], defaults: { codex: "personal", claude: "work" } }));
  } finally {
    closeSync(lock);
  }
  expect((await rename).code).toBe(0);
  expect(JSON.parse(await readFile(file, "utf8")).accounts).toEqual({
    "codex/default": { provider: "codex", dir: "", label: "new" },
    "claude/default": { provider: "claude", dir: "", label: "work" },
  });
});

updateTest("rolling back with the daemon stopped keeps the inventory readable to the selected release", async c => {
  await c.cli(["update"]);
  const dir = join(c.home, "profile"),
    file = join(c.env.XDG_STATE_HOME, "corgi/accounts.json"),
    doc = { accounts: { work: { provider: "codex", dir, command: ["codex-work"] } } };
  await mkdir(dir);
  await c.rpc({ op: "account.refresh", input: JSON.stringify(doc) });
  const active = await c.rpc({ op: "hello" });
  await c.cli(["shutdown"]);
  await waitFor(async () => !running(active.server_pid));
  await c.cli(["update", "rollback"]);
  const restored = JSON.parse(await readFile(file, "utf8"));
  expect(restored.accounts).toEqual(
    (await usesLegacyAccounts(c)) ? [{ provider: "codex", dir, name: "work", managed: false }] : doc.accounts,
  );
});

for (const stopped of [false, true]) {
  updateTest(
    "rollback keeps YOLO disabled after an edit on the older release " +
      (stopped ? "with a stopped daemon" : "during live handoff"),
    async c => {
      await c.cli(["update"]);
      const dir = join(c.home, "work");
      await mkdir(dir);
      const forgotten = join(c.home, "forgotten");
      await mkdir(forgotten);
      await writeFile(join(forgotten, "sentinel"), "unchanged");
      const account = { provider: "claude", account: await realpath(forgotten) };
      const restoredRow = "claude:" + account.account;
      const options = { flags: "--work", model: "example", env: [["MODE", "work"]] };
      await c.rpc({
        op: "account.refresh",
        input: JSON.stringify({
          accounts: {
            forgotten: { provider: "claude", dir: forgotten, ...options },
            work: { provider: "claude", dir, yolo: true },
            personal: {
              provider: "codex",
              dir: "",
              label: "Personal",
              yolo: true,
              launches: { default: { yolo: true }, deep: { label: "Deep" } },
            },
          },
        }),
      });
      const rows = ["codex", "claude:" + (await realpath(dir))];
      const catalog = async () => {
        const workspace = (await c.rpc({ op: "session.snapshot" })).workspaces[0].id;
        return (await c.rpc({ op: "launcher.catalog", workspace, preview: false })).agents as {
          row: string;
          yolo: boolean;
          label: string;
          options: typeof options;
        }[];
      };
      const check = async (enabled: boolean) => {
        const agents = await catalog();
        for (const row of rows) expect(agents.find(a => a.row === row)?.yolo).toBe(enabled);
      };
      const checkRestored = async (yolo: boolean) => {
        expect((await catalog()).find(a => a.row === restoredRow)).toMatchObject({ yolo, options });
      };
      const toggle = (enabled: boolean) =>
        c.rpc({ op: "session.command", command: { "agent.yolo": { ...account, enabled } } });
      async function stop() {
        if (!stopped) return;
        const active = await c.rpc({ op: "hello" });
        await c.cli(["shutdown"]);
        await waitFor(async () => !running(active.server_pid));
      }
      await check(true);
      // A forgotten account has no active row at export. The older release
      // can restore it and change its session toggle before the next upgrade.
      await toggle(true);
      await checkRestored(true);
      expect((await c.rpc({ op: "account.remove", ...account })).deleted).toBe(false);
      await stop();
      await c.cli(["update", "rollback"]);
      await check(true);
      expect((await c.rpc({ op: "account.restore", ...account })).account?.name).toBe("forgotten");
      await checkRestored(true);
      await toggle(false);
      await checkRestored(false);
      for (const row of rows) {
        const result = await c.rpc({
          op: "session.command",
          command: { "agent.launcher.configure": { row, yolo: false } },
        });
        expect(result.result?.text).toBe(row);
      }
      await check(false);
      await stop();
      await c.cli(["update"]);
      await check(false);
      await checkRestored(false);
      expect(await readFile(join(forgotten, "sentinel"), "utf8")).toBe("unchanged");
      expect((await catalog()).find(a => a.label === "Deep")?.yolo).toBe(true);
    },
    { timeout: 60_000 },
  );
}

for (const start of ["live", "stopped", "restarted"]) {
  updateTest(
    "rollback preserves a named split with the daemon " + start,
    async c => {
      await c.cli(["update"]);
      const pid = await c.namedSplit();
      const before = await c.layout();
      expect(before.tabs[0].title).toBe("Dev server");
      if (start !== "live") {
        await c.saveAndStop(pid);
        if (start === "restarted") await c.cli(["start"]);
      }
      await c.cli(["update", "rollback"]);
      expect(await readFile(join(c.root, "current"), "utf8")).toBe("1.0.0");
      expect(await c.layout()).toEqual(before);
      await c.cli(["update"]);
      expect(await c.layout()).toEqual(before);
    },
    { timeout: 60_000 },
  );
}

for (const start of ["live", "stopped"]) {
  updateTest(
    "rollback from a " + start + " daemon preserves a stopped sibling's named split",
    async c => {
      await c.cli(["update"]);
      const other = {
        ...c.env,
        CORGI_SOCKET: join(c.home, "second/control.sock"),
        XDG_STATE_HOME: start === "live" ? c.env.XDG_STATE_HOME : join(c.home, "separate-state"),
      };
      try {
        await c.exec([c.bin, "start"], other);
        const pid = await c.namedSplit(other);
        const before = await c.layout(other);
        expect(before.tabs[0].title).toBe("Dev server");
        await c.saveAndStop(pid, other);
        if (start === "stopped") await c.saveAndStop((await c.rpc({ op: "hello" })).server_pid);
        await c.cli(["update", "rollback"]);
        expect(await readFile(join(c.root, "current"), "utf8")).toBe("1.0.0");
        await c.exec([c.bin, "start"], other);
        expect(await c.layout(other)).toEqual(before);
      } finally {
        await c.stopDaemon(other.CORGI_SOCKET);
      }
    },
    { timeout: 60_000 },
  );
}

updateTest(
  "a failed cold start checks the downgraded file and restores the original checkpoint",
  async c => {
    await c.cli(["update"]);
    const other = { ...c.env, CORGI_SOCKET: join(c.home, "second/control.sock") };
    await c.exec([c.bin, "start"], other);
    const sibling = await c.saveAndStop((await c.rpc({ op: "hello" }, other.CORGI_SOCKET)).server_pid, other);
    const path = await c.saveAndStop((await c.rpc({ op: "hello" })).server_pid);
    const original = await readFile(path, "utf8"),
      second = await readFile(sibling, "utf8");
    const info = JSON.parse((await c.exec([EXE, "__handoff-info"])).out);
    expect(info.formats.shift()).toBe(JSON.parse(original).transfer.format);
    const dir = join(c.root, "releases/1.0.0"),
      checked = join(c.home, "checked"),
      started = join(c.home, "started"),
      wrapper = `#!/bin/sh
case "$1" in
  __handoff-info) echo '${JSON.stringify(info)}' ;;
  __update-check)
    if [ "$2" = ${quote(c.socket)} ]; then cp "$3" ${quote(checked)}; else cp "$3" ${quote(checked + ".second")}; fi
    echo '{"ok":true}' ;;
  __update-start)
    cp ${quote(path)} ${quote(started)}
    cp ${quote(sibling)} ${quote(started + ".second")}
    exit 1 ;;
  *) exit 1 ;;
esac
`;
    const target = join(dir, "corgi");
    await rm(target, { force: true });
    await writeFile(target, wrapper, { mode: 0o755 });
    const manifest = JSON.parse(c.manifests.get("1.0.0")!),
      payload = JSON.parse(manifest.payload);
    payload.targets[updates.platform].sha256 = sha(Buffer.from(wrapper));
    payload.targets[updates.platform].size = Buffer.byteLength(wrapper);
    manifest.payload = JSON.stringify(payload);
    manifest.signature = sign(null, Buffer.from(manifest.payload), keys.privateKey).toString("hex");
    await writeFile(join(dir, "manifest.json"), JSON.stringify(manifest));
    const result = await c.cli(["update", "rollback"], false);
    expect(result.code).not.toBe(0);
    expect(result.err).toContain("UpdateSubprocessFailed");
    for (const suffix of ["", ".second"]) {
      const staged = await readFile(checked + suffix, "utf8");
      expect(JSON.parse(staged).transfer.format).toBe(info.formats[0]);
      expect(await readFile(started + suffix, "utf8")).toBe(staged);
    }
    expect(await readFile(sibling, "utf8")).toBe(second);
    expect(await readFile(path, "utf8")).toBe(original);
    expect(await readFile(join(c.root, "current"), "utf8")).toBe("1.0.1");
  },
  { skip: !!process.env.CORGI_OLD_EXE },
);

updateTest(
  "an update an older updater left unfinished says so until `corgi update` finishes it",
  async c => {
    const pid = await c.interruptedUpdate();
    const stuck = await c.cli(["start"], false);
    expect(stuck.code).not.toBe(0);
    expect(stuck.err).toContain("still finishing an update");
    // A command an agent runs in a pane goes on meanwhile.
    expect((await c.exec([c.bin, "workspace", "list"], { ...c.env, CORGI_PANE: "1" })).code).toBe(0);
    await c.cli(["update"]);
    expect(await readFile(join(c.root, "current"), "utf8")).toBe("1.0.1");
    await waitFor(() => c.settled());
    expect((await c.rpc({ op: "hello" })).server_pid).toBe(pid);
  },
  { skip: !process.env.CORGI_OLD_EXE, timeout: 45_000 },
);

updateTest(
  "with automatic updates on, the next start finishes an update an older updater left",
  async c => {
    const pid = await c.interruptedUpdate();
    // Not `auto on`: an older release's starts its update worker, which may hold the activation lock.
    await rm(join(c.root, "auto-off"));
    await c.cli(["start"]);
    expect(await readFile(join(c.root, "current"), "utf8")).toBe("1.0.1");
    await waitFor(() => c.settled());
    expect((await c.rpc({ op: "hello" })).server_pid).toBe(pid);
  },
  { skip: !process.env.CORGI_OLD_EXE },
);

updateTest(
  "a reload an older updater asks for that fails leaves the update to finish",
  async c => {
    const pid = await c.interruptedUpdate();
    const lock = openSync(join(c.root, "activation.lock"), "a", 0o600);
    try {
      expect(flock(lock)).toBe(true);
      expect((await c.cli(["reload", "/bin/false"], false)).code).not.toBe(0);
    } finally {
      closeSync(lock);
    }
    expect((await c.rpc({ op: "hello" })).server_pid).toBe(pid);
    await c.cli(["update"]);
    expect(await readFile(join(c.root, "current"), "utf8")).toBe("1.0.1");
    await waitFor(() => c.settled());
  },
  { skip: !process.env.CORGI_OLD_EXE, timeout: 45_000 },
);

updateTest(
  "an older build's `corgi reload` into a release has no update to finish",
  async c => {
    await c.cli(["start"]);
    await c.cli(["update", "--download-only"]);
    const release = join(c.root, "releases/1.0.1/corgi");
    await c.cli(["reload", release]);
    const hello = JSON.parse((await c.exec([release, "rpc", JSON.stringify(versioned({ op: "hello" }))])).out);
    expect(hello.release_version).toBe("1.0.1");
    // `current` still runs 1.0.0, which no longer reaches it.
    await c.exec([release, "shutdown"]);
  },
  { skip: !process.env.CORGI_OLD_EXE },
);

updateTest(
  "an older updater that reloads an unfinished update into a newer release finishes there",
  async c => {
    const pid = await c.interruptedUpdate();
    c.latest = "1.0.2";
    await c.cli(["update"]);
    expect(await readFile(join(c.root, "current"), "utf8")).toBe("1.0.2");
    await waitFor(() => c.settled());
    const hello = await c.rpc({ op: "hello" });
    expect(hello.release_version).toBe("1.0.2");
    expect(hello.server_pid).not.toBe(pid);
  },
  { skip: !process.env.CORGI_OLD_EXE, timeout: 45_000 },
);

updateTest(
  "an unfinished update stops waiting once another runtime moves the install on",
  async c => {
    const pid = await c.interruptedUpdate();
    c.latest = "1.0.2";
    await c.cli(["update", "--download-only"]);
    // Another runtime's updater made 1.0.2 current.
    await writeFile(join(c.root, "current"), "1.0.2");
    await waitFor(() => c.settled());
    expect((await c.rpc({ op: "hello" })).server_pid).toBe(pid);
  },
  { skip: !process.env.CORGI_OLD_EXE },
);

updateTest("a newer download replaces the update waiting before it", async c => {
  await c.cli(["update", "--download-only"]);
  c.latest = "1.0.2";
  await c.cli(["update", "--download-only"]);
  expect(await readFile(join(c.root, "staged"), "utf8")).toBe("1.0.2");
  expect((await readdir(join(c.root, "releases"))).sort()).toEqual(["1.0.0", "1.0.2"]);
  // A stale feed doesn't take it back.
  c.latest = "1.0.1";
  await c.cli(["update", "--download-only"]);
  expect(await readFile(join(c.root, "staged"), "utf8")).toBe("1.0.2");
  expect((await readdir(join(c.root, "releases"))).sort()).toEqual(["1.0.0", "1.0.2"]);
});

// CORGI_OLD_EXE makes 1.0.0 a release without channels.
updateTest(
  "an installation follows the channel it chooses, and leaves one without going back",
  async c => {
    const staged = () => readFile(join(c.root, "staged"), "utf8"),
      channel = () => readFile(join(c.root, "channel"), "utf8").catch(() => "stable");
    let downloads = 0;
    c.beforeDownload = async () => void downloads++;
    c.latest = "1.0.2";
    await c.cli(["update", "--download-only"]);
    // A channel without a release yet changes nothing.
    expect((await c.cli(["update", "--channel", "test", "--download-only"], false)).code).not.toBe(0);
    expect(await channel()).toBe("stable");
    expect(await staged()).toBe("1.0.2");
    // A check only looks, whatever stable has waiting.
    c.latestTest = "1.0.1";
    expect((await c.cli(["update", "--channel", "test", "--check"])).err).toContain(
      "Corgi 1.0.1 is available on test.",
    );
    expect(await channel()).toBe("stable");
    // A release both channels have stays downloaded.
    c.latestTest = "1.0.2";
    downloads = 0;
    await c.cli(["update", "--channel", "test", "--download-only"]);
    expect(await channel()).toBe("test");
    expect(await staged()).toBe("1.0.2");
    expect(downloads).toBe(0);
    c.latestTest = "1.0.3";
    await c.cli(["update", "--download-only"]);
    expect(await staged()).toBe("1.0.3");
    expect((await c.cli(["update", "status"])).err).toContain("Channel: test");
    // The test release waiting to apply goes with the channel.
    c.latest = "1.0.1";
    await c.cli(["update", "--channel", "stable", "--download-only"]);
    expect(await Bun.file(join(c.root, "channel")).exists()).toBe(false);
    expect(await staged()).toBe("1.0.1");
    expect((await readdir(join(c.root, "releases"))).sort()).toEqual(["1.0.0", "1.0.1"]);
    await c.cli(["update", "--channel", "test"]);
    expect(await readFile(join(c.root, "current"), "utf8")).toBe("1.0.3");
    // Stable doesn't take the installation back to an older release.
    expect((await c.cli(["update", "--channel", "stable", "--check"])).out).toContain(
      "Corgi 1.0.3 is newer than 1.0.1, the latest on stable.",
    );
    expect(await channel()).toBe("test");
    expect((await c.cli(["update", "--channel", "stable", "--download-only"])).out).toContain(
      "Corgi 1.0.3 is newer than 1.0.1, the latest on stable; it stays until stable passes it.",
    );
    expect(await channel()).toBe("stable");
    expect(await readFile(join(c.root, "current"), "utf8")).toBe("1.0.3");
    // Choosing stable clears a channel only a newer release knows.
    await writeFile(join(c.root, "channel"), "nightly");
    await c.cli(["update", "--channel", "stable", "--download-only"]);
    expect(await Bun.file(join(c.root, "channel")).exists()).toBe(false);
    expect((await c.cli(["update", "--channel", "beta"], false)).err).toContain("corgi update --channel stable|test");
  },
  { skip: !!process.env.CORGI_OLD_EXE },
);

updateTest("an installer staging a newer release during a download keeps its update", async c => {
  c.latest = "1.0.2";
  c.beforeDownload = async () => {
    const manifest = join(c.home, "newer-manifest.json");
    await writeFile(manifest, c.manifests.get("1.0.3")!);
    await c.exec([fixture("1.0.3"), "__install", c.root, manifest]);
  };
  await c.cli(["update", "--download-only"]);
  expect(await readFile(join(c.root, "staged"), "utf8")).toBe("1.0.3");
  expect((await readdir(join(c.root, "releases"))).sort()).toEqual(["1.0.0", "1.0.3"]);
});

updateTest("a newer activation can supersede a download without deleting files it is writing", async c => {
  c.latest = "1.0.2";
  c.beforeDownload = async () => {
    expect(await readdir(join(c.root, "releases"))).not.toContain("1.0.2");
    const manifest = join(c.home, "newer-manifest.json");
    await writeFile(manifest, c.manifests.get("1.0.3")!);
    await c.exec([fixture("1.0.3"), "__install", c.root, manifest]);
    await rm(join(c.root, "auto-off"));
    await c.cli(["start"]);
    await c.cli(["update", "auto", "off"]);
  };
  await c.cli(["update", "--download-only"]);
  expect(await readFile(join(c.root, "current"), "utf8")).toBe("1.0.3");
  expect((await readdir(join(c.root, "releases"))).sort()).toEqual(["1.0.0", "1.0.3"]);
  expect(await Bun.file(join(c.root, "staged")).exists()).toBe(false);
});

updateTest("runtime registration and release cleanup share a guard", async c => {
  const manifest = join(c.home, "newer-manifest.json");
  await writeFile(manifest, c.manifests.get("1.0.2")!);
  await c.exec([fixture("1.0.2"), "__install", c.root, manifest]);
  await writeFile(join(c.root, "current"), "1.0.2");
  const exe = join(c.root, "releases/1.0.0/corgi"),
    guard = openSync(join(c.root, "releases.lock"), "a"),
    source = `
      import * as updates from ${JSON.stringify(join(import.meta.dir, "../src/updates.ts"))};
      const pending = updates.hold(${JSON.stringify(exe)});
      console.log("registering");
      await pending;
      console.log("held");
      await Bun.stdin.text();
    `;
  expect(flock(guard)).toBe(true);
  const runtime = Bun.spawn([process.execPath, "-e", source], {
      env: c.env,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    }),
    lines = new Lines(),
    output = (async () => {
      for await (const chunk of runtime.stdout) lines.feed(Buffer.from(chunk).toString());
      lines.end();
    })();
  try {
    expect(await lines.next()).toBe("registering");
    expect((await readdir(dirname(exe))).filter(name => name.startsWith("runtime-"))).toEqual([]);
    flock(guard, false);
    expect(await lines.next()).toBe("held");
    updates.prune(c.root);
    expect(await Bun.file(exe).exists()).toBe(true);
  } finally {
    closeSync(guard);
    runtime.stdin.end();
    await deadline(runtime.exited, 5000);
    await output;
  }
  updates.prune(c.root);
  expect(await Bun.file(exe).exists()).toBe(false);
  const missing = await c.exec([process.execPath, "-e", source], c.env, false);
  expect(missing.code).not.toBe(0);
  expect(missing.err).toContain("MissingInstalledVersion");
});

updateTest("pane commands use their socket's release through the stable launcher", async c => {
  await c.cli(["update", "--download-only"]);
  await writeFile(join(c.root, "current"), "1.0.1");
  const target = join(c.root, "releases/1.0.0/corgi"),
    asked: unknown[] = [],
    daemon = createServer(peer => {
      let input = "";
      peer.on("data", chunk => {
        input += chunk;
        const head = input.indexOf("\r\n\r\n"),
          length = Number(/content-length: (\d+)/i.exec(input)?.[1]);
        if (head < 0 || input.length < head + 4 + length) return;
        asked.push(JSON.parse(input.slice(head + 4)));
        // A retained runtime can speak an older protocol and reply without request ids.
        const reply = JSON.stringify({ type: "hello", protocol: 3, executable: target });
        peer.end(`HTTP/1.1 200 OK\r\nContent-Length: ${text.byteLength(reply)}\r\nConnection: close\r\n\r\n${reply}`);
      });
    });
  await mkdir(dirname(c.socket), { recursive: true });
  await new Promise<void>(resolve => daemon.listen(c.socket, resolve));
  // Unlink the template binary before replacing it with a shell stub.
  await rm(target, { force: true });
  await writeFile(target, `#!/bin/sh\nprintf '%s\\n' "$CORGI_APP_EXE" "$@"\n`, { mode: 0o700 });
  try {
    const launcher = join(c.root, "bin/corgi");
    current_release.path(target);
    const paneEnv = { ...c.env, CORGI_PANE: "1" };
    for (const args of [["list"], ["--no-agent", "list"], ["pane", "read", "--contains", "a b"]]) {
      const result = await c.exec([launcher, ...args], paneEnv);
      expect(result.out).toBe([target, ...args, ""].join("\n"));
    }
    expect(asked).toEqual([versioned({ op: "hello" }), versioned({ op: "hello" }), versioned({ op: "hello" })]);
  } finally {
    await new Promise<void>(resolve => daemon.close(() => resolve()));
  }
});

updateTest("reload from a pane uses the selected executable as its default target", async c => {
  await c.cli(["start"]);
  await c.cli(["update", "--download-only"]);
  const target = join(c.root, "releases/1.0.1/corgi");
  await c.exec([target, "reload"], { ...c.env, CORGI_PANE: "1" });
  // `current` still names the older release, whose CLI may not reach a newer daemon; ask the target's.
  const hello = JSON.parse((await c.exec([target, "rpc", JSON.stringify(versioned({ op: "hello" }))])).out);
  expect(hello.executable).toBe(await realpath(target));
  await c.stopDaemon();
});

updateTest("background download stages without activating, next start works offline", async c => {
  // The runtime's next check, not an hour away, sees automatic updates on.
  c.env.CORGI_TEST_UPDATE_CHECK_MS = "200";
  await c.cli(["start"]);
  const old = await c.rpc({ op: "hello" });
  await c.cli(["update", "auto", "on"]);
  await waitFor(
    async () =>
      (await Bun.file(join(c.root, "staged"))
        .text()
        .catch(() => "")) === "1.0.1",
  );
  expect(await readFile(join(c.root, "current"), "utf8")).toBe("1.0.0");
  expect((await c.rpc({ op: "hello" })).server_pid).toBe(old.server_pid);
  c.unavailable = true;
  await c.cli(["start"]);
  expect(await readFile(join(c.root, "current"), "utf8")).toBe("1.0.1");
});

updateTest("installing over an older release stages it for the next start", async c => {
  const manifest = join(c.home, "manifest.json");
  await writeFile(manifest, c.manifests.get("1.0.1")!);
  await c.exec([fixture("1.0.1"), "__install", c.root, manifest]);
  expect(await readFile(join(c.root, "staged"), "utf8")).toBe("1.0.1");
  expect(await readFile(join(c.root, "current"), "utf8")).toBe("1.0.0");
  await writeFile(manifest, c.manifests.get("1.0.0")!);
  expect((await c.exec([fixture("1.0.0"), "__install", c.root, manifest], c.env, false)).err).toContain(
    "AlreadyInstalled",
  );
  await c.cli(["update", "auto", "on"]);
  c.unavailable = true;
  await c.cli(["start"]);
  expect(await readFile(join(c.root, "current"), "utf8")).toBe("1.0.1");
});

updateTest("signature and checksum failures leave installation and runtime untouched", async c => {
  await c.cli(["start"]);
  const before = await c.rpc({ op: "hello" });
  c.invalid = true;
  expect((await c.cli(["update"], false)).code).not.toBe(0);
  c.invalid = false;
  c.corrupt = true;
  expect((await c.cli(["update"], false)).code).not.toBe(0);
  expect(await readFile(join(c.root, "current"), "utf8")).toBe("1.0.0");
  expect((await c.rpc({ op: "hello" })).server_pid).toBe(before.server_pid);
  expect(await Bun.file(join(c.root, "staged")).exists()).toBe(false);
  expect(await Bun.file(join(c.root, "download.tmp")).exists()).toBe(false);
});

updateTest("a runtime keeps looking for newer releases, also after an update", async c => {
  const staged = () =>
    Bun.file(join(c.root, "staged"))
      .text()
      .catch(() => "");
  c.env.CORGI_TEST_UPDATE_CHECK_MS = "200";
  await rm(join(c.root, "auto-off"));
  await c.cli(["start"]);
  await waitFor(async () => (await staged()) === "1.0.1");
  // With CORGI_OLD_EXE, an older release hands over to this one.
  await c.cli(["update"]);
  expect(await readFile(join(c.root, "current"), "utf8")).toBe("1.0.1");
  c.latest = "1.0.2";
  await waitFor(async () => (await staged()) === "1.0.2");
  expect(await readFile(join(c.root, "current"), "utf8")).toBe("1.0.1");
  // A check names the release, OS and CPU, and no terminal without viewers;
  // a download names only the release.
  const from = c.agents.filter(a => a.agent.startsWith("corgi/1.0.1"));
  expect(from.find(a => a.path.startsWith("/channels/"))?.agent).toMatch(
    /^corgi\/1\.0\.1 \((macos \d+|linux[^;]*); (aarch64|x86_64); -\)$/,
  );
  expect(from.find(a => a.path.endsWith("/corgi"))?.agent).toBe("corgi/1.0.1");
  // A viewer's terminal stays named in the daemon's checks after it leaves.
  await c.rpc({ op: "viewer.terminal", terminal: { source: "viewer", name: "kitty(0.36.4)", env: {} } });
  await waitFor(async () =>
    c.agents.some(
      a => a.path.startsWith("/channels/") && a.agent.startsWith("corgi/1.0.1 ") && a.agent.endsWith("; kitty 0.36.4)"),
    ),
  );
});

// CORGI_OLD_EXE makes 1.0.0, whose update worker downloads instead, the older release.
updateTest(
  "a runtime that stops mid-download gives it up",
  async c => {
    let release = () => {};
    const held = new Promise<void>(resolve => (release = resolve));
    let asked = false;
    c.beforeDownload = async () => {
      asked = true;
      await held;
    };
    try {
      c.env.CORGI_TEST_UPDATE_CHECK_MS = "200";
      await rm(join(c.root, "auto-off"));
      await c.cli(["start"]);
      const pid = (await c.rpc({ op: "hello" })).server_pid;
      await waitFor(async () => asked);
      await c.cli(["shutdown"]);
      // It exits rather than wait out the download, keeping its locks and file.
      await waitFor(async () => {
        try {
          process.kill(pid, 0);
          return false;
        } catch {
          return true;
        }
      });
      const lock = openSync(join(c.root, "download.lock"), "a", 0o600);
      try {
        expect(flock(lock)).toBe(true);
      } finally {
        closeSync(lock);
      }
      expect(await Bun.file(join(c.root, "download.tmp")).exists()).toBe(false);
      expect(await Bun.file(join(c.root, "last-error")).exists()).toBe(false);
    } finally {
      release();
    }
  },
  { skip: !!process.env.CORGI_OLD_EXE },
);

updateTest("core handoff crosses legacy ABI changes; older daemons defer without restarting", async c => {
  await c.cli(["start"]);
  const before = await c.rpc({ op: "hello" });
  const session = await c.rpc({ op: "session.snapshot", protocol: before.protocol });
  await c.rpc({
    op: "session.command",
    protocol: before.protocol,
    command: { "pane.create": { workspace: session.workspaces[0].id, command: "exec /bin/sh" } },
  });
  const panes = (await c.rpc({ op: "session.snapshot", protocol: before.protocol })).panes;
  c.badAbi = true;
  const result = await c.cli(["update"], false);
  if (before.handoff === 1) {
    expect(result.code).toBe(0);
    const after = await c.rpc({ op: "session.snapshot" });
    expect(after.server_pid).not.toBe(before.server_pid);
    expect(after.panes[0].pid).toBe(panes[0].pid);
    expect(await readFile(join(c.root, "current"), "utf8")).toBe("1.0.1");
  } else {
    expect(result.code).not.toBe(0);
    expect(result.err).toContain("UpdateDeferred");
    expect((await c.rpc({ op: "hello" })).server_pid).toBe(before.server_pid);
    expect(await readFile(join(c.root, "current"), "utf8")).toBe("1.0.0");
  }
});

updateTest("help and ordinary RPC never check the network; auto off prevents activation", async c => {
  await c.cli(["update", "--download-only"]);
  c.requests = 0;
  await c.cli(["--help"]);
  await c.cli(["--version"]);
  await c.cli(["start"]);
  await c.cli(["rpc", JSON.stringify(versioned({ op: "hello" }))]);
  expect(c.requests).toBe(0);
  expect(await readFile(join(c.root, "current"), "utf8")).toBe("1.0.0");
});

updateTest("cold activation starts the staged runtime before changing the current pointer", async c => {
  await c.cli(["update", "--download-only"]);
  // Enabling automatic updates without a runtime does not require a network wait.
  await c.cli(["update", "auto", "on"]);
  c.unavailable = true;
  await c.cli(["start"]);
  expect(await readFile(join(c.root, "current"), "utf8")).toBe("1.0.1");
  expect((await c.rpc({ op: "hello" })).release_version).toBe("1.0.1");
});

updateTest(
  "legacy interactive Escape skips without stopping processes",
  async c => {
    await c.cli(["start"]);
    const before = await c.rpc({ op: "hello" });
    c.badAbi = true;
    await c.cli(["update", "--download-only"]);
    await c.cli(["update", "auto", "on"]);
    const terminal = await Pty.spawn([c.bin, "start"], { env: c.env });
    try {
      await terminal.waitFor("Enter / Esc", 10_000);
      terminal.write("\x1b");
      expect(await deadline(terminal.proc.exited, 3000, "Escape did not exit the update prompt")).toBe(0);
      expect(terminal.output).toContain("Restarting will stop ALL shells");
    } finally {
      await terminal.close();
    }
    expect((await c.rpc({ op: "hello" })).server_pid).toBe(before.server_pid);
    expect((await c.cli(["start"])).err).not.toContain("Enter / Esc");
    expect(await readFile(join(c.root, "current"), "utf8")).toBe("1.0.0");
  },
  { skip: !process.env.CORGI_OLD_EXE },
);

for (const stage of ["discovery", "handoff"] as const) {
  updateTest(
    `a failed core ${stage} is deferred until an explicit retry`,
    async c => {
      const discovery = stage === "discovery",
        perAttempt = discovery ? 1 : 2,
        failure = discovery ? "ReloadCandidateFailed" : "InvalidCheckpoint";
      await c.cli(["start"]);
      const before = await c.rpc({ op: "hello" });
      await c.cli(["update", "--download-only"]);
      const directory = join(c.root, "releases/1.0.1"),
        target = join(directory, "corgi"),
        attempts = join(c.home, "handoff-attempts"),
        wrapper = `#!/bin/sh
case "$1" in
  __update-check) printf '{"ok":true}\\n'; exit 0 ;;
  ${discovery ? "__handoff-info" : "__handoff"})
    printf 'attempt\\n' >> ${quote(attempts)}
    printf 'InvalidCheckpoint\\n' >&${discovery ? 2 : 4}
    exit 1 ;;
  *) exec ${quote(EXE)} "$@" ;;
esac
`;
      await writeFile(target, wrapper, { mode: 0o755 });
      const manifest = JSON.parse(c.manifests.get("1.0.1")!),
        payload = JSON.parse(manifest.payload);
      if (discovery) payload.update_abi = "different-abi";
      payload.targets[updates.platform].sha256 = sha(Buffer.from(wrapper));
      payload.targets[updates.platform].size = Buffer.byteLength(wrapper);
      manifest.payload = JSON.stringify(payload);
      manifest.signature = sign(null, Buffer.from(manifest.payload), keys.privateKey).toString("hex");
      await writeFile(join(directory, "manifest.json"), JSON.stringify(manifest));
      c.unavailable = true;
      await c.cli(["update", "auto", "on"]);
      await c.cli(["start"]);
      const first = await readFile(attempts, "utf8");
      expect(first.trim().split("\n")).toHaveLength(perAttempt);
      expect((await c.rpc({ op: "hello" })).server_pid).toBe(before.server_pid);
      await c.cli(["start"]);
      expect(await readFile(attempts, "utf8")).toBe(first);
      expect(await readFile(join(c.root, "current"), "utf8")).toBe("1.0.0");
      c.unavailable = false;
      const retry = await c.cli(["update"], false);
      expect(retry.code).not.toBe(0);
      expect(retry.err).toContain(failure);
      const retried = await readFile(attempts, "utf8");
      expect(retried.trim().split("\n")).toHaveLength(2 * perAttempt);
      await c.cli(["start"]);
      expect(await readFile(attempts, "utf8")).toBe(retried);
      expect((await c.rpc({ op: "hello" })).server_pid).toBe(before.server_pid);
    },
    { skip: !!process.env.CORGI_OLD_EXE },
  );
}

updateTest(
  "a release that can't load the saved state is held back for an hour",
  async c => {
    await c.cli(["start"]);
    await c.cli(["shutdown"]);
    const saved = join(c.home, "state/corgi/recovery", `runtime-${Bun.hash.wyhash(c.socket, 0n).toString(16)}.json`),
      state = JSON.parse(await readFile(saved, "utf8"));
    state.next_workspace = 1;
    state.transfer.core.next_workspace = 1;
    await writeFile(saved, JSON.stringify(state));
    await c.cli(["update", "--download-only"]);
    const result = await c.cli(["update"], false);
    expect(result.code).not.toBe(0);
    expect(result.err).toContain("UpdateCheckFailed");
    expect(await readFile(join(c.root, "current"), "utf8")).toBe("1.0.0");
    const failed = JSON.parse(await readFile(join(c.root, "check-failed"), "utf8"));
    expect(failed.version).toBe("1.0.1");
    // Within the hour a start doesn't try it again.
    await c.cli(["update", "auto", "on"]);
    c.unavailable = true;
    await c.cli(["start"], false);
    expect(await readFile(join(c.root, "current"), "utf8")).toBe("1.0.0");
    expect(JSON.parse(await readFile(join(c.root, "check-failed"), "utf8")).at).toBe(failed.at);
  },
  { skip: !!process.env.CORGI_OLD_EXE },
);

updateTest(
  "deleting the installation sends the corgi off in viewers and stops the runtime",
  async c => {
    const terminal = await Pty.spawn([c.bin], { env: c.env });
    try {
      await terminal.waitFor("\x1b[?1049h", 15_000);
      await waitFor(async () => (await c.rpc({ op: "hello" }).catch(() => ({}))).server_pid > 0);
      // The notice goes to viewers already attached.
      await waitFor(async () => ((await c.rpc({ op: "viewer.list" }).catch(() => ({}))).viewers ?? []).length > 0);
      await rm(c.root, { recursive: true, force: true });
      await terminal.waitFor("Corgi was uninstalled.", 10_000);
      expect(await deadline(terminal.proc.exited, 10_000, "the viewer kept running")).toBe(0);
    } finally {
      await terminal.close();
    }
    const hello = await c.exec([fixture("1.0.1"), "rpc", JSON.stringify(versioned({ op: "hello" }))], c.env, false);
    expect(hello.code).not.toBe(0);
    // Saved sessions stay, as an uninstall keeps them.
    expect(
      await Bun.file(
        join(c.home, "state/corgi/recovery", `runtime-${Bun.hash.wyhash(c.socket, 0n).toString(16)}.json`),
      ).exists(),
    ).toBe(true);
  },
  { timeout: 40_000 },
);

updateTest(
  "removing the Omarchy plugin that installed Corgi uninstalls it, viewers and all",
  async c => {
    const plugin = join(c.home, "plugins", "corgi.computer"),
      script = join(plugin, "install.sh"),
      alias = join(c.home, "install-alias"),
      other = join(c.home, ".local/share/corgi"),
      otherBin = join(c.home, ".local/bin/corgi"),
      otherLauncher = `#!/bin/sh\nroot='${other}'\nexec "$root/releases/$v/corgi" "$@"\n`;
    await mkdir(plugin, { recursive: true });
    await writeFile(join(plugin, "manifest.json"), "{}");
    await mkdir(other, { recursive: true });
    await mkdir(dirname(otherBin), { recursive: true });
    await writeFile(join(other, "current"), "another-install");
    await writeFile(otherBin, otherLauncher);
    const body = installer(c.url, "1.0.0", {
      "macos-aarch64": { sha256: "", size: 1 },
      "linux-x86_64": { sha256: "", size: 1 },
      "linux-aarch64": { sha256: "", size: 1 },
    });
    await writeFile(script, body);
    // The executable resolves the alias, as macOS resolves /tmp to /private/tmp.
    await symlink(c.root, alias, "dir");
    // Only the install sees these overrides; the daemon starts without them.
    await c.exec(["/bin/sh", "-c", body.replace(/\nmain "\$@"\n$/, "\nwrite_launcher\nremember_plugin\n"), script], {
      ...c.env,
      CORGI_INSTALL_ROOT: alias,
      CORGI_INSTALL_BIN: c.bin,
      CORGI_INSTALL_PLUGIN: plugin,
    });
    expect((await c.cli(["update", "status"])).err).toContain(`Installed by the Omarchy plugin in ${plugin}`);
    const terminal = await Pty.spawn([c.bin], { env: c.env });
    try {
      await terminal.waitFor("\x1b[?1049h", 15_000);
      await waitFor(async () => ((await c.rpc({ op: "viewer.list" }).catch(() => ({}))).viewers ?? []).length > 0);
      // `omarchy plugin remove`.
      await rm(plugin, { recursive: true, force: true });
      await terminal.waitFor("Corgi was uninstalled.", 10_000);
      expect(await deadline(terminal.proc.exited, 10_000, "the viewer kept running")).toBe(0);
    } finally {
      await terminal.close();
    }
    // The saved installer removes its original paths, leaving the default install alone.
    await waitFor(async () => !(await Bun.file(join(c.root, "current")).exists()));
    expect(await Bun.file(c.bin).exists()).toBe(false);
    expect(await readFile(join(other, "current"), "utf8")).toBe("another-install");
    expect(await readFile(otherBin, "utf8")).toBe(otherLauncher);
    const hello = await c.exec([fixture("1.0.1"), "rpc", JSON.stringify(versioned({ op: "hello" }))], c.env, false);
    expect(hello.code).not.toBe(0);
  },
  { timeout: 40_000 },
);

updateTest(
  "a plugin removed while Corgi wasn't running leaves Corgi installed",
  async c => {
    await writeFile(join(c.root, "plugin"), join(c.home, "plugins", "corgi.computer") + "\n");
    await c.cli(["start"]);
    await waitFor(async () => !(await Bun.file(join(c.root, "plugin")).exists()));
    expect((await c.rpc({ op: "hello" })).server_pid).toBeGreaterThan(0);
    expect(await Bun.file(join(c.root, "current")).exists()).toBe(true);
  },
  { timeout: 40_000 },
);

updateTest("two simultaneous starts activate once; a second runtime catches up later", async c => {
  await c.cli(["start"]);
  const secondSocket = join(c.home, "second/control.sock"),
    secondEnv = { ...c.env, CORGI_SOCKET: secondSocket };
  await c.exec([c.bin, "start"], secondEnv);
  try {
    await c.cli(["update", "--download-only"]);
    await c.cli(["update", "auto", "on"]);
    await Promise.all([c.cli(["start"]), c.cli(["start"])]);
    expect(await readFile(join(c.root, "current"), "utf8")).toBe("1.0.1");
    // The staged marker was consumed, but current still tells the older runtime
    // what it should adopt on its own next launch.
    await c.exec([c.bin, "start"], secondEnv);
    const info = await c.rpc({ op: "hello" }, secondSocket);
    expect(info.release_version).toBe("1.0.1");
  } finally {
    await c.stopDaemon(secondSocket);
  }
});

updateTest(
  "updates remove releases two behind, except one another runtime runs",
  async c => {
    const secondSocket = join(c.home, "second/control.sock"),
      secondEnv = { ...c.env, CORGI_SOCKET: secondSocket },
      installed = async () => (await readdir(join(c.root, "releases"))).sort(),
      hello = (e: Record<string, string>) => c.rpc({ op: "hello" }, e.CORGI_SOCKET);
    // Waits for the runtime it replaced to exit, letting go of its release.
    async function update(e: Record<string, string>, ...args: string[]) {
      const old = (await hello(e)).server_pid;
      await c.exec([c.bin, "update", ...args], e);
      await waitFor(async () => !running(old));
    }
    await c.cli(["start"]);
    await c.exec([c.bin, "start"], secondEnv);
    try {
      await update(c.env);
      await update(secondEnv);
      const session = await c.rpc({ op: "session.snapshot" });
      await c.rpc({
        op: "session.command",
        command: { "pane.create": { workspace: session.workspaces[0].id, cwd: c.home, command: "exec /bin/sh" } },
      });
      const pane = (await c.rpc({ op: "session.snapshot" })).panes[0].id;
      c.latest = "1.0.2";
      await update(c.env);
      expect(await installed()).toEqual(["1.0.1", "1.0.2"]);
      c.latest = "1.0.3";
      await update(c.env);
      expect(await installed()).toEqual(["1.0.1", "1.0.2", "1.0.3"]);
      const second = (await hello(secondEnv)).server_pid;
      await c.stopDaemon(secondSocket);
      await waitFor(async () => !running(second));
      await update(c.env, "rollback");
      expect(await installed()).toEqual(["1.0.2", "1.0.3"]);
      // The pane opened under 1.0.1 still finds the CLI. Corgi resolves its
      // own path, and macOS's /tmp is a link to /private/tmp.
      const launcher = join(await realpath(c.root), "bin/corgi");
      await c.rpc({
        op: "session.command",
        command: {
          "pane.input": {
            target: pane,
            data: `corgi --version >/dev/null && printf 'CLI_%s\\n' "$(command -v corgi)"\r`,
          },
        },
      });
      await waitFor(async () =>
        (
          await c.rpc({ op: "session.command", command: { "pane.read": { target: pane, view: "screen" } } })
        ).result.text.includes(`CLI_${launcher}`),
      );
    } finally {
      await c.stopDaemon(secondSocket);
    }
  },
  { timeout: 120_000 },
);

// Setup installs this build over release 1.0.0, which must speak its protocol.
updateTest(
  "machine setup activates the canonical installation and preserves live shells",
  async c => {
    await c.cli(["start"]);
    const session = await c.rpc({ op: "session.snapshot" });
    await c.rpc({
      op: "session.command",
      command: { "pane.create": { workspace: session.workspaces[0].id, cwd: c.home, command: "exec /bin/sh" } },
    });
    const before = await c.rpc({ op: "session.snapshot" });
    const old = join(c.root, "releases/1.0.0/corgi");
    const expected = shas.get("1.0.0")!;
    const manifest = join(c.home, "incoming.json");
    await writeFile(manifest, c.manifests.get("1.0.1")!);
    const result = await c.exec([fixture("1.0.1"), "__machine-install", old, expected, manifest]);
    expect(JSON.parse(result.out).executable).toBe(await realpath(join(c.root, "releases/1.0.1/corgi")));
    expect(await readFile(join(c.root, "current"), "utf8")).toBe("1.0.1");
    expect(await readFile(join(c.root, "previous"), "utf8")).toBe("1.0.0");
    expect((await c.rpc({ op: "session.snapshot" })).panes[0].pid).toBe(before.panes[0].pid);
    expect((await c.rpc({ op: "hello" })).executable).toBe(await realpath(join(c.root, "releases/1.0.1/corgi")));
  },
  { skip: !!process.env.CORGI_OLD_EXE },
);

updateTest("machine setup refuses an installation changed since discovery", async c => {
  const old = join(c.root, "releases/1.0.0/corgi");
  const manifest = join(c.home, "incoming.json");
  await writeFile(manifest, c.manifests.get("1.0.1")!);
  const result = await c.exec([fixture("1.0.1"), "__machine-install", old, "0".repeat(64), manifest], c.env, false);
  expect(result.code).not.toBe(0);
  expect(result.err).toContain("InstallationChanged");
  expect((await readFile(join(c.root, "current"), "utf8")).trim()).toBe("1.0.0");
});

updateTest("machine setup bootstraps a single standalone command and refuses wrappers", async c => {
  const destination = join(c.home, "standalone/corgi");
  const result = await c.exec([EXE, "__machine-install", destination, "", ""]);
  expect(JSON.parse(result.out).executable).toBe(destination);
  expect(sha(await readFile(destination))).toBe(shas.get("1.0.1")!);
  await writeFile(destination, "#!/bin/sh\nexit 0\n");
  const refused = await c.exec(
    [EXE, "__machine-install", destination, sha(await readFile(destination)), ""],
    c.env,
    false,
  );
  expect(refused.err).toContain("CannotReplaceCorgiWrapper");
  expect(await readFile(destination, "utf8")).toBe("#!/bin/sh\nexit 0\n");
});

updateTest(
  "a release viewer moves its machine to its release with the copy the machine already downloaded",
  async c => {
    const pid = await c.shellPid();
    await c.cli(["update", "--download-only"]);
    expect(await readFile(join(c.root, "staged"), "utf8")).toBe("1.0.1");
    const served = c.downloads.length;
    const sync = await c.machineViewer("1.0.1");
    // The machine's `update auto off` only stops its own hourly updates.
    const events = await sync();
    expect(events.at(-1)).toEqual({ type: "ready" });
    expect(events.some(event => event.message === "Downloading")).toBe(false);
    expect(c.downloads.length).toBe(served);
    await c.runsRelease("1.0.1", pid);
    // Once it matches, the next connect leaves it be.
    expect((await sync()).at(-1)).toEqual({ type: "current" });
  },
  { skip: !!process.env.CORGI_OLD_EXE, timeout: 60_000 },
);

updateTest(
  "a runtime another one left behind catches up to the installed release",
  async c => {
    const pid = await c.shellPid();
    await c.cli(["update", "--download-only"]);
    // Another socket's runtime made 1.0.1 current; this one still runs 1.0.0.
    await writeFile(join(c.root, "previous"), "1.0.0");
    await writeFile(join(c.root, "current"), "1.0.1");
    await rm(join(c.root, "staged"));
    expect((await c.rpc({ op: "hello" })).release_version).toBe("1.0.0");
    const sync = await c.machineViewer("1.0.1");
    expect((await sync()).at(-1)).toEqual({ type: "ready" });
    await c.runsRelease("1.0.1", pid);
    expect((await sync()).at(-1)).toEqual({ type: "current" });
  },
  { skip: !!process.env.CORGI_OLD_EXE, timeout: 60_000 },
);

updateTest(
  "a machine follows its viewer's release up and down, downloading each once",
  async c => {
    const pid = await c.shellPid();
    const newer = await c.machineViewer("1.0.2");
    const events = await newer();
    expect(events.at(-1)).toEqual({ type: "ready" });
    expect(events.some(event => event.message === "Downloading")).toBe(true);
    expect(events.some(event => event.message?.startsWith("Downloading here"))).toBe(false);
    await c.runsRelease("1.0.2", pid);
    // Viewers this move leaves behind can say whose it was.
    expect((await c.rpc({ op: "hello" })).moved_by).toBe(hostname().split(".")[0]);
    expect((await (await c.machineViewer("1.0.1"))()).at(-1)).toEqual({ type: "ready" });
    await c.runsRelease("1.0.1", pid);
    // The machine kept the release it left.
    expect((await newer()).at(-1)).toEqual({ type: "ready" });
    await c.runsRelease("1.0.2", pid);
    expect(c.downloads).toEqual(["1.0.2", "1.0.1"]);
    // Each move cleans up after itself, though the machine's own updates are off.
    expect((await readdir(join(c.root, "releases"))).sort()).toEqual(["1.0.1", "1.0.2"]);
  },
  { skip: !!process.env.CORGI_OLD_EXE, timeout: 60_000 },
);

updateTest(
  "a release copy a full disk or a kill cut short doesn't hold that release back",
  async c => {
    const pid = await c.shellPid();
    const cut = async (v: string) => {
      const file = join(c.root, `releases/${v}/corgi`);
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      await writeFile(file, binaries.get(v)!.subarray(0, 1 << 20), { mode: 0o700 });
      // As a viewer's copy a kill cut short leaves it.
      await writeFile(file + ".partial", "partial");
      return async () => {
        expect(sha(await readFile(file))).toBe(shas.get(v)!);
        expect(await Bun.file(file + ".partial").exists()).toBe(false);
      };
    };
    // The machine's own updater replaces it with what it downloads.
    let whole = await cut("1.0.1");
    await c.cli(["update", "--download-only"]);
    expect(await readFile(join(c.root, "staged"), "utf8")).toBe("1.0.1");
    await whole();
    // And so does a viewer's move.
    whole = await cut("1.0.2");
    expect((await (await c.machineViewer("1.0.2"))()).at(-1)).toEqual({ type: "ready" });
    await c.runsRelease("1.0.2", pid);
    await whole();
  },
  { skip: !!process.env.CORGI_OLD_EXE, timeout: 60_000 },
);

updateTest(
  "a machine another viewer of the release moved first counts as moved, and keeps that viewer's name",
  async c => {
    const pid = await c.shellPid();
    const old = join(c.root, "releases/1.0.0/corgi"),
      basis = shas.get("1.0.0")!;
    // Both viewers found 1.0.0; the first one's move lands first.
    expect((await (await c.machineViewer("1.0.1"))()).at(-1)).toEqual({ type: "ready" });
    const { server_pid } = await c.rpc({ op: "hello" });
    const manifest = join(c.home, "incoming.json");
    await writeFile(manifest, c.manifests.get("1.0.1")!);
    const second = await c.exec([fixture("1.0.1"), "__machine-install", old, basis, manifest], {
      ...c.env,
      CORGI_MOVED_BY: "desk",
    });
    expect(JSON.parse(second.out).executable).toBe(await realpath(join(c.root, "releases/1.0.1/corgi")));
    await c.runsRelease("1.0.1", pid);
    const hello = await c.rpc({ op: "hello" });
    expect(hello.server_pid).toBe(server_pid);
    expect(hello.moved_by).toBe(hostname().split(".")[0]);
    expect(await readFile(join(c.root, "previous"), "utf8")).toBe("1.0.0");
  },
  { skip: !!process.env.CORGI_OLD_EXE, timeout: 60_000 },
);

updateTest(
  "a move that switched the daemon keeps its computer's name though saving the release failed",
  async c => {
    await c.shellPid();
    const old = join(c.root, "releases/1.0.0/corgi"),
      basis = shas.get("1.0.0")!;
    // Where `previous` goes can't be written.
    await mkdir(join(c.root, "previous"));
    const manifest = join(c.home, "incoming.json");
    await writeFile(manifest, c.manifests.get("1.0.1")!);
    const move = await c.exec(
      [fixture("1.0.1"), "__machine-install", old, basis, manifest],
      { ...c.env, CORGI_MOVED_BY: "desk" },
      false,
    );
    expect(move.code).not.toBe(0);
    const hello = await c.rpc({ op: "hello" });
    expect(hello.release_version).toBe("1.0.1");
    expect(hello.moved_by).toBe("desk");
    await rm(join(c.root, "previous"), { recursive: true });
  },
  { skip: !!process.env.CORGI_OLD_EXE, timeout: 60_000 },
);

updateTest(
  "a move waits out another install's handoff",
  async c => {
    const pid = await c.shellPid();
    const lock = openSync(join(c.root, "activation.lock"), "a", 0o600);
    let synced: { type: string }[] | null = null,
      failed: unknown = null;
    try {
      expect(flock(lock)).toBe(true);
      const sync = (await c.machineViewer("1.0.1"))().then(
        events => (synced = events),
        error => (failed = error),
      );
      // The move has its release and is installing it.
      await waitFor(async () => {
        const ps = await c.exec(["ps", "-A", "-o", "args="]);
        return ps.out.split("\n").some(line => line.includes("__machine-install-session") && line.includes(c.home));
      });
      // Longer than its checks take: it waits at the lock rather than give up.
      await Bun.sleep(3000);
      expect(failed).toBeNull();
      expect(synced).toBeNull();
      expect(await readFile(join(c.root, "current"), "utf8")).toBe("1.0.0");
      closeSync(lock);
      await sync;
    } finally {
      try {
        closeSync(lock);
      } catch {}
    }
    expect(synced!.at(-1)).toEqual({ type: "ready" });
    await c.runsRelease("1.0.1", pid);
  },
  { skip: !!process.env.CORGI_OLD_EXE, timeout: 60_000 },
);

updateTest(
  "a move removes what moves a reboot or a kill cut short left behind",
  async c => {
    await c.shellPid();
    const gone = Bun.spawn(["true"]);
    await gone.exited;
    const stage = (name: string) => join(c.home, `.corgi-setup.${name}`);
    // A move whose shell is gone, a stage untouched for two days, a move
    // still running and a stage of an older viewer's upload under way.
    const stale = [stage(`${gone.pid}.aaaaaaaa`), stage("bbbbbbbb")],
      kept = [stage(`${process.pid}.cccccccc`), stage("dddddddd")];
    for (const dir of [...stale, ...kept]) {
      await mkdir(join(dir, "releases"), { recursive: true });
      await writeFile(join(dir, "releases/corgi"), "partial");
    }
    const old = Date.now() / 1000 - 2 * 86_400;
    for (const path of ["releases/corgi", "releases", ""]) await utimes(join(stale[1], path), old, old);
    expect((await (await c.machineViewer("1.0.1"))()).at(-1)).toEqual({ type: "ready" });
    const left = (await readdir(c.home)).filter(name => name.startsWith(".corgi-setup."));
    expect(left.sort()).toEqual(kept.map(dir => basename(dir)).sort());
  },
  { skip: !!process.env.CORGI_OLD_EXE, timeout: 60_000 },
);
