import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as nativePaths from "./native_paths";

describe("native_paths", () => {
  test("publish preserves an existing inode instead of replacing it", () => {
    const dir = mkdtempSync(join(tmpdir(), "corgi-native-paths-"));
    try {
      const destination = join(dir, "libcorgi.dylib");
      const first = join(dir, "first.tmp");
      const second = join(dir, "second.tmp");
      writeFileSync(first, "first", { mode: 0o700 });
      writeFileSync(second, "second", { mode: 0o700 });

      nativePaths.publish(first, destination);
      const inode = statSync(destination).ino;
      nativePaths.publish(second, destination);

      expect(statSync(destination).ino).toBe(inode);
      expect(readFileSync(destination, "utf8")).toBe("first");
      expect(readdirSync(dir)).toEqual(["libcorgi.dylib"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("extractFiles writes executables into the hashed root without leaving temp files", () => {
    const dir = mkdtempSync(join(tmpdir(), "corgi-native-extract-"));
    try {
      const source = join(dir, "source.bin");
      writeFileSync(source, "payload");
      const parent = join(dir, "cache");

      const root = nativePaths.extractFiles(parent, "abc123", { "bin/helper": source });
      const destination = join(root, "bin/helper");
      const inode = statSync(destination).ino;

      expect(readFileSync(destination, "utf8")).toBe("payload");
      expect(statSync(destination).mode & 0o777).toBe(0o700);
      expect(readdirSync(join(root, "bin"))).toEqual(["helper"]);

      // A second extraction leaves the existing file untouched.
      expect(nativePaths.extractFiles(parent, "abc123", { "bin/helper": source })).toBe(root);
      expect(statSync(destination).ino).toBe(inode);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
