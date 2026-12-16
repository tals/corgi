import { createHash, createPublicKey, verify } from "node:crypto";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { homedir } from "node:os";
import { atomicWrite, max_path_bytes, processArgs, processCwd, processPath, socketPath } from "./os";
import * as resource_os from "./trackers/resource_os";
import * as start_lock from "./start_lock";
import { flock } from "./native_bridge";
import * as rpc_http from "./rpc_http";
import { testBuild } from "./build_assets";
import * as config from "./build_config";
import * as errors from "./errors";
import * as json from "./json";
import * as release_channel from "./release_channel";
import * as user_agent from "./user_agent";
import type { Channel } from "./release_channel";
import type { Failure } from "./state_report";
import type { Info as HandoffInfo } from "./persist/transfer";
export const abi = "1-a826bd22ebcdbe60";
const platforms = ["macos-aarch64", "linux-x86_64", "linux-aarch64"] as const;
export type Platform = (typeof platforms)[number];
export const platform: Platform =
  process.platform === "darwin" ? "macos-aarch64" : process.arch === "arm64" ? "linux-aarch64" : "linux-x86_64";
const parsePlatform = (name: string): Platform | null => platforms.find(p => p === name) ?? null;
export type Release = { version: string; commit: string; feed_url: string; public_key: string; test_mode: boolean };
type Target = { url: string; sha256: string; size: number };
type Manifest = {
  schema_version: number;
  version: string;
  commit: string;
  update_abi: string;
  targets: Partial<Record<Platform, Target>>;
};
// parse() rejects a manifest without this platform's target.
const own = (m: Manifest) => m.targets[platform]!;
export function release(exe: string): Release {
  const r = {
    version: config.releaseVersion,
    commit: config.releaseCommit,
    feed_url: config.updateURL,
    public_key: config.updatePublicKey,
    test_mode: false,
  };
  if (testBuild) {
    if (basename(dirname(dirname(exe))) === "releases") r.version = basename(dirname(exe));
    if (process.env.CORGI_TEST_UPDATE_URL) {
      r.feed_url = process.env.CORGI_TEST_UPDATE_URL;
      r.test_mode = true;
    }
    r.public_key = process.env.CORGI_TEST_UPDATE_KEY ?? "";
  }
  return r;
}
export function version(value: string): number[] {
  const stamp = /^(\d{8})T(\d{6})Z-([a-f0-9]{7,40})$/.exec(value);
  if (stamp) return [Number(stamp[1]), Number(stamp[2]), 0];
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value)) throw Error("InvalidReleaseVersion");
  const numbers = value.split(".").map(Number);
  if (numbers.some(n => !Number.isSafeInteger(n))) throw Error("InvalidReleaseVersion");
  return numbers;
}
export const compare = (a: string, b: string) => {
  const x = version(a),
    y = version(b);
  return Math.sign(x[0] - y[0] || x[1] - y[1] || x[2] - y[2]);
};
const read = (root: string, name: string): string | null => {
  try {
    const bytes = readFileSync(join(root, name));
    if (bytes.length > 1024 * 1024) throw Error("FileTooBig");
    return bytes.toString();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
};
type Pointer = "current" | "previous" | "staged" | "suppressed";
/** The release a pointer file names. Machine setup used to end them with a newline. */
const pointer = (root: string, name: Pointer): string | null => read(root, name)?.trim() ?? null;
const write = (root: string, name: string, value: string) => atomicWrite(join(root, name), value);
const remove = (root: string, name: string) => {
  try {
    unlinkSync(join(root, name));
  } catch {}
};
function privateDirectory(path: string) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.uid !== (process.getuid?.() ?? stat.uid)) throw Error("UnsafeDirectory");
  chmodSync(path, 0o700);
}
function executable(root: string, v: string) {
  version(v);
  return join(root, "releases", v, "corgi");
}
export function managed(rel: Release, exe: string): string | null {
  if (
    !rel.feed_url ||
    rel.public_key.length !== 64 ||
    basename(dirname(dirname(exe))) !== "releases" ||
    basename(dirname(exe)) !== rel.version
  )
    return null;
  const root = dirname(dirname(dirname(exe)));
  if (pointer(root, "current") === null) return null;
  privateDirectory(root);
  return root;
}
/** XXX: Remove for next protocol bump. Whether an updater is activating a
 * release of the install `exe` belongs to now: one holds its activation lock
 * until it has named a release current, or given up. */
export function activating(exe: string): boolean {
  const root = managed(release(exe), exe);
  if (root === null) return false;
  let fd: number;
  try {
    fd = openSync(join(root, "activation.lock"), "a", 0o600);
  } catch {
    return false;
  }
  try {
    if (!flock(fd)) return true;
    flock(fd, false);
    return false;
  } finally {
    closeSync(fd);
  }
}
/** XXX: Remove for next protocol bump. Reads which release the install `exe`
 * belongs to names current; null for a build no install manages. */
export function currentOf(exe: string): (() => string | null) | null {
  const root = managed(release(exe), exe);
  return root === null ? null : () => pointer(root, "current");
}
function fileIdentity(path: string) {
  try {
    const { dev, ino } = statSync(path, { bigint: true });
    return `${dev}:${ino}`;
  } catch {
    return null;
  }
}
function launcherScript(pid: number) {
  const script = processArgs(pid)?.argv[1];
  if (!script || script.startsWith("-")) return null;
  if (isAbsolute(script)) return fileIdentity(script);
  const cwd = processCwd(pid);
  return cwd && fileIdentity(join(cwd, script));
}
/** The daemon postpones reload during sign-in and sign-out. Standalone
 * commands hold the installation's activation lock until the edit finishes. */
let accountWriter: string | null = null;
export async function holdActivation(exe: string) {
  const root = managed(release(exe), exe);
  if (!root) return;
  const unlock = await setupLock(root, 3000);
  accountWriter = root;
  return {
    [Symbol.dispose]() {
      accountWriter = null;
      unlock();
    },
  };
}
/** The old launcher starts account commands that rewrite accounts.json directly.
 * Check only when changing its format, after the launcher has switched. */
