import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as tricks from "./tricks";
import * as trickHost from "./trick_host";
import * as trickConfig from "./trick_config";
import * as trickUi from "./trick_ui";
import * as sidebar from "./sidebar";
import * as palette from "./palette";
import * as cli from "./cli";
import * as viewerRef from "./viewer_ref";
import { Rect } from "./layout";
import { Writer, displayWidth } from "./text";
import { Terminal } from "./pane/terminal";
import { Runtime } from "./runtime";
import { until } from "./fixtures/until";
import type { Session } from "./headless";

test("a sketch manifest only names its entry point", () => {
  const m = trickHost.manifest('version = 1\nid = "account-colors"\nentry = "main.mjs"');
  expect(m.entry).toBe("main.mjs");
  expect(m.command).toBeNull();
  expect(m.subscribe.events).toEqual([]);
  expect(m.description).toEqual([]);
  const source = 'version = 1\nid = "account-colors"\nentry = "main.mjs"\ndescription = ';
  const description = trickHost.manifest(source + '"Color by **account**."').description;
  expect(description).toEqual([{ text: "Color by " }, { text: "account", bold: true }, { text: "." }]);
  expect(trickConfig.info({ tricks: [{ id: "test", description, enabled: false }] }).tricks[0].description).toEqual(
    description,
  );
  expect(trickConfig.info({ tricks: [{ id: "old" }] }).tricks[0].description).toEqual([]);
  expect(() => trickHost.manifest(source + '"' + "x".repeat(513) + '"')).toThrow("InvalidString");
  expect(() => trickHost.manifest(source + '"line\\nline"')).toThrow("ControlCharacter");
  expect(() => trickHost.manifest('version = 99\nid = "test"\nentry = "main.mjs"')).toThrow("UnsupportedTrickVersion");
  expect(() => trickHost.manifest('version = 1\nid = "../test"\nentry = "main.mjs"')).toThrow("InvalidKey");
  expect(() => trickHost.manifest('version = 1\nid = "test"\nentry = "main.mjs"\ncommand = ["node"]')).toThrow(
    "InvalidEntry",
  );
  expect(() =>
    trickHost.manifest('version = 1\nid = "test"\nentry = "main.mjs"\n[subscribe]\nevents = ["snapshot"]'),
  ).toThrow("SubscribeInRegister");
});

test("snapshots leave out the Corgi prompt's own conversations", () => {
  const r = new Runtime(),
    agent = { account: null, displayName: () => "Chat", activity: { text: () => "" }, observation: { completed: 0n } };
  const session = (id: number, corgi: boolean) =>
    ({
      id,
      corgi,
      provider: "claude",
      account: "",
      env: {},
      workspace_id: 1,
      session: "thread",
      status: () => "idle",
      attention: () => "none",
      attachment: { agent: () => agent },
    }) as unknown as Session;
  r.sessions.push(session(1, true), session(2, false));
  try {
    expect(trickHost.snapshot(r).agents.map(a => a.id)).toEqual(["headless:2"]);
  } finally {
    r.sessions = [];
    r.destroy();
  }
});

test("stopping a trick doesn't wait on a helper that holds its pipes open", async () => {
  const root = mkdtempSync(join(tmpdir(), "corgi-tricks-")),
    pid = join(root, "helper.pid"),
    previous = process.env.CORGI_TRICKS_DIR;
  mkdirSync(join(root, "helper"));
  // Perl's setsid, since macOS has no setsid(1).
  writeFileSync(
    join(root, "helper", "trick.toml"),
    `version = 1\nid = "helper"\ncommand = ["sh", "-c", "perl -MPOSIX -e 'setsid; exec @ARGV' sh -c 'echo $$ > ${pid}; exec sleep 30' & exec sleep 30"]\n`,
  );
  process.env.CORGI_TRICKS_DIR = root;
  const host = new trickHost.Host(
    join(root, "control.sock"),
    "/bin/false",
    () => ({ agents: [], workspaces: [] }),
    () => {},
  );
  try {
    await host.reload(root);
    expect(host.status()[0]).toMatchObject({ id: "helper", running: true });
    await until(() => existsSync(pid));
    expect(await Promise.race([host.stop().then(() => "stopped"), Bun.sleep(2000).then(() => "hung")])).toBe("stopped");
  } finally {
    try {
      process.kill(Number(readFileSync(pid, "utf8")), "SIGKILL");
    } catch {}
    if (previous === undefined) delete process.env.CORGI_TRICKS_DIR;
    else process.env.CORGI_TRICKS_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  }
});

