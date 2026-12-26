import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as accounts from "./accounts";
import * as profiles from "./agent_profiles";
import * as agentOptions from "./agent_options";
import * as resumeAs from "./resume_as";
import { Row } from "./launch/row";
import { adapter } from "./providers";
import { Ghost, Launch, Runtime, type Pane } from "./runtime";
import { Terminal } from "./pane/terminal";
import { claim } from "./detection";
import { execute } from "./session";
import { Workspace } from "./workspace";
import { addPane } from "./fixtures/runtime";
import { scopedEnv } from "./fixtures/env";

const session = "0f315d2b-dd8d-4ce2-93db-6831458ca975";
let state = "",
  env: Disposable;
const restores: { mockRestore(): void }[] = [];
beforeEach(() => {
  state = realpathSync(mkdtempSync(join(tmpdir(), "corgi-resume-as-")));
  env = scopedEnv({ CORGI_ENV_BASE: state, CLAUDE_CONFIG_DIR: join(state, "default") });
  accounts.reset();
});
afterEach(() => {
  for (const spy of restores.splice(0)) spy.mockRestore();
  env[Symbol.dispose]();
  accounts.reset();
  rmSync(state, { recursive: true, force: true });
});
/** A Claude account folder, holding the conversation's transcript when `holds`. */
function folder(name: string, holds = true): string {
  const dir = join(state, name);
  mkdirSync(join(dir, "projects", "-tmp"), { recursive: true });
  if (holds) writeFileSync(join(dir, "projects", "-tmp", `${session}.jsonl`), "{}\n");
  return dir;
}
function known(...dirs: [string, string][]) {
  restores.push(
    spyOn(accounts, "known").mockReturnValue(
      dirs.map(([dir, name]) => ({ provider: "claude", dir, name, managed: false })),
    ),
  );
}
function saved(...list: profiles.Profile[]) {
  restores.push(spyOn(profiles, "list").mockReturnValue(list));
}
const clone = (id: string, account: string, model: string | undefined, yolo = false): profiles.Profile => ({
  id,
  provider: "claude",
  account,
  name: id,
  options: { ...agentOptions.empty(), ...(model ? { model } : {}) },
  yolo,
});
/** An idle Claude agent in a pane started from the default account's row. */
function world() {
  const r = new Runtime(),
    ws = new Workspace(1, "/tmp");
  r.workspaces.items = [ws];
  const p = addPane(r, ws),
    actor = r.conversations.get("claude", session);
  actor.state.state = "idle";
  p.attachment.select(actor);
  p.launch = Launch.in("claude", "", false);
  return { r, ws, p, actor };
}
const rows = (r: Runtime, p: ReturnType<typeof world>["p"]) =>
  resumeAs.entries(r, resumeAs.available(p)).map(e => e.row);

test("entries offer the same agent's other accounts that hold the conversation", () => {
  folder("default");
  const second = folder("second"),
    elsewhere = folder("elsewhere", false);
  known([second, "Second"], [elsewhere, "Elsewhere"]);
  saved();
  const { r, p } = world();
  using _ = r;
  r.agent_commands[0].set("claude --model opus");
  expect(rows(r, p)).toEqual([Row.of("claude", second)]);
});

test("entries leave out rows hidden everywhere or in the pane's workspace, with their clones", () => {
  folder("default");
  const second = folder("second"),
    third = folder("third");
  known([second, "Second"], [third, "Third"]);
  saved(clone("on-second", second, "sonnet"));
  const { r, ws, p } = world();
  using _ = r;
  expect(rows(r, p)).toEqual([Row.of("claude", second), Row.of("claude", third), "profile:on-second"]);
  r.account_hidden = [third];
  expect(rows(r, p)).toEqual([Row.of("claude", second), "profile:on-second"]);
  ws.launcher_hidden = [Row.of("claude", second)];
  expect(rows(r, p)).toEqual([]);
});

test("the pane's own entry is left out, a clone of its account with another model is offered", () => {
  folder("default");
  saved(clone("sonnet", "", "sonnet"), clone("same", "", undefined));
  known();
  const { r, p } = world();
  using _ = r;
  // "same" starts exactly as the pane's agent did, so it is current too.
  expect(resumeAs.currentEntries(r, p).map(a => a.row)).toEqual(["claude", "profile:same"]);
  expect(rows(r, p)).toEqual(["profile:sonnet"]);
  p.launch = Launch.in("claude", "", true);
  expect(rows(r, p)).toEqual(["claude", "profile:sonnet", "profile:same"]);
  p.launch = null;
  expect(resumeAs.currentEntries(r, p)).toEqual([]);
  expect(rows(r, p)).toEqual(["claude", "profile:sonnet", "profile:same"]);
});