export function canMigrateAccounts(exe: string): boolean {
  const rel = release(exe),
    root = managed(rel, exe);
  if (!root) return true;
  // A stopped rollback exports the file while this release is still current.
  if (pointer(root, "current") !== rel.version) return false;
  // The command already waited for old writers. Any launcher starting under
  // its lock can only select this release, even before the first account exists.
  if (root === accountWriter) return true;
  if (activating(exe)) return false;
  const releases = join(root, "releases"),
    launchers = [launcherOf(root), join(root, "bin", "corgi")].map(fileIdentity),
    shell = realpathSync("/bin/sh"),
    buffer = Buffer.alloc(max_path_bytes),
    processes = resource_os.inventory();
  if (processes.truncated) return false;
  for (const { pid, name } of processes.items) {
    if (pid === process.pid) continue;
    // On Linux a script's process name can be any symlink to the launcher.
    if (process.platform === "darwin" && name !== "corgi" && name !== "sh" && name !== "bash") continue;
    let other = processPath(pid, buffer);
    if (other === shell || name === "sh" || name === "bash") {
      // A launcher can have read current without reaching exec yet.
      const script = launcherScript(pid);
      if (script && launchers.includes(script)) return false;
      // If it exec'd while we read its arguments, check the binary below.
      other = processPath(pid, buffer);
    }
    if (!other || other === exe || dirname(dirname(other)) !== releases) continue;
    const args = processArgs(pid)?.argv;
    if (!args) return false;
    const command = args[args[1] === "--machine" ? 3 : 1];
    if (command === "account" || command === "serve" || command === "__handoff") return false;
  }
  return true;
}
/** The channel the installation at `root` follows: stable without a choice,
 * or with one a newer release named. */
export function channelOf(root: string): Channel {
  return release_channel.parse(read(root, "channel")?.trim() ?? "") ?? "stable";
}
/** Has the installation at `root` follow `channel`, whose latest release is
 * `latest`, under the download lock. An update staged from the channel it
 * leaves goes, unless it's `latest`; the current release stays until `channel`
 * passes it. */
async function follow(root: string, channel: Channel, latest: string) {
  const stored = read(root, "channel");
  // A name this release doesn't know reads as stable, but isn't a choice of it.
  if ((stored === null ? "stable" : release_channel.parse(stored.trim())) === channel) return;
  const unlock = (await lock(root, "activation.lock", true))!;
  try {
    if (channel === "stable") remove(root, "channel");
    else write(root, "channel", channel);
    if (pointer(root, "staged") !== latest) {
      remove(root, "staged");
      prune(root, true);
    }
  } finally {
    unlock();
  }
  console.log(`Following the ${channel} channel.`);
}
/** The Omarchy plugin folder that installed the Corgi at `root`, as its
 * installer recorded it, or null. Corgi removes itself when that folder goes. */
export function pluginOf(root: string): string | null {
  const dir = read(root, "plugin")?.trim() ?? "";
  return isAbsolute(dir) ? dir : null;
}
/** Forgets the plugin that installed `root`, which then stays when it's gone. */
export function forgetPlugin(root: string): void {
  remove(root, "plugin");
}
/** The launcher's original path, independent of a later daemon's environment. */
export function launcherOf(root: string): string {
  const path = read(root, "launcher");
  return path !== null && isAbsolute(path) ? path : join(process.env.HOME || homedir(), ".local", "bin", "corgi");
}
/** Removes what an installation at `root` leaves outside it once it's gone: the installer's launcher. */
export function forget(root: string): void {
  try {
    const launcher = launcherOf(root);
    const text = readFileSync(launcher, "utf8"),
      roots = [root, existsSync(root) ? realpathSync(root) : root];
    if (
      text.includes('exec "$root/releases/$v/corgi"') &&
      roots.some(path => text.includes(`root='${path.replaceAll("'", "'\\''")}'`))
    )
      unlinkSync(launcher);
  } catch {}
}
async function lock(root: string, name: string, wait: boolean, signal?: AbortSignal): Promise<(() => void) | null> {
  const fd = openSync(join(root, name), "a", 0o600);
  while (!flock(fd)) {
    if (!wait || signal?.aborted) {
      closeSync(fd);
      if (signal?.aborted) throw signal.reason;
      return null;
    }
    await Bun.sleep(20);
  }
  return () => {
    flock(fd, false);
    closeSync(fd);
  };
}
export function parse(rel: Release, bytes: string, targetPlatform: Platform = platform): Manifest {
  const envelope = record(json.parse(bytes), ["payload", "signature"]);
  string(envelope, "payload");
  string(envelope, "signature");
  if (
    !/^[a-fA-F0-9]{64}$/.test(rel.public_key) ||
    typeof envelope.signature !== "string" ||
    !/^[a-fA-F0-9]{128}$/.test(envelope.signature)
  )
    throw Error("BadUpdateSignature");
  const key = createPublicKey({
    key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(rel.public_key, "hex")]),
    format: "der",
    type: "spki",
  });
  if (!verify(null, Buffer.from(envelope.payload), key, Buffer.from(envelope.signature, "hex")))
    throw Error("SignatureVerificationFailed");
  const m = record(json.parse(envelope.payload), ["schema_version", "version", "commit", "update_abi", "targets"]);
  integer(m, "schema_version", 32);
  for (const field of ["version", "commit", "update_abi"]) string(m, field);
  const targets = record(m.targets, null);
  if (!Object.hasOwn(targets, targetPlatform)) throw Error("MissingField");
  // Every platform reads one manifest, so one a later release adds is left alone.
  for (const key of Object.keys(targets).filter(key => parsePlatform(key) !== null)) {
    const target = record(targets[key], ["url", "sha256", "size"]);
    string(target, "url");
    string(target, "sha256");
    integer(target, "size", 64);
  }
  if (m.schema_version !== 1) throw Error("UnknownUpdateSchema");
  version(m.version);
  const t = m.targets?.[targetPlatform];
  if (
    !t ||
    !Number.isSafeInteger(t.size) ||
    t.size <= 0 ||
    t.size > 256 * 1024 * 1024 ||
    typeof t.sha256 !== "string" ||
    t.sha256.length !== 64
  )
    throw Error("InvalidUpdateTarget");
  secure(rel, t.url);
  return m as Manifest;
}
function record(value: unknown, fields: string[] | null): Record<string, any> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("UnexpectedToken");
  if (!fields) return value as Record<string, any>;
  for (const key of Object.keys(value)) if (!fields.includes(key)) throw Error("UnknownField");
  for (const key of fields) if (!Object.hasOwn(value, key)) throw Error("MissingField");
  return value as Record<string, any>;
}
function string(value: Record<string, any>, key: string): void {
  if (typeof value[key] !== "string") throw Error("UnexpectedToken");
}
function integer(value: Record<string, any>, key: string, bits: number): void {
  const item = value[key];
  if (typeof item !== "bigint" && (typeof item !== "number" || !Number.isInteger(item))) throw Error("UnexpectedToken");
  if (item < 0 || BigInt(item) >= 1n << BigInt(bits)) throw Error("Overflow");
}
function secure(rel: Release, url: string) {
  if (!url.startsWith("https://") && !(rel.test_mode && url.startsWith("http://127.0.0.1:")))
    throw Error("InsecureUpdateURL");
}
/** How long a feed request may go without a byte. A download takes as long
 * as the link needs. */