test("selectors match resolved account IDs and validate subscription names", () => {
  const account = {
    id: "claude-default",
    name: "Default",
    directory: "/default",
    loginId: null,
    email: null,
    type: null,
    plan: null,
    usage: null,
  };
  const all = tricks.subscription({ events: ["metadata:*"], where: { provider: "claude", account: account.id } });
  expect(all.events).toEqual([...tricks.metadata_events]);
  expect(tricks.subscription({ events: "transcript" }).events).toEqual(["transcript"]);
  expect(tricks.subscription({ events: ["metadata:*", "transcript"] }).events).toEqual([...tricks.events]);
  expect(() => tricks.subscription({ events: "*" })).toThrow("InvalidEvents");
  expect(() => tricks.subscription({ events: ["*"] })).toThrow("InvalidEvents");
  expect(tricks.matches(all.where, { provider: "claude", account })).toBe(true);
  expect(tricks.matches(all.where, { provider: "claude", account: { ...account, name: "Renamed" } })).toBe(true);
  expect(tricks.matches(all.where, { provider: "claude", account: { ...account, id: "company" } })).toBe(false);
  expect(tricks.matches(all.where, { provider: "claude", account: null })).toBe(false);
  expect(tricks.matches(all.where, { provider: "codex", account })).toBe(false);
  expect(() => tricks.subscription({ events: ["agent.change"] })).toThrow("InvalidEvents");
  expect(() => tricks.selector({ acount: "" })).toThrow("UnknownField");
  expect(() => tricks.selector({ provider: "missing" })).toThrow("InvalidProvider");
});

test("UI rejects terminal controls, oversized text and unknown colors", () => {
  for (const text of ["\x1b[2J", "\nhello", "\u009b2J", "x".repeat(513)])
    expect(() => tricks.view({ kind: "overlay", lines: [[{ text }]] })).toThrow();
  expect(() => tricks.view({ kind: "decorate", marker: "not-a-color" })).toThrow("InvalidColor");
  expect(() => tricks.view({ kind: "decorate", account: "company" })).toThrow("UnknownField");
  expect(() => tricks.view({ kind: "overlay", lines: Array(13).fill([]) })).toThrow("InvalidLines");
  expect(tricks.views(undefined)).toEqual([]);
  expect(tricks.views([{ kind: "unknown" }, { kind: "decorate", marker: "#83b6ef" }])).toHaveLength(1);
});

test("account rules remain applicable to future agents and compose with provider flourishes", () => {
  const account = {
    id: "claude-company",
    name: "Company",
    directory: "/company",
    loginId: null,
    email: null,
    type: null,
    plan: null,
    usage: null,
  };
  const views = tricks.views([
    { kind: "decorate", where: { provider: "claude" }, suffix: [{ text: " ✦", color: "warm" }] },
    { kind: "decorate", where: { provider: "claude", account: account.id }, marker: "accent", color: "hot" },
    { kind: "decorate", where: { id: "pane:2" }, color: "strong" },
  ]);
  expect(trickUi.decoration(views, { id: "pane:2", provider: "claude", account })).toEqual({
    marker: "accent",
    color: "strong",
    suffix: [{ text: " ✦", color: "warm" }],
  });
  expect(trickUi.decoration(views, { id: "pane:99", provider: "claude", account }).marker).toBe("accent");
  expect(trickUi.decoration(views, { provider: "claude", account: null }).marker).toBeUndefined();
});

test("flat and grouped agent rows retain dim identity markers and brighter focus", () => {
  for (const grouped of [false, true])
    for (const focused of [false, true]) {
      const decoration = trickUi.decoration(
        tricks.views([{ kind: "decorate", marker: "warm", color: "hot", suffix: [{ text: "✦" }] }]),
        {},
      );
      const e = sidebar.entry({
        target: viewerRef.pane(1, 1),
        name: "Company",
        provider: "claude",
        focused,
        decoration,
      });
      const v = sidebar.View.init(100, 30, true, 0, 1),
        w = new Writer();
      v.corgi_intensity = 0;
      v.drawAgent(w, e, 0, 3, grouped, true, false, false, false, 0, null);
      const terminal = new Terminal(100, 30);
      try {
        terminal.feed(w.s);
        expect(terminal.text()).toContain("Company ✦");
        expect(w.s).toContain(palette.fg("hot"));
        expect(w.s).toContain(
          palette.fgRgb(
            palette.mix(palette.colors.warm, focused ? palette.colors.selected : palette.colors.bg, focused ? 0 : 45),
          ),
        );
        expect(terminal.text()).toContain(grouped ? (focused ? "┣" : "╰") : "▌");
      } finally {
        terminal.destroy();
      }
    }
});

