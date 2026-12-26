//! Another computer's image or binary file, copied here for this computer's
//! desktop viewer to open, or saved to the downloads folder. Each temporary
//! copy gets a new private folder in the temporary directory and keeps the
//! file's own name, so its type shows; opening it again uses the same copy
//! until the file changes. A viewer's copies stay until it exits, since the
//! desktop's viewer may read them late; one an earlier viewer left, as when it
//! crashed, goes at the next copy once it's a day old.
import { constants, readFileSync, rmSync } from "node:fs";
import { copyFile, link, lstat, mkdir, mkdtemp, open, readdir, rm, stat } from "node:fs/promises";
import { homedir, tmpdir, userInfo } from "node:os";
import { isAbsolute, join, posix } from "node:path";
import * as fileAccess from "./file_access";
import * as linkThumbnail from "./link_thumbnail";
import * as text from "./text";

const prefix = "corgi-image-copy-";
/** How old an earlier viewer's copy is before the next copy removes it. */
const stale_ms = 24 * 60 * 60 * 1000;
const max_download_collisions = 1000;

/** The name a copy of `path` takes: its last part, with control characters
 * replaced, and never one that leads out of its folder. */
export function copyName(path: string, fallback = "image"): string {
  const name = posix.basename(path).replace(/[\x00-\x1f\x7f-\x9f]/g, "_");
  return name === "" || name === "." || name === ".." ? fallback : name;
}
/** Where remote files download by default on this computer. */
export function defaultDownloadsDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: string = process.platform,
  home = homedir(),
): string {
  const fallback = join(home, "Downloads");
  if (platform !== "linux") return fallback;
  const override = env.XDG_DOWNLOAD_DIR?.trim();
  if (override && isAbsolute(override)) return override;
  const config = env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : join(home, ".config");
  try {
    const lines = readFileSync(join(config, "user-dirs.dirs"), "utf8").split("\n");
    for (const line of lines.reverse()) {
      const value = /^[ \t]*XDG_DOWNLOAD_DIR[ \t]*=[ \t]*"((?:\\.|[^"\\])*)"[ \t]*(?:#.*)?$/.exec(line.trimEnd())?.[1];
      if (!value) continue;
      if (value === "$HOME") return home;
      const path = value.replace(/\\(["\\$`])/g, "$1");
      if (value.startsWith("$HOME/")) return join(home, path.slice(6));
      if (isAbsolute(path)) return path;
    }
  } catch {
    // A desktop may have no user-dirs configuration.
  }
  return fallback;
}
function splitName(name: string): [string, string] {
  const lower = name.toLowerCase();
  for (const compound of [".tar.gz", ".tar.bz2", ".tar.xz", ".tar.zst"]) {
    if (lower.endsWith(compound) && name.length > compound.length)
      return [name.slice(0, -compound.length), name.slice(-compound.length)];
  }
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? [name, ""] : [name.slice(0, dot), name.slice(dot)];
}

