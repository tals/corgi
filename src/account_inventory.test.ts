import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as inventory from "./account_inventory";
import * as accounts from "./accounts";
import * as profiles from "./agent_profiles";
import * as accountService from "./account_service";
import { Row } from "./launch/row";
import { catalog } from "./launcher_config";
import { Menu, preview } from "./agent_launcher";
import { Worker as PreviewWorker } from "./launch/preview";
import { Quit } from "./subprocess";
import { Runtime, Launch } from "./runtime";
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
  install({ _: {} });
  const original = readFileSync(inventory.path(), "utf8");
  for (const input of [
    "{",
    '{"accounts":[]}',
    JSON.stringify({ accounts: { private: { provider: "codex", dir, launches: { _: {}, private: {} } } } }),
    JSON.stringify({ accounts: { private: { provider: "codex", dir, command: "codex-private" } } }),
  ]) {
    expect(() => inventory.refresh(input)).toThrow();
    expect(readFileSync(inventory.path(), "utf8")).toBe(original);
  }
  expect(inventory.list()[0].name).toBe("private");
  writeFileSync(inventory.path(), "invalid");
  expect(() => inventory.refresh(null)).toThrow();
  expect(inventory.list()[0].name).toBe("private");
});
test("an account can have an implicit launch, a named default, alternatives only, or no picker rows", async () => {
  using r = new Runtime();
  const visible = () =>
    catalog(r)
      .filter(a => a.account === dir && a.launcher)
      .map(a => a.label);
  install();
  expect(visible()).toEqual(["private"]);
  install({ private: { model: "sol" }, deep: { model: "astra" } });
  expect(visible()).toEqual(["private", "deep"]);
  const first = profiles.list();
  install({ _: { model: "changed" }, deep: { model: "astra" } });
  expect(profiles.list().map(p => p.id)).toEqual(first.map(p => p.id));
  expect(Launch.in("codex", dir).agent?.model).toBe("changed");
  install({ deep: { model: "astra" } });
  expect(visible()).toEqual(["deep"]);
  const row = Row.ofProfile(first[1].id),
    base = Row.of("codex", dir);
  const menu = new Menu({
    profiles: profiles.list(),
    data: await accountService.data(r),
    preview: preview({ accounts: [{ provider: "codex", account: dir, name: "private" }] }),
  });
  expect(menu.shown(row)).toBe(true);
  expect(menu.shown(base)).toBe(false);
  expect(menu.canToggleYolo(row)).toBe(false);
  expect(menu.cells(row)[1]).toBe("—");
  expect(menu.canToggleYolo(base)).toBe(true);
  menu.workspace_hidden = [base];
  expect(menu.shown(row)).toBe(false);
  menu.workspace_hidden = [];
  expect(menu.shown(row)).toBe(true);
  install({});
  expect(visible()).toEqual([]);
  expect(accounts.find("codex", dir)?.name).toBe("private");
});
test("forgetting a directory wins over discovery and a later inventory move until restored", async () => {
  const omarchy = join(root, "omarchy", "agents", "accounts");
  mkdirSync(omarchy, { recursive: true });
  writeFileSync(join(omarchy, "codex.json"), JSON.stringify({ accounts: [{ home: dir, label: "Omarchy" }] }));
  install({ deep: {} });
  expect(accounts.known().filter(a => a.provider === "codex")).toHaveLength(1);
  await accounts.remove(accounts.find("codex", dir)!);
  expect(profiles.list()).toHaveLength(0);
  const moved = join(root, "moved");
  mkdirSync(moved);
  install({ deep: {} }, moved);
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
        private: { provider: "codex", dir, command: [process.execPath, file, "fixed"], launches: { _: {} } },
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
