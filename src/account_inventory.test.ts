import { afterEach, beforeEach, expect, test, spyOn } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  statSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as inventory from "./account_inventory";
import * as files from "./account_files";
import * as os from "./os";
import type { Options } from "./agent_options";
import * as formats from "./persist/state_formats";
import * as accounts from "./accounts";
import * as accountLock from "./account_lock";
import * as profiles from "./agent_profiles";
import * as accountService from "./account_service";
import * as signin from "./signin";
import * as accountCommand from "./account_command";
import * as launcherData from "./launcher_data";
import * as launchLabel from "./launch/label";
import { Writer } from "./text";
import { Row } from "./launch/row";
import { arrange, catalog, configure as configureLauncher } from "./launcher_config";
import { Menu, preview } from "./agent_launcher";
import { Worker as PreviewWorker } from "./launch/preview";
import { Quit } from "./subprocess";
import { Runtime, Launch } from "./runtime";
import { Workspace } from "./workspace";
import { scopedEnv } from "./fixtures/env";

let root: string, dir: string, env: Disposable;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "corgi-inventory-")));
  dir = join(root, "profile");
  mkdirSync(dir);
  env = scopedEnv({ CORGI_ENV_BASE: root, XDG_STATE_HOME: root, CODEX_HOME: join(root, "default") });
  accounts.reset();
});
afterEach(() => {
  env[Symbol.dispose]();
  accounts.reset();
  rmSync(root, { recursive: true, force: true });
});
const install = (launches?: object, folder = dir) =>
  inventory.refresh(
    JSON.stringify({
      accounts: { private: { provider: "codex", dir: folder, command: ["codex-private", "fixed argument"], launches } },
    }),
  );

