import * as protocol from "./protocol";
import { test, expect, spyOn } from "bun:test";
import { Runtime } from "./runtime";
import { Workspace } from "./workspace";
import { execute, location, snapshot, viewerSnapshot } from "./session";
import { stringify } from "./json";
import { byProvider } from "./providers";
import * as worktrees from "./worktrees";
import { parseInventory } from "./trackers/worktrees";
import { Path } from "./bounded_text";
import { addPane } from "./fixtures/runtime";
import { FakeClient } from "./fixtures/headless_client";
import { Session } from "./headless";
import { scopedEnv } from "./fixtures/env";
import * as accounts from "./accounts";
import * as profiles from "./agent_profiles";
import * as integration from "./integration";
import { Row } from "./launch/row";
import { Launch } from "./runtime";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const ctx = { socket: "/tmp/corgi-test", executable: "/bin/corgi", theme: {} };
function setup() {
  const r = new Runtime(),
    home = new Workspace(1, "/tmp"),
    away = new Workspace(2, "/tmp");
  r.workspaces.items = [home, away];
  return { r, home, away };
}
const topology = (r: Runtime) => stringify(r.workspaces.items.map(w => w.model));
test("delayed bulk actions cannot star, unstar or close a replacement conversation", async () => {
  const { r, home } = setup();
  try {
    const pane = addPane(r, home),
      target = { pane: pane.id },
      first = r.conversations.get("codex", "first"),
      next = r.conversations.get("codex", "next");
    pane.attachment.select(first);
    const expected = {
      provider: first.provider(),
      session: first.state.sessionId(),
      conversation: first.id,
      binding: pane.attachment.generation,
    };
    const pin = (pinned: boolean) =>
      execute(r, ctx, { "agent.pin": { workspace: home.id, target, pinned, before: null, expected } });
    const close = () => execute(r, ctx, { "pane.close": { target: pane.id, expected } });
    pane.attachment.select(next);
    await expect(pin(true)).rejects.toThrow("StaleAgent");
    expect(home.pinned_agents.has(target)).toBe(false);
    r.starAgent(home, target, true);
    await expect(pin(false)).rejects.toThrow("StaleAgent");
    expect(home.pinned_agents.has(target)).toBe(true);
    await expect(close()).rejects.toThrow("StaleAgent");
    expect(r.pane(pane.id)?.attachment.actor).toBe(next);
    // Even returning to the same session has a new binding.
    pane.attachment.select(first);
    await expect(close()).rejects.toThrow("StaleAgent");
    expect(r.pane(pane.id)?.attachment.actor).toBe(first);
  } finally {
    r.destroy();
  }
});

