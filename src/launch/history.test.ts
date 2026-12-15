import { test, expect } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { clip, source, Store, Worker, type Entry } from "./history";
import * as accounts from "../accounts";
import * as profiles from "../agent_profiles";
import { byProvider } from "../providers";
import { scopedEnv } from "../fixtures/env";

/** A fresh home holding the providers' folders and Corgi's state, until disposed. */
function isolatedHome() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "corgi-history-"))),
    env = scopedEnv({
      HOME: home,
      CORGI_ENV_BASE: join(home, "state"),
      CLAUDE_CONFIG_DIR: join(home, ".claude"),
      CODEX_HOME: join(home, ".codex"),
      XDG_STATE_HOME: join(home, ".local/state"),
      CORGI_CODEX_BIN: "/nonexistent/codex",
      CORGI_OPENCODE2_BIN: "/nonexistent/opencode",
    });
  accounts.reset();
  return {
    home,
    [Symbol.dispose]() {
      env[Symbol.dispose]();
      accounts.reset();
      rmSync(home, { recursive: true, force: true });
    },
  };
}
test("clip keeps one line within its byte limit at a UTF-8 boundary", () => {
  const out = clip("  a\tb\n\nc\x1b é", 7);
  expect(out.slice(0, 6)).toBe("a b c ");
  expect(Buffer.byteLength(out)).toBeLessThanOrEqual(7);
});
test("a viewer gets everything once, then only what changed, and everything from another daemon", () => {
  const w = new Worker();
  w.epoch = 5n;
  w.ready = true;
  const first: Entry = {
      provider: "claude",
      account: "",
      session: "a",
      title: "First",
      first: "",
      last: "",
      cwd: "/w",
      branch: "",
      updated_at: 1,
      interrupted: false,
    },
    second = {
      ...first,
      provider: "codex" as const,
      session: "b",
      title: "Second",
      updated_at: 2,
    };
  w.store.replace([first, second], [source("claude", ""), source("codex", "")]);
  const full = w.update(0n, 0n)!;
  expect(full.full).toBe(true);
  expect(full.entries[0].title).toBe("Second");
  expect(w.update(full.epoch, full.revision)).toBeNull();
  w.store.put(first);
  expect(w.update(full.epoch, full.revision)).toBeNull();
  w.store.put({ ...first, last: "one more thing", updated_at: 9 });
  w.store.remove("codex", "b");
  const delta = w.update(full.epoch, full.revision)!;
  expect(delta.full).toBe(false);
  expect(delta.entries[0].last).toBe("one more thing");
  expect(delta.removed[0].session).toBe("b");
  expect(w.update(4n, delta.revision)!.full).toBe(true);
  w.store.put(second);
  w.store.replace([], [source("claude", "")]);
  expect(w.store.get("codex", "b")).not.toBeNull();
  expect(w.store.get("claude", "a")).toBeNull();
  w.stop();
});
test("a listing drops only the sessions of the accounts it read", () => {
  const store = new Store(),
    entry = (session: string, account: string): Entry => ({
      provider: "claude",
      account,
      session,
      title: "",
      first: "hi",
      last: "hi",
      cwd: "/w",
      branch: "",
      updated_at: 1,
      interrupted: false,
    });
  store.replace(
    [entry("a", ""), entry("w", "/accounts/work")],
    [source("claude", ""), source("claude", "/accounts/work")],
  );
  store.replace([entry("a", "")], [source("claude", "")]);
  expect(store.get("claude", "w")?.account).toBe("/accounts/work");
  store.replace([], [source("claude", "/accounts/work")]);
  expect(store.get("claude", "w")).toBeNull();
  expect(store.get("claude", "a")).not.toBeNull();
});
test("an account that shares the default's history lists each session once, as the default's", async () => {
  using isolated = isolatedHome();
  const { home } = isolated;
  const project = join(home, ".claude", "projects", "app");
  mkdirSync(project, { recursive: true });
  writeFileSync(
    join(project, "22222222-2222-4222-8222-222222222222.jsonl"),
    JSON.stringify({ type: "user", cwd: home, message: { role: "user", content: "hello" } }) + "\n",
  );
  const w = Worker.start();
  try {
    // As Omarchy's account folders link the default's.
    mkdirSync(join(home, "work"));
    symlinkSync(join(home, ".claude", "projects"), join(home, "work", "projects"));
    accounts.add("claude", "work", join(home, "work"));
    await w.refresh();
    await w.sync();
    expect(w.snapshot().entries.map(e => [e.session, e.account])).toEqual([
      ["22222222-2222-4222-8222-222222222222", ""],
    ]);
  } finally {
    await w.stop();
  }
});
test("a removed agent's sessions leave the list, and come back when it's added back or something saved runs in it", async () => {
  using isolated = isolatedHome();
  const { home } = isolated,
    session = "33333333-3333-4333-8333-333333333333";
  const project = join(home, ".claude", "projects", "app");
  mkdirSync(project, { recursive: true });
  writeFileSync(
    join(project, `${session}.jsonl`),
    JSON.stringify({ type: "user", cwd: home, message: { role: "user", content: "hello" } }) + "\n",
  );
  const removed = { agent_hidden: byProvider(p => p === "claude"), account_hidden: [], commands: [] },
    w = Worker.start(removed);
  try {
    await w.refresh();
    expect(w.snapshot().entries).toEqual([]);
    await w.follow({ ...removed, agent_hidden: byProvider(() => false) });
    expect(w.snapshot().entries.map(e => e.session)).toEqual([session]);
    await w.follow(removed);
    expect(w.snapshot().entries).toEqual([]);
    // A saved agent that runs in it keeps its sessions listed.
    mkdirSync(dirname(profiles.path()), { recursive: true });
    writeFileSync(
      profiles.path(),
      JSON.stringify([
        { id: "claude-fast", provider: "claude", account: "", name: "Claude fast", options: { flags: "", env: [] } },
      ]),
    );
    await w.sync();
    expect(w.snapshot().entries.map(e => e.session)).toEqual([session]);
    profiles.remove("claude-fast");
    await w.sync();
    expect(w.snapshot().entries).toEqual([]);
    // So does a saved command.
    await w.follow({ ...removed, commands: [{ provider: "claude", account: "" }] });
    expect(w.snapshot().entries.map(e => e.session)).toEqual([session]);
    await w.follow(removed);
    expect(w.snapshot().entries).toEqual([]);
  } finally {
    await w.stop();
  }
});
test("an account added later lists its sessions once it has any, and takes them when it goes", async () => {
  using isolated = isolatedHome();
  const { home } = isolated;
  mkdirSync(join(home, ".claude", "projects"), { recursive: true });
  const w = Worker.start();
  try {
    await w.refresh();
    mkdirSync(join(home, "work"));
    const work = accounts.add("claude", "work", join(home, "work"));
    await w.sync();
    // A new account has no projects folder to watch until its first session.
    const project = join(work.dir, "projects", "app");
    mkdirSync(project, { recursive: true });
    writeFileSync(
      join(project, "11111111-1111-4111-8111-111111111111.jsonl"),
      JSON.stringify({ type: "user", cwd: home, message: { role: "user", content: "hello" } }) + "\n",
    );
    await w.sync();
    expect(w.snapshot().entries.map(e => [e.session, e.account])).toEqual([
      ["11111111-1111-4111-8111-111111111111", work.dir],
    ]);
    await accounts.remove(work);
    await w.sync();
    expect(w.snapshot().entries).toEqual([]);
  } finally {
    await w.stop();
  }
});
test("sync picks up transcripts in a newly created project folder even if fs.watch misses them", async () => {
  using isolated = isolatedHome();
  const { home } = isolated,
    session = "44444444-4444-4444-8444-444444444444";
  mkdirSync(join(home, ".claude", "projects"), { recursive: true });
  const w = Worker.start();
  try {
    await w.refreshing;
    expect(w.snapshot().entries).toEqual([]);
    // Create a new project folder and transcript right after startup without relying on watch events.
    const project = join(home, ".claude", "projects", "fixture");
    mkdirSync(project, { recursive: true });
    writeFileSync(
      join(project, `${session}.jsonl`),
      JSON.stringify({ type: "user", cwd: home, message: { role: "user", content: "hello" } }) + "\n",
    );
    await w.sync();
    expect(w.snapshot().entries.map(e => e.session)).toEqual([session]);
  } finally {
    await w.stop();
  }
});
test("readChanged performs a full refresh when a watcher event omits the relative path", async () => {
  using isolated = isolatedHome();
  const { home } = isolated,
    session = "55555555-5555-4555-8555-555555555555";
  mkdirSync(join(home, ".claude", "projects"), { recursive: true });
  const w = Worker.start();
  try {
    await w.refreshing;
    const project = join(home, ".claude", "projects", "anon");
    mkdirSync(project, { recursive: true });
    writeFileSync(
      join(project, `${session}.jsonl`),
      JSON.stringify({ type: "user", cwd: home, message: { role: "user", content: "full refresh" } }) + "\n",
    );
    w.full_refresh = true;
    await w.readChanged();
    expect(w.snapshot().entries.map(e => e.session)).toEqual([session]);
  } finally {
    await w.stop();
  }
});