test("invalid replacements and failed rereads keep the previous inventory", () => {
  install({});
  const original = readFileSync(inventory.path(), "utf8");
  for (const input of [
    "{",
    '{"accounts":[]}',
    ...[
      { launches: { deep: null } },
      { effort: "sometimes" },
      { model: "" },
      { launches: { default: { model: 4 } } },
    ].map(fields => JSON.stringify({ accounts: { private: { provider: "codex", dir, ...fields } } })),
    JSON.stringify({ accounts: { private: { provider: "codex", dir, command: "codex-private" } } }),
  ]) {
    expect(() => inventory.refresh(input)).toThrow();
    expect(readFileSync(inventory.path(), "utf8")).toBe(original);
  }
  expect(inventory.list()[0].name).toBe("private");
  for (const label of [undefined, null, "", "   "]) {
    const input = JSON.stringify({ accounts: { work: { provider: "codex", dir, launches: { deep: { label } } } } });
    expect(() => inventory.refresh(input)).toThrow("work.launches.deep.label");
    expect(readFileSync(inventory.path(), "utf8")).toBe(original);
  }
  writeFileSync(inventory.path(), "invalid");
  expect(() => inventory.refresh(null)).toThrow();
  expect(inventory.list()[0].name).toBe("private");
});
test("activation migrates both private registrations in place and retains local account settings", async () => {
  const claude = join(root, "corgi", "accounts", "claude", "1"),
    omitted = join(root, "omitted");
  mkdirSync(claude, { recursive: true });
  mkdirSync(omitted);
  writeFileSync(
    join(claude, ".claude.json"),
    JSON.stringify({ oauthAccount: { emailAddress: "me@example.com", accountUuid: "me", organizationUuid: "org" } }),
  );
  const stat = statSync(claude, { bigint: true }),
    created = `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
  const options: Options = { flags: "--verbose", env: [["LANG", "C"]] };
  const legacy = {
    accounts: [
      { provider: "claude", name: "private", dir: claude, managed: true, created },
      { provider: "codex", name: "private", dir, managed: false },
    ],
    defaults: { codex: "main" },
    forgotten: [omitted],
    removed: [{ provider: "claude", dir: omitted, name: "old" }],
    launch: [{ provider: "claude", account: claude, options }],
  };
  writeFileSync(accounts.path(), JSON.stringify(legacy));
  files.activate();
  expect(accounts.named("claude/private")).toMatchObject({ dir: claude, name: "private", managed: true });
  expect(accounts.named("codex/private")).toMatchObject({ dir, name: "private", managed: false });
  const doc = JSON.parse(readFileSync(accounts.path(), "utf8"));
  expect(doc.accounts).toEqual({
    "claude/private": { provider: "claude", dir: claude, label: "private", ...options },
    "codex/private": { provider: "codex", dir, label: "private" },
    "codex/default": { provider: "codex", dir: "", label: "main" },
  });
  expect(doc.format).toBe(formats.accounts.current);
  expect(doc.local.owners).toEqual([{ provider: "claude", dir: claude, created }]);
  expect(doc.local.launch).toBeUndefined();
  expect(doc.local.defaults).toBeUndefined();
  expect(existsSync(files.statePath())).toBe(false);
  files.prepareRollback();
  expect(JSON.parse(readFileSync(accounts.path(), "utf8"))).toEqual(legacy);
  files.activate();
  expect(accounts.launchOptions("claude", claude)).toEqual(options);
  expect(accounts.defaultName("codex")).toBe("main");
  expect(accounts.removed()).toContainEqual({ provider: "claude", dir: omitted, name: "old", managed: false });

  const next = { accounts: { "codex/private": { ...doc.accounts["codex/private"], command: ["codex-private"] } } };
  inventory.refresh(JSON.stringify(next));
  accounts.reset();
  expect(accounts.find("claude", claude)).toBeNull();
  expect(await accounts.remember("claude", claude)).toBe(false);
  expect(accounts.owns({ provider: "claude", dir: claude })).toBe(true);
  expect(accounts.defaultName("codex")).toBe("");
  expect(JSON.parse(readFileSync(accounts.path(), "utf8")).accounts).toEqual(next.accounts);
});
test("an unreadable legacy registration leaves a backup and the other accounts usable", () => {
  mkdirSync(join(root, "corgi"));
  const source = JSON.stringify({
    accounts: [null, { provider: "unknown", name: "old", dir }, { provider: "codex", name: "work", dir }],
  });
  writeFileSync(files.path(), source);
  files.activate();
  expect(accounts.named("work")?.dir).toBe(dir);
  expect(readFileSync(files.path() + ".unreadable-" + Bun.hash(source).toString(16), "utf8")).toBe(source);
  expect(JSON.parse(readFileSync(files.path(), "utf8")).accounts).toEqual({ work: { provider: "codex", dir } });
});
test("a replacement cannot claim a directory or import another machine's local records", async () => {
  const folder = join(root, "corgi/accounts/claude/1");
  mkdirSync(folder, { recursive: true });
  const stat = statSync(folder, { bigint: true });
  const created = `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
  const work = { provider: "claude", dir: folder };
  expect(() =>
    inventory.refresh(JSON.stringify({ accounts: { work: { ...work, managed: true, created } } })),
  ).toThrow();
  const replacement = { accounts: { work } };
  const imported = inventory.refresh(
    JSON.stringify({
      ...replacement,
      format: formats.accounts.current,
      local: { owners: [{ ...work, created }], readonly: "other", forgotten: [folder] },
    }),
  );
  expect(JSON.parse(imported!.contents)).toEqual(replacement);
  accounts.reset();
  expect(files.readonlyOwner()).toBeNull();
  const account = accounts.named("work")!;
  expect(account.managed).toBe(false);
  expect(await accounts.remove(account)).toBe(false);
  expect(existsSync(folder)).toBe(true);
  const next = inventory.refresh('{"accounts":{}}');
  expect(next?.contents).not.toContain(folder);
  expect(accounts.forgotten(folder)).toBe(true);
});
test("the split format folds preferences into the account once and finishes a pending write", () => {
  mkdirSync(join(root, "corgi"));
  const work = { provider: "codex", dir, model: "current", effort: null, launches: { quick: { label: "quick" } } };
  const legacy = {
    format: "28c68cc7785f",
    defaults: { claude: "Home" },
    launch: [
      {
        provider: "codex",
        account: dir,
        options: { flags: "--saved", env: [["KEY", "saved"]], model: "old", effort: "low" },
      },
    ],
    pending: { before: "", inventory: { accounts: { work } } },
    pinned_models: [{ provider: "codex", account: dir }],
    readonly: "exporter",
  };
  writeFileSync(files.statePath(), JSON.stringify(legacy));
  files.activate();
  expect(files.read(true).state.readonly).toBe("exporter");
  const saved = JSON.parse(readFileSync(files.path(), "utf8"));
  expect(saved.accounts.work).toEqual({ ...work, flags: "--saved", env: [["KEY", "saved"]] });
  expect(saved.local).toEqual({ pinned_models: legacy.pinned_models, readonly: "exporter", seen: { codex: [dir] } });
  expect(existsSync(files.statePath())).toBe(false);
  expect(accounts.defaultName("claude")).toBe("Home");
  expect(profiles.list()[0].options).toEqual({ flags: "--saved", env: [["KEY", "saved"]], model: "current" });
  // Simulate a crash after installing accounts.json but before unlinking the old file.
  writeFileSync(files.statePath(), JSON.stringify({ ...legacy, defaults: { claude: "stale" } }));
  accounts.reset();
  expect(accounts.defaultName("claude")).toBe("Home");
  expect(existsSync(files.statePath())).toBe(false);
});
test("split rollback imports only the absolute directory and label the older build uses", () => {
  const preset = profiles.save({
    provider: "codex",
    account: "",
    name: "Codex",
    options: { flags: "--named", env: [] },
    yolo: false,
  });
  files.prepareRollback(["28c68cc7785f"]);
  const split = JSON.parse(readFileSync(files.path(), "utf8"));
  const projected = split.accounts["codex/default"];
  expect(projected.dir).toBe(process.env.CODEX_HOME);
  expect(projected.label).not.toBe("Codex");
  expect(inventory.decode(split)).toHaveLength(1);
  accounts.reset();
  expect(files.read(true).rows).toHaveLength(1);
  expect(JSON.parse(readFileSync(files.path(), "utf8"))).toEqual(split);
  expect(() => accounts.configure("codex", "", "", { flags: "--changed", env: [] })).toThrow("UpdateInProgress");
  expect(JSON.parse(readFileSync(files.path(), "utf8"))).toEqual(split);
  expect(existsSync(files.statePath())).toBe(true);
  projected.flags = "--changed";
  writeFileSync(files.path(), JSON.stringify(split));
  files.activate();
  expect(existsSync(files.statePath())).toBe(false);
  using moved = scopedEnv({ CODEX_HOME: join(root, "elsewhere") });
  accounts.reset();
  expect(accounts.launchOptions("codex", projected.dir).flags).toBe("--changed");
  expect(profiles.find(preset.id)?.account).toBe(projected.dir);
  expect(existsSync(join(root, "corgi/accounts.before-split-rollback.json"))).toBe(false);
});
test("refresh can replace a damaged split inventory while retaining local records", () => {
  mkdirSync(join(root, "corgi"));
  writeFileSync(files.path(), JSON.stringify({ accounts: { bad: { provider: "codex", dir, effort: "bad" } } }));
  writeFileSync(files.statePath(), JSON.stringify({ format: "28c68cc7785f", forgotten: [dir] }));
  expect(() => files.read(true)).toThrow();
  inventory.refresh('{"accounts":{}}');
  expect(accounts.forgotten(dir)).toBe(true);
  expect(existsSync(files.statePath())).toBe(false);
});
test("stale snapshots cannot influence a fresh import of an older inventory", () => {
  mkdirSync(join(root, "corgi"));
  const backup = join(root, "corgi/accounts.before-rollback.json");
  const split = join(root, "corgi/accounts.before-split-rollback.json");
  writeFileSync(
    backup,
    JSON.stringify({
      format: formats.accounts.current,
      sockets: ["old"],
      accounts: { work: { provider: "codex", dir, yolo: true, command: ["stale"] } },
      local: { readonly: "stale" },
      profiles: [],
    }),
  );
  writeFileSync(split, "{");
  writeFileSync(
    files.path(),
    JSON.stringify({
      accounts: [{ provider: "codex", dir, name: "work" }],
      removed: [
        {
          provider: "claude",
          dir,
          name: "gone",
          inventory: "stale",
          definition: { provider: "claude", dir, yolo: true },
        },
      ],
    }),
  );
  files.activate();
  expect(files.read(true).inventory.accounts).toEqual({ work: { provider: "codex", dir } });
  expect(files.read().state.readonly).toBeUndefined();
  expect(files.read().state.removed).toEqual([{ provider: "claude", dir, name: "gone" }]);
  expect(existsSync(backup)).toBe(false);
  expect(existsSync(split)).toBe(false);
});
test("a provider home pointing at a named folder keeps that folder's settings distinct on first upgrade and later reads", () => {
  mkdirSync(join(root, "corgi"));
  const defaults: Options = { flags: "--personal", env: [["MODE", "personal"]] },
    work: Options = { flags: "--work", env: [["MODE", "work"]] };
  writeFileSync(
    files.path(),
    JSON.stringify({
      accounts: [
        { provider: "codex", dir, name: "work" },
        { provider: "claude", dir, name: "other" },
      ],
      defaults: { codex: "personal" },
      launch: [
        { provider: "codex", account: "", options: defaults },
        { provider: "codex", account: dir, options: work },
      ],
    }),
  );
  writeFileSync(
    profiles.path(),
    JSON.stringify([
      { provider: "codex", account: "", id: "personal-1", name: "clone", options: defaults, yolo: false },
      { provider: "codex", account: dir, id: "work-1", name: "clone", options: work, yolo: false },
    ]),
  );
  {
    using moved = scopedEnv({ CODEX_HOME: dir });
    accounts.reset();
    files.activate();
    expect(accounts.launchOptions("codex", "")).toEqual(work);
    expect(accounts.defaultName("codex")).toBe("work");
    accounts.reset();
    expect(accounts.find("claude", dir)?.name).toBe("other");
    accounts.configure("codex", "", "renamed", { ...work, flags: "--edited" });
    const cancel = files.prepareRollback(["28c68cc7785f"])!;
    expect(files.read(true).rows.find(a => a.provider === "codex")?.name).toBe("renamed");
    cancel();
  }
  accounts.reset();
  expect(profiles.find("personal-1")?.account).toBe("");
  expect(profiles.find("work-1")?.account).toBe(dir);
  expect(accounts.defaultName("codex")).toBe("personal");
  expect(accounts.launchOptions("codex", "")).toEqual(defaults);
  expect(accounts.find("codex", dir)?.name).toBe("renamed");
  expect(accounts.launchOptions("codex", dir)).toEqual({ ...work, flags: "--edited" });
});
test.each([false, undefined])("an older shared directory toggle cannot grant YOLO to a second provider (%s)", yolo => {
  const doc: inventory.Document = {
    accounts: {
      client: { provider: "claude", dir, ...(yolo === undefined ? {} : { yolo }) },
      worker: { provider: "codex", dir, yolo: true },
    },
  };
  inventory.refresh(JSON.stringify(doc));
  using r = new Runtime();
  const target = { agent_yolo: r.agent_yolo, account_yolo: [dir] };
  files.projectYolo(target);
  expect(target.account_yolo).toEqual([]);
  expect(files.prepareRollback()).not.toBeNull();
  files.activate();
  expect(files.read(true).inventory.accounts).toEqual({
    client: { provider: "claude", dir },
    worker: { provider: "codex", dir },
  });
});
test.each([false, true])(
  "a forgotten account exports its effective YOLO setting over a stale session toggle (%s)",
  async enabled => {
    inventory.refresh(
      JSON.stringify({
        accounts: { work: { provider: "codex", dir, yolo: !enabled, launches: { default: { yolo: enabled } } } },
      }),
    );
    await accounts.remove(accounts.find("codex", dir)!);
    using r = new Runtime();
    r.account_yolo = enabled ? [] : [dir];
    files.projectYolo(r);
    expect(r.account_yolo).toEqual(enabled ? [dir] : []);
    files.prepareRollback();
    files.activate();
    accounts.restore("codex", dir);
    expect(r.yolo("codex", dir)).toBe(enabled);
  },
);
test("a forgotten account cannot enable YOLO for another provider in the same folder", async () => {
  inventory.refresh(
    JSON.stringify({
      accounts: { work: { provider: "codex", dir, yolo: true }, other: { provider: "claude", dir, yolo: false } },
    }),
  );
  await accounts.remove(accounts.find("codex", dir)!);
  using r = new Runtime();
  r.account_yolo = [dir];
  files.projectYolo(r);
  expect(r.account_yolo).toEqual([]);
});
test.each([false, true])("a reimported account stays forgotten on rollback, even after moving (%s)", async moved => {
  install();
  await accounts.remove(accounts.find("codex", dir)!);
  const folder = moved ? join(root, "moved") : dir;
  if (moved) mkdirSync(folder);
  inventory.refresh(
    JSON.stringify({
      accounts: { private: { provider: "codex", dir: folder, label: "Renamed", flags: "--new", yolo: false } },
    }),
  );
  expect(accounts.find("codex", folder)).toBeNull();
  files.prepareRollback();
  const old = JSON.parse(readFileSync(files.path(), "utf8"));
  expect(old.accounts).toEqual([]);
  expect(old.forgotten).toContain(folder);
  expect(old.removed).toContainEqual({ provider: "codex", dir: folder, name: "Renamed" });
  files.activate();
  expect(accounts.find("codex", folder)).toBeNull();
  expect(accounts.restore("codex", folder).name).toBe("Renamed");
  expect(accounts.launchOptions("codex", folder).flags).toBe("--new");
});
test("only a failed downgrade can recover the previous inventory", () => {
  install({ deep: { label: "Deep" } });
  const original = readFileSync(files.path(), "utf8");
  const cancel = files.prepareRollback()!;
  expect(existsSync(join(root, "corgi/accounts.before-rollback.json"))).toBe(false);
  expect(existsSync(profiles.path())).toBe(true);
  cancel();
  expect(readFileSync(files.path(), "utf8")).toBe(original);
  expect(existsSync(profiles.path())).toBe(false);
});
test("an interrupted downgrade undoes a partial preset export", () => {
  install({ deep: { label: "Deep" } });
  const original = readFileSync(files.path(), "utf8");
  const write = os.atomicWrite;
  const spy = spyOn(os, "atomicWrite").mockImplementation((file, ...args) => {
    if (file === files.path()) throw Error("interrupted");
    return write(file, ...args);
  });
  try {
    expect(() => files.prepareRollback()).toThrow("interrupted");
  } finally {
    spy.mockRestore();
  }
  expect(readFileSync(files.path(), "utf8")).toBe(original);
  expect(existsSync(profiles.path())).toBe(false);
});
test("restoring a forgotten account on the older release uses its launch options and session toggle", async () => {
  install();
  const options: Options = { model: "example", effort: "high", flags: "--work", env: [["MODE", "work"]] };
  accounts.configure("codex", dir, "work", options, true);
  const a = accounts.find("codex", dir)!;
  expect(await accounts.remove(a)).toBe(false);
  files.prepareRollback();
  const legacy = JSON.parse(readFileSync(files.path(), "utf8"));
  expect(legacy.removed).toEqual([{ provider: "codex", dir, name: "work" }]);
  expect(legacy.launch).toEqual([{ provider: "codex", account: dir, options }]);
  expect(existsSync(join(root, "corgi/accounts.before-rollback.json"))).toBe(false);
  writeFileSync(files.path(), JSON.stringify({ ...legacy, accounts: [a], forgotten: [], removed: [] }));
  files.activate();
  using r = new Runtime();
  expect(r.yolo("codex", dir)).toBe(false);
  expect(accounts.launchOptions("codex", dir)).toEqual(options);
  expect(inventory.find("codex", dir)?.command).toBeUndefined();
  expect(existsSync(dir)).toBe(true);
});
test("an account forgotten throughout a round trip can be restored from the older options alone", async () => {
  install();
  accounts.configure("codex", dir, "work", { flags: "--work", env: [] }, true);
  await accounts.remove(accounts.find("codex", dir)!);
  files.prepareRollback();
  files.activate();
  accounts.restore("codex", dir);
  expect(accounts.launchOptions("codex", dir).flags).toBe("--work");
  expect(inventory.find("codex", dir)?.options.yolo).toBeUndefined();
});
test("an explicit offline import after rollback replaces the old file", () => {
  const replace = (yolo: boolean) =>
    inventory.refresh(JSON.stringify({ accounts: { work: { provider: "claude", dir, yolo } } }));
  replace(true);
  using old = new Runtime();
  files.projectYolo(old);
  expect(old.account_yolo).toEqual([dir]);
  files.prepareRollback();
  replace(false);
  files.activate();
  expect(old.yolo("claude", dir)).toBe(false);
});
test("edits on both sides of rollback preserve the current account and independent presets", () => {
  install({ fast: { label: "**Fast**" }, default: { effort: "low" } });
  const candidate: Options = { flags: "--new", env: [["MODE", "new"]], model: "new", effort: "high" };
  accounts.configure("codex", dir, "private", candidate, true);
  const [preset] = profiles.list();
  expect(preset.options).toEqual({ flags: "--new", env: [["MODE", "new"]], model: "new" });
  expect(files.prepareRollback()).not.toBeNull();
  const legacy = JSON.parse(readFileSync(files.path(), "utf8"));
  expect(legacy.launch).toEqual([{ provider: "codex", account: dir, options: candidate }]);
  legacy.launch[0].options = { flags: "--edited", env: [] };
  writeFileSync(files.path(), JSON.stringify(legacy));
  files.activate();
  accounts.reset();
  expect(accounts.launchOptions("codex", dir)).toEqual({ flags: "--edited", env: [] });
  expect(profiles.list()).toEqual([{ ...preset, name: "Fast" }]);
  const def = files.read().inventory.accounts.private;
  expect(def.command).toBeUndefined();
  expect(def.yolo).toBeUndefined();
  expect(existsSync(profiles.path())).toBe(false);
  expect(existsSync(files.statePath())).toBe(false);
});
test("account edits wait for activation and leave the older release's files alone", () => {
  install({ deep: { label: "deep", model: "first" } });
  accounts.renameDefault("claude", "original");
  files.prepareRollback();
  const legacy = JSON.parse(readFileSync(accounts.path(), "utf8"));
  legacy.accounts.push({ provider: "claude", name: "other", dir: join(root, "other"), managed: false });
  legacy.defaults.claude = "edited";
  writeFileSync(accounts.path(), JSON.stringify(legacy));
  expect(accounts.defaultName("claude")).toBe("edited");
  const presets = readFileSync(profiles.path(), "utf8");
  expect(() => accounts.renameDefault("codex", "newer")).toThrow("UpdateInProgress");
  expect(readFileSync(accounts.path(), "utf8")).toBe(JSON.stringify(legacy));
  expect(readFileSync(profiles.path(), "utf8")).toBe(presets);
  files.activate();
  accounts.renameDefault("codex", "newer");
  const doc = JSON.parse(readFileSync(accounts.path(), "utf8"));
  expect(doc.accounts.private.launches.deep).toMatchObject({ label: "deep", model: "first" });
  expect(doc.accounts.private.command).toBeUndefined();
  expect(doc.accounts.other).toMatchObject({ provider: "claude", dir: join(root, "other") });
  expect(accounts.defaultName("claude")).toBe("edited");
  expect(accounts.defaultName("codex")).toBe("newer");
});
test("a pending migration blocks removal before sign-out or deletion", async () => {
  const owned = await accounts.adopt(accounts.stage("claude"), "work");
  files.prepareRollback();
  using r = new Runtime();
  const signout = spyOn(signin, "signOut").mockResolvedValue();
  try {
    await expect(accountService.remove(r, "claude", owned.dir)).rejects.toThrow("UpdateInProgress");
    expect(signout).not.toHaveBeenCalled();
    expect(existsSync(owned.dir)).toBe(true);
    expect(accounts.named("work")).toEqual(owned);
  } finally {
    signout.mockRestore();
  }
});
test.each(["Personal", null, "Research"])("a default account keeps a rollback-era rename or reset (%s)", newName => {
  const home = process.env.CODEX_HOME!;
  accounts.renameDefault("codex", "local");
  inventory.refresh(
    JSON.stringify({
      accounts: {
        "codex/default": {
          provider: "codex",
          dir: home,
          label: "**Research**",
          launches: { Personal: { label: "Personal", model: "pinned" } },
        },
      },
    }),
  );
  const id = profiles.list()[0].id;
  expect(files.prepareRollback()).not.toBeNull();
  const legacy = JSON.parse(readFileSync(accounts.path(), "utf8"));
  expect(legacy.defaults.codex).toBe("Research");
  if (newName === null) delete legacy.defaults.codex;
  else legacy.defaults.codex = newName;
  writeFileSync(accounts.path(), JSON.stringify(legacy));
  files.activate();
  const def = JSON.parse(readFileSync(accounts.path(), "utf8")).accounts["codex/default"];
  expect(accounts.defaultName("codex")).toBe(newName ?? "");
  expect(def.label).toBe(newName ?? undefined);
  expect(profiles.find(id)?.options.model).toBe("pinned");
  inventory.refresh('{"accounts":{}}');
  expect(accounts.defaultName("codex")).toBe("");
});
test.each([{}, { model: "fast" }, null])(
  "an older release can rename an account to a launch name (default %s)",
  primary => {
    install({ default: primary, deep: { label: "deep", model: "opus" }, "deep-2": { label: "deep-2" } });
    const before = inventory.list()[0];
    files.prepareRollback();
    const legacy = JSON.parse(readFileSync(accounts.path(), "utf8"));
    legacy.accounts[0].name = "deep";
    legacy.accounts.push({ provider: "claude", name: "other", dir: join(root, "other"), managed: false });
    writeFileSync(accounts.path(), JSON.stringify(legacy));
    files.activate();
    accounts.reset();
    expect(inventory.list().map(a => a.name)).toEqual(["deep", "other"]);
    const restored = inventory.find("codex", dir)!;
    expect(restored.key).toBe("deep");
    expect(restored.command).toBeUndefined();
    expect(restored.launches!.map(l => [l.name, l.primary, l.options.model])).toEqual([
      ["deep", true, primary && "model" in primary ? primary.model : undefined],
      ["deep-2", false, "opus"],
      ["deep-2-2", false, primary && "model" in primary ? null : undefined],
    ]);
    expect(profiles.list().map(p => p.id)).toEqual(before.launches!.filter(l => !l.primary).map(l => l.id));
  },
);
test("an observed provider without guided sign-in keeps its saved history directory through migration", () => {
  mkdirSync(join(root, "corgi"));
  writeFileSync(
    accounts.path(),
    JSON.stringify({ accounts: [{ provider: "antigravity", dir, name: "work", managed: false }] }),
  );
  inventory.refresh(null);
  expect(JSON.parse(readFileSync(accounts.path(), "utf8"))).toMatchObject({
    accounts: { work: { provider: "antigravity", dir } },
  });
});
test("an explicit replacement can repair a malformed file", () => {
  accounts.renameDefault("codex", "work");
  for (const broken of ["{", '{"accounts":{"old":false}}', "null"]) {
    writeFileSync(accounts.path(), broken);
    expect(() => inventory.refresh(null)).toThrow();
    inventory.refresh('{"accounts":{}}');
    expect(JSON.parse(readFileSync(accounts.path(), "utf8")).accounts).toEqual({});
    expect(accounts.defaultName("codex")).toBe("");
  }
});
test.each([false, true])("an interrupted migration recovers and respects a newer public file (%s)", replaced => {
  mkdirSync(join(root, "corgi"));
  writeFileSync(
    accounts.path(),
    JSON.stringify({
      accounts: [{ provider: "codex", dir, name: "private", managed: false }],
      defaults: { codex: "work" },
    }),
  );
  const write = os.atomicWrite;
  const fail = spyOn(os, "atomicWrite").mockImplementation((path, ...args) => {
    if (path === accounts.path()) throw Error("interrupted");
    return write(path, ...args);
  });
  try {
    expect(() => inventory.refresh(null)).toThrow("interrupted");
  } finally {
    fail.mockRestore();
  }
  if (replaced) {
    const replacement = join(root, "replacement");
    writeFileSync(replacement, '{"accounts":{}}');
    renameSync(replacement, accounts.path());
  }
  accounts.reset();
  inventory.refresh(null);
  expect(inventory.list().map(a => a.name)).toEqual(replaced ? [] : ["private", "work"]);
  expect(JSON.parse(readFileSync(accounts.path(), "utf8")).accounts).toEqual(
    replaced
      ? {}
      : { private: { provider: "codex", dir }, "codex/default": { provider: "codex", dir: "", label: "work" } },
  );
  expect(accounts.defaultName("codex")).toBe(replaced ? "" : "work");
  expect(existsSync(files.statePath())).toBe(false);
});
test("renaming a label keeps a wrapper and its launch IDs, including the default", () => {
  install({ default: { model: "quick" }, deep: { label: "deep" } });
  const before = inventory.list()[0].launches!.map(l => l.id);
  accounts.rename(accounts.find("codex", dir)!, "home");
  const after = inventory.list()[0];
  expect(after.key).toBe("private");
  expect(after.launches!.map(l => l.id).sort()).toEqual(before.sort());
  expect(after.command).toEqual(["codex-private", "fixed argument"]);
  expect(Launch.in("codex", dir).agent?.model).toBe("quick");
});
test("Markdown styles the account row and its default launch while names and launch IDs stay plain", async () => {
  using r = new Runtime();
  const replace = (label: string) =>
    inventory.refresh(
      JSON.stringify({
        accounts: {
          "codex/work": {
            provider: "codex",
            dir,
            label,
            launches: {
              default: { model: "fast" },
              "Codex Astra": { label: "Astra **Deep**" },
              "**literal**": { label: "literal key" },
            },
          },
        },
      }),
    );
  replace("private");
  const original = inventory.list()[0].launches!;
  replace("**pri**_vate_");
  expect(accounts.named("codex/private")?.dir).toBe(dir);
  expect(inventory.list()[0].launches).toEqual(original);
  expect(Launch.in("codex", dir).agent?.model).toBe("fast");
  const data = launcherData.read(JSON.parse(JSON.stringify(await accountService.data(r)))),
    base = Row.of("codex", dir);
  const deep = profiles.list()[0];
  const presetRow = Row.ofProfile(deep.id);
  expect(data.labels![presetRow]).toEqual({
    text: "Astra Deep",
    runs: [
      { text: "Astra ", marks: [] },
      { text: "Deep", marks: ["strong"] },
    ],
  });
  expect(catalog(r).find(a => a.row === presetRow)).toMatchObject({
    label: "Astra Deep",
    name: "Astra Deep",
    names: expect.arrayContaining(["codex/private/Astra Deep", "Astra Deep", "Codex Astra"]),
  });
  const picker = new Menu({ profiles: [deep], data });
  expect(picker.label(presetRow)).toBe("Astra Deep");
  expect(catalog(r).find(a => a.names.includes("**literal**"))?.label).toBe("literal key");
  const out = new Writer();
  launchLabel.write(out, "private", data.labels![base], 6, "\x1b[0m");
  expect(out.s).toBe("\x1b[1mpri\x1b[0m\x1b[3mva\x1b[0m…");
  const cancel = files.prepareRollback()!;
  expect(JSON.parse(readFileSync(files.path(), "utf8")).accounts[0].name).toBe("private");
  cancel();
  expect(JSON.parse(readFileSync(files.path(), "utf8")).accounts["codex/work"].label).toBe("**pri**_vate_");
  expect(inventory.list()[0].launches).toEqual(original);
  await accountService.remove(r, "codex", dir);
  const other = join(root, "other");
  mkdirSync(other);
  accounts.add("codex", "private", other);
  expect(accountService.restore(r, "codex", dir).name).toBe("private-2");
  expect(inventory.find("codex", dir)?.markdown).toBe("**pri**_vate_-2");
});
test.each([
  ["work", "**fast**", "fast"],
  ["work", "**work**", "work"],
  ["_work_", "**work**", "work"],
  [undefined, "**fast**", "fast"],
] as const)("launch row with account label %s and launch label %s displays %s", async (parent, child, expected) => {
  using r = new Runtime();
  inventory.refresh(
    JSON.stringify({
      accounts: {
        work: {
          provider: "claude",
          dir,
          label: parent,
          launches: { quick: { model: "sonnet", label: child, effort: "low" } },
        },
      },
    }),
  );
  const agents = catalog(r),
    saved = profiles.fromCatalog(agents);
  const row = Row.ofProfile(saved[0].id);
  const preset = agents.find(a => a.row === row)!;
  expect(preset.label).toBe(expected);
  expect(preset.names).toContain("quick");
  const data = launcherData.read(await accountService.data(r));
  const picker = new Menu({ profiles: saved, data });
  expect(picker.label(row)).toBe(expected);
  expect(data.labels?.[row]).toEqual({ text: expected, runs: [{ text: expected, marks: ["strong"] }] });
});
test("inventory keys and names from older releases keep literal punctuation", () => {
  const legacy = {
    accounts: [
      { provider: "codex", dir, name: "**work**", managed: false },
      { provider: "claude", dir, name: "**work**", managed: false },
    ],
  };
  mkdirSync(join(root, "corgi"));
  writeFileSync(files.path(), JSON.stringify(legacy));
  expect(inventory.list().map(a => a.name)).toEqual(["**work**", "**work**"]);
  files.activate();
  files.prepareRollback();
  expect(JSON.parse(readFileSync(files.path(), "utf8")).accounts).toEqual(legacy.accounts);
  files.activate();
  expect(inventory.parse(JSON.stringify({ accounts: { "**key**": { provider: "codex", dir } } }))[0].name).toBe(
    "**key**",
  );
  expect(() =>
    inventory.parse(JSON.stringify({ accounts: { key: { provider: "codex", dir, label: "**default**" } } })),
  ).toThrow();
});
test("inline code, links and strikethrough contribute their visible text to the CLI name", () => {
  const label = "`v2` [team](https://example.com) ~~old~~";
  const [a] = inventory.parse(JSON.stringify({ accounts: { setup: { provider: "codex", dir, label } } }));
  expect(a.name).toBe("v2 team old");
  const row = Row.of("codex", dir),
    data = launcherData.read({ labels: { [row]: label } });
  expect(data.labels![row].runs.filter(r => r.marks.length).map(r => [r.text, ...r.marks])).toEqual([
    ["v2", "codespan"],
    ["team", "link"],
    ["old", "del"],
  ]);
});
test.each(["private", "profile-id"])(
  "restoring inventory key %s keeps its launches when another account takes its name",
  async key => {
    using r = new Runtime();
    const other = join(root, "other"),
      command = ["wrapper", "fixed arg"];
    mkdirSync(other);
    inventory.refresh(
      JSON.stringify({
        accounts: {
          [key]: {
            provider: "codex",
            dir,
            label: "private",
            command,
            launches: { default: { model: "fast" }, deep: { label: "deep", model: "thorough" } },
          },
        },
      }),
    );
    const original = inventory.find("codex", dir)!.launches!,
      ws = new Workspace(1, root),
      primary = Row.of("codex", dir),
      deep = Row.ofProfile(original[1].id);
    r.workspaces.items.push(ws);
    ws.launcher_hidden = [deep];
    ws.launcher_order = [deep, primary];
    await accountService.remove(r, "codex", dir);
    accounts.add("codex", "private", other);
    accounts.reset();
    expect(accountService.restore(r, "codex", dir).name).toBe("private-2");
    expect(Launch.in("codex", dir).agent?.model).toBe("fast");
    const restored = inventory.find("codex", dir)!;
    expect(restored).toMatchObject({ key, name: "private-2", command });
    expect(restored.launches).toEqual([{ ...original[0], name: "private-2" }, original[1]]);
    expect(accounts.named("codex/private")?.dir).toBe(other);
    const rows = arrange(r, ws.id).slice(0, 2);
    expect(rows).toEqual([deep, primary]);
    expect(rows.filter(row => !ws.launcher_hidden.includes(row))).toEqual([primary]);
  },
);
test("a republished account keeps its latest command and its named alternatives on restore", async () => {
  install({ default: { model: "old" } });
  await accounts.remove(accounts.find("codex", dir)!);
  const other = join(root, "other");
  mkdirSync(other);
  accounts.add("codex", "private", other);
  const added = JSON.parse(readFileSync(accounts.path(), "utf8")).accounts;
  inventory.refresh(
    JSON.stringify({
      accounts: {
        ...added,
        private: {
          provider: "codex",
          dir,
          command: ["updated"],
          launches: { default: { model: "new" }, "private-2": { label: "private-2", model: "alternate" } },
        },
      },
    }),
  );
  const before = inventory.find("codex", dir)!.launches!;
  expect(accounts.restore("codex", dir).name).toBe("private-3");
  const restored = inventory.find("codex", dir)!;
  expect(restored.command).toEqual(["updated"]);
  expect(restored.launches).toEqual([{ ...before[0], name: "private-3" }, before[1]]);
  expect(Launch.in("codex", dir).agent?.model).toBe("new");
});
test("a saved account launch resolves its current wrapper and falls back to the provider when removed", () => {
  install();
  const saved = JSON.parse(JSON.stringify(Launch.in("codex", dir)));
  expect(saved.agent).toEqual({ provider: "codex", yolo: false, env: [["CODEX_HOME", dir]] });
  const launch = Launch.from(saved);
  expect(launch.typed(["resume", "s1"])).toContain("codex-private 'fixed argument'");
  inventory.refresh(
    JSON.stringify({ accounts: { private: { provider: "codex", dir, command: ["fixed-wrapper", "v2"] } } }),
  );
  expect(launch.typed(["resume", "s1"])).toBe("fixed-wrapper v2 resume s1");
  inventory.refresh('{"accounts":{}}');
  expect(launch.typed(["resume", "s1"])).toBe("codex resume s1");
  expect(launch.run("corgi", ["resume", "s1"]).command).toBe("'corgi' agent codex resume s1");
});
test("an account can have an implicit launch, a named default, alternatives only, or no picker rows", async () => {
  using r = new Runtime();
  const visible = () =>
    catalog(r)
      .filter(a => a.account === dir && a.launcher)
      .map(a => a.label);
  install();
  expect(visible()).toEqual(["private"]);
  install({ default: { model: "sol" }, deep: { label: "deep", model: "astra" } });
  expect(visible()).toEqual(["private", "deep"]);
  const first = profiles.list();
  install({ default: { model: "changed" }, deep: { label: "deep", model: "astra" } });
  expect(profiles.list().map(p => p.id)).toEqual(first.map(p => p.id));
  expect(Launch.in("codex", dir).agent?.model).toBe("changed");
  install({ deep: { label: "deep", model: "astra" } });
  expect(visible()).toEqual(["private", "deep"]);
  expect(profiles.list().map(p => p.id)).toEqual(first.map(p => p.id));
  install({ deep: { label: "deep", model: "astra" }, default: null });
  expect(visible()).toEqual(["deep"]);
  const row = Row.ofProfile(first[0].id),
    base = Row.of("codex", dir);
  const menu = new Menu({
    profiles: profiles.list(),
    data: launcherData.read(await accountService.data(r)),
    preview: preview({ accounts: [{ provider: "codex", account: dir, name: "private" }] }),
  });
  expect(menu.shown(row)).toBe(true);
  expect(menu.shown(base)).toBe(false);
  expect(menu.canToggleYolo(row)).toBe(true);
  expect(menu.cells(row)[1]).toBe("·");
  expect(menu.canToggleYolo(base)).toBe(true);
  menu.workspace_hidden = [base];
  expect(menu.shown(row)).toBe(false);
  menu.workspace_hidden = [];
  expect(menu.shown(row)).toBe(true);
  install({});
  expect(visible()).toEqual(["private"]);
  install({ default: null });
  expect(visible()).toEqual([]);
  expect(accounts.find("codex", dir)?.name).toBe("private");
});
test("named launches inherit only the current account settings, even with the default row hidden", () => {
  install();
  const local: Options = { flags: "--verbose", env: [["LANG", "C"]], model: "local", effort: "low" };
  accounts.configure("codex", dir, "private", local);
  const publish = (primary: object | null) =>
    inventory.refresh(
      JSON.stringify({
        accounts: {
          private: {
            provider: "codex",
            dir,
            command: ["wrapper"],
            model: "shared",
            effort: "high",
            launches: {
              default: primary,
              quick: { label: "quick", effort: "low" },
              deep: { label: "deep", model: "other" },
            },
          },
        },
      }),
    );
  const empty = { flags: "", env: [] };
  publish({ model: "primary" });
  expect(profiles.list().map(p => [p.name, p.options])).toEqual([
    ["quick", { ...empty, model: "shared", effort: "low" }],
    ["deep", { ...empty, model: "other", effort: "high" }],
  ]);
  expect(accounts.launchOptions("codex", dir).model).toBe("primary");
  publish(null);
  expect(profiles.list().map(p => p.name)).toEqual(["quick", "deep"]);
  const base = accounts.launchOptions("codex", dir);
  expect(base).toEqual({ ...empty, model: "shared", effort: "high" });
  expect(Launch.in("codex", dir).typed([])).toContain("wrapper");
  accounts.configure("codex", dir, "private", { ...base, model: "changed", flags: "--quiet" });
  expect(accounts.launchOptions("codex", dir)).toEqual({ ...base, model: "changed", flags: "--quiet" });
  expect(profiles.list()[0].options.model).toBe("changed");
  install();
  expect(accounts.launchOptions("codex", dir)).toEqual(empty);
});
test("forgetting a directory wins over discovery and a later inventory move until restored", async () => {
  const omarchy = join(root, "omarchy", "agents", "accounts");
  mkdirSync(omarchy, { recursive: true });
  writeFileSync(join(omarchy, "codex.json"), JSON.stringify({ accounts: [{ home: dir, label: "Omarchy" }] }));
  install({ deep: { label: "deep" } });
  expect(accounts.known().filter(a => a.provider === "codex")).toHaveLength(1);
  await accounts.remove(accounts.find("codex", dir)!);
  expect(profiles.list()).toHaveLength(0);
  const moved = join(root, "moved");
  mkdirSync(moved);
  install({ deep: { label: "deep" } }, moved);
  expect(accounts.find("codex", moved)).toBeNull();
  expect(accounts.find("codex", dir)).toBeNull();
  expect(accounts.restore("codex", moved).dir).toBe(moved);
  expect(profiles.list()[0].account).toBe(moved);
  inventory.refresh('{"accounts":{}}');
  expect(accounts.find("codex", moved)).toBeNull();
});

