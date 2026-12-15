import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { nativeFiles, nativeHash } from "./build_assets";

/** Publishes a complete file at `destination` without replacing an existing
 * inode that a sibling process may already be loading or executing. */
export function publish(temp: string, destination: string): void {
  try {
    linkSync(temp, destination);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EEXIST") return;
    if (code === "EPERM" || code === "ENOTSUP" || code === "EXDEV") {
      if (!existsSync(destination)) renameSync(temp, destination);
      return;
    }
    throw error;
  } finally {
    try {
      unlinkSync(temp);
    } catch {}
  }
}

export function extractFiles(parent: string, hash: string, files: Record<string, string>): string {
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const stat = lstatSync(parent);
  if (!stat.isDirectory() || stat.uid !== (process.getuid?.() ?? stat.uid)) throw Error("UnsafeDirectory");
  chmodSync(parent, 0o700);
  const root = join(parent, hash);
  for (const [name, asset] of Object.entries(files)) {
    const destination = join(root, name);
    if (existsSync(destination)) continue;
    mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
    const temp = `${destination}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    writeFileSync(temp, readFileSync(asset), { mode: 0o700 });
    chmodSync(temp, 0o700);
    publish(temp, destination);
  }
  return root;
}

function extract(): string {
  if (!nativeFiles) return resolve(import.meta.dir, "../native/zig-out");
  // /tmp is shared: libraries another user could have placed there must never load.
  const parent = join(tmpdir(), `corgi-native-${process.getuid?.() ?? 0}`);
  return extractFiles(parent, nativeHash, nativeFiles);
}
export const nativeRoot = process.env.CORGI_NATIVE_ROOT ?? extract();
