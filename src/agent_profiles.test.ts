import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as profiles from "./agent_profiles";
import * as accounts from "./accounts";
import * as files from "./account_files";
import * as inventory from "./account_inventory";
import { Launch } from "./runtime";
import { scopedEnv } from "./fixtures/env";

let directory = "",
  env: Disposable;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "corgi-profiles-"));
  env = scopedEnv({ CORGI_ENV_BASE: directory });
  accounts.reset();
});
afterEach(() => {
  env[Symbol.dispose]();
  accounts.reset();
  rmSync(directory, { recursive: true, force: true });
});
const source = () => ({
  provider: "claude" as const,
  account: "",
  name: "Reviewer",
  options: { flags: "--verbose", env: [["REVIEW", "yes"]] as [string, string][], model: "opus" },
  yolo: false,
});

test("clones persist independent options while sharing an account", () => {
  accounts.configure("claude", "", "", source().options);
  const draft = source(),
    first = profiles.save(draft);
  draft.options.env[0][1] = "changed";
  const second = profiles.save({
    ...first,
    id: undefined,
    name: "Second",
    options: { ...first.options, model: "sonnet" },
  });
  expect(second.id).not.toBe(first.id);
  expect(profiles.find(first.id)?.options.env).toEqual([["REVIEW", "yes"]]);
  expect(profiles.find(second.id)?.options.model).toBe("sonnet");
  profiles.remove(first.id);
  expect(profiles.list().map(p => p.id)).toEqual([second.id]);
  expect(Object.keys(JSON.parse(readFileSync(accounts.path(), "utf8")).accounts["claude/default"].launches)).toEqual([
    "Second",
  ]);
  expect(statSync(accounts.path()).mode & 0o777).toBe(0o600);
});

test("profile writes reject invalid settings and account overrides", () => {
  expect(() => profiles.save({ ...source(), name: "" })).toThrow("InvalidAgentName");
  expect(() => profiles.save({ ...source(), account: "/missing-profile-account" })).toThrow("AccountNotFound");
  expect(() =>
    profiles.save({ ...source(), options: { flags: "", env: [["CLAUDE_CONFIG_DIR", "/different"]] } }),
  ).toThrow("AccountEnvironmentOverride");
  const p = profiles.save(source());
  writeFileSync(profiles.path(), JSON.stringify([null, {}, p, { ...p, id: "bad:id" }]));
  const sourceText = readFileSync(profiles.path(), "utf8");
  expect(profiles.list()).toEqual([p]);
  expect(readFileSync(profiles.path() + ".unreadable-" + Bun.hash(sourceText).toString(16), "utf8")).toBe(sourceText);
});