test("overlays clip wide text inside the pane area and stack", () => {
  const views = tricks.views(
    Array.from({ length: 4 }, () => ({ kind: "overlay", lines: [[{ text: "猫".repeat(100) }]] })),
  );
  const w = new Writer(),
    area = new Rect(28, 1, 30, 8);
  const boxes = trickUi.overlays(w, views, area);
  expect(boxes).toHaveLength(3);
  for (const box of boxes) {
    expect(box.x).toBeGreaterThanOrEqual(area.x);
    expect(box.x + box.w).toBeLessThanOrEqual(area.x + area.w);
    expect(box.y + box.h).toBeLessThanOrEqual(area.y + area.h);
  }
  expect(trickUi.overlays(new Writer(), views, new Rect(0, 0, 2, 2))).toEqual([]);
});

test("tricks CLI lists and reloads without a pane target", async () => {
  expect(await cli.parse(["tricks", "list", "--json"])).toMatchObject({ action: "tricks.list", json: true });
  expect(await cli.parse(["tricks", "reload"])).toMatchObject({ action: "tricks.reload" });
  await expect(cli.parse(["tricks", "remove"])).rejects.toThrow("Usage");
});

test("a title view is one short line with an optional press", () => {
  const raw = { kind: "title", spans: [{ text: "♫", bold: true }], color: "accent", action: "toggle-1", slot: "pad" };
  expect(tricks.view(raw, true, displayWidth)).toEqual({
    kind: "title",
    spans: [{ text: "♫", bold: true }],
    color: "accent",
    action: "toggle-1",
    slot: "pad",
  });
  expect(tricks.view({ kind: "title", spans: [{ text: "●" }] })).toEqual({ kind: "title", spans: [{ text: "●" }] });
  const title = (extra: object) => () =>
    tricks.view({ kind: "title", spans: [{ text: "x" }], ...extra }, true, displayWidth);
  expect(title({ spans: [] })).toThrow("InvalidTitle");
  expect(title({ spans: [{ text: "" }, { text: "" }] })).toThrow("InvalidTitle");
  expect(title({ content: { kind: "text", spans: [] } })).toThrow("InvalidTitle");
  expect(title({ lines: [] })).toThrow("InvalidTitle");
  expect(title({ slot: "alone" })).toThrow("InvalidTitle");
  expect(title({ extra: true })).toThrow("UnknownField");
  expect(title({ spans: [{ text: "a\nb" }] })).toThrow("ControlCharacter");
  expect(title({ spans: [{ text: "x", icon: "nope" }] })).toThrow("InvalidBrand");
  expect(title({ action: "../x" })).toThrow("InvalidKey");
  expect(title({ spans: [{ text: "abcde" }] })).toThrow("TitleTooWide");
  expect(title({ spans: [{ text: "", icon: "node" }, { text: "abc" }] })).toThrow("TitleTooWide");
  expect(title({ spans: [{ text: "界界界" }] })).toThrow("TitleTooWide");
  expect(title({ spans: [{ text: "ab" }, { text: "cd" }] })()).toMatchObject({ kind: "title" });
  expect(title({ spans: [{ text: "", icon: "node" }, { text: "ab" }] })()).toMatchObject({ kind: "title" });
  expect(tricks.titleWidth([{ text: "", icon: "node" }, { text: "界" }], displayWidth)).toBe(4);
  // Viewers don't measure: their sidebar drops what doesn't fit.
  expect(tricks.view({ kind: "title", spans: [{ text: "abcdefgh" }] })).toMatchObject({ kind: "title" });
  const set = (spans: object[]) => ({ op: "ui.set", key: "t", view: { kind: "title", spans } });
  expect(() => tricks.command(set([{ text: "abcde" }]), displayWidth)).toThrow("TitleTooWide");
  expect(tricks.command(set([{ text: "abcde" }])).command.op).toBe("ui.set");
  // An older viewer drops only what it can't read.
  expect(tricks.views([{ kind: "unknown" }, { kind: "title", spans: [{ text: "●" }] }])).toEqual([
    { kind: "title", spans: [{ text: "●" }] },
  ]);
});

