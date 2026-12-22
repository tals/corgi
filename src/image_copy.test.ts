import { afterEach, expect, spyOn, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { png_base64 } from "./assets/corgi_badge";
import * as fileAccess from "./file_access";
import { Copies, copyName, defaultDownloadsDir } from "./image_copy";
import * as protocol from "./protocol";
import { Openers } from "./url_opener";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), "corgi-copies-"));
  dirs.push(dir);
  return dir;
}
const png = Buffer.from(png_base64, "base64");
/** Another computer's files as a daemon here answers for them, each request crossing as JSON. */
function daemon(): { files: fileAccess.Files; asked: string[] } {
  const asked: string[] = [];
  const files = fileAccess.remote(async (op, payload) => {
    asked.push(op);
    const wire = JSON.parse(JSON.stringify(payload));
    return JSON.parse(JSON.stringify(await fileAccess.answer(protocol.decoded(op as fileAccess.Op, wire) as any)));
  });
  return { files, asked };
}
/** A computer whose every file holds `bytes`, though it says it holds
 * `size`, and whose reads bring `extra` bytes more than asked for. */
function lying(bytes: Uint8Array, size = bytes.length, extra = 0): { files: fileAccess.Files; reads: number[] } {
  const reads: number[] = [];
  const handle: fileAccess.Handle = {
    now: null,
    info: async () => ({ path: "/x", size, mtime: 0, id: "1:1" }),
    read: async (at, length) => {
      reads.push(length);
      return Uint8Array.from({ length: length + extra }, (_, i) => bytes[at + i] ?? 0x41);
    },
    find: async () => ({ kind: "missing", size }),
    newlines: async () => 0,
    close: async () => {},
  };
  const files: fileAccess.Files = {
    limits: { ...fileAccess.remote_limits, whole: 100 },
    find: async () => ({ ...(await handle.info()), binary: true }),
    open: async () => handle,
    watch: () => null,
    thumbnail: async () => {
      throw Error("Unsupported");
    },
  };
  return { files, reads };
}

test("another computer's image is copied whole into a private folder under its own name", async () => {
  const there = folder(),
    root = folder();
  const path = join(there, "a shot #1.png");
  writeFileSync(path, png);
  const { files, asked } = daemon();
  const copies = new Copies(root);
  const copy = await copies.fetch(files, path);
  expect(basename(copy)).toBe("a shot #1.png");
  expect(dirname(dirname(copy))).toBe(root);
  expect(basename(dirname(copy))).toStartWith("corgi-image-copy-");
  expect(readFileSync(copy)).toEqual(png);
  expect(statSync(dirname(copy)).mode & 0o777).toBe(0o700);
  expect(statSync(copy).mode & 0o777).toBe(0o600);
  // It checks the image didn't change while it copied.
  expect(asked).toEqual(["file.stat", "file.read", "file.stat"]);
  // Opened again, the image is the same copy, until it changes.
  asked.length = 0;
  expect(await copies.fetch(files, path)).toBe(copy);
  expect(asked).toEqual(["file.stat"]);
  writeFileSync(path, Buffer.concat([png, Buffer.from("changed")]));
  const again = await copies.fetch(files, path);
  expect(dirname(again)).not.toBe(dirname(copy));
  expect(readFileSync(again)).toEqual(Buffer.concat([png, Buffer.from("changed")]));
  // The copy a desktop viewer may still have open stays.
  expect(readFileSync(copy)).toEqual(png);
  // The opener checks the copy as it does any image here.
  writeFileSync(join(there, "notes.png"), "plain text");
  await expect(new Openers().openImage(await copies.fetch(files, join(there, "notes.png")))).rejects.toThrow(
    "NotAnImage",
  );
});

test("a copy stops at the image limit, and at the size the daemon gave, whatever its replies carry", async () => {
  const root = folder();
  const big = lying(png, 1001);
  await expect(new Copies(root, 1000).fetch(big.files, "/x/big.png")).rejects.toThrow("TooLarge");
  expect(big.reads).toEqual([]);
  expect(readdirSync(root)).toEqual([]);
  // Each read asks for a step's worth, and what comes back past it is dropped.
  const generous = lying(png, png.length, 64);
  const copy = await new Copies(root, png.length).fetch(generous.files, "/x/shot.png");
  expect(readFileSync(copy)).toEqual(png);
  expect(generous.reads.every(n => n <= 100)).toBe(true);
  expect(generous.reads.reduce((a, b) => a + b, 0)).toBe(png.length);
});

