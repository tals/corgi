import type { Installation } from "./machine_setup";
import * as ssh from "./ssh";
import { Remote, startup_ms } from "./daemon_transport";
import * as preferences from "./preferences";
import { createHash } from "node:crypto";
import { readFileSync, existsSync, openSync, closeSync, statSync } from "node:fs";
import { join, dirname, isAbsolute } from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import * as os from "./os";
import * as json from "./json";
import * as protocol from "./protocol";
import * as machine_path from "./machine_path";
import * as errors from "./errors";
import { flock } from "./native_bridge";
import { Connection } from "./rpc";
import * as imageUpload from "./image_upload";
import { validPort } from "./port_forwards";

export interface Forward {
  port: number;
  local?: number;
}
export interface Profile {
  name: string;
  target: string;
  executable: string;
  socket: string;
  home: string;
  bridge?: string;
  forwards?: Forward[];
}
export interface Info {
  remote_protocol: number;
  protocol: number;
  viewer_protocol: number;
  executable: string;
  socket: string;
  home: string;
  bridge?: string;
}
export const remote_protocol = 1;
export const catalogPath = () => join(dirname(preferences.path()), "remote/machines.json");
export function name(value: string): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,47}$/.test(value) || value === "local") throw Error("InvalidMachineName");
  return value;
}
export function target(value: string): string {
  if (!value || value.startsWith("-") || /[\s\x00-\x1f\x7f]/.test(value)) throw Error("InvalidSshTarget");
  return value;
}
function path(value: unknown): string {
  if (typeof value !== "string" || !isAbsolute(value) || /[\x00-\x1f\x7f]/.test(value))
    throw Error("InvalidRemotePath");
  return value;
}
export function info(value: unknown, expectedSocket = ""): Info {
  if (!value || typeof value !== "object") throw Error("InvalidRemoteInfo");
  const v = value as Record<string, unknown>;
  if (
    v.remote_protocol !== remote_protocol ||
    v.protocol !== protocol.version ||
    v.viewer_protocol !== protocol.viewer_version
  )
    throw Error("IncompatibleRemoteCorgi");
  const socket = path(v.socket);
  if (socket.includes(":") || (expectedSocket && socket !== expectedSocket)) throw Error("InvalidRemoteSocket");
  return {
    remote_protocol,
    protocol: protocol.version,
    viewer_protocol: protocol.viewer_version,
    executable: path(v.executable),
    socket,
    home: path(v.home),
    ...(v.bridge === undefined ? {} : { bridge: path(v.bridge) }),
  };
}
function parseForwards(value: unknown): Forward[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw Error("InvalidMachineCatalog");
  const seen = new Set<number>();
  const out: Forward[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw Error("InvalidMachineCatalog");
    const row = item as Record<string, unknown>;
    if (typeof row.port !== "number" || !validPort(row.port) || seen.has(row.port))
      throw Error("InvalidMachineCatalog");
    seen.add(row.port);
    if (row.local !== undefined && (typeof row.local !== "number" || !validPort(row.local)))
      throw Error("InvalidMachineCatalog");
    out.push(row.local === undefined ? { port: row.port } : { port: row.port, local: row.local });
  }
  return out.length ? out : undefined;
}
export function read(file = catalogPath()): Profile[] {
  if (!existsSync(file)) return [];
  const v: unknown = json.parse(readFileSync(file, "utf8"));
  if (
    !v ||
    typeof v !== "object" ||
    !("version" in v) ||
    v.version !== 1 ||
    !("machines" in v) ||
    !Array.isArray(v.machines)
  )
    throw Error("InvalidMachineCatalog");
  const names = new Set<string>();
  return v.machines.map((row: unknown) => {
    if (!row || typeof row !== "object") throw Error("InvalidMachineCatalog");
    const p = row as Record<string, unknown>;
    if (typeof p.name !== "string" || typeof p.target !== "string") throw Error("InvalidMachineCatalog");
    const forwards = parseForwards(p.forwards);
    const profile: Profile = {
      name: name(p.name),
      target: target(p.target),
      executable: path(p.executable),
      socket: path(p.socket),
      home: path(p.home),
      ...(p.bridge === undefined ? {} : { bridge: path(p.bridge) }),
      ...(forwards === undefined ? {} : { forwards }),
    };
    if (names.has(profile.name) || profile.socket.includes(":")) throw Error("InvalidMachineCatalog");
    names.add(profile.name);
    return profile;
  });
}
export function find(value: string): Profile {
  const profile = read().find(p => p.name === value);
  if (!profile) throw Error("UnknownMachine");
  return profile;
}
/** Holds the machine's update lock: one automatic update of it at a time from this computer. */
export async function updating(profile: Profile, signal?: AbortSignal): Promise<() => void> {
  const directory = dirname(catalogPath());
  os.privateDirectory(directory);
  const key = createHash("sha256")
    .update(JSON.stringify([profile.name, profile.target, profile.socket]))
    .digest("hex")
    .slice(0, 20);
  const fd = openSync(join(directory, `update-${key}.lock`), "a", 0o600);
  try {
    while (!flock(fd)) {
      signal?.throwIfAborted();
      await Bun.sleep(50);
    }
  } catch (error) {
    closeSync(fd);
    throw error;
  }
  return () => {
    flock(fd, false);
    closeSync(fd);
  };
}
export async function edit(change: (profiles: Profile[]) => Profile[], file = catalogPath()): Promise<void> {
  os.privateDirectory(dirname(file));
  const fd = openSync(file + ".lock", "a", 0o600);
  try {
    const until = Date.now() + 5000;
    while (!flock(fd)) {
      if (Date.now() >= until) throw Error("MachineCatalogBusy");
      await Bun.sleep(20);
    }
    const current = read(file);
    const next = change(current);
    if (next !== current) os.atomicWrite(file, json.stringify({ version: 1, machines: next }) + "\n");
  } finally {
    flock(fd, false);
    closeSync(fd);
  }
}
/** Forgets machine `name`; false when it wasn't saved. With `expected`,
 * only while the saved machine is still that one: one saved since under the
 * same name stays. Its daemon and agents keep running there. */
