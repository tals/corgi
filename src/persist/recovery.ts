import { closeSync, existsSync, openSync, readFileSync, readdirSync, lstatSync, renameSync, unlinkSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { Runtime } from "../runtime";
import { flock } from "../native_bridge";
import { atomicWrite, privateDirectory } from "../os";
import { getLogger } from "../log";
import * as checkpoint from "./checkpoint";
import * as json from "../json";
import * as transfer from "./transfer";
import * as state_formats from "./state_formats";
import * as cold from "./cold";
const log = getLogger("checkpoint");
export { atomicWrite };
const stateHome = () => resolve(process.env.XDG_STATE_HOME ?? join(process.env.HOME ?? "/", ".local", "state"));
export function path(socket: string, root = stateHome()): string {
  const standard = `/tmp/corgi-${process.getuid?.() ?? 0}/control.sock`;
  return join(
    root,
    "corgi",
    "recovery",
    socket === standard ? "recovery.json" : `runtime-${Bun.hash.wyhash(socket, 0n).toString(16)}.json`,
  );
}
/** The release pointer is shared by every socket in the installation. A hashed checkpoint name alone cannot identify its socket. */
export function register(root: string, socket: string) {
  const state = stateHome();
  const key = Bun.hash.wyhash(socket, 0n).toString(16);
  atomicWrite(join(root, "runtimes", key), json.stringify({ socket, state }));
}
export function siblings(root: string, socket: string) {
  const dir = join(root, "runtimes");
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap(key => {
    if (!/^[0-9a-f]{1,16}$/.test(key)) return [];
    let record: unknown;
    try {
      record = json.parse(readFileSync(join(dir, key), "utf8"));
    } catch (error) {
      if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const other = json.str(record, "socket"),
      state = json.str(record, "state");
    if (other === socket || !isAbsolute(other) || !isAbsolute(state) || Bun.hash.wyhash(other, 0n).toString(16) !== key)
      return [];
    const source = path(other, state);
    return existsSync(source) ? [{ socket: other, source }] : [];
  });
}

/** Serialize saves and rollback swaps. A start lock alone doesn't cover an existing writer. */
function writeLocked(source: string, write: () => void) {
  privateDirectory(dirname(source));
  const guard = openSync(source + ".lock", "a", 0o600);
  try {
    const until = performance.now() + 5000;
    while (!flock(guard)) {
      if (performance.now() >= until) throw Error("UpdateRuntimeChanged");
      Bun.sleepSync(10);
    }
    write();
  } finally {
    closeSync(guard);
  }
}

export async function save(r: Runtime, socket: string): Promise<void> {
  const dest = path(socket);
  const bytes = json.stringify(transfer.recovery(r, checkpoint.capture(r, false)));
  writeLocked(dest, () => atomicWrite(dest, bytes));
}

/** Corgi saves by rename. Track the file across a swap without retaining every socket's checkpoint in memory. */
function stamp(file: string) {
  const s = lstatSync(file, { bigint: true, throwIfNoEntry: false });
  return s && `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}`;
}

/** Stage a private copy for the target's check. Only swap it in when the target is about to start. */
export function prepareRollback(
  socket: string,
  readable: readonly string[],
  source = path(socket),
  project?: (runtime: ReturnType<typeof checkpoint.capture>) => void,
) {
  if (!project && readable.includes(state_formats.current)) return null;
  const original = stamp(source);
  if (!original) return null;
  const bytes = transfer.exportRecovery(readFileSync(source, "utf8"), readable, state_formats.history, project);
  if (bytes === null) return null;
  const staged = source + ".update-" + process.pid,
    backup = source + ".before-update";
  atomicWrite(staged, bytes);
  const projected = stamp(staged);
  let installed = false;
  return {
    staged,
    install() {
      writeLocked(source, () => {
        if (stamp(source) !== original) throw Error("UpdateRuntimeChanged");
        atomicWrite(backup, readFileSync(source));
        // A writer from an older build does not take the checkpoint lock.
        if (stamp(staged) !== projected || stamp(source) !== original) throw Error("UpdateRuntimeChanged");
        renameSync(staged, source);
        installed = true;
      });
    },
    restore() {
      if (!installed) return;
      writeLocked(source, () => {
        if (stamp(source) === projected) renameSync(backup, source);
      });
    },
    [Symbol.dispose]() {
      if (!installed) unlinkSync(staged);
    },
  };
}

/** Where the daemon records a load that repaired the saved session, for the next viewer to report. */
const repairedPath = (socket: string) => `${path(socket)}.repaired.json`;
/** Records that loading `state` took `repairs`; the latest one wins. */
export async function recordRepairs(socket: string, state: unknown, repairs: string[], executable: string) {
  if (!repairs.length) return;
  try {
    const { describe } = await import("./check"),
      { release } = await import("../updates");
    atomicWrite(
      repairedPath(socket),
      json.stringify({ release: release(executable).version, report: { state: { ...describe(state), repairs } } }),
    );
  } catch (error) {
    log.warn("could not record repaired session", { err: error });
  }
}
/** The repaired session the daemon recorded, once: taking it removes it. */
export function takeRepairs(socket: string): { release: string; report: unknown } | null {
  const file = repairedPath(socket);
  let value: any;
  try {
    value = json.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  } finally {
    try {
      unlinkSync(file);
    } catch {}
  }
  return typeof value?.release === "string" ? { release: value.release, report: value.report } : null;
}
export async function load(r: Runtime, socket: string, executable: string): Promise<boolean> {
  const source = path(socket);
  let bytes: string;
  try {
    bytes = readFileSync(source, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  const decoded = await cold.read(bytes, socket, executable);
  for (const repair of decoded.repairs) log.warn(repair);
  const repairs = [...decoded.repairs, ...(await checkpoint.restore(r, decoded.value, false, socket, executable))];
  if (decoded.discarded) repairs.push("discarded incompatible auxiliary state; restored the terminal core");
  await recordRepairs(socket, decoded.value, repairs, executable);
  if (decoded.migrated) {
    atomicWrite(`${source}.v${decoded.from}`, bytes);
    try {
      await save(r, socket);
    } catch (error) {
      log.error("could not rewrite recovery snapshot after migration", { source, err: error });
    }
  }
  return true;
}