test("Codex reports the model through the inventory wrapper in the account environment", async () => {
  const file = join(root, "model-server.ts");
  writeFileSync(
    file,
    `import {createInterface} from "node:readline";
if (process.argv[2] !== "fixed" || process.argv[3] !== "app-server" || process.env.CODEX_HOME !== ${JSON.stringify(dir)}) process.exit(1);
for await(const line of createInterface({input:process.stdin})) {
  const {id,method}=JSON.parse(line);
  if(id!==undefined) console.log(JSON.stringify({id,result:method==="config/read"?{config:{model:"wrapper-choice"}}:{}}));
}`,
  );
  inventory.refresh(
    JSON.stringify({
      accounts: {
        private: { provider: "codex", dir, command: [process.execPath, file, "fixed"], launches: {} },
      },
    }),
  );
  const worker = new PreviewWorker();
  try {
    const launcher = await worker.launcher("codex", dir);
    expect(await launcher?.model(root, Quit.init())).toMatchObject({ model: "wrapper-choice" });
    expect(Launch.in("codex", dir).agent?.model).toBeUndefined();
  } finally {
    await worker.stop();
  }
});

test("observing a newer model version upgrades matching inventory models for that account only", () => {
  const other = join(root, "claude-other");
  mkdirSync(other);
  inventory.refresh(
    JSON.stringify({
      accounts: {
        "claude/work": {
          provider: "claude",
          dir,
          model: "claude-opus-4-5",
          launches: {
            default: { model: "claude-opus-4-6" },
            fast: { label: "fast", model: "claude-sonnet-4-5-20250929", effort: "low" },
            floating: { label: "floating", model: "opus" },
          },
        },
        "claude/other": {
          provider: "claude",
          dir: other,
          model: "claude-opus-4-5",
        },
      },
    }),
  );

  // Observing newer models for `work` upgrades its account model and matching launches,
  // leaves floating aliases alone, and does not touch `other`.
  expect(
    inventory.observeModels("claude", dir, [
      { id: "claude-opus-4-7", name: "Claude Opus 4.7" },
      { id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" },
    ]),
  ).toBe(true);
  // Repeating the same observation is a no-op.
  expect(
    inventory.observeModels("claude", dir, [
      { id: "claude-opus-4-7", name: "Claude Opus 4.7" },
      { id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" },
    ]),
  ).toBe(false);

  const saved = JSON.parse(readFileSync(inventory.path(), "utf8"));
  expect(saved.accounts["claude/work"].model).toBe("claude-opus-4-7");
  expect(saved.accounts["claude/work"].launches.default.model).toBe("claude-opus-4-7");
  expect(saved.accounts["claude/work"].launches.fast.model).toBe("claude-sonnet-4-6");
  expect(saved.accounts["claude/work"].launches.floating.model).toBe("opus");
  expect(saved.accounts["claude/other"].model).toBe("claude-opus-4-5");
});

test("readonly import blocks all Corgi writes and model auto-upgrades until unlocked or re-imported", async () => {
  const doc = {
    accounts: {
      "claude/work": {
        provider: "claude",
        dir,
        model: "claude-opus-4-6",
        yolo: false,
        launches: {
          fast: { label: "fast", model: "claude-sonnet-4-5-20250929" },
        },
      },
    },
  };
  inventory.refresh(JSON.stringify(doc), "aprofile");
  const beforeBytes = readFileSync(inventory.path(), "utf8");
  expect(inventory.readonlyOwner()).toBe("aprofile");

  // Reload without -i preserves readonly.
  inventory.refresh(null);
  expect(inventory.readonlyOwner()).toBe("aprofile");
  expect(() => inventory.refresh(null, "aprofile")).toThrow("Usage");

  // All Corgi mutations are rejected or skipped while readonly, and accounts.json bytes stay untouched.
  const known = accounts.find("claude", dir)!;
  expect(() => accounts.rename(known, "renamed")).toThrow("InventoryReadOnly");
  expect(() => accounts.renameDefault("claude", "mine")).toThrow("InventoryReadOnly");
  expect(() => accounts.configure("claude", dir, "work", { flags: "", env: [], model: "opus" })).toThrow(
    "InventoryReadOnly",
  );
  expect(() => accounts.add("codex", "other", root)).toThrow("InventoryReadOnly");
  expect(() => accounts.stage("claude", "staged")).toThrow("InventoryReadOnly");
  await expect(accounts.remove(known)).rejects.toThrow("InventoryReadOnly");
  expect(() =>
    profiles.save({ provider: "claude", account: dir, name: "extra", options: { flags: "", env: [] }, yolo: false }),
  ).toThrow("InventoryReadOnly");
  const existingProfile = profiles.list()[0];
  expect(() => profiles.remove(existingProfile.id)).toThrow("InventoryReadOnly");
  accounts.setInventoryYolo("claude", dir, true);
  expect(inventory.observeModels("claude", dir, [{ id: "claude-opus-4-7" }, { id: "claude-sonnet-4-6" }])).toBe(false);
  expect(readFileSync(inventory.path(), "utf8")).toBe(beforeBytes);

  // Unlocking changes only the read-only owner and re-enables edits and model upgrades.
  expect(inventory.unlock()).toBe(true);
  expect(inventory.readonlyOwner()).toBeNull();
  const unlocked = JSON.parse(beforeBytes);
  delete unlocked.local.readonly;
  expect(JSON.parse(readFileSync(inventory.path(), "utf8"))).toEqual(unlocked);
  expect(inventory.observeModels("claude", dir, [{ id: "claude-opus-4-7" }])).toBe(true);
  expect(JSON.parse(readFileSync(inventory.path(), "utf8")).accounts["claude/work"].model).toBe("claude-opus-4-7");

  // Re-importing with --readonly locks again; re-importing without --readonly unlocks.
  inventory.refresh(JSON.stringify(doc), "aprofile");
  expect(inventory.readonlyOwner()).toBe("aprofile");
  inventory.refresh(JSON.stringify(doc));
  expect(inventory.readonlyOwner()).toBeNull();
});

test("accountService.data exposes readonly owner across the launcher data boundary", async () => {
  inventory.refresh(JSON.stringify({ accounts: { work: { provider: "claude", dir } } }), "aprofile");
  const r = new Runtime();
  const wire = await accountService.data(r);
  expect(wire.readonly).toBe("aprofile");
  expect(launcherData.read(JSON.parse(JSON.stringify(wire))).readonly).toBe("aprofile");
  inventory.unlock();
  const unlocked = await accountService.data(r);
  expect(unlocked.readonly).toBeUndefined();
  expect(launcherData.read(JSON.parse(JSON.stringify(unlocked))).readonly).toBeUndefined();
});

test("account refresh CLI parses --readonly and rollback to a split inventory strips readonly", async () => {
  const file = join(root, "import.json");
  writeFileSync(file, JSON.stringify({ accounts: { "claude/work": { provider: "claude", dir, label: "work" } } }));
  const stderr: string[] = [];
  const originalWrite = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    return true;
  }) as typeof process.stderr.write;
  try {
    expect(await accountCommand.command(["refresh", "--readonly", "aprofile"])).toBe(2);
    expect(await accountCommand.command(["refresh", "-i", file, "--readonly", "   "])).toBe(2);
    expect(await accountCommand.command(["refresh", "-i", file, "--readonly", "aprofile"])).toBe(0);
    expect(inventory.readonlyOwner()).toBe("aprofile");
    expect(await accountCommand.command(["refresh", "--readonly=other", "-i", file])).toBe(0);
    expect(inventory.readonlyOwner()).toBe("other");

    stderr.length = 0;
    expect(await accountCommand.command(["rename", "work", "renamed"])).toBe(1);
    expect(stderr.join("")).toContain("managed by other");

    // Downgrading account state revision to 738680b45c00 drops readonly.
    const beforeBytes = readFileSync(inventory.path(), "utf8");
    expect(files.prepareRollback(["738680b45c00"])).not.toBeNull();
    expect(JSON.parse(readFileSync(inventory.path(), "utf8"))).toEqual({ accounts: JSON.parse(beforeBytes).accounts });
    const downgradedState = JSON.parse(readFileSync(files.statePath(), "utf8"));
    expect(downgradedState.format).toBe("738680b45c00");
    expect(downgradedState.readonly).toBeUndefined();
  } finally {
    process.stderr.write = originalWrite;
  }
});

