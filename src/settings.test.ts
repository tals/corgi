import { test, expect } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as settings from "./settings";

test("saves keep settings they don't set", () => {
  const root = mkdtempSync(join(tmpdir(), "corgi-settings-"));
  try {
    const file = join(root, "nested", "settings.json");
    expect(settings.read(file)).toEqual({});
    settings.update(file, { inference: "claude" });
    writeFileSync(file, JSON.stringify({ ...settings.read(file), shell: "/bin/zsh", other: 1 }));
    settings.update(file, { inference: "off" });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ inference: "off", shell: "/bin/zsh", other: 1 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the shell setting is a nonblank string; anything else is unset", () => {
  const root = mkdtempSync(join(tmpdir(), "corgi-settings-")),
    file = join(root, "settings.json");
  try {
    expect(settings.shell(file)).toBeNull();
    for (const [value, expected] of [
      [" /bin/zsh ", "/bin/zsh"],
      ["fish", "fish"],
      ["  ", null],
      [42, null],
      [null, null],
    ] as const) {
      writeFileSync(file, JSON.stringify({ shell: value }));
      expect(settings.shell(file)).toBe(expected);
    }
    for (const text of ["[]", "not json", JSON.stringify({ shell: "/bin/zsh", pad: "x".repeat(70000) })]) {
      writeFileSync(file, text);
      expect(settings.shell(file)).toBeNull();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("smart links stay on unless the setting is false", () => {
  const root = mkdtempSync(join(tmpdir(), "corgi-settings-")),
    file = join(root, "settings.json");
  try {
    expect(settings.smartLinks(file)).toBe(true);
    for (const value of [true, "false", 0, null]) {
      writeFileSync(file, JSON.stringify({ smart_links: value }));
      expect(settings.smartLinks(file)).toBe(true);
    }
    writeFileSync(file, JSON.stringify({ smart_links: false }));
    expect(settings.smartLinks(file)).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("scrollback_limit defaults to 10 MB and accepts bytes, unit strings, or unlimited", () => {
  const root = mkdtempSync(join(tmpdir(), "corgi-settings-")),
    file = join(root, "settings.json");
  try {
    expect(settings.scrollbackLimit(file)).toBe(10_000_000);
    for (const [value, expected] of [
      [0, 0],
      [10_000_000, 10_000_000],
      ["0", 0],
      ["10000000", 10_000_000],
      ["10mb", 10_000_000],
      ["50 MB", 50_000_000],
      ["512kb", 512_000],
      ["512kib", 524_288],
      ["1.5gb", 1_500_000_000],
      ["10mib", 10 * 1024 * 1024],
      ["unlimited", null],
      [" UNLIMITED ", null],
      [null, null],
      // Invalid values fall back to the 10 MB default.
      ["", 10_000_000],
      ["-5mb", 10_000_000],
      [-1, 10_000_000],
      [1.5, 10_000_000],
      ["1.5", 10_000_000],
      ["10tb", 10_000_000],
      [true, 10_000_000],
    ] as const) {
      writeFileSync(file, JSON.stringify({ scrollback_limit: value }));
      expect(settings.scrollbackLimit(file)).toBe(expected);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("auto-order settings fall back per key, then all together", () => {
  const root = mkdtempSync(join(tmpdir(), "corgi-settings-")),
    file = join(root, "settings.json");
  try {
    expect(settings.autoOrder(file)).toEqual({ enabled: false, pause_after: 5, stale_after: 10, archive_after: 480 });
    writeFileSync(
      file,
      JSON.stringify({ workspace_auto_order: true, workspace_stale_after: "x", workspace_archive_after: "off" }),
    );
    expect(settings.autoOrder(file)).toEqual({ enabled: true, pause_after: 5, stale_after: 10, archive_after: null });
    writeFileSync(file, JSON.stringify({ workspace_pause_after: 30, workspace_archive_after: 60 }));
    expect(settings.autoOrder(file)).toEqual({ enabled: false, pause_after: 5, stale_after: 10, archive_after: 480 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