const stalled_ms = 60_000;
/** The body the feed serves at `url`, following redirects, in chunks of at
 * most `limit` bytes in all. Another host it redirects to sees only the release. */
async function* fetchChunks(
  rel: Release,
  url: string,
  limit: number,
  signal?: AbortSignal,
  agent = user_agent.bare(rel.version),
): AsyncGenerator<Uint8Array> {
  const stall = new AbortController(),
    both = signal ? AbortSignal.any([signal, stall.signal]) : stall.signal;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const moved = () => {
    clearTimeout(timer);
    timer = setTimeout(() => stall.abort(Error("UpdateDownloadStalled")), stalled_ms);
    // Like a fetch's own timeout, it keeps no process alive.
    timer.unref();
  };
  let origin = "";
  try {
    for (let redirect = 0; redirect < 10; redirect++) {
      secure(rel, url);
      const at = new URL(url).origin;
      origin ||= at;
      if (at !== origin) agent = user_agent.bare(rel.version);
      moved();
      const response = await fetch(url, { redirect: "manual", signal: both, headers: { "User-Agent": agent } });
      // A body that isn't read goes, rather than wait on its connection.
      const skip = () => response.body?.cancel().catch(() => {});
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const next = response.headers.get("location");
        await skip();
        if (!next) throw Error("UpdateSubprocessFailed");
        url = new URL(next, url).href;
        continue;
      }
      if (!response.ok || !response.body) {
        await skip();
        throw Error("UpdateSubprocessFailed");
      }
      if (Number(response.headers.get("content-length")) > limit) {
        await skip();
        throw Error("FileTooBig");
      }
      const reader = response.body.getReader();
      let size = 0;
      try {
        for (;;) {
          moved();
          const chunk = await reader.read();
          if (chunk.done) return;
          size += chunk.value.length;
          if (size > limit) throw Error("FileTooBig");
          yield chunk.value;
        }
      } finally {
        await reader.cancel();
      }
    }
    throw Error("UpdateSubprocessFailed");
  } finally {
    clearTimeout(timer);
  }
}
async function fetchBytes(
  rel: Release,
  url: string,
  limit: number,
  signal?: AbortSignal,
  agent?: string,
): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of fetchChunks(rel, url, limit, signal, agent)) chunks.push(chunk);
  return Buffer.concat(chunks);
}
/** Writes release target `t` to `path` as it downloads, checking its size and
 * hash on the way: a runtime never holds the binary in memory or reads it back. */
async function downloadTo(
  rel: Release,
  t: Target,
  path: string,
  signal?: AbortSignal,
  progress?: (bytes: number, total: number) => void,
): Promise<void> {
  const hash = createHash("sha256"),
    file = await open(path, "w", 0o700);
  let size = 0;
  try {
    for await (const chunk of fetchChunks(rel, t.url, t.size, signal)) {
      hash.update(chunk);
      size += chunk.length;
      for (let offset = 0; offset < chunk.length;)
        offset += (await file.write(chunk, offset, chunk.length - offset)).bytesWritten;
      progress?.(size, t.size);
    }
    await file.sync();
  } finally {
    await file.close();
  }
  if (size !== t.size || hash.digest("hex") !== t.sha256) throw Error("UpdateChecksumMismatch");
}
/** Whether `path` holds release target `t`, read a chunk at a time. */
async function holds(path: string, t: Target): Promise<boolean> {
  try {
    const hash = createHash("sha256");
    let size = 0;
    for await (const chunk of createReadStream(path)) {
      size += chunk.length;
      hash.update(chunk);
    }
    return size === t.size && hash.digest("hex") === t.sha256;
  } catch {
    return false;
  }
}
function verifyFile(path: string, t: Target): Buffer {
  const bytes = readFileSync(path);
  if (bytes.length !== t.size || createHash("sha256").update(bytes).digest("hex") !== t.sha256)
    throw Error("UpdateChecksumMismatch");
  return bytes;
}
/** The signed manifest of exact release `v` and its `target`, checked with the caller's existing update trust. */
export async function published(rel: Release, v: string, target: Platform, signal?: AbortSignal) {
  version(v);
  const bytes = (await fetchBytes(rel, `${rel.feed_url}/releases/${v}/manifest.json`, 1024 * 1024, signal)).toString();
  const m = parse(rel, bytes, target);
  if (m.version !== v) throw Error("WrongReleaseManifest");
  return { bytes, commit: m.commit, ...m.targets[target]! };
}
/** Fetch one exact signed release into `directory`, using the caller's existing update trust. */
export async function artifact(
  rel: Release,
  v: string,
  target: Platform,
  directory: string,
  signal?: AbortSignal,
  progress?: (bytes: number, total: number) => void,
): Promise<string> {
  const m = await published(rel, v, target, signal);
  atomicWrite(join(directory, "manifest.json"), m.bytes, 0o600);
  const file = join(directory, "corgi");
  await downloadTo(rel, m, file, signal, progress);
  return file;
}
/** Looks for a newer release on the installation's channel, or on `choice`,
 * and downloads and stages it when asked; false when another download holds
 * the lock and an automatic check gave way. A download from `choice` follows
 * it, once its feed answered; a check only looks. `terminals` are the ones
 * viewers ran in, which the check's User-Agent names. */
