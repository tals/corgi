import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { resolve } from "node:path";
import * as config from "./build_config";

/** The installed artifact checksum used by the transfer protocol. */
export function checksum(executable: string): string {
  const hash = createHash("sha256");
  const fd = fs.openSync(executable, "r");
  try {
    const chunk = Buffer.allocUnsafe(512 * 1024);
    for (;;) {
      const bytes = fs.readSync(fd, chunk);
      if (bytes === 0) break;
      hash.update(chunk.subarray(0, bytes));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

/** A source invocation has no build stamp. Track edits and removals without reading file contents. */
function checkoutId(): string {
  const root = fs.statSync(import.meta.dir, { bigint: true });
  let changed = root.ctimeNs;
  for (const entry of fs.readdirSync(import.meta.dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isDirectory() && (!entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts"))) continue;
    const stat = fs.statSync(resolve(entry.parentPath, entry.name), { bigint: true, throwIfNoEntry: false });
    if (stat && stat.ctimeNs > changed) changed = stat.ctimeNs;
  }
  return `source-${root.ino}-${changed}`;
}

let sourceId: string | undefined;
export function current(): string {
  return config.buildId || (sourceId ??= checkoutId());
}

export function executablePath(modulePath: string, processPath: string, sourcePath: string, override?: string): string {
  return modulePath.startsWith("/$bunfs/") ? processPath : (override ?? sourcePath);
}
/** The Corgi executable this process runs: the binary, or the checkout's `corgi` script. */
export function self(): string {
  return executablePath(
    import.meta.filename,
    process.execPath,
    resolve(import.meta.dir, "../corgi"),
    process.env.CORGI_APP_EXE,
  );
}
