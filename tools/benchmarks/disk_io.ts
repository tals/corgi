/** Linux integration playbook. See tests/README.md for the timeline and budgets. */
import assert from "node:assert/strict";
import { cpSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import * as inputs from "../../scripts/build_inputs";
import { nativeRoot } from "../../src/native_paths";
import { Recorder } from "../../src/telemetry";
import { Runtime, EXE } from "../../tests/runtime";
import { Pty, deadline, tempDir, waitUntil } from "../../tests/support";
import * as snapshots from "./telemetry_snapshot";
import * as trace from "./disk_io_trace";

const args = process.argv.slice(2);
const traced = !args.includes("--no-strace");
const output = resolve(args.find(a => a !== "--no-strace") ?? ".zig-cache/disk-io");
const scratch = tempDir("corgi-strace-");
const telemetryDir = join(scratch.name, "spans");
const recorder = new Recorder(32);
const budgets = new Map<string, trace.Budget>();
function launch(role: "daemon" | "viewer", ...args: string[]) {
  if (!traced) return [EXE, ...args];
  return [
    "strace",
    "--kill-on-exit",
    "-ff",
    "-qq",
    "-ttt",
    "-T",
    "-yy",
    "-s",
    "0",
    "-e",
    "trace=" + Object.keys(trace.calls).join(","),
    "-o",
    join(scratch.name, role),
    "--",
    EXE,
    ...args,
  ];
}
async function step<T>(name: string, budget: trace.Budget, run: () => Promise<T>) {
  budgets.set(name, budget);
  const start = performance.now();
  try {
    return await run();
  } finally {
    recorder.record("playbook.step", start, performance.now(), 0, { action: name });
  }
}
class Playbook extends Runtime {
  daemon?: Bun.Subprocess;
  configure() {
    const home = this.temp.name;
    this.env = {
      HOME: home,
      TMPDIR: home,
      PATH: "/usr/bin:/bin",
      SHELL: "/bin/sh",
      LANG: "C.UTF-8",
      TERM: "xterm-256color",
      TERM_PROGRAM: "ghostty",
      XDG_STATE_HOME: join(home, ".local/state"),
      XDG_CONFIG_HOME: join(home, ".config"),
      XDG_CACHE_HOME: join(home, ".cache"),
      CORGI_PROCESS_SCOPE: this.env.CORGI_PROCESS_SCOPE,
      CORGI_SOCKET: this.path,
      CORGI_BELL: "off",
      CORGI_TEST_OWNER: String(process.pid),
      CORGI_TEST_SYSTEM_ROOT: join(home, "system"),
      CORGI_TELEMETRY_DIR: telemetryDir,
      CORGI_TELEMETRY_TRACE: "1",
      CORGI_TELEMETRY_FILTER:
        "recovery.save,daemon.recovery,daemon.launcher,daemon.viewer_sync,workspace.save,viewer.sync,viewer.present,pty.drain,terminal.feed",
    };
  }
  override async run_cli(...args: string[]) {
    if (args[0] !== "start") return super.run_cli(...args);
    // Start the foreground daemon as strace's child, including its worker threads.
    this.daemon = Bun.spawn(launch("daemon", "serve"), {
      cwd: this.temp.name,
      env: this.env,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "inherit",
    });
    await waitUntil(
      async () => {
        if (this.daemon!.exitCode !== null) throw Error("Daemon exited during startup");
        return this.rpc({ op: "hello" }).catch(() => null);
      },
      10,
      "Daemon did not start",
    );
    return "";
  }
}
const world = new Playbook();
const focus = async () => (await world.rpc({ op: "viewer.list" })).viewers[0];
const startup: trace.Budget = { mutations: 120, syncs: 60, lookups: 12000, readBytes: 32 * 1024 * 1024 };
const quiet = { mutations: 14, syncs: 8, lookups: 1200 };
const edit = { mutations: 24, syncs: 14, lookups: 1800 };
async function main() {
  mkdirSync(output, { recursive: true });
  const { workspace, pane, otherPane, daemon, viewer } = await step("Start and attach", startup, async () => {
    await world.setUp();
    const workspace = (await world.session()).workspaces[0].id;
    const create = async (title: string) =>
      (
        await world.command("pane.create", {
          workspace,
          title,
          command: `stty raw -echo && printf 'READY_${title}\\r\\n' && exec cat`,
        })
      ).pane as number;
    const first = await create("FIRST"),
      second = await create("SECOND");
    world.pty = await Pty.spawn(launch("viewer", "--no-update", "--update-routed"), {
      env: world.env,
      cwd: world.temp.name,
      cols: 100,
      rows: 30,
    });
    await world.pty.waitFor("READY_");
    const view = await waitUntil(async () => {
      const v = await focus();
      return (v?.pane === first || v?.pane === second) && v;
    }, 5);
    const hello = await world.rpc({ op: "hello" });
    if (/^[a-f0-9]{64}$/.test(hello.build_id)) startup.readBytes = 32 * 1024 * 1024 + statSync(EXE).size;
    // A fresh native cache extracts each embedded asset once before serving requests.
    const cache = `corgi-native-${process.getuid!()}`;
    const [hash] = readdirSync(join(world.temp.name, cache));
    assert.match(hash, /^[a-f0-9]{64}$/);
    startup.writeAllowances = new Map(
      inputs
        .files(process.platform)
        .map(file => [
          `daemon ~/${cache}/${hash}/${file}.${hello.server_pid}.tmp`,
          statSync(join(nativeRoot, file)).size,
        ]),
    );
    return {
      workspace,
      pane: view.pane,
      otherPane: view.pane === first ? second : first,
      daemon: hello.server_pid,
      viewer: view.pid,
    };
  });
  await step("Type 24 keys", quiet, async () => {
    const keys = "abcdefghijklmnopqrstuvwx";
    for (const key of keys) {
      world.pty.write(key);
      await Bun.sleep(25);
    }
    await waitUntil(async () => (await world.screen(pane)).includes(keys), 5);
  });
  await step("Paste", quiet, async () => {
    world.pty.write("\x1b[200~PASTED-CORGI\x1b[201~");
    await waitUntil(async () => (await world.screen(pane)).includes("PASTED-CORGI"), 5);
  });
  await step("Read screen 16 times", quiet, async () => {
    for (let i = 0; i < 16; i++) assert.ok((await world.screen(pane)).includes("PASTED-CORGI"));
  });
  await step("Switch tabs 8 times", quiet, async () => {
    for (let i = 0; i < 8; i++) {
      world.pty.write("\x02n");
      await waitUntil(async () => (await focus()).pane === (i % 2 ? pane : otherPane), 5);
    }
  });
  const split = await step("Split pane and stream output", edit, async () => {
    const result = await world.command("pane.split", {
      target: pane,
      direction: "right",
      command: "i=0; while [ $i -lt 128 ]; do echo output-$i; i=$((i+1)); done; exec cat",
    });
    await waitUntil(async () => (await world.screen(result.pane)).includes("output-127"), 5);
    return result.pane as number;
  });
  await step("Hibernate and wake pane", edit, async () => {
    const dormant = async () => (await world.session()).panes.find((p: { id: number }) => p.id === split)?.dormant;
    await world.command("pane.hibernate", { targets: [split] });
    assert.equal(await dormant(), true);
    await world.command("pane.wake", { target: split, shell: true });
    assert.equal(await dormant(), false);
  });
  await step("Close split", edit, async () => {
    await world.command("pane.close", { target: split });
    assert.ok(!(await world.session()).panes.some((p: { id: number }) => p.id === split));
  });
  const second = await step(
    "Create workspace",
    edit,
    async () => (await world.command("workspace.create", { name: "Second", cwd: world.temp.name })).workspace,
  );
  await step("Rename workspace", edit, async () => {
    await world.command("workspace.edit", { target: second, name: "Renamed" });
    await world.pty.waitFor("Renamed");
    const saved = JSON.parse(readFileSync(world.path + ".workspaces.json", "utf8"));
    assert.ok(saved.workspaces.some((w: { id: number; name: string }) => w.id === second && w.name === "Renamed"));
  });
  const switchWorkspaces = async (n: number) => {
    let current = (await focus()).workspace;
    for (let i = 0; i < n; i++) {
      const next = current === workspace ? second : workspace;
      world.pty.write("\x02}");
      await waitUntil(
        async () => (await focus()).workspace === next,
        5,
        `Viewer did not switch from workspace ${current} to ${next}`,
      );
      current = next;
    }
  };
  await step(
    "Switch workspaces in one directory 8 times",
    {
      mutations: 52,
      syncs: 20,
      lookups: 5500,
    },
    () => switchWorkspaces(8),
  );
  await step("Change project directory", edit, async () => {
    const cwd = join(world.temp.name, "project");
    mkdirSync(cwd);
    await world.command("workspace.edit", { target: second, cwd });
  });
  await step(
    "Switch between project directories 4 times",
    {
      mutations: 40,
      syncs: 16,
      lookups: 5000,
    },
    () => switchWorkspaces(4),
  );
  // Let the two-second recovery debounce run in its own interval.
  await step("Settle after interaction", quiet, () => Bun.sleep(2400));
  await step("Idle", quiet, () => Bun.sleep(1200));
  const app = await snapshots.capture(telemetryDir, [daemon, viewer]);
  assert.ok(
    app.every(s => s.dropped_events === 0),
    "Application span buffer overflowed",
  );
  const spans = app.flatMap(s => s.traceEvents);
  for (const pid of [daemon, viewer])
    assert.ok(
      spans.some(s => s.pid === pid),
      "Missing application spans for " + pid,
    );
  world.pty.write("\x02q");
  await deadline(world.pty.proc.exited, 5000, "Viewer did not exit");
  return { spans, pids: { daemon, viewer } };
}
try {
  const result = await main().finally(() => world.tearDown());
  await deadline(world.daemon!.exited, 5000, "Daemon did not exit");
  trace.report(
    scratch.name,
    world.temp.name,
    output,
    recorder.snapshot().traceEvents,
    result.spans,
    result.pids,
    budgets,
    traced,
  );
} catch (error) {
  const raw = join(output, "raw");
  cpSync(scratch.name, raw, { recursive: true });
  writeFileSync(join(raw, "playbook.json"), JSON.stringify(recorder.snapshot()));
  throw error;
} finally {
  scratch.cleanup();
}