async function feed(
  rel: Release,
  root: string,
  download: boolean,
  explicit: boolean,
  signal?: AbortSignal,
  choice: Channel | null = null,
  terminals: readonly string[] = [],
): Promise<boolean> {
  const unlock = await lock(root, "download.lock", explicit);
  if (!unlock) return false;
  try {
    // What a download cut short by a crash or a handoff left.
    remove(root, "download.tmp");
    const channel = choice ?? channelOf(root),
      channelUrl = `${rel.feed_url}/channels/${channel}.json`;
    const agent = user_agent.full(rel.version, platform, terminals),
      bytes = (await fetchBytes(rel, channelUrl, 1024 * 1024, signal, agent)).toString(),
      m = parse(rel, bytes),
      current = pointer(root, "current");
    if (!current) throw Error("MissingInstalledVersion");
    if (choice && download) await follow(root, choice, m.version);
    // A check of another channel only says what it has.
    const followed = channel === channelOf(root);
    if (compare(m.version, current) <= 0) {
      const newer = `Corgi ${current} is newer than ${m.version}, the latest on ${channel}`;
      if (explicit)
        console.log(
          compare(m.version, current) === 0
            ? "Corgi is up to date."
            : followed
              ? `${newer}; it stays until ${channel} passes it.`
              : `${newer}.`,
        );
      return true;
    }
    const suppressed = pointer(root, "suppressed");
    if (!explicit && suppressed && compare(m.version, suppressed) <= 0) return true;
    // A stale feed doesn't take back a newer update, such as one the installer staged.
    const staged = pointer(root, "staged");
    if (followed && staged && compare(m.version, staged) < 0) return true;
    if (explicit)
      console.error(
        `Corgi ${m.version} is available${followed ? "" : ` on ${channel}`}.${download ? " Downloading…" : ""}`,
      );
    if (!download) return true;
    const dest = executable(root, m.version),
      dir = dirname(dest);
    // Already staged; activation verifies it before it runs.
    if (staged === m.version && existsSync(dest)) {
      remove(root, "last-error");
      return true;
    }
    // A release kept for rollback needn't download again.
    const present = await holds(dest, own(m));
    // The download lock keeps this file to one download at a time.
    const partial = join(root, "download.tmp");
    try {
      if (!present) await downloadTo(rel, own(m), partial, signal);
      const unlockActivation = await lock(root, "activation.lock", true, signal);
      try {
        // An install or activation may have overtaken the download.
        const current = pointer(root, "current"),
          staged = pointer(root, "staged");
        if (current === null) throw Error("MissingInstalledVersion");
        if (compare(m.version, current) > 0 && (staged === null || compare(m.version, staged) >= 0)) {
          privateDirectory(dir);
          // A viewer's copy of this release a kill cut short.
          rmSync(dest + ".partial", { force: true });
          if (!(await holds(dest, own(m)))) {
            // Changed since it was checked: the next check downloads it again.
            if (present) return true;
            // The verified download replaces a copy a full disk or a kill cut short.
            renameSync(partial, dest);
          }
          write(dir, "manifest.json", bytes);
          write(root, "staged", m.version);
        }
        remove(root, "last-error");
        prune(root, true);
      } finally {
        unlockActivation?.();
      }
    } finally {
      remove(root, "download.tmp");
    }
    return true;
  } finally {
    unlock();
  }
}
/** The daemon's `hello`, or null with none running; `finishing_ms` is how
 * long to wait out an update an older build started. */
async function hello(daemon: rpc_http.Client, finishing_ms?: number, wait_ms?: number): Promise<any | null> {
  try {
    const reply = await daemon.discover(10_000, wait_ms, finishing_ms);
    if ("err" in reply) throw errors.fromReply(reply);
    return reply;
  } catch (error) {
    if (["ENOENT", "ECONNREFUSED"].includes((error as NodeJS.ErrnoException).code ?? "")) return null;
    throw error;
  }
}
/** Pane commands follow their runtime even when another socket changes the install's current release. */
export async function route(daemon: rpc_http.Client, exe: string, args: string[]) {
  if (args[0]?.startsWith("__") || !managed(release(exe), exe)) return;
  let target: unknown;
  try {
    target = (await hello(daemon, 0))?.executable;
  } catch (error) {
    // XXX: Remove for next protocol bump. A daemon finishing an update an
    // older build started is a release that answers commands meanwhile.
    if (errors.is(error, "UpdateIncomplete")) return;
    throw error;
  }
  if (typeof target === "string" && target && target !== exe)
    process.execve!(target, [target, ...args], { ...process.env, CORGI_APP_EXE: target } as Record<string, string>);
}
function switchCurrent(root: string, v: string) {
  const old = pointer(root, "current");
  if (old === null) throw Error("MissingInstalledVersion");
  if (old !== v) {
    write(root, "previous", old);
    write(root, "current", v);
    prune(root);
  }
  if (pointer(root, "staged") === v) remove(root, "staged");
}
const runtimeLock = /^runtime-\d+\.lock$/;
let holding: number | null = null;
/** Keeps the release at `exe` from being pruned while this runtime runs it:
 * prune skips a release with a held `runtime-<pid>.lock`, and the kernel lets
 * go of the lock however the runtime exits. */
export async function hold(exe: string) {
  const root = managed(release(exe), exe);
  if (holding !== null || !root) return;
  const unlock = await lock(root, "releases.lock", true);
  try {
    if (!existsSync(exe)) throw Error("MissingInstalledVersion");
    const recovery = await import("./persist/recovery");
    recovery.register(root, socketPath());
    const file = join(dirname(exe), `runtime-${process.pid}.lock`),
      fd = openSync(file, "a", 0o600);
    if (!flock(fd)) {
      closeSync(fd);
      throw Error("ReleaseLockBusy");
    }
    holding = fd;
    process.once("exit", () => remove(dirname(file), basename(file)));
  } finally {
    unlock?.();
  }
}
/** Whether a runtime holds the release in `dir`. */
function runtimeHolds(dir: string): boolean {
  return readdirSync(dir).some(name => {
    if (!runtimeLock.test(name)) return false;
    const fd = openSync(join(dir, name), "r");
    try {
      if (!flock(fd)) return true;
      flock(fd, false);
      return false;
    } finally {
      closeSync(fd);
    }
  });
}
/** How long, and how many of, the releases viewers asked a machine for stay
 * for a viewer to switch it back to. */
const requested_ms = 14 * 86_400_000,
  requested_kept = 3;
