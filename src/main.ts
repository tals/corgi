import * as protocol from "./protocol";
import * as machine_path from "./machine_path";
import { basename, dirname, resolve } from "node:path";
import { mkdirSync, openSync, closeSync, readFileSync, unlinkSync } from "node:fs";
import { spawn } from "node:child_process";
import * as os from "./os";
import * as rpc from "./rpc";
import * as rpc_http from "./rpc_http";
import * as start_lock from "./start_lock";
import * as cli from "./cli";
import * as cli_help from "./cli_help";
import * as agent_mode from "./agent_mode";
import * as json from "./json";
import * as errors from "./errors";
import * as log from "./log";
import helpText from "../assets/help.txt" with { type: "text" };
import { specs as actionSpecs } from "./action";
import type { Preset } from "./keymap";
import { flock, n } from "./native_bridge";
import * as updates from "./updates";
import * as current_release from "./current_release";
import { testBuild } from "./build_assets";
import * as config from "./build_config";
import * as crash from "./crash";
import * as build_id from "./build_id";
import * as localeHost from "./locale_host";
import * as i18n from "./i18n";
import * as preferences from "./preferences";
import { Provider, adapter } from "./providers";
import type { Report } from "./machine_progress";
export const executable = build_id.executablePath(
  import.meta.filename,
  process.execPath,
  resolve(import.meta.dir, "../corgi"),
  process.env.CORGI_APP_EXE,
);
export const actionNames = (() => {
  const lines = ["Actions:"];
  for (const name of Object.keys(actionSpecs).filter(name => name !== "relaunch")) {
    if (Buffer.byteLength(lines.at(-1)!) + name.length + 2 > 80) lines.push("  " + name + ",");
    else lines[lines.length - 1] += " " + name + ",";
  }
  lines[lines.length - 1] = lines.at(-1)!.slice(0, -1) + ".";
  return lines.join("\n");
})();
const help = helpText.replace("\n\n\n\n", `\n\n${actionNames}\n\n`);

const provider = (value: string) => {
  const parsed = Provider.parse(value);
  if (!parsed) throw Error("Usage");
  return parsed;
};
export function providerAlias(argv0: string): Provider | null {
  return Provider.parse(basename(argv0));
}
export function paneId(value: string): number {
  if (!/^\+?\d+$/.test(value)) throw Error("InvalidCharacter");
  const pane = Number(value);
  if (!Number.isSafeInteger(pane) || pane > 0xffffffff) throw Error("Overflow");
  return pane;
}
/** Whether a daemon owns the socket: any reply, even an error, says so. `wait`
 * lets one that's starting or reloading finish. With `finished`, one
 * finishing an update an older build started is waited out too, and fails if
 * it doesn't finish. */
async function reachable(daemon: rpc_http.Client, wait = true, finished = false): Promise<boolean> {
  try {
    const hello = await daemon.discover(10_000, wait ? start_lock.wait_ms : 0, finished ? start_lock.wait_ms : 0);
    // XXX: Remove for next protocol bump.
    if (finished && "err" in hello && hello.err === "UpdateIncomplete") throw errors.fromReply(hello);
    return true;
  } catch (error) {
    if (["ENOENT", "ECONNREFUSED"].includes((error as NodeJS.ErrnoException).code ?? "")) return false;
    throw error;
  }
}
/** Starts this computer's daemon unless it answers. A failed start prints
 * the end of its log, unless `quiet`: a full-screen viewer's terminal has no
 * room for it. */