export async function remove(name: string, expected: Profile | null = null, file = catalogPath()): Promise<boolean> {
  let removed = false;
  await edit(profiles => {
    const saved = profiles.find(p => p.name === name);
    removed = !!saved && (!expected || sameMachine(saved, expected));
    return removed ? profiles.filter(p => p !== saved) : profiles;
  }, file);
  return removed;
}
/** Saves a manual port forward on machine `machineName`; false when the machine
 * isn't saved or changed since `expected`. With `keepExisting`, an existing
 * entry for the same port stays untouched so re-submitting doesn't unpin it. */
export async function saveForward(
  machineName: string,
  forward: Forward,
  expected: Profile | null = null,
  keepExisting = false,
  file = catalogPath(),
): Promise<boolean> {
  if (!validPort(forward.port) || (forward.local !== undefined && !validPort(forward.local)))
    throw Error("InvalidPort");
  const entry: Forward =
    forward.local === undefined ? { port: forward.port } : { port: forward.port, local: forward.local };
  let saved = false;
  await edit(profiles => {
    const machine = profiles.find(p => p.name === machineName);
    if (!machine || (expected && !sameMachine(machine, expected))) return profiles;
    saved = true;
    const list = machine.forwards ?? [];
    const index = list.findIndex(item => item.port === entry.port);
    if (index >= 0) {
      if (keepExisting) return profiles;
      const existing = list[index];
      if (existing.local === entry.local) return profiles;
      const next = [...list];
      next[index] = entry;
      return profiles.map(p => (p === machine ? { ...p, forwards: next } : p));
    }
    return profiles.map(p => (p === machine ? { ...p, forwards: [...list, entry] } : p));
  }, file);
  return saved;
}
/** Replaces saved forward `oldPort` with `forward` on machine `machineName` in
 * a single atomic catalog write; inserts `forward` if `oldPort` wasn't saved. */