/** Marks the release in `dir` as one a viewer asked this machine for. Only
 * prune reads it, so an install doesn't fail over it. */
export function requested(dir: string): void {
  try {
    write(dir, "requested", String(Date.now()));
  } catch {}
}
/** The releases in `dir` viewers asked for lately, newest first. */
function asked(dir: string): string[] {
  const since = Date.now() - requested_ms;
  return readdirSync(dir)
    .flatMap(v => {
      try {
        const at = Number(read(join(dir, v), "requested"));
        return at > since ? [{ v, at }] : [];
      } catch {
        return [];
      }
    })
    .sort((a, b) => b.at - a.at)
    .slice(0, requested_kept)
    .map(r => r.v);
}
/** Removes the releases nothing needs: all but the current one, the previous
 * one kept for rollback, a staged update, the ones viewers asked for lately
 * and any a runtime runs. Normally only older releases go; `downloads` says
 * the download lock is held too, so superseded downloads can go regardless
 * of version. */
export function prune(root: string, downloads = false) {
  try {
    const guard = openSync(join(root, "releases.lock"), "a", 0o600);
    try {
      if (!flock(guard)) return;
      const current = pointer(root, "current"),
        dir = join(root, "releases"),
        keep = [current, pointer(root, "previous"), pointer(root, "staged"), ...asked(dir)];
      if (current === null) return;
      for (const v of readdirSync(dir))
        try {
          // Throws for what isn't a release.
          const older = compare(v, current) < 0,
            path = join(dir, v);
          if (!keep.includes(v) && (older || downloads) && !runtimeHolds(path))
            rmSync(path, { recursive: true, force: true });
        } catch {
          // Not a release, or it couldn't go; a later prune tries again.
        }
    } finally {
      flock(guard, false);
      closeSync(guard);
    }
  } catch {}
}
function recordError(root: string, error: unknown) {
  // An installation removed meanwhile stays removed.
  if (!existsSync(join(root, "current"))) return;
  try {
    write(root, "last-error", error instanceof Error ? error.message : String(error));
  } catch {}
}
async function prepareCold(socket: string, target: string) {
  const accounts = await import("./account_files");
  const recovery = await import("./persist/recovery");
  const transfer = await import("./persist/transfer");
  const hasAccounts = existsSync(accounts.path()) || existsSync(accounts.statePath());
  const preferenceFiles = await import("./preference_files");
  const hasPreferences = existsSync(preferenceFiles.path()) || existsSync(preferenceFiles.configPath());
  const candidate =
    existsSync(recovery.path(socket)) || hasAccounts || hasPreferences ? await transfer.discover(target) : null;
  const checkpoint =
    candidate &&
    recovery.prepareRollback(
      socket,
      candidate.formats,
      undefined,
      candidate.account_formats || !hasAccounts ? undefined : accounts.projectYolo,
    );
  return {
    checkpoint,
    candidate,
    [Symbol.dispose]() {
      checkpoint?.[Symbol.dispose]();
    },
  };
}
/** Do not wait on our own start lock while probing for a daemon. */
async function guardStopped(daemon: rpc_http.Client, locks: DisposableStack) {
  const socket = daemon.socket;
  mkdirSync(dirname(socket), { recursive: true, mode: 0o700 });
  const guard = await start_lock.take(socket);
  if (guard === null) throw Error("UpdateRuntimeChanged");
  locks.defer(() => start_lock.release(guard));
  if (await hello(daemon, 0, 0)) throw Error("UpdateRuntimeChanged");
}

/** Even a live handoff changes the next executable for every stopped socket. */
async function stageSiblings(
  root: string,
  primary: string,
  target: string,
  candidate: HandoffInfo | null,
  files: DisposableStack,
) {
  const recovery = await import("./persist/recovery");
  const siblings = recovery.siblings(root, primary);
  if (!siblings.length) return [];
  const transfer = await import("./persist/transfer");
  const info = candidate ?? (await transfer.discover(target));
  if (!info || info.formats.includes(transfer.info().formats[0])) return [];
  const pending = [];
  for (const { socket, source } of siblings) {
    const daemon = new rpc_http.Client(socket);
    if (await hello(daemon)) continue;
    const copy = files.use(recovery.prepareRollback(socket, info.formats, source));
    if (await checkFile(socket, target, copy?.staged ?? source)) throw Error("UpdateCheckFailed");
    if (copy) pending.push({ daemon, copy });
  }
  return pending;
}
async function activate(
  root: string,
  daemon: rpc_http.Client,
  v: string,
  target: string,
  cold: Awaited<ReturnType<typeof prepareCold>> | null,
) {
  const handoff_rollback = await import("./persist/handoff_rollback");
  using files = new DisposableStack();
  const pending = await stageSiblings(root, daemon.socket, target, cold?.candidate ?? null, files);
  let switched = false;
  for (const { daemon: other, copy } of pending) {
    await guardStopped(other, files);
    copy.install();
    files.defer(() => {
      if (!switched) copy.restore();
    });
  }
  let rollbackFiles: DisposableStack | null = null;
  try {
    if (!cold) {
      try {
        await daemon.reload(target);
      } catch (error) {
        if ((await hello(daemon))?.executable !== target) throw error;
      }
    } else {
      // Release the primary socket before __update-start takes its own lock.
      {
        using locks = new DisposableStack();
        if (cold.checkpoint) await guardStopped(daemon, locks);
        rollbackFiles = handoff_rollback.prepareFiles(cold.candidate);
        cold.checkpoint?.install();
      }
      // An older release ignores --http; newer releases use it for check-in.
      const p = Bun.spawn([target, "__update-start", "--http"], {
        env: { ...process.env, CORGI_APP_EXE: target },
        stdin: "ignore",
        stdout: "ignore",
        stderr: "inherit",
      });
      if (await p.exited) throw Error("UpdateSubprocessFailed");
    }
    const h = await hello(daemon);
    if (!h) throw Error("UpdateRuntimeNotReady");
    if (h.executable !== target) throw Error("UpdateRuntimeChanged");
  } catch (error) {
    // Restore only when the old daemon definitely did not take the socket.
    if ((rollbackFiles || cold?.checkpoint) && (await hello(daemon))?.executable !== target) {
      try {
        cold?.checkpoint?.restore();
      } finally {
        rollbackFiles?.dispose();
      }
    }
    throw error;
  }
  switchCurrent(root, v);
  switched = true;
  remove(root, "check-failed");
}
/** Whether a person can answer at this terminal; a viewer in a Corgi pane would block its own runtime. */
const interactive = () => !!process.stdin.isTTY && !!process.stderr.isTTY && process.env.CORGI_PANE === undefined;
/** How long a release that turned down the state waits before it's tried again. */
const recheck_ms = 3600000;
/** Has the runtime that said `h` save its session, in the runtime protocol
 * it advertised: one from another release may speak another. */