export async function ensureServer(
  daemon: rpc_http.Client,
  exe = executable,
  serve: string[] = [],
  quiet = false,
): Promise<void> {
  const path = daemon.socket;
  // A pane's daemon is running by definition. Starting one from inside it
  // would unlink the live socket and orphan every pane, and the new daemon
  // would inherit the environment of whatever ran here (an agent's tool).
  const pane = process.env.CORGI_PANE !== undefined,
    // XXX: Remove for next protocol bump. The older updater starting it
    // finishes it, and a pane's commands are answered meanwhile.
    finished = !pane && !serve.includes("--activating");
  if (await reachable(daemon, true, finished).catch(error => (pane ? false : Promise.reject(error)))) return;
  if (pane) throw Error("ServerUnreachableFromPane");
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const guard = openSync(start_lock.path(path), "a", 0o600),
    // Waiting on a daemon that's starting, any failure means not yet.
    answers = () => reachable(daemon, false, finished).catch(() => false);
  try {
    while (!flock(guard)) {
      if (await answers()) return;
      await Bun.sleep(20);
    }
    if (await reachable(daemon, false, finished)) return;
    try {
      unlinkSync(path);
    } catch {}
    const log = os.serverLogPath(path),
      fd = openSync(log, "a", 0o600);
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(exe, ["serve", ...serve], {
        detached: true,
        stdio: ["ignore", fd, fd],
        env: { ...process.env, CORGI_APP_EXE: exe, CORGI_MACHINE: undefined },
      });
      child.unref();
    } finally {
      closeSync(fd);
    }
    let exited = false;
    child.once("exit", () => {
      exited = true;
    });
    child.once("error", () => {
      exited = true;
    });
    const until = Date.now() + 10000;
    while (Date.now() < until && !exited) {
      if (await answers()) return;
      await Bun.sleep(20);
    }
    if (!quiet)
      try {
        process.stderr.write(readFileSync(log, "utf8").slice(-8192));
      } catch {}
    throw Error("ServerStartFailed");
  } finally {
    flock(guard, false);
    closeSync(guard);
  }
}
/** Bun warns that process.execve is experimental once an exec fails, on the
 * terminal of whatever ran Corgi. Drop that one warning; print the rest. */