test("migrating profiles keeps their exact models, YOLO and workspace row IDs across edits and refresh", () => {
  const legacy = [
    { ...source(), id: "old-review", yolo: true },
    { ...source(), id: "old-auto", name: "Auto", options: { flags: "", env: [] } },
  ];
  mkdirSync(dirname(profiles.path()), { recursive: true });
  writeFileSync(
    accounts.path(),
    JSON.stringify({
      accounts: [],
      defaults: { claude: "Opus" },
      launch: [{ provider: "claude", account: "", options: { flags: "", env: [], model: "base" } }],
    }),
  );
  writeFileSync(profiles.path(), JSON.stringify(legacy));
  files.activate();
  expect(profiles.list()).toEqual(legacy);
  const doc = JSON.parse(readFileSync(accounts.path(), "utf8"));
  expect(doc.accounts["claude/default"]).toMatchObject({
    label: "Opus",
    model: "base",
    launches: {
      Reviewer: { label: "Reviewer", model: "opus", yolo: true },
      Auto: { label: "Auto", model: null },
    },
  });
  expect(existsSync(profiles.path())).toBe(false);
  const renamed = profiles.save({ ...legacy[0], name: "Deep" });
  expect(renamed.id).toBe("old-review");
  expect(profiles.find(renamed.id)?.name).toBe("Reviewer");
  expect(inventory.list()[0].launches?.find(l => l.name === "Reviewer")?.label).toBe("Deep");
  inventory.refresh('{"accounts":{}}');
  accounts.reset();
  expect(profiles.list()).toEqual([]);
  expect(existsSync(profiles.path())).toBe(false);
});
test("one account inventory imports and preserves preset changes made on rollback", () => {
  const prior = profiles.save(source());
  const second = profiles.save({ ...source(), name: "Second", yolo: true });
  expect(files.prepareRollback()).not.toBeNull();
  expect(JSON.parse(readFileSync(profiles.path(), "utf8"))).toEqual([prior, second]);
  const third = { ...second, name: "Added", id: "old-release-added" };
  writeFileSync(profiles.path(), JSON.stringify([{ ...prior, name: "Renamed" }, third]));
  expect(() => accounts.renameDefault("codex", "Personal")).toThrow("UpdateInProgress");
  expect(JSON.parse(readFileSync(profiles.path(), "utf8"))).toEqual([{ ...prior, name: "Renamed" }, third]);
  files.activate();
  expect(profiles.projection(files.read())).toEqual([{ ...prior, name: "Renamed" }, third]);
  expect(existsSync(profiles.path())).toBe(false);
});
test("a new preset inherits account settings and retains its row on rename", () => {
  const dir = accounts.directory("codex", "");
  inventory.refresh(
    JSON.stringify({
      accounts: {
        main: {
          provider: "codex",
          dir,
          model: "gpt-6.2-sol",
          effort: "high",
          flags: "--verbose",
          env: [["LANG", "C"]],
          yolo: true,
          launches: { quick: { label: "quick", effort: "low" } },
        },
      },
    }),
  );
  const [quick] = profiles.list();
  expect(quick.options).toEqual({ model: "gpt-6.2-sol", effort: "low", flags: "--verbose", env: [["LANG", "C"]] });
  expect(quick.yolo).toBe(true);
  profiles.save({ ...quick, name: "Fast", yolo: false });
  expect(profiles.find(quick.id)?.name).toBe("quick");
  const raw = JSON.parse(readFileSync(accounts.path(), "utf8")).accounts.main;
  expect(raw.launches).toEqual({ quick: { label: "Fast", effort: "low", yolo: false } });
  inventory.refresh(
    JSON.stringify({ accounts: { main: { ...raw, launches: { ...raw.launches, Fast: { label: "another" } } } } }),
  );
  const both = profiles.list();
  expect(new Set(both.map(p => p.id)).size).toBe(2);
  expect(profiles.find(quick.id)?.name).toBe("quick");
});
test("explicit model overrides flags; Auto passes no model and preserves CLI configuration", () => {
  const flags = "--model old --verbose -m=older";
  expect(Launch.in("claude", "", false, { flags, env: [], model: "sonnet" }).typed()).toBe(
    "claude --model sonnet --verbose",
  );
  expect(Launch.in("claude", "", false, { flags: "--verbose", env: [] }).typed()).toBe("claude --verbose");
  expect(Launch.in("claude", "", false, { flags, env: [] }).typed()).toContain("--model old");
  expect(
    Launch.in("pi", "", false, { flags: "--provider old --model old", env: [], model: "openai/new" }).typed(),
  ).toBe("pi --model openai/new");
});

test("a daemon's catalog gives its saved agents, checked as the file's are", () => {
  const opus = {
    agent: "profile/opus",
    row: "profile:opus",
    label: "Opus",
    launcher: true,
    provider: "claude",
    account: "",
    name: "Opus",
    options: { flags: "", env: [], model: "claude-opus-5-5" },
    yolo: true,
  };
  expect(
    profiles.fromCatalog([
      { ...opus, agent: "claude", row: "claude", name: "" },
      opus,
      { ...opus, name: "Again" },
      { ...opus, row: "profile:Bad Id" },
      { ...opus, row: "profile:sonnet", options: { flags: 1, env: [] } },
      null,
    ]),
  ).toEqual([{ id: "opus", provider: "claude", account: "", name: "Opus", options: opus.options, yolo: true }]);
  expect(profiles.fromCatalog(undefined)).toEqual([]);
});