export async function save(daemon: rpc_http.Client, h: { protocol?: number }) {
  const reply = json.object(await daemon.post({ op: "recovery.save", protocol: h.protocol }, 30_000));
  if (typeof reply.err === "string") throw errors.fromReply({ ...reply, err: reply.err });
}
const check_ms = 30000;
/** Has `target` load the state it would be handed, saved fresh when a
 * runtime runs. Only a release without the check is let through; one that
 * crashes, takes too long or answers something else has failed it. */
export async function check(
  daemon: rpc_http.Client,
  target: string,
  h: { protocol?: number } | null,
  limit_ms = check_ms,
): Promise<Failure | null> {
  if (h)
    try {
      await save(daemon, h);
    } catch {
      // The runtime saves on its own too; the check reads the last of those.
    }
  const recovery = await import("./persist/recovery");
  return checkFile(daemon.socket, target, recovery.path(daemon.socket), limit_ms);
}
async function checkFile(socket: string, target: string, path: string, limit_ms = check_ms): Promise<Failure | null> {
  let timed_out = false;
  const p = Bun.spawn([target, "__update-check", socket, path], {
      env: { ...process.env, CORGI_APP_EXE: target },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    }),
    timer = setTimeout(() => {
      timed_out = true;
      p.kill("SIGKILL");
    }, limit_ms);
  try {
    const [out, err, code] = await Promise.all([
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
      p.exited,
    ]);
    const report = await import("./state_report");
    if (timed_out)
      return report.failure({ error: "CheckTimedOut", why: `the check didn't finish in ${limit_ms / 1000}s` });
    let result: any = null;
    try {
      result = json.parse(out.trim().split("\n").at(-1) ?? "");
    } catch {}
    if (result?.ok === true && code === 0) return null;
    if (result?.ok === false) return report.failure(result);
    // Releases without this command report it only through stderr.
    if (
      code !== 0 &&
      /^(?:corgi: UnknownCommand|corgi: unknown command __update-check; see corgi --help)\r?$/m.test(err)
    )
      return null;
    return report.failure({
      error: "CheckFailed",
      why:
        code === 0
          ? "the check answered something other than a result"
          : `the check exited with status ${code}, without a result`,
    });
  } finally {
    clearTimeout(timer);
  }
}
type Turned = { version: string; at: number; shown: boolean };
function turnedDown(root: string): Turned | null {
  try {
    const v = json.parse(read(root, "check-failed") ?? "");
    return typeof v?.version === "string" && typeof v.at === "number" ? { ...v, shown: v.shown === true } : null;
  } catch {
    return null;
  }
}
/** Check the state the candidate will actually load. Report a rejection once per release. */
async function vetted(
  root: string,
  daemon: rpc_http.Client,
  current: string,
  candidate: string,
  target: string,
  h: { protocol?: number } | null,
  explicit: boolean,
  staged?: string,
) {
  const failure = staged ? await checkFile(daemon.socket, target, staged) : await check(daemon, target, h);
  if (!failure) return true;
  await refuse(root, current, candidate, failure, !!h, explicit);
  return false;
}
async function refuse(
  root: string,
  current: string,
  candidate: string,
  failure: Failure,
  running: boolean,
  explicit: boolean,
) {
  recordError(root, Error("UpdateCheckFailed"));
  const last = turnedDown(root),
    shown = last?.version === candidate && last.shown,
    show = (explicit || !shown) && interactive();
  write(root, "check-failed", json.stringify({ version: candidate, at: Date.now(), shown: shown || show }));
  if (show) await (await import("./state_report")).show({ kind: "turned_down", current, candidate, running }, failure);
}
async function confirmRestart(daemon: rpc_http.Client): Promise<boolean | null> {
  if (!interactive()) return null;
  await daemon.call("session.snapshot");
  process.stderr.write(
    "\n /ᐠ•ᴥ•ᐟ\\  An update is ready, but this session could not be moved safely.\n\nRestarting will stop ALL shells and agents in this runtime and disconnect\nits other viewers. Saved layout and output can be restored; running processes\nwill not survive.\n\nEnter / Esc: keep working     r: restart and update… ",
  );
  const raw = process.stdin.isRaw;
  process.stdin.setRawMode(true);
  process.stdin.resume();
  const restore = () => {
    process.stdin.setRawMode(raw);
    process.stdin.pause();
  };
  const cancel = () => {
    restore();
    process.exit(130);
  };
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(sig, cancel);
  let key: Buffer;
  try {
    key = await new Promise(resolve => process.stdin.once("data", resolve));
  } finally {
    restore();
    for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.off(sig, cancel);
  }
  process.stderr.write("\n");
  if (key.toString() !== "r") return false;
  process.stderr.write("Type restart to stop these processes and update: ");
  process.stdin.resume();
  const answer = await new Promise<string>(resolve => process.stdin.once("data", b => resolve(b.toString())));
  process.stdin.pause();
  return answer.trim() === "restart";
}
async function select(
  rel: Release,
  root: string,
  daemon: rpc_http.Client,
  allow: boolean,
  explicit: boolean,
  rollback: boolean,
): Promise<string> {
  const unlock = await lock(root, "activation.lock", explicit);
  try {
    let h = await hello(daemon);
    const current = pointer(root, "current");
    if (current === null) throw Error("MissingInstalledVersion");
    if (h && !h.executable) throw Error("RuntimeDoesNotSupportUpdates");
    const old = h?.executable || executable(root, current);
    if (!allow || !unlock) return old;
    const candidate = pointer(root, rollback ? "previous" : "staged") ?? (rollback ? null : current);
    if (candidate === null) return old;
    if (!rollback && compare(candidate, current) < 0) return old;
    const target = executable(root, candidate);
    if (target === old) {
      switchCurrent(root, candidate);
      return old;
    }
    const bytes = read(dirname(target), "manifest.json");
    if (bytes === null) throw Error("MissingReleaseManifest");
    const m = parse(rel, bytes);
    if (m.version !== candidate) throw Error("WrongReleaseManifest");
    verifyFile(target, own(m));
    if (h && !(h.server_pid > 0)) throw Error("UpdateRuntimeChanged");
    const deferred = h ? `deferred-${Bun.hash.wyhash(daemon.socket, 0n).toString(16)}-${h.server_pid}` : null;
    if (!explicit && deferred && read(root, deferred) === candidate) return old;
    const last = turnedDown(root);
    if (!explicit && last?.version === candidate && Date.now() - last.at < recheck_ms) return old;
    using cold = h ? null : await prepareCold(daemon.socket, target);
    if (!(await vetted(root, daemon, current, candidate, target, h, explicit, cold?.checkpoint?.staged))) {
      if (explicit) throw Error("UpdateCheckFailed");
      return old;
    }
    const transfer = await import("./persist/transfer");
    let safe = !h || h.update_abi === m.update_abi;
    if (safe || transfer.compatible(h)) {
      try {
        if (!safe) safe = (await transfer.discover(target)) !== null;
        if (safe) await activate(root, daemon, candidate, target, cold);
      } catch (error) {
        recordError(root, error);
        if (!h) throw error;
        // A core handoff never falls back to restarting the running session.
        if (transfer.compatible(h)) {
          if (deferred) write(root, deferred, candidate);
          if (explicit) throw error;
          return old;
        }
        // The runtime is still running; restarting would hand the same state to a cold start.
        if (errors.is(error, "InvalidCheckpoint")) {
          await refuse(
            root,
            current,
            candidate,
            {
              error: "InvalidCheckpoint",
              why: "the live session it was handed, after its saved copy passed the check (see server.log)",
              frames: [],
              state: {
                summary: "not recorded for a live handoff",
                items: [],
                repairs: [],
                recent: [],
                anonymized: "null",
              },
            },
            true,
            explicit,
          );
          if (explicit) throw Error("UpdateCheckFailed");
          return old;
        }
        safe = false;
      }
      if (safe) {
        if (rollback) write(root, "suppressed", current);
        return target;
      }
      h = await hello(daemon);
      if (h?.executable === target) return target;
    }
    const decision = h ? await confirmRestart(daemon) : null;
    if (decision) {
      const fresh = await hello(daemon);
      if (!fresh || fresh.server_pid !== h.server_pid) throw Error("UpdateRuntimeChanged");
      await save(daemon, h);
      const checkpoint = (await import("./persist/recovery")).path(daemon.socket);
      copyFileSync(checkpoint, checkpoint + ".before-update");
      await daemon.call("shutdown");
      let stopped = false;
      for (let i = 0; i < 100; i++) {
        // A runtime on its way out may take a connection and drop it.
        if (!(await hello(daemon).catch(() => null))) {
          stopped = true;
          break;
        }
        await Bun.sleep(50);
      }
      if (!stopped) throw Error("RuntimeDidNotStop");
      using restart = await prepareCold(daemon.socket, target);
      if (
        restart.checkpoint &&
        !(await vetted(root, daemon, current, candidate, target, null, explicit, restart.checkpoint.staged))
      )
        throw Error("UpdateCheckFailed");
      await activate(root, daemon, candidate, target, restart);
      if (rollback) write(root, "suppressed", current);
      return target;
    }
    if (decision !== null && deferred) write(root, deferred, candidate);
    if (explicit) {
      console.error(
        "Update remains downloaded. Keep working, or run corgi update from an outside terminal to choose a restart.",
      );
      throw Error("UpdateDeferred");
    }
    return old;
  } finally {
    unlock?.();
  }
}
/** Reruns `args` with the selected release; its first word is the command. */
export async function startup(daemon: rpc_http.Client, exe: string, args: string[], skip = false) {
  const rel = release(exe),
    root = managed(rel, exe);
  if (!root) return;
  let target: string;
  try {
    target = await select(rel, root, daemon, !skip && !existsSync(join(root, "auto-off")), false, false);
  } catch (error) {
    recordError(root, error);
    // XXX: Remove for next protocol bump. Asking again would wait as long again.
    if (errors.is(error, "UpdateIncomplete")) throw error;
    target = (await hello(daemon))?.executable ?? exe;
  }
  if (target !== exe)
    process.execve!(target, [target, args[0], "--update-routed", ...args.slice(1)], {
      ...process.env,
      CORGI_APP_EXE: target,
    } as Record<string, string>);
}
/** What `corgi update status` says about the install at `root`. */
export function state(root: string): string[] {
  const plugin = pluginOf(root);
  return [
    `Automatic updates: ${existsSync(join(root, "auto-off")) ? "off" : "on"}`,
    `Channel: ${channelOf(root)}`,
    ...(plugin ? [`Installed by the Omarchy plugin in ${plugin}; removing it removes Corgi`] : []),
    ...(["current", "staged", "previous", "suppressed"] as const).flatMap(name => {
      const v = pointer(root, name);
      return v === null ? [] : [`${name}: ${v}`];
    }),
    ...[read(root, "last-error")].flatMap(v => (v === null ? [] : [`last-error: ${v}`])),
  ];
}
export async function command(args: string[], daemon: rpc_http.Client, exe: string) {
  const rel = release(exe),
    root = managed(rel, exe);
  if (!root) {
    console.error("This is a development or unmanaged build. Install a release to enable updates.");
    throw Error("UnmanagedInstallation");
  }
  // A channel goes with an update, a check or a download.
  const at = args.indexOf("--channel");
  let choice: Channel | null = null;
  if (at >= 0) {
    choice = release_channel.parse(args[at + 1] ?? "");
    args = args.filter((_, i) => i !== at && i !== at + 1);
    if (!choice || args.length > 1 || (args.length === 1 && !["--check", "--download-only"].includes(args[0])))
      throw Error("Usage");
  }
  if (args.length === 2 && args[0] === "auto") {
    if (args[1] === "off") write(root, "auto-off", "off");
    else if (args[1] === "on") remove(root, "auto-off");
    else throw Error("Usage");
    return;
  }
  if (args.length === 1 && args[0] === "status") {
    for (const line of state(root)) console.error(line);
    const h = await hello(daemon);
    if (h) console.error(`running: ${h.release_version}`);
    return;
  }
  const rollback = args.length === 1 && args[0] === "rollback";
  if (args.length > 1 || (args.length === 1 && !rollback && !["--check", "--download-only"].includes(args[0])))
    throw Error("Usage");
  if (!rollback) await feed(rel, root, args.length === 0 || args[0] === "--download-only", true, undefined, choice);
  if (args.length === 1 && !rollback) return;
  if (rollback && !existsSync(join(root, "previous"))) throw Error("NoPreviousRelease");
  await select(rel, root, daemon, true, true, rollback);
  console.log("Corgi is ready.");
}
/** Downloads a newer release for the next launch to activate, as a runtime
 * running `exe` does about hourly while automatic updates are on; false when
 * another download was under way. A failure is kept for `corgi update
 * status`; one `signal` cut short isn't. `terminals` are its viewers'. */