let quietExecve = false;
function quietExecveWarning(): void {
  if (quietExecve) return;
  quietExecve = true;
  const listeners = process.listeners("warning");
  process.removeAllListeners("warning");
  process.on("warning", warning => {
    if (warning.name === "ExperimentalWarning" && warning.message.startsWith("process.execve")) return;
    for (const listener of listeners) listener.call(process, warning);
  });
}
/** What the daemon's reply to `op` says, in words. */
export function say(op: protocol.Op, reply: any): string {
  switch (op) {
    case "ping":
      return `running, pid ${reply.pid}\n`;
    case "recovery.save":
      return `saved ${reply.path}\n`;
    case "server.reload":
      return "reloaded\n";
    case "action":
      return `queued for viewer ${reply.viewer}\n`;
    case "headless.start":
      return `headless session ${reply.session} (${reply.provider})\n`;
    case "headless.list":
      return reply.sessions.length ? reply.sessions.map(headlessSession).join("") : "no headless sessions\n";
    case "headless.events":
      return (
        [
          ...reply.events.map(({ seq, event: { kind, ...rest } }: any) => `${seq} ${kind} ${json.stringify(rest)}`),
          ...reply.pending_requests.map(
            ({ id, ask }: any) => `pending ${id} ${ask.name}${ask.summary ? ": " + ask.summary : ""}`,
          ),
          `next ${reply.next_seq}`,
        ].join("\n") + "\n"
      );
    default:
      return "ok\n";
  }
}
function headlessSession(s: any): string {
  const attention = s.attention && s.attention !== "none" ? ", " + s.attention.replace("_", " ") : "",
    pending = s.pending_requests ? `, ${s.pending_requests} pending request${s.pending_requests === 1 ? "" : "s"}` : "";
  return `${s.provider} ${s.session ?? "starting"} ${s.state}${attention}${pending}\n`;
}
/** Commands that print the daemon's reply: in words, or as JSON with `--json`. */
const replies = ["ping", "shutdown", "checkpoint", "reload", "action", "onboard", "headless", "dev"];
/** Whether a command line asks for JSON: `--json` before any `--`. */
function asksJson(args: string[]): boolean {
  const end = args.indexOf("--");
  return (end === -1 ? args : args.slice(0, end)).includes("--json");
}
export async function run(args = process.argv.slice(2)): Promise<void> {
  localeHost.initialize(preferences.load().language);
  if (args[0] === "__trick") {
    if (args.length !== 2) throw Error("Usage");
    await (await import("./trick_runner")).run(resolve(args[1])).catch(error => {
      process.stderr.write(`trick: ${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    });
    return;
  }
  const path = os.socketPath(),
    daemon = new rpc_http.Client(path);
  if (args[0] === "__browser") {
    const paneBrowser = await import("./pane_browser");
    process.exitCode = await paneBrowser.run(args.slice(1), async (url, pane) => {
      await daemon.call("action", { name: "open-url", value: url, pane });
    });
    return;
  }
  if (args[0] === "machine") {
    const remote = await import("./machine_cli");
    await remote.manage(args.slice(1));
    return;
  }
  if (args[0] === "__machine-sync" || args[0] === "__machine-add") {
    const adding = args[0] === "__machine-add";
    if (args.length !== (adding ? 4 : 5)) throw Error("Usage");
    const cancellation = new AbortController();
    const abort = () => cancellation.abort(Error("MachineUpdateCancelled"));
    process.on("SIGTERM", abort);
    process.on("SIGINT", abort);
    try {
      (await import("./machine_build")).requireRevision(args.at(-1)!);
      const cli = await import("./machine_cli");
      const progress: Report = (message, extra) => {
        if (!cancellation.signal.aborted)
          process.stdout.write(JSON.stringify({ type: "progress", message, ...extra }) + "\n");
      };
      let changed = true;
      if (adding) await cli.add(args[1], args[2], "corgi", progress, cancellation.signal);
      else changed = await cli.synchronize(args[1], args[2], args[3], progress, cancellation.signal);
      process.stdout.write(JSON.stringify({ type: changed ? "ready" : "current" }) + "\n");
    } catch (error) {
      const message = errors.name(error) || (adding ? "Machine add failed" : "Machine update failed");
      process.stdout.write(JSON.stringify({ type: "error", message: message.slice(0, 1024) }) + "\n");
      throw error;
    } finally {
      process.off("SIGTERM", abort);
      process.off("SIGINT", abort);
    }
    return;
  }
  if (args[0] === "__machine-install-session") {
    // A release names its signed manifest, which goes beside it.
    const [, destination, basis, hash, revision, manifest = ""] = args;
    if ((args.length !== 5 && args.length !== 6) || !/^[a-f0-9]{64}$/.test(hash)) throw Error("Usage");
    (await import("./machine_build")).requireRevision(revision);
    const installer = await import("./machine_install");
    // The viewers this move leaves behind learn whose it was.
    const target = await installer.install(executable, destination, basis, manifest, process.env.CORGI_MOVED_BY);
    process.stdout.write("verifying\n");
    if (build_id.checksum(target) !== hash) throw Error("RemoteUpgradeVerificationFailed");
    await ensureServer(daemon, target);
    await installer.activate(daemon, target, build_id.current());
    const info = (await import("./machine_cli")).remoteInfo(target);
    process.stdout.write(json.stringify({ build_id: hash, runtime_id: build_id.current(), info }) + "\n");
    return;
  }
  if (args[0] === "__remote-info") {
    const activate = args.length === 3 && args[1] === "--activate" && args[2].length > 0;
    if (args.length !== 1 && !activate) throw Error("Usage");
    const remote = await import("./machine_cli");
    await ensureServer(daemon);
    if (activate) await (await import("./machine_install")).activate(daemon, executable, args[2]);
    process.stdout.write(json.stringify(remote.remoteInfo(executable)) + "\n");
    return;
  }
  if (args[0] === "__remote-bridge") {
    // For a viewer whose saved bridge an update or a reboot took away, or
    // that found no daemon; `--running` leaves one that isn't stopped.
    const running = args[1] === "--running",
      socket = args[running ? 2 : 1];
    if (args.length !== (running ? 3 : 2) || !socket?.startsWith("/")) throw Error("Usage");
    if (!running && socket === path) await ensureServer(daemon);
    const { nativeRoot } = await import("./native_paths");
    const bridge = nativeRoot + "/bin/corgi-remote-bridge";
    process.execve!(bridge, [bridge, socket], process.env as Record<string, string>);
  }
  if (args[0] === "__remote-image") {
    if (args.length !== 4 || !args[1].startsWith("/")) throw Error("Usage");
    const conn = new rpc.Connection(args[1], 10_000);
    try {
      if ((await conn.call("hello")).instance !== args[2]) throw Error("StaleConnection");
      const upload = await import("./image_upload");
      const bytes = await upload.receive(Bun.stdin.stream(), received => {
        process.stdout.write(json.stringify({ received }) + "\n");
      });
      const clipboard = await import("./host_clipboard");
      const path = clipboard.saveImage(dirname(args[1]) + "/paste", args[3], bytes, Date.now());
      process.stdout.write(json.stringify({ path }) + "\n");
    } finally {
      conn.close();
    }
    return;
  }
  if (args[0] === "__remote-run") {
    const remote = await import("./machine_cli");
    if (!args[1]?.startsWith("/") || !remote.remoteCommand(args.slice(2))) throw Error("Usage");
    process.env.CORGI_SOCKET = args[1];
    delete process.env.CORGI_MACHINE;
    delete process.env.CORGI_PANE;
    const machines = await import("./machines");
    // One timeout fails the connection: it's the slowest request's, as the local CLI allows.
    const conn = new rpc.Connection(args[1], rpc_http.longest_ms);
    try {
      machine_path.compatible(await conn.call("hello"));
      await remote.run(args[1], args.slice(2), conn);
    } finally {
      conn.close();
    }
    return;
  }
  // Every machine's, whichever CORGI_MACHINE names; it's JSON either way.
  const listing = agent_mode.flags(args).args.filter(arg => arg !== "--json");
  if (listing[0] === "list" && listing[1] === "--all-machines" && listing.length === 2) {
    const remote = await import("./machine_cli");
    await remote.all(path);
    return;
  }
  const accepts_machine =
    cli.handles(agent_mode.flags(args).args) ||
    ["attach", "open", "ping", "rpc", "action", "checkpoint", "shutdown"].includes(args[0] ?? "attach");
  const selected =
    args[0] === "--machine"
      ? args[1]
      : process.env.CORGI_PANE || !accepts_machine
        ? undefined
        : process.env.CORGI_MACHINE;
  if (args[0] === "--machine") {
    if (!selected) throw Error("Usage");
    args = args.slice(2);
  }
  if (selected && selected !== "local") {
    const machines = await import("./machines");
    let profile = machines.find(selected);
    const command = args[0] ?? "attach";
    if (command === "attach" || command === "open") {
      if (process.env.CORGI_PANE) throw Error("NestedCorgi");
      if ((command === "open" && args.length !== 2) || (command === "attach" && args.length > 1)) throw Error("Usage");
      const client = await import("./client");
      await client.attachMachines(path, selected, command === "open" ? args[1] : null, () =>
        ensureServer(daemon, executable, [], true),
      );
    } else {
      const remote = await import("./machine_cli");
      if (!remote.remoteCommand(args)) throw Error("UnsupportedRemoteCommand");
      profile = (await (await import("./machine_update")).prepare(profile, { interactive: true })) ?? profile;
      const mode = agent_mode.flags(args);
      const command = cli.handles(mode.args)
        ? [
            agent_mode.enabled(mode.flag, process.env, process.stdout.isTTY === true) ? "--agent" : "--no-agent",
            ...mode.args,
          ]
        : args;
      process.exitCode = await machines.execute(profile, command);
    }
    return;
  }
  if (args[0] === "__opencode2") {
    await (await import("./providers/opencode2/worker")).run();
    return;
  }
  // A file in a pane of its own, which clicking its name opens.
  if (args[0] === "__view") {
    await (await import("./file_pane")).run(args.slice(1));
    return;
  }
  // The Corgi prompt as a pane of its own, which the prompt card opens.
  if (args[0] === "__chat") {
    await (await import("./prompt_pane")).run(args.slice(1));
    return;
  }
  const original = args,
    alias = providerAlias(os.processArgs(process.pid)?.argv[0] ?? process.argv[0]);
  // Agent mode covers the control CLI and help; a provider alias keeps its own flags.
  const choice = agent_mode.flags(args),
    accountHelp =
      ["account", "integration"].includes(choice.args[0]) &&
      (cli.asksHelp(choice.args) ||
        choice.args[1] === "help" ||
        (choice.args[0] === "integration" && choice.args.length === 1)),
    controls = !alias && (cli.handles(choice.args) || ["help", "--help", "-h"].includes(choice.args[0]) || accountHelp);
  if (controls) args = choice.args;
  const agent = controls && agent_mode.enabled(choice.flag, process.env, process.stdout.isTTY === true);
  const command = args[0] ?? "attach";
  // A provider owns its flags; help returns before Corgi starts any command.
  const own = alias || command.startsWith("__") ? [] : command === "agent" ? args.slice(0, 2) : args;
  if (!alias && (cli.asksHelp(own) || command === "help")) {
    const humanHelp = agent ? help : cli_help.main().replace("\n\n\n\n", `\n\n${actionNames}\n\n`);
    const commandHelp = agent ? cli.help : cli.localizedHelp();
    const topic = (command === "help" ? args.slice(1) : args).filter(arg => arg !== "--help" && arg !== "-h");
    // Agents get the full reference; people get the overview, which points to it.
    const reference = humanHelp + "\n" + commandHelp + (await import("./machine_cli")).help;
    switch (topic[0]) {
      case "account": {
        const account = await import("./account_command");
        process.stdout.write(agent ? account.help : account.localizedHelp());
        break;
      }
      case "integration": {
        const integration = await import("./integration");
        process.stdout.write(agent ? integration.help : integration.localizedHelp());
        break;
      }
      case "--all":
        process.stdout.write(reference);
        break;
      default:
        if (topic.length) process.stdout.write(cli.helpFor(cli.handles(topic) ? commandHelp : humanHelp, topic, agent));
        else if (agent) process.stdout.write(reference);
        else process.stdout.write(cli_help.overview(process.stdout.isTTY === true && !process.env.NO_COLOR));
        if (topic[0] === "action") process.stdout.write("\n" + actionNames + "\n");
        break;
    }
    return;
  }
  if (
    !alias &&
    process.env.CORGI_PANE !== undefined &&
    (cli.handles(args) ||
      ["bugreport", "open", "onboard", "checkpoint", "action", "hook", "agent", "headless", "watch"].includes(command))
  )
    await updates.route(daemon, executable, original);
  const asJson = replies.includes(args[0]) && asksJson(args);
  if (asJson) args = args.filter(arg => arg !== "--json");
  const print = async <K extends protocol.Op>(op: K, ...rest: protocol.Arguments<K>) => {
    const reply = await daemon.call(op, ...rest);
    process.stdout.write(asJson ? json.stringify(reply) + "\n" : say(op, reply));
  };
  log.configure(alias ? "agent" : command);
  quietExecveWarning();
  // Daemon only: native messages go to server.log, and terminals learn the providers' programs.
  if (command === "serve" || command === "__handoff") {
    delete process.env.CORGI_DEV_ROOT;
    delete process.env.CORGI_DEV_BUN;
    delete process.env.CORGI_NO_REMOTE_UPDATE;
    n.native_log_stderr(true);
    (await import("./detection")).configureNative();
  }
  if (["serve", "__handoff", "attach", "--no-update", "__viewer-test"].includes(command))
    try {
      crash.init(command === "serve" || command === "__handoff" ? "daemon" : "viewer");
    } catch (error) {
      console.error("crash reports are off:", error);
    }
  if (await updates.internal(args, executable)) return;
  if (alias) {
    const integration = await import("./integration");
    await integration.launch(alias, args, daemon);
  }
  if (cli.handles(args)) {
    try {
      await cli.run(daemon, args, agent);
    } catch (error) {
      cli.failure(error instanceof Error ? error.message : String(error), 2, args);
    }
    return;
  }
  switch (command) {
    case "--version":
      process.stdout.write(`corgi ${config.releaseVersion} (${config.releaseCommit})\n`);
      return;
    case "bugreport": {
      const asked = args[1] === "--full";
      if (args.length > (asked ? 2 : 1)) throw Error("Usage");
      process.stdout.write(await (await import("./bug_report")).command(daemon, asked));
      return;
    }
    case "licenses":
      if (args.length !== 1) throw Error("Usage");
      process.stdout.write((await import("./licenses")).text);
      return;
    case "serve": {
      await updates.hold(executable);
      const { Server } = await import("./server");
      const server = new Server(path, executable, build_id.current());
      server.onShutdown = () => process.exit(0);
      (await import("./pane_browser")).install(current_release.path(executable), executable, path);
      // XXX: Remove for next protocol bump.
      server.older_updater = args[1] === "--activating";
      await server.run();
      return;
    }
    case "start":
      if (args[1] !== "--update-routed") await updates.startup(daemon, executable, ["start"]);
      await ensureServer(daemon);
      return;
    case "__update-start":
      // XXX: Remove for next protocol bump. An older build's updater runs this
      // bare, then checks the daemon in with JSON lines; a newer one passes
      // `--http`, and the daemon needn't wait for it.
      await ensureServer(daemon, executable, args[1] === "--http" ? [] : ["--activating"]);
      return;
    case "attach":
    case "--no-update": {
      if (process.env.CORGI_PANE) throw Error("NestedCorgi");
      if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error("TerminalRequired");
      if (args[1] !== "--update-routed")
        await updates.startup(daemon, executable, ["attach"], command === "--no-update");
      await ensureServer(daemon);
      await (await import("./state_report")).showRepairs(path);
      const client = await import("./client");
      // `--machine local` is the local viewer alone.
      // A daemon that dies under the viewer is started again.
      const restart = () => ensureServer(daemon, executable, [], true);
      if (selected === "local") await client.attachLocal(path, restart);
      else await client.attach(path, null, restart);
      return;
    }
    case "open": {
      const routed = args[1] === "--update-routed",
        rest = args.slice(routed ? 2 : 1);
      if (rest.length !== 1) throw Error("Usage");
      const folder = cli.directory(rest[0]);
      if (process.env.CORGI_PANE !== undefined) {
        await daemon.call("action", { name: "open", value: folder, pane: paneId(process.env.CORGI_PANE) });
        return;
      }
      if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error("TerminalRequired");
      if (!routed) await updates.startup(daemon, executable, ["open", folder]);
      await ensureServer(daemon);
      await (await import("./state_report")).showRepairs(path);
      try {
        crash.init("viewer");
      } catch (error) {
        console.error("crash reports are off:", error);
      }
      const client = await import("./client");
      await client.attach(path, folder, () => ensureServer(daemon, executable, [], true));
      return;
    }
    case "onboard": {
      if (args.length !== 1) throw Error("Usage");
      if (process.env.CORGI_PANE !== undefined) {
        const pane = paneId(process.env.CORGI_PANE);
        await print("action", { name: "onboard", pane });
        return;
      }
      if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error("TerminalRequired");
      await ensureServer(daemon);
      try {
        crash.init("viewer");
      } catch (error) {
        console.error("crash reports are off:", error);
      }
      const client = await import("./client");
      await client.onboard(path, () => ensureServer(daemon, executable, [], true));
      return;
    }
    case "__viewer-test": {
      if (!testBuild) throw Error("UnknownCommand");
      const client = await import("./client");
      await client.test(path, args[1] === "--pool");
      return;
    }
    case "ping":
      await print("ping");
      return;
    case "shutdown": {
      const reply = await daemon.call("shutdown");
      for (let i = 0; i < 500; i++) {
        // A daemon on its way out may take a connection and drop it.
        if (!(await reachable(daemon).catch(() => false)))
          return void process.stdout.write(asJson ? json.stringify(reply) + "\n" : "stopped\n");
        await Bun.sleep(10);
      }
      throw Error("ShutdownTimedOut");
    }
    case "checkpoint":
      await print("recovery.save");
      return;
    case "reload":
      if (args.length > 2) throw Error("Usage");
      await print("server.reload", { executable: args[1] ?? executable });
      return;
    case "__handoff": {
      await updates.hold(executable);
      const handoff = await import("./persist/handoff");
      // Running panes' BROWSER names the helper, which now runs this release.
      (await import("./pane_browser")).install(current_release.path(executable), executable, path);
      await handoff.importAndRun(path, executable, Number(args[1]), Number(args[2]));
      return;
    }
    case "__herdr_import": {
      const importer = await import("./import");
      await importer.importBridge(args.slice(1));
      return;
    }
    case "rpc": {
      if (args.length !== 2) throw Error("Usage");
      // Sent as typed, so it reaches any daemon version.
      process.stdout.write(json.stringify(await daemon.post(json.parse(args[1]))) + "\n");
      return;
    }
    case "action": {
      // A trailing `--viewer ID` picks the viewer; a VALUE may itself look like a flag.
      const viewer = args.length >= 4 && args.at(-2) === "--viewer" ? Number(args.at(-1)) : null,
        rest = viewer === null ? args : args.slice(0, -2);
      if (rest.length < 2 || (viewer !== null && !(Number.isInteger(viewer) && viewer > 0))) throw Error("Usage");
      await print("action", { name: rest[1], value: rest[2] ?? "", ...(viewer === null ? {} : { viewer }) });
      return;
    }
    case "which": {
      if (args.length !== 2) throw Error("Usage");
      const d = await import("./discovery"),
        p = provider(args[1]);
      await d.ready([p]);
      const stub = d.stubOf(p);
      // What Corgi runs; a stub isn't the agent, as running it installs the agent first.
      if (stub) {
        process.stderr.write(`corgi: ${adapter(p).name} isn't installed; ${stub} installs it the first time it runs\n`);
        process.exitCode = 1;
        return;
      }
      process.stdout.write((await d.resolve(p)) + "\n");
      return;
    }
    case "keys": {
      const bindings = await import("./bindings");
      if (args.length > 2 || (args[1] && !["corgi", "tmux", "herdr", "cmux"].includes(args[1]))) throw Error("Usage");
      process.stdout.write(bindings.writeTable(args[1] ? [args[1] as Preset] : undefined));
      return;
    }
    case "hook": {
      if (args.length !== 2) throw Error("Usage");
      try {
        const integration = await import("./integration");
        await integration.hook(provider(args[1]), daemon);
      } catch {}
      return;
    }
    case "integration": {
      const integration = await import("./integration"),
        reference = agent ? integration.help : integration.localizedHelp(),
        words = args.slice(1),
        at = words.indexOf("--account"),
        account = at >= 0 ? (words[at + 1] ?? "") : null;
      if (at >= 0) words.splice(at, 2);
      const [op, name, ...rest] = words;
      if (op === undefined || op === "help" || cli.asksHelp(args)) return void process.stdout.write(reference);
      if (
        (op !== "status" && op !== "install" && op !== "uninstall") ||
        rest.length ||
        account === "" ||
        (name !== undefined && !Provider.parse(name))
      ) {
        process.stderr.write(reference);
        process.exitCode = 2;
        return;
      }
      if (!(await integration.command(op, name === undefined ? null : provider(name), account))) process.exitCode = 1;
      return;
    }
    case "account": {
      const account = await import("./account_command");
      process.exitCode = await account.command(args.slice(1), agent);
      return;
    }
    case "__account_agent": {
      const command: unknown = JSON.parse(args[1]);
      if (!Array.isArray(command) || !command.length || !command.every(s => typeof s === "string") || !command[0])
        throw Error("Usage");
      const integration = await import("./integration");
      await integration.launch(provider(args[2]), args.slice(3), daemon, command);
      return;
    }
    case "agent": {
      if (args.length < 2) throw Error("Usage");
      const integration = await import("./integration");
      await integration.launch(provider(args[1]), args.slice(2), daemon);
      return;
    }
    case "headless": {
      const op = args[1];
      if (op === "start") {
        if (args.length < 4 || args.length % 2) throw Error("Usage");
        let workspace: number | null = null,
          account: string | undefined;
        for (let i = 4; i < args.length; i += 2) {
          const value = args[i + 1];
          if (!value || value.startsWith("--")) throw Error("Usage");
          switch (args[i]) {
            case "--workspace":
              if (workspace !== null || !/^[1-9]\d*$/.test(value)) throw Error("Usage");
              workspace = Number(value);
              break;
            case "--account":
              if (account !== undefined) throw Error("Usage");
              account = resolve(value);
              break;
            default:
              throw Error("Usage");
          }
        }
        await ensureServer(daemon);
        await print("headless.start", {
          provider: provider(args[2]),
          prompt: args[3],
          cwd: process.cwd(),
          workspace,
          ...(account !== undefined ? { account } : {}),
        });
      } else if (op === "list") await print("headless.list");
      else if ((op === "stop" && args.length === 4) || (op === "events" && (args.length === 4 || args.length === 5)))
        await print(`headless.${op}`, {
          provider: provider(args[2]),
          session: args[3],
          ...(op === "events" ? { after: BigInt(args[4] ?? 0) } : {}),
        });
      else if (op === "send" && args.length === 5)
        await print("headless.send", {
          provider: provider(args[2]),
          session: args[3],
          input: json.parse(args[4]),
        });
      else throw Error("Usage");
      return;
    }
    case "dev": {
      await ensureServer(daemon);
      const hello = await daemon.call("hello");
      const sourceChanged = config.sourceHash && hello.source_hash && config.sourceHash !== hello.source_hash;
      if (sourceChanged || hello.build_id !== build_id.current()) await daemon.reload(executable);
      if (process.env.CORGI_PANE !== undefined)
        await print("action", { name: "relaunch", value: executable, pane: paneId(process.env.CORGI_PANE) });
      else {
        const c = await import("./client");
        await c.attach(path);
      }
      return;
    }
    case "update":
      await updates.command(args.slice(1), daemon, executable);
      return;
    case "watch": {
      // Never starts a daemon: one that isn't running is what it reports.
      if (args.length !== 2 || args[1] !== "--json") throw Error("Usage");
      const watch = await import("./watch");
      await watch.command(path);
      return;
    }
    case "usage": {
      // Never starts a daemon either; one that isn't running has no readings.
      if (args.length !== 2 || args[1] !== "--json") throw Error("Usage");
      const usage = await import("./usage_report");
      await usage.command(daemon);
      return;
    }
    default:
      throw Error("UnknownCommand");
  }
}
/** What corgi prints when the command line `args` failed with `error`. */
export function failure(args: string[], error: unknown): string {
  const name = errors.name(error) ?? String(error);
  const reply = errors.reply(error);
  const detail =
    name === "MachineUpdateFailed" && reply && "detail" in reply && typeof reply.detail === "string"
      ? reply.detail
      : null;
  if (replies.includes(args[0]) && asksJson(args)) {
    const lines = name === "Usage" ? cli.usage(help, args).map(line => line.trim()) : [];
    const busy = protocol.busy(errors.reply(error));
    return (
      json.stringify({
        ok: false,
        err: name,
        ...(lines.length ? { usage: lines } : {}),
        ...(busy ? { busy } : {}),
        ...(detail ? { detail } : {}),
      }) + "\n"
    );
  }
  switch (name) {
    case "Usage": {
      const lines = cli.usage(help, args);
      if (!lines.length) return "corgi: usage: see corgi --help\n";
      if (args[0] === "action") lines.push("", actionNames);
      return `corgi: usage:\n${lines.join("\n")}\n`;
    }
    case "MachineUpdateFailed":
      return detail ? `corgi: machine update failed:\n${detail}\n` : `corgi: ${name}\n`;
    case "UnknownCommand":
      return `corgi: unknown command ${args[0]}; see corgi --help\n`;
    case "ProviderOnDemand": {
      const agent = Provider.parse(args[2] ?? "");
      return `corgi: ${agent ? adapter(agent).name : "the agent"} installs the first time it runs; start it once in a pane\n`;
    }
    case "ServerUnreachableFromPane":
      return `corgi: can't reach the Corgi server at ${os.socketPath()}, and won't start one from inside a Corgi pane.\n`;
    case "IncompatibleViewerProtocol":
    case "UnsupportedViewerProtocol":
      return `corgi: this viewer is incompatible with the server (requires viewer protocol ${protocol.viewer_version}). The server may have changed during a restart. Reattach using the same Corgi version as the server.\n`;
    // XXX: Remove for next protocol bump.
    case "UpdateIncomplete":
      return "corgi: the Corgi server is still finishing an update from an older version. If this keeps happening, run `corgi update` to finish it.\n";
    // XXX: Remove for next protocol bump.
    case "ServerRolledBack":
      return "corgi: the server rolled back to a version without WebSocket support. Reattach using the selected Corgi version; running shells and agents were preserved.\n";
    case "UnsupportedProtocol":
      return `corgi: this client uses runtime protocol ${protocol.version}, which the server does not support. Reload the server using this Corgi version, or use a matching client.\n`;
    case "UnsupportedManagementProtocol":
      return `corgi: this client uses management protocol ${protocol.management_version}, which the server does not support. Use a matching Corgi version to reload the server.\n`;
    case "ReloadBusy": {
      // Only the daemon knows what holds the reload; without its word, say no more than the name.
      const busy = protocol.busy(errors.reply(error));
      if (busy) return `corgi: the server can't reload while ${busyDoing(busy)}; try again in a moment.\n`;
      return `corgi: ${name}\n`;
    }
    default:
      return `corgi: ${name}\n`;
  }
}
/** What a busy daemon is in the middle of, in words. */
function busyDoing(busy: protocol.Busy): string {
  switch (busy.op) {
    case "account.signin":
      return "an account signs in";
    case "account.remove":
      return "an account is removed";
    case "worktree.add":
      return `Git adds the worktree ${busy.path}`;
    case "headless.start":
      return `a headless ${busy.provider} agent starts`;
  }
}
export function main(): void {
  const args = process.argv.slice(2);
  run(args).catch(error => {
    process.stderr.write(failure(args, error));
    if (process.env.CORGI_DEBUG) console.error(error);
    process.exitCode = errors.is(error, "Usage") || errors.is(error, "UnknownCommand") ? 2 : 1;
  });
}
if (import.meta.main) main();