test("observeModels upgrades default-account launch options when writable", () => {
  accounts.configure("claude", "", "", { flags: "", env: [], model: "claude-opus-4-6" });
  expect(inventory.observeModels("claude", "", [{ id: "claude-opus-4-7" }])).toBe(true);
  expect(accounts.launchOptions("claude", "").model).toBe("claude-opus-4-7");
});

test("observeModels retries after a transient update failure and excludes ready:false models", () => {
  inventory.refresh(
    JSON.stringify({
      accounts: {
        "claude/work": { provider: "claude", dir, model: "claude-opus-4-6" },
      },
    }),
  );
  // Models with failed access checks never trigger an upgrade.
  expect(inventory.observeModels("claude", dir, [{ id: "claude-opus-4-7", ready: false }])).toBe(false);
  expect(JSON.parse(readFileSync(inventory.path(), "utf8")).accounts["claude/work"].model).toBe("claude-opus-4-6");

  // A transient AccountsBusy failure does not poison the observation cache.
  const busy = spyOn(files, "update").mockImplementationOnce(() => {
    throw Error("AccountsBusy");
  });
  try {
    expect(inventory.observeModels("claude", dir, [{ id: "claude-opus-4-7", ready: true }])).toBe(false);
    expect(inventory.observeModels("claude", dir, [{ id: "claude-opus-4-7", ready: true }])).toBe(true);
    expect(JSON.parse(readFileSync(inventory.path(), "utf8")).accounts["claude/work"].model).toBe("claude-opus-4-7");
  } finally {
    busy.mockRestore();
  }
});