test("a copy's name stays inside its folder and keeps the image's type", async () => {
  expect(copyName("/home/me/shots/../../etc/evil.png")).toBe("evil.png");
  expect(copyName("/tmp/a\nb\x1b[31m\x9b.png")).toBe("a_b_[31m_.png");
  expect(copyName("shot.png/")).toBe("shot.png");
  expect(copyName("/tmp/..")).toBe("image");
  expect(copyName("/")).toBe("image");
  expect(copyName("C:\\Users\\me\\..\\shot.png")).toBe("C:\\Users\\me\\..\\shot.png");
  const root = folder();
  const { files, reads } = lying(png);
  // A name that isn't an image's isn't read at all.
  await expect(new Copies(root).fetch(files, "/x/..")).rejects.toThrow("NotAnImage");
  await expect(new Copies(root).fetch(files, "/x/notes.txt")).rejects.toThrow("NotAnImage");
  expect(reads).toEqual([]);
  expect(readdirSync(root)).toEqual([]);
  const copy = await new Copies(root).fetch(files, "/x/\x1b]0;hi\x07.png");
  expect(basename(copy)).toBe("_]0;hi_.png");
  expect(dirname(dirname(copy))).toBe(root);
});

test("a viewer removes its copies as it exits, and the next copy removes an earlier viewer's old ones", async () => {
  const root = folder();
  const { files } = lying(png);
  const day = 24 * 60 * 60;
  const left = (name: string, age: number) => {
    const dir = join(root, name);
    mkdirSync(dir);
    writeFileSync(join(dir, "shot.png"), png);
    const when = Date.now() / 1000 - age;
    utimesSync(dir, when, when);
    return dir;
  };
  const old = left("corgi-image-copy-old", 2 * day),
    recent = left("corgi-image-copy-new", 60),
    other = left("corgi-other-old", 2 * day);
  const copies = new Copies(root);
  const first = await copies.fetch(files, "/x/first.png");
  expect(existsSync(old)).toBe(false);
  expect(existsSync(recent)).toBe(true);
  expect(existsSync(other)).toBe(true);
  // This viewer's own copies stay while it runs, however old.
  utimesSync(dirname(first), Date.now() / 1000 - 2 * day, Date.now() / 1000 - 2 * day);
  const second = await copies.fetch(files, "/x/second.png");
  expect(existsSync(first)).toBe(true);
  // A failed copy leaves nothing behind.
  const failing = {
    ...files,
    open: async () => ({
      ...(await files.open("/x")),
      read: async () => {
        throw Error("FileChanged");
      },
    }),
  };
  await expect(copies.fetch(failing, "/x/third.png")).rejects.toThrow("FileChanged");
  expect(readdirSync(root).sort()).toEqual(
    [basename(dirname(first)), basename(dirname(second)), basename(recent), basename(other)].sort(),
  );
  copies.close();
  expect(readdirSync(root).sort()).toEqual([basename(recent), basename(other)].sort());
});

test("opening an image again while it copies waits for the same copy", async () => {
  const root = folder();
  const { files, reads } = lying(png);
  const copies = new Copies(root);
  const [a, b] = await Promise.all([copies.fetch(files, "/x/shot.png"), copies.fetch(files, "/x/shot.png")]);
  expect(a).toBe(b);
  expect(reads.reduce((sum, n) => sum + n, 0)).toBe(png.length);
  expect(readdirSync(root)).toHaveLength(1);
});

