import { Database, SQLiteError, type DatabaseOptions } from "bun:sqlite";
import { statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const database = (root: string) => join(root, "conversation_summaries.db");

function connect(file: string, options: DatabaseOptions): Database {
  const db = new Database(file, options);
  try {
    // SQLite first opens the WAL when a statement reads the database.
    db.exec("PRAGMA query_only = ON; SELECT 1 FROM sqlite_schema LIMIT 1");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function openReader(file: string): Database {
  try {
    return connect(file, { readonly: true });
  } catch (error) {
    if (!(error instanceof SQLiteError) || error.code !== "SQLITE_CANTOPEN") throw error;
    // Apple SQLite needs a writable connection to recreate missing WAL sidecars.
    return connect(file, { readwrite: true, create: false });
  }
}

export function workspace(uris: string) {
  try {
    return fileURLToPath(JSON.parse(uris)[0]);
  } catch {
    return "";
  }
}

export function indexStamp(file: string) {
  try {
    const stat = statSync(file, { bigint: true, throwIfNoEntry: false });
    if (!stat) return null;
    const wal = statSync(file + "-wal", { bigint: true, throwIfNoEntry: false });
    return [stat.ino, stat.size, stat.mtimeNs, wal?.ino, wal?.size, wal?.mtimeNs].join(":");
  } catch {
    return null;
  }
}

export function summaryColumns(db: Database): Set<string> {
  return new Set(
    db
      .query<{ name: string }, []>("PRAGMA table_info(conversation_summaries)")
      .all()
      .map(col => col.name),
  );
}

function readVarint(bytes: Uint8Array, at: number): [number, number] | null {
  let value = 0,
    shift = 0;
  while (at < bytes.length && shift < 35) {
    const byte = bytes[at++];
    value += (byte & 0x7f) * 2 ** shift;
    if (!(byte & 0x80)) return [value, at];
    shift += 7;
  }
  return null;
}

const utf8 = new TextDecoder("utf-8", { fatal: true });

function protoBytes(bytes: Uint8Array, target: number): Uint8Array | null {
  let at = 0,
    found: Uint8Array | null = null;
  while (at < bytes.length) {
    const tag = readVarint(bytes, at);
    if (!tag) return null;
    const field = Math.floor(tag[0] / 8),
      wire = tag[0] & 7;
    if (field <= 0) return null;
    at = tag[1];
    if (wire === 0) {
      const limit = Math.min(bytes.length, at + 10);
      while (at < limit && bytes[at] & 0x80) at++;
      if (at >= limit) return null;
      at++;
    } else if (wire === 1) {
      if (at + 8 > bytes.length) return null;
      at += 8;
    } else if (wire === 5) {
      if (at + 4 > bytes.length) return null;
      at += 4;
    } else if (wire === 2) {
      const len = readVarint(bytes, at);
      if (!len || len[1] + len[0] > bytes.length) return null;
      if (field === target) found = bytes.subarray(len[1], len[1] + len[0]);
      at = len[1] + len[0];
    } else {
      return null;
    }
  }
  return at === bytes.length ? found : null;
}

/** Subagent Role stored in conversation_summaries.raw_summary (field 17 -> 8 -> 2). */
export function subagentRole(raw: unknown): string {
  if (!(raw instanceof Uint8Array) || !raw.length) return "";
  const meta = protoBytes(raw, 17);
  const sub = meta && protoBytes(meta, 8);
  const role = sub && protoBytes(sub, 2);
  if (!role?.length || role.some(byte => byte < 0x20 || byte === 0x7f)) return "";
  try {
    return utf8.decode(role).trim();
  } catch {
    return "";
  }
}