test("accountLock.checkAll blocks concurrent inventory replacement while an account job runs", () => {
  const release = accountLock.take("claude", dir);
  try {
    expect(() => accountLock.checkAll()).toThrow("AccountInUse");
  } finally {
    release();
  }
  expect(() => accountLock.checkAll()).not.toThrow();
});

test("explicit downgrade pins non-frontier models while frontier models keep auto-upgrading", () => {
  inventory.refresh(
    JSON.stringify({
      accounts: {
        "codex/work": { provider: "codex", dir, model: "gpt-6.2-sol" },
      },
    }),
  );

  // 6.2 is frontier; when 6.3 appears, Corgi auto-upgrades to 6.3.
  expect(inventory.observeModels("codex", dir, [{ id: "gpt-6.3-sol" }])).toBe(true);
  expect(accounts.launchOptions("codex", dir).model).toBe("gpt-6.3-sol");

  // User explicitly downgrades to 6.2 -> pinned.
  accounts.configure("codex", dir, "work", { flags: "", env: [], model: "gpt-6.2-sol" });
  expect(accounts.launchOptions("codex", dir).model).toBe("gpt-6.2-sol");

  // Observing 6.3 again does not re-upgrade, and neither does a later 6.4 release.
  expect(inventory.observeModels("codex", dir, [{ id: "gpt-6.3-sol" }])).toBe(false);
  expect(inventory.observeModels("codex", dir, [{ id: "gpt-6.4-sol" }])).toBe(false);
  expect(accounts.launchOptions("codex", dir).model).toBe("gpt-6.2-sol");

  // Renaming or changing flags without touching model keeps the pin intact.
  accounts.configure("codex", dir, "work-renamed", { flags: "--quiet", env: [], model: "gpt-6.2-sol" });
  expect(inventory.observeModels("codex", dir, [{ id: "gpt-6.4-sol" }])).toBe(false);
  expect(accounts.launchOptions("codex", dir).model).toBe("gpt-6.2-sol");

  // Stepping up to 6.3 while 6.4 is already known is still non-frontier -> stays pinned.
  accounts.configure("codex", dir, "work-renamed", { flags: "--quiet", env: [], model: "gpt-6.3-sol" });
  expect(inventory.observeModels("codex", dir, [{ id: "gpt-6.4-sol" }])).toBe(false);
  expect(accounts.launchOptions("codex", dir).model).toBe("gpt-6.3-sol");

  // Choosing the frontier (6.4) unpins so 6.5 auto-upgrades again.
  accounts.configure("codex", dir, "work-renamed", { flags: "--quiet", env: [], model: "gpt-6.4-sol" });
  expect(inventory.observeModels("codex", dir, [{ id: "gpt-6.5-sol" }])).toBe(true);
  expect(accounts.launchOptions("codex", dir).model).toBe("gpt-6.5-sol");
  // Frontier keeps upgrading across subsequent releases without intervention.
  expect(inventory.observeModels("codex", dir, [{ id: "gpt-6.6-sol" }])).toBe(true);
  expect(accounts.launchOptions("codex", dir).model).toBe("gpt-6.6-sol");

  // Switching to Auto unpins; choosing a known non-frontier model from Auto pins immediately.
  accounts.configure("codex", dir, "work-renamed", { flags: "", env: [], model: "gpt-6.2-sol" });
  accounts.configure("codex", dir, "work-renamed", { flags: "", env: [] });
  expect(files.read().state.pinned_models).toBeUndefined();
  accounts.configure("codex", dir, "work-renamed", { flags: "", env: [], model: "gpt-6.5-sol" });
  expect(inventory.observeModels("codex", dir, [{ id: "gpt-6.6-sol" }])).toBe(false);
  expect(accounts.launchOptions("codex", dir).model).toBe("gpt-6.5-sol");
});

