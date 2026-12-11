import * as telemetry from "../../telemetry";
import path from "node:path";
import { Path } from "../../bounded_text";
import { Text, field, str } from "../common";
import { Child, Name, Role, Snapshot, Turn, type Lost, type Request as ObserverRequest } from "../snapshot";
import type { Observer } from "../adapter";
import { commandDirectory, configDir, titleSession, writes } from "./index";
import { Client } from "./socket";
import { Local } from "./identity";
import { transient } from "./retry";
import * as errors from "../../errors";
import { Inventory, capacity } from "../../activity/background_tasks";
import { Text as SummaryText } from "../../activity/summary";
import type { State } from "../../agents";
import type { Pane, Runtime } from "../../runtime";
import type { Location } from "../../worktrees";
const batch_size = 64;
export type Request = ObserverRequest & { prefix: Text; previous?: string };
export function paneRequest(pane: Pane, prefix: Text, revision: bigint): Request {
  const pid = pane.detection.pid;
  return {
    pane: pane.id,
    pid,
    actor: 0,
    generation: pane.attachment.generation,
    prefix,
    previous: pane.attachment.actor?.state.sessionId(),
    current(pane) {
      const title = pane.terminal.titleInfo();
      return title.pid === pid && title.revision === revision && titleSession(title.text)?.text() === prefix.text();
    },
  };
}
function transcriptPath(value: string) {
  try {
    return Path.init(value);
  } catch {
    return new Path();
  }
}
/** What a turn shows the summarizer: the latest agent message and the user's request. */
export function evidence(turn: any) {
  const items = field(turn, "items");
  if (!Array.isArray(items)) return new SummaryText();
  let latest = "",
    out = "";
  for (const item of items) if (str(item, "type") === "agentMessage") latest = str(item, "text");
  if (latest) out = `Latest agent update: ${latest.slice(0, 1400)}\n`;
  for (const item of items) {
    if (str(item, "type") !== "userMessage" || !Array.isArray(field(item, "content"))) continue;
    out += "User request: ";
    for (const part of field(item, "content")) if (str(part, "type") === "text") out += str(part, "text");
    break;
  }
  return new SummaryText(out.slice(0, 2048));
}
export function unique(ids: string[], prefix: Text) {
  const matching = ids.filter(id => typeof id === "string" && id.length === 36 && id.startsWith(prefix.text()));
  return matching.length === 1 ? matching[0] : null;
}
export function needsInput(status: any) {
  const flags = field(status, "activeFlags");
  return Array.isArray(flags) && flags.some(f => ["waitingOnApproval", "waitingOnUserInput"].includes(f));
}
export function threadState(status: any): State {
  switch (str(status, "type")) {
    case "active":
      return needsInput(status) ? "blocked" : "working";
    case "idle":
    case "notLoaded":
    case "systemError":
      return "idle";
    default:
      return "unknown";
  }
}
/** A spawned child's task name, from its agent path without "/root/",
 * ahead of the random nickname Codex also gives it. */