export async function replaceForward(
  machineName: string,
  oldPort: number,
  forward: Forward,
  expected: Profile | null = null,
  file = catalogPath(),
): Promise<boolean> {
  if (!validPort(forward.port) || (forward.local !== undefined && !validPort(forward.local)))
    throw Error("InvalidPort");
  const entry: Forward =
    forward.local === undefined ? { port: forward.port } : { port: forward.port, local: forward.local };
  let saved = false;
  await edit(profiles => {
    const machine = profiles.find(p => p.name === machineName);
    if (!machine || (expected && !sameMachine(machine, expected))) return profiles;
    saved = true;
    const list = machine.forwards ?? [];
    const oldIndex = list.findIndex(item => item.port === oldPort);
    const filtered = list.filter(item => item.port !== oldPort && item.port !== entry.port);
    if (oldIndex >= 0) {
      const insertAt = list.slice(0, oldIndex).filter(item => item.port !== entry.port).length;
      filtered.splice(insertAt, 0, entry);
    } else {
      filtered.push(entry);
    }
    return profiles.map(p => (p === machine ? { ...p, forwards: filtered } : p));
  }, file);
  return saved;
}
/** Forgets a saved manual port forward on machine `machineName`; false when it wasn't saved. */
export async function removeForward(
  machineName: string,
  port: number,
  expected: Profile | null = null,
  file = catalogPath(),
): Promise<boolean> {
  let removed = false;
  await edit(profiles => {
    const machine = profiles.find(p => p.name === machineName);
    if (!machine || (expected && !sameMachine(machine, expected))) return profiles;
    const list = machine.forwards;
    if (!list?.some(item => item.port === port)) return profiles;
    removed = true;
    const next = list.filter(item => item.port !== port);
    return profiles.map(p => {
      if (p !== machine) return p;
      const { forwards: _drop, ...rest } = p;
      return next.length ? { ...rest, forwards: next } : rest;
    });
  }, file);
  return removed;
}
/** Whether two profiles reach the same machine; an upgrade moves only its executable. */
function sameMachine(a: Profile, b: Profile): boolean {
  return a.target === b.target && a.socket === b.socket && a.home === b.home;
}
export async function discover(
  host: string,
  installation: Installation,
  socket = "",
  signal?: AbortSignal,
): Promise<Info> {
  if (installation.info) return installation.info;
  const { executable, build_id } = installation;
  const args = build_id ? ["__remote-info", "--activate", build_id] : ["__remote-info"];
  const child = spawn(
    "ssh",
    [
      ...ssh.args(host, ssh.canPrompt()),
      socket ? ssh.command("env", [`CORGI_SOCKET=${socket}`, executable, ...args]) : ssh.command(executable, args),
    ],
    {
      stdio: ["inherit", "pipe", "inherit"],
      signal,
    },
  );
  let output = "";
  child.stdout!.on("data", (chunk: Buffer) => {
    output += chunk.toString();
    if (output.length > 65536) child.kill();
  });
  const code = await exited(child, build_id ? 600_000 : 120_000);
  if (code !== 0) throw Error("RemoteDiscoveryFailed");
  // A shell's startup banner is not part of the protocol.
  const line = output.trim().split("\n").at(-1) ?? "";
  return info(json.parse(line));
}
export async function execute(profile: Profile, args: string[]): Promise<number> {
  const child = spawn(
    "ssh",
    [...ssh.args(profile.target, true), ssh.command(profile.executable, ["__remote-run", profile.socket, ...args])],
    { stdio: "inherit" },
  );
  return exited(child);
}
/** Sends a pasted image over the pane-data master, which already logged in,
 * or on its own connection when the viewer's path is `fresh`. */
export async function image(
  profile: Profile,
  fresh: boolean,
  source: string,
  mime: string,
  instance: string,
  signal: AbortSignal,
  progress?: imageUpload.Progress,
): Promise<string> {
  if (statSync(source).size > imageUpload.max_bytes) throw Error("StreamTooLong");
  const bytes = readFileSync(source);
  if (bytes.length > imageUpload.max_bytes) throw Error("StreamTooLong");
  const child = spawn(
    "ssh",
    [
      ...ssh.args(profile.target, false, fresh, "data"),
      ssh.command(profile.executable, ["__remote-image", profile.socket, instance, mime]),
    ],
    { stdio: ["pipe", "pipe", "pipe"], signal },
  );
  const receipts = new imageUpload.Receipts(bytes.length, progress);
  let failure: unknown;
  child.stdout!.setEncoding("utf8");
  child.stdout!.on("data", (chunk: string) => {
    try {
      receipts.feed(chunk);
    } catch (error) {
      failure = error;
      child.kill();
    }
  });
  child.stderr!.resume();
  child.stdin!.on("error", () => {});
  child.stdin!.end(bytes);
  // A slow link takes as long as it takes, while receipts keep arriving.
  const code = await exited(child, 30_000, child.stdout!);
  if (failure) throw failure;
  if (code !== 0) throw Error("ImageUploadFailed");
  return receipts.finish();
}
/** `child`'s exit code. With a `timeout`, it's killed after that long, or
 * after that long without output on `activity` when one is given. */
function exited(child: ChildProcess, timeout?: number, activity?: NodeJS.ReadableStream): Promise<number> {
  return new Promise((resolve, reject) => {
    const expire = () =>
      setTimeout(() => {
        child.kill();
        reject(Error("RemoteTimedOut"));
      }, timeout);
    let timer = timeout === undefined ? null : expire();
    activity?.on("data", () => {
      if (!timer) return;
      clearTimeout(timer);
      timer = expire();
    });
    const done = () => {
      if (timer) clearTimeout(timer);
      timer = null;
    };
    child.once("error", error => {
      done();
      reject(error);
    });
    // The final path and receipts can still be buffered when the process exits.
    child.once("close", code => {
      done();
      resolve(code ?? 1);
    });
  });
}
export async function listing(profile: Profile | null, local: string): Promise<unknown> {
  const tunnel = profile ? new Remote(profile) : null;
  let conn: Connection | null = null;
  try {
    if (tunnel) await tunnel.open();
    let established = !profile;
    conn = new Connection(tunnel?.socket ?? local, { timeout_ms: () => (established ? 10_000 : startup_ms) });
    if (profile) machine_path.compatible(await conn.call("hello"));
    established = true;
    const result = await conn.call("session.list");
    return { machine: profile?.name ?? "local", ...result };
  } catch (error) {
    return { machine: profile?.name ?? "local", ok: false, err: errors.name(error) ?? "ConnectionFailed" };
  } finally {
    conn?.close();
    tunnel?.close();
  }
}