test("named launch pins are isolated per launch, survive collision renames, and clear on remove or import", () => {
  inventory.refresh(
    JSON.stringify({
      accounts: {
        "claude/work": {
          provider: "claude",
          dir,
          model: "claude-opus-4-6",
          launches: {
            fast: { label: "fast", model: "claude-opus-4-6" },
            other: { label: "other", model: "claude-opus-4-6" },
          },
        },
      },
    }),
  );

  expect(inventory.observeModels("claude", dir, [{ id: "claude-opus-4-7" }])).toBe(true);
  const fast = profiles.list().find(p => p.name === "fast")!;
  // Downgrade only `fast` to 4.6 -> pins `fast`, leaving account and `other` unpinned.
  profiles.save({ ...fast, options: { ...fast.options, model: "claude-opus-4-6" } });

  // Renaming the account to collide with `fast` moves the launch (and its pin) to `fast-2`.
  accounts.configure("claude", dir, "fast", { flags: "", env: [], model: "claude-opus-4-7" });
  expect(inventory.observeModels("claude", dir, [{ id: "claude-opus-4-8" }])).toBe(true);
  const saved = JSON.parse(readFileSync(inventory.path(), "utf8"));
  expect(saved.accounts["claude/work"].model).toBe("claude-opus-4-8");
  expect(saved.accounts["claude/work"].launches.other.model).toBe("claude-opus-4-8");
  expect(saved.accounts["claude/work"].launches["fast-2"].model).toBe("claude-opus-4-6");

  // Removing the pinned launch clears its pin; rollback strips seen_models and pinned_models.
  const moved = profiles.list().find(p => p.name === "fast-2")!;
  profiles.remove(moved.id);
  expect(files.read().state.pinned_models).toBeUndefined();

  // Re-pin an entry and verify replaceInventory clears pinned_models while rollback strips both fields.
  accounts.configure("claude", dir, "fast", { flags: "", env: [], model: "claude-opus-4-6" });
  expect(files.read().state.pinned_models?.length).toBe(1);
  expect(files.read().state.seen_models?.length).toBe(1);
  const beforeBytes = readFileSync(inventory.path(), "utf8");
  expect(files.prepareRollback(["738680b45c00"])).not.toBeNull();
  expect(JSON.parse(readFileSync(inventory.path(), "utf8"))).toEqual({ accounts: JSON.parse(beforeBytes).accounts });
  const downgraded = JSON.parse(readFileSync(files.statePath(), "utf8"));
  expect(downgraded.seen_models).toBeUndefined();
  expect(downgraded.pinned_models).toBeUndefined();

  // Re-importing clears pinned_models.
  inventory.refresh(
    JSON.stringify({
      accounts: {
        "claude/work": { provider: "claude", dir, model: "claude-opus-4-6" },
      },
    }),
  );
  expect(files.read().state.pinned_models).toBeUndefined();
  expect(inventory.observeModels("claude", dir, [{ id: "claude-opus-4-8" }])).toBe(true);
  expect(JSON.parse(readFileSync(inventory.path(), "utf8")).accounts["claude/work"].model).toBe("claude-opus-4-8");
});

