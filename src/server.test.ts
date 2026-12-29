import { captureDaemonLog } from "./fixtures/event_log";
import { existsSync, linkSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import * as wire_websocket from "./wire_websocket";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect, setSystemTime, spyOn } from "bun:test";
import { Server } from "./server";
import * as agentModels from "./agent_models";
import { Preview } from "./launch/preview";
import { Launch, Pane } from "./runtime";
import { Terminal } from "./pane/terminal";
import { Store, Workspace } from "./workspace";
import * as handoff from "./persist/handoff";
import * as handoffRollback from "./persist/handoff_rollback";
import * as json from "./json";
import * as protocol from "./protocol";
import * as session from "./session";
import * as worktreeAdd from "./worktree_add";
import * as link from "./link";
import * as client_socket from "./fixtures/client_socket";
import { scopedEnv } from "./fixtures/env";
import * as settings from "./settings";
import { Reply } from "./peer";
import * as archiveInventory from "./archive_inventory";
import * as workspaceActivity from "./workspace_activity";
import * as headless from "./headless";
function fixture() {
  const server = new Server("", "", "0".repeat(64));
  return {
    server,
    dispose: () => {
      server.runtime.destroy();
      (server as any).loop.close();
    },
  };
}
/** A daemon whose model reads wait until the test settles `pending`, and a
 * client whose requests wait until it resumes. */
