import { captureDaemonLog } from "../fixtures/event_log";
import { test, expect, spyOn } from "bun:test";
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
  mkdirSync,
  readdirSync,
  symlinkSync,
  statSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import * as os from "../os";
import { save as saveInference } from "../inference/setup";
import * as claude from "../providers/claude";
import { Runtime, Pane } from "../runtime";
import { Terminal } from "../pane/terminal";
import { Workspace } from "../workspace";
import { failure } from "../state_report";
import * as json from "../json";
import * as checkpoint from "./checkpoint";
import * as recovery from "./recovery";
import * as transfer from "./transfer";
import { scopedEnv } from "../fixtures/env";

test("atomic writes avoid stale temp collisions and preserve private permissions", () => {
  const root = mkdtempSync(join(tmpdir(), "corgi-atomic-review-")),
    dest = join(root, "saved.json"),
    other = join(root, "unrelated");
  try {
    writeFileSync(other, "untouched");
    symlinkSync(other, `${dest}.tmp-${process.pid}`);
    os.atomicWrite(dest, "new state");
    expect(readFileSync(dest, "utf8")).toBe("new state");
    expect(readFileSync(other, "utf8")).toBe("untouched");
    expect(statSync(dest).mode & 0o777).toBe(0o600);
    expect(readdirSync(root).sort()).toEqual(["saved.json", "saved.json.tmp-" + process.pid, "unrelated"].sort());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test("failed atomic replacement removes only its own temporary file", () => {
  const root = mkdtempSync(join(tmpdir(), "corgi-atomic-review-")),
    dest = join(root, "directory");
  try {
    mkdirSync(dest, { mode: 0o700 });
    expect(() => os.atomicWrite(dest, "state")).toThrow();
    expect(readdirSync(root)).toEqual(["directory"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test("atomic writes reject an unsafe parent directory", () => {
  const root = mkdtempSync(join(tmpdir(), "corgi-atomic-review-")),
    parent = join(root, "public");
  try {
    mkdirSync(parent, { mode: 0o755 });
    expect(() => os.atomicWrite(join(parent, "saved"), "state")).toThrow("UnsafeDirectory");
    expect(readdirSync(parent)).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test("rollback discovers only other saved sockets from this installation", async () => {
  const root = mkdtempSync(join(tmpdir(), "corgi-sockets-")),
    install = join(root, "install"),
    primary = join(root, "primary.sock"),
    other = join(root, "other.sock"),
    unrelated = join(root, "unrelated.sock");
  using env = scopedEnv({ XDG_STATE_HOME: root });
  using runtime = new Runtime();
  try {
    recovery.register(install, primary);
    recovery.register(install, other);
    recovery.register(install, join(root, "unused.sock"));
    recovery.register(join(root, "another-install"), unrelated);
    for (const socket of [primary, other, unrelated]) await recovery.save(runtime, socket);
    expect(recovery.siblings(install, primary)).toEqual([{ socket: other, source: recovery.path(other) }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test("a save during the rollback backup wins over the staged checkpoint", async () => {
  const root = mkdtempSync(join(tmpdir(), "corgi-rollback-")),
    socket = join(root, "control.sock");
  using env = scopedEnv({ XDG_STATE_HOME: root });
  using runtime = new Runtime();
  runtime.workspaces.items.push(new Workspace(1, root));
  runtime.workspaces.next_id = 2;
  try {
    await recovery.save(runtime, socket);
    const source = recovery.path(socket),
      write = os.atomicWrite;
    using copy = recovery.prepareRollback(socket, transfer.info().formats.slice(1))!;
    const newer = readFileSync(source, "utf8") + "\n";
    const replace = spyOn(os, "atomicWrite").mockImplementation((file, ...args) => {
      write(file, ...args);
      if (file === source + ".before-update") write(source, newer);
    });
    try {
      expect(() => copy.install()).toThrow("UpdateRuntimeChanged");
      expect(readFileSync(source, "utf8")).toBe(newer);
    } finally {
      replace.mockRestore();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test("prepareRollback still projects runtime toggles when the state format matches", async () => {
  const root = mkdtempSync(join(tmpdir(), "corgi-rollback-project-")),
    socket = join(root, "control.sock");
  using env = scopedEnv({ XDG_STATE_HOME: root });
  using runtime = new Runtime();
  try {
    await recovery.save(runtime, socket);
    expect(recovery.prepareRollback(socket, transfer.info().formats)).toBeNull();
    let projected = false;
    using copy = recovery.prepareRollback(socket, transfer.info().formats, undefined, saved => {
      saved.agent_yolo.codex = true;
      saved.account_yolo = ["/work"];
      projected = true;
    })!;
    expect(projected).toBe(true);
    expect(copy).not.toBeNull();
    const staged = transfer.recover(readFileSync(copy.staged, "utf8")).value;
    expect(staged.agent_yolo.codex).toBe(true);
    expect(staged.account_yolo).toEqual(["/work"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test("successful migrated recovery keeps its backup when the final rewrite fails", async () => {
  const root = mkdtempSync(join(tmpdir(), "corgi-recovery-review-")),
    r = new Runtime();
  using env = scopedEnv({ XDG_STATE_HOME: root });
  const source = recovery.path(join(root, "control.sock")),
    bytes = json.stringify({
      ...json.parse(readFileSync(new URL("../fixtures/checkpoint-v4.json", import.meta.url), "utf8")),
      live: false,
    });
  mkdirSync(dirname(source), { recursive: true, mode: 0o700 });
  writeFileSync(source, bytes, { mode: 0o600 });
  const restore = spyOn(checkpoint, "restore").mockImplementationOnce(async () => {
    rmSync(source);
    mkdirSync(source, { mode: 0o700 });
    return [];
  });
  using capture = captureDaemonLog("error");
  try {
    expect(await recovery.load(r, join(root, "control.sock"), process.execPath)).toBe(true);
    expect(restore).toHaveBeenCalledTimes(1);
    expect(readFileSync(source + ".v4", "utf8")).toBe(bytes);
    expect(capture.output).toHaveBeenCalledTimes(1);
  } finally {
    restore.mockRestore();
    r.destroy();
    rmSync(root, { recursive: true, force: true });
  }
});

test("inference settings preserve ordinary config directory permissions", () => {
  const root = mkdtempSync(join(tmpdir(), "corgi-config-review-")),
    parent = join(root, "config");
  try {
    mkdirSync(parent, { mode: 0o755 });
    saveInference(join(parent, "choice.json"), "off");
    expect(JSON.parse(readFileSync(join(parent, "choice.json"), "utf8")).inference).toBe("off");
    expect(statSync(parent).mode & 0o777).toBe(0o755);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test("hook settings preserve ordinary config directory and file permissions", async () => {
  const root = mkdtempSync(join(tmpdir(), "corgi-config-review-")),
    parent = join(root, "claude");
  using env = scopedEnv({ CLAUDE_CONFIG_DIR: parent });
  try {
    mkdirSync(parent, { mode: 0o755 });
    const file = join(parent, "settings.json");
    writeFileSync(file, "{}", { mode: 0o644 });
    await claude.adapter.integration.install("");
    expect(JSON.parse(readFileSync(file, "utf8")).hooks).toBeDefined();
    expect(readFileSync(file + ".corgi-backup", "utf8")).toBe("{}");
    expect(statSync(file).mode & 0o777).toBe(0o644);
    expect(statSync(parent).mode & 0o777).toBe(0o755);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test("a load that repairs the saved session leaves a report for the next viewer, once", async () => {
  const root = mkdtempSync(join(tmpdir(), "corgi-recovery-repair-")),
    socket = join(root, "control.sock");
  using env = scopedEnv({ XDG_STATE_HOME: root });
  using before = new Runtime();
  using after = new Runtime();
  try {
    const ws = new Workspace(1, "/tmp");
    before.workspaces.items.push(ws);
    before.workspaces.next_id = 2;
    const pane = new Pane(ws.model.newTab(""), Terminal.create(20, 4), "/tmp");
    pane.terminal.exited = true;
    pane.attachment.select(before.conversations.get("claude", "forgotten"));
    before.panes.push(pane);
    before.workspaces.next_pane_id = ws.model.next_id;
    const state = json.parse(json.stringify(checkpoint.capture(before, false)));
    state.conversations = [];
    mkdirSync(dirname(recovery.path(socket)), { recursive: true, mode: 0o700 });
    writeFileSync(recovery.path(socket), json.stringify(state), { mode: 0o600 });
    expect(await recovery.load(after, socket, "/tmp/corgi")).toBe(true);
    const taken = recovery.takeRepairs(socket);
    expect(taken?.release).toBeString();
    expect(failure(taken?.report).state.repairs).toEqual([
      `pane ${pane.id} pointed at conversation 1, which isn't saved; dropped`,
    ]);
    expect(recovery.takeRepairs(socket)).toBeNull();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