export function childName(thread: any) {
  const spawn = field(field(field(thread, "source"), "subAgent"), "thread_spawn");
  const task = str(spawn, "agent_path").replace(/^\/root\//, "");
  return str(thread, "name") || task || str(thread, "agentNickname");
}
export async function pages(
  client: Pick<Client, "call">,
  method: string,
  params: any,
  visit: (entry: any) => boolean | void,
  errorName: string,
) {
  let cursor: string | null = null;
  const deadline = Date.now() + 1000;
  for (let i = 0; i < 32; i++) {
    if (Date.now() >= deadline) throw Error("Timeout");
    const page = await client.call(method, { ...params, cursor }),
      result = field(page, "result"),
      data = field(result, "data");
    if (!Array.isArray(data)) throw Error("BadResponse");
    for (const entry of data) if (visit(entry) === true) return true;
    const next = field(result, "nextCursor");
    if (next === null) return false;
    if (typeof next !== "string") throw Error("BadResponse");
    cursor = next;
  }
  throw Error(errorName);
}
export function isActiveWait(entry: any, turn: string, session: string) {
  const item = field(entry, "item");
  return (
    str(entry, "turnId") === turn &&
    str(item, "type") === "collabAgentToolCall" &&
    str(item, "tool") === "wait" &&
    str(item, "status") === "inProgress" &&
    str(item, "senderThreadId") === session
  );
}
/** The newest turn with location evidence: its newest edit, else the
 * newest directory a command chose, else the thread's own folder. */
export async function location(client: Pick<Client, "call">, session: string, cwd: string): Promise<Location | null> {
  let turn = "",
    edited: string[] = [],
    named = "";
  const ran = new Set<string>(),
    own = (directory: string) => !!cwd && path.resolve(directory) === path.resolve(cwd);
  await pages(
    client,
    "thread/items/list",
    { threadId: session, limit: 100, sortDirection: "desc" },
    entry => {
      const id = str(entry, "turnId"),
        item = field(entry, "item");
      if (!id) return;
      if (turn && id !== turn) return true;
      const written = writes([item], cwd);
      if (written.length) {
        [turn, edited] = [id, written];
        return true;
      }
      const directory = commandDirectory(item);
      if (!directory) return;
      turn = id;
      ran.add(directory);
      if (!named && !own(directory)) named = directory;
    },
    "TooManyItems",
  );
  return turn ? { cwd: named || cwd, writes: edited, ran: [...ran], basis: named ? "named" : "default" } : null;
}
export async function snapshot(client: Client, req: Request, session: string) {
  const telemetry_started = telemetry.begin();
  try {
    const meta = await client.call("thread/read", {
        threadId: session,
        includeTurns: false,
      }),
      thread = field(field(meta, "result"), "thread");
    if (str(thread, "id") !== session) throw Error("WrongThread");
    let state = threadState(field(thread, "status"));
    if (state === "unknown") state = "initializing";
    const out = new Snapshot(req, session, state);
    // Codex lists no turns or items of an ephemeral thread.
    out.ephemeral = field(thread, "ephemeral") === true;
    if (out.ephemeral) return out;
    if (path.isAbsolute(str(thread, "cwd"))) out.cwd = transcriptPath(str(thread, "cwd"));
    if (Number.isInteger(field(thread, "updatedAt")) && field(thread, "updatedAt") > 0)
      out.updated_at = field(thread, "updatedAt");
    out.name = new Name(str(thread, "name"));
    if (path.isAbsolute(str(thread, "path"))) out.transcript = transcriptPath(str(thread, "path"));
    if (str(field(thread, "status"), "type") === "notLoaded") {
      out.lifecycle = false;
      out.state = "unknown";
      return out;
    }
    const turns = await client.call("thread/turns/list", {
        threadId: session,
        limit: 1,
        sortDirection: "desc",
        itemsView: "summary",
      }),
      data = field(field(turns, "result"), "data");
    if (Array.isArray(data) && data.length) {
      out.evidence = evidence(data[0]);
      const id = str(data[0], "id");
      if (id && Buffer.byteLength(id) <= 128) {
        out.turn = new Turn(id);
        const status = str(data[0], "status");
        if (status === "completed" || status === "interrupted" || status === "failed") out.outcome = status;
        out.transient_failure_at = transient(data[0]);
      }
    }
    try {
      out.location = await location(client, session, out.cwd.text());
    } catch {}
    try {
      const reply = await client.call("thread/backgroundTerminals/list", {
          threadId: session,
          limit: capacity,
        }),
        body = field(reply, "result"),
        data = field(body, "data");
      if (!Array.isArray(data)) throw Error("BadResponse");
      out.background_tasks.observed_at = out.observed_at;
      out.background_tasks.live = true;
      for (const item of data) out.background_tasks.append(str(item, "processId"), "", str(item, "command"));
      out.background_tasks.truncated ||= field(body, "nextCursor") !== null;
      if (out.background_tasks.len)
        out.evidence = new SummaryText(
          (
            "Currently running background tasks:\n" +
            out.background_tasks.items
              .slice(0, 4)
              .map(t => t.label.text() + "\n")
              .join("") +
            out.evidence.text()
          ).slice(0, 2048),
        );
    } catch {
      out.background_tasks = new Inventory();
    }
    let any = false;
    try {
      await pages(
        client,
        "thread/list",
        {
          parentThreadId: session,
          sourceKinds: ["subAgent"],
          useStateDbOnly: true,
          limit: 100,
        },
        thread => {
          if (str(thread, "parentThreadId") !== session) return;
          any = true;
          const id = str(thread, "id");
          if (out.children.some(c => c.session === id)) return;
          if (str(field(thread, "status"), "type") === "active") {
            if (needsInput(field(thread, "status"))) out.subagents.blocked++;
            else out.subagents.running++;
          }
          const prefix = titleSession(id);
          if (prefix?.len !== 36 || id === session) return;
          if (out.children.length >= 1024) throw Error("TooManyThreads");
          const child = new Child();
          child.session = id;
          child.state = threadState(field(thread, "status"));
          child.name = Name.ascii(childName(thread));
          child.role = Role.ascii(str(thread, "agentRole"));
          if (path.isAbsolute(str(thread, "path"))) child.transcript = transcriptPath(str(thread, "path"));
          if (Number.isInteger(field(thread, "updatedAt"))) child.updated_at = field(thread, "updatedAt");
          out.children.push(child);
        },
        "TooManyThreads",
      );
      out.children_complete = true;
    } catch {
      out.children = [];
      out.subagents = { running: 0, blocked: 0, waiting: false };
      return out;
    }
    if (any && state === "working" && out.turn.len && !out.outcome)
      try {
        out.subagents.waiting = await pages(
          client,
          "thread/items/list",
          {
            threadId: session,
            turnId: out.turn.text(),
            limit: 100,
            sortDirection: "desc",
          },
          e => isActiveWait(e, out.turn.text(), session),
          "TooManyItems",
        );
      } catch {}
    return out;
  } finally {
    telemetry.end("agent.codex.snapshot", telemetry_started);
  }
}
export class Worker implements Observer {
  stopping = false;
  requests: Request[] = [];
  private cursor = 0;
  private next_cursor = 0;
  results: Snapshot[] = [];
  missed: Lost[] = [];
  socket: string;
  local: Local;
  timer: ReturnType<typeof setInterval> | null = null;
  running = false;
  /** It watches the panes of `account`, through that account's daemon. */
  constructor(readonly account = "") {
    this.socket = path.join(account || configDir(), "app-server-control/app-server-control.sock");
    this.local = new Local(account || configDir());
  }
  static start(account = "") {
    const w = new Worker(account);
    w.timer = setInterval(() => void w.run(), 500);
    return w;
  }
  stop() {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    this.results = [];
    this.missed = [];
  }
  take() {
    const results = this.results;
    this.results = [];
    return results;
  }
  takeMissed() {
    const missed = this.missed;
    this.missed = [];
    return missed;
  }
  private miss(req: Request) {
    this.missed = this.missed.filter(old => old.pane !== req.pane);
    if (req.previous && !req.previous.startsWith(req.prefix.text()))
      this.missed.push({ ...req, session: req.previous });
  }
  private requestPane(pane: Pane): Request | null {
    if (
      pane.terminal.exited ||
      pane.agent().provider !== "codex" ||
      pane.account() !== this.account ||
      pane.detection.pid <= 0 ||
      pane.detection.missing
    )
      return null;
    const title = pane.terminal.titleInfo();
    if (title.pid !== pane.detection.pid) return null;
    const prefix = titleSession(title.text),
      actor = pane.attachment.actor;
    if (!prefix) return null;
    // Behind a side conversation, follow the conversation it forked.
    if (pane.attachment.side && actor)
      return { pane: 0, pid: 0, prefix: new Text(actor.state.sessionId()), actor: actor.id, generation: 0n };
    return paneRequest(pane, prefix, title.revision);
  }
  reconcile(runtime: Runtime) {
    this.requests = [];
    const panes = runtime.panes,
      actors = runtime.conversations.items,
      shown = (actor: (typeof actors)[number]) => panes.find(p => !p.terminal.exited && p.attachment.actor === actor);
    /** The account of the nearest conversation up from `actor` that a pane shows; "" without one. */
    const account = (actor: (typeof actors)[number]) => {
      for (let at: typeof actor | null = actor, i = 0; at && i < 16; i++) {
        const pane = shown(at);
        if (pane) return pane.account();
        at = at.parent === null ? null : runtime.conversations.byId(at.parent);
      }
      return "";
    };
    const total = panes.length + actors.length;
    let scanned = 0;
    for (; scanned < total && this.requests.length < batch_size; scanned++) {
      const slot = (this.cursor + scanned) % total;
      if (slot < panes.length) {
        const req = this.requestPane(panes[slot]);
        if (req) this.requests.push(req);
        continue;
      }
      const actor = actors[slot - panes.length];
      if (
        actor.state.provider !== "codex" ||
        actor.state.session.len !== 36 ||
        (!["working", "blocked"].includes(actor.state.state) && !actor.child_refresh)
      )
        continue;
      if (shown(actor) || account(actor) !== this.account) continue;
      this.requests.push({
        pane: 0,
        pid: 0,
        prefix: new Text(actor.state.sessionId()),
        actor: actor.id,
        generation: 0n,
      });
    }
    this.next_cursor = total ? (this.cursor + scanned) % total : 0;
  }
  async run() {
    if (this.running || this.stopping || !this.requests.length) return;
    this.running = true;
    // Several reconciliations can run between polls. Advance only when consuming a batch.
    this.cursor = this.next_cursor;
    const requests = this.requests;
    let client: Client | null = null;
    try {
      try {
        client = await Client.open(this.socket);
      } catch (error) {
        for (const req of requests) {
          const local = await this.local.read(req);
          if (local) this.results.push(local);
          else if (errors.is(error, "ConnectFailed") && !req.actor) this.miss(req);
        }
        return;
      }
      const ids: string[] = [];
      await pages(
        client,
        "thread/loaded/list",
        { limit: 100 },
        id => {
          if (typeof id === "string") ids.push(id);
        },
        "TooManyThreads",
      );
      for (const req of requests) {
        if (this.stopping) return;
        const session = req.actor ? req.prefix.text() : unique(ids, req.prefix);
        if (!session) {
          const local = await this.local.read(req);
          if (local) this.results.push(local);
          else this.miss(req);
          continue;
        }
        try {
          const s = await snapshot(client, req, session);
          this.results = this.results.filter(old => old.request.pane !== req.pane || old.request.actor !== req.actor);
          this.results.push(s);
        } catch {}
      }
    } catch {
    } finally {
      client?.close();
      this.running = false;
    }
  }
}
