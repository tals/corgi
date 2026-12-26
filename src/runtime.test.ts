import { test, expect, spyOn } from "bun:test";
import { Runtime, Pane, Launch, Ghost, ending } from "./runtime";
import { program } from "./process_name";
import { Terminal } from "./pane/terminal";
import { n, ptr, waitpid } from "./native_bridge";
import { Text } from "./providers";
import { Workspace } from "./workspace";
import { Attachment } from "./conversations";
import { Agent } from "./agents";
import { ResumeHint } from "./resume_hint";
import type { Session } from "./headless";
import * as session from "./session";
import { addPane } from "./fixtures/runtime";
import { scopedEnv } from "./fixtures/env";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as accounts from "./accounts";
import * as profiles from "./agent_profiles";
import * as integration from "./integration";
import * as accountLock from "./account_lock";
import * as cp from "./persist/checkpoint";
import * as json from "./json";
import { Path } from "./bounded_text";
import { Row } from "./launch/row";
function setup() {
  const r = new Runtime(),
    w = new Workspace(1, "/tmp");
  r.workspaces.items = [w];
  return { r, w };
}
test("closing a pane drains its final output while its workspace still owns it", () => {
  const { r, w } = setup(),
    p = addPane(r, w);
  let snapshots = 0;
  p.terminal.on("change", () => {
    const snapshot = session.viewerSnapshot(r);
    expect(snapshot.panes.map(pane => pane.id)).toEqual([p.id]);
    snapshots++;
  });
  const read = spyOn(p.terminal, "read").mockImplementation(() => {
    p.terminal.feed("final output");
    return true;
  });
  try {
    r.close(p.id);
    expect(snapshots).toBe(1);
    expect(session.viewerSnapshot(r).panes).toEqual([]);
  } finally {
    read.mockRestore();
    r.destroy();
  }
});
test("agent targets follow tab order and keep creation order within split tabs", () => {
  const { r, w } = setup(),
    other = new Workspace(2, "/other");
  r.workspaces.items.push(other);
  try {
    const first = addPane(r, w),
      second = addPane(r, w),
      split = addPane(r, w, first.id);
    addPane(r, other);
    w.model.swap(first.id, split.id);
    w.model.moveTab(w.model.tabs[1].id, 0);
    const targets = [{ pane: 999 }];
    expect(r.agentTargets(w, targets)).toBe(targets);
    expect(targets).toEqual([{ pane: second.id }, { pane: first.id }, { pane: split.id }]);
    r.close(second.id);
    expect(r.agentTargets(w, targets)).toEqual([{ pane: first.id }, { pane: split.id }]);
  } finally {
    r.destroy();
  }
});
test("stars follow conversations after closing and reopening, until explicitly removed", () => {
  const { r, w } = setup();
  try {
    const actor = r.conversations.get("claude", "starred-session"),
      first = addPane(r, w);
    first.attachment.select(actor);
    r.starAgent(w, { pane: first.id }, true);
    r.raiseEntered();
    actor.state.state = "done";
    r.raiseEntered();
    expect(w.pinned_agents.has({ pane: first.id })).toBe(true);
    r.close(first.id);
    // Another star change can discard the old pane's saved order.
    const other = addPane(r, w);
    other.attachment.select(r.conversations.get("claude", "other"));
    r.starAgent(w, { pane: other.id }, true);
    expect(w.pinned_agents.has({ pane: first.id })).toBe(false);
    expect(w.starred_sessions.has("claude", "starred-session")).toBe(true);
    const reopened = addPane(r, w);
    reopened.attachment.select(r.conversations.get("claude", "starred-session"));
    r.raiseEntered();
    expect(w.pinned_agents.has({ pane: reopened.id })).toBe(true);
    r.starAgent(w, { pane: reopened.id }, false);
    r.raiseEntered();
    expect(w.pinned_agents.has({ pane: reopened.id })).toBe(false);
    expect(w.starred_sessions.has("claude", "starred-session")).toBe(false);
    // A different conversation in a starred pane does not inherit its star.
    other.attachment.select(r.conversations.get("claude", "replacement"));
    r.raiseEntered();
    expect(w.pinned_agents.has({ pane: other.id })).toBe(false);
    expect(w.starred_sessions.has("claude", "other")).toBe(true);
  } finally {
    r.destroy();
  }
});
test("an explicit star during replacement startup follows the new conversation", () => {
  const { r, w } = setup();
  try {
    const p = addPane(r, w),
      target = { pane: p.id };
    p.attachment.select(r.conversations.get("claude", "previous"));
    r.raiseEntered();
    p.attachment.deselect();
    p.agent().provider = "claude";
    r.raiseEntered();
    r.starAgent(w, target, true);
    r.raiseEntered();
    expect(w.pinned_agents.has(target)).toBe(true);
    expect(w.starred_sessions.slice()).toEqual([]);
    p.attachment.select(r.conversations.get("claude", "replacement"));
    r.raiseEntered();
    expect(w.pinned_agents.has(target)).toBe(true);
    expect(w.starred_sessions.slice()).toEqual([{ provider: "claude", session: "replacement" }]);
    r.starAgent(w, target, false);
    r.raiseEntered();
    expect(w.pinned_agents.has(target)).toBe(false);
    expect(w.starred_sessions.slice()).toEqual([]);
  } finally {
    r.destroy();
  }
});
test("a star does not pass to a replacement through an unidentified startup", () => {
  const { r, w } = setup();
  try {
    const p = addPane(r, w),
      target = { pane: p.id };
    p.attachment.select(r.conversations.get("claude", "previous"));
    r.starAgent(w, target, true);
    r.raiseEntered();
    p.attachment.deselect();
    p.agent().provider = "claude";
    r.raiseEntered();
    p.attachment.select(r.conversations.get("claude", "replacement"));
    r.raiseEntered();
    expect(w.pinned_agents.has(target)).toBe(false);
    expect(w.starred_sessions.slice()).toEqual([{ provider: "claude", session: "previous" }]);
  } finally {
    r.destroy();
  }
});
test("unstarring during an unidentified startup forgets the last conversation's star", () => {
  const { r, w } = setup();
  try {
    const p = addPane(r, w),
      target = { pane: p.id };
    p.attachment.select(r.conversations.get("claude", "previous"));
    r.starAgent(w, target, true);
    r.raiseEntered();
    p.attachment.deselect();
    p.agent().provider = "claude";
    r.raiseEntered();
    r.starAgent(w, target, false);
    r.raiseEntered();
    expect(w.starred_sessions.slice()).toEqual([]);
    p.attachment.select(r.conversations.get("claude", "previous"));
    r.raiseEntered();
    expect(w.pinned_agents.has(target)).toBe(false);
  } finally {
    r.destroy();
  }
});
test("a star dropped just after the conversation changes stays where it was dropped", () => {
  const { r, w } = setup();
  try {
    const first = addPane(r, w),
      p = addPane(r, w),
      target = { pane: p.id };
    first.attachment.select(r.conversations.get("claude", "first"));
    p.attachment.select(r.conversations.get("claude", "previous"));
    r.starAgent(w, { pane: first.id }, true);
    r.raiseEntered();
    p.attachment.select(r.conversations.get("claude", "replacement"));
    r.starAgent(w, target, true, { pane: first.id });
    expect(r.raiseEntered()).toBe(false);
    expect(w.pinned_agents.slice()).toEqual([target, { pane: first.id }]);
    expect(w.starred_sessions.has("claude", "replacement")).toBe(true);
  } finally {
    r.destroy();
  }
});
test("stopping a Bun-owned shell leaves child collection to Bun", async () => {
  const r = new Runtime(),
    terminal = Terminal.create(20, 4);
  const child = Bun.spawn(["/bin/sleep", "30"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  terminal.child = child;
  terminal.pid = child.pid;
  try {
    r.stopShell(terminal);
    expect(r.stopped).toEqual([]);
    r.reapStopped();
    expect(await child.exited).toBeGreaterThan(0);
  } finally {
    if (child.exitCode === null) child.kill();
    await child.exited;
    terminal.destroy();
    r.destroy();
  }
});
test("only attached conversations and their subagents are followed", () => {
  const { r, w } = setup();
  try {
    const parent = r.conversations.get("claude", "parent"),
      child = r.conversations.get("claude", "child");
    r.conversations.get("claude", "other");
    child.parent = parent.id;
    const p = addPane(r, w);
    p.attachment.select(parent);
    expect(r.followed()).toEqual(new Set([parent, child]));
    parent.parent = child.id;
    expect(r.followed()).toEqual(new Set([parent, child]));
    p.terminal.exited = true;
    expect(r.followed().size).toBe(0);
  } finally {
    r.destroy();
  }
});
test("conversations nothing refers to are forgotten; panes, closed agents and headless sessions keep theirs", () => {
  const { r, w } = setup();
  try {
    const shown = r.conversations.get("claude", "shown"),
      earlier = r.conversations.get("claude", "earlier"),
      reopenable = r.conversations.get("codex", "reopenable"),
      quit = r.conversations.get("codex", "quit"),
      resumable = r.conversations.get("claude", "resumable"),
      headless = r.conversations.get("codex", "headless"),
      approving = r.conversations.get("codex", "approving");
    r.conversations.get("claude", "never shown");
    const p = addPane(r, w);
    p.attachment.select(earlier);
    p.attachment.select(shown);
    const closed = addPane(r, w);
    closed.attachment.select(reopenable);
    r.close(closed.id);
    const exited = addPane(r, w);
    exited.attachment.select(quit);
    exited.terminal.exited = true;
    r.close(exited.id);
    const asleep = addPane(r, w);
    asleep.resume_hint.provider = "claude";
    asleep.resume_hint.session = new Text("resumable");
    r.sessions.push({
      attachment: new Attachment(),
      members: [headless],
      approvals: [{ id: "1", actor: approving, ask: { tool: true, name: "Bash", summary: "" } }],
      destroy() {},
    } as unknown as Session);
    expect(r.pruneConversations()).toBe(true);
    expect(r.conversations.items).toEqual([shown, earlier, reopenable, resumable, headless, approving]);
    expect(r.pruneConversations()).toBe(false);
  } finally {
    r.destroy();
  }
});
test("output and readings bump only the revisions that hold them", () => {
  const r = new Runtime();
  r.wrote();
  expect([r.revision, r.durable, r.shown]).toEqual([2n, 2n, 1n]);
  r.refreshed();
  expect([r.revision, r.durable, r.shown]).toEqual([3n, 2n, 2n]);
  r.changed();
  expect([r.revision, r.durable, r.shown]).toEqual([4n, 3n, 3n]);
  r.destroy();
});
test("detection reads a quiet pane only every few seconds", () => {
  const { r, w } = setup();
  try {
    const p = addPane(r, w);
    p.detected = { output: p.terminal.surface_revision, at: 10000 };
    expect(p.detectionDue(10250)).toBe(false);
    expect(p.detectionDue(12000)).toBe(true);
    p.agent().state = "working";
    expect(p.detectionDue(10250)).toBe(true);
    p.agent().state = "idle";
    p.detection.missing = 1;
    expect(p.detectionDue(10250)).toBe(true);
  } finally {
    r.destroy();
  }
});
test("a program in front of the shell shows on a second look, and the prompt at once", () => {
  const { r, w } = setup();
  try {
    const p = addPane(r, w);
    const front = (pgid: number, name: string) => ({ pgid, program: program([name]), job: null });
    p.detected = { output: p.terminal.surface_revision, at: 10000 };
    // A quick command seen once never shows, and a forked shell's first look is the shell's.
    expect(p.observeFront(front(7, "ls"))).toBe(false);
    expect(p.detectionDue(10250)).toBe(true);
    expect(p.observeFront(front(1, "-zsh"))).toBe(false);
    expect(p.detectionDue(10250)).toBe(false);
    expect(p.observeFront(front(8, "-zsh"))).toBe(false);
    expect(p.observeFront(front(8, "vim"))).toBe(false);
    expect(p.observeFront(front(8, "vim"))).toBe(true);
    expect([p.command, p.brand]).toEqual(["vim", "vim"]);
    expect(p.detectionDue(10250)).toBe(false);
    // Another program waits for its own second look; the prompt or nothing in front clears it.
    expect(p.observeFront(front(9, "htop"))).toBe(false);
    expect(p.command).toBe("vim");
    expect(p.observeFront(front(1, "-zsh"))).toBe(true);
    expect([p.command, p.brand]).toEqual(["", null]);
    p.observeFront(front(9, "htop"));
    p.observeFront(front(9, "htop"));
    expect(p.observeFront(null)).toBe(true);
    expect(p.command).toBe("");
  } finally {
    r.destroy();
  }
});
test("closing a running agent keeps it for its own workspace; shells and agents that quit are not kept", () => {
  const { r, w } = setup();
  try {
    const p = addPane(r, w);
    p.attachment.select(r.conversations.get("codex", "agent-session"));
    p.terminal.exited = false;
    r.close(p.id);
    expect(r.closedCount(w.id)).toBe(1);
    const shell = addPane(r, w);
    r.close(shell.id);
    expect(r.closedCount(w.id)).toBe(1);
    const exited = addPane(r, w);
    exited.attachment.select(r.conversations.get("codex", "exited"));
    exited.terminal.exited = true;
    r.close(exited.id);
    expect(r.closedCount(w.id)).toBe(1);
  } finally {
    r.destroy();
  }
});
test("an agent that failed stays with how it ended; one that quit, a shell and a script do not", () => {
  const { r, w } = setup();
  try {
    const p = addPane(r, w);
    p.launch = new Launch({ provider: "codex" });
    p.terminal.runs_command = true;
    p.terminal.exited = true;
    p.terminal.exit_status = 2 << 8;
    expect(p.failed()).toBe(true);
    p.terminal.exit_status = 0;
    expect(p.failed()).toBe(false);
    p.launch = null;
    p.terminal.exit_status = 2 << 8;
    expect(p.failed()).toBe(false);
    expect(ending(2 << 8)).toContain("Exited with code 2");
    expect(ending(15)).toContain("Ended by signal 15");
  } finally {
    r.destroy();
  }
});
test("a fork's ghost shows the command it runs, not a resume", () => {
  const { r, w } = setup();
  try {
    const p = addPane(r, w),
      frozen = Terminal.create(20, 4);
    p.ghost = new Ghost(frozen, p.terminal.surface_revision, "");
    p.ghost.fork = "codex fork source";
    expect(p.restoring()).toBe("codex fork source");
  } finally {
    r.destroy();
  }
});
test("a reopened agent that Claude's daemon runs shows the attach it runs", () => {
  const { r, w } = setup();
  try {
    const p = addPane(r, w);
    p.ghost = new Ghost(Terminal.create(20, 4), p.terminal.surface_revision, "");
    p.attached = "claude attach job";
    expect(p.restoring()).toBe("claude attach job");
  } finally {
    r.destroy();
  }
});
test("the last workspace closes with its panes", () => {
  const { r, w } = setup();
  try {
    addPane(r, w);
    expect(() => r.closeWorkspace(1, false)).toThrow("WorkspaceNotEmpty");
    r.closeWorkspace(1, true);
    expect([r.workspaces.items, r.panes]).toEqual([[], []]);
  } finally {
    r.destroy();
  }
});
test("each workspace keeps its newest closed agents, and closing it drops them", () => {
  const { r, w } = setup();
  try {
    r.workspaces.items.push(new Workspace(2, "/tmp"));
    for (let i = 0; i < 10; i++) {
      const p = addPane(r, w);
      p.attachment.select(r.conversations.get("codex", "session-" + i));
      r.close(p.id);
    }
    expect(r.closedCount(1)).toBe(8);
    expect(r.closed[0].resume_hint.session.text()).toBe("session-2");
    r.closeWorkspace(1, true);
    expect(r.closed.length).toBe(0);
  } finally {
    r.destroy();
  }
});
test("resuming a conversation finds the newest agent closed with it, in any workspace", () => {
  const { r, w } = setup();
  try {
    for (let i = 0; i < 2; i++) {
      const p = addPane(r, w);
      p.attachment.select(r.conversations.get("codex", "same"));
      r.close(p.id);
    }
    expect(r.closedConversation("codex", "same")).toBe(1);
    expect(r.closedConversation("claude", "same")).toBeNull();
  } finally {
    r.destroy();
  }
});
test("a fork starts the way its source did, copying the conversation", () => {
  expect(new Launch({ provider: "codex", yolo: true }).typed(["fork", "session"])).toBe(
    "codex --dangerously-bypass-approvals-and-sandbox fork session",
  );
  expect(new Launch(undefined, "custom --model opus").typed(["--resume", "old", "--name", "Two words"])).toBe(
    "custom --model opus --resume old --name 'Two words'",
  );
});
test("a Codex fork explicitly selects its destination instead of the saved session's cwd", () => {
  const { r, w } = setup();
  try {
    const p = addPane(r, w),
      session = "11111111-1111-4111-8111-111111111111";
    p.attachment.select(r.conversations.get("codex", session));
    const { branch } = Runtime.forkSource(p, null, "/tmp/linked worktree");
    expect(branch.args).toEqual(["fork", session, "--cd", "/tmp/linked worktree"]);
    expect(new Launch({ provider: "codex" }).typed(branch.args)).toBe(
      `codex fork ${session} --cd '/tmp/linked worktree'`,
    );
  } finally {
    r.destroy();
  }
});
test("a launch resumes the way it started, quoting what needs it", () => {
  expect(new Launch({ provider: "codex" }).typed(["resume", "session'quote"])).toBe("codex resume 'session'\\''quote'");
  expect(new Launch({ provider: "claude" }).typed(["--resume", "4ee5c02d-691c-4045-8744-930f330494fd"])).toBe(
    "claude --resume 4ee5c02d-691c-4045-8744-930f330494fd",
  );
  expect(new Launch(undefined, "custom").run("/bin/corgi").command).toBe("custom");
});
test("a resume comes back with the agent's live settings and the options it was typed with", () => {
  const agent = new Agent({ provider: "claude", session: new Text("s1") }),
    hint = new ResumeHint();
  agent.permissions = "default";
  agent.model = new Text("claude-opus-5-5");
  hint.observe(agent);
  const launch = new Launch({
    provider: "claude",
    yolo: true,
    args: ["--mcp-config", "a.json"],
    env: [["CLAUDE_CONFIG_DIR", "/work/.claude"]],
    observed: true,
  });
  expect(launch.typed(["--resume", "s1"], hint)).toBe("claude --model claude-opus-5-5 --mcp-config a.json --resume s1");
  expect(launch.typed(["--resume", "s1"])).toBe(
    "claude --dangerously-skip-permissions --mcp-config a.json --resume s1",
  );
  expect(launch.run("/bin/corgi").env).toEqual([["CLAUDE_CONFIG_DIR", "/work/.claude"]]);
  hint.observe(new Agent({ provider: "claude", session: new Text("s2") }));
  expect(hint.permissions).toBeNull();
  expect(hint.model.len).toBe(0);
});
function dormant(r: Runtime, w: Workspace, launch: Launch | null) {
  const p = addPane(r, w);
  p.terminal.feed("OLD SCREEN");
  p.launch = launch;
  p.attachment.select(r.conversations.get("codex", "agent-session"));
  p.resume_hint.observe(p.agent());
  return p;
}
const wakeOptions = { socket: "/tmp/unused-wake.sock", executable: process.execPath, theme: {} };
test("a dormant agent keeps its old screen with nothing running, and closing it keeps it to reopen", async () => {
  const { r, w } = setup();
  try {
    const p = dormant(r, w, null),
      actor = p.attachment.actor;
    await p.sleep();
    expect([p.dormant, p.terminal.exited, p.terminal.pid]).toEqual([true, true, -1]);
    expect(p.terminal.text()).toContain("OLD SCREEN");
    expect(p.restoring()).toBe("codex resume agent-session");
    expect(r.attachments(actor)).toBe(1);
    r.close(p.id);
    expect(r.closedCount(w.id)).toBe(1);
  } finally {
    r.destroy();
  }
});
test("waking a dormant agent starts it in its own pane behind its old screen", async () => {
  const { r, w } = setup();
  try {
    const p = dormant(r, w, new Launch(undefined, "true")),
      actor = p.attachment.actor!;
    await p.sleep();
    expect(actor.state.state).toBe("unknown");
    const asleep = p.terminal;
    await r.wake(p.id, wakeOptions, false);
    expect(r.pane(p.id)).toBe(p);
    expect(p.dormant).toBe(false);
    expect(p.terminal).not.toBe(asleep);
    expect(p.terminal.pid).toBeGreaterThan(0);
    expect(p.ghost?.terminal.text()).toContain("OLD SCREEN");
    expect(p.restoring()).toBe("true resume agent-session");
    expect(actor.state.state).toBe("idle");
    const awake = p.terminal;
    await r.wake(p.id, wakeOptions, false);
    expect(p.terminal).toBe(awake);
  } finally {
    r.destroy();
  }
});
test("a failed resume keeps its error and retries the same conversation on the next wake", async () => {
  const { r, w } = setup();
  try {
    const p = dormant(r, w, new Launch(undefined, "false")),
      actor = p.attachment.actor;
    p.sleep();
    await r.wake(p.id, wakeOptions, false);
    const failed = p.terminal;
    for (let i = 0; i < 100 && !failed.exited; i++) {
      await Bun.sleep(10);
      failed.reap();
    }
    expect(p.failed()).toBe(true);
    expect(p.keepFailed()).toBe(true);
    expect(p.displayed().text()).toContain("Exited with code 1");
    expect(p.dormant).toBe(true);
    expect(p.attachment.actor).toBe(actor);
    expect(p.keepFailed()).toBe(false);
    await r.wake(p.id, wakeOptions, false);
    expect(p.terminal).not.toBe(failed);
    expect(p.restoring()).toBe("false resume agent-session");
    expect(p.dormant).toBe(false);
  } finally {
    r.destroy();
  }
});
test("an interrupted resume, failed fork or later agent failure stays exited", () => {
  const { r, w } = setup();
  try {
    for (const kind of ["signal", "interrupt", "fork", "loaded", "fresh"]) {
      const p = dormant(r, w, new Launch({ provider: "codex" }));
      ghost(r, p, "OLD");
      if (kind === "loaded") p.dropGhost();
      if (kind === "fork") p.ghost!.fork = "codex fork source";
      if (kind === "fresh") p.resume_hint = new ResumeHint();
      p.terminal.exited = true;
      p.terminal.pid = 0;
      p.terminal.runs_command = true;
      p.terminal.exit_status = kind === "signal" ? 15 : kind === "interrupt" ? 130 << 8 : 1 << 8;
      expect(p.keepFailed()).toBe(true);
      expect(p.dormant).toBe(false);
      expect(p.attachment.actor).toBeNull();
    }
  } finally {
    r.destroy();
  }
});
test("waking a dormant agent into a shell types its command without running it", async () => {
  const { r, w } = setup();
  try {
    const p = dormant(r, w, new Launch({ provider: "codex", yolo: true }));
    await p.sleep();
    await r.wake(p.id, wakeOptions, true);
    expect(p.dormant).toBe(false);
    expect(p.ghost).toBeNull();
    expect(p.terminal.pid).toBeGreaterThan(0);
    expect(p.terminal.text()).toContain("OLD SCREEN");
    expect(p.terminal.initial_input).toBe(`codex --dangerously-bypass-approvals-and-sandbox resume agent-session`);
  } finally {
    r.destroy();
  }
});
function ghost(r: Runtime, p: Pane, old: string | null) {
  const frozen = Terminal.create(20, 4);
  if (old) frozen.feed(old);
  r.haunt(p, frozen, old, null);
}
test("a reopened agent's ghost shows until the agent draws and holds still", () => {
  const { r, w } = setup();
  try {
    const p = addPane(r, w);
    ghost(r, p, "OLD");
    expect(p.watchGhost(10000)).toBe(false);
    p.terminal.feed("NEW");
    expect(p.watchGhost(100)).toBe(false);
    expect(p.watchGhost(399)).toBe(false);
    expect(p.watchGhost(400)).toBe(true);
  } finally {
    r.destroy();
  }
});
test("a ghost goes as soon as the agent repaints the old screen, or after the longest wait", () => {
  const { r, w } = setup();
  try {
    const p = addPane(r, w);
    ghost(r, p, "SCROLLED\r\n\r\n\r\n\r\nOLD");
    expect(p.terminal.liveText().trim()).toBe("");
    expect(p.terminal.history()).toContain("SCROLLED");
    expect(p.terminal.history()).not.toContain("OLD");
    p.terminal.feed("\x1b[4;1HOLD");
    expect(p.watchGhost(100)).toBe(true);
    const busy = addPane(r, w);
    ghost(r, busy, "OLD");
    for (let now = 100; now < 2100; now += 100) {
      busy.terminal.feed("x");
      expect(busy.watchGhost(now)).toBe(false);
    }
    busy.terminal.feed("x");
    expect(busy.watchGhost(2100)).toBe(true);
  } finally {
    r.destroy();
  }
});
test("a restored agent shows once it has drawn about as much as its old screen", () => {
  const { r, w } = setup();
  try {
    const p = addPane(r, w);
    ghost(r, p, "header\r\none\r\ntwo\r\n> ");
    // A startup screen holds still, but it isn't the conversation.
    p.terminal.feed("header\r\n> ");
    expect(p.watchGhost(100)).toBe(false);
    expect(p.watchGhost(5000)).toBe(false);
    p.terminal.feed("\x1b[Hheader\r\nuno\r\ndos\r\n> ");
    expect(p.watchGhost(5100)).toBe(false);
    expect(p.watchGhost(5400)).toBe(true);
    const stuck = addPane(r, w);
    ghost(r, stuck, "header\r\none\r\ntwo\r\n> ");
    stuck.terminal.feed("header");
    expect(stuck.watchGhost(100)).toBe(false);
    expect(stuck.watchGhost(99 + Ghost.give_up_ms)).toBe(false);
    expect(stuck.watchGhost(100 + Ghost.give_up_ms)).toBe(true);
  } finally {
    r.destroy();
  }
});
test("a Codex agent shows only once it has titled its terminal", () => {
  const { r, w } = setup();
  try {
    const p = addPane(r, w);
    p.launch = new Launch({ provider: "codex" });
    ghost(r, p, "OLD");
    p.terminal.feed("NEW");
    expect(p.watchGhost(100)).toBe(false);
    expect(p.watchGhost(1000)).toBe(false);
    p.terminal.feed("\x1b]0;codex\x07");
    expect(p.watchGhost(1100)).toBe(true);
  } finally {
    r.destroy();
  }
});
test("typing into a restored agent shows it, and the mouse doesn't", () => {
  const { r, w } = setup();
  try {
    const p = addPane(r, w);
    ghost(r, p, "OLD");
    expect(p.typed("\x1b[<35;5;2M")).toBe(false);
    expect(p.ghost).not.toBeNull();
    expect(p.typed("a")).toBe(true);
    expect(p.ghost).toBeNull();
    expect(p.typed("b")).toBe(false);
  } finally {
    r.destroy();
  }
});
test("a blank ghost waits for the agent to hold still, even on a cleared screen", () => {
  const { r, w } = setup();
  try {
    const p = addPane(r, w);
    ghost(r, p, null);
    p.terminal.feed("x");
    expect(p.watchGhost(100)).toBe(false);
    p.terminal.feed("\x1b[2J\x1b[H");
    expect(p.watchGhost(200)).toBe(false);
    expect(p.watchGhost(500)).toBe(true);
  } finally {
    r.destroy();
  }
});
test("a closed split's tab goes back after the tab it shared", () => {
  const { r, w } = setup();
  try {
    addPane(r, w);
    const left = addPane(r, w);
    const right = addPane(r, w, left.id);
    right.attachment.select(r.conversations.get("claude", "split"));
    r.close(right.id);
    expect(r.closed[0].tab_index).toBe(2);
  } finally {
    r.destroy();
  }
});
test("reapStopped collects exited shells and forgets processes that are not ours", () => {
  const r = new Runtime();
  const pids = new Int32Array(2);
  expect(n.probe_fixture_children(ptr(pids))).toBe(0);
  const [exited, running] = pids;
  try {
    r.stopped.push(exited, 1, running);
    r.reapStopped();
    expect(r.stopped).toEqual([running]);
    expect(waitpid(exited)).toBeLessThan(0);
  } finally {
    process.kill(running, "SIGKILL");
    n.probe_wait_child(running);
    r.stopped = [];
    r.destroy();
  }
});
test("idle shells come by workspace then tab, narrowed to a workspace or folder", () => {
  const { r, w } = setup(),
    other = new Workspace(2, "/tmp");
  r.workspaces.items.push(other);
  const [a, b, c, d] = [addPane(r, w), addPane(r, w), addPane(r, w), addPane(r, other)];
  b.cwd = "/repo";
  d.cwd = "/repo";
  let checked = 0;
  for (const p of [a, b, d])
    p.idleShell = () => {
      checked++;
      return true;
    };
  w.model.moveTab(w.model.tabs[w.model.tabForPane(b.id)!].id, 0);
  try {
    expect([...r.idleShells()].map(p => p.id)).toEqual([b.id, a.id, d.id]);
    expect([...r.idleShells({ workspace: 2 })].map(p => p.id)).toEqual([d.id]);
    expect([...r.idleShells({ cwd: "/repo" })].map(p => p.id)).toEqual([b.id, d.id]);
    checked = 0;
    expect(r.idleShells({ cwd: "/repo" }).next().value?.id).toBe(b.id);
    expect(checked).toBe(1);
    expect([...r.idleShells({ workspace: 1, cwd: "/elsewhere" })]).toEqual([]);
    // A shell that never started never waits.
    expect(c.idleShell()).toBe(false);
  } finally {
    r.destroy();
  }
});

test("resume without a reported model leaves the conversation's saved model alone", () => {
  const launch = Launch.in("claude", "", false, { flags: "--verbose", env: [], model: "sonnet" }),
    hint = new ResumeHint();
  expect(launch.typed()).toBe("claude --model sonnet --verbose");
  expect(launch.typed(["--resume", "s1"], hint)).toBe("claude --verbose --resume s1");
  const agent = new Agent({ provider: "claude", session: new Text("s1") });
  agent.model = new Text("opus");
  hint.observe(agent);
  expect(launch.typed(["--resume", "s1"], hint)).toBe("claude --model opus --verbose --resume s1");
});
test("a new agent goes on top though another changes section as it appears", () => {
  const { r, w } = setup();
  try {
    const old = [addPane(r, w), addPane(r, w)];
    old.forEach((p, i) => p.attachment.select(r.conversations.get("claude", `old-${i}`)));
    r.raiseEntered();
    const created = addPane(r, w);
    created.attachment.select(r.conversations.get("claude", "new"));
    // Raising the earlier tab fills the order with every live agent, the new one too.
    old[0].agent().state = "done";
    r.raiseEntered();
    expect(w.activity_order.slice()).toEqual([{ pane: created.id }, { pane: old[0].id }, { pane: old[1].id }]);
    expect(w.starting.has(`pane:${created.id}`)).toBe(true);
  } finally {
    r.destroy();
  }
});
test("a new agent goes on top though another was dragged before it was seen", () => {
  const { r, w } = setup();
  try {
    const old = [addPane(r, w), addPane(r, w)];
    old.forEach((p, i) => p.attachment.select(r.conversations.get("claude", `old-${i}`)));
    r.raiseEntered();
    const created = addPane(r, w);
    created.attachment.select(r.conversations.get("claude", "new"));
    // As agent.place does; the move fills the order with the new agent too.
    w.activity_order.move(r.agentTargets(w), { pane: old[0].id }, null);
    r.raiseEntered();
    expect(w.activity_order.slice()[0]).toEqual({ pane: created.id });
    expect(w.starting.has(`pane:${created.id}`)).toBe(true);
  } finally {
    r.destroy();
  }
});
test("waking a hibernated agent raises it to the top of recent_order, while asleep entries stay put", async () => {
  const { r, w } = setup();
  try {
    const first = addPane(r, w),
      second = addPane(r, w);
    first.attachment.select(r.conversations.get("claude", "first"));
    second.attachment.select(r.conversations.get("claude", "second"));
    r.raiseEntered();
    expect(w.recent_order.slice()).toEqual([{ pane: second.id }, { pane: first.id }]);
    // A dormant agent added asleep does not jump above active conversations.
    const sleeping = dormant(r, w, new Launch({ provider: "claude" }));
    sleeping.dormant = true;
    sleeping.attachment.select(r.conversations.get("claude", "sleeping"));
    r.raiseEntered();
    expect(w.recent_order.slice()).toEqual([{ pane: second.id }, { pane: first.id }]);
    // Waking the hibernated agent bubbles it to the top.
    await r.wake(sleeping.id, wakeOptions, false);
    expect(w.recent_order.slice()[0]).toEqual({ pane: sleeping.id });
    // Hibernating and waking a starred agent also bubbles it to the top of recent_order.
    r.starAgent(w, { pane: first.id }, true);
    first.dormant = true;
    first.launch = new Launch({ provider: "claude" });
    await r.wake(first.id, wakeOptions, false);
    expect(w.recent_order.slice()[0]).toEqual({ pane: first.id });
  } finally {
    r.destroy();
  }
});
test("unstarring places an agent at the top of the unstarred non-running conversations in recent_order", () => {
  const { r, w } = setup();
  try {
    const running = addPane(r, w),
      blocked = addPane(r, w),
      idle1 = addPane(r, w),
      idle2 = addPane(r, w),
      starA = addPane(r, w),
      starB = addPane(r, w);
    for (const [p, name, state] of [
      [running, "running", "working"],
      [blocked, "blocked", "blocked"],
      [idle1, "idle1", "idle"],
      [idle2, "idle2", "idle"],
      [starA, "starA", "idle"],
      [starB, "starB", "idle"],
    ] as const) {
      const actor = r.conversations.get("claude", name);
      actor.state.state = state;
      actor.state.observation.completed = 1n;
      actor.state.finished_since_activity = true;
      p.attachment.select(actor);
    }
    r.raiseEntered();
    w.agent_order.items = [
      { pane: starA.id },
      { pane: starB.id },
      { pane: running.id },
      { pane: blocked.id },
      { pane: idle1.id },
      { pane: idle2.id },
    ];
    w.recent_order.items = [
      { pane: running.id },
      { pane: blocked.id },
      { pane: idle1.id },
      { pane: idle2.id },
      { pane: starA.id },
      { pane: starB.id },
    ];
    r.starAgent(w, { pane: starA.id }, true);
    r.starAgent(w, { pane: starB.id }, true);
    const manualBefore = w.agent_order.slice();
    // With running and blocked leading unstarred, unstarring starA lands right before idle1.
    r.starAgent(w, { pane: starA.id }, false);
    expect(w.recent_order.slice().filter(t => !w.pinned_agents.has(t))).toEqual([
      { pane: running.id },
      { pane: blocked.id },
      { pane: starA.id },
      { pane: idle1.id },
      { pane: idle2.id },
    ]);
    // Manual agent_order is untouched.
    expect(w.agent_order.slice()).toEqual(manualBefore);
    // When no unstarred agents are running, unstarring starB puts it at the very top of unstarred.
    running.agent().state = "idle";
    blocked.agent().state = "idle";
    r.starAgent(w, { pane: starB.id }, false);
    expect(w.recent_order.slice().filter(t => !w.pinned_agents.has(t))).toEqual([
      { pane: starB.id },
      { pane: running.id },
      { pane: blocked.id },
      { pane: starA.id },
      { pane: idle1.id },
      { pane: idle2.id },
    ]);
    // When every unstarred agent is running, unstarring puts it after all of them.
    for (const p of [running, blocked, idle1, idle2, starA]) p.agent().state = "working";
    r.starAgent(w, { pane: starB.id }, true);
    r.starAgent(w, { pane: starB.id }, false);
    expect(w.recent_order.slice().at(-1)).toEqual({ pane: starB.id });
    // A starting agent (idle before its first turn) is treated as running when placing an unstarred row.
    for (const p of [running, blocked, idle1, idle2, starA]) p.agent().state = "idle";
    w.starting.add(`pane:${running.id}`);
    w.recent_order.items = [{ pane: running.id }, { pane: idle1.id }, { pane: starB.id }];
    r.starAgent(w, { pane: starB.id }, true);
    r.starAgent(w, { pane: starB.id }, false);
    expect(w.recent_order.slice().slice(0, 3)).toEqual([{ pane: running.id }, { pane: starB.id }, { pane: idle1.id }]);
  } finally {
    r.destroy();
  }
});
test("closing the pane that holds a prompt session stops it; others stay", () => {
  const { r, w } = setup();
  try {
    const chat = addPane(r, w),
      other = addPane(r, w),
      stopped: string[] = [];
    const held = (name: string, pane: number | null) =>
      ({
        pane,
        attachment: new Attachment(),
        members: [],
        approvals: [],
        destroy: () => stopped.push(name),
      }) as unknown as Session;
    const mine = held("mine", chat.id),
      card = held("card", null),
      theirs = held("theirs", other.id);
    r.sessions.push(mine, card, theirs);
    r.close(chat.id);
    expect(stopped).toEqual(["mine"]);
    expect(r.sessions).toEqual([card, theirs]);
    // A chat whose process exited closes its pane the same way.
    other.terminal.exited = true;
    r.close(other.id);
    expect(stopped).toEqual(["mine", "theirs"]);
    expect(r.sessions).toEqual([card]);
  } finally {
    r.destroy();
  }
});

/** Two Claude accounts that both hold one conversation, a "sonnet" clone of
 * the default that runs with YOLO, and an idle agent in a pane started from
 * the default's row that last reported Opus. Agents it wakes run `sleep`. */
function switching() {
  const state = realpathSync(mkdtempSync(join(tmpdir(), "corgi-resume-as-"))),
    session = "0f315d2b-dd8d-4ce2-93db-6831458ca975",
    second = join(state, "second"),
    executable = join(state, "agent.sh");
  for (const dir of [join(state, "default"), second]) {
    mkdirSync(join(dir, "projects", "-tmp"), { recursive: true });
    writeFileSync(join(dir, "projects", "-tmp", `${session}.jsonl`), "{}\n");
  }
  writeFileSync(executable, "#!/bin/sh\nexec sleep 30\n");
  chmodSync(executable, 0o755);
  const env = scopedEnv({ CORGI_ENV_BASE: state, CLAUDE_CONFIG_DIR: join(state, "default") });
  accounts.reset();
  const spies = [
    spyOn(accounts, "known").mockReturnValue([{ provider: "claude", dir: second, name: "Second", managed: false }]),
    spyOn(profiles, "list").mockReturnValue([
      {
        id: "sonnet",
        provider: "claude",
        account: "",
        name: "Sonnet",
        options: { flags: "", env: [], model: "sonnet" },
        yolo: true,
      },
      {
        id: "tuned",
        provider: "claude",
        account: "",
        name: "Tuned",
        options: { flags: "--verbose", env: [["TUNED", "1"]], model: "haiku", effort: "high" },
        yolo: true,
      },
    ]),
    spyOn(integration, "prepare").mockResolvedValue(undefined),
  ];
  const { r, w } = setup(),
    p = addPane(r, w),
    actor = r.conversations.get("claude", session);
  r.workspaces.next_id = 2;
  actor.state.state = "idle";
  actor.state.model = new Text("opus");
  actor.state.permissions = "default";
  p.attachment.select(actor);
  p.launch = Launch.in("claude", "", false);
  p.resume_hint.observe(actor.state);
  return {
    r,
    w,
    p,
    session,
    second,
    state,
    opts: { socket: "/tmp/unused-wake.sock", executable, theme: {} },
    /** The conversation's state as the registry holds it now. */
    agent: () => r.conversations.find("claude", session)!.state,
    /** Lets the woken agent count as idle, as once it has drawn. */
    settle() {
      p.dropGhost();
      r.conversations.find("claude", session)!.state.state = "idle";
    },
    [Symbol.dispose]() {
      r.destroy();
      for (const spy of spies) spy.mockRestore();
      env[Symbol.dispose]();
      accounts.reset();
      rmSync(state, { recursive: true, force: true });
    },
  };
}
test("resuming as another entry continues the same conversation in the same pane under its settings", async () => {
  using t = switching();
  const { r, w, p, session, second, opts } = t,
    tab = w.model.tabForPane(p.id);
  p.recovery_command = "claude --resume old";
  p.manual_command = "make";
  expect(p.restoring()).toBe("");
  await r.resumeAs(p.id, Row.of("claude", second), opts);
  expect(r.pane(p.id)).toBe(p);
  expect(r.panes).toHaveLength(1);
  expect(w.model.tabForPane(p.id)).toBe(tab);
  expect(p.dormant).toBe(false);
  expect(p.terminal.pid).toBeGreaterThan(0);
  expect(p.agent().sessionId()).toBe(session);
  expect(p.launch?.agent).toEqual(Launch.in("claude", second, false).agent);
  expect(p.account()).toBe(second);
  expect([p.resume_hint.account, p.resume_hint.session.text()]).toEqual([second, session]);
  expect([p.resume_hint.model.text(), p.resume_hint.permissions]).toEqual(["", null]);
  expect([t.agent().model.text(), t.agent().permissions]).toEqual(["", null]);
  expect(p.recovery_command).toBeNull();
  expect(p.manual_command).toBeNull();
  expect(p.manual_resume).toBe(false);
  // Auto: no model of the old agent's, and no YOLO.
  expect(p.restoring()).toBe(`claude --resume ${session}`);
  // Asleep before the new agent reports anything, it comes back the same way.
  r.hibernate([p.id]);
  expect(p.restoring()).toBe(`claude --resume ${session}`);
  await r.wake(p.id, opts, false);
  expect(p.resume_hint.account).toBe(second);
  expect(p.restoring()).toBe(`claude --resume ${session}`);
  // Back to the default account, as its clone with a model and YOLO.
  t.settle();
  await r.resumeAs(p.id, "profile:sonnet", opts);
  expect(r.pane(p.id)).toBe(p);
  expect(p.account()).toBe("");
  expect(p.resume_hint.account).toBe("");
  expect(p.restoring()).toBe(`claude --dangerously-skip-permissions --model sonnet --resume ${session}`);
});
test("an entry's settings survive a checkpoint and carry into a fork", async () => {
  using t = switching();
  const { r, w, p, session, second, opts } = t;
  await r.resumeAs(p.id, Row.of("claude", second), opts);
  r.hibernate([p.id]);
  for (const live of [true, false]) {
    using next = new Runtime();
    await cp.restore(next, json.parse(json.stringify(cp.capture(r, live))), live, opts.socket, opts.executable);
    const restored = next.panes[0];
    expect(restored.resumeLaunch()?.account()).toBe(second);
    expect([restored.resume_hint.model.text(), restored.resume_hint.permissions]).toEqual(["", null]);
    expect(restored.restoring()).toBe(`claude --resume ${session}`);
  }
  await r.wake(p.id, opts, false);
  t.settle();
  t.agent().transcript = new Path(join(second, "projects", "-tmp", `${session}.jsonl`));
  let forked: { command?: string | null; env?: [string, string][] } = {};
  const create = spyOn(r, "create").mockImplementation(async o => {
    forked = o;
    return addPane(r, w).id;
  });
  try {
    const id = await r.forkAgent({ ...opts, workspace: w.id, cwd: "/tmp", cols: 20, rows: 4 }, p.id, null);
    expect(r.pane(id)!.launch).toBe(p.launch);
    expect(forked.env).toContainEqual(["CLAUDE_CONFIG_DIR", second]);
    expect(forked.command).toContain(`--resume ${session} --fork-session`);
    expect(forked.command).not.toContain("--model");
  } finally {
    create.mockRestore();
  }
});
test("the new agent takes every setting of the chosen entry, which a checkpoint and a fork keep", async () => {
  using t = switching();
  const { r, w, p, session, opts } = t,
    tuned = `claude --dangerously-skip-permissions --model haiku --verbose --effort high --resume ${session}`;
  await r.resumeAs(p.id, "profile:tuned", opts);
  expect(p.launch?.agent).toMatchObject({ yolo: true, model: "haiku", effort: "high" });
  expect(p.launch?.agent?.args).toContain("--verbose");
  expect(p.launch?.agent?.env).toContainEqual(["TUNED", "1"]);
  expect(p.restoring()).toBe(tuned);
  r.hibernate([p.id]);
  for (const live of [true, false]) {
    using next = new Runtime();
    await cp.restore(next, json.parse(json.stringify(cp.capture(r, live))), live, opts.socket, opts.executable);
    expect(next.panes[0].restoring()).toBe(tuned);
    expect(next.panes[0].resumeLaunch()?.agent?.env).toContainEqual(["TUNED", "1"]);
  }
  await r.wake(p.id, opts, false);
  t.settle();
  t.agent().transcript = new Path(join(t.state, "default", "projects", "-tmp", `${session}.jsonl`));
  let forked: { command?: string | null; env?: [string, string][] } = {};
  const create = spyOn(r, "create").mockImplementation(async o => {
    forked = o;
    return addPane(r, w).id;
  });
  try {
    await r.forkAgent({ ...opts, workspace: w.id, cwd: "/tmp", cols: 20, rows: 4 }, p.id, null);
    expect(forked.env).toContainEqual(["TUNED", "1"]);
    expect(forked.command).toContain("claude --dangerously-skip-permissions --model haiku --verbose --effort high");
    expect(forked.command).toContain(`--resume ${session} --fork-session`);
  } finally {
    create.mockRestore();
  }
});
test("a pane kept after its agent failed switches without stopping anything", async () => {
  using t = switching();
  const { r, p, session, opts } = t;
  p.terminal.exited = true;
  p.terminal.runs_command = true;
  p.terminal.exit_status = 1 << 8;
  p.attachment.detach();
  p.detection.pid = 4242;
  expect(p.failed()).toBe(true);
  await r.resumeAs(p.id, "profile:sonnet", opts);
  expect(p.dormant).toBe(false);
  // The failed process's tracker goes, as hibernating drops it.
  expect(p.detection.pid).toBe(0);
  expect(p.agent().sessionId()).toBe(session);
  expect(p.restoring()).toBe(`claude --dangerously-skip-permissions --model sonnet --resume ${session}`);
  // Hibernated before the new agent says anything, it keeps the entry's model and YOLO.
  r.hibernate([p.id]);
  expect([p.resume_hint.model.text(), p.resume_hint.permissions]).toEqual(["sonnet", null]);
  expect(p.restoring()).toBe(`claude --dangerously-skip-permissions --model sonnet --resume ${session}`);
});
test("a switch that can't go ahead leaves the agent running as it was", async () => {
  using t = switching();
  const { r, p, second, session, opts } = t,
    terminal = p.terminal;
  t.agent().state = "working";
  await expect(r.resumeAs(p.id, Row.of("claude", second), opts)).rejects.toThrow("AgentBusy");
  t.agent().state = "idle";
  const release = accountLock.take("claude", second);
  await expect(r.resumeAs(p.id, Row.of("claude", second), opts)).rejects.toThrow("AccountInUse");
  release();
  rmSync(join(second, "projects", "-tmp", `${session}.jsonl`));
  await expect(r.resumeAs(p.id, Row.of("claude", second), opts)).rejects.toThrow("ConversationNotFound");
  await expect(r.resumeAs(p.id, "profile:missing", opts)).rejects.toThrow("EntryGone");
  expect([p.dormant, p.terminal]).toEqual([false, terminal]);
  expect(p.account()).toBe("");
});
/** A process outside the pane's group, standing in for an agent a wrapper started. */
function agentProcess() {
  return Bun.spawn(["/bin/sleep", "30"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
}
test("the switch waits for the agent itself, which a wrapper may have started", async () => {
  using t = switching();
  const { r, p, second, opts } = t,
    agent = agentProcess();
  p.detection.pid = agent.pid;
  try {
    let done = false;
    const run = r.resumeAs(p.id, Row.of("claude", second), opts).then(() => (done = true));
    await Bun.sleep(100);
    expect(done).toBe(false);
    // The ending agent's hooks are answered meanwhile.
    expect(r.stopping).toBe(1);
    agent.kill();
    await run;
    expect(r.stopping).toBe(0);
    expect(p.dormant).toBe(false);
    expect(p.account()).toBe(second);
  } finally {
    agent.kill();
    await agent.exited;
  }
});
test("an agent that doesn't stop leaves its pane hibernated with its old settings", async () => {
  using t = switching();
  const { r, p, second, opts } = t,
    agent = agentProcess(),
    bound = Runtime.resume_as_stop_ms;
  p.detection.pid = agent.pid;
  p.terminal.feed("last answer");
  Runtime.resume_as_stop_ms = 50;
  try {
    await expect(r.resumeAs(p.id, Row.of("claude", second), opts)).rejects.toThrow("AgentDidNotStop");
    expect(r.stopping).toBe(0);
    expect(r.pane(p.id)).toBe(p);
    expect(p.dormant).toBe(true);
    expect(p.terminal.text()).toContain("last answer");
    expect(p.launch?.agent).toEqual(Launch.in("claude", "", false).agent);
    expect([p.resume_hint.account, p.resume_hint.model.text()]).toEqual([null, "opus"]);
  } finally {
    Runtime.resume_as_stop_ms = bound;
    agent.kill();
    await agent.exited;
  }
});
test("a pane woken by someone else while the agent stops is left to them", async () => {
  using t = switching();
  const { r, p, second, opts } = t,
    agent = agentProcess();
  p.detection.pid = agent.pid;
  try {
    const run = r.resumeAs(p.id, Row.of("claude", second), opts);
    await Bun.sleep(50);
    expect(p.dormant).toBe(true);
    await r.wake(p.id, opts, false);
    agent.kill();
    await expect(run).rejects.toThrow("AgentBusy");
    expect(p.dormant).toBe(false);
    expect(p.account()).toBe("");
  } finally {
    agent.kill();
    await agent.exited;
  }
});
