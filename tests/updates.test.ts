// Copies of the test binary play four releases in isolated runtimes; no host
// installation is touched. A test build at releases/<v>/corgi is release <v>.
import { beforeAll, afterAll, beforeEach, afterEach, test, expect } from "bun:test";
import { generateKeyPairSync, sign, createHash } from "node:crypto";
import { mkdtemp, mkdir, writeFile, readFile, readdir, realpath, rm, stat, symlink, utimes } from "node:fs/promises";
import { closeSync, openSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { hostname, tmpdir } from "node:os";
import { createServer } from "node:net";
import { EXE, Lines, Pty, deadline, versioned, quote, waitUntil } from "./support";
import { running } from "./runtime";
import { channelKeys, installer, targets as releaseTargets } from "../scripts/publish.ts";
import { Scope } from "../scripts/process_scope";
import { flock } from "../src/native_bridge";
import * as current_release from "../src/current_release";
import * as preferences from "../src/preferences";
import * as text from "../src/text";
import * as updates from "../src/updates";
let base: string;
const keys = generateKeyPairSync("ed25519");
const publicKey = Buffer.from(keys.publicKey.export({ type: "spki", format: "der" }))
  .subarray(-32)
  .toString("hex");
let latest = "1.0.1",
  latestTest: string | null = null,
  invalid = false,
  corrupt = false,
  unavailable = false,
  badAbi = false;
let requests = 0;
/** The releases whose binaries were served. */
let downloads: string[] = [];
/** What each request's User-Agent said, by path. */
let agents: { path: string; agent: string }[] = [];
let beforeDownload: (() => Promise<void>) | null = null;
const binaries = new Map<string, Uint8Array>();
const manifests = new Map<string, string>();
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    requests++;
    if (unavailable) return new Response("unavailable", { status: 503 });
    const path = new URL(req.url).pathname;
    agents.push({ path, agent: req.headers.get("user-agent") ?? "" });
    // Both stable feeds, as CORGI_OLD_EXE may read either.
    const key = path.slice(1),
      offered = channelKeys("stable").includes(key) ? latest : channelKeys("test").includes(key) ? latestTest : null;
    if (offered) {
      const envelope = JSON.parse(manifests.get(offered)!);
      if (badAbi) {
        const payload = JSON.parse(envelope.payload);
        payload.update_abi = "incompatible";
        envelope.payload = JSON.stringify(payload);
        envelope.signature = sign(null, Buffer.from(envelope.payload), keys.privateKey).toString("hex");
      }
      if (invalid) envelope.signature = "00".repeat(64);
      return Response.json(envelope);
    }
    const v = path.split("/")[2];
    // A release's own manifest, which a plugin's pin names.
    if (path === `/releases/${v}/manifest.json` && manifests.has(v)) return new Response(manifests.get(v)!);
    if (path.endsWith("/corgi")) {
      downloads.push(v);
      await beforeDownload?.();
      const binary = binaries.get(v);
      return new Response(corrupt ? new Uint8Array([0, 1]) : binary && new Uint8Array(binary));
    }
    return new Response("missing", { status: 404 });
  },
});
const url = `http://127.0.0.1:${server.port}`;
const feedEnv = { CORGI_TEST_UPDATE_URL: url, CORGI_TEST_UPDATE_KEY: publicKey };
const fixture = (v: string) => join(base, "releases", v, "corgi");
let home: string, root: string, bin: string, env: Record<string, string>, socket: string;
let scope: Scope;
async function exec(argv: string[], extraEnv = env, ok = true) {
  const p = Bun.spawn(argv, { env: extraEnv, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  if (ok && code) throw new Error(`${argv.join(" ")}: ${code}\n${out}\n${err}`);
  return { out, err, code };
}
async function cli(args: string[], ok = true) {
  return exec([bin, ...args], env, ok);
}
async function rpc(value: { op: string; [field: string]: unknown }, runtime = env) {
  return JSON.parse((await exec([bin, "rpc", JSON.stringify(versioned(value))], runtime)).out);
}
const waitFor = (fn: () => Promise<boolean>) => waitUntil(fn, 15, "Timed out");
beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), "corgi-updates-"));
  const current = await readFile(EXE);
  for (const v of ["1.0.0", "1.0.1", "1.0.2", "1.0.3"]) {
    const binary = v === "1.0.0" && process.env.CORGI_OLD_EXE ? await readFile(process.env.CORGI_OLD_EXE) : current;
    await mkdir(dirname(fixture(v)), { recursive: true });
    await writeFile(fixture(v), binary, { mode: 0o755 });
    binaries.set(v, binary);
    const info = JSON.parse(
      (await exec([fixture(v), "__update-info"], { ...process.env, ...feedEnv } as Record<string, string>)).out,
    );
    if (info.version !== v || !info.test_mode)
      throw new Error(`${EXE} is not a -Dtest-build binary; set CORGI_TEST_BIN (see tests/README.md)`);
    const target = { url: `${url}/releases/${v}/corgi`, sha256: sha(binary), size: binary.length };
    const payload = JSON.stringify({
      schema_version: 1,
      commit: info.commit,
      version: v,
      update_abi: info.update_abi,
      targets: Object.fromEntries(releaseTargets.map(t => [t.name, target])),
    });
    manifests.set(
      v,
      JSON.stringify({ payload, signature: sign(null, Buffer.from(payload), keys.privateKey).toString("hex") }),
    );
  }
}, 30_000);
beforeEach(async () => {
  scope = await Scope.start();
  latest = "1.0.1";
  latestTest = null;
  invalid = corrupt = unavailable = badAbi = false;
  requests = 0;
  downloads = [];
  agents = [];
  beforeDownload = null;
  home = await mkdtemp("/tmp/cu-");
  root = join(home, "install");
  bin = join(home, "bin/corgi");
  socket = join(home, "runtime/control.sock");
  env = {
    ...scope.env,
    HOME: home,
    XDG_STATE_HOME: join(home, "state"),
    CODEX_HOME: join(home, ".codex"),
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
    CORGI_SOCKET: socket,
    SHELL: "/bin/sh",
    CORGI_PANE: "",
    ...feedEnv,
  } as Record<string, string>;
  delete env.CORGI_PANE;
  const manifest = join(home, "manifest.json");
  await writeFile(manifest, manifests.get("1.0.0")!);
  await exec([fixture("1.0.0"), "__install", root, manifest]);
  // The installer writes the launcher.
  const script = installer(url, "1.0.0", {
    "macos-aarch64": { sha256: "", size: 1 },
    "linux-x86_64": { sha256: "", size: 1 },
    "linux-aarch64": { sha256: "", size: 1 },
  });
  await exec(["/bin/sh", "-c", script.replace(/\nmain "\$@"\n$/, "\nwrite_launcher\n")], {
    ...env,
    CORGI_INSTALL_ROOT: root,
    CORGI_INSTALL_BIN: bin,
  });
  await cli(["update", "auto", "off"]);
}, 30_000);
afterEach(async () => {
  try {
    // A launcher whose installation a test deleted removes itself when run.
    for (const args of [["update", "auto", "off"], ["shutdown"]])
      if (await Bun.file(bin).exists()) await cli(args, false);
  } finally {
    await scope.assertClean();
  }
  await rm(home, { recursive: true, force: true });
}, 30_000);
afterAll(async () => {
  server.stop(true);
  await rm(base, { recursive: true, force: true });
});
test("explicit update preserves real pane PID and supports rollback", async () => {
  await cli(["start"]);
  const oldProtocol = (await rpc({ op: "hello", protocol: 1 })).protocol;
  const session = await rpc({ op: "session.snapshot", protocol: oldProtocol });
  await rpc({
    op: "session.command",
    protocol: oldProtocol,
    command: { "pane.create": { workspace: session.workspaces[0].id, cwd: home, command: "exec /bin/sh" } },
  });
  const before = await rpc({ op: "session.snapshot", protocol: oldProtocol });
  const pane = before.panes[0].id;
  await rpc({
    op: "session.command",
    protocol: oldProtocol,
    command: { "pane.input": { target: pane, data: "printf 'BEFORE_UPDATE\\n'\r" } },
  });
  await waitFor(async () =>
    (
      await rpc({
        op: "session.command",
        protocol: oldProtocol,
        command: { "pane.read": { target: pane, view: "screen" } },
      })
    ).result.text.includes("BEFORE_UPDATE"),
  );
  await cli(["update"]);
  const after = await rpc({ op: "session.snapshot" });
  expect(after.server_pid).not.toBe(before.server_pid);
  expect(after.panes[0].pid).toBe(before.panes[0].pid);
  await rpc({
    op: "session.command",
    command: { "pane.input": { target: pane, data: "printf 'AFTER_UPDATE\\n'\r" } },
  });
  await waitFor(async () =>
    (
      await rpc({ op: "session.command", command: { "pane.read": { target: pane, view: "screen" } } })
    ).result.text.includes("AFTER_UPDATE"),
  );
  expect(await readFile(join(root, "current"), "utf8")).toBe("1.0.1");
  await cli(["update", "rollback"]);
  expect(await readFile(join(root, "current"), "utf8")).toBe("1.0.0");
  expect(await readFile(join(root, "suppressed"), "utf8")).toBe("1.0.1");
  const rollbackProtocol = (await rpc({ op: "hello", protocol: 1 })).protocol;
  expect((await rpc({ op: "session.snapshot", protocol: rollbackProtocol })).panes[0].pid).toBe(before.panes[0].pid);
}, 30_000);
for (const stopped of [false, true])
  test(
    "rollback transfers the sidebar scope and order " + (stopped ? "with the daemon stopped" : "during live handoff"),
    async () => {
      await cli(["update"]);
      const where = preferences.paths(env);
      preferences.update(
        {
          sidebar_render: "dual_all",
          sidebar_sorts: { dual_all: "manual", dual_workspace: "manual" },
          sidebar_width: 42,
        },
        where,
      );
      const probe = JSON.parse((await exec([fixture("1.0.0"), "__handoff-info"])).out);
      const before = JSON.parse(await readFile(where.viewer, "utf8"));
      if (stopped) {
        const active = await rpc({ op: "hello" });
        await cli(["shutdown"]);
        await waitFor(async () => !running(active.server_pid));
      }
      await cli(["update", "rollback"]);
      const after = JSON.parse(await readFile(where.viewer, "utf8"));
      if (probe.viewer_formats?.includes(before.format)) {
        expect(after).toEqual(before);
        expect(preferences.read(where).sidebar_sorts).toEqual({ dual_all: "manual", dual_workspace: "manual" });
        return;
      }
      expect(after).toEqual({ format: "7f791e9ff70d", sidebar_width: 42, agents: "all", agent_sort: "manual" });
      expect(JSON.parse(await readFile(where.config, "utf8"))).toEqual({});
      await writeFile(where.viewer, JSON.stringify({ ...after, agents: "workspace", agent_sort: "activity" }));
      await cli(["update"]);
      preferences.migrate(where);
      expect(preferences.read(where).agentListMode()).toEqual({ render: "dual_workspace", sort: "activity" });
      expect(JSON.parse(await readFile(where.config, "utf8"))).toEqual({
        sidebar_render: "dual_workspace",
        sidebar_sorts: { dual_workspace: "activity" },
      });
    },
    60000,
  );
