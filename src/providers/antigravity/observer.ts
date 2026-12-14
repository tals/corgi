import type { Database } from "bun:sqlite";
import { Path } from "../../bounded_text";
import type { Runtime } from "../../runtime";
import type { Observer } from "../adapter";
import { Child, Name, Role, Snapshot, type Lost } from "../snapshot";
import { directory, validSession } from "./config";
import { database, indexStamp, openReader, subagentRole, summaryColumns, workspace } from "./summaries";
import { selectedAll } from "./presence";
import { path } from "./transcript";

const metadata_ms = 5000;

type Row = {
  conversation_id: string;
  parent_conversation_id: string;
  title: string;
  agent_name: string;
  workspace_uris: string;
  status: string;
  killed: number;
  not_fully_idle?: number;
  raw_summary?: Uint8Array | null;
  updated: number;
};
export function metadata(db: Database, root: string, out: Snapshot) {
  const columns =
    "conversation_id,title,agent_name,workspace_uris,status,killed,unixepoch(last_modified_time) AS updated";
  const table = summaryColumns(db),
    hasIdle = table.has("not_fully_idle"),
    hasRaw = table.has("raw_summary");
  const parent = db
    .query<Row, [string]>(
      "SELECT parent_conversation_id," +
        columns +
        (hasIdle ? ",not_fully_idle" : "") +
        " FROM conversation_summaries WHERE conversation_id=?",
    )
    .get(out.session);
  if (!parent) return;
  out.name = new Name(parent.title || "");
  out.cwd = new Path(workspace(parent.workspace_uris));
  out.killed = Boolean(parent.killed);
  out.root = !parent.parent_conversation_id;
  const rows = db
    .query<Row, [string]>(
      `WITH RECURSIVE tree(id, depth, modified) AS (
         SELECT conversation_id, 1, last_modified_time FROM conversation_summaries WHERE parent_conversation_id = ?
         UNION ALL
         SELECT c.conversation_id, tree.depth + 1, c.last_modified_time
         FROM conversation_summaries c JOIN tree ON c.parent_conversation_id = tree.id
         WHERE tree.depth < 16 ORDER BY 2, 3 DESC LIMIT 257
       )
       SELECT ${columns}, parent_conversation_id ${hasIdle ? ",not_fully_idle" : ""}${hasRaw ? ",raw_summary" : ""}
       FROM tree JOIN conversation_summaries ON conversation_id = tree.id ORDER BY tree.depth, tree.modified DESC`,
    )
    .all(out.session);
  const seen = new Set<string>([out.session]);
  out.children_complete = rows.length <= 256;
  for (const row of rows.slice(0, 256)) {
    if (!validSession(row.conversation_id) || seen.has(row.conversation_id)) continue;
    seen.add(row.conversation_id);
    const child = new Child();
    child.session = row.conversation_id;
    child.parent = row.parent_conversation_id;
    child.name = new Name(row.title || subagentRole(row.raw_summary));
    child.role = new Role(row.agent_name || "");
    child.transcript = new Path(path(root, child.session));
    child.killed = Boolean(row.killed);
    child.updated_at = row.updated || 0;
    child.state = row.killed
      ? "idle"
      : (hasIdle && row.not_fully_idle) ||
          ["CASCADE_RUN_STATUS_RUNNING", "CASCADE_RUN_STATUS_BUSY", "CASCADE_RUN_STATUS_CANCELING"].includes(row.status)
        ? "working"
        : row.status === "CASCADE_RUN_STATUS_IDLE"
          ? "idle"
          : "unknown";
    if (child.state === "working") out.subagents.running++;
    out.children.push(child);
  }
}
export class Worker implements Observer {
  running = false;
  stopping = false;
  private requests: Lost[] = [];
  private results = new Map<number, Snapshot>();
  private missed = new Map<number, Lost>();
  private last = new Map<
    number,
    {
      generation: bigint;
      pid: number;
      session: string;
      at: number;
      seen: number;
      failures: number;
      stamp: string | null;
    }
  >();
  private timer = setInterval(() => void this.run(), 1000);
  constructor(private account: string) {}
  reconcile(runtime: Runtime) {
    this.requests = runtime.panes
      .filter(
        p =>
          !p.terminal.exited &&
          p.detection.pid > 0 &&
          !p.detection.missing &&
          !p.detection.claim &&
          p.agent().provider === "antigravity" &&
          p.account() === this.account,
      )
      .map(p => ({
        pane: p.id,
        pid: p.detection.pid,
        actor: 0,
        generation: p.attachment.generation,
        session: p.attachment.actor?.state.sessionId() || "",
      }));
    for (const pane of this.last.keys()) if (!this.requests.some(r => r.pane === pane)) this.last.delete(pane);
  }
  async run() {
    if (this.running || this.stopping || !this.requests.length) return;
    this.running = true;
    const requests = this.requests,
      root = directory(this.account),
      file = database(root),
      stamp = indexStamp(file);
    let db: Database | null = null;
    try {
      const sessions = await selectedAll(
        requests.map(request => request.pid),
        this.account,
      );
      if (this.stopping) return;
      for (const request of requests) {
        const session = sessions.get(request.pid);
        const last = this.last.get(request.pane),
          now = Date.now();
        if (!session) {
          this.results.delete(request.pane);
          // Allow a transient inspection failure to recover before retiring a recently verified selection.
          if (
            session === undefined &&
            last?.pid === request.pid &&
            last.session === request.session &&
            (last.failures === 0 || (now >= last.seen && now - last.seen < 2 * metadata_ms))
          ) {
            last.failures++;
            continue;
          }
          this.last.delete(request.pane);
          if (request.session) this.missed.set(request.pane, request);
          continue;
        }
        this.missed.delete(request.pane);
        // Re-read child status while the index is quiet, before its observation expires.
        if (
          last?.pid === request.pid &&
          last.generation === request.generation &&
          last.session === session &&
          last.stamp === stamp &&
          request.session === session &&
          now >= last.at &&
          now - last.at < metadata_ms
        ) {
          last.seen = now;
          last.failures = 0;
          continue;
        }
        const out = new Snapshot(request, session, "unknown");
        out.lifecycle = false;
        out.transcript = new Path(path(root, session));
        try {
          db ??= openReader(file);
          metadata(db, root, out);
        } catch {
          // The presence lock still identifies the session while agy creates or locks its index.
        }
        this.last.set(request.pane, {
          pid: request.pid,
          generation: request.generation,
          session,
          at: now,
          seen: now,
          failures: 0,
          stamp,
        });
        this.results.set(request.pane, out);
      }
    } finally {
      db?.close();
      this.running = false;
    }
  }
  take() {
    const results = [...this.results.values()];
    this.results.clear();
    return results;
  }
  takeMissed() {
    const missed = [...this.missed.values()];
    this.missed.clear();
    return missed;
  }
  stop() {
    this.stopping = true;
    clearInterval(this.timer);
  }
}
