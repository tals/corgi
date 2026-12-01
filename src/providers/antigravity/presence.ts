import { readdir, readlink, realpath } from "node:fs/promises";
import { dirname, basename, join } from "node:path";
import { run } from "../../subprocess";
import { directory, validSession } from "./config";

function uniqueLock(dir: string, files: Iterable<string>): string | null {
  const ids = new Set<string>();
  for (const path of files) {
    if (dirname(path) !== dir || !path.endsWith(".lock")) continue;
    const id = basename(path, ".lock");
    if (validSession(id)) ids.add(id);
  }
  return ids.size === 1 ? [...ids][0] : null;
}

/** Reads presence locks for each PID in one pass where the platform allows it. */
export async function selectedAll(
  pids: readonly number[],
  account: string,
): Promise<Map<number, string | null | undefined>> {
  const unique = [...new Set(pids.filter(pid => Number.isInteger(pid) && pid > 0))];
  const out = new Map<number, string | null | undefined>();
  if (!unique.length) return out;
  const dir = await realpath(join(directory(account), "presence")).catch((err: NodeJS.ErrnoException) =>
    err.code === "ENOENT" ? null : undefined,
  );
  if (!dir) {
    for (const pid of unique) out.set(pid, dir);
    return out;
  }
  if (process.platform === "linux") {
    await Promise.all(
      unique.map(async pid => {
        const proc = "/proc/" + pid + "/fd";
        try {
          const fds = await readdir(proc);
          const files = await Promise.all(
            fds.map(fd =>
              readlink(join(proc, fd)).catch((err: NodeJS.ErrnoException) => {
                // Descriptors can close between listing and reading them.
                if (err.code === "ENOENT") return "";
                throw err;
              }),
            ),
          );
          out.set(pid, uniqueLock(dir, files));
        } catch {
          out.set(pid, undefined);
        }
      }),
    );
    return out;
  }
  if (process.platform === "darwin") {
    const result = await run(["/usr/sbin/lsof", "-nP", "-p", unique.join(","), "-Fpn"], {
      timeout_ms: 2500,
      max_output: Math.min(4 * 1024 * 1024, Math.max(512 * 1024, unique.length * 128 * 1024)),
    }).catch(() => null);
    // lsof exits 1 when one requested PID exits before inspection, while still reporting the rest.
    if (!result || !("exited" in result.term) || (result.term.exited !== 0 && result.term.exited !== 1)) {
      for (const pid of unique) out.set(pid, undefined);
      return out;
    }
    const found = new Map<number, string[]>();
    let current: number | null = null;
    for (const line of result.stdout.toString().split("\n")) {
      if (line.startsWith("p")) {
        const pid = Number(line.slice(1));
        current = Number.isInteger(pid) && pid > 0 ? pid : null;
        if (current !== null && !found.has(current)) found.set(current, []);
      } else if (current !== null && line.startsWith("n")) {
        found.get(current)!.push(line.slice(1));
      }
    }
    for (const pid of unique) {
      const files = found.get(pid);
      out.set(pid, files === undefined ? undefined : uniqueLock(dir, files));
    }
    return out;
  }
  for (const pid of unique) out.set(pid, undefined);
  return out;
}

/** agy holds a presence/<conversation>.lock descriptor while that conversation is selected.
 * Null means no unique lock. Undefined means the process couldn't be inspected. */
export async function selected(pid: number, account: string): Promise<string | null | undefined> {
  return (await selectedAll([pid], account)).get(pid);
}