export type Progress = (received: number, total: number) => void;
/** A finished copy, and the file it was copied from. */
interface Copy {
  path: string;
  from: fileAccess.Info;
}
interface RunningCopy {
  promise: Promise<string>;
  listeners: Set<Progress>;
  last: { received: number; total: number } | null;
}
export class Copies {
  /** The folders of this viewer's copies. */
  private made = new Set<string>();
  /** Copies under way, by the computer's files and the file's path there. */
  private running = new WeakMap<fileAccess.Files, Map<string, RunningCopy>>();
  /** The last finished copy of each, likewise. */
  private copied = new WeakMap<fileAccess.Files, Map<string, Copy>>();
  private closed = false;
  private readonly download_limit: number;
  constructor(
    private root = tmpdir(),
    private limit = fileAccess.image_limit,
    download_limit?: number,
  ) {
    this.download_limit = download_limit ?? (limit === fileAccess.image_limit ? fileAccess.download_limit : limit);
  }
  /** Copies the image `files` has at `path` here, and resolves with the
   * copy's path. Asking again while it copies waits for the same copy, and
   * asking after gets it back until the image changes. */
  fetch(files: fileAccess.Files, path: string, onProgress?: Progress): Promise<string> {
    const name = copyName(path);
    if (!linkThumbnail.isImage(name)) return Promise.reject(Error("NotAnImage"));
    return this.fetchWith(files, path, name, this.limit, onProgress);
  }
  /** Copies any remote file `files` has at `path` into a private temp folder
   * here to open on the desktop, deduplicated and cached until it changes. */
  fetchFile(files: fileAccess.Files, path: string, onProgress?: Progress): Promise<string> {
    return this.fetchWith(files, path, copyName(path, "file"), this.download_limit, onProgress);
  }
  private fetchWith(
    files: fileAccess.Files,
    path: string,
    name: string,
    limit: number,
    onProgress?: Progress,
  ): Promise<string> {
    if (this.closed) return Promise.reject(Error("Closed"));
    const running = mapOf(this.running, files);
    let entry = running.get(path);
    if (!entry) {
      const listeners = new Set<Progress>();
      if (onProgress) listeners.add(onProgress);
      const created: RunningCopy = { promise: Promise.resolve(""), listeners, last: null };
      created.promise = this.copy(files, path, name, limit, (received, total) => {
        created.last = { received, total };
        for (const listener of listeners) listener(received, total);
      }).finally(() => running.delete(path));
      running.set(path, created);
      entry = created;
    } else if (onProgress) {
      entry.listeners.add(onProgress);
      if (entry.last) onProgress(entry.last.received, entry.last.total);
    }
    return entry.promise;
  }
  /** Downloads `path` from `files` into `dir` without overwriting existing
   * files, and resolves with the saved path. */
  async download(
    files: fileAccess.Files,
    path: string,
    dir = defaultDownloadsDir(),
    onProgress?: Progress,
  ): Promise<string> {
    if (this.closed) throw Error("Closed");
    const name = copyName(path, "file");
    const from = await files.open(path);
    try {
      const info = await from.info();
      if (info.size > this.download_limit) throw Error("TooLarge");
      await mkdir(dir, { recursive: true });
      const staging = await mkdtemp(join(dir, ".corgi-download-"));
      const part = join(staging, "part");
      try {
        await write(from, info.size, part, files.limits.whole, onProgress);
        if (!same(await from.info(), info)) throw Error("FileChanged");
        if (this.closed) throw Error("Closed");
        return await placeUnique(part, dir, name);
      } finally {
        await rm(staging, { recursive: true, force: true }).catch(() => {});
      }
    } finally {
      await from.close().catch(() => {});
    }
  }
  /** Removes this viewer's copies, and any that finish after. */
  close(): void {
    this.closed = true;
    for (const dir of this.made)
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {}
    this.made.clear();
  }
  private async copy(
    files: fileAccess.Files,
    path: string,
    name: string,
    limit: number,
    onProgress?: Progress,
  ): Promise<string> {
    await this.sweep();
    const from = await files.open(path);
    try {
      const info = await from.info();
      if (info.size > limit) throw Error("TooLarge");
      const copied = mapOf(this.copied, files),
        kept = copied.get(path);
      if (kept && same(kept.from, info) && (await stat(kept.path).catch(() => null))?.size === info.size)
        return kept.path;
      const dir = await mkdtemp(join(this.root, prefix));
      this.made.add(dir);
      const copy = join(dir, name);
      try {
        await write(from, info.size, copy, files.limits.whole, onProgress);
        // A file still being written, or rewritten, while it copied would open cut short or mixed.
        if (!same(await from.info(), info)) throw Error("FileChanged");
        if (this.closed) throw Error("Closed");
      } catch (error) {
        this.made.delete(dir);
        await rm(dir, { recursive: true, force: true }).catch(() => {});
        throw error;
      }
      copied.set(path, { path: copy, from: info });
      return copy;
    } finally {
      await from.close().catch(() => {});
    }
  }
  /** Removes the copies earlier viewers left a day or more ago. */
  private async sweep(): Promise<void> {
    const uid = process.getuid?.() ?? userInfo().uid,
      now = Date.now();
    for (const entry of await readdir(this.root).catch(() => [])) {
      const dir = join(this.root, entry);
      if (!entry.startsWith(prefix) || this.made.has(dir)) continue;
      const found = await lstat(dir).catch(() => null);
      if (!found?.isDirectory() || found.uid !== uid || now - found.mtimeMs < stale_ms) continue;
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }
}
/** Keeps the suffix and a whole extension when the name needs shortening. */
function downloadName(name: string, n: number): string {
  const suffix = n === 0 ? "" : ` (${n})`;
  const [stem, ext] = splitName(name);
  const room = 255 - suffix.length;
  const shortened = text.byteSlice(stem, room - text.byteLength(ext));
  return shortened ? shortened + suffix + ext : text.byteSlice(name, room) + suffix;
}
/** Publishes a completed download under the first available name. */
async function placeUnique(part: string, dir: string, name: string): Promise<string> {
  let hardLinks = true;
  for (let n = 0; n <= max_download_collisions; n++) {
    const target = join(dir, downloadName(name, n));
    try {
      if (hardLinks) {
        try {
          await link(part, target);
          return target;
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (!["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EXDEV"].includes(code ?? "")) throw error;
          hardLinks = false;
        }
      }
      await copyFile(part, target, constants.COPYFILE_EXCL);
      return target;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    }
  }
  throw Error("EEXIST");
}
/** Writes `size` bytes of `from` to a new file at `to`, `step` at a time. */
async function write(
  from: fileAccess.Handle,
  size: number,
  to: string,
  step: number,
  onProgress?: Progress,
): Promise<void> {
  const out = await open(to, "wx", 0o600);
  try {
    let got = 0;
    let reported = -1;
    const report = (bytes: number) => {
      const clamped = Math.min(size, Math.max(0, bytes));
      if (clamped <= reported) return;
      reported = clamped;
      onProgress?.(clamped, size);
    };
    report(0);
    while (got < size) {
      const want = Math.min(step, size - got);
      let chunked = 0;
      // A reply carrying more than was asked for doesn't get past the limit.
      const bytes = (
        await from.read(got, want, n => {
          chunked += n;
          report(got + chunked);
        })
      ).subarray(0, want);
      // The file ended early: it shrank, or was still being written.
      if (bytes.length === 0) throw Error("FileChanged");
      for (let put = 0; put < bytes.length;)
        put += (await out.write(bytes, put, bytes.length - put, got + put)).bytesWritten;
      got += bytes.length;
      report(got);
    }
  } finally {
    await out.close();
  }
}
function same(a: fileAccess.Info, b: fileAccess.Info): boolean {
  return a.id === b.id && a.size === b.size && a.mtime === b.mtime;
}
function mapOf<V>(maps: WeakMap<fileAccess.Files, Map<string, V>>, files: fileAccess.Files): Map<string, V> {
  let map = maps.get(files);
  if (!map) maps.set(files, (map = new Map()));
  return map;
}