test("an entry is current only when effort, flags and environment match too", () => {
  folder("default");
  const tuned = (id: string, options: Partial<profiles.Profile["options"]>): profiles.Profile => ({
    ...clone(id, "", undefined),
    options: { ...agentOptions.empty(), ...options },
  });
  saved(
    tuned("effort", { effort: "high" }),
    tuned("flags", { flags: "--verbose" }),
    tuned("env", { env: [["TUNED", "1"]] }),
  );
  known();
  const { r, p } = world();
  using _ = r;
  expect(resumeAs.currentEntries(r, p).map(a => a.row)).toEqual(["claude"]);
  expect(rows(r, p)).toEqual(["profile:effort", "profile:flags", "profile:env"]);
  const cases: [Row, Partial<agentOptions.Options>][] = [
    ["profile:effort", { effort: "high" }],
    ["profile:flags", { flags: "--verbose" }],
    ["profile:env", { env: [["TUNED", "1"]] }],
  ];
  for (const [row, options] of cases) {
    p.launch = Launch.in("claude", "", false, { ...agentOptions.empty(), ...options });
    expect(resumeAs.currentEntries(r, p).map(a => a.row)).toEqual([row]);
    expect(rows(r, p)).not.toContain(row);
    expect(rows(r, p)).toContain("claude");
  }
});

test("an entry whose flags fork the conversation on resume is not offered", () => {
  folder("default");
  const forking = (id: string, flags: string): profiles.Profile => ({
    ...clone(id, "", "sonnet"),
    options: { ...agentOptions.empty(), model: "sonnet", flags },
  });
  saved(
    forking("fork", "--fork-session"),
    forking("fork-set", "--verbose --fork-session=true"),
    forking("plain", "--verbose"),
  );
  known();
  const { r, p } = world();
  using _ = r;
  expect(rows(r, p)).toEqual(["profile:plain"]);
  const c = resumeAs.available(p);
  expect(() => resumeAs.entry(r, c, "profile:fork")).toThrow("EntryGone");
});

test("entries look for the conversation once per account, however many entries share it", () => {
  folder("default");
  const second = folder("second");
  known([second, "Second"]);
  saved(clone("fast", second, "haiku"), clone("strong", second, "opus"));
  const { r, p } = world();
  using _ = r;
  const locate = spyOn(adapter("claude"), "locate");
  restores.push(locate);
  expect(rows(r, p)).toEqual([Row.of("claude", second), "profile:fast", "profile:strong"]);
  expect(locate.mock.calls.map(([, account]) => account)).toEqual([second]);
});

test("entries follow the workspace's launcher order and carry what the list shows", () => {
  folder("default");
  const second = folder("second");
  known([second, "Second"]);
  saved(clone("fast", second, "claude-haiku-5-5", true));
  const { r, ws, p } = world();
  using _ = r;
  p.launch = Launch.in("claude", second, false);
  ws.launcher_order = ["profile:fast", "claude"];
  const claude = adapter("claude");
  expect(resumeAs.entries(r, resumeAs.available(p))).toEqual([
    {
      row: "profile:fast",
      name: "fast",
      account: "Second",
      model: claude.modelName?.("claude-haiku-5-5") || "claude-haiku-5-5",
      yolo: true,
    },
    { row: "claude", name: claude.label, account: claude.label, model: "", yolo: false },
  ]);
});

test("an inventory account that starts through its own command is offered", () => {
  folder("default");
  const wrapped = folder("wrapped");
  known([wrapped, "Wrapped"]);
  saved();
  const inventory = accounts.inventoryAccount;
  restores.push(
    spyOn(accounts, "inventoryAccount").mockImplementation((provider, dir) =>
      dir === wrapped
        ? ({ name: "Wrapped", command: ["wrap", "claude"], options: {} } as any)
        : inventory(provider, dir),
    ),
  );
  const { r, p } = world();
  using _ = r;
  expect(rows(r, p)).toEqual([Row.of("claude", wrapped)]);
});

test("looking up a chosen row names why it no longer qualifies", () => {
  folder("default");
  const second = folder("second"),
    empty = folder("empty", false);
  known([second, "Second"], [empty, "Empty"]);
  saved();
  const { r, p } = world(),
    c = resumeAs.available(p);
  using _ = r;
  expect(resumeAs.entry(r, c, Row.of("claude", second)).account).toBe(second);
  expect(() => resumeAs.entry(r, c, "claude")).toThrow("EntryGone");
  expect(() => resumeAs.entry(r, c, "codex")).toThrow("EntryGone");
  expect(() => resumeAs.entry(r, c, "profile:gone")).toThrow("EntryGone");
  expect(() => resumeAs.entry(r, c, Row.of("claude", empty))).toThrow("ConversationNotFound");
});