test("view actions cover decorations, overlays and titles", () => {
  const button = (action: string): tricks.Element => ({ kind: "button", spans: [{ text: "go" }], action });
  const decoration: tricks.View = { kind: "decorate", where: {}, suffix: [], content: button("a") };
  const overlay: tricks.View = {
    kind: "overlay",
    anchor: "top-right",
    lines: [],
    content: { kind: "row", children: [button("b"), button("c")] },
  };
  const title: tricks.View = { kind: "title", spans: [{ text: "●" }], action: "d" };
  const plain: tricks.View = { kind: "title", spans: [{ text: "●" }] };
  expect([decoration, overlay, title, plain].map(tricks.viewActions)).toEqual([["a"], ["b", "c"], ["d"], []]);
  const mapped = [decoration, overlay, title, plain].map(view =>
    tricks.mapViewActions(
      view,
      action => `x.${action}`,
      slot => `x.${slot}`,
    ),
  );
  expect(mapped.map(tricks.viewActions)).toEqual([["x.a"], ["x.b", "x.c"], ["x.d"], []]);
  expect(mapped[2]).toEqual({ kind: "title", spans: [{ text: "●" }], action: "x.d", slot: "x.d" });
  expect(mapped[3]).toBe(plain);
  expect(
    tricks.mapViewActions(
      { ...title, slot: "s" } as tricks.View,
      a => a,
      s => `y.${s}`,
    ),
  ).toMatchObject({
    action: "d",
    slot: "y.s",
  });
  expect(tricks.mapViewActions(title, a => `z.${a}`)).toEqual({ ...title, action: "z.d" });
});

const cardText = (text: string) => ({ kind: "text", spans: [{ text }] });
const cardContent = {
  kind: "column",
  children: [
    { kind: "row", children: [cardText("From"), { kind: "gap" }, cardText("x")] },
    { kind: "rule" },
    { kind: "button", spans: [{ text: "Refuse" }], action: "2", slot: "refuse" },
  ],
};
const cardTitle = (card: object, extra: object = {}) => ({ kind: "title", spans: [{ text: "⇄" }], card, ...extra });

test("a title item can carry a card", () => {
  const card = { title: [{ text: "First contact" }], note: [{ text: "1 of 3" }], open: "q1", content: cardContent };
  expect(tricks.view(cardTitle(card), true, displayWidth)).toEqual(cardTitle(card) as never);
  const read =
    (card: object, extra = {}) =>
    () =>
      tricks.view(cardTitle(card, extra), true, displayWidth);
  expect(read({ content: cardContent })).toThrow("InvalidCard");
  expect(read({ title: [{ text: "" }], content: cardContent })).toThrow("InvalidCard");
  expect(read({ title: card.title })).toThrow("InvalidCard");
  for (const open of ["", "x".repeat(81), 7, "a\nb"]) expect(read({ ...card, open })).toThrow("InvalidCard");
  expect(read({ ...card, open: "界".repeat(80) })).not.toThrow();
  expect(read({ ...card, extra: 1 })).toThrow("UnknownField");
  expect(read(card, { action: "1" })).toThrow("AmbiguousDrawing");
  // Only the daemon says whose item it is.
  expect(read(card, { trick: "me" })).toThrow("UnknownField");
  expect(tricks.view(cardTitle(card, { trick: "me" }))).toMatchObject({ trick: "me" });
});

test("rules belong to a card's columns and gaps to its rows", () => {
  const rule = { kind: "rule" },
    gap = { kind: "gap" };
  const content = (node: object) => () =>
    tricks.view(cardTitle({ title: [{ text: "t" }], content: node }), true, displayWidth);
  expect(content({ kind: "column", children: [{ kind: "column", children: [rule] }] })).not.toThrow();
  expect(content({ kind: "row", children: [rule] })).toThrow("InvalidElement");
  expect(content({ kind: "row", children: [{ kind: "column", children: [rule] }] })).toThrow("InvalidElement");
  expect(content({ kind: "column", children: [gap] })).toThrow("InvalidElement");
  expect(content(gap)).toThrow("InvalidElement");
  for (const node of [rule, gap])
    for (const kind of ["row", "column"])
      expect(() => tricks.view({ kind: "overlay", content: { kind, children: [node] } })).toThrow("InvalidElement");
});

test("a card may hold 256 elements, other drawings 128", () => {
  const five = (n: number) => ({
    kind: "column",
    children: Array.from({ length: 5 }, () => ({ kind: "column", children: Array(n).fill(cardText("")) })),
  });
  const read = (node: object) => () => tricks.view(cardTitle({ title: [{ text: "t" }], content: node }), true);
  expect(read(five(50))).not.toThrow();
  expect(read(five(51))).toThrow("DrawingTooLarge");
  expect(() => tricks.view({ kind: "overlay", content: five(50) })).toThrow("DrawingTooLarge");
});

test("a card's buttons count among its item's actions", () => {
  const view = tricks.view(cardTitle({ title: [{ text: "t" }], content: cardContent }), true);
  expect(tricks.viewActions(view)).toEqual(["2"]);
  const mapped = tricks.mapViewActions(
    view,
    a => `i.${a}`,
    s => `i.${s}`,
  );
  expect(tricks.viewActions(mapped)).toEqual(["i.2"]);
  expect(JSON.stringify(mapped)).toContain('"slot":"i.refuse"');
});