for (const stopped of [false, true])
  test(
    "a launcher account edit survives an upgrade " + (stopped ? "with a stopped daemon" : "during live handoff"),
    async () => {
      if (!stopped) await cli(["start"]);
      await cli(["update", "--download-only"]);
      const file = join(env.XDG_STATE_HOME, "corgi/accounts.json"),
        options = { flags: "--work", env: [["MODE", "work"]] };
      await mkdir(dirname(file), { recursive: true });
      await mkdir(join(home, "work"));
      const dir = await realpath(join(home, "work"));
      const legacy = {
        accounts: [{ provider: "claude", name: "work", dir, managed: false }],
        launch: [{ provider: "claude", account: dir, options }],
      };
      await writeFile(file, JSON.stringify(legacy));
      const target = join(root, "releases/1.0.1/corgi");
      // Pause after the incoming daemon answers but before the updater switches the launcher.
      const lock = openSync(join(root, "activation.lock"), "a", 0o600);
      try {
        expect(flock(lock)).toBe(true);
        if (stopped) await exec([target, "__update-start", "--http"]);
        else await cli(["reload", target]);
        expect(await readFile(join(root, "current"), "utf8")).toBe("1.0.0");
        expect(JSON.parse(await readFile(file, "utf8"))).toEqual(legacy);
        await cli(["account", "rename", "codex/default", "personal"]);
      } finally {
        closeSync(lock);
      }
      await cli(["update"]);
      await waitFor(async () => !!JSON.parse(await readFile(file, "utf8")).format);
      expect(JSON.parse(await readFile(file, "utf8")).accounts).toEqual({
        work: { provider: "claude", dir, ...options },
        "codex/default": { provider: "codex", dir: "", label: "personal" },
      });
    },
    30_000,
  );