test("switching waits for an idle agent with a conversation, and says why not", () => {
  folder("default");
  known();
  saved();
  const { r, ws, p, actor } = world();
  using _ = r;
  const why = (pane: Pane | null = p) => {
    try {
      resumeAs.available(pane);
      return "available";
    } catch (error) {
      return (error as Error).message;
    }
  };
  expect(why()).toBe("available");
  for (const state of ["working", "blocked", "unknown", "initializing"] as const) {
    actor.state.state = state;
    expect(why()).toBe("AgentBusy");
  }
  actor.state.state = "idle";
  const busy: [() => void, () => void][] = [
    [() => (actor.state.permission_review = 1), () => (actor.state.permission_review = null)],
    [() => (actor.state.subagents.running = 1), () => (actor.state.subagents.running = 0)],
    [() => (actor.state.subagents.blocked = 1), () => (actor.state.subagents.blocked = 0)],
    [() => (actor.state.subagents.waiting = true), () => (actor.state.subagents.waiting = false)],
    [() => (actor.state.paused = true), () => (actor.state.paused = false)],
    [() => (actor.state.compacting = true), () => (actor.state.compacting = false)],
    // Just woken or forked: it reports idle before it has drawn.
    [() => (p.ghost = new Ghost(Terminal.create(20, 4), 0n, null)), () => p.dropGhost()],
    [() => (p.pending_fork = true), () => (p.pending_fork = false)],
  ];
  for (const [set, reset] of busy) {
    set();
    expect(why()).toBe("AgentBusy");
    reset();
    expect(why()).toBe("available");
  }
  // Attached to a session Claude's background service holds.
  p.attached = "claude attach job";
  expect(why()).toBe("HeldInBackground");
  p.attached = null;
  p.dormant = true;
  expect(why()).toBe("PaneAsleep");
  p.dormant = false;
  expect(why(null)).toBe("NoPane");
  p.detection.claim = claim("claude", process.pid);
  expect(why()).toBe("NoConversation");
  p.detection.claim = null;
  // A hand-started agent back at its shell.
  const shell = spyOn(p, "idleShell").mockReturnValue(true);
  expect(why()).toBe("NoConversation");
  shell.mockRestore();
  const starting = addPane(r, ws);
  starting.attachment.provisional.provider = "claude";
  starting.attachment.provisional.state = "idle";
  expect(why(starting)).toBe("NoConversation");
  const codex = addPane(r, ws),
    thread = r.conversations.get("codex", "019a2b3c-0000-7000-8000-000000000000");
  thread.state.state = "idle";
  codex.attachment.select(thread);
  expect(why(codex)).toBe("ResumeAsUnsupported");
  // Exited cleanly: nothing Corgi kept to switch.
  p.terminal.exited = true;
  expect(why()).toBe("NoConversation");
  // Kept after it failed: its conversation comes from what the pane remembers.
  p.terminal.runs_command = true;
  p.terminal.exit_status = 1 << 8;
  p.resume_hint.observe(actor.state);
  p.attachment.detach();
  expect(p.failed()).toBe(true);
  expect(resumeAs.available(p)).toMatchObject({ provider: "claude", session });
});

test("a conversation that runs elsewhere, or that a background job holds, is not switched", () => {
  folder("default");
  const second = folder("second");
  known([second, "Second"]);
  saved();
  const { r, ws, p, actor } = world();
  using _ = r;
  const c = resumeAs.available(p);
  expect(rows(r, p)).toEqual([Row.of("claude", second)]);
  // Resumed from history in another pane while this one shows it.
  const other = addPane(r, ws);
  other.attachment.select(actor);
  expect(() => resumeAs.entries(r, c)).toThrow("ConversationElsewhere");
  expect(() => resumeAs.entry(r, c, Row.of("claude", second))).toThrow("ConversationElsewhere");
  other.dormant = true;
  expect(rows(r, p)).toEqual([Row.of("claude", second)]);
  other.dormant = false;
  other.terminal.exited = true;
  expect(rows(r, p)).toEqual([Row.of("claude", second)]);
  // A headless session runs it.
  r.sessions.push({ exited: false, members: [actor] } as unknown as (typeof r.sessions)[number]);
  expect(() => resumeAs.entries(r, c)).toThrow("ConversationElsewhere");
  r.sessions.pop();
  // Claude's background service holds it under the pane's account.
  mkdirSync(join(state, "default", "sessions"));
  writeFileSync(
    join(state, "default", "sessions", "job.json"),
    JSON.stringify({ kind: "bg", sessionId: session, pid: process.pid, jobId: "job_1" }),
  );
  expect(() => resumeAs.available(p)).toThrow("HeldInBackground");
});
test("a check with no entry that can continue the conversation is refused", async () => {
  folder("default");
  known();
  saved();
  const { r, p } = world();
  using _ = r;
  await expect(
    execute(
      r,
      { socket: "/tmp/unused.sock", executable: "/bin/corgi", theme: {} },
      {
        "agent.resume_as": { target: p.id, row: "", check: true },
      },
    ),
  ).rejects.toThrow("NoAlternative");
});
