import * as protocol from "./protocol";
import { test, expect } from "bun:test";
import { Runtime } from "./runtime";
import { Workspace } from "./workspace";
import { execute, location, snapshot, viewerSnapshot } from "./session";
import { stringify } from "./json";
import { byProvider } from "./providers";
import * as worktrees from "./worktrees";
import { parseInventory } from "./trackers/worktrees";
import { Path } from "./bounded_text";
import { addPane } from "./fixtures/runtime";
const ctx = { socket: "/tmp/corgi-test", executable: "/bin/corgi", theme: {} };
function setup() {
  const r = new Runtime(),
    home = new Workspace(1, "/tmp"),
    away = new Workspace(2, "/tmp");
  r.workspaces.items = [home, away];
  return { r, home, away };
}
const topology = (r: Runtime) => stringify(r.workspaces.items.map(w => w.model));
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
test("shared launcher order and visibility apply to linked workspaces and support split, rejoin and push", async () => {
  const { r, home, away } = setup();
  try {
    const run = (cmd: protocol.CommandInput) => execute(r, ctx, protocol.decodeCommand(cmd));
    // Workspace 0 edits the shared list, which snapshots onto both linked workspaces.
    await run({
      "agent.launcher.move": {
        workspace: 0,
        row: "claude",
        before: "codex",
        order: ["codex", "claude", "omp"],
        shown: true,
      },
    });
    await run({ "agent.workspace_visibility": { workspace: 0, row: "omp", shown: false } });
    expect([r.launcher_order, r.launcher_hidden]).toEqual([["claude", "codex", "omp"], ["omp"]]);
    expect([home.launcher_custom, away.launcher_custom]).toEqual([false, false]);
    expect(snapshot(r).workspaces.map(w => [w.launcher_custom, w.launcher_order, w.launcher_hidden])).toEqual([
      [false, ["claude", "codex", "omp"], ["omp"]],
      [false, ["claude", "codex", "omp"], ["omp"]],
    ]);
    // Splitting off home snapshots the shared layout into home; edits there leave shared and away intact.
    await run({ "agent.launcher.scope": { workspace: home.id, mode: "split" } });
    expect([home.launcher_custom, home.launcher_order, home.launcher_hidden]).toEqual([
      true,
      ["claude", "codex", "omp"],
      ["omp"],
    ]);
    await run({
      "agent.launcher.move": {
        workspace: home.id,
        row: "omp",
        before: "claude",
        order: ["claude", "codex", "omp"],
        shown: true,
      },
    });
    expect([home.launcher_order, home.launcher_hidden]).toEqual([["omp", "claude", "codex"], []]);
    expect([r.launcher_order, r.launcher_hidden]).toEqual([["claude", "codex", "omp"], ["omp"]]);
    // Push replaces the shared layout with home's custom layout and rejoins home to shared.
    await run({ "agent.launcher.scope": { workspace: home.id, mode: "push" } });
    expect([home.launcher_custom, home.launcher_order, home.launcher_hidden]).toEqual([false, [], []]);
    expect([r.launcher_order, r.launcher_hidden]).toEqual([["omp", "claude", "codex"], []]);
    expect(snapshot(r).workspaces[1].launcher_order).toEqual(["omp", "claude", "codex"]);
    // Split again, change home, then rejoin discards home's override.
    await run({ "agent.launcher.scope": { workspace: home.id, mode: "split" } });
    await run({ "agent.workspace_visibility": { workspace: home.id, row: "codex", shown: false } });
    expect(home.launcher_hidden).toEqual(["codex"]);
    await run({ "agent.launcher.scope": { workspace: home.id, mode: "rejoin" } });
    expect([home.launcher_custom, home.launcher_order, home.launcher_hidden]).toEqual([false, [], []]);
    expect(snapshot(r).workspaces[0].launcher_hidden).toEqual([]);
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
    await execute(r, ctx, { "pane.close": { target: id } });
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
    home.launcher_order = ["custom0", "claude", "claude:/accounts/work"];
    away.launcher_order = ["custom0", "codex"];
    await run({ "agent.command": { index: 0, command: "claude --model opus", resolve: false } });
    await run({ "agent.command": { index: 0, command: "", resolve: false } });
    expect([home.launcher_hidden, away.launcher_hidden]).toEqual([["claude:/accounts/work"], []]);
    expect([home.launcher_order, away.launcher_order]).toEqual([["claude", "claude:/accounts/work"], ["codex"]]);
  } finally {
    r.destroy();
  }
});

test("explicit additions are independent of automatic visibility and removal clears them", async () => {
  const { r, home, away } = setup();
  try {
    const run = (cmd: protocol.CommandInput) => execute(r, ctx, protocol.decodeCommand(cmd));
    expect(r.launcher_added).toEqual([]);
    for (const row of ["pi", "omp", "pi", "claude:/accounts/work", "custom0"])
      await run({ "agent.workspace_visibility": { workspace: home.id, row, shown: true } });
    expect(snapshot(r).launcher_added).toEqual(["pi", "omp", "claude:/accounts/work"]);
    await run({ "agent.workspace_visibility": { workspace: home.id, row: "pi", shown: false } });
    expect(r.launcher_added).toContain("pi");
    home.launcher_order = ["pi", "claude:/accounts/work", "omp"];
    away.launcher_order = ["omp", "pi", "claude:/accounts/work"];
    away.launcher_hidden = ["pi", "claude:/accounts/work"];
    await run({ "agent.visibility": { hidden: { pi: true }, hidden_accounts: ["/accounts/work"] } });
    expect(r.launcher_added).toEqual(["omp"]);
    expect([home.launcher_order, away.launcher_order]).toEqual([["omp"], ["omp"]]);
    expect([home.launcher_hidden, away.launcher_hidden]).toEqual([[], []]);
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