test("pinned named launch keeps its own model when matching the account, and accounts.remove clears model state", async () => {
  inventory.refresh(
    JSON.stringify({
      accounts: {
        "claude/work": { provider: "claude", dir, model: "claude-opus-4-6" },
      },
    }),
  );
  expect(inventory.observeModels("claude", dir, [{ id: "claude-opus-4-7" }])).toBe(true);
  // Downgrade account to 4.6, then create a launch also on 4.6 (matches account model, still non-frontier).
  accounts.configure("claude", dir, "work", { flags: "", env: [], model: "claude-opus-4-6" });
  const pinnedLaunch = profiles.save({
    provider: "claude",
    account: dir,
    name: "stable",
    options: { flags: "", env: [], model: "claude-opus-4-6" },
    yolo: false,
  });
  // Editing non-model fields on `stable` keeps its explicit model while both match 4.6.
  profiles.save({ ...pinnedLaunch, options: { ...pinnedLaunch.options, flags: "--verbose" } });

  // Moving the account back to frontier (4.7) leaves `stable` pinned at 4.6 even as 4.8 arrives.
  accounts.configure("claude", dir, "work", { flags: "", env: [], model: "claude-opus-4-7" });
  expect(inventory.observeModels("claude", dir, [{ id: "claude-opus-4-8" }])).toBe(true);
  expect(accounts.launchOptions("claude", dir).model).toBe("claude-opus-4-8");
  expect(profiles.find(pinnedLaunch.id)?.options.model).toBe("claude-opus-4-6");

  // Removing the account clears both its pinned_models and seen_models entries.
  await accounts.remove(accounts.find("claude", dir)!);
  expect(files.read().state.pinned_models).toBeUndefined();
  expect(files.read().state.seen_models).toBeUndefined();
});