export async function background(
  exe: string,
  signal: AbortSignal,
  terminals: readonly string[] = [],
): Promise<boolean> {
  const rel = release(exe),
    root = managed(rel, exe);
  if (!root || existsSync(join(root, "auto-off"))) return true;
  try {
    return await feed(rel, root, true, false, signal, null, terminals);
  } catch (error) {
    if (!signal.aborted) recordError(root, error);
    throw error;
  }
}
// The installer writes the launcher that runs the current release.
async function install(rel: Release, exe: string, root: string, manifest: string) {
  if (!isAbsolute(root)) throw Error("AbsoluteInstallPathRequired");
  privateDirectory(root);
  const unlock = await lock(root, "activation.lock", true);
  try {
    const current = pointer(root, "current");
    if (current !== null && compare(rel.version, current) <= 0) throw Error("AlreadyInstalled");
    const bytes = readFileSync(manifest, "utf8"),
      m = parse(rel, bytes);
    if (m.version !== rel.version || m.commit !== rel.commit) throw Error("WrongReleaseManifest");
    verifyFile(exe, own(m));
    const dest = executable(root, rel.version),
      dir = dirname(dest);
    privateDirectory(dir);
    try {
      verifyFile(dest, own(m));
    } catch {
      copyFileSync(exe, dest);
      chmodSync(dest, 0o700);
    }
    write(dir, "manifest.json", bytes);
    // Over an older installation it stages the release, as a background download would; the next launch activates it.
    if (current !== null) {
      const staged = pointer(root, "staged");
      if (staged === null || compare(staged, rel.version) < 0) write(root, "staged", rel.version);
      return;
    }
    write(root, "current", rel.version);
  } finally {
    unlock?.();
  }
}
/** The activation lock a machine install takes, waiting up to `wait_ms` for
 * another's, such as a second viewer's move of the same machine. */
