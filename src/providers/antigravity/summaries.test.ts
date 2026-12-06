import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { database, openReader } from "./summaries";

test("Antigravity reads a closed WAL database without sidecars and rejects writes", () => {
  const root = mkdtempSync(join(tmpdir(), "corgi-agy-summaries-")),
    seed = join(root, "seed.db"),
    file = database(root);
  try {
    const db = new Database(seed);
    try {
      db.exec("PRAGMA journal_mode = WAL; CREATE TABLE sessions(title); INSERT INTO sessions VALUES ('saved')");
      db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } finally {
      db.close();
    }
    expect(() => openReader(file)).toThrow();
    expect(existsSync(file)).toBe(false);
    copyFileSync(seed, file);
    const reader = openReader(file);
    try {
      expect(reader.query("SELECT title FROM sessions").get()).toEqual({ title: "saved" });
      expect(() => reader.exec("DELETE FROM sessions")).toThrow(expect.objectContaining({ code: "SQLITE_READONLY" }));
    } finally {
      reader.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