test("cloning an account or preset with an older model pins it even before seen_models is populated", () => {
  inventory.refresh(
    JSON.stringify({
      accounts: {
        "claude/work": {
          provider: "claude",
          dir,
          model: "claude-opus-4-7",
          launches: {
            deep: { label: "deep", model: "claude-sonnet-4-6" },
          },
        },
      },
    }),
  );
  // Neither 4-7 nor sonnet 4-6 is in seen_models yet.
  expect(files.read().state.seen_models).toBeUndefined();

  // Cloning the account with an older Opus 4.6 pins the clone against 4.7.
  const accountClone = profiles.save({
    provider: "claude",
    account: dir,
    name: "older-opus",
    options: { flags: "", env: [], model: "claude-opus-4-6" },
    yolo: false,
  });

  // Cloning the named preset `deep` (Sonnet 4.6) via launcher_config with older Sonnet 4.5 pins it too.
  const r = new Runtime();
  const deep = profiles.list().find(p => p.name === "deep")!;
  const clonedRow = configureLauncher(r, {
    row: Row.ofProfile(deep.id),
    clone: true,
    name: "older-sonnet",
    model: "claude-sonnet-4-5",
    effort: null,
    flags: null,
    env: null,
    yolo: null,
  });
  const presetCloneId = Row.profile(clonedRow)!;

  expect(inventory.observeModels("claude", dir, [{ id: "claude-opus-4-7" }, { id: "claude-sonnet-4-6" }])).toBe(false);
  expect(profiles.find(accountClone.id)?.options.model).toBe("claude-opus-4-6");
  expect(profiles.find(presetCloneId)?.options.model).toBe("claude-sonnet-4-5");
});

test("passive observeModels stores observations in accounts.json, ignores unknown dirs, and respects overrides", () => {
  expect(existsSync(inventory.path())).toBe(false);
  expect(inventory.observeModels("claude", "", [{ id: "claude-opus-4-7" }])).toBe(false);
  expect(JSON.parse(readFileSync(inventory.path(), "utf8")).accounts).toEqual({});
  expect(existsSync(files.statePath())).toBe(false);
  expect(files.read().state.seen_models).toEqual([{ provider: "claude", account: "", models: ["claude-opus-4-7"] }]);

  // Unknown arbitrary directories are ignored for seen_models.
  const unknownDir = join(root, "unregistered");
  mkdirSync(unknownDir);
  expect(inventory.observeModels("claude", unknownDir, [{ id: "claude-opus-4-7" }])).toBe(false);
  expect(files.read().state.seen_models).toEqual([{ provider: "claude", account: "", models: ["claude-opus-4-7"] }]);

  // Account-level pin when launches.default overrides model still allows top-level inherited model to upgrade.
  inventory.refresh(
    JSON.stringify({
      accounts: {
        "claude/work": {
          provider: "claude",
          dir,
          model: "claude-opus-4-6",
          launches: {
            default: { model: "claude-opus-4-7" },
            inherited: { label: "inherited" },
          },
        },
      },
    }),
  );
  accounts.configure("claude", dir, "work", { flags: "", env: [], model: "claude-opus-4-6" });
  expect(inventory.observeModels("claude", dir, [{ id: "claude-opus-4-8" }])).toBe(true);
  const saved = JSON.parse(readFileSync(inventory.path(), "utf8"));
  expect(saved.accounts["claude/work"].launches.default.model).toBe("claude-opus-4-6");
  expect(saved.accounts["claude/work"].model).toBe("claude-opus-4-8");

  // A replacement can explicitly reset the model to Auto.
  accounts.configure("codex", "", "", { flags: "", env: [], model: "gpt-6.2-sol" });
  inventory.refresh(
    JSON.stringify({
      accounts: {
        "codex/default": { provider: "codex", dir: accounts.directory("codex", ""), model: null },
      },
    }),
  );
  expect(inventory.observeModels("codex", "", [{ id: "gpt-6.3-sol" }])).toBe(false);

  // A named launch cannot inherit the model from a previous inventory.
  accounts.configure("claude", "", "", { flags: "", env: [], model: "claude-opus-4-6" });
  inventory.refresh(
    JSON.stringify({
      accounts: {
        "claude/default": {
          provider: "claude",
          dir: accounts.directory("claude", ""),
          launches: {
            default: { model: "claude-opus-4-7" },
            inherited: { label: "inherited" },
          },
        },
      },
    }),
  );
  expect(inventory.observeModels("claude", "", [{ id: "claude-opus-4-7" }])).toBe(false);
  expect(profiles.list().find(p => p.name === "inherited")?.options.model).toBeUndefined();
});