test("a copy cut short, or of an image that changes as it copies, fails and leaves nothing", async () => {
  const root = folder();
  const { files } = lying(png);
  // The image ends early, as one still being written does.
  const short = {
    ...files,
    open: async () => ({
      ...(await files.open("/x")),
      read: async (at: number) => png.subarray(at, Math.min(at + 100, 100)),
    }),
  };
  await expect(new Copies(root).fetch(short, "/x/shot.png")).rejects.toThrow("FileChanged");
  // The image grows past the size it had when the copy began.
  let mtime = 0;
  const growing = {
    ...files,
    open: async () => {
      const handle = await files.open("/x");
      return { ...handle, info: async () => ({ ...(await handle.info()), mtime: mtime++ }) };
    },
  };
  await expect(new Copies(root).fetch(growing, "/x/shot.png")).rejects.toThrow("FileChanged");
  expect(readdirSync(root)).toEqual([]);
});

test("a copy that finishes after the viewer exits is removed and opens nothing", async () => {
  const root = folder();
  const { files } = lying(png);
  let release = () => {};
  const held = new Promise<void>(resolve => (release = resolve));
  const slow = {
    ...files,
    open: async () => {
      const handle = await files.open("/x");
      return { ...handle, read: async (at: number, length: number) => (await held, handle.read(at, length)) };
    },
  };
  const copies = new Copies(root);
  const copying = copies.fetch(slow, "/x/shot.png");
  await Bun.sleep(10);
  copies.close();
  release();
  await expect(copying).rejects.toThrow("Closed");
  await expect(copies.fetch(files, "/x/shot.png")).rejects.toThrow("Closed");
  expect(readdirSync(root)).toEqual([]);
});

test("another computer's binary file copies to temp to open and downloads without overwriting", async () => {
  const there = folder(),
    root = folder(),
    downloads = folder();
  const pdf = Buffer.from("%PDF-1.7\n\x00binary-body");
  const pdf_path = join(there, "report.pdf");
  const tar_path = join(there, "bundle.tar.gz");
  writeFileSync(pdf_path, pdf);
  writeFileSync(tar_path, Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0x01]));
  const { files, asked } = daemon();
  const copies = new Copies(root);
  try {
    const opened = await copies.fetchFile(files, pdf_path);
    expect(basename(opened)).toBe("report.pdf");
    expect(readFileSync(opened)).toEqual(pdf);
    expect(statSync(opened).mode & 0o777).toBe(0o600);
    // Reused until the remote file changes.
    asked.length = 0;
    expect(await copies.fetchFile(files, pdf_path)).toBe(opened);
    expect(asked).toEqual(["file.stat"]);

    const first = await copies.download(files, pdf_path, downloads);
    expect(first).toBe(join(downloads, "report.pdf"));
    expect(readFileSync(first)).toEqual(pdf);
    const second = await copies.download(files, pdf_path, downloads);
    expect(second).toBe(join(downloads, "report (1).pdf"));
    expect(readFileSync(second)).toEqual(pdf);
    const first_tar = await copies.download(files, tar_path, downloads);
    const second_tar = await copies.download(files, tar_path, downloads);
    expect([basename(first_tar), basename(second_tar)]).toEqual(["bundle.tar.gz", "bundle (1).tar.gz"]);
    // No temporary .part files left behind.
    expect(readdirSync(downloads).filter(name => name.startsWith("."))).toEqual([]);
  } finally {
    copies.close();
  }
  expect(readdirSync(root)).toEqual([]);
  // Failed downloads leave no partial file in the downloads folder.
  const limited = new Copies(root, 4);
  await expect(limited.download(files, pdf_path, downloads)).rejects.toThrow("TooLarge");
  expect(readdirSync(downloads).filter(name => name.startsWith("."))).toEqual([]);
  expect(defaultDownloadsDir({}, "darwin", "/Users/me")).toBe("/Users/me/Downloads");
  expect(defaultDownloadsDir({ XDG_DOWNLOAD_DIR: "/srv/dl" }, "linux", "/home/me")).toBe("/srv/dl");
  expect(defaultDownloadsDir({ XDG_DOWNLOAD_DIR: "relative" }, "linux", "/home/me")).toBe("/home/me/Downloads");
});