function modelReads() {
  const { server, dispose } = fixture(),
    pending = Promise.withResolvers<agentModels.Choice[]>(),
    reader = spyOn(agentModels, "read").mockReturnValue(pending.promise),
    socket = new client_socket.Recorder(),
    cl = server.addClient(socket, false);
  return {
    server,
    pending,
    reader,
    socket,
    cl,
    close() {
      pending.resolve([]);
      reader.mockRestore();
      cl.close();
      dispose();
    },
  };
}
test("snapshot worktree interest belongs to its client without attaching a viewer", async () => {
  const { server, dispose } = fixture(),
    first = server.addClient(null, false),
    second = server.addClient(null, false);
  spyOn(first, "queue").mockImplementation(() => {});
  spyOn(second, "queue").mockImplementation(() => {});
  server.runtime.workspaces.items.push(new Workspace(1, "/tmp"));
  try {
    await server.request(first, { op: "session.snapshot", protocol: protocol.version, worktree_detail: 1 });
    expect(first.worktree_detail).toBe(1);
    expect(first.viewer).toBe(false);
    expect(first.interests).toEqual([]);
    expect(server.runtime.panes).toEqual([]);
    await server.request(second, { op: "session.snapshot", protocol: protocol.version });
    expect(second.worktree_detail).toBeNull();
    expect(first.worktree_detail).toBe(1);
    await server.request(first, { op: "session.snapshot", protocol: protocol.version, worktree_detail: null });
    expect(first.worktree_detail).toBeNull();
    first.viewer = true;
    first.worktree_detail = 1;
    await server.request(first, { op: "session.snapshot", protocol: protocol.version });
    expect(first.worktree_detail).toBe(1);
  } finally {
    first.close();
    second.close();
    dispose();
  }
});
test("a resumed viewer can request and clear background worktree details through snapshots", async () => {
  const { server, dispose } = fixture(),
    old = server.addClient(null, false),
    next = server.addClient(null, false);
  spyOn(old, "queue").mockImplementation(() => {});
  spyOn(next, "queue").mockImplementation(() => {});
  server.runtime.workspaces.items.push(new Workspace(1, "/tmp"));
  try {
    await server.request(old, { op: "link.open", protocol: protocol.version });
    Object.assign(old, { viewer: true, viewer_id: 5, worktree_detail: 1 });
    await server.request(next, { op: "link.resume", protocol: protocol.version, link: old.link!.id });
    expect(next.viewer).toBe(true);
    expect(next.stream).toBeNull();
    expect(next.worktree_detail).toBeNull();
    await server.request(next, { op: "session.snapshot", protocol: protocol.version, worktree_detail: 1 });
    expect(next.worktree_detail).toBe(1);
    await server.request(next, { op: "session.snapshot", protocol: protocol.version });
    expect(next.worktree_detail).toBe(1);
    await server.request(next, { op: "session.snapshot", protocol: protocol.version, worktree_detail: null });
    expect(next.worktree_detail).toBeNull();
    expect(next.interests).toEqual([]);
  } finally {
    old.close();
    next.close();
    dispose();
  }
});
/** A server whose saved state goes to a folder of its own. */
function saving() {
  const directory = mkdtempSync(join(tmpdir(), "corgi-auto-order-")),
    server = new Server(join(directory, "s"), "", "0".repeat(64));
  return {
    server,
    dispose: async () => {
      await server.flushWorkspaceWrites();
      server.runtime.destroy();
      (server as any).loop.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}
/** The fade step each workspace's viewers last heard. */
const staleSteps = (server: Server) => Reflect.get(server, "stale_steps") as Map<number, number>;
test("session snapshots are shared by subscribers and skipped without them", () => {
  const { server, dispose } = fixture(),
    snapshot = spyOn(session, "snapshot"),
    first: unknown[] = [],
    second: unknown[] = [];
  try {
    const publish = () => Reflect.get(server, "publish").call(server);
    publish();
    expect(snapshot).not.toHaveBeenCalled();
    server.clients.push(
      { subscribed: true, subscribed_output: true, queue: (value: unknown) => first.push(value) } as any,
      { subscribed: true, subscribed_output: true, queue: (value: unknown) => second.push(value) } as any,
    );
    server.runtime.wrote();
    publish();
    expect(snapshot).toHaveBeenCalledTimes(1);
    expect(first[0]).toBe(second[0]);
    publish();
    expect(snapshot).toHaveBeenCalledTimes(1);
    server.clients = [];
    server.runtime.wrote();
    publish();
    expect(snapshot).toHaveBeenCalledTimes(1);
  } finally {
    snapshot.mockRestore();
    dispose();
  }
});
test("a subscriber that leaves out output hears only what viewers would show changing", () => {
  const { server, dispose } = fixture(),
    snapshot = spyOn(session, "snapshot"),
    heard: unknown[] = [];
  try {
    const publish = () => Reflect.get(server, "publish").call(server);
    server.clients.push({ subscribed: true, subscribed_output: false, queue: (v: unknown) => heard.push(v) } as any);
    server.runtime.refreshed();
    publish();
    expect(heard).toHaveLength(1);
    server.runtime.wrote();
    publish();
    expect(heard).toHaveLength(1);
    server.runtime.changed();
    publish();
    expect(heard).toHaveLength(2);
  } finally {
    snapshot.mockRestore();
    dispose();
  }
});
test("publishing agent entries preserves request order without snapshot subscribers", () => {
  const { server, dispose } = fixture(),
    snapshot = spyOn(session, "snapshot"),
    workspace = new Workspace(1, "/tmp"),
    publish = () => Reflect.get(server, "publish").call(server),
    output: unknown[] = [];
  server.runtime.workspaces.items.push(workspace);
  const panes = ["first", "second"].map(title => {
    const id = workspace.model.newTab(title),
      pane = new Pane(id, new Terminal(20, 4), "/tmp");
    server.runtime.panes.push(pane);
    return pane;
  });
  const ordered = () =>
    workspace.agent_order
      .slice()
      .filter(target => "pane" in target && server.runtime.pane(target.pane)!.agent().provider);
  try {
    publish();
    // Hook requests arrive in the reverse of tab order, before any daemon tick.
    for (const pane of panes.toReversed()) {
      pane.agent().provider = "claude";
      pane.agent().state = "working";
      server.runtime.changed();
      const before = server.runtime.revision;
      publish();
      expect(ordered()[0]).toEqual({ pane: pane.id });
      expect(server.runtime.revision).toBe(before + 1n);
      publish();
      expect(server.runtime.revision).toBe(before + 1n);
      expect(snapshot).not.toHaveBeenCalled();
    }
    expect(ordered()).toEqual(panes.map(pane => ({ pane: pane.id })));
    expect(panes.map(pane => workspace.model.tabForPane(pane.id))).toEqual([0, 1]);

    server.clients.push({ subscribed: true, queue: (value: unknown) => output.push(value) } as any);
    panes[0].agent().state = "idle";
    panes[0].agent().attention = "finished";
    server.runtime.changed();
    const before = server.runtime.revision;
    publish();
    expect(server.runtime.revision).toBe(before + 1n);
    expect(snapshot).toHaveBeenCalledTimes(1);
    expect(output).toHaveLength(1);
    publish();
    expect(server.runtime.revision).toBe(before + 1n);
    expect(snapshot).toHaveBeenCalledTimes(1);
  } finally {
    snapshot.mockRestore();
    dispose();
  }
});
test("publishing resolves relative launch accounts before the pane changes directory", () => {
  const { server, dispose } = fixture(),
    snapshot = spyOn(session, "snapshot"),
    workspace = new Workspace(1, "/a"),
    pane = new Pane(workspace.model.newTab("custom agent"), new Terminal(20, 4), "/a"),
    publish = () => Reflect.get(server, "publish").call(server);
  server.runtime.workspaces.items.push(workspace);
  server.runtime.panes.push(pane);
  pane.launch = new Launch(undefined, "CLAUDE_CONFIG_DIR=acct claude");
  try {
    publish();
    pane.cwd = "/b";
    expect(pane.account()).toBe("/a/acct");
    expect(new Launch(undefined, "CLAUDE_CONFIG_DIR=acct claude").account("claude", pane.cwd)).toBe("/b/acct");
    server.runtime.changed();
    publish();
    expect(pane.account()).toBe("/a/acct");
    expect(snapshot).not.toHaveBeenCalled();
  } finally {
    snapshot.mockRestore();
    dispose();
  }
});
test("idle collection uses elapsed time and still collects on the first timer tick", async () => {
  const { server, dispose } = fixture();
  let tick: () => void = () => {
    throw Error("CollectionTimerNotInstalled");
  };
  const monotonic = spyOn(performance, "now").mockReturnValue(0),
    wall = spyOn(Date, "now").mockReturnValue(10000),
    collect = spyOn(server as any, "collect").mockResolvedValue(undefined),
    interval = spyOn(globalThis, "setInterval").mockImplementation(((callback: () => void) => {
      tick = callback;
      return 0;
    }) as typeof setInterval);
  try {
    server.dirty = false;
    Reflect.get(server, "startLoop").call(server);
    tick();
    await Reflect.get(server, "jobs");
    expect(collect).toHaveBeenCalledTimes(1);

    monotonic.mockReturnValue(249);
    wall.mockReturnValue(5000);
    tick();
    await Reflect.get(server, "jobs");
    expect(collect).toHaveBeenCalledTimes(1);
    monotonic.mockReturnValue(250);
    wall.mockReturnValue(1000);
    tick();
    await Reflect.get(server, "jobs");
    expect(collect).toHaveBeenCalledTimes(2);

    monotonic.mockReturnValue(251);
    server.dirty = true;
    tick();
    await Reflect.get(server, "jobs");
    expect(collect).toHaveBeenCalledTimes(3);

    // A pending bell doesn't wait for the idle cadence.
    server.dirty = false;
    monotonic.mockReturnValue(300);
    server.bell = true;
    tick();
    await Reflect.get(server, "jobs");
    expect(collect).toHaveBeenCalledTimes(4);
    server.bell = false;
    // An attached viewer's launcher subscription waits unless it has news.
    const viewer = server.addClient(null, false);
    viewer.launch_preview = {
      cwd: "/",
      preview: new Preview(),
      checked: 0,
      history_asked: false,
      history_epoch: 0n,
      history_sent: 0n,
    };
    monotonic.mockReturnValue(350);
    tick();
    await Reflect.get(server, "jobs");
    expect(collect).toHaveBeenCalledTimes(4);
  } finally {
    interval.mockRestore();
    collect.mockRestore();
    wall.mockRestore();
    monotonic.mockRestore();
    dispose();
  }
});
test("a viewer's protocol version is checked before its request is decoded", async () => {
  const { server, dispose } = fixture(),
    messages: any[] = [];
  try {
    const cl = { protocol_version: null, queue: (value: any) => messages.push(value) } as any;
    const { version, viewer_version } = protocol;
    await server.request(cl, {
      op: "viewer.sync",
      protocol: version,
      viewer_protocol: viewer_version + 1,
      interests: "x",
    });
    expect(messages).toEqual([{ err: "UnsupportedViewerProtocol", viewer_protocol: viewer_version }]);
    await expect(
      server.request(cl, { op: "viewer.sync", protocol: version, viewer_protocol: viewer_version, interests: "x" }),
    ).rejects.toThrow("UnexpectedToken");
  } finally {
    dispose();
  }
});
test("one client's or pane's error must not end the daemon loop", async () => {
  const { server, dispose } = fixture(),
    ran: string[] = [];
  using capture = captureDaemonLog("error");
  try {
    (server as any).enqueue(async () => {
      ran.push("failed");
      throw Error("DisconnectedClient");
    });
    (server as any).enqueue(async () => {
      ran.push("next client");
    });
    await (server as any).jobs;
    expect(ran).toEqual(["failed", "next client"]);
    expect(capture.output.mock.calls.map(([s]) => String(s))).toEqual([expect.stringContaining("daemon job failed")]);
  } finally {
    dispose();
  }
});
test("a cancelled branch read cannot release a later request when it finishes", async () => {
  const { server, dispose } = fixture(),
    client = server.addClient(null, false),
    reloader = server.addClient(null, false),
    first = Promise.withResolvers<Awaited<ReturnType<typeof worktreeAdd.branches>>>(),
    second = Promise.withResolvers<Awaited<ReturnType<typeof worktreeAdd.branches>>>(),
    branches = spyOn(worktreeAdd, "branches").mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise),
    replace = spyOn(handoff, "replace").mockRejectedValue(Error("ReloadCandidateFailed")),
    replies = spyOn(client, "queue").mockImplementation(() => {}),
    done = spyOn(client, "done").mockImplementation(() => {}),
    query = protocol.envelope("git.branches", { workspace: 1 });
  try {
    await server.request(client, query);
    expect(client.held).toBe(true);
    await expect(
      server.request(reloader, protocol.envelope("server.reload", { executable: "/missing-corgi" })),
    ).rejects.toThrow("ReloadCandidateFailed");
    expect(replies.mock.calls).toEqual([[{ err: "Reloading" }]]);
    expect(client.held).toBe(false);
    expect(done).toHaveBeenCalledTimes(1);

    await server.request(client, query);
    expect(client.held).toBe(true);
    first.resolve([]);
    await new Promise(resolve => setImmediate(resolve));
    expect(client.held).toBe(true);
    expect(done).toHaveBeenCalledTimes(1);
    expect(replies).toHaveBeenCalledTimes(1);

    second.resolve([]);
    await new Promise(resolve => setImmediate(resolve));
    expect(client.held).toBe(false);
    expect(done).toHaveBeenCalledTimes(2);
    expect(replies.mock.calls).toEqual([[{ err: "Reloading" }], [{ ok: true, branches: [] }]]);
  } finally {
    first.resolve([]);
    second.resolve([]);
    await new Promise(resolve => setImmediate(resolve));
    branches.mockRestore();
    replace.mockRestore();
    replies.mockRestore();
    done.mockRestore();
    dispose();
  }
});
test("a buffered data reply delivers the latest wake when it drains", async () => {
  const { server, dispose } = fixture(),
    socket = new client_socket.Recorder(),
    control = server.addClient(null, false),
    data = server.addClient(socket);
  control.viewer = true;
  control.viewer_id = 1;
  try {
    await server.request(data, protocol.envelope("viewer.watch", { viewer: 1 }));
    data.queue({ request_id: 1, ok: true, data: "x".repeat(3 * 1024 * 1024) });
    // The socket hasn't written it yet.
    socket.buffered = 3 * 1024 * 1024;
    for (let i = 0; i < 2; i++) {
      server.runtime.refreshed();
      server.dirty = true;
      Reflect.get(server, "publish").call(server);
    }
    expect(server.dirty).toBe(false);
    expect(socket.lines().map(reply => reply.type ?? reply.request_id ?? reply.ok)).toEqual([true, 1]);
    socket.buffered = 0;
    data.flushed();
    const replies = socket.lines();
    expect(replies.map(reply => reply.type ?? reply.request_id ?? reply.ok)).toEqual([true, 1, "viewer.wake"]);
    expect(replies[1].data.length).toBe(3 * 1024 * 1024);
    data.flushed();
    server.dirty = true;
    Reflect.get(server, "publish").call(server);
    expect(socket.lines()).toHaveLength(3);
  } finally {
    data.close();
    control.close();
    dispose();
  }
});
test("attention prioritizes input within a burst and releases the next completion", () => {
  const { server, dispose } = fixture();
  try {
    server.attention(true, "blocked");
    server.attention(true, "idle");
    (server as any).flushBell(2000);
    expect(server.bell_seq).toBe(1n);
    expect(server.last_bell_kind).toBe("needs_input");
    expect(server.bell_kind).toBe("none");
    const actor = server.runtime.conversations.get("codex", "session");
    actor.state.observation.completed = 1n;
    server.attention(true, "idle");
    (server as any).flushBell(3000);
    expect(server.bell_seq).toBe(1n);
    (server as any).flushBell(3501);
    expect(server.bell_seq).toBe(2n);
    expect(server.last_bell_kind).toBe("finished");
    server.attention(true, "idle");
    actor.state.observation.read = 1n;
    (server as any).flushBell(5500);
    expect(server.bell_seq).toBe(2n);
    expect(server.bell).toBe(false);
    const paused = server.runtime.conversations.get("antigravity", "paused-session");
    paused.state.observation.completed = 1n;
    paused.state.paused = true;
    server.attention(true, "idle");
    (server as any).flushBell(7500);
    expect(server.bell_seq).toBe(2n);
    expect(server.bell).toBe(false);
  } finally {
    dispose();
  }
});

test("input sent into a pane counts as work in it, as a focused viewer's does", () => {
  const { server, dispose } = fixture();
  try {
    const pane = new Pane(1, new Terminal(20, 4), "/tmp");
    server.runtime.panes.push(pane);
    expect(server.inputAt(1)).toBe(0);
    // As `corgi pane send` types a prompt, with no viewer about.
    const before = Date.now();
    pane.terminal.send("again\r");
    expect(server.inputAt(1)).toBeGreaterThanOrEqual(before);
    server.clients.push({ viewer: true, dead: false, view_focus: 1, input_at: before + 60_000 } as any);
    expect(server.inputAt(1)).toBe(before + 60_000);
  } finally {
    dispose();
  }
});
test("provisional pane completions ring until their receipts are read", () => {
  const { server, dispose } = fixture();
  try {
    const pane = new Pane(1, new Terminal(20, 4), "/tmp");
    server.runtime.panes.push(pane);
    pane.agent().observation.finish("completed", "screen");
    server.attention(true, "idle");
    (server as any).flushBell(2000);
    expect(server.bell_seq).toBe(1n);
    expect(server.last_bell_kind).toBe("finished");
    pane.releaseDetection();
    expect(pane.agent().observation.unread()).toBe(true);
    pane.agent().acknowledge();
    server.attention(true, "idle");
    (server as any).flushBell(4000);
    expect(server.bell_seq).toBe(1n);
    expect(server.bell).toBe(false);
  } finally {
    dispose();
  }
});

test("a handoff keeps a connected viewer in its link, with small and wide counters", async () => {
  for (const seq of [0n, 9007199254740993n]) {
    const source = fixture(),
      target = fixture();
    try {
      const original = source.server.addClient(null, false);
      spyOn(original, "queue").mockImplementation(() => {});
      await source.server.request(original, { op: "link.open", protocol: protocol.version });
      Object.assign(original, { viewer: true, viewer_id: 1, active_seq: 3, view_workspace: 2 });
      original.next_control = seq + 1n;
      original.last_control = seq;
      original.controls = [{ seq, kind: "focus", id: 1 }];
      source.server.bell_seq = seq;
      const captured = handoff.captureManifest(source.server),
        saved = json.parse(json.stringify(captured));
      expect(Object.keys(saved)).not.toContain("clients");
      expect(original.link?.detached_at).toBeNull();
      handoff.restoreMetadata(target.server, saved);
      expect(target.server.instance).toBe(source.server.instance);
      expect(target.server.bell_seq).toBe(seq);
      const resumed = target.server.addClient(null, false),
        replies: any[] = [];
      spyOn(resumed, "queue").mockImplementation(value => void replies.push(value));
      await target.server.request(resumed, { op: "link.resume", protocol: protocol.version, link: original.link!.id });
      expect(replies[0]).toMatchObject({ ok: true, viewer: true });
      expect([resumed.viewer_id, resumed.active_seq, resumed.view_workspace]).toEqual([1, 3, 2]);
      expect([resumed.next_control, resumed.last_control]).toEqual([seq + 1n, seq]);
      expect(resumed.controls).toEqual([{ seq, kind: "focus", id: 1 }]);
    } finally {
      source.dispose();
      target.dispose();
    }
  }
});
test("model requests use their workspace or cwd and keep legacy requests valid", async () => {
  const { server, dispose } = fixture(),
    messages: unknown[] = [],
    reader = spyOn(agentModels, "read").mockImplementation(async (_provider, _account, _quit, cwd) => [
      { id: cwd!, name: "Workspace model" },
    ]),
    cl = { protocol_version: null, queue: (value: unknown) => messages.push(value), done: () => {} } as any;
  server.runtime.workspaces.items.push(new Workspace(1, "/workspace"));
  try {
    for (const [context, cwd] of [
      [{ workspace: 1 }, "/workspace"],
      [{ workspace: 1, cwd: "/worktree" }, "/worktree"],
      [{ cwd: "/outside" }, "/outside"],
      [{}, process.cwd()],
    ] as const) {
      await server.request(cl, { op: "launcher.models", row: "pi", protocol: protocol.version, ...context });
      await Bun.sleep(0);
      expect(reader.mock.calls.at(-1)?.[3]).toBe(cwd);
      expect(messages.at(-1)).toEqual({ ok: true, models: [{ id: cwd, name: "Workspace model" }] });
    }
    await expect(
      server.request(cl, { op: "launcher.models", row: "pi", cwd: "relative", protocol: protocol.version }),
    ).rejects.toThrow("InvalidDirectory");
    expect(reader).toHaveBeenCalledTimes(4);
  } finally {
    reader.mockRestore();
    dispose();
  }
});

test("a model read doesn't hold its connection, and requests for the same list share it", async () => {
  const { server, pending, reader, socket, cl, close } = modelReads();
  try {
    cl.pending.push(
      { op: "launcher.models", row: "codex", protocol: protocol.version, request_id: 17 },
      { op: "launcher.models", row: "codex", protocol: protocol.version, request_id: 18 },
      { op: "ping", protocol: protocol.version, request_id: 19 },
    );
    cl.resume();
    for (let i = 0; i < 3; i++) await (server as any).jobs;
    expect(socket.lines()).toEqual([{ ok: true, pid: process.pid, request_id: 19 }]);
    expect(reader).toHaveBeenCalledTimes(1);
    pending.resolve([{ id: "gpt", name: "GPT" }]);
    await Bun.sleep(0);
    expect(socket.lines().slice(1)).toEqual([
      { ok: true, models: [{ id: "gpt", name: "GPT" }], request_id: 17 },
      { ok: true, models: [{ id: "gpt", name: "GPT" }], request_id: 18 },
    ]);
  } finally {
    close();
  }
});

test("pending model discovery releases the shared request queue", async () => {
  const { server, dispose } = fixture(),
    messages: unknown[] = [],
    pending = Promise.withResolvers<agentModels.Choice[]>(),
    reader = spyOn(agentModels, "read").mockReturnValue(pending.promise),
    cl = {
      protocol_version: null,
      queue: (v: unknown) => messages.push(v),
      done: () => {},
    } as any;
  try {
    (server as any).enqueue(() =>
      server.request(cl, { op: "launcher.models", row: "codex", protocol: protocol.version, request_id: 17 }),
    );
    let serviced = false;
    (server as any).enqueue(async () => {
      serviced = true;
    });
    await Promise.race([(server as any).jobs, Bun.sleep(100)]);
    expect(serviced).toBe(true);
    expect(messages).toEqual([]);
    pending.resolve([{ id: "test", name: "Test" }]);
    await (server as any).jobs;
    await pending.promise;
    await Bun.sleep(0);
    expect(messages).toEqual([{ ok: true, models: [{ id: "test", name: "Test" }], request_id: 17 }]);
  } finally {
    pending.resolve([]);
    await (server as any).jobs;
    reader.mockRestore();
    dispose();
  }
});

for (const failure of [false, true]) {
  test(`model discovery preserves pipelined reply order on ${failure ? "failure" : "success"}`, async () => {
    const { server, pending, reader, socket, cl, close } = modelReads();
    try {
      cl.pending.push(
        { op: "launcher.models", row: "codex", protocol: protocol.version },
        { op: "ping", protocol: protocol.version },
      );
      cl.resume();
      await (server as any).jobs;
      expect(cl.pending).toHaveLength(1);
      expect(socket.sent).toHaveLength(0);
      let serviced = false;
      (server as any).enqueue(async () => {
        serviced = true;
      });
      await (server as any).jobs;
      expect(serviced).toBe(true);
      if (failure) pending.reject(Error("CatalogFailed"));
      else pending.resolve([]);
      await pending.promise.catch(() => {});
      await Bun.sleep(0);
      await (server as any).jobs;
      const replies = socket.lines();
      expect(replies[0]).toEqual(failure ? { err: "CatalogFailed" } : { ok: true, models: [] });
      expect(replies).toHaveLength(2);
      expect(replies[1].ok).toBe(true);
      expect(cl.pending).toHaveLength(0);
    } finally {
      pending.resolve([]);
      await (server as any).jobs;
      close();
    }
  });
}

for (const [request_id, failure] of [
  [undefined, false],
  [41, true],
] as const) {
  test(`a handoff cancels a ${request_id ? "tagged" : "untagged"} model read and ignores its late ${failure ? "failure" : "success"}`, async () => {
    const { server, pending, reader, socket, cl, close } = modelReads();
    try {
      cl.pending.push(
        {
          op: "launcher.models",
          row: "codex",
          protocol: protocol.version,
          ...(request_id === undefined ? {} : { request_id }),
        },
        { op: "ping", protocol: protocol.version },
      );
      cl.resume();
      await (server as any).jobs;
      server.pause();
      expect(reader.mock.calls[0][2].aborted).toBe(true);
      await Bun.sleep(0);
      const errors = () => socket.lines().filter(r => !r.ok);
      expect(errors()).toEqual([{ err: "Cancelled", request_id }]);
      if (failure) pending.reject(Error("LateFailure"));
      else pending.resolve([{ id: "late", name: "Late" }]);
      await pending.promise.catch(() => {});
      await Bun.sleep(0);
      expect(errors()).toEqual([{ err: "Cancelled", request_id }]);
      // A failed handoff resumes the client without an extra reply or a stuck busy flag.
      cl.resume();
      await (server as any).jobs;
      await Bun.sleep(0);
      await (server as any).jobs;
      const replies = socket.lines();
      expect(replies).toHaveLength(2);
      expect(replies.filter(r => r.ok)).toHaveLength(1);
    } finally {
      close();
    }
  });
}

test("startup waits are shared, cancellable, and removed when their reporter disconnects", async () => {
  const { server, dispose } = fixture(),
    messages: any[] = [],
    client = { dead: false, protocol_version: null, queue: (v: unknown) => messages.push(v) } as any,
    pane = new Pane(1, new Terminal(80, 24), "/tmp"),
    request = {
      id: "launch-1",
      pane: 1,
      provider: "opencode2" as const,
      phase: "service" as const,
      detail: "",
      started_at: Date.now(),
    };
  server.runtime.panes.push(pane);
  server.clients.push(client);
  const workspace = new Workspace(1, "/tmp");
  workspace.model.newTab("test");
  server.runtime.workspaces.items.push(workspace);
  try {
    await server.request(client, protocol.envelope("startup", request));
    expect(messages.at(-1)).toEqual({ ok: true, cancelled: false });
    expect(session.snapshot(server.runtime).startup_waits).toHaveLength(1);
    expect(session.viewerSnapshot(server.runtime).startup_waits).toHaveLength(1);
    await server.request(
      client,
      protocol.envelope("startup", { ...request, phase: "installing", detail: "mise downloading" }),
    );
    expect(server.runtime.startup_waits[0].phase).toBe("installing");
    await server.request(client, protocol.envelope("startup.kill", { id: "launch-1" }));
    await server.request(client, protocol.envelope("startup", request));
    expect(messages.at(-1)).toEqual({ ok: true, cancelled: true });
    expect(server.runtime.startup_waits[0].started_at).toBe(request.started_at);
    client.dead = true;
    Reflect.get(server, "collectStartups").call(server);
    expect(server.runtime.startup_waits).toEqual([]);
    await expect(server.request(client, protocol.envelope("startup.kill", { id: "launch-1" }))).rejects.toThrow(
      "NoProcess",
    );
  } finally {
    dispose();
  }
});

test("pane I/O and layout edits keep the saved workspace list until a workspace changes", async () => {
  const { server, dispose } = fixture(),
    root = mkdtempSync(join(tmpdir(), "corgi-workspace-save-"));
  using env = scopedEnv({ CORGI_ENV_DIR: root });
  try {
    const { pane, workspace } = await server.execute({ "workspace.create": { name: "Before", cwd: root } });
    const file = Store.statePath(server.socket);
    // Hold the inode so a later atomic replacement cannot reuse its number.
    linkSync(file, join(root, "original"));
    const inode = statSync(file).ino;
    for (const command of [
      { "pane.input": { target: pane, data: "x" } },
      { "pane.keys": { target: pane, text: "left" } },
      { "pane.send": { target: pane, text: "text" } },
      { "pane.read": { target: pane, view: "screen" } },
      { "pane.rename": { target: pane, name: "Shell" } },
      { "workspace.edit": { target: workspace, name: "Before" } },
    ] satisfies protocol.CommandInput[]) {
      await server.execute(command);
      expect(statSync(file).ino).toBe(inode);
    }
    await server.execute({ "workspace.edit": { target: workspace, name: "After" } });
    expect(JSON.parse(readFileSync(file, "utf8")).workspaces[0].name).toBe("After");
  } finally {
    dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test("a numbered command sent again over a link gets its reply without running twice", async () => {
  const { server, dispose } = fixture();
  // The new workspace is saved; keep it out of the user's state.
  const state = mkdtempSync(join(tmpdir(), "corgi-link-state-"));
  using env = scopedEnv({ CORGI_ENV_DIR: state });
  try {
    const cl = server.addClient(null, false),
      queued = spyOn(cl, "queue");
    await server.request(cl, { op: "link.open", protocol: protocol.version });
    const link = cl.link!;
    const create = {
      op: "session.command",
      protocol: protocol.version,
      command: { "workspace.create": { name: "b", cwd: "/tmp" } },
    };
    const before = server.runtime.workspaces.items.length;
    await (server as any).once(cl, link, 1n, { ...create, request_id: 10 });
    await (server as any).once(cl, link, 1n, { ...create, request_id: 20 });
    const replies = queued.mock.calls.map(([value]) => value) as any[];
    expect(server.runtime.workspaces.items.length).toBe(before + 1);
    expect(replies[2]).toEqual({ ...replies[1], request_id: 20 });
    expect(replies[1].request_id).toBe(10);
    expect(replies[1].ok).toBe(true);
  } finally {
    await (server as any).workspaceWrites;
    dispose();
    rmSync(state, { recursive: true, force: true });
  }
});

test("resuming a link brings its viewer back and takes it from a connection that still held it", async () => {
  const { server, dispose } = fixture();
  try {
    const old = server.addClient(null, false),
      next = server.addClient(null, false),
      replies: any[] = [];
    spyOn(old, "queue").mockImplementation(() => {});
    spyOn(next, "queue").mockImplementation(value => void replies.push(value));
    await server.request(old, { op: "link.open", protocol: protocol.version });
    Object.assign(old, { viewer: true, viewer_id: 5, active_seq: 2, next_control: 4n, last_control: 1n });
    old.controls = [{ seq: 3n, kind: "focus", id: 1 }];
    await server.request(next, { op: "link.resume", protocol: protocol.version, link: old.link!.id });
    expect(replies[0]).toEqual({ ok: true, link: next.link!.id, viewer: true });
    expect(old.dead).toBe(true);
    expect([next.viewer, next.viewer_id, next.next_control, next.last_control]).toEqual([true, 5, 4n, 1n]);
    expect(next.controls).toEqual([{ seq: 3n, kind: "focus", id: 1 }]);
    await expect(server.request(next, { op: "link.resume", protocol: protocol.version, link: "gone" })).rejects.toThrow(
      "NoLink",
    );
  } finally {
    dispose();
  }
});

test("a link no connection comes back for is dropped after its grace", async () => {
  const { server, dispose } = fixture();
  try {
    const cl = server.addClient(null, false);
    spyOn(cl, "queue").mockImplementation(() => {});
    await server.request(cl, { op: "link.open", protocol: protocol.version });
    const id = cl.link!.id;
    cl.close();
    expect(server.links.get(id)?.detached_at).not.toBeNull();
    const detached = server.links.get(id)!.detached_at!;
    (server as any).expireLinks(detached + 60_000);
    expect(server.links.has(id)).toBe(true);
    (server as any).expireLinks(detached + 11 * 60_000);
    expect(server.links.has(id)).toBe(false);
  } finally {
    dispose();
  }
});

test("deferred checkout requests cannot record a synthetic replay success", async () => {
  const { server, dispose } = fixture();
  const cl = server.addClient(null, false),
    queued = spyOn(cl, "queue");
  try {
    await server.request(cl, { op: "link.open", protocol: protocol.version });
    const request = {
      op: "worktree.add",
      protocol: protocol.version,
      workspace: 1,
      path: "/not-created",
      branch: "topic",
      base: "main",
    };
    expect(protocol.once("worktree.add")).toBe(false);
    await (server as any).once(cl, cl.link!, 1n, request);
    await (server as any).once(cl, cl.link!, 1n, request);
    expect(queued.mock.calls.slice(1).map(([value]) => value)).toEqual([
      { err: "UnnumberedOperation" },
      { err: "UnnumberedOperation" },
    ]);
  } finally {
    cl.close();
    dispose();
  }
});

test("a handoff carries links and its requester, never connections", () => {
  const { server, dispose } = fixture();
  const viewer = server.addClient(new client_socket.Recorder(), false),
    carried = new link.Link(),
    waiting = new link.Link();
  server.links.set(carried.id, carried);
  server.links.set(waiting.id, waiting);
  viewer.link = carried;
  Object.assign(viewer, { viewer: true, viewer_id: 7 });
  try {
    const saved = handoff.captureManifest(server, 12, 41);
    expect(saved).not.toHaveProperty("clients");
    expect(saved).not.toHaveProperty("listener");
    expect([saved.requester, saved.request_id]).toEqual([12, 41]);
    const [first, second] = saved.links;
    expect([first.id, first.viewer?.viewer_id, first.detached_at !== null]).toEqual([carried.id, 7, true]);
    expect([second.id, second.viewer, second.detached_at]).toEqual([waiting.id, null, null]);
    // The capture leaves the live link as it was, in case the candidate fails.
    expect([carried.detached_at, carried.viewer]).toEqual([null, null]);
  } finally {
    viewer.close();
    dispose();
  }
});
test("a format-6 rollback gets a listener and its requester as a client, without links", () => {
  const { server, dispose } = fixture();
  server.links.set("kept", new link.Link("kept"));
  server.runtime.panes.push(new Pane(1, Terminal.create(20, 4), "/tmp"));
  try {
    const saved = handoff.captureManifest(server, 12, null, -1, true),
      before = json.stringify(saved);
    expect(saved.older_updater).toBe(true);
    const older = handoffRollback.downgrade(saved, 9);
    expect([older.version, older.listener, older.requester]).toEqual([6, 9, 12]);
    expect(json.clone(older.runtime)).toEqual(json.clone(saved.runtime));
    expect(older.clients.map(client => [client.fd, client.viewer])).toEqual([[12, false]]);
    expect(older).not.toHaveProperty("links");
    expect(older).not.toHaveProperty("instance");
    expect(older).not.toHaveProperty("older_updater");
    expect(json.stringify(saved)).toBe(before);
    expect(() => handoffRollback.downgrade({ ...saved, version: 8 }, 9)).toThrow("UnsupportedStateVersion");
    expect(() => handoffRollback.downgrade({ ...saved, runtime: { ...saved.runtime, version: 7 } }, 9)).toThrow(
      "UnsupportedStateVersion",
    );
    expect(handoffRollback.supported(Error("UnsupportedStateVersion"))).toBe(true);
    expect(handoffRollback.supported(Error("InvalidCheckpoint"))).toBe(false);
  } finally {
    dispose();
  }
});
test("a daemon that handed off never takes the socket back", async () => {
  const directory = mkdtempSync(join(tmpdir(), "corgi-handed-")),
    socket = join(directory, "s"),
    server = new Server(socket, "", "0".repeat(64));
  try {
    server.bind();
    server.handed_off = true;
    // An older updater's window ending after the handoff.
    Reflect.get(server, "serve").call(server);
    expect(existsSync(socket)).toBe(false);
  } finally {
    server.unbind();
    server.runtime.destroy();
    Reflect.get(server, "loop").close();
    rmSync(directory, { recursive: true, force: true });
  }
});
test("shutdown tells a viewer there's nothing to reconnect to, unless a reload handed over, and a request why", async () => {
  for (const handed_off of [false, true]) {
    const directory = mkdtempSync(join(tmpdir(), "corgi-shutdown-")),
      server = new Server(join(directory, "s"), "", "0".repeat(64)),
      closed: (number | undefined)[] = [],
      queued: object[] = [];
    const client = (http: boolean) =>
      ({
        http,
        dead: false,
        close: (code?: number) => closed.push(code),
        queue: (value: object) => queued.push(value),
      }) as never;
    try {
      server.handed_off = handed_off;
      server.clients.push(client(false), client(true));
      await server.shutdown();
      expect(closed).toEqual([handed_off ? wire_websocket.reloading : wire_websocket.shutting_down]);
      expect(queued).toEqual([{ err: "ServerShutdown" }]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
});
test("shutdown stops a model read still running, so its agent's CLI doesn't outlive the daemon", async () => {
  const directory = mkdtempSync(join(tmpdir(), "corgi-models-")),
    server = new Server(join(directory, "s"), "", "0".repeat(64)),
    reader = spyOn(agentModels, "read").mockImplementation(
      (_provider, _account, quit) =>
        new Promise(resolve => quit.abortSignal.addEventListener("abort", () => resolve([]))),
    ),
    cl = server.addClient(new client_socket.Recorder(), false);
  try {
    cl.pending.push({ op: "launcher.models", row: "codex", protocol: protocol.version, request_id: 17 });
    cl.resume();
    for (let i = 0; i < 3; i++) await (server as any).jobs;
    const quit = reader.mock.calls[0]![2];
    expect(quit.aborted).toBe(false);
    await server.shutdown();
    expect(quit.aborted).toBe(true);
  } finally {
    reader.mockRestore();
    rmSync(directory, { recursive: true, force: true });
  }
});
test("shutdown stops a server a handoff bound that never took the socket", async () => {
  const directory = mkdtempSync(join(tmpdir(), "corgi-bound-")),
    server = new Server(join(directory, "s"), "", "0".repeat(64)),
    bound = join(directory, `.${process.pid}`);
  try {
    server.bind();
    expect(existsSync(bound)).toBe(true);
    await server.shutdown();
    expect(existsSync(bound)).toBe(false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("pane.view carries switchable and renames the pane only when switching paths", async () => {
  const { server, dispose } = fixture();
  const pane = new Pane(1, Terminal.create(20, 4), "/tmp");
  pane.label = "first.ts";
  server.runtime.panes.push(pane);
  const cl = server.addClient(null, false);
  spyOn(cl, "queue").mockImplementation(() => {});
  try {
    // An older viewer process omitting `switchable` defaults to false.
    await server.request(cl, {
      op: "pane.view",
      protocol: protocol.version,
      pane: pane.id,
      path: "/tmp/first.ts",
      line: 10,
      column: null,
    });
    expect(pane.view?.switchable).toBe(false);
    expect(pane.label).toBe("first.ts");
    // A switchable process naming a different path updates both view and label.
    await server.request(cl, {
      op: "pane.view",
      protocol: protocol.version,
      pane: pane.id,
      path: "/tmp/second.ts",
      line: 20,
      end_line: 24,
      column: null,
      switchable: true,
    });
    expect(pane.view).toMatchObject({
      path: "/tmp/second.ts",
      line: 20,
      end_line: 24,
      column: null,
      switchable: true,
    });
    expect(pane.label).toBe("second.ts");
    // Pausing for an editor clears view without touching the label.
    await server.request(cl, {
      op: "pane.view",
      protocol: protocol.version,
      pane: pane.id,
      path: null,
      line: null,
      column: null,
    });
    expect(pane.view).toBeNull();
    expect(pane.label).toBe("second.ts");
  } finally {
    cl.close();
    dispose();
  }
});
test("auto-order counts agents processing a turn and keeps the groups each tick", async () => {
  const { server, dispose } = saving(),
    r = server.runtime,
    tick = () => Reflect.get(server, "autoOrder").call(server),
    minute = 60_000;
  try {
    const [busy, quiet, other] = [1, 2, 3].map(id => new Workspace(id, "/tmp", `w${id}`));
    r.workspaces.items.push(busy, quiet, other);
    const pane = new Pane(busy.model.newTab(""), Terminal.create(20, 4), "/tmp");
    r.panes.push(pane);
    pane.attachment.provisional.provider = "claude";
    pane.attachment.provisional.state = "working";
    r.work_clock.reading = 30 * minute;
    quiet.active_at = 30 * minute - 20 * minute;
    other.active_at = 30 * minute - 1 * minute;
    busy.active_at = 1;
    tick();
    // Off: groups follow idle time, nothing moves, and no fade goes out.
    expect(busy.active_at).toBe(30 * minute);
    expect(r.workspaces.items.map(w => [w.id, w.group])).toEqual([
      [1, "active"],
      [2, "stale"],
      [3, "active"],
    ]);
    expect(staleSteps(server).get(2) ?? 0).toBe(0);
    const revision = r.revision;
    r.auto_order = { ...r.auto_order, enabled: true };
    tick();
    expect(r.workspaces.items.map(w => w.id)).toEqual([1, 3, 2]);
    expect(staleSteps(server).get(2)).toBe(1);
    expect(r.revision).toBeGreaterThan(revision);
    // Waiting on an answer, paused or blocked isn't work.
    const agent = pane.attachment.provisional;
    for (const change of [
      () => (agent.attention = "needs_input"),
      () => (agent.paused = true),
      () => (agent.state = "blocked"),
    ]) {
      agent.state = "working";
      agent.attention = "none";
      agent.paused = false;
      change();
      const before = (busy.active_at = r.work_clock.reading - 1);
      tick();
      expect(busy.active_at).toBe(before);
    }
  } finally {
    await dispose();
  }
});
test("auto-order counts headless agents processing a turn, but not Corgi's own", async () => {
  const { server, dispose } = saving(),
    r = server.runtime,
    tick = () => Reflect.get(server, "autoOrder").call(server);
  try {
    const ws = new Workspace(1, "/tmp", "w");
    r.workspaces.items.push(ws);
    r.work_clock.reading = 5000;
    const fresh = { corgi: false, exited: false, paused: false, state: "working", attending: "none" },
      headless = {
        ...fresh,
        workspace_id: ws.id,
        status: () => headless.state,
        attention: () => headless.attending,
        agent: () => ({ paused: headless.paused }),
      };
    r.sessions.push(headless as any);
    tick();
    expect(ws.active_at).toBe(5000);
    expect(r.work_clock.last_activity).not.toBeNull();
    for (const change of [
      () => (headless.corgi = true),
      () => (headless.exited = true),
      () => (headless.attending = "needs_input"),
      () => (headless.paused = true),
      () => (headless.state = "idle"),
    ]) {
      Object.assign(headless, fresh);
      change();
      const before = (ws.active_at = r.work_clock.reading - 1);
      tick();
      expect(ws.active_at).toBe(before);
    }
    r.sessions.length = 0;
  } finally {
    await dispose();
  }
});
test("switching auto-order off keeps the order, drops the fade and stops archiving", async () => {
  const { server, dispose } = saving(),
    r = server.runtime,
    tick = () => Reflect.get(server, "autoOrder").call(server),
    jobs = () => Reflect.get(server, "jobs") as Promise<void>,
    minute = 60_000;
  try {
    const [a, due, b] = [1, 2, 3].map(id => new Workspace(id, "/tmp", `w${id}`));
    r.workspaces.items.push(a, due, b);
    r.workspaces.next_id = 4;
    r.auto_order = { enabled: true, pause_after: 1, stale_after: 3, archive_after: 10 };
    r.work_clock.reading = 100 * minute;
    a.active_at = b.active_at = r.work_clock.reading;
    due.active_at = r.work_clock.reading - 9 * minute;
    tick();
    expect(r.workspaces.items.map(w => w.id)).toEqual([1, 3, 2]);
    expect(staleSteps(server).get(due.id)).toBeGreaterThan(0);
    // Off, then due: the order stays, the fade goes and nothing is archived.
    r.auto_order = { ...r.auto_order, enabled: false };
    due.active_at = r.work_clock.reading - 20 * minute;
    const revision = r.revision;
    tick();
    await jobs();
    expect(r.workspaces.items.map(w => w.id)).toEqual([1, 3, 2]);
    expect(staleSteps(server).get(due.id)).toBe(0);
    expect(session.snapshot(r).workspaces.find(w => w.id === due.id)?.stale_step).toBe(0);
    expect(r.revision).toBeGreaterThan(revision);
    expect(due.archived).toBe(false);
    // A closed workspace leaves no bookkeeping behind.
    const checked = Reflect.get(server, "archive_checked") as Map<number, number>;
    checked.set(due.id, 0);
    r.workspaces.items.splice(r.workspaces.items.indexOf(due), 1);
    tick();
    expect(staleSteps(server).has(due.id)).toBe(false);
    expect(checked.has(due.id)).toBe(false);
  } finally {
    await dispose();
  }
});
test("only a prompt submitted to Corgi ends a pause, however it arrives", async () => {
  const { server, dispose } = saving(),
    r = server.runtime;
  const fake = (session: string, corgi: boolean, exited = false) =>
    ({
      corgi,
      exited,
      exited_at: Date.now(),
      ended_read: false,
      provider: "claude",
      session,
      send: () => {
        if (exited) throw Error("HeadlessExited");
      },
      destroy: () => {},
    }) as any;
  let starting: any = null;
  const start = spyOn(headless.Session, "start").mockImplementation(async () => starting);
  try {
    r.workspaces.items.push(new Workspace(1, "/tmp", "w"));
    r.sessions.push(fake("corgi", true), fake("agent", false), fake("ended", true, true));
    const http = server.addClient(null, false);
    const marked = () => {
      const at = r.work_clock.last_activity;
      r.work_clock.last_activity = null;
      return at !== null;
    };
    const send = async (session: string, input: object) => {
      await server
        .request(http, protocol.envelope("headless.send", { provider: "claude", session, input }))
        .catch(() => {});
      return marked();
    };
    expect(await send("corgi", { kind: "answer", request: "permission-1", allow: false })).toBe(false);
    expect(await send("corgi", { kind: "interrupt" })).toBe(false);
    expect(await send("corgi", { kind: "prompt", text: "hi" })).toBe(true);
    // Only a prompt Corgi's session took counts: not a malformed one, one to
    // a session that has ended, or one to an agent's or an unknown session.
    expect(await send("corgi", { kind: "prompt", text: 5 })).toBe(false);
    expect(await send("ended", { kind: "prompt", text: "hi" })).toBe(false);
    expect(await send("agent", { kind: "prompt", text: "hi" })).toBe(false);
    expect(await send("nobody", { kind: "prompt", text: "hi" })).toBe(false);
    // A new conversation starts over HTTP, not the viewer's connection, and
    // counts once its first prompt is sent.
    const begin = async (corgi: boolean, sends = true) => {
      starting = fake("", false, !sends);
      await server
        .request(http, protocol.envelope("headless.start", { provider: "claude", prompt: "hi", cwd: "/tmp", corgi }))
        .catch(() => {});
      return marked();
    };
    expect(await begin(true)).toBe(true);
    expect(await begin(false)).toBe(false);
    expect(await begin(true, false)).toBe(false);
    r.sessions.length = 0;
    http.close();
  } finally {
    start.mockRestore();
    await dispose();
  }
});
test("only a viewer's keys and pastes count as typing in a workspace", async () => {
  const { server, dispose } = saving(),
    r = server.runtime;
  try {
    const ws = new Workspace(1, "/tmp", "w");
    r.workspaces.items.push(ws);
    const pane = new Pane(ws.model.newTab(""), Terminal.create(20, 4), "/tmp");
    pane.terminal.exited = true;
    r.panes.push(pane);
    r.work_clock.reading = 5000;
    const viewer = server.addClient(null, false),
      cli = server.addClient(null, false);
    viewer.viewer = true;
    const input = (cl: typeof viewer, data: string) =>
      server
        .request(cl, protocol.envelope("session.command", { command: { "pane.input": { target: pane.id, data } } }))
        .catch(() => {});
    for (const report of ["\x1b[<64;3;4M", "\x1b[<0;3;4m", "\x1b[I", "\x1b[O\x1b[<65;1;1M"]) {
      await input(viewer, report);
      expect(ws.active_at).toBe(0);
    }
    expect(r.work_clock.last_activity).toBeNull();
    await input(cli, "ls\r");
    expect(ws.active_at).toBe(0);
    await input(viewer, "l");
    expect(ws.active_at).toBe(5000);
    expect(r.work_clock.last_activity).not.toBeNull();
    r.work_clock.reading = 6000;
    await server
      .request(viewer, protocol.envelope("pane.paste", { pane: pane.id, text: "x", image: null }))
      .catch(() => {});
    expect(ws.active_at).toBe(6000);
    viewer.close();
    cli.close();
  } finally {
    await dispose();
  }
});
test("configuring auto-order saves the settings, arms the archive guard and refuses thresholds out of order", async () => {
  const { server, dispose } = saving(),
    r = server.runtime,
    file = settings.path(server.socket),
    configure = (payload: Record<string, unknown>) =>
      server.request(server.addClient(null, false), protocol.envelope("workspace_auto_order.configure", payload));
  try {
    r.work_clock.reading = 1000;
    Reflect.get(server, "armGuard").call(server);
    expect(r.work_clock.guard).toBe(0);
    let replies: any[] = [];
    const reply = spyOn(Reply.prototype, "send").mockImplementation(function (value: any) {
      replies.push(value);
    });
    try {
      await configure({ enabled: true, archive_after: 60 });
      expect(replies.pop()).toEqual({
        ok: true,
        workspace_auto_order: { enabled: true, pause_after: 5, stale_after: 10, archive_after: 60 },
      });
      expect(settings.autoOrder(file)).toEqual({ enabled: true, pause_after: 5, stale_after: 10, archive_after: 60 });
      expect(r.work_clock.guard).toBe(1000 + 60 * 60_000);
      // Raising "archive after" keeps the guard; Off and back arms it again.
      r.work_clock.reading = 5000;
      await configure({ archive_after: 120 });
      expect(r.work_clock.guard).toBe(1000 + 60 * 60_000);
      await configure({ archive_after: 0 });
      expect(settings.read(file).workspace_archive_after).toBe("off");
      await configure({ archive_after: 30 });
      expect(r.work_clock.guard).toBe(5000 + 30 * 60_000);
      await expect(configure({ pause_after: 10 })).rejects.toThrow("InvalidThresholds");
      expect(settings.autoOrder(file).pause_after).toBe(5);
      expect(session.snapshot(r).workspace_auto_order.archive_after).toBe(30);
    } finally {
      reply.mockRestore();
      replies = [];
    }
  } finally {
    await dispose();
  }
});
test("auto-archive waits for what holds a due workspace back, then archives it as a manual archive would", async () => {
  const { server, dispose } = saving(),
    r = server.runtime,
    minute = 60_000,
    jobs = () => Reflect.get(server, "jobs") as Promise<void>,
    check = async (now: number) => {
      Reflect.get(server, "autoArchive").call(server, now);
      await jobs();
    };
  try {
    const [due, other] = [1, 2].map(id => new Workspace(id, "/tmp", `w${id}`));
    r.workspaces.items.push(due, other);
    r.workspaces.next_id = 3;
    r.auto_order = { enabled: true, pause_after: 1, stale_after: 3, archive_after: 10 };
    r.work_clock.reading = 100 * minute;
    due.group = "stale";
    due.active_at = r.work_clock.reading - 10 * minute;
    other.active_at = r.work_clock.reading;
    // Before the guard, nothing is checked.
    r.work_clock.guard = r.work_clock.reading + 1;
    await check(0);
    expect(due.archived).toBe(false);
    r.work_clock.guard = 0;
    // On screen in a viewer, even one whose terminal lost focus: blocked,
    // and checked again only a minute later.
    const viewer = server.addClient(null, false);
    viewer.viewer = true;
    viewer.watched = false;
    viewer.view_workspace = due.id;
    await check(1000);
    expect(due.archived).toBe(false);
    viewer.view_workspace = other.id;
    await check(30_000);
    expect(due.archived).toBe(false);
    // The last workspace not archived stays.
    other.archived = true;
    await check(70_000);
    expect(due.archived).toBe(false);
    other.archived = false;
    // A viewer showing another machine only remembers its selection here.
    viewer.view_workspace = due.id;
    viewer.visible = false;
    await check(140_000);
    expect(due).toMatchObject({ archived: true, auto_archived: true });
    expect(session.snapshot(r).workspaces.find(w => w.id === due.id)?.auto_archived).toBe(true);
    // Unarchiving clears the flag and counts as activity.
    r.unarchiveWorkspace(due.id);
    expect(due).toMatchObject({ archived: false, auto_archived: false, active_at: r.work_clock.reading });
    viewer.close();
  } finally {
    await dispose();
  }
});
test("auto-archive waits on the process list, served links and waiting headless agents", async () => {
  const { server, dispose } = saving(),
    r = server.runtime,
    minute = 60_000,
    jobs = () => Reflect.get(server, "jobs") as Promise<void>,
    check = async (now: number) => {
      Reflect.get(server, "autoArchive").call(server, now);
      await jobs();
    },
    inventory = { processes: 0, available: false, partial: false },
    status = spyOn(archiveInventory, "inventoryStatus").mockImplementation(() => ({ ...inventory })),
    reported = spyOn(workspaceActivity.Reported.prototype, "report");
  try {
    const [due, other] = [1, 2].map(id => new Workspace(id, "/tmp", `w${id}`));
    r.workspaces.items.push(due, other);
    r.workspaces.next_id = 3;
    r.auto_order = { enabled: true, pause_after: 1, stale_after: 3, archive_after: 10 };
    r.work_clock.reading = 100 * minute;
    due.group = "stale";
    due.active_at = r.work_clock.reading - 10 * minute;
    other.active_at = r.work_clock.reading;
    const reasons = () => reported.mock.calls.filter((_, i) => reported.mock.results[i].value).map(c => c[1]);
    await check(0);
    await check(60_000);
    inventory.available = true;
    inventory.partial = true;
    await check(120_000);
    inventory.partial = false;
    r.ports.enabled = true;
    const endpoints = spyOn(r.ports.current, "workspace").mockImplementation(() => ({ endpoints: [{}] }) as any);
    await check(180_000);
    endpoints.mockRestore();
    r.ports.enabled = false;
    r.sessions.push({
      corgi: false,
      exited: false,
      workspace_id: due.id,
      status: () => "working",
      attention: () => "needs_input",
      agent: () => ({ paused: false }),
    } as any);
    await check(240_000);
    expect(due.archived).toBe(false);
    // Each reason is logged once, however often it's checked.
    expect(reasons()).toEqual(["process-list-unavailable", "process-list-partial", "served-link", "waiting-agent"]);
    r.sessions.length = 0;
    await check(300_000);
    expect(due).toMatchObject({ archived: true, auto_archived: true });
  } finally {
    status.mockRestore();
    reported.mockRestore();
    await dispose();
  }
});
test("auto-archive waits for an agent at work, paused until a wakeup or resumed since the check", async () => {
  const { server, dispose } = saving(),
    r = server.runtime,
    minute = 60_000,
    jobs = () => Reflect.get(server, "jobs") as Promise<void>,
    queue = (now: number) => Reflect.get(server, "autoArchive").call(server, now),
    status = spyOn(archiveInventory, "inventoryStatus").mockImplementation(() => ({
      processes: 0,
      available: true,
      partial: false,
    })),
    reported = spyOn(workspaceActivity.Reported.prototype, "report");
  try {
    const [due, other] = [1, 2].map(id => new Workspace(id, "/tmp", `w${id}`));
    r.workspaces.items.push(due, other);
    r.workspaces.next_id = 3;
    r.auto_order = { enabled: true, pause_after: 1, stale_after: 3, archive_after: 10 };
    r.work_clock.reading = 100 * minute;
    due.group = "stale";
    due.active_at = r.work_clock.reading - 10 * minute;
    other.active_at = r.work_clock.reading;
    const agent = { state: "idle", paused: true };
    r.sessions.push({
      corgi: false,
      exited: false,
      workspace_id: due.id,
      status: () => agent.state,
      attention: () => "none",
      agent: () => agent,
    } as any);
    queue(0);
    await jobs();
    expect(due.archived).toBe(false);
    expect(reported.mock.calls).toEqual([[due.id, "working-agent"]]);
    // Its turn goes on between the check and the archive it queued.
    agent.paused = false;
    queue(60_000);
    agent.state = "working";
    await jobs();
    expect(due.archived).toBe(false);
    // Once it's gone, nothing holds the workspace back.
    r.sessions.length = 0;
    queue(120_000);
    await jobs();
    expect(due).toMatchObject({ archived: true, auto_archived: true });
  } finally {
    r.sessions.length = 0;
    status.mockRestore();
    reported.mockRestore();
    await dispose();
  }
});
test("auto-archive reads one process list a tick", async () => {
  const { server, dispose } = saving(),
    r = server.runtime,
    minute = 60_000,
    status = spyOn(archiveInventory, "inventoryStatus").mockImplementation(() => ({
      processes: 1,
      available: true,
      partial: false,
    }));
  try {
    const items = [1, 2, 3, 4].map(id => new Workspace(id, "/tmp", `w${id}`));
    r.workspaces.items.push(...items);
    r.workspaces.next_id = 5;
    r.auto_order = { enabled: true, pause_after: 1, stale_after: 3, archive_after: 10 };
    r.work_clock.reading = 100 * minute;
    for (const w of items.slice(0, 3)) {
      w.group = "stale";
      w.active_at = r.work_clock.reading - 10 * minute;
    }
    items[3].active_at = r.work_clock.reading;
    const autoArchive = (now: number) => Reflect.get(server, "autoArchive").call(server, now);
    autoArchive(0);
    expect(status).toHaveBeenCalledTimes(1);
    autoArchive(250);
    autoArchive(500);
    expect(status.mock.calls.map(c => c[1])).toEqual([1, 2, 3]);
    // Each was checked, so none is read again within the minute.
    autoArchive(750);
    expect(status).toHaveBeenCalledTimes(3);
  } finally {
    status.mockRestore();
    await dispose();
  }
});
test("a failed auto-archive stays put, logs once and retries; one held back since its check stays", async () => {
  const { server, dispose } = saving(),
    r = server.runtime,
    minute = 60_000,
    jobs = () => Reflect.get(server, "jobs") as Promise<void>,
    check = async (now: number) => {
      Reflect.get(server, "autoArchive").call(server, now);
      await jobs();
    },
    status = spyOn(archiveInventory, "inventoryStatus").mockImplementation(() => ({
      processes: 0,
      available: true,
      partial: false,
    })),
    execute = server.execute.bind(server),
    failing = { count: 2 },
    run = spyOn(server, "execute").mockImplementation(async command => {
      if (failing.count-- > 0) throw Error("ArchiveFailed");
      return execute(command);
    }),
    reported = spyOn(workspaceActivity.Reported.prototype, "report");
  try {
    const [due, other] = [1, 2].map(id => new Workspace(id, "/tmp", `w${id}`));
    r.workspaces.items.push(due, other);
    r.workspaces.next_id = 3;
    r.auto_order = { enabled: true, pause_after: 1, stale_after: 3, archive_after: 10 };
    r.work_clock.reading = 100 * minute;
    due.group = "stale";
    due.active_at = r.work_clock.reading - 10 * minute;
    other.active_at = r.work_clock.reading;
    await check(0);
    expect(due).toMatchObject({ archived: false, auto_archived: false });
    await check(70_000);
    expect(due).toMatchObject({ archived: false, auto_archived: false });
    expect(reported.mock.calls.filter((_, i) => reported.mock.results[i].value).map(c => c[1])).toEqual([
      "ArchiveFailed",
    ]);
    // Queued, then a process starts before the archive runs: it stays.
    Reflect.get(server, "autoArchive").call(server, 140_000);
    status.mockImplementation(() => ({ processes: 1, available: true, partial: false }));
    await jobs();
    expect(due.archived).toBe(false);
    status.mockImplementation(() => ({ processes: 0, available: true, partial: false }));
    await check(210_000);
    expect(due).toMatchObject({ archived: true, auto_archived: true });
    expect(run).toHaveBeenCalledTimes(3);
  } finally {
    status.mockRestore();
    run.mockRestore();
    reported.mockRestore();
    await dispose();
  }
});