test("a headless star checks the selected session and conversation before changing pins", async () => {
  const { r, home } = setup();
  try {
    const session = new Session(1, "claude", "/tmp", new FakeClient());
    session.workspace_id = home.id;
    session.session = "first";
    const actor = r.conversations.get(session.provider, session.session);
    session.attachment.select(actor);
    r.sessions.push(session);
    const target = { headless: session.id },
      expected = { provider: session.provider, session: session.session, conversation: actor.id, binding: null };
    const pin = () =>
      execute(r, ctx, protocol.decodeCommand({ "agent.pin": { workspace: home.id, target, expected } }));
    session.session = "next";
    await expect(pin()).rejects.toThrow("StaleAgent");
    session.session = "first";
    session.attachment.select(r.conversations.get(session.provider, "other"));
    await expect(pin()).rejects.toThrow("StaleAgent");
    expect(home.pinned_agents.has(target)).toBe(false);
    session.attachment.select(actor);
    await pin();
    expect(home.pinned_agents.has(target)).toBe(true);
  } finally {
    r.destroy();
  }
});
test("moving launcher rows atomically persists order and visibility only in the selected workspace", async () => {
  const { r, home, away } = setup();
  try {
    const command = {
      workspace: home.id,
      row: "codex",
      before: "claude",
      order: ["claude", "codex", "profile:copy"],
      shown: false,
    };
    await execute(r, ctx, protocol.decodeCommand({ "agent.launcher.move": command }));
    expect(home.launcher_order).toEqual(["codex", "claude", "profile:copy"]);
    expect(home.launcher_hidden).toEqual(["codex"]);
    expect(r.launcher_added).toEqual([]);
    expect(away.launcher_order).toEqual([]);
    await execute(r, ctx, protocol.decodeCommand({ "agent.launcher.move": { ...command, before: null, shown: true } }));
    expect(home.launcher_order).toEqual(["claude", "profile:copy", "codex"]);
    expect(home.launcher_hidden).toEqual([]);
    expect(r.launcher_added).toEqual(["codex"]);
    await expect(
      execute(r, ctx, protocol.decodeCommand({ "agent.launcher.move": { ...command, row: "bogus" } })),
    ).rejects.toThrow("InvalidRow");
    expect(home.launcher_order).toEqual(["claude", "profile:copy", "codex"]);
  } finally {
    r.destroy();
  }
});
test("pane keys and send follow the destination's current keyboard modes", async () => {
  const { r, home } = setup();
  const id = addPane(r, home).id,
    terminal = r.pane(id)!.terminal,
    pending = () => terminal.native({ op: "takePending" });
  try {
    for (const [mode, expected, enter] of [
      ["", "\x1b[A\x1b[1;5D\r\x1b", "\r"],
      ["\x1b[?1h", "\x1bOA\x1b[1;5D\r\x1b", "\r"],
      ["\x1b[>9u", "\x1b[A\x1b[1;5D\x1b[13u\x1b[27u", "\x1b[13u"],
      ["\x1b[<u\x1b[?1l", "\x1b[A\x1b[1;5D\r\x1b", "\r"],
    ]) {
      terminal.feed(mode);
      await execute(r, ctx, { "pane.keys": { target: id, text: "up ctrl+left enter esc" } });
      expect(pending()).toBe(expected);
      await execute(r, ctx, { "pane.send": { target: id, text: "hello", enter: true } });
      expect(pending()).toBe("hello" + enter);
    }
    terminal.feed("\x1b[>9u\x1b[?2004h");
    await execute(r, ctx, { "pane.send": { target: id, text: "hello", enter: true } });
    expect(pending()).toBe("\x1b[200~hello\x1b[201~\x1b[13u");
    await expect(execute(r, ctx, { "pane.keys": { target: id, text: "enter invalid-key" } })).rejects.toThrow(
      "InvalidKey",
    );
    expect(pending()).toBe("");
  } finally {
    r.destroy();
  }
});
test("forking uses the conversation's listed worktree, preserving a folder within it", async () => {
  const { r, home } = setup();
  try {
    home.worktrees = {
      common_dir: "/tmp/.git",
      base: null,
      stale: false,
      agents: [],
      entries: parseInventory("worktree /tmp\0\0worktree /tmp/linked\0\0"),
    };
    const id = addPane(r, home).id,
      source = r.pane(id)!,
      actor = r.conversations.get("codex", "11111111-1111-4111-8111-111111111111");
    source.attachment.select(actor);
    source.cwd = "/tmp/shell";
    const directories: string[] = [];
    r.forkAgent = async (opts, target) => {
      directories.push(opts.cwd);
      return target;
    };
    const fork = () => execute(r, ctx, { "agent.fork": { target: id, name: null, check: false } });
    worktrees.recordPlacement(actor.state, home.worktrees.common_dir, [
      { target: { pane: id }, path: "/tmp/linked", source: "write", stale: false },
    ]);
    actor.state.cwd = new Path("/tmp");
    await fork();
    actor.state.cwd = new Path("/tmp/linked/src");
    await fork();
    worktrees.recordPlacement(actor.state, home.worktrees.common_dir, []);
    actor.state.cwd = new Path("/tmp/agent");
    await fork();
    actor.state.cwd = new Path();
    await fork();
    expect(directories).toEqual(["/tmp/linked", "/tmp/linked/src", "/tmp/agent", "/tmp/shell"]);
  } finally {
    r.destroy();
  }
});
test("resume-as checks list the entries that hold the conversation, and a run switches that pane", async () => {
  const state = realpathSync(mkdtempSync(join(tmpdir(), "corgi-resume-as-"))),
    session = "0f315d2b-dd8d-4ce2-93db-6831458ca975",
    second = join(state, "second");
  for (const dir of [join(state, "default"), second]) {
    mkdirSync(join(dir, "projects", "-tmp"), { recursive: true });
    writeFileSync(join(dir, "projects", "-tmp", `${session}.jsonl`), "{}\n");
  }
  using _env = scopedEnv({ CORGI_ENV_BASE: state, CLAUDE_CONFIG_DIR: join(state, "default") });
  accounts.reset();
  const known = spyOn(accounts, "known").mockReturnValue([
      { provider: "claude", dir: second, name: "Second", managed: false },
    ]),
    saved = spyOn(profiles, "list").mockReturnValue([]),
    prepared = spyOn(integration, "prepare").mockResolvedValue(undefined);
  const { r, home } = setup();
  try {
    const p = addPane(r, home),
      actor = r.conversations.get("claude", session);
    actor.state.state = "idle";
    p.attachment.select(actor);
    p.launch = Launch.in("claude", "", false);
    const wake = spyOn(r, "wake").mockImplementation(async id => {
      r.pane(id)!.dormant = false;
    });
    const checked = await execute(r, ctx, { "agent.resume_as": { target: p.id, row: "", check: true } });
    expect(checked.pane).toBe(p.id);
    expect(checked.entries?.map(e => e.row)).toEqual([Row.of("claude", second)]);
    await expect(
      execute(r, ctx, { "agent.resume_as": { target: p.id, row: "profile:missing", check: false } }),
    ).rejects.toThrow("EntryGone");
    expect(p.dormant).toBe(false);
    expect(wake).not.toHaveBeenCalled();
    const ran = await execute(r, ctx, {
      "agent.resume_as": { target: p.id, row: Row.of("claude", second), check: false },
    });
    expect(ran.pane).toBe(p.id);
    expect(ran.entries).toBeUndefined();
    expect(wake).toHaveBeenCalledTimes(1);
    expect(prepared).toHaveBeenCalledWith("claude", second);
    expect(r.pane(p.id)!.launch?.account()).toBe(second);
  } finally {
    known.mockRestore();
    saved.mockRestore();
    prepared.mockRestore();
    r.destroy();
    accounts.reset();
    rmSync(state, { recursive: true, force: true });
  }
});
test("the first snapshot places a reopened conversation without waiting for discovery", async () => {
  const { r, home } = setup();
  try {
    home.worktrees = {
      common_dir: "/tmp/project/.git",
      base: null,
      stale: false,
      agents: [],
      entries: parseInventory(
        "worktree /tmp\0branch refs/heads/main\0\0worktree /tmp/linked\0branch refs/heads/feature\0\0",
      ),
    };
    const id = addPane(r, home).id,
      actor = r.conversations.get("codex", "known");
    r.pane(id)!.attachment.select(actor);
    r.pane(id)!.dormant = true;
    worktrees.recordPlacement(actor.state, home.worktrees.common_dir, [
      { target: { pane: id }, path: "/tmp/linked", source: "write", stale: false },
    ]);
    await execute(r, ctx, { "pane.close": { target: id, expected: null } });
    const reopened = await execute(r, ctx, {
      "agent.resume": {
        workspace: home.id,
        cwd: "/tmp",
        provider: "codex",
        session: "known",
        asleep: true,
        name: "",
        account: "",
      },
    });
    expect(reopened.pane).not.toBe(id);
    const associations = () => snapshot(r).workspaces[0].worktrees!.agents;
    expect(associations()).toEqual([
      { target: { pane: reopened.pane }, path: "/tmp/linked", source: "write", stale: false },
    ]);
    // The same binding path handles manually selected known and unseen sessions.
    const fresh = r.conversations.get("codex", "unseen");
    r.pane(reopened.pane!)!.attachment.select(fresh);
    expect(associations()).toEqual([]);
    r.pane(reopened.pane!)!.attachment.select(actor);
    expect(associations()[0].path).toBe("/tmp/linked");
    // Another provider with the same session text cannot inherit this placement.
    r.pane(reopened.pane!)!.attachment.select(r.conversations.get("claude", "known"));
    expect(associations()).toEqual([]);
    r.pane(reopened.pane!)!.attachment.select(actor);
    home.worktrees.entries = home.worktrees.entries.filter(e => e.primary);
    expect(associations()).toEqual([]);
  } finally {
    r.destroy();
  }
});
test("a workspace takes tabs past 24, from new tabs and moves alike", async () => {
  const { r, home, away } = setup();
  try {
    const one = addPane(r, home).id,
      split = addPane(r, home, one).id;
    for (let i = 1; i < 24; i++) addPane(r, home).id;
    addPane(r, away).id;
    const outside = location(r, addPane(r, away).id).tab;
    for (const cmd of [
      { "pane.move": { target: split, destination: { new_tab: "" } } },
      { "tab.move": { target: outside, destination: { workspace: home.id } } },
      { "tab.move": { target: outside, destination: { after: location(r, one).tab } } },
    ])
      await execute(r, ctx, cmd);
    expect(home.model.count).toBe(26);
    expect(home.model.tabs.findIndex(t => t.id === outside)).toBe(1);
    addPane(r, home).id;
    expect(home.model.count).toBe(27);
  } finally {
    r.destroy();
  }
});
test("a tab cannot merge into itself, and missing destinations change nothing", async () => {
  const { r, home } = setup();
  try {
    const one = addPane(r, home).id,
      split = addPane(r, home, one).id,
      two = addPane(r, home).id,
      tab = location(r, one).tab,
      before = topology(r);
    for (const [cmd, error] of [
      [{ "tab.merge": { target: tab, other: split, direction: "right" } }, "InvalidDestination"],
      [
        {
          "pane.move": {
            target: split,
            destination: { beside: { other: split, direction: "right" } },
          },
        },
        "InvalidDestination",
      ],
      [
        {
          "pane.move": {
            target: one,
            destination: { beside: { other: 99999 } },
          },
        },
        "NoPane",
      ],
      [{ "pane.move": { target: 99999, destination: { new_tab: "" } } }, "NoPane"],
      [{ "pane.swap": { target: one, other: 99999 } }, "NoPane"],
      [{ "tab.move": { target: tab, destination: { before: 99999 } } }, "NoTab"],
      [{ "tab.move": { target: tab, destination: { workspace: 99 } } }, "NoWorkspace"],
      [{ "pane.resize": { target: two, axis: "horizontal", ratio: 600 } }, "NoSplit"],
      [{ "pane.resize": { target: one, axis: "horizontal", ratio: 50 } }, "InvalidRatio"],
    ] as const)
      await expect(execute(r, ctx, protocol.decodeCommand(cmd))).rejects.toThrow(error);
    expect(topology(r)).toBe(before);
  } finally {
    r.destroy();
  }
});
test("merging a tab moves its whole tree beside a pane in any workspace", async () => {
  const { r, home, away } = setup();
  try {
    const left = addPane(r, home).id,
      right = addPane(r, home, left).id,
      target = addPane(r, home).id,
      kept = location(r, target).tab;
    const merged = await execute(r, ctx, {
      "tab.merge": {
        target: location(r, left).tab,
        other: target,
        direction: "right",
      },
    });
    expect(merged).toMatchObject({ pane: left, tab: kept, workspace: home.id });
    expect(home.model.count).toBe(1);
    const root = home.model.nodes[home.model.tabs[0].root]!;
    expect("split" in root).toBe(true);
    if ("split" in root) expect(home.model.firstPane(root.split.first)).toBe(target);
    const lone = addPane(r, away).id,
      rev = home.model.revision,
      otherRev = away.model.revision;
    const joined = await execute(r, ctx, {
      "tab.merge": {
        target: location(r, lone).tab,
        other: right,
        direction: "down",
      },
    });
    expect(joined).toMatchObject({ pane: lone, tab: kept, workspace: home.id });
    expect(away.model.count).toBe(0);
    expect(home.model.revision).toBe(rev + 1n);
    expect(away.model.revision).toBe(otherRev + 1n);
  } finally {
    r.destroy();
  }
});
test("swapping panes exchanges their places, across workspaces too", async () => {
  const { r, home, away } = setup();
  try {
    const left = addPane(r, home).id,
      right = addPane(r, home, left).id,
      other = addPane(r, away).id,
      tab = location(r, left).tab;
    await execute(r, ctx, { "pane.swap": { target: left, other: right } });
    const root = home.model.nodes[home.model.tabs[0].root]!;
    if ("split" in root) expect(home.model.firstPane(root.split.first)).toBe(right);
    const rev = home.model.revision,
      otherRev = away.model.revision;
    const swapped = await execute(r, ctx, {
      "pane.swap": { target: left, other },
    });
    expect(swapped.workspace).toBe(away.id);
    expect(location(r, other)).toMatchObject({
      pane: other,
      tab,
      workspace: home.id,
    });
    expect(home.model.revision).toBe(rev + 1n);
    expect(away.model.revision).toBe(otherRev + 1n);
  } finally {
    r.destroy();
  }
});
test("moving live panes into an archived workspace reveals it without waking its other panes", async () => {
  const { r, home, away } = setup();
  try {
    const live = addPane(r, home).id,
      sleeping = addPane(r, away).id;
    r.pane(sleeping)!.terminal.exited = true;
    r.archiveWorkspace(away.id);
    await execute(r, ctx, { "pane.swap": { target: sleeping, other: live } });
    expect(away.archived).toBe(false);
    expect(location(r, live).workspace).toBe(away.id);
    expect(r.pane(sleeping)!.dormant).toBe(true);
  } finally {
    r.destroy();
  }
});
test("an account's YOLO and Show are its own, apart from its provider's", async () => {
  const { r } = setup();
  try {
    const run = (cmd: protocol.CommandInput) => execute(r, ctx, protocol.decodeCommand(cmd));
    await run({ "agent.yolo": { provider: "claude", enabled: true, account: "/accounts/work" } });
    expect([r.yolo("claude", ""), r.yolo("claude", "/accounts/work"), r.yolo("codex", "")]).toEqual([
      false,
      true,
      false,
    ]);
    await run({ "agent.yolo": { provider: "claude", enabled: true } });
    await run({ "agent.yolo": { provider: "claude", enabled: false, account: "/accounts/work" } });
    expect([r.agent_yolo.claude, r.account_yolo]).toEqual([true, []]);
    await expect(run({ "agent.yolo": { provider: "claude", enabled: true, account: "work" } })).rejects.toThrow(
      "InvalidAccount",
    );
    await run({
      "agent.visibility": { hidden: { codex: true }, hidden_accounts: ["/accounts/work", "/accounts/work"] },
    });
    // A viewer that sends no accounts keeps the hidden ones, and one that leaves out a provider keeps it.
    await run({ "agent.visibility": { hidden: { claude: true } } });
    expect([r.agent_hidden, r.account_hidden]).toEqual([
      byProvider(p => p === "claude" || p === "codex"),
      ["/accounts/work"],
    ]);
    await expect(run({ "agent.visibility": { hidden: {}, hidden_accounts: ["work"] } })).rejects.toThrow(
      "InvalidAccount",
    );
    expect(snapshot(r)).toMatchObject({ account_yolo: [], account_hidden: ["/accounts/work"] });
    await run({ "agent.yolo": { provider: "pi", enabled: true } });
    await run({ "agent.yolo": { provider: "pi", enabled: true, account: "/accounts/pi" } });
    expect(r.yolo("pi", "")).toBe(false);
    expect(r.yolo("pi", "/accounts/pi")).toBe(false);
  } finally {
    r.destroy();
  }
});
test("a workspace hides launcher rows for itself, and a deleted command's slot comes back shown", async () => {
  const { r, home, away } = setup();
  try {
    const run = (cmd: protocol.CommandInput) => execute(r, ctx, protocol.decodeCommand(cmd));
    for (const row of ["claude", "claude:/accounts/work", "custom0", "custom0"])
      await run({ "agent.workspace_visibility": { workspace: home.id, row, shown: false } });
    await run({ "agent.workspace_visibility": { workspace: away.id, row: "custom0", shown: false } });
    await run({ "agent.workspace_visibility": { workspace: home.id, row: "claude", shown: true } });
    expect([home.launcher_hidden, away.launcher_hidden]).toEqual([["claude:/accounts/work", "custom0"], ["custom0"]]);
    for (const row of ["terminal", "claude:work", "custom9"])
      await expect(run({ "agent.workspace_visibility": { workspace: home.id, row, shown: false } })).rejects.toThrow(
        "InvalidRow",
      );
    expect(snapshot(r).workspaces[0].launcher_hidden).toEqual(["claude:/accounts/work", "custom0"]);
    await run({ "agent.command": { index: 0, command: "claude --model opus", resolve: false } });
    await run({ "agent.command": { index: 0, command: "", resolve: false } });
    expect([home.launcher_hidden, away.launcher_hidden]).toEqual([["claude:/accounts/work"], []]);
  } finally {
    r.destroy();
  }
});

