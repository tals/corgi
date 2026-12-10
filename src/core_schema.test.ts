import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import * as protocol from "./protocol";
import * as json from "./json";
import * as session from "./session";
import * as viewer from "./viewer_protocol";
import { Server } from "./server";
import { Client } from "./peer";
import { Pane } from "./runtime";
import { Workspace } from "./workspace";
import { Terminal } from "./pane/terminal";
import { Worker, Request, Result, Slot } from "./activity/worker";
import { Worker as UsageWorker, Tail } from "./usage/worker";
import { Tokens } from "./usage/live";
import { Call } from "./activity/tools";
import { parseLabel } from "./activity/summary";
import { captureManifest } from "./persist/handoff";
import * as link from "./link";
import { checkpoint_version, handoff_version } from "./persist/migrations";
import { validateCheckpoint } from "./persist/schema";
import { Preview } from "./launch/preview";
import { preview as restorePreview } from "./agent_launcher";
import { Option } from "./inference/models";
import { Provider } from "./providers";

const schemas = Object.fromEntries(
  ["protocol", "viewer", "handoff", "checkpoint"].map(name => [
    name,
    readFileSync(new URL(`./fixtures/${name}.schema`, import.meta.url), "utf8"),
  ]),
);

/** An enum's members; `provider` stands for every provider. */
function members(type: string): string[] {
  return type
    .slice(5)
    .split(" ")
    .flatMap(m => (m === "provider" ? Provider.all : [m]));
}
// Runtime conformance replaces Zig's compile-time reflected-type comparison.
// Every object in the captured value carries exactly the fields its schema
// lists, so adding, removing or renaming a field fails here until the
// schema says so. Branches absent from the captured value are covered by
// their module tests. A partial value holds only some of the root's fields.
function validate(schema: string, value: unknown, root: "whole" | "partial" = "whole"): void {
  const types = new Map(
    schema
      .trim()
      .split("\n")
      .map(line => line.split(": ") as [string, string]),
  );
  const below = (path: string) => [...types.keys()].filter(p => p.startsWith(path) && ".[?|{".includes(p[path.length]));
  function walk(item: any, path: string): void {
    const type = types.get(path);
    if (type === undefined) return structure(item, path);
    if (type === "any" || type.startsWith("versioned ")) return;
    if (type === "optional") {
      if (item !== null) walk(item, path + "?");
    } else if (type === "one of") {
      expect(typeof item, path).toBe("object");
      expect(Object.keys(item), path).toHaveLength(1);
      const tag = Object.keys(item)[0];
      expect(below(`${path}|${tag}`).length || types.has(`${path}|${tag}`), `${path}|${tag}`).toBeTruthy();
      walk(item[tag], `${path}|${tag}`);
    } else if (type === "provider") expect(Provider.parse(item), path).not.toBeNull();
    else if (type.startsWith("enum ")) expect(members(type), path).toContain(item);
    else if (type === "bool") expect(typeof item, path).toBe("boolean");
    else if (type === "{}") expect(item, path).toEqual({});
    else if (type === "string" || type.startsWith("custom bounded_text.")) {
      expect(typeof item === "string" || Array.isArray(item), path).toBe(true);
      const length = typeof item === "string" ? Buffer.byteLength(item) : item.length;
      const capacity = type.match(/\((\d+)\)/);
      if (capacity) expect(length, path).toBeLessThanOrEqual(Number(capacity[1]));
    } else if (/^(?:[ui]\d+|usize|c_int)$/.test(type)) {
      expect(typeof item === "bigint" || (typeof item === "number" && Number.isInteger(item)), path).toBe(true);
      const bits = type === "usize" ? 64 : type === "c_int" ? 32 : Number(type.slice(1));
      const signed = type.startsWith("i") || type === "c_int";
      const n = BigInt(item);
      expect(n, path).toBeGreaterThanOrEqual(signed ? -(1n << BigInt(bits - 1)) : 0n);
      expect(n, path).toBeLessThanOrEqual((1n << BigInt(signed ? bits - 1 : bits)) - 1n);
    } else if (/^f\d+$/.test(type)) expect(typeof item, path).toBe("number");
    else expect(type, path).toStartWith("custom ");
  }
  function structure(item: any, path: string): void {
    const paths = below(path);
    expect(paths.length, `${path} is not in the schema`).toBeGreaterThan(0);
    const next = paths[0].slice(path.length);
    if (next.startsWith("[")) {
      const index = next.slice(0, next.indexOf("]") + 1);
      expect(Array.isArray(item), path).toBe(true);
      if (index !== "[]") expect(item.length, path).toBe(Number(index.slice(1, -1)));
      for (const element of item) walk(element, path + index);
    } else if (next.startsWith("{provider}")) {
      expect(typeof item, path).toBe("object");
      for (const [key, entry] of Object.entries(item)) {
        expect(Provider.parse(key), `${path}: ${key}`).not.toBeNull();
        walk(entry, path + "{provider}");
      }
    } else {
      expect(item !== null && typeof item === "object" && !Array.isArray(item), path).toBe(true);
      const fields = new Set(paths.map(p => p.slice(path.length + 1).match(/^[^.[?|{]+/)![0]));
      const keys = Object.keys(item);
      for (const key of keys) expect(fields.has(key), `${path}.${key} is not in the schema`).toBe(true);
      if (path !== "$" || root === "whole")
        for (const field of fields) expect(keys.includes(field), `${path}.${field} is missing`).toBe(true);
      for (const key of keys) walk(item[key], `${path}.${key}`);
    }
  }
  walk(value, "$");
}

function fixture() {
  const server = new Server("", "", "0".repeat(64));
  const workspace = new Workspace(1, "/tmp");
  server.runtime.workspaces.items.push(workspace);
  server.runtime.workspaces.next_id = 2;
  const terminal = new Terminal(80, 24);
  terminal.feed("schema boundary");
  const pane = new Pane(1, terminal, "/tmp");
  workspace.model.newTab("schema");
  server.runtime.panes.push(pane);
  server.runtime.inference.available.push(
    Object.assign(new Option(), {
      provider: "opencode2",
      model: "openai/gpt-6-luna",
      name: "GPT-6 Luna",
      plan: "Pro 500",
      subscription: true,
    }),
  );
  const actor = server.runtime.conversations.get("codex", "schema-session");
  actor.workspace = 1;
  actor.model.price = { label: "catalog", input: 1250n, output: 5000n };
  pane.attachment.select(actor);
  const client = new Client(
    null,
    () => {},
    () => {},
    false,
  );
  server.clients.push(client);
  const preview = new Preview();
  preview.options.claude.limits = "metered";
  preview.options.claude.login = { id: "user/org", email: "me@work.dev", service: "claude", workspace: "org" };
  preview.options.claude.spend = {
    used_minor: 59,
    limit_minor: null,
    currency: "USD",
    exponent: 2,
    period_start: 1790812800,
    reset_at: 1793491200,
  };
  preview.options.claude.spend_daily = [
    { day: 1790726400, period_start: 1788220800, used_minor: 12000 },
    { day: 1790812800, period_start: 1790812800, used_minor: 59 },
  ];
  preview.options.codex.limits = "metered";
  preview.options.codex.spend = {
    used_minor: 38820,
    limit_minor: 25000000,
    currency: null,
    exponent: 2,
    period_start: 1790812800,
    reset_at: 1793491200,
  };
  preview.names.claude = "Personal";
  preview.accounts = [
    { provider: "claude", account: "work", name: "Work", managed: true, option: preview.options.claude },
  ];
  client.launch_preview = {
    cwd: "/tmp",
    preview,
    checked: 0,
    history_asked: false,
    history_epoch: 0n,
    history_sent: 0n,
  };
  return {
    server,
    client,
    dispose() {
      server.runtime.destroy();
      (server as any).loop.close();
    },
  };
}

test("the runtime wire matches protocol.version", () => {
  expect(protocol.version).toBe(5);
  // `hello` and `server.reload` stay on 1 so new clients find old daemons; see HACKING.md.
  expect(protocol.management_version).toBe(1);
  expect(createHash("sha256").update(schemas.protocol).digest("hex")).toBe(
    "c662d06c92b736b733c1a2c42e15ff55a3233f7d178e11128208d3adfa1ff92f",
  );
  const { server, client, dispose } = fixture();
  try {
    validate(schemas.protocol, { envelope: { request_id: 42 } }, "partial");
    const snapshot = json.parse(json.stringify(session.snapshot(server.runtime)));
    validate(schemas.protocol, { snapshot }, "partial");
    server.runtime.panes[0].status = {
      owner: process.pid,
      parent: process.ppid,
      state: "blocked",
      attention: "needs_input",
      text: "3 questions",
      name: "Whistle",
      changed_at: 1000,
      unread: false,
    };
    const withStatus = json.parse(json.stringify(session.snapshot(server.runtime)));
    validate(schemas.protocol, { snapshot: withStatus }, "partial");
    expect(withStatus.panes[0].status).toEqual({
      state: "blocked",
      attention: "needs_input",
      text: "3 questions",
      name: "Whistle",
      changed_at: 1000,
      unread: false,
    });
    server.runtime.panes[0].status = null;
    const preview = json.parse(json.stringify(client.launch_preview!.preview));
    validate(schemas.protocol, { launch_preview: preview }, "partial");
    expect(restorePreview(preview).on_demand.pi).toBe(false);
    expect(restorePreview(preview).options.claude.spend).toEqual(client.launch_preview!.preview.options.claude.spend);
    expect(restorePreview(preview).options.codex.spend).toEqual(client.launch_preview!.preview.options.codex.spend);
    expect(restorePreview(preview).options.claude.login).toEqual(client.launch_preview!.preview.options.claude.login);
    delete preview.options.claude.login;
    expect(restorePreview(preview).options.claude.login).toBeNull();
    expect(restorePreview(preview).options.claude.spend_daily).toEqual(
      client.launch_preview!.preview.options.claude.spend_daily,
    );
    delete preview.options.claude.spend_daily;
    expect(restorePreview(preview).options.claude.spend_daily).toEqual([]);
    delete preview.options.claude.spend;
    expect(restorePreview(preview).options.claude.spend).toBeNull();
    expect(snapshot.panes[0].agent.session).toBe("schema-session");
    expect(snapshot.conversations[0].model_price).toEqual({ label: "catalog", input: 1250, output: 5000 });
    const wrong = structuredClone(snapshot);
    wrong.panes[0].id = -1;
    expect(() => validate(schemas.protocol, { snapshot: wrong }, "partial")).toThrow();
    for (const event of [null, 3, "event", [1, {}], { arbitrary: true }]) {
      const request = protocol.decode("hook", {
        provider: "codex",
        pane: 1,
        event,
      });
      validate(schemas.protocol, { requests: { hook: request } }, "partial");
      expect(request.event).toEqual(event);
    }
  } finally {
    dispose();
  }
});

test("every agent view a snapshot carries lists the same fields", () => {
  const fields = (prefix: string) =>
    schemas.protocol
      .split("\n")
      .filter(line => line.startsWith(prefix))
      .map(line => line.slice(prefix.length));
  const listed = fields("$.snapshot.panes[].agent.");
  // One function builds the views of panes, conversations and headless sessions.
  expect(fields("$.snapshot.conversations[].agent.")).toEqual(listed);
  expect(fields("$.snapshot.headless_sessions[].agent?.")).toEqual(listed);
  const { server, dispose } = fixture();
  try {
    const snapshot = json.parse(json.stringify(session.snapshot(server.runtime)));
    expect(Object.keys(snapshot.panes[0].agent).sort()).toEqual(
      [...new Set(listed.map(field => field.split(/[.?:]/)[0]))].sort(),
    );
  } finally {
    dispose();
  }
});

test("the viewer wire matches viewer_version.version", async () => {
  expect(protocol.viewer_version).toBe(4);
  expect(createHash("sha256").update(schemas.viewer).digest("hex")).toBe(
    "2a51d64882d5d03ae1694ddf1ec1abca8d9f71050a503f6928a07ec5f5c45814",
  );
  const { server, client, dispose } = fixture();
  let view: any;
  client.queue = value => {
    view = json.parse(json.stringify(value));
  };
  client.viewer = true;
  client.viewer_id = 1;
  client.view_workspace = 1;
  try {
    await viewer.sync(
      server,
      client,
      protocol.decode("viewer.sync", {
        interests: [{ pane: 1, cols: 80, rows: 24 }],
        focus: 1,
        workspace: 1,
        watched: false,
        active: false,
        ack: 0,
        session_hash: 0,
        resources_hash: 0,
        resources: false,
        resource_detail: null,
        worktree_detail: null,
      }),
    );
    validate(schemas.viewer, { view }, "partial");
    expect(view.surfaces).toHaveLength(1);
    expect(view.surfaces[0].surface.lines.join("\n")).toContain("schema boundary");
    expect(() => validate(schemas.viewer, { view: { ...view, viewer_protocol: -1 } }, "partial")).toThrow();
  } finally {
    dispose();
  }
});

test("saved handoff format matches its version", async () => {
  expect(handoff_version).toBe(7);
  expect(checkpoint_version).toBe(6);
  expect(createHash("sha256").update(schemas.handoff).digest("hex")).toBe(
    "3d56d0b3727f4d6294a3aa7d5fdbc2d9fb3ce93bd387027365f171960b7fc8a7",
  );
  const { server, client, dispose } = fixture();
  const summaries = new Worker();
  const request = new Request();
  request.conversation.remember("turn", "Running tests", parseLabel("Running tests")!);
  summaries.slots[0] = new Slot(request);
  summaries.slots[0].result = new Result(request, parseLabel("Running unit tests"), "amend");
  (server as any).summaries = summaries;
  await summaries.pause();
  const usage = new UsageWorker(),
    tail = Object.assign(new Tail(), { actor: 1, opened: true, inode: 7, device: 1, offset: 42 }),
    call = new Call();
  tail.progress.bind("turn");
  call.id = 5n;
  call.append("Bash: ls");
  tail.progress.save(call, true);
  tail.live.previous = new Tokens({ input: 10n });
  tail.live.ordinal = 3n;
  tail.ended.add("task");
  usage.watchers.set(1, tail);
  server.usage = usage;
  await usage.pause();
  // One link a connection carries, one waiting with the viewer it had.
  const carried = new link.Link(),
    waiting = new link.Link();
  carried.record(1n, { ok: true, result: { pane: 1 } });
  waiting.viewer = { viewer_id: 2, active_seq: 3, view_workspace: 1, controls: [], next_control: 1n, last_control: 0n };
  waiting.detached_at = 1_700_000_000_000;
  for (const l of [carried, waiting]) server.links.set(l.id, l);
  client.link = carried;
  Object.assign(client, { viewer: true, viewer_id: 4 });
  try {
    const captured = json.parse(json.stringify(captureManifest(server, 9, null, 5)));
    validate(schemas.handoff, captured);
    expect(captured.links).toHaveLength(2);
    expect(captured.links[0].viewer.viewer_id).toBe(4);
    expect(captured.requester).toBe(9);
    expect(captured.start_lock).toBe(5);
    validateCheckpoint(captured.runtime);
    validate(schemas.checkpoint, captured.runtime);
    server.runtime.panes[0].status = {
      owner: process.pid,
      parent: process.ppid,
      state: "blocked",
      attention: "needs_input",
      text: "3 questions",
      name: "Whistle",
      changed_at: 1000,
      unread: false,
    };
    const capturedWithStatus = json.parse(json.stringify(captureManifest(server, 9, null, 5)));
    validate(schemas.handoff, capturedWithStatus);
    validateCheckpoint(capturedWithStatus.runtime);
    validate(schemas.checkpoint, capturedWithStatus.runtime);
    expect(capturedWithStatus.runtime.panes[0].status).toEqual(server.runtime.panes[0].status);
    server.runtime.panes[0].status = null;
    expect(captured.runtime.panes[0].binding.actor).toBe(1);
    expect(captured.summaries.pool.slots).toHaveLength(4);
    expect(captured.usage[0].position.offset).toBe(42);
    expect(captured.usage[0].file.offset).toBe(42);
    expect(captured.usage[0].progress.pending[0].value).toBe("Bash: ls");
    expect(() => validate(schemas.handoff, { ...captured, requester: "bad" })).toThrow();
  } finally {
    await summaries.stop();
    dispose();
  }
});

test("a schema shows a JSON value a provider or command defines as any", () => {
  const schema = "$.event: any\n$.seq: optional\n$.seq?: i64\n";
  for (const event of [null, false, 3, "event", [], { nested: [1] }]) validate(schema, { event, seq: null });
  expect(() => validate(schema, { event: {}, seq: "not an integer" })).toThrow();
});

test("a value matches its schema only with exactly the fields the schema lists", () => {
  const schema = "$.pane.id: u32\n$.pane.name: optional\n$.pane.name?: string\n";
  validate(schema, { pane: { id: 1, name: null } });
  expect(() => validate(schema, { pane: { id: 1, name: null, added: true } })).toThrow();
  expect(() => validate(schema, { pane: { id: 1 } })).toThrow();
  expect(() => validate(schema, { pane: { id: 1, title: null } })).toThrow();
});