test("a first account saved while the launcher is switching also migrates", async () => {
  await cli(["update", "--download-only"]);
  const target = join(root, "releases/1.0.1/corgi"),
    file = join(env.XDG_STATE_HOME, "corgi/accounts.json");
  await exec([target, "__update-start", "--http"]);
  expect((await exec([target, "account", "rename", "codex/default", "early"], env, false)).code).not.toBe(0);
  expect(await Bun.file(file).exists()).toBe(false);
  // What the previous CLI writes when rename creates the file.
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({ accounts: [], defaults: { codex: "personal" } }));
  await cli(["update"]);
  await waitFor(async () => !!JSON.parse(await readFile(file, "utf8")).format);
  expect(JSON.parse(await readFile(file, "utf8")).accounts["codex/default"].label).toBe("personal");
}, 30_000);
test("account migration waits for a command already running from the previous release", async () => {
  await cli(["update", "--download-only"]);
  const folder = join(env.XDG_STATE_HOME, "corgi", "accounts", "claude", "1"),
    file = join(env.XDG_STATE_HOME, "corgi", "accounts.json"),
    logout = join(home, "claude"),
    started = join(home, "started"),
    finish = join(home, "finish");
  await mkdir(folder, { recursive: true });
  const dir = await realpath(folder),
    work = await realpath(home),
    id = await stat(dir, { bigint: true }),
    created = `${id.dev}:${id.ino}:${id.birthtimeNs}`;
  const legacy = {
    accounts: [
      { provider: "claude", name: "slow", dir, managed: true, created },
      { provider: "claude", name: "work", dir: work, managed: false },
    ],
  };
  await writeFile(file, JSON.stringify(legacy));
  await writeFile(
    logout,
    `#!/bin/sh
[ "$1 $2" = "auth logout" ] || exit 0
touch ${quote(started)}
while [ ! -f ${quote(finish)} ]; do sleep 0.05; done
`,
    { mode: 0o755 },
  );
  const removing = exec([bin, "--machine", "local", "account", "remove", "slow"], { ...env, CORGI_CLAUDE_BIN: logout });
  try {
    await waitFor(() => Bun.file(started).exists());
    await cli(["update"]);
    expect((await rpc({ op: "account.refresh", input: null })).err).toBe("UpdateInProgress");
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual(legacy);
  } finally {
    await writeFile(finish, "go");
    await removing;
  }
  await waitFor(async () => !!JSON.parse(await readFile(file, "utf8")).format);
  expect(JSON.parse(await readFile(file, "utf8")).accounts).toEqual({ work: { provider: "claude", dir: work } });
}, 30_000);
test("offline refresh leaves a stopped rollback's account export alone", async () => {
  await cli(["update", "--download-only"]);
  await writeFile(join(root, "current"), "1.0.1");
  const file = join(env.XDG_STATE_HOME, "corgi/accounts.json"),
    legacy = JSON.stringify({ accounts: [], defaults: { codex: "personal" } });
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, legacy);
  const lock = openSync(join(root, "activation.lock"), "a", 0o600);
  try {
    expect(flock(lock)).toBe(true);
    expect((await cli(["account", "refresh"], false)).err).toContain("UpdateInProgress");
    expect(await readFile(file, "utf8")).toBe(legacy);
  } finally {
    closeSync(lock);
  }
}, 30_000);
test("rolling back with the daemon stopped keeps the inventory readable to the selected release", async () => {
  await cli(["update"]);
  const dir = join(home, "profile"),
    file = join(env.XDG_STATE_HOME, "corgi/accounts.json"),
    doc = { accounts: { work: { provider: "codex", dir, command: ["codex-work"] } } };
  await mkdir(dir);
  await rpc({ op: "account.refresh", input: JSON.stringify(doc) });
  const active = await rpc({ op: "hello" });
  await cli(["shutdown"]);
  await waitFor(async () => !running(active.server_pid));
  await cli(["update", "rollback"]);
  const probe = await exec([fixture("1.0.0"), "__handoff-info"], env, false);
  const keyed = !probe.code && JSON.parse(probe.out).account_formats;
  const restored = JSON.parse(await readFile(file, "utf8"));
  expect(restored.accounts).toEqual(keyed ? doc.accounts : [{ provider: "codex", dir, name: "work", managed: false }]);
}, 30_000);
for (const stopped of [false, true])
  test(
    "rollback keeps YOLO disabled after an edit on the older release " +
      (stopped ? "with a stopped daemon" : "during live handoff"),
    async () => {
      await cli(["update"]);
      const dir = join(home, "work");
      await mkdir(dir);
      const forgotten = join(home, "forgotten");
      await mkdir(forgotten);
      await writeFile(join(forgotten, "sentinel"), "unchanged");
      const account = { provider: "claude", account: await realpath(forgotten) };
      const restoredRow = "claude:" + account.account;
      const options = { flags: "--work", model: "example", env: [["MODE", "work"]] };
      await rpc({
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
        const workspace = (await rpc({ op: "session.snapshot" })).workspaces[0].id;
        return (await rpc({ op: "launcher.catalog", workspace, preview: false })).agents as {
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
        rpc({ op: "session.command", command: { "agent.yolo": { ...account, enabled } } });
      async function stop() {
        if (!stopped) return;
        const active = await rpc({ op: "hello" });
        await cli(["shutdown"]);
        await waitFor(async () => !running(active.server_pid));
      }
      await check(true);
      // A forgotten account has no active row at export. The older release
      // can restore it and change its session toggle before the next upgrade.
      await toggle(true);
      await checkRestored(true);
      expect((await rpc({ op: "account.remove", ...account })).deleted).toBe(false);
      await stop();
      await cli(["update", "rollback"]);
      await check(true);
      expect((await rpc({ op: "account.restore", ...account })).account?.name).toBe("forgotten");
      await checkRestored(true);
      await toggle(false);
      await checkRestored(false);
      for (const row of rows) {
        const result = await rpc({
          op: "session.command",
          command: { "agent.launcher.configure": { row, yolo: false } },
        });
        expect(result.result?.text).toBe(row);
      }
      await check(false);
      await stop();
      await cli(["update"]);
      await check(false);
      await checkRestored(false);
      expect(await readFile(join(forgotten, "sentinel"), "utf8")).toBe("unchanged");
      expect((await catalog()).find(a => a.label === "Deep")?.yolo).toBe(true);
    },
    60000,
  );
async function namedSplit(runtime = env) {
  const send = (value: Parameters<typeof rpc>[0]) => rpc(value, runtime);
  const workspace = (await send({ op: "session.snapshot" })).workspaces[0].id;
  const pane = (
    await send({
      op: "session.command",
      command: { "pane.create": { workspace, cwd: home, command: "exec /bin/sh" } },
    })
  ).result.pane;
  await send({
    op: "session.command",
    command: { "pane.split": { target: pane, direction: "right", cwd: home, command: "exec /bin/sh" } },
  });
  const snapshot = await send({ op: "session.snapshot" });
  expect(snapshot.panes).toHaveLength(2);
  expect(snapshot.workspaces[0].model.tabs).toHaveLength(1);
  await send({
    op: "session.command",
    command: { "tab.rename": { target: snapshot.panes[0].tab, name: "Dev server" } },
  });
  return snapshot.server_pid;
}
async function layout(runtime = env) {
  const { protocol } = await rpc({ op: "hello", protocol: 1 }, runtime);
  const model = (await rpc({ op: "session.snapshot", protocol }, runtime)).workspaces[0].model;
  return { tabs: model.tabs, nodes: model.nodes };
}
async function saveAndStop(pid: number, runtime = env) {
  const { path } = await rpc({ op: "recovery.save" }, runtime);
  await exec([bin, "shutdown"], runtime);
  await waitFor(async () => !running(pid));
  return path as string;
}
for (const start of ["live", "stopped", "restarted"]) {
  test(
    "rollback preserves a named split with the daemon " + start,
    async () => {
      await cli(["update"]);
      const pid = await namedSplit();
      const before = await layout();
      expect(before.tabs[0].title).toBe("Dev server");
      if (start !== "live") {
        await saveAndStop(pid);
        if (start === "restarted") await cli(["start"]);
      }
      await cli(["update", "rollback"]);
      expect(await readFile(join(root, "current"), "utf8")).toBe("1.0.0");
      expect(await layout()).toEqual(before);
      await cli(["update"]);
      expect(await layout()).toEqual(before);
    },
    60_000,
  );
}
for (const start of ["live", "stopped"]) {
  test(
    "rollback from a " + start + " daemon preserves a stopped sibling's named split",
    async () => {
      await cli(["update"]);
      const other = {
        ...env,
        CORGI_SOCKET: join(home, "second/control.sock"),
        XDG_STATE_HOME: start === "live" ? env.XDG_STATE_HOME : join(home, "separate-state"),
      };
      try {
        await exec([bin, "start"], other);
        const pid = await namedSplit(other);
        const before = await layout(other);
        expect(before.tabs[0].title).toBe("Dev server");
        await saveAndStop(pid, other);
        if (start === "stopped") await saveAndStop((await rpc({ op: "hello" })).server_pid);
        await cli(["update", "rollback"]);
        expect(await readFile(join(root, "current"), "utf8")).toBe("1.0.0");
        await exec([bin, "start"], other);
        expect(await layout(other)).toEqual(before);
      } finally {
        await exec([bin, "shutdown"], other, false);
      }
    },
    60_000,
  );
}
test.skipIf(!!process.env.CORGI_OLD_EXE)(
  "a failed cold start checks the downgraded file and restores the original checkpoint",
  async () => {
    await cli(["update"]);
    const other = { ...env, CORGI_SOCKET: join(home, "second/control.sock") };
    await exec([bin, "start"], other);
    const sibling = await saveAndStop((await rpc({ op: "hello" }, other)).server_pid, other);
    const path = await saveAndStop((await rpc({ op: "hello" })).server_pid);
    const original = await readFile(path, "utf8"),
      second = await readFile(sibling, "utf8");
    const info = JSON.parse((await exec([EXE, "__handoff-info"])).out);
    expect(info.formats.shift()).toBe(JSON.parse(original).transfer.format);
    const dir = join(root, "releases/1.0.0"),
      checked = join(home, "checked"),
      started = join(home, "started"),
      wrapper = `#!/bin/sh
case "$1" in
  __handoff-info) echo '${JSON.stringify(info)}' ;;
  __update-check)
    if [ "$2" = ${quote(socket)} ]; then cp "$3" ${quote(checked)}; else cp "$3" ${quote(checked + ".second")}; fi
    echo '{"ok":true}' ;;
  __update-start)
    cp ${quote(path)} ${quote(started)}
    cp ${quote(sibling)} ${quote(started + ".second")}
    exit 1 ;;
  *) exit 1 ;;
esac
`;
    await writeFile(join(dir, "corgi"), wrapper, { mode: 0o755 });
    const manifest = JSON.parse(manifests.get("1.0.0")!),
      payload = JSON.parse(manifest.payload);
    payload.targets[updates.platform].sha256 = sha(Buffer.from(wrapper));
    payload.targets[updates.platform].size = Buffer.byteLength(wrapper);
    manifest.payload = JSON.stringify(payload);
    manifest.signature = sign(null, Buffer.from(manifest.payload), keys.privateKey).toString("hex");
    await writeFile(join(dir, "manifest.json"), JSON.stringify(manifest));
    const result = await cli(["update", "rollback"], false);
    expect(result.code).not.toBe(0);
    expect(result.err).toContain("UpdateSubprocessFailed");
    for (const suffix of ["", ".second"]) {
      const staged = await readFile(checked + suffix, "utf8");
      expect(JSON.parse(staged).transfer.format).toBe(info.formats[0]);
      expect(await readFile(started + suffix, "utf8")).toBe(staged);
    }
    expect(await readFile(sibling, "utf8")).toBe(second);
    expect(await readFile(path, "utf8")).toBe(original);
    expect(await readFile(join(root, "current"), "utf8")).toBe("1.0.1");
  },
  30_000,
);
/** An older updater that reloads into the staged release and stops before
 * making it current: the daemon runs 1.0.1 while `current` still says 1.0.0. */
async function interruptedUpdate(): Promise<number> {
  await cli(["start"]);
  await cli(["update", "--download-only"]);
  // An updater holds the install's activation lock until it stops.
  const lock = openSync(join(root, "activation.lock"), "a", 0o600);
  try {
    expect(flock(lock)).toBe(true);
    await cli(["reload", join(root, "releases/1.0.1/corgi")]);
  } finally {
    closeSync(lock);
  }
  const hello = await rpc({ op: "hello" });
  expect(hello.release_version).toBe("1.0.1");
  expect(await readFile(join(root, "current"), "utf8")).toBe("1.0.0");
  return hello.server_pid;
}
/** Whether this release's own client finds the daemon done updating. */
async function settled(): Promise<boolean> {
  const reply = await cli(["rpc", JSON.stringify(versioned({ op: "hello" }))], false);
  return reply.code === 0 && JSON.parse(reply.out).type === "hello";
}
test.skipIf(!process.env.CORGI_OLD_EXE)(
  "an update an older updater left unfinished says so until `corgi update` finishes it",
  async () => {
    const pid = await interruptedUpdate();
    const stuck = await cli(["start"], false);
    expect(stuck.code).not.toBe(0);
    expect(stuck.err).toContain("still finishing an update");
    // A command an agent runs in a pane goes on meanwhile.
    expect((await exec([bin, "workspace", "list"], { ...env, CORGI_PANE: "1" })).code).toBe(0);
    await cli(["update"]);
    expect(await readFile(join(root, "current"), "utf8")).toBe("1.0.1");
    await waitFor(settled);
    expect((await rpc({ op: "hello" })).server_pid).toBe(pid);
  },
  45_000,
);
test.skipIf(!process.env.CORGI_OLD_EXE)(
  "with automatic updates on, the next start finishes an update an older updater left",
  async () => {
    const pid = await interruptedUpdate();
    // Not `auto on`: an older release's starts its update worker, which may hold the activation lock.
    await rm(join(root, "auto-off"));
    await cli(["start"]);
    expect(await readFile(join(root, "current"), "utf8")).toBe("1.0.1");
    await waitFor(settled);
    expect((await rpc({ op: "hello" })).server_pid).toBe(pid);
  },
  30_000,
);
test.skipIf(!process.env.CORGI_OLD_EXE)(
  "a reload an older updater asks for that fails leaves the update to finish",
  async () => {
    const pid = await interruptedUpdate();
    const lock = openSync(join(root, "activation.lock"), "a", 0o600);
    try {
      expect(flock(lock)).toBe(true);
      expect((await cli(["reload", "/bin/false"], false)).code).not.toBe(0);
    } finally {
      closeSync(lock);
    }
    expect((await rpc({ op: "hello" })).server_pid).toBe(pid);
    await cli(["update"]);
    expect(await readFile(join(root, "current"), "utf8")).toBe("1.0.1");
    await waitFor(settled);
  },
  45_000,
);
test.skipIf(!process.env.CORGI_OLD_EXE)(
  "an older build's `corgi reload` into a release has no update to finish",
  async () => {
    await cli(["start"]);
    await cli(["update", "--download-only"]);
    const release = join(root, "releases/1.0.1/corgi");
    await cli(["reload", release]);
    const hello = JSON.parse((await exec([release, "rpc", JSON.stringify(versioned({ op: "hello" }))])).out);
    expect(hello.release_version).toBe("1.0.1");
    // `current` still runs 1.0.0, which no longer reaches it.
    await exec([release, "shutdown"]);
  },
  30_000,
);
test.skipIf(!process.env.CORGI_OLD_EXE)(
  "an older updater that reloads an unfinished update into a newer release finishes there",
  async () => {
    const pid = await interruptedUpdate();
    latest = "1.0.2";
    await cli(["update"]);
    expect(await readFile(join(root, "current"), "utf8")).toBe("1.0.2");
    await waitFor(settled);
    const hello = await rpc({ op: "hello" });
    expect(hello.release_version).toBe("1.0.2");
    expect(hello.server_pid).not.toBe(pid);
  },
  45_000,
);
test.skipIf(!process.env.CORGI_OLD_EXE)(
  "an unfinished update stops waiting once another runtime moves the install on",
  async () => {
    const pid = await interruptedUpdate();
    latest = "1.0.2";
    await cli(["update", "--download-only"]);
    // Another runtime's updater made 1.0.2 current.
    await writeFile(join(root, "current"), "1.0.2");
    await waitFor(settled);
    expect((await rpc({ op: "hello" })).server_pid).toBe(pid);
  },
  30_000,
);
test("a newer download replaces the update waiting before it", async () => {
  await cli(["update", "--download-only"]);
  latest = "1.0.2";
  await cli(["update", "--download-only"]);
  expect(await readFile(join(root, "staged"), "utf8")).toBe("1.0.2");
  expect((await readdir(join(root, "releases"))).sort()).toEqual(["1.0.0", "1.0.2"]);
  // A stale feed doesn't take it back.
  latest = "1.0.1";
  await cli(["update", "--download-only"]);
  expect(await readFile(join(root, "staged"), "utf8")).toBe("1.0.2");
  expect((await readdir(join(root, "releases"))).sort()).toEqual(["1.0.0", "1.0.2"]);
}, 30_000);
// CORGI_OLD_EXE makes 1.0.0 a release without channels.
test.skipIf(!!process.env.CORGI_OLD_EXE)(
  "an installation follows the channel it chooses, and leaves one without going back",
  async () => {
    const staged = () => readFile(join(root, "staged"), "utf8"),
      channel = () => readFile(join(root, "channel"), "utf8").catch(() => "stable");
    let downloads = 0;
    beforeDownload = async () => void downloads++;
    latest = "1.0.2";
    await cli(["update", "--download-only"]);
    // A channel without a release yet changes nothing.
    expect((await cli(["update", "--channel", "test", "--download-only"], false)).code).not.toBe(0);
    expect(await channel()).toBe("stable");
    expect(await staged()).toBe("1.0.2");
    // A check only looks, whatever stable has waiting.
    latestTest = "1.0.1";
    expect((await cli(["update", "--channel", "test", "--check"])).err).toContain("Corgi 1.0.1 is available on test.");
    expect(await channel()).toBe("stable");
    // A release both channels have stays downloaded.
    latestTest = "1.0.2";
    downloads = 0;
    await cli(["update", "--channel", "test", "--download-only"]);
    expect(await channel()).toBe("test");
    expect(await staged()).toBe("1.0.2");
    expect(downloads).toBe(0);
    latestTest = "1.0.3";
    await cli(["update", "--download-only"]);
    expect(await staged()).toBe("1.0.3");
    expect((await cli(["update", "status"])).err).toContain("Channel: test");
    // The test release waiting to apply goes with the channel.
    latest = "1.0.1";
    await cli(["update", "--channel", "stable", "--download-only"]);
    expect(await Bun.file(join(root, "channel")).exists()).toBe(false);
    expect(await staged()).toBe("1.0.1");
    expect((await readdir(join(root, "releases"))).sort()).toEqual(["1.0.0", "1.0.1"]);
    await cli(["update", "--channel", "test"]);
    expect(await readFile(join(root, "current"), "utf8")).toBe("1.0.3");
    // Stable doesn't take the installation back to an older release.
    expect((await cli(["update", "--channel", "stable", "--check"])).out).toContain(
      "Corgi 1.0.3 is newer than 1.0.1, the latest on stable.",
    );
    expect(await channel()).toBe("test");
    expect((await cli(["update", "--channel", "stable", "--download-only"])).out).toContain(
      "Corgi 1.0.3 is newer than 1.0.1, the latest on stable; it stays until stable passes it.",
    );
    expect(await channel()).toBe("stable");
    expect(await readFile(join(root, "current"), "utf8")).toBe("1.0.3");
    // Choosing stable clears a channel only a newer release knows.
    await writeFile(join(root, "channel"), "nightly");
    await cli(["update", "--channel", "stable", "--download-only"]);
    expect(await Bun.file(join(root, "channel")).exists()).toBe(false);
    expect((await cli(["update", "--channel", "beta"], false)).err).toContain("corgi update --channel stable|test");
  },
  30_000,
);
test("an installer staging a newer release during a download keeps its update", async () => {
  latest = "1.0.2";
  beforeDownload = async () => {
    const manifest = join(home, "newer-manifest.json");
    await writeFile(manifest, manifests.get("1.0.3")!);
    await exec([fixture("1.0.3"), "__install", root, manifest]);
  };
  await cli(["update", "--download-only"]);
  expect(await readFile(join(root, "staged"), "utf8")).toBe("1.0.3");
  expect((await readdir(join(root, "releases"))).sort()).toEqual(["1.0.0", "1.0.3"]);
}, 30_000);
test("a newer activation can supersede a download without deleting files it is writing", async () => {
  latest = "1.0.2";
  beforeDownload = async () => {
    expect(await readdir(join(root, "releases"))).not.toContain("1.0.2");
    const manifest = join(home, "newer-manifest.json");
    await writeFile(manifest, manifests.get("1.0.3")!);
    await exec([fixture("1.0.3"), "__install", root, manifest]);
    await rm(join(root, "auto-off"));
    await cli(["start"]);
    await cli(["update", "auto", "off"]);
  };
  await cli(["update", "--download-only"]);
  expect(await readFile(join(root, "current"), "utf8")).toBe("1.0.3");
  expect((await readdir(join(root, "releases"))).sort()).toEqual(["1.0.0", "1.0.3"]);
  expect(await Bun.file(join(root, "staged")).exists()).toBe(false);
}, 30_000);
test("runtime registration and release cleanup share a guard", async () => {
  const manifest = join(home, "newer-manifest.json");
  await writeFile(manifest, manifests.get("1.0.2")!);
  await exec([fixture("1.0.2"), "__install", root, manifest]);
  await writeFile(join(root, "current"), "1.0.2");
  const exe = join(root, "releases/1.0.0/corgi"),
    guard = openSync(join(root, "releases.lock"), "a"),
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
      env,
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
    updates.prune(root);
    expect(await Bun.file(exe).exists()).toBe(true);
  } finally {
    closeSync(guard);
    runtime.stdin.end();
    await deadline(runtime.exited, 5000);
    await output;
  }
  updates.prune(root);
  expect(await Bun.file(exe).exists()).toBe(false);
  const missing = await exec([process.execPath, "-e", source], env, false);
  expect(missing.code).not.toBe(0);
  expect(missing.err).toContain("MissingInstalledVersion");
}, 30_000);
test("pane commands use their socket's release through the stable launcher", async () => {
  await cli(["update", "--download-only"]);
  await writeFile(join(root, "current"), "1.0.1");
  const target = join(root, "releases/1.0.0/corgi"),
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
  await mkdir(dirname(socket), { recursive: true });
  await new Promise<void>(resolve => daemon.listen(socket, resolve));
  await writeFile(target, `#!/bin/sh\nprintf '%s\\n' "$CORGI_APP_EXE" "$@"\n`, { mode: 0o700 });
  try {
    const launcher = join(root, "bin/corgi");
    current_release.path(target);
    const paneEnv = { ...env, CORGI_PANE: "1" };
    for (const args of [["list"], ["--no-agent", "list"], ["pane", "read", "--contains", "a b"]]) {
      const result = await exec([launcher, ...args], paneEnv);
      expect(result.out).toBe([target, ...args, ""].join("\n"));
    }
    expect(asked).toEqual([versioned({ op: "hello" }), versioned({ op: "hello" }), versioned({ op: "hello" })]);
  } finally {
    await new Promise<void>(resolve => daemon.close(() => resolve()));
  }
}, 30_000);
test("reload from a pane uses the selected executable as its default target", async () => {
  await cli(["start"]);
  await cli(["update", "--download-only"]);
  const target = join(root, "releases/1.0.1/corgi");
  await exec([target, "reload"], { ...env, CORGI_PANE: "1" });
  // `current` still names the older release, whose CLI may not reach a newer daemon; ask the target's.
  const hello = JSON.parse((await exec([target, "rpc", JSON.stringify(versioned({ op: "hello" }))])).out);
  expect(hello.executable).toBe(await realpath(target));
  await exec([target, "shutdown"]);
}, 30_000);
test("background download stages without activating, next start works offline", async () => {
  // The runtime's next check, not an hour away, sees automatic updates on.
  env.CORGI_TEST_UPDATE_CHECK_MS = "200";
  await cli(["start"]);
  const old = await rpc({ op: "hello" });
  await cli(["update", "auto", "on"]);
  await waitFor(
    async () =>
      (await Bun.file(join(root, "staged"))
        .text()
        .catch(() => "")) === "1.0.1",
  );
  expect(await readFile(join(root, "current"), "utf8")).toBe("1.0.0");
  expect((await rpc({ op: "hello" })).server_pid).toBe(old.server_pid);
  unavailable = true;
  await cli(["start"]);
  expect(await readFile(join(root, "current"), "utf8")).toBe("1.0.1");
}, 30_000);
test("installing over an older release stages it for the next start", async () => {
  const manifest = join(home, "manifest.json");
  await writeFile(manifest, manifests.get("1.0.1")!);
  await exec([fixture("1.0.1"), "__install", root, manifest]);
  expect(await readFile(join(root, "staged"), "utf8")).toBe("1.0.1");
  expect(await readFile(join(root, "current"), "utf8")).toBe("1.0.0");
  await writeFile(manifest, manifests.get("1.0.0")!);
  expect((await exec([fixture("1.0.0"), "__install", root, manifest], env, false)).err).toContain("AlreadyInstalled");
  await cli(["update", "auto", "on"]);
  unavailable = true;
  await cli(["start"]);
  expect(await readFile(join(root, "current"), "utf8")).toBe("1.0.1");
}, 30_000);
test("signature and checksum failures leave installation and runtime untouched", async () => {
  await cli(["start"]);
  const before = await rpc({ op: "hello" });
  invalid = true;
  expect((await cli(["update"], false)).code).not.toBe(0);
  invalid = false;
  corrupt = true;
  expect((await cli(["update"], false)).code).not.toBe(0);
  expect(await readFile(join(root, "current"), "utf8")).toBe("1.0.0");
  expect((await rpc({ op: "hello" })).server_pid).toBe(before.server_pid);
  expect(await Bun.file(join(root, "staged")).exists()).toBe(false);
  expect(await Bun.file(join(root, "download.tmp")).exists()).toBe(false);
}, 30_000);
test("a runtime keeps looking for newer releases, also after an update", async () => {
  const staged = () =>
    Bun.file(join(root, "staged"))
      .text()
      .catch(() => "");
  env.CORGI_TEST_UPDATE_CHECK_MS = "200";
  await rm(join(root, "auto-off"));
  await cli(["start"]);
  await waitFor(async () => (await staged()) === "1.0.1");
  // With CORGI_OLD_EXE, an older release hands over to this one.
  await cli(["update"]);
  expect(await readFile(join(root, "current"), "utf8")).toBe("1.0.1");
  latest = "1.0.2";
  await waitFor(async () => (await staged()) === "1.0.2");
  expect(await readFile(join(root, "current"), "utf8")).toBe("1.0.1");
  // A check names the release, OS and CPU, and no terminal without viewers;
  // a download names only the release.
  const from = agents.filter(a => a.agent.startsWith("corgi/1.0.1"));
  expect(from.find(a => a.path.startsWith("/channels/"))?.agent).toMatch(
    /^corgi\/1\.0\.1 \((macos \d+|linux[^;]*); (aarch64|x86_64); -\)$/,
  );
  expect(from.find(a => a.path.endsWith("/corgi"))?.agent).toBe("corgi/1.0.1");
  // A viewer's terminal stays named in the daemon's checks after it leaves.
  await rpc({ op: "viewer.terminal", terminal: { source: "viewer", name: "kitty(0.36.4)", env: {} } });
  await waitFor(async () =>
    agents.some(
      a => a.path.startsWith("/channels/") && a.agent.startsWith("corgi/1.0.1 ") && a.agent.endsWith("; kitty 0.36.4)"),
    ),
  );
}, 30_000);
// CORGI_OLD_EXE makes 1.0.0, whose update worker downloads instead, the older release.
test.skipIf(!!process.env.CORGI_OLD_EXE)(
  "a runtime that stops mid-download gives it up",
  async () => {
    let release = () => {};
    const held = new Promise<void>(resolve => (release = resolve));
    let asked = false;
    beforeDownload = async () => {
      asked = true;
      await held;
    };
    try {
      await rm(join(root, "auto-off"));
      await cli(["start"]);
      const pid = (await rpc({ op: "hello" })).server_pid;
      await waitFor(async () => asked);
      await cli(["shutdown"]);
      // It exits rather than wait out the download, keeping its locks and file.
      await waitFor(async () => {
        try {
          process.kill(pid, 0);
          return false;
        } catch {
          return true;
        }
      });
      const lock = openSync(join(root, "download.lock"), "a", 0o600);
      try {
        expect(flock(lock)).toBe(true);
      } finally {
        closeSync(lock);
      }
      expect(await Bun.file(join(root, "download.tmp")).exists()).toBe(false);
      expect(await Bun.file(join(root, "last-error")).exists()).toBe(false);
    } finally {
      release();
    }
  },
  30_000,
);
test("core handoff crosses legacy ABI changes; older daemons defer without restarting", async () => {
  await cli(["start"]);
  const before = await rpc({ op: "hello" });
  const session = await rpc({ op: "session.snapshot", protocol: before.protocol });
  await rpc({
    op: "session.command",
    protocol: before.protocol,
    command: { "pane.create": { workspace: session.workspaces[0].id, command: "exec /bin/sh" } },
  });
  const panes = (await rpc({ op: "session.snapshot", protocol: before.protocol })).panes;
  badAbi = true;
  const result = await cli(["update"], false);
  if (before.handoff === 1) {
    expect(result.code).toBe(0);
    const after = await rpc({ op: "session.snapshot" });
    expect(after.server_pid).not.toBe(before.server_pid);
    expect(after.panes[0].pid).toBe(panes[0].pid);
    expect(await readFile(join(root, "current"), "utf8")).toBe("1.0.1");
  } else {
    expect(result.code).not.toBe(0);
    expect(result.err).toContain("UpdateDeferred");
    expect((await rpc({ op: "hello" })).server_pid).toBe(before.server_pid);
    expect(await readFile(join(root, "current"), "utf8")).toBe("1.0.0");
  }
}, 30_000);
test("help and ordinary RPC never check the network; auto off prevents activation", async () => {
  await cli(["update", "--download-only"]);
  requests = 0;
  await cli(["--help"]);
  await cli(["--version"]);
  await cli(["start"]);
  await rpc({ op: "hello" });
  expect(requests).toBe(0);
  expect(await readFile(join(root, "current"), "utf8")).toBe("1.0.0");
}, 30_000);
test("cold activation starts the staged runtime before changing the current pointer", async () => {
  await cli(["update", "--download-only"]);
  // Enabling automatic updates without a runtime does not require a network wait.
  await cli(["update", "auto", "on"]);
  unavailable = true;
  await cli(["start"]);
  expect(await readFile(join(root, "current"), "utf8")).toBe("1.0.1");
  expect((await rpc({ op: "hello" })).release_version).toBe("1.0.1");
}, 30_000);
test.skipIf(!process.env.CORGI_OLD_EXE)(
  "legacy interactive Escape skips without stopping processes",
  async () => {
    await cli(["start"]);
    const before = await rpc({ op: "hello" });
    badAbi = true;
    await cli(["update", "--download-only"]);
    await cli(["update", "auto", "on"]);
    const terminal = await Pty.spawn([bin, "start"], { env });
    try {
      await terminal.waitFor("Enter / Esc", 10_000);
      terminal.write("\x1b");
      expect(await deadline(terminal.proc.exited, 3000, "Escape did not exit the update prompt")).toBe(0);
      expect(terminal.output).toContain("Restarting will stop ALL shells");
    } finally {
      await terminal.close();
    }
    expect((await rpc({ op: "hello" })).server_pid).toBe(before.server_pid);
    expect((await cli(["start"])).err).not.toContain("Enter / Esc");
    expect(await readFile(join(root, "current"), "utf8")).toBe("1.0.0");
  },
  30_000,
);
test.skipIf(!!process.env.CORGI_OLD_EXE).each(["discovery", "handoff"])(
  "a failed core %s is deferred until an explicit retry",
  async stage => {
    const discovery = stage === "discovery",
      perAttempt = discovery ? 1 : 2,
      failure = discovery ? "ReloadCandidateFailed" : "InvalidCheckpoint";
    await cli(["start"]);
    const before = await rpc({ op: "hello" });
    await cli(["update", "--download-only"]);
    const directory = join(root, "releases/1.0.1"),
      target = join(directory, "corgi"),
      attempts = join(home, "handoff-attempts"),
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
    const manifest = JSON.parse(manifests.get("1.0.1")!),
      payload = JSON.parse(manifest.payload);
    if (discovery) payload.update_abi = "different-abi";
    payload.targets[updates.platform].sha256 = sha(Buffer.from(wrapper));
    payload.targets[updates.platform].size = Buffer.byteLength(wrapper);
    manifest.payload = JSON.stringify(payload);
    manifest.signature = sign(null, Buffer.from(manifest.payload), keys.privateKey).toString("hex");
    await writeFile(join(directory, "manifest.json"), JSON.stringify(manifest));
    unavailable = true;
    await cli(["update", "auto", "on"]);
    await cli(["start"]);
    const first = await readFile(attempts, "utf8");
    expect(first.trim().split("\n")).toHaveLength(perAttempt);
    expect((await rpc({ op: "hello" })).server_pid).toBe(before.server_pid);
    await cli(["start"]);
    expect(await readFile(attempts, "utf8")).toBe(first);
    expect(await readFile(join(root, "current"), "utf8")).toBe("1.0.0");
    unavailable = false;
    const retry = await cli(["update"], false);
    expect(retry.code).not.toBe(0);
    expect(retry.err).toContain(failure);
    const retried = await readFile(attempts, "utf8");
    expect(retried.trim().split("\n")).toHaveLength(2 * perAttempt);
    await cli(["start"]);
    expect(await readFile(attempts, "utf8")).toBe(retried);
    expect((await rpc({ op: "hello" })).server_pid).toBe(before.server_pid);
  },
  30_000,
);
test.skipIf(!!process.env.CORGI_OLD_EXE)(
  "a release that can't load the saved state is held back for an hour",
  async () => {
    await cli(["start"]);
    await cli(["shutdown"]);
    const saved = join(home, "state/corgi/recovery", `runtime-${Bun.hash.wyhash(socket, 0n).toString(16)}.json`),
      state = JSON.parse(await readFile(saved, "utf8"));
    state.next_workspace = 1;
    state.transfer.core.next_workspace = 1;
    await writeFile(saved, JSON.stringify(state));
    await cli(["update", "--download-only"]);
    const result = await cli(["update"], false);
    expect(result.code).not.toBe(0);
    expect(result.err).toContain("UpdateCheckFailed");
    expect(await readFile(join(root, "current"), "utf8")).toBe("1.0.0");
    const failed = JSON.parse(await readFile(join(root, "check-failed"), "utf8"));
    expect(failed.version).toBe("1.0.1");
    // Within the hour a start doesn't try it again.
    await cli(["update", "auto", "on"]);
    unavailable = true;
    await cli(["start"], false);
    expect(await readFile(join(root, "current"), "utf8")).toBe("1.0.0");
    expect(JSON.parse(await readFile(join(root, "check-failed"), "utf8")).at).toBe(failed.at);
  },
  30_000,
);
test("deleting the installation sends the corgi off in viewers and stops the runtime", async () => {
  const terminal = await Pty.spawn([bin], { env });
  try {
    await terminal.waitFor("\x1b[?1049h", 15_000);
    await waitFor(async () => (await rpc({ op: "hello" })).server_pid > 0);
    // The notice goes to viewers already attached.
    await waitFor(async () => ((await rpc({ op: "viewer.list" })).viewers ?? []).length > 0);
    await rm(root, { recursive: true, force: true });
    await terminal.waitFor("Corgi was uninstalled.", 10_000);
    expect(await deadline(terminal.proc.exited, 10_000, "the viewer kept running")).toBe(0);
  } finally {
    await terminal.close();
  }
  const hello = await exec([fixture("1.0.1"), "rpc", JSON.stringify(versioned({ op: "hello" }))], env, false);
  expect(hello.code).not.toBe(0);
  // Saved sessions stay, as an uninstall keeps them.
  expect(
    await Bun.file(
      join(home, "state/corgi/recovery", `runtime-${Bun.hash.wyhash(socket, 0n).toString(16)}.json`),
    ).exists(),
  ).toBe(true);
}, 40_000);
test("removing the Omarchy plugin that installed Corgi uninstalls it, viewers and all", async () => {
  const plugin = join(home, "plugins", "corgi.computer"),
    script = join(plugin, "install.sh"),
    alias = join(home, "install-alias"),
    other = join(home, ".local/share/corgi"),
    otherBin = join(home, ".local/bin/corgi"),
    otherLauncher = `#!/bin/sh\nroot='${other}'\nexec "$root/releases/$v/corgi" "$@"\n`;
  await mkdir(plugin, { recursive: true });
  await writeFile(join(plugin, "manifest.json"), "{}");
  await mkdir(other, { recursive: true });
  await mkdir(dirname(otherBin), { recursive: true });
  await writeFile(join(other, "current"), "another-install");
  await writeFile(otherBin, otherLauncher);
  const body = installer(url, "1.0.0", {
    "macos-aarch64": { sha256: "", size: 1 },
    "linux-x86_64": { sha256: "", size: 1 },
    "linux-aarch64": { sha256: "", size: 1 },
  });
  await writeFile(script, body);
  // The executable resolves the alias, as macOS resolves /tmp to /private/tmp.
  await symlink(root, alias, "dir");
  // Only the install sees these overrides; the daemon starts without them.
  await exec(["/bin/sh", "-c", body.replace(/\nmain "\$@"\n$/, "\nwrite_launcher\nremember_plugin\n"), script], {
    ...env,
    CORGI_INSTALL_ROOT: alias,
    CORGI_INSTALL_BIN: bin,
    CORGI_INSTALL_PLUGIN: plugin,
  });
  expect((await cli(["update", "status"])).err).toContain(`Installed by the Omarchy plugin in ${plugin}`);
  const terminal = await Pty.spawn([bin], { env });
  try {
    await terminal.waitFor("\x1b[?1049h", 15_000);
    await waitFor(async () => ((await rpc({ op: "viewer.list" })).viewers ?? []).length > 0);
    // `omarchy plugin remove`.
    await rm(plugin, { recursive: true, force: true });
    await terminal.waitFor("Corgi was uninstalled.", 10_000);
    expect(await deadline(terminal.proc.exited, 10_000, "the viewer kept running")).toBe(0);
  } finally {
    await terminal.close();
  }
  // The saved installer removes its original paths, leaving the default install alone.
  await waitFor(async () => !(await Bun.file(join(root, "current")).exists()));
  expect(await Bun.file(bin).exists()).toBe(false);
  expect(await readFile(join(other, "current"), "utf8")).toBe("another-install");
  expect(await readFile(otherBin, "utf8")).toBe(otherLauncher);
  const hello = await exec([fixture("1.0.1"), "rpc", JSON.stringify(versioned({ op: "hello" }))], env, false);
  expect(hello.code).not.toBe(0);
}, 40_000);
test("a plugin removed while Corgi wasn't running leaves Corgi installed", async () => {
  await writeFile(join(root, "plugin"), join(home, "plugins", "corgi.computer") + "\n");
  await cli(["start"]);
  await waitFor(async () => !(await Bun.file(join(root, "plugin")).exists()));
  expect((await rpc({ op: "hello" })).server_pid).toBeGreaterThan(0);
  expect(await Bun.file(join(root, "current")).exists()).toBe(true);
}, 40_000);
test("two simultaneous starts activate once; a second runtime catches up later", async () => {
  await cli(["start"]);
  const secondEnv = { ...env, CORGI_SOCKET: join(home, "second/control.sock") };
  await exec([bin, "start"], secondEnv);
  try {
    await cli(["update", "--download-only"]);
    await cli(["update", "auto", "on"]);
    await Promise.all([cli(["start"]), cli(["start"])]);
    expect(await readFile(join(root, "current"), "utf8")).toBe("1.0.1");
    // The staged marker was consumed, but current still tells the older runtime
    // what it should adopt on its own next launch.
    await exec([bin, "start"], secondEnv);
    const info = JSON.parse((await exec([bin, "rpc", JSON.stringify(versioned({ op: "hello" }))], secondEnv)).out);
    expect(info.release_version).toBe("1.0.1");
  } finally {
    await exec([bin, "shutdown"], secondEnv, false);
  }
}, 30_000);
test("updates remove releases two behind, except one another runtime runs", async () => {
  const secondEnv = { ...env, CORGI_SOCKET: join(home, "second/control.sock") },
    installed = async () => (await readdir(join(root, "releases"))).sort(),
    hello = async (e: Record<string, string>) =>
      JSON.parse((await exec([bin, "rpc", JSON.stringify(versioned({ op: "hello" }))], e)).out);
  // Waits for the runtime it replaced to exit, letting go of its release.
  async function update(e: Record<string, string>, ...args: string[]) {
    const old = (await hello(e)).server_pid;
    await exec([bin, "update", ...args], e);
    await waitFor(async () => !running(old));
  }
  await cli(["start"]);
  await exec([bin, "start"], secondEnv);
  try {
    await update(env);
    await update(secondEnv);
    const session = await rpc({ op: "session.snapshot" });
    await rpc({
      op: "session.command",
      command: { "pane.create": { workspace: session.workspaces[0].id, cwd: home, command: "exec /bin/sh" } },
    });
    const pane = (await rpc({ op: "session.snapshot" })).panes[0].id;
    latest = "1.0.2";
    await update(env);
    expect(await installed()).toEqual(["1.0.1", "1.0.2"]);
    latest = "1.0.3";
    await update(env);
    expect(await installed()).toEqual(["1.0.1", "1.0.2", "1.0.3"]);
    const second = (await hello(secondEnv)).server_pid;
    await exec([bin, "shutdown"], secondEnv);
    await waitFor(async () => !running(second));
    await update(env, "rollback");
    expect(await installed()).toEqual(["1.0.2", "1.0.3"]);
    // The pane opened under 1.0.1 still finds the CLI. Corgi resolves its
    // own path, and macOS's /tmp is a link to /private/tmp.
    const launcher = join(await realpath(root), "bin/corgi");
    await rpc({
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
        await rpc({ op: "session.command", command: { "pane.read": { target: pane, view: "screen" } } })
      ).result.text.includes(`CLI_${launcher}`),
    );
  } finally {
    await exec([bin, "shutdown"], secondEnv, false);
  }
}, 120_000);

// Setup installs this build over release 1.0.0, which must speak its protocol.
test.skipIf(!!process.env.CORGI_OLD_EXE)(
  "machine setup activates the canonical installation and preserves live shells",
  async () => {
    await cli(["start"]);
    const session = await rpc({ op: "session.snapshot" });
    await rpc({
      op: "session.command",
      command: { "pane.create": { workspace: session.workspaces[0].id, cwd: home, command: "exec /bin/sh" } },
    });
    const before = await rpc({ op: "session.snapshot" });
    const old = join(root, "releases/1.0.0/corgi");
    const expected = sha(await readFile(old));
    const manifest = join(home, "incoming.json");
    await writeFile(manifest, manifests.get("1.0.1")!);
    const result = await exec([fixture("1.0.1"), "__machine-install", old, expected, manifest]);
    expect(JSON.parse(result.out).executable).toBe(await realpath(join(root, "releases/1.0.1/corgi")));
    expect(await readFile(join(root, "current"), "utf8")).toBe("1.0.1");
    expect(await readFile(join(root, "previous"), "utf8")).toBe("1.0.0");
    expect((await rpc({ op: "session.snapshot" })).panes[0].pid).toBe(before.panes[0].pid);
    expect((await rpc({ op: "hello" })).executable).toBe(await realpath(join(root, "releases/1.0.1/corgi")));
  },
  30_000,
);

test("machine setup refuses an installation changed since discovery", async () => {
  const old = join(root, "releases/1.0.0/corgi");
  const manifest = join(home, "incoming.json");
  await writeFile(manifest, manifests.get("1.0.1")!);
  const result = await exec([fixture("1.0.1"), "__machine-install", old, "0".repeat(64), manifest], env, false);
  expect(result.code).not.toBe(0);
  expect(result.err).toContain("InstallationChanged");
  expect((await readFile(join(root, "current"), "utf8")).trim()).toBe("1.0.0");
});

test("machine setup bootstraps a single standalone command and refuses wrappers", async () => {
  const destination = join(home, "standalone/corgi");
  const result = await exec([EXE, "__machine-install", destination, "", ""]);
  expect(JSON.parse(result.out).executable).toBe(destination);
  expect(sha(await readFile(destination))).toBe(sha(await readFile(EXE)));
  await writeFile(destination, "#!/bin/sh\nexit 0\n");
  const refused = await exec([EXE, "__machine-install", destination, sha(await readFile(destination)), ""], env, false);
  expect(refused.err).toContain("CannotReplaceCorgiWrapper");
  expect(await readFile(destination, "utf8")).toBe("#!/bin/sh\nexit 0\n");
});

/** Release `v` as a viewer whose saved machine "work" is this test's
 * installation, through an ssh that runs the machine's commands here. */
async function machineViewer(v: string) {
  const state = join(home, "viewer"),
    tools = join(home, "viewer-bin");
  await mkdir(join(state, "corgi/remote"), { recursive: true, mode: 0o700 });
  await mkdir(tools, { recursive: true });
  await writeFile(
    join(tools, "ssh"),
    `#!/bin/sh\nfor last; do :; done\nexport PATH=${quote(env.PATH)} XDG_STATE_HOME=${quote(env.XDG_STATE_HOME)}\nexec /bin/sh -c "$last"\n`,
    { mode: 0o755 },
  );
  await writeFile(
    join(state, "corgi/remote/machines.json"),
    JSON.stringify({ version: 1, machines: [{ name: "work", target: "work", executable: bin, socket, home }] }),
  );
  const viewer = { ...env, XDG_STATE_HOME: state, PATH: `${tools}:${env.PATH}`, CORGI_MACHINE_SYNC: "1" };
  const info = JSON.parse((await exec([fixture(v), "__update-info"], viewer)).out);
  const revision = JSON.stringify([info.version, info.commit, info.source_hash]);
  return async () => {
    const { out, err, code } = await exec(
      [fixture(v), "__machine-sync", "work", "work", socket, revision],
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
async function shellPid(): Promise<number> {
  await cli(["start"]);
  const session = await rpc({ op: "session.snapshot" });
  await rpc({
    op: "session.command",
    command: { "pane.create": { workspace: session.workspaces[0].id, cwd: home, command: "exec /bin/sh" } },
  });
  return (await rpc({ op: "session.snapshot" })).panes[0].pid;
}
async function runsRelease(v: string, pid: number) {
  expect((await readFile(join(root, "current"), "utf8")).trim()).toBe(v);
  const hello = await rpc({ op: "hello" });
  expect(hello.release_version).toBe(v);
  expect(hello.executable).toBe(await realpath(join(root, `releases/${v}/corgi`)));
  expect((await rpc({ op: "session.snapshot" })).panes[0].pid).toBe(pid);
}

test.skipIf(!!process.env.CORGI_OLD_EXE)(
  "a release viewer moves its machine to its release with the copy the machine already downloaded",
  async () => {
    const pid = await shellPid();
    await cli(["update", "--download-only"]);
    expect(await readFile(join(root, "staged"), "utf8")).toBe("1.0.1");
    const served = downloads.length;
    const sync = await machineViewer("1.0.1");
    // The machine's `update auto off` only stops its own hourly updates.
    const events = await sync();
    expect(events.at(-1)).toEqual({ type: "ready" });
    expect(events.some(event => event.message === "Downloading")).toBe(false);
    expect(downloads.length).toBe(served);
    await runsRelease("1.0.1", pid);
    // Once it matches, the next connect leaves it be.
    expect((await sync()).at(-1)).toEqual({ type: "current" });
  },
  60_000,
);

test.skipIf(!!process.env.CORGI_OLD_EXE)(
  "a runtime another one left behind catches up to the installed release",
  async () => {
    const pid = await shellPid();
    await cli(["update", "--download-only"]);
    // Another socket's runtime made 1.0.1 current; this one still runs 1.0.0.
    await writeFile(join(root, "previous"), "1.0.0");
    await writeFile(join(root, "current"), "1.0.1");
    await rm(join(root, "staged"));
    expect((await rpc({ op: "hello" })).release_version).toBe("1.0.0");
    const sync = await machineViewer("1.0.1");
    expect((await sync()).at(-1)).toEqual({ type: "ready" });
    await runsRelease("1.0.1", pid);
    expect((await sync()).at(-1)).toEqual({ type: "current" });
  },
  60_000,
);

test.skipIf(!!process.env.CORGI_OLD_EXE)(
  "a machine follows its viewer's release up and down, downloading each once",
  async () => {
    const pid = await shellPid();
    const newer = await machineViewer("1.0.2");
    const events = await newer();
    expect(events.at(-1)).toEqual({ type: "ready" });
    expect(events.some(event => event.message === "Downloading")).toBe(true);
    expect(events.some(event => event.message?.startsWith("Downloading here"))).toBe(false);
    await runsRelease("1.0.2", pid);
    // Viewers this move leaves behind can say whose it was.
    expect((await rpc({ op: "hello" })).moved_by).toBe(hostname().split(".")[0]);
    expect((await (await machineViewer("1.0.1"))()).at(-1)).toEqual({ type: "ready" });
    await runsRelease("1.0.1", pid);
    // The machine kept the release it left.
    expect((await newer()).at(-1)).toEqual({ type: "ready" });
    await runsRelease("1.0.2", pid);
    expect(downloads).toEqual(["1.0.2", "1.0.1"]);
    // Each move cleans up after itself, though the machine's own updates are off.
    expect((await readdir(join(root, "releases"))).sort()).toEqual(["1.0.1", "1.0.2"]);
  },
  60_000,
);

test.skipIf(!!process.env.CORGI_OLD_EXE)(
  "a release copy a full disk or a kill cut short doesn't hold that release back",
  async () => {
    const pid = await shellPid();
    const cut = async (v: string) => {
      const file = join(root, `releases/${v}/corgi`);
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      await writeFile(file, (await readFile(fixture(v))).subarray(0, 1 << 20), { mode: 0o700 });
      // As a viewer's copy a kill cut short leaves it.
      await writeFile(file + ".partial", "partial");
      return async () => {
        expect(sha(await readFile(file))).toBe(sha(await readFile(fixture(v))));
        expect(await Bun.file(file + ".partial").exists()).toBe(false);
      };
    };
    // The machine's own updater replaces it with what it downloads.
    let whole = await cut("1.0.1");
    await cli(["update", "--download-only"]);
    expect(await readFile(join(root, "staged"), "utf8")).toBe("1.0.1");
    await whole();
    // And so does a viewer's move.
    whole = await cut("1.0.2");
    expect((await (await machineViewer("1.0.2"))()).at(-1)).toEqual({ type: "ready" });
    await runsRelease("1.0.2", pid);
    await whole();
  },
  60_000,
);

test.skipIf(!!process.env.CORGI_OLD_EXE)(
  "a machine another viewer of the release moved first counts as moved, and keeps that viewer's name",
  async () => {
    const pid = await shellPid();
    const old = join(root, "releases/1.0.0/corgi"),
      basis = sha(await readFile(old));
    // Both viewers found 1.0.0; the first one's move lands first.
    expect((await (await machineViewer("1.0.1"))()).at(-1)).toEqual({ type: "ready" });
    const { server_pid } = await rpc({ op: "hello" });
    const manifest = join(home, "incoming.json");
    await writeFile(manifest, manifests.get("1.0.1")!);
    const second = await exec([fixture("1.0.1"), "__machine-install", old, basis, manifest], {
      ...env,
      CORGI_MOVED_BY: "desk",
    });
    expect(JSON.parse(second.out).executable).toBe(await realpath(join(root, "releases/1.0.1/corgi")));
    await runsRelease("1.0.1", pid);
    const hello = await rpc({ op: "hello" });
    expect(hello.server_pid).toBe(server_pid);
    expect(hello.moved_by).toBe(hostname().split(".")[0]);
    expect(await readFile(join(root, "previous"), "utf8")).toBe("1.0.0");
  },
  60_000,
);

test.skipIf(!!process.env.CORGI_OLD_EXE)(
  "a move that switched the daemon keeps its computer's name though saving the release failed",
  async () => {
    await shellPid();
    const old = join(root, "releases/1.0.0/corgi"),
      basis = sha(await readFile(old));
    // Where `previous` goes can't be written.
    await mkdir(join(root, "previous"));
    const manifest = join(home, "incoming.json");
    await writeFile(manifest, manifests.get("1.0.1")!);
    const move = await exec(
      [fixture("1.0.1"), "__machine-install", old, basis, manifest],
      { ...env, CORGI_MOVED_BY: "desk" },
      false,
    );
    expect(move.code).not.toBe(0);
    const hello = await rpc({ op: "hello" });
    expect(hello.release_version).toBe("1.0.1");
    expect(hello.moved_by).toBe("desk");
    await rm(join(root, "previous"), { recursive: true });
  },
  60_000,
);

test.skipIf(!!process.env.CORGI_OLD_EXE)(
  "a move waits out another install's handoff",
  async () => {
    const pid = await shellPid();
    const lock = openSync(join(root, "activation.lock"), "a", 0o600);
    let synced: { type: string }[] | null = null,
      failed: unknown = null;
    try {
      expect(flock(lock)).toBe(true);
      const sync = (await machineViewer("1.0.1"))().then(
        events => (synced = events),
        error => (failed = error),
      );
      // The move has its release and is installing it.
      await waitFor(async () => {
        const ps = await exec(["ps", "-A", "-o", "args="]);
        return ps.out.split("\n").some(line => line.includes("__machine-install-session") && line.includes(home));
      });
      // Longer than its checks take: it waits at the lock rather than give up.
      await Bun.sleep(3000);
      expect(failed).toBeNull();
      expect(synced).toBeNull();
      expect(await readFile(join(root, "current"), "utf8")).toBe("1.0.0");
      closeSync(lock);
      await sync;
    } finally {
      try {
        closeSync(lock);
      } catch {}
    }
    expect(synced!.at(-1)).toEqual({ type: "ready" });
    await runsRelease("1.0.1", pid);
  },
  60_000,
);

test.skipIf(!!process.env.CORGI_OLD_EXE)(
  "a move removes what moves a reboot or a kill cut short left behind",
  async () => {
    await shellPid();
    const gone = Bun.spawn(["true"]);
    await gone.exited;
    const stage = (name: string) => join(home, `.corgi-setup.${name}`);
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
    expect((await (await machineViewer("1.0.1"))()).at(-1)).toEqual({ type: "ready" });
    const left = (await readdir(home)).filter(name => name.startsWith(".corgi-setup."));
    expect(left.sort()).toEqual(kept.map(dir => basename(dir)).sort());
  },
  60_000,
);