test("Linux downloads follow the configured desktop folder", () => {
  const home = folder(),
    config = join(home, ".config");
  mkdirSync(config);
  writeFileSync(join(config, "user-dirs.dirs"), 'XDG_DOWNLOAD_DIR="$HOME/Téléchargements"\n');
  expect(defaultDownloadsDir({}, "linux", home)).toBe(join(home, "Téléchargements"));

  const custom = folder(),
    env = { XDG_CONFIG_HOME: custom };
  writeFileSync(join(custom, "user-dirs.dirs"), 'XDG_DOWNLOAD_DIR="/media/My Drive/Downloads"\n');
  expect(defaultDownloadsDir(env, "linux", home)).toBe("/media/My Drive/Downloads");
  expect(defaultDownloadsDir({ ...env, XDG_DOWNLOAD_DIR: "/override" }, "linux", home)).toBe("/override");
  writeFileSync(join(custom, "user-dirs.dirs"), 'XDG_DOWNLOAD_DIR="$HOME/"\n');
  expect(defaultDownloadsDir(env, "linux", home)).toBe(home);
});

test("a full-length filename leaves room for collision numbers and its compound extension", async () => {
  const dir = folder(),
    copies = new Copies(folder()),
    { files } = lying(png);
  const stem = "界".repeat(82) + "ab",
    name = stem + ".tar.gz";
  expect(Buffer.byteLength(name)).toBe(255);
  const paths = await Promise.all([copies.download(files, name, dir), copies.download(files, name, dir)]);
  expect(paths.map(path => basename(path)).sort()).toEqual([name, "界".repeat(81) + " (1).tar.gz"].sort());
  for (const path of paths) expect(readFileSync(path)).toEqual(png);
  expect(readdirSync(dir)).toHaveLength(2);
});

test("a drive without hard links keeps existing files and accepts concurrent downloads", async () => {
  const dir = folder(),
    copies = new Copies(folder()),
    { files } = lying(png);
  const original = join(dir, "report.pdf");
  writeFileSync(original, "original");
  const unsupported = spyOn(fs, "link").mockRejectedValue(Object.assign(Error("unsupported"), { code: "ENOTSUP" }));
  try {
    const paths = await Promise.all([copies.download(files, original, dir), copies.download(files, original, dir)]);
    expect(paths.map(path => basename(path)).sort()).toEqual(["report (1).pdf", "report (2).pdf"]);
    expect(unsupported).toHaveBeenCalled();
    for (const path of paths) expect(readFileSync(path)).toEqual(png);
    expect(readFileSync(original, "utf8")).toBe("original");
    expect(readdirSync(dir)).toHaveLength(3);
  } finally {
    unsupported.mockRestore();
  }
});

test("download and fetch report monotonic byte progress across remote chunks", async () => {
  const there = folder(),
    root = folder(),
    downloads = folder();
  const payload = Buffer.alloc(200 * 1024, 0x5a);
  const path = join(there, "Bullet-Ballet.mp4");
  writeFileSync(path, payload);
  const { files } = daemon();
  const copies = new Copies(root);
  try {
    const dlEvents: [number, number][] = [];
    const saved = await copies.download(files, path, downloads, (received, total) => dlEvents.push([received, total]));
    expect(readFileSync(saved)).toEqual(payload);
    // Remote reads pull 64 KiB slices in parallel, so progress advances multiple times up to full size.
    expect(dlEvents[0]).toEqual([0, payload.length]);
    expect(dlEvents[dlEvents.length - 1]).toEqual([payload.length, payload.length]);
    expect(dlEvents.length).toBeGreaterThanOrEqual(4);
    for (let i = 1; i < dlEvents.length; i++) {
      expect(dlEvents[i][0]).toBeGreaterThan(dlEvents[i - 1][0]);
      expect(dlEvents[i][1]).toBe(payload.length);
    }

    // Deduplicated concurrent fetchFile calls both observe progress updates.
    const firstEvents: [number, number][] = [];
    const secondEvents: [number, number][] = [];
    const [a, b] = await Promise.all([
      copies.fetchFile(files, path, (received, total) => firstEvents.push([received, total])),
      copies.fetchFile(files, path, (received, total) => secondEvents.push([received, total])),
    ]);
    expect(a).toBe(b);
    expect(firstEvents[firstEvents.length - 1]).toEqual([payload.length, payload.length]);
    expect(secondEvents[secondEvents.length - 1]).toEqual([payload.length, payload.length]);
  } finally {
    copies.close();
  }
});
