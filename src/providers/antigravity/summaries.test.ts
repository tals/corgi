import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { database, openReader, subagentRole } from "./summaries";

function varint(value: number): Uint8Array {
  const out: number[] = [];
  let n = value;
  do {
    let byte = n & 0x7f;
    n = Math.floor(n / 128);
    if (n > 0) byte |= 0x80;
    out.push(byte);
  } while (n > 0);
  return new Uint8Array(out);
}
function bytesField(field: number, data: Uint8Array): Uint8Array {
  return Buffer.concat([varint(field * 8 + 2), varint(data.length), data]);
}
function stringField(field: number, value: string): Uint8Array {
  return bytesField(field, new TextEncoder().encode(value));
}

test("Antigravity extracts subagent roles from raw_summary protobuf blobs and fails closed", () => {
  const sub = Buffer.concat([
    stringField(1, "research"),
    stringField(2, "Test Fidelity & Isolation Reviewer"),
    varint(7 * 8 + 0),
    varint(1532),
  ]);
  const meta = Buffer.concat([stringField(3, "a".repeat(160)), bytesField(8, sub), varint(17 * 8 + 0), varint(1)]);
  const blob = Buffer.concat([
    varint(2 * 8 + 0),
    varint(105),
    varint(6 * 8 + 1),
    new Uint8Array(8),
    varint(10 * 8 + 5),
    new Uint8Array(4),
    bytesField(17, meta),
  ]);
  expect(subagentRole(blob)).toBe("Test Fidelity & Isolation Reviewer");
  // Root conversations without field 17 -> 8 -> 2 return empty.
  expect(subagentRole(bytesField(17, stringField(3, "root-only")))).toBe("");
  // Malformed, truncated, unexpected layout, or non-blob inputs fail closed.
  expect(subagentRole(null)).toBe("");
  expect(subagentRole("")).toBe("");
  expect(subagentRole(new Uint8Array())).toBe("");
  expect(subagentRole(blob.subarray(0, blob.length - 3))).toBe("");
  expect(subagentRole(new Uint8Array([0x00, 0x01]))).toBe("");
  expect(subagentRole(new Uint8Array([0x0b]))).toBe("");
  expect(subagentRole(Buffer.from('{"role":"Alpha"}'))).toBe("");
  // Unexpected wire types or nested submessage/binary/invalid UTF-8 at 17 -> 8 -> 2 fail closed.
  expect(subagentRole(Buffer.concat([varint(17 * 8 + 0), varint(1)]))).toBe("");
  expect(subagentRole(bytesField(17, Buffer.concat([varint(8 * 8 + 0), varint(1)])))).toBe("");
  expect(subagentRole(bytesField(17, bytesField(8, Buffer.concat([varint(2 * 8 + 0), varint(9)]))))).toBe("");
  expect(subagentRole(bytesField(17, bytesField(8, bytesField(2, stringField(1, "nested-msg")))))).toBe("");
  expect(subagentRole(bytesField(17, bytesField(8, bytesField(2, new Uint8Array([0xff, 0xfe])))))).toBe("");
  // Overlong (>10-byte) varints fail closed.
  expect(subagentRole(new Uint8Array([0x08, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x01]))).toBe(
    "",
  );
});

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