test("explicit additions are independent of automatic visibility and removal clears them", async () => {
  const { r, home } = setup();
  try {
    const run = (cmd: protocol.CommandInput) => execute(r, ctx, protocol.decodeCommand(cmd));
    expect(r.launcher_added).toEqual([]);
    for (const row of ["pi", "omp", "pi", "claude:/accounts/work", "custom0"])
      await run({ "agent.workspace_visibility": { workspace: home.id, row, shown: true } });
    expect(snapshot(r).launcher_added).toEqual(["pi", "omp", "claude:/accounts/work"]);
    await run({ "agent.workspace_visibility": { workspace: home.id, row: "pi", shown: false } });
    expect(r.launcher_added).toContain("pi");
    await run({ "agent.visibility": { hidden: { pi: true }, hidden_accounts: ["/accounts/work"] } });
    expect(r.launcher_added).toEqual(["omp"]);
  } finally {
    r.destroy();
  }
});
test("a command saved without semantics keeps its own until its text changes", async () => {
  const { r } = setup();
  try {
    const run = (cmd: protocol.CommandInput) => execute(r, ctx, protocol.decodeCommand(cmd));
    const semantics = { provider: "pi" as const, suggested_name: "Saved" };
    await run({ "agent.command": { index: 0, command: "pi --model x", resolve: false, semantics } });
    // A viewer that can't read the provider toggles the command without them.
    await run({ "agent.command": { index: 0, command: "pi --model x", resolve: false, hidden: true } });
    expect([r.agent_commands[0].hidden, r.agent_commands[0].semantics]).toMatchObject([true, semantics]);
    await run({ "agent.command": { index: 0, command: "claude", resolve: false } });
    expect(r.agent_commands[0].semantics.provider).toBe("claude");
  } finally {
    r.destroy();
  }
});
test("a viewer's snapshot stays byte-stable while only output and stamps move", () => {
  const { r, home } = setup();
  try {
    const id = addPane(r, home).id,
      actor = r.conversations.get("codex", "stable");
    r.pane(id)!.attachment.select(actor);
    actor.observed_at = 10000001;
    actor.children_observed_at = actor.observed_at;
    const before = stringify(viewerSnapshot(r));
    r.wrote();
    Object.assign(r.resources.current, { cores: 8 });
    actor.observed_at += 1000000;
    actor.children_observed_at = actor.observed_at;
    expect(stringify(viewerSnapshot(r))).toBe(before);
    expect(snapshot(r).conversations[0].observed_at).toBe(actor.observed_at);
    actor.observed_at += 5000000;
    expect(stringify(viewerSnapshot(r))).not.toBe(before);
  } finally {
    r.destroy();
  }
});
test("a viewer's snapshot leaves out conversations nothing is attached to", () => {
  const { r, home } = setup();
  try {
    const attached = r.conversations.get("claude", "attached"),
      child = r.conversations.get("claude", "child");
    child.parent = attached.id;
    r.conversations.get("claude", "detached");
    r.pane(addPane(r, home).id)!.attachment.select(attached);
    const shown = viewerSnapshot(r).conversations;
    expect(shown.map(a => a.id)).toEqual([attached.id, child.id]);
    expect(shown[0].attachments).toBe(1);
    expect(snapshot(r).conversations.length).toBe(3);
  } finally {
    r.destroy();
  }
});
test("agent.resume reuses an already-open conversation pane instead of spawning a duplicate", async () => {
  const { r, home, away } = setup();
  try {
    const session = "87c5a4a9-d23b-4769-9493-9d8c6a92c4e8",
      existing = addPane(r, away),
      actor = r.conversations.get("antigravity", session);
    existing.attachment.select(actor);
    const resume = (asleep: boolean) =>
      execute(r, ctx, {
        "agent.resume": {
          workspace: home.id,
          cwd: "/tmp",
          provider: "antigravity",
          session,
          asleep,
          name: "",
          account: "",
        },
      });
    // Live pane is returned as-is without creating a second pane.
    expect(await resume(false)).toMatchObject({ pane: existing.id, workspace: away.id });
    expect(r.panes).toHaveLength(1);
    // Dormant pane stays asleep for asleep resumes and wakes for active resumes.
    existing.dormant = true;
    existing.terminal.exited = true;
    const wake = spyOn(r, "wake").mockResolvedValue(undefined);
    expect(await resume(true)).toMatchObject({ pane: existing.id, workspace: away.id });
    expect(wake).not.toHaveBeenCalled();
    expect(await resume(false)).toMatchObject({ pane: existing.id, workspace: away.id });
    expect(wake).toHaveBeenCalledWith(existing.id, ctx, false);
    expect(r.panes).toHaveLength(1);
    // An exited non-dormant pane no longer blocks resuming a fresh pane.
    existing.dormant = false;
    const reopened = await resume(true);
    expect(reopened.pane).not.toBe(existing.id);
    expect(r.panes).toHaveLength(2);
  } finally {
    r.destroy();
  }
});
