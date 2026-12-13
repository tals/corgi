import { readFileSync, mkdirSync, renameSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { Runtime } from "../runtime";
import { atomicWrite } from "../os";
import { getLogger } from "../log";
import * as checkpoint from "./checkpoint";
import * as json from "../json";
import * as transfer from "./transfer";
import * as state_formats from "./state_formats";
import * as cold from "./cold";
const log = getLogger("checkpoint");
export { atomicWrite };
export function path(socket: string): string {
  const root = process.env.XDG_STATE_HOME ?? join(process.env.HOME ?? "/", ".local", "state");
  const standard = `/tmp/corgi-${process.getuid?.() ?? 0}/control.sock`;
  return join(
    root,
    "corgi",
    "recovery",
    socket === standard ? "recovery.json" : `runtime-${Bun.hash.wyhash(socket, 0n).toString(16)}.json`,
  );
}
export async function save(r: Runtime, socket: string): Promise<void> {
  const dest = path(socket);
  mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
  atomicWrite(dest, json.stringify(transfer.recovery(r, checkpoint.capture(r, false))));
}
/** Stage a private copy for the target's check. Only swap it in when the target is about to start. */
export function prepareRollback(socket: string, readable: readonly string[]) {
  if (readable.includes(state_formats.current)) return null;
  const source = path(socket);
  let original: string;
  try {
    original = readFileSync(source, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const bytes = transfer.exportRecovery(original, readable);
  if (bytes === null) return null;
  const staged = source + ".update-" + process.pid,
    backup = source + ".before-update";
  atomicWrite(staged, bytes);
  let installed = false;
  return {
    staged,
    install() {
      if (readFileSync(source, "utf8") !== original) throw Error("UpdateRuntimeChanged");
      atomicWrite(backup, original);
      renameSync(staged, source);
      installed = true;
    },
    restore() {
      if (installed && readFileSync(source, "utf8") === bytes) renameSync(backup, source);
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
