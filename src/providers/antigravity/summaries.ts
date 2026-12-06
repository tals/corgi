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