export async function setupLock(root: string, wait_ms = 0): Promise<() => void> {
  const timeout = wait_ms > 0 ? AbortSignal.timeout(wait_ms) : undefined;
  const unlock = await lock(root, "activation.lock", !!timeout, timeout).catch(error => {
    if (timeout?.aborted) return null;
    throw error;
  });
  if (!unlock) throw Error("UpdateInProgress");
  return unlock;
}
/** Names release `v` current after a viewer moved the installation at `root`
 * to it, under the activation lock. A staged update it caught up with goes;
 * one newer stays for the next start. */
export function moved(root: string, v: string): void {
  const current = pointer(root, "current");
  if (current === null) throw Error("MissingInstalledVersion");
  if (current !== v) {
    write(root, "previous", current);
    write(root, "current", v);
  }
  try {
    const staged = pointer(root, "staged");
    if (staged !== null && compare(staged, v) <= 0) remove(root, "staged");
  } catch {}
  requested(join(root, "releases", v));
  // Viewers move a machine whose own updates are off too.
  prune(root);
}
export function verifyArtifact(exe: string, manifest: string): void {
  const rel = release(exe);
  const m = parse(rel, readFileSync(manifest, "utf8"));
  if (m.version !== rel.version || m.commit !== rel.commit) throw Error("WrongReleaseManifest");
  verifyFile(exe, own(m));
}
export async function internal(args: string[], exe: string): Promise<boolean> {
  switch (args[0]) {
    case "__handoff-info":
      if (args.length !== 1) throw Error("Usage");
      console.log(json.stringify((await import("./persist/transfer")).info()));
      return true;
    case "__update-info": {
      const r = release(exe);
      // Older setup clients request the installed artifact checksum without arguments.
      const hash = args[1] !== "--identity" && !(args[1] === "--if-changed" && args[2] === config.buildId);
      const installed = (await import("./machine_build")).describe(exe, { hash });
      let machine;
      if (process.env.CORGI_MACHINE_PROBE === "1") {
        const live = await new rpc_http.Client(installed.socket).discover(1000, 0, 0).catch(() => null);
        // Test releases share their bytes, so the release must match too.
        if (
          live &&
          "build_id" in live &&
          live.build_id === installed.runtime_id &&
          live.release_version === installed.version
        )
          machine = (await import("./machine_cli")).remoteInfo(exe);
      }
      console.log(JSON.stringify({ ...installed, platform, test_mode: r.test_mode, machine }));
      return true;
    }
    case "__machine-install": {
      if (args.length !== 4 && args.length !== 5) throw Error("Usage");
      if (args.length === 5) (await import("./machine_build")).requireRevision(args[4]);
      const target = await (
        await import("./machine_install")
      ).install(exe, args[1], args[2], args[3], process.env.CORGI_MOVED_BY);
      console.log(JSON.stringify({ executable: target }));
      return true;
    }
    case "__machine-receive": {
      if (args.length !== 4) throw Error("Usage");
      const transfer = await import("./machine_transfer_file");
      await transfer.receive(
        { readable: Bun.stdin.stream(), writable: new WritableStream({ write: bytes => transfer.write(1, bytes) }) },
        exe,
        args[1],
        args[2],
        args[3],
      );
      return true;
    }
    case "__update-check": {
      if (args.length !== 3) return false;
      const check = await import("./persist/check");
      console.log(json.stringify(await check.run(args[2], args[1], exe)));
      return true;
    }
    case "__install":
      if (args.length !== 3) return false;
      await install(release(exe), exe, args[1], args[2]);
      return true;
    default:
      return false;
  }
}
