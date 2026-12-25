import * as keymap from "./keymap";
import * as viewerRef from "./viewer_ref";
import { Machine } from "./machine";
import type { Progress as ImageProgress } from "./image_upload";
import * as protocol from "./protocol";
import * as fileAccess from "./file_access";
import * as filePane from "./file_pane";
import * as filePeek from "./file_peek";
import * as handoffUpload from "./handoff_upload";
import { transport } from "./fixtures/transport";
import * as worktrees from "./fixtures/worktrees";
import { scopedEnv } from "./fixtures/env";
import * as screen from "./fixtures/screen";
import { expect, setSystemTime, spyOn, test } from "bun:test";
import { agentMessage, cardEffect, forkName, breadcrumbs } from "./controller";
import * as webLinks from "./web_links";
import { SplitController as Controller } from "./fixtures/input";
import * as sim from "./providers/sim";
import { Provider, byProvider } from "./providers";
import * as preferences from "./preferences";
import { TabMenu, type Row } from "./commands";
import { Dialog } from "./name_dialog";
import * as newWorkspace from "./new_workspace";
import * as noWorkspace from "./no_workspace";
import * as palette from "./palette";
import * as agentLauncher from "./agent_launcher";
import * as launcherResume from "./launcher_resume";
import * as clock from "./clock";
import { Menu as LauncherMenu } from "./agent_launcher";
import * as agentManager from "./agent_manager";
import * as agentModels from "./agent_models";
import * as accounts from "./accounts";
import * as agentProfiles from "./agent_profiles";
import * as signin from "./signin";
import * as accountService from "./account_service";
import type { Runtime } from "./runtime";
import * as signinExit from "./signin_exit";
import { Terminal as NativeTerminal } from "./pane/terminal";
import { Writer, displayWidth } from "./text";
import type { ChatArgs } from "./prompt";
import { png_base64 } from "./assets/corgi_badge";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Menu as SetupMenu, items as setupItems } from "./corgi_setup";
import * as hostClipboard from "./host_clipboard";
import * as promptAttach from "./prompt_attach";
import * as bindings from "./bindings";
import * as viewer from "./viewer";
import { agent, type Pane } from "./mirror";
import * as summaries from "./review/summaries";
import * as sidebar from "./sidebar";
import * as render from "./render";
import * as modelPicker from "./model_picker";
import * as subprocess from "./subprocess";
import * as terminalInput from "./terminal_input";
import * as terminal_info from "./terminal_info";

/** A controller whose daemon answers with `daemon`; by default it expects no requests. */
function controller(
  daemon: Parameters<typeof transport>[0] = async () => {
    throw Error("UnexpectedRequest");
  },
): any {
  const s: any = new Controller({ request: transport(daemon).request });
  s.machine.profiles.loaded = true;
  s.model_cache = new agentModels.Cache(
    () => {},
    async () => [],
  );
  return s;
}
const bytes = (text: string) => new TextEncoder().encode(text);
/** A remote machine called "work" whose daemon answers every request with nothing. */
function workMachine(): Machine {
  return new Machine({ request: transport(async () => ({})).request }, "work", true);
}
/** A temporary folder for saved accounts, with `env` set from it, until disposed. */
function accountsFolder(prefix: string, env: (base: string) => Record<string, string | undefined>) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), prefix))),
    restore = scopedEnv({ CORGI_ENV_BASE: base, ...env(base) });
  accounts.reset();
  return {
    base,
    [Symbol.dispose]() {
      restore[Symbol.dispose]();
      accounts.reset();
      rmSync(base, { recursive: true, force: true });
    },
  };
}

test("queued Escape events cannot combine with later text into another sequence", async () => {
  const s = controller(),
    parser = new terminalInput.Parser();
  s.input_state.attached = true;
  const key = spyOn(s, "key").mockResolvedValue(undefined);
  try {
    parser.feed(bytes("\x1b"), 0);
    const escape = parser.expire(50),
      tail = parser.feed(bytes("[0n"), 51);
    await s.input([...escape, ...tail]);
    expect(key.mock.calls).toEqual([[27], [91], [48], [110]]);
    expect(s.input_parser.due()).toBe(Infinity);
  } finally {
    key.mockRestore();
    viewer.close(s);
  }
});

test("notices keep Unicode while stripping controls and truncating at UTF-8 boundaries", () => {
  const s = controller();
  s.notice("设置 日本語 한국어 Русский\n\x1b\u009b");
  expect(s.message).toBe("设置 日本語 한국어 Русский   ");
  s.notice("界".repeat(200));
  expect(s.message).toBe("界".repeat(170));
  expect(Buffer.byteLength(s.message)).toBeLessThanOrEqual(512);
});

test.each(["typing", "kitty key", "click", "resize", "flourishes off"])(
  "%s finishes the sign-in exit without swallowing input",
  async cause => {
    const s = controller(),
      terminal = new NativeTerminal(s.width, s.height);
    s.receiveSnapshot(folders("/a"));
    s.input_state.attached = true;
    try {
      setSystemTime(new Date(1000));
      s.signin_exit = new signinExit.State(signinExit.capture(terminal.surface(0).surface), 1000);
      await s.input(bytes("\x1b[<35;70;10M"));
      expect(s.signin_exit).not.toBeNull();
      switch (cause) {
        case "typing":
          await s.input(bytes("x"));
          break;
        case "kitty key":
          await s.input(bytes("\x1b[120u"));
          break;
        case "click":
          await s.input(bytes("\x1b[<0;70;10M"));
          break;
        case "resize":
          s.width++;
          break;
        case "flourishes off":
          s.prefs.corgi_intensity = 0;
          break;
      }
      await s.expireInput();
      expect(s.signin_exit).toBeNull();
    } finally {
      terminal.destroy();
      setSystemTime();
      viewer.close(s);
    }
  },
);

test("a sign-in takes the prefix only to detach or to type it", async () => {
  const s = controller(),
    open = spyOn(signin.Signin.prototype, "open").mockResolvedValue(undefined),
    prefix = "\x02",
    detach = String.fromCharCode(bindings.find(s.prefs.preset, { name: "detach" })!.key),
    close = String.fromCharCode(bindings.find(s.prefs.preset, { name: "close" })!.key);
  s.receiveSnapshot(folders("/a"));
  s.input_state.attached = true;
  let flow: signin.Signin | null = null;
  try {
    s.openSignin((host: signin.Host) => (flow = new signin.Signin(true, false, host)));
    const typed = spyOn(flow!, "input").mockResolvedValue(undefined);
    await s.input(Buffer.from(prefix + close));
    expect(s.signin).toBe(flow);
    expect(s.prefix).toBe(false);
    expect(typed).not.toHaveBeenCalled();
    await s.input(Buffer.from(prefix + prefix));
    expect(typed).toHaveBeenCalledWith(Uint8Array.of(prefix.charCodeAt(0)));
    // The prefix as a Kitty keyboard terminal sends it.
    await s.input(Buffer.from(`\x1b[${prefix.charCodeAt(0) + 96};5u` + detach));
    expect(s.input_state.attached).toBe(false);
  } finally {
    s.signin?.close(1);
    open.mockRestore();
    viewer.close(s);
  }
});

test.each([
  ["prefix+alt+d", "\x1bd"],
  ["prefix+ctrl+d", "\x1b[100;5u"],
  ["prefix+ctrl+d", "\x04"],
  ["prefix+f3", "\x1bOR"],
  ["prefix+é", "é"],
  ["prefix+alt+é", "\x1bé"],
])("Setup recognizes %s as one decoded detach chord", async (chord, input) => {
  const s = controller();
  s.receiveSnapshot(folders("/a"));
  s.input_state.attached = true;
  s.prefs.keys = { detach: chord, sidebar: "prefix+alt+y" };
  s.corgi_setup = SetupMenu.open();
  try {
    await s.input(bytes("\x02\x1by"));
    expect(s.input_state.attached).toBe(true);
    expect(s.corgi_setup).not.toBeNull();
    await s.input(bytes("\x02" + input));
    expect(s.input_state.attached).toBe(false);
  } finally {
    viewer.close(s);
  }
});

test.each([
  ["prefix+ø", "ø"],
  ["prefix+alt+d", "\x1bd"],
  ["prefix+f3", "\x1bOR"],
])("sign-in restricts Unicode and modified prefix shortcuts to detach (%s)", async (chord, input) => {
  const s = controller(),
    open = spyOn(signin.Signin.prototype, "open").mockResolvedValue(undefined);
  s.receiveSnapshot(folders("/a"));
  s.input_state.attached = true;
  s.prefs.keys = { sidebar: ["prefix+é", "prefix+alt+é", "prefix+f2"], detach: chord };
  let flow: signin.Signin | null = null;
  try {
    s.openSignin((host: signin.Host) => (flow = new signin.Signin(true, false, host)));
    const typed = spyOn(flow!, "input").mockResolvedValue(undefined),
      perform = spyOn(s, "perform");
    for (const key of ["é", "\x1b[233u", "\x1bé", "\x1bOQ"]) await s.input(bytes("\x02" + key));
    expect(s.prefix).toBe(false);
    expect(s.signin).toBe(flow);
    expect(typed).not.toHaveBeenCalled();
    expect(perform).not.toHaveBeenCalled();
    await s.input(bytes("\x02" + input));
    expect(s.input_state.attached).toBe(false);
    expect(perform).toHaveBeenCalledWith({ name: "detach" });
  } finally {
    s.signin?.close(1);
    open.mockRestore();
    viewer.close(s);
  }
});

test.each([0, 50])(
  "account completion holds the old frame and starts immediately at flourish intensity %i",
  async intensity => {
    const s = controller(),
      open = spyOn(signin.Signin.prototype, "open").mockResolvedValue(undefined),
      launch = spyOn(s, "launchAgent").mockResolvedValue(undefined),
      expire = spyOn(s.model_cache, "expire");
    s.receiveSnapshot(folders("/a"));
    s.prefs.corgi_intensity = intensity;
    let flow: signin.Signin | null = null;
    try {
      setSystemTime(new Date(1000));
      s.openSignin((host: signin.Host) => {
        flow = new signin.Signin(true, false, host);
        flow.provider = "claude";
        flow.name = "work";
        flow.account = "/accounts/work";
        return flow;
      });
      const current = flow!;
      current.resize(s.width, s.height);
      const body = current.body();
      current.child = new NativeTerminal(body.cols, body.rows);
      current.child.feed("Sign-in screen to keep");
      const before = new Writer();
      s.drawSignin(before, null);
      current.work("Signed in. Setting up Claude Code…");
      await current.stopChild();
      const held = new Writer();
      s.drawSignin(held, null);
      expect(held.buffered()).toContain("Sign-in screen to keep");
      expect(held.buffered()).toContain("Setting up Claude Code");
      current.close(0, true, "Account added");
      expect(launch).toHaveBeenCalledWith("claude", "/accounts/work", "Account added");
      // The new login's models are read afresh.
      expect(expire).toHaveBeenCalledTimes(1);
      expect(s.signin).toBeNull();
      expect(s.signin_frame).toBeNull();
      expect(s.added_feedback.label).toBe("Claude Code · work");
      expect(s.signin_exit !== null).toBe(intensity > 0);
      if (intensity > 0) {
        expect(
          s.signin_exit.source.rows
            .flat()
            .map((c: { ch: string }) => c.ch)
            .join(""),
        ).toContain("Sign-in screen to keep");
        setSystemTime(new Date(1000 + signinExit.duration_ms));
        await s.expireInput();
        expect(s.signin_exit).toBeNull();
        expect(s.added_feedback).not.toBeNull();
      }
    } finally {
      s.signin?.close(1);
      open.mockRestore();
      launch.mockRestore();
      setSystemTime();
      viewer.close(s);
    }
  },
);

test.each([
  ["New", 20, "agent_launcher"],
  ["workspace scope", 10, "scope_menu"],
] as const)("%s opens after 150 ms of continuous hover", async (_, x, field) => {
  const s = controller();
  s.receiveSnapshot(folders("/a"));
  s.width = 100;
  s.height = 30;
  s.input_state.attached = true;
  const motion = (x: number, y = 14) => `\x1b[<35;${x + 1};${y + 1}M`;
  try {
    setSystemTime(new Date(1000));
    await s.input(bytes(motion(x)));
    await s.expireInput();
    expect(s[field]).toBeNull();
    setSystemTime(new Date(1149));
    await s.input(bytes(motion(x + 1)));
    await s.expireInput();
    expect(s[field]).toBeNull();
    setSystemTime(new Date(1150));
    await s.expireInput();
    expect(s[field]?.pinned).toBe(false);

    await s.input(bytes(motion(90, 1)));
    await s.expireInput();
    expect(s[field]).toBeNull();
    setSystemTime(new Date(2000));
    await s.input(bytes(motion(x)));
    setSystemTime(new Date(2050));
    // Leaving and returning in one input batch still starts a fresh wait.
    await s.input(bytes(motion(90, 1) + motion(x)));
    setSystemTime(new Date(2150));
    await s.expireInput();
    expect(s[field]).toBeNull();
    setSystemTime(new Date(2200));
    await s.expireInput();
    expect(s[field]?.pinned).toBe(false);

    s.closeMenu();
    setSystemTime(new Date(2500));
    await s.expireInput();
    expect(s[field]).toBeNull();
    // An explicit click still opens immediately after dismissal.
    const click = field === "agent_launcher" ? 26 : x + 1;
    await s.input(bytes(`\x1b[<0;${click};15M\x1b[<0;${click};15m`));
    expect(s[field]?.pinned).toBe(true);
  } finally {
    setSystemTime();
    viewer.close(s);
  }
});

test("moving between hover menus starts a new wait and keyboard opening bypasses it", async () => {
  const s = controller();
  s.receiveSnapshot(folders("/a"));
  s.width = 100;
  s.height = 30;
  s.input_state.attached = true;
  try {
    setSystemTime(new Date(1000));
    await s.input(bytes("\x1b[<35;21;15M"));
    setSystemTime(new Date(1140));
    await s.input(bytes("\x1b[<35;11;15M"));
    setSystemTime(new Date(1150));
    await s.expireInput();
    expect(s.agent_launcher).toBeNull();
    expect(s.scope_menu).toBeNull();
    setSystemTime(new Date(1290));
    await s.expireInput();
    expect(s.scope_menu?.pinned).toBe(false);
    await s.input(bytes("\x02A"));
    expect(s.scope_menu).toBeNull();
    expect(s.agent_launcher?.pinned).toBe(true);
  } finally {
    setSystemTime();
    viewer.close(s);
  }
});

test.each(setupItems)("Escape closes setup from %s", async item => {
  const s = controller();
  s.receiveSnapshot(folders("/a"));
  s.input_state.attached = true;
  const menu = SetupMenu.open();
  menu.item = item;
  menu.openOptions(s.runtime.inference, s.prefs);
  s.corgi_setup = menu;
  try {
    await s.input(bytes("\x1b[27u"));
    expect(s.corgi_setup).toBeNull();
  } finally {
    viewer.close(s);
  }
});

test("Left returns to setup's list while Escape closes an open dropdown", async () => {
  const s = controller();
  s.receiveSnapshot(folders("/a"));
  s.input_state.attached = true;
  const menu = SetupMenu.open();
  menu.item = "clever_corgi";
  menu.openOptions(s.runtime.inference, s.prefs);
  s.corgi_setup = menu;
  try {
    await s.input(bytes("\x1b[D"));
    expect(s.corgi_setup).toBe(menu);
    expect(menu.focus).toBe("list");
    await s.input(bytes("\x1b[C\r"));
    expect(menu.focus).toBe("options");
    await s.input(bytes("\x1b[27u"));
    expect(s.corgi_setup).toBeNull();
  } finally {
    viewer.close(s);
  }
});

test("Clever Corgi's model search takes typing and bracketed paste without changing the selected model", async () => {
  const s = controller();
  s.receiveSnapshot(folders("/a"));
  s.input_state.attached = true;
  const menu = SetupMenu.open();
  menu.item = "clever_corgi";
  menu.openOptions(s.runtime.inference, s.prefs);
  menu.enter(s.runtime.inference, s.prefs);
  s.corgi_setup = menu;
  try {
    await s.input(bytes("luna"));
    await s.input(bytes("\x1b[200~ work\x1b[201~"));
    expect(menu.modelSearch()?.name()).toBe("luna work");
    expect(s.corgi_setup).toBe(menu);
    await s.input(bytes("\x1b[A"));
    expect(menu.modelSearch()?.name()).toBe("luna work");
    await s.input(bytes("\x1b[27u"));
    expect(menu.modelSearch()?.name()).toBe("");
    expect(s.corgi_setup).toBe(menu);
    await s.input(bytes("\x1b[27u"));
    expect(s.corgi_setup).toBeNull();
  } finally {
    viewer.close(s);
  }
});

test("setup previews intensity drags and saves once on release, including outside the modal", async () => {
  const update = spyOn(preferences, "update").mockImplementation(() => {});
  const s = controller();
  s.receiveSnapshot(folders("/a"));
  s.width = 100;
  s.height = 30;
  s.input_state.attached = true;
  s.corgi_setup = SetupMenu.open();
  const menu: SetupMenu = s.corgi_setup;
  menu.item = "ui_style";
  menu.openOptions(s.runtime.inference, s.prefs);
  try {
    let point: { x: number; y: number } | null = null;
    for (let y = 0; y < 30 && !point; y++)
      for (let x = 0; x < 100; x++) {
        const hit = menu.hit(100, 30, x, y, s.runtime.inference, s.prefs);
        if (hit && "intensity" in hit && hit.intensity === 0) {
          point = { x, y };
          break;
        }
      }
    expect(point).not.toBeNull();
    await mouseInput(s, `\x1b[<0;${point!.x + 1};${point!.y + 1}M`);
    expect(menu.previewIntensity(s.prefs)).toBe(0);
    expect(s.prefs.corgi_intensity).toBe(50);
    expect(update).not.toHaveBeenCalled();
    await mouseInput(s, "\x1b[<32;150;35M");
    expect(menu.previewIntensity(s.prefs)).toBe(100);
    expect(update).not.toHaveBeenCalled();
    await mouseInput(s, "\x1b[<0;150;35m");
    expect(s.prefs.corgi_intensity).toBe(100);
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenLastCalledWith({ corgi_intensity: 100 });
    await s.input(bytes("\x1b[H"));
    expect(s.prefs.corgi_intensity).toBe(0);
    expect(update).toHaveBeenCalledTimes(2);
    await s.input(bytes("\x1b[D"));
    expect(menu.focus).toBe("options");
    expect(update).toHaveBeenCalledTimes(2);
    await s.input(bytes("\x1b[27u"));
    expect(s.corgi_setup).toBe(menu);
    expect(menu.focus).toBe("list");
    await s.input(bytes("\x1b[27u"));
    expect(s.corgi_setup).toBeNull();
  } finally {
    update.mockRestore();
    viewer.close(s);
  }
});
/** One workspace per folder, each with one pane, as `session.snapshot` sends them. */
function folders(...cwds: string[]) {
  return {
    workspaces: cwds.map((cwd, i) => ({
      id: i + 1,
      name: cwd,
      cwd,
      model: { nodes: [{ pane: i + 1 }], tabs: [{ id: i + 1, root: 0, title: "" }], revision: 0 },
    })),
    panes: cwds.map((_, i) => ({
      id: i + 1,
      workspace: i + 1,
      tab: i + 1,
      cols: 80,
      rows: 24,
      agent: { provider: null, attention: "none", observation: { completed: 0, read: 0 } },
    })),
    conversations: [],
    headless_sessions: [],
  };
}
/** One workspace on /workspace with no panes. */
function paneless() {
  return {
    workspaces: [{ id: 1, name: "one", cwd: "/workspace", model: { nodes: [], tabs: [], revision: 0 } }],
    panes: [],
    conversations: [],
    headless_sessions: [],
  };
}

test("attention passes over archived workspaces", async () => {
  const s = controller(),
    snapshot: any = folders("/a", "/b", "/c");
  // Archived 2's agent finished first, so attention would otherwise pick it.
  snapshot.workspaces[1].archived = true;
  for (const [i, changed_at] of [
    [1, 10],
    [2, 20],
  ])
    Object.assign(snapshot.panes[i].agent, {
      provider: "claude",
      attention: "finished",
      changed_at,
      observation: { completed: 1, read: 0 },
    });
  s.receiveSnapshot(snapshot);
  try {
    await s.perform({ name: "attention" });
    expect(s.focused()!.id).toBe(3);
    snapshot.panes[2].agent.attention = "none";
    s.receiveSnapshot(snapshot);
    s.focusPane(1);
    await s.perform({ name: "attention" });
    expect([s.focused()!.id, s.message]).toEqual([1, " Nothing needs your attention"]);
  } finally {
    viewer.close(s);
  }
});

test("last tab follows keyboard, mouse and tab menu selection, including shell tabs", async () => {
  const s = controller(),
    snapshot = folders("/a", "/b", "/c");
  snapshot.workspaces[0].model = {
    nodes: [{ pane: 1 }, { pane: 2 }, { pane: 3 }],
    tabs: [1, 2, 3].map((id, root) => ({ id, root, title: "" })),
    revision: 0,
  };
  snapshot.workspaces.splice(1);
  for (const pane of snapshot.panes) pane.workspace = 1;
  s.receiveSnapshot(snapshot);
  s.prefs.preset = "tmux";
  s.input_state.attached = true;
  s.sidebar_open = false;
  try {
    await s.perform({ name: "last-tab" });
    expect(s.message).toBe(" No previous tab in this workspace");
    await s.perform({ name: "tab", value: 3 });
    await s.input(bytes("\x02l"));
    expect(s.focused().id).toBe(1);
    await s.input(bytes("\x02l"));
    expect(s.focused().id).toBe(3);
    const start = s.sidebarView([]).tabX(),
      x = Array.from({ length: s.width - start }, (_, x) => x + start).find(
        x => render.tabAt(s.layoutView(), s.width - start, x - start) === 1,
      )!;
    await s.input(bytes(`\x1b[<0;${x + 1};1M\x1b[<0;${x + 1};1m`));
    expect(s.focused().id).toBe(2);
    await s.perform({ name: "last-tab" });
    expect(s.focused().id).toBe(3);
    s.tab_menu = new TabMenu({ tab: 1, anchor_x: 0 });
    await s.tabMenuAction("rename");
    expect(s.focused().id).toBe(1);
    await s.perform({ name: "last-tab" });
    expect(s.focused().id).toBe(3);
    const model = s.current().model;
    model.close(1);
    s.receiveSnapshot({
      ...snapshot,
      workspaces: [{ ...snapshot.workspaces[0], model: model.toJSON() }],
      panes: snapshot.panes.filter(p => p.id !== 1),
    });
    await s.perform({ name: "last-tab" });
    expect(s.focused().id).toBe(3);
    expect(s.message).toBe(" No previous tab in this workspace");
  } finally {
    viewer.close(s);
  }
});

test("last workspace records pane jumps and notices missing history", async () => {
  const s = controller(),
    snapshot = folders("/a", "/b", "/c");
  s.receiveSnapshot(snapshot);
  s.prefs.preset = "tmux";
  s.input_state.attached = true;
  try {
    await s.perform({ name: "last-workspace" });
    expect(s.message).toBe(" No previous workspace");
    s.focusPane(3);
    await s.input(bytes("\x02L"));
    expect(s.current().id).toBe(1);
    await s.input(bytes("\x02L"));
    expect(s.current().id).toBe(3);
  } finally {
    viewer.close(s);
  }
});

for (const archived of [false, true])
  test(`closing the last active workspace leaves a working create button (archives: ${archived})`, async () => {
    let snapshot: any = folders("/src/app", ...(archived ? ["/src/parked"] : []));
    if (archived) {
      snapshot.workspaces[1].archived = true;
      snapshot.panes[1].dormant = true;
    }
    const sent: any[] = [];
    const s: any = new Controller({
      request: transport(async (op, fields: any) => {
        if (op === "launcher.catalog") return { agents: [], data: { accounts: [], removed: [] } };
        if (op !== "session.command") return snapshot;
        sent.push(fields.command);
        if ("workspace.close" in fields.command)
          snapshot = { ...snapshot, workspaces: snapshot.workspaces.slice(1), panes: snapshot.panes.slice(1) };
        return { result: {} };
      }).request,
    });
    s.receiveSnapshot(snapshot);
    s.input_state.attached = true;
    s.start_folder = "/src/next";
    try {
      await s.perform({ name: "close-workspace" });
      await s.tasks.idle();
      expect(sent).toEqual([{ "workspace.close": { target: 1, close_contents: true } }]);
      expect([s.runtime.workspaces.items.length, s.current().id, s.model().count]).toEqual([archived ? 1 : 0, 0, 0]);
      expect(s.frame()).toContain("Create workspace");
      if (archived) {
        expect(s.frame()).toContain("1 archived");
        await s.perform({ name: "toggle-archived-workspaces" });
        expect(s.frame()).toContain("/src/parked");
      }
      // What needs a workspace asks for one, and what moves between them waits.
      for (const name of ["workspace-next", "workspace-prev", "close-workspace", "edit-workspace", "review"])
        await s.perform({ name });
      expect([s.name_dialog, s.tab_menu, sent.length]).toEqual([null, null, 1]);
      await s.perform({ name: "new" });
      expect(s.agent_launcher).toBeNull();
      expect(s.name_dialog).toBeInstanceOf(newWorkspace.Dialog);
      expect(s.name_dialog.browser.folder()).toBe("/src/next");
      s.dismissName();
      await s.input(bytes("\r"));
      expect(s.name_dialog).toBeInstanceOf(newWorkspace.Dialog);
      s.dismissName();
      const { button, steps } = noWorkspace.layout(s.area())!,
        click = (x: number, y: number) => s.input(bytes(`\x1b[<0;${x + 1};${y + 1}M\x1b[<0;${x + 1};${y + 1}m`));
      await click(button.x + 1, button.y + 1);
      expect(s.name_dialog).toBeInstanceOf(newWorkspace.Dialog);
      s.dismissName();
      // The sketches press the button, but the example's name plays the game.
      await click(steps!.dialog.x + 1, steps!.dialog.y + 1);
      expect([s.name_dialog instanceof newWorkspace.Dialog, s.moonlander]).toEqual([true, null]);
      s.dismissName();
      await click(steps!.names[1].x, steps!.names[1].y);
      expect([s.name_dialog, s.moonlander === null]).toEqual([null, false]);
      s.closeMoonlander();
    } finally {
      viewer.close(s);
    }
  });
test("the button and the sidebar's add button light together while either is chosen", async () => {
  const s = controller();
  s.receiveSnapshot({ workspaces: [], panes: [] });
  s.input_state.attached = true;
  try {
    const lit = palette.call_to_action + "[ + ]";
    expect(s.frame()).toContain(lit);
    s.enterSidebar("workspaces");
    expect(s.frame()).not.toContain(lit);
    const button = noWorkspace.layout(s.area())!.button;
    s.pointer = { x: button.x + 1, y: button.y + 1 };
    expect(s.frame()).toContain(lit);
    // → goes back to the button; Enter in the empty list adds a workspace.
    await s.moveFocus("right");
    expect([s.keyboard, s.name_dialog]).toEqual(["pane", null]);
    s.enterSidebar("workspaces");
    await s.input(bytes("\r"));
    expect([s.keyboard, s.name_dialog instanceof newWorkspace.Dialog]).toEqual(["pane", true]);
  } finally {
    viewer.close(s);
  }
});
test("the tab menu starts a prefix only with the configured prefix key", async () => {
  const s = controller();
  s.prefs = Object.assign(new preferences.Preferences(), { prefix: "ctrl+a" });
  s.tab_menu = new TabMenu({ tab: 1, anchor_x: 0 });
  await s.key(2);
  expect(s.prefix).toBe(false);
  expect(s.tab_menu).not.toBeNull();
  await s.key(1);
  expect(s.prefix).toBe(true);
  expect(s.tab_menu).toBeNull();
});

test.each([
  ["f9", "\x1b[20~", "\x1b[57372u", "\x1b[20~"],
  ["ctrl+space", "\x00", "\x1b[32;5u", "\x00"],
  ["ctrl+\\", "\x1c", "\x1b[92;5u", "\x1c"],
  ["ctrl+a", "\x01", "\x1b[97;5u", "\x01"],
  ["alt+x", "\x1bx", "\x1b[120;3u", "\x1bx"],
  ["é", "é", "\x1b[233u", "é"],
  ["alt+é", "\x1bé", "\x1b[233;3u", "\x1bé"],
  ["X", "X", "\x1b[88;2u", "X"],
  ["f1", "\x1bOP", "\x1b[57364u", "\x1bOP"],
  ["ctrl+t", "\x14", "\x1b[116;5u", "\x14"],
])(
  "custom prefix %s runs shortcuts and types itself twice across keyboard encodings",
  async (prefix, raw, enhanced, typed) => {
    const s = controller();
    s.receiveSnapshot(folders("/a"));
    s.input_state.attached = true;
    s.prefs.prefix = prefix;
    const term = s.focused().terminal,
      perform = spyOn(s, "perform").mockResolvedValue(undefined);
    try {
      await s.input(bytes(raw));
      expect(s.prefix).toBe(true);
      expect(term.pending).toHaveLength(0);
      await s.input(bytes("b"));
      expect(perform).toHaveBeenLastCalledWith({ name: "sidebar" });
      expect(s.prefix).toBe(false);
      perform.mockClear();
      await s.input(bytes(raw + enhanced));
      expect(s.prefix).toBe(false);
      expect(Buffer.from(term.pending).toString()).toBe(typed);
      expect(perform).not.toHaveBeenCalled();
      term.pending = [];
      await s.input(bytes(enhanced + "\x1b[98u"));
      expect(perform).toHaveBeenLastCalledWith({ name: "sidebar" });
      expect(s.prefix).toBe(false);
      expect(term.pending).toHaveLength(0);
    } finally {
      viewer.close(s);
    }
  },
);

test("a doubled function prefix follows the child's keyboard protocol, and paste stays literal", async () => {
  const s = controller();
  s.receiveSnapshot(folders("/a"));
  s.input_state.attached = true;
  s.prefs.prefix = "f9";
  const term = s.focused().terminal;
  term.inner.feed("\x1b[>1u\x1b[?2004h");
  try {
    await s.input(bytes("\x1b[20~\x1b[20~"));
    expect(Buffer.from(term.pending).toString()).toBe("\x1b[20~");
    term.pending = [];
    const paste = "\x1b[200~\x1b[20~b\x1b[201~";
    await s.input(bytes(paste));
    expect(Buffer.from(term.pending).toString()).toBe(paste);
    expect(s.prefix).toBe(false);
  } finally {
    viewer.close(s);
  }
});

test.each([
  ["ctrl+b", "\x02", "\x1b[98;5u"],
  ["ctrl+space", "\x00", "\x1b[32;5u"],
  ["ctrl+\\", "\x1c", "\x1b[92;5u"],
])("a doubled raw %s uses the child's enhanced keyboard protocol", async (prefix, input, expected) => {
  const s = controller();
  s.receiveSnapshot(folders("/a"));
  s.input_state.attached = true;
  s.prefs.prefix = prefix;
  const term = s.focused().terminal;
  term.inner.feed("\x1b[>1u");
  try {
    await s.input(bytes(input + input));
    expect(Buffer.from(term.pending).toString()).toBe(expected);
  } finally {
    viewer.close(s);
  }
});

test.each([
  ["ctrl+b", "\x1b[98;6u"],
  ["tab", "\x1b[105;5u"],
  ["x", "\x1b[120;3u"],
])("unrelated enhanced keys cannot become prefix %s through legacy encoding", async (prefix, input) => {
  const s = controller();
  s.receiveSnapshot(folders("/a"));
  s.input_state.attached = true;
  s.prefs.prefix = prefix;
  try {
    await s.input(bytes(input));
    expect(s.prefix).toBe(false);
    expect(s.focused().terminal.pending.length).toBeGreaterThan(0);
  } finally {
    viewer.close(s);
  }
});

test.each(["\x1b[20~", "\x1b[57372u"])("custom prefixes work over setup and the prompt (%s)", async prefix => {
  const s = controller();
  s.receiveSnapshot(folders("/a"));
  s.input_state.attached = true;
  s.prefs.prefix = "f9";
  try {
    await s.input(bytes(prefix + " "));
    expect(s.prompt.open).toBe(true);
    await s.input(bytes(prefix + " "));
    expect(s.prompt.open).toBe(false);
    s.openSetup();
    await s.input(bytes(prefix + "q"));
    expect(s.input_state.attached).toBe(false);
  } finally {
    viewer.close(s);
  }
});

test.each(["é", "🐶"])("a doubled Unicode prefix %s types complete text into the prompt", async prefix => {
  const s = controller();
  s.receiveSnapshot(folders("/a"));
  s.input_state.attached = true;
  s.prefs.prefix = prefix;
  const key = spyOn(s.prompt, "key");
  try {
    await s.input(bytes(prefix + " " + prefix + prefix));
    expect(s.prompt.open).toBe(true);
    expect(s.prefix).toBe(false);
    expect(key.mock.calls.map(call => call[0])).toEqual(Array.from(bytes(prefix)));
    expect(s.focused().terminal.pending).toHaveLength(0);
  } finally {
    viewer.close(s);
  }
});

test("UTF-8 continuation bytes never arm the setup prefix", async () => {
  const s = controller();
  s.receiveSnapshot(folders("/a"));
  s.input_state.attached = true;
  s.prefs.prefix = "©";
  s.openSetup();
  try {
    await s.input(bytes("é"));
    expect(s.corgi_setup.after_prefix).toBe(false);
    await s.input(bytes("©"));
    expect(s.corgi_setup.after_prefix).toBe(true);
    await s.input(bytes("q"));
    expect(s.input_state.attached).toBe(false);
  } finally {
    viewer.close(s);
  }
});

test.each([
  ["setup", "`", "`"],
  ["setup", "²", "²"],
  ["setup", "`", "\x1b[96u"],
  ["launcher", "`", "`"],
  ["launcher", "`", "\x1b[96u"],
])("%s fields receive printable prefix %s as text (%s)", async (host, prefix, input) => {
  const s = controller();
  s.receiveSnapshot(folders("/a"));
  s.input_state.attached = true;
  s.prefs.prefix = prefix;
  try {
    if (host === "setup") {
      s.openSetup();
      s.corgi_setup.editing = Dialog.init({ agent_command: 0 }, "");
      await s.input(bytes(input + input));
      expect(s.corgi_setup.editing.name()).toBe(prefix + prefix);
      expect(s.corgi_setup.after_prefix).toBe(false);
    } else {
      s.openLauncher(true);
      s.agent_launcher.worktree.open(null, "/a");
      await s.input(bytes(input + input));
      expect(s.agent_launcher.worktree.field.name()).toBe(prefix + prefix);
      expect(s.agent_launcher.prefix).toBe(false);
    }
    expect(s.focused().terminal.pending).toHaveLength(0);
  } finally {
    viewer.close(s);
  }
});

test("a control prefix can still detach while editing a setup field", async () => {
  const s = controller();
  s.receiveSnapshot(folders("/a"));
  s.input_state.attached = true;
  try {
    s.openSetup();
    s.corgi_setup.editing = Dialog.init({ agent_command: 0 }, "");
    await s.input(bytes("\x02q"));
    expect(s.input_state.attached).toBe(false);
  } finally {
    viewer.close(s);
  }
});

test("the full-screen help covers the panes, a prefix alone does not", () => {
  const s = controller();
  expect(s.coversPanes()).toBe(false);
  s.beginPrefix();
  expect(s.coversPanes()).toBe(false);
  s.openHelp();
  expect(s.coversPanes()).toBe(true);
  s.closeMenu();
  expect(s.coversPanes()).toBe(false);
});

test("a paste goes to the field that owned the keyboard when it began", async () => {
  const s = controller();
  s.input_state.attached = true;
  s.name_dialog = Dialog.init({ rename: 1 }, "");
  await s.input(bytes("\x1b[200~ab\x1b[201~"));
  expect(s.name_dialog.name()).toBe("ab");
  expect(s.input_state.paste).toBeNull();
  // The launcher takes keys before a dialog it was opened over.
  s.agent_launcher = new LauncherMenu({ workspace: 1, last: "codex", pinned: true });
  s.agent_launcher.manage();
  expect(s.pasteTarget()).toBe("discard");
  s.agent_launcher.manager.key(47, s.agent_launcher.manageModel());
  expect(s.pasteTarget()).toBe("launcher");
  s.agent_launcher.managing = false;
  expect(s.pasteTarget()).toBe("discard");
  s.agent_launcher = null;
  s.name_dialog = null;
  s.beginPrefix();
  expect(s.pasteTarget()).toBe("discard");
});

test.each([false, true])("large pane pastes arrive in chunks (bracketed: %s)", async bracketed => {
  const s = controller();
  s.receiveSnapshot(folders("/a"));
  s.input_state.attached = true;
  const term = s.focused().terminal,
    sent = spyOn(term, "send"),
    payload = "hé🐶\t\r\n\x02".repeat(8192);
  if (bracketed) term.inner.feed("\x1b[?2004h");
  try {
    await s.input(bytes(`\x1b[200~${payload}\x1b[201~z`));
    expect(Buffer.from(term.pending).toString()).toBe(bracketed ? `\x1b[200~${payload}\x1b[201~z` : payload + "z");
    expect(sent.mock.calls.length).toBeGreaterThan(2);

    expect(s.input_state.paste).toBeNull();
    expect(s.input_parser.due()).toBe(Infinity);
    expect(s.prefix).toBe(false);
  } finally {
    sent.mockRestore();
    viewer.close(s);
  }
});

test.each([false, true])("pasted escapes stay literal through the input pipeline (pipeline: %s)", async pipeline => {
  const payload = "first\rsecond\x1d\x1b[200~\x1b[20\x1b[0n\x1b",
    data = bytes(`\x1b\x1b[200~${payload}\x1b[201~z`);
  for (let split = 0; split <= data.length; split++) {
    const s = controller(),
      probe = new terminal_info.Probe(),
      parser = new terminalInput.Parser();
    s.receiveSnapshot(folders("/a"));
    s.input_state.attached = true;
    const term = s.focused().terminal;
    term.inner.feed("\x1b[?2004h");
    try {
      for (const chunk of [data.subarray(0, split), data.subarray(split)]) {
        if (pipeline) {
          await s.input(parser.feed(chunk).filter(input => !probe.accept(input)));
        } else await s.input(chunk);
      }
      expect(Buffer.from(term.pending)).toEqual(Buffer.from(data));
      expect(s.input_state.paste).toBeNull();
      expect(s.input_parser.due()).toBe(Infinity);
      expect(s.prefix).toBe(false);
    } finally {
      viewer.close(s);
    }
  }
});

test("paste markers and UTF-8 survive every read boundary", async () => {
  const data = bytes("x\x1b[200~hé🐶\r\nok\x1b[201~y");
  for (let split = 1; split < data.length; split++) {
    const s = controller();
    s.receiveSnapshot(folders("/a"));
    s.input_state.attached = true;
    try {
      await s.perform({ name: "prompt" });
      await s.input(data.subarray(0, split));
      await s.input(data.subarray(split));
      expect(s.prompt.area.text).toBe("xhé🐶\noky");
      expect(s.input_state.paste).toBeNull();
      expect(s.input_parser.due()).toBe(Infinity);
      expect(s.focused().terminal.pending).toEqual([]);
    } finally {
      viewer.close(s);
    }
  }
});

test.each(["", "\x1b"])("a paste terminator waits across delayed reads after %j", async tail => {
  const s = controller();
  s.input_state.attached = true;
  s.name_dialog = Dialog.init({ rename: 1 }, "");
  try {
    setSystemTime(new Date(1000));
    await s.input(bytes("\x1b[200~a" + tail));
    for (const byte of bytes("\x1b[201~")) {
      await s.input(Uint8Array.of(byte));
      setSystemTime(new Date(Date.now() + 2000));
      await s.expireInput();
    }
    await s.input(bytes("b"));
    expect(s.name_dialog.name()).toBe("ab");
    expect(s.input_state.paste).toBeNull();
    expect(s.input_parser.due()).toBe(Infinity);
  } finally {
    setSystemTime();
    viewer.close(s);
  }
});

test("paste chunks keep their pane when a dialog opens and stop if the pane closes", async () => {
  const s = controller();
  s.receiveSnapshot(folders("/a"));
  s.input_state.attached = true;
  const term = s.focused().terminal;
  try {
    await s.input(bytes("\x1b[200~first"));
    s.name_dialog = Dialog.init({ rename: 1 }, "");
    await s.input(bytes(" second\x1b[A\x1b[O\x1b[<0;1;1M"));
    expect(Buffer.from(term.pending).toString()).toBe("first second\x1b[A\x1b[O\x1b[<0;1;1M");
    expect(s.input_state.watched).toBe(true);
    expect(s.name_dialog.name()).toBe("");
    s.receiveSnapshot(folders());
    s.name_dialog = Dialog.init({ rename: 2 }, "");
    await s.input(bytes("discarded\x1b[201~typed"));
    expect(s.name_dialog.name()).toBe("typed");
    expect(s.input_state.paste).toBeNull();
  } finally {
    viewer.close(s);
  }
});

test("discarded paste chunks cannot invoke shortcuts", async () => {
  const s = controller();
  s.input_state.attached = true;
  const key = spyOn(s, "key").mockResolvedValue(undefined),
    mouse = spyOn(s, "mouse").mockResolvedValue(undefined),
    payload = "\x02c\r\x1b[A\x1b[O\x1b[<0;1;1Mé🐶".repeat(2048);
  try {
    await s.input(bytes(`\x1b[200~${payload}\x1b[201~z`));
    expect(key.mock.calls).toEqual([[122]]);
    expect(mouse).not.toHaveBeenCalled();
    expect(s.input_state.watched).toBe(true);
    expect(s.input_state.paste).toBeNull();
    expect(s.input_parser.due()).toBe(Infinity);
  } finally {
    key.mockRestore();
    mouse.mockRestore();
    viewer.close(s);
  }
});

test("keys stay on the name while the folder field doesn't fit", async () => {
  const s = controller();
  s.input_state.attached = true;
  const d = new newWorkspace.Dialog(
    newWorkspace.Browser.init(
      "/a",
      new newWorkspace.Reader({ home: "/home", ask: async () => ({ folders: ["b"] }), lost: () => false }),
    ),
  );
  s.name_dialog = d;
  s.height = 12;
  await s.input(bytes("\tx"));
  expect(d.browser.focused).toBe(false);
  expect(d.name()).toBe("ax");
  s.height = 30;
  await s.input(bytes("\ty"));
  expect(d.browser.field.raw()).toBe("/a/y");
});

test("a remote machine's new workspace starts at its home, and Escape while it makes the folder cancels", async () => {
  const commands: unknown[] = [];
  let made = () => {};
  const machine = new Machine(
    {
      request: transport(async (op, fields: any) => {
        switch (op) {
          case "folder.list":
            return { folders: [], home: "/home/me" };
          case "folder.find":
            return { deepest: null };
          case "folder.open":
            await new Promise<void>(resolve => (made = resolve));
            return { opened: { path: fields.path } };
          case "session.command":
            commands.push(fields.command);
            return { result: protocol.emptyResult() };
        }
        return {};
      }).request,
    },
    "atlas",
    true,
  );
  const s: any = new Controller(machine);
  try {
    // Without a workspace there, not at the viewer's own folder.
    s.beginWorkspace(null);
    expect(s.name_dialog.browser.field.raw()).toBe("~/");
    s.finishName(true);
    s.finishName(false);
    made();
    await s.tasks.idle();
    expect(commands).toEqual([]);
    expect(s.name_dialog).toBeNull();
  } finally {
    viewer.close(s);
  }
});

test("a paste read from the host clipboard goes where a paste would", async () => {
  const clipboard = Object.assign(new hostClipboard.State(), { support: "on" });
  const s = controller();
  s.host.clipboard = clipboard;
  s.name_dialog = Dialog.init({ rename: 1 }, "");
  // Text is read for the dialog; an image has nowhere to go.
  await s.pasteEvent("image/png text/plain");
  expect(s.paste_target).toBe("name");
  expect(clipboard.out.endsWith(";dGV4dC9wbGFpbg==\x1b\\")).toBe(true);
  await s.pasteResult({ text: "a\x03b" });
  expect(s.name_dialog.name()).toBe("a b");
  expect(s.paste_target).toBeNull();
  clipboard.reading = null;
  await s.pasteEvent("image/png");
  expect(s.message).toBe(hostClipboard.Failure.message("not_pane"));
  // Text that could end a bracketed paste is refused, as Ghostty would.
  s.paste_target = "name";
  await s.pasteResult({ text: "x\x1b[201~y" });
  expect(s.name_dialog.name()).toBe("a b");
});

test("an image pasted into the prompt becomes a chip, from the terminal or this machine's clipboard", async () => {
  const clipboard = Object.assign(new hostClipboard.State(), { support: "on", folder: "/tmp/paste" });
  const s = controller();
  s.receiveSnapshot(folders("/a"));
  s.input_state.attached = true;
  s.host.clipboard = clipboard;
  const read = spyOn(promptAttach, "clipboardImage").mockResolvedValue("/tmp/paste/a.png"),
    dir = mkdtempSync(join(tmpdir(), "corgi-drop-"));
  try {
    await s.perform({ name: "prompt" });
    // A terminal that sends paste events hands the image over.
    await s.pasteEvent("image/png");
    expect(s.paste_target).toBe("prompt");
    await s.pasteResult({ path: "/tmp/paste/b.jpg" });
    expect(s.prompt.attached()).toEqual(["shell", "Image 1"]);
    // Ctrl+V, or the Cmd+V Ghostty passes on with no text, reads it here.
    await s.input(bytes("\x16"));
    expect(read).toHaveBeenCalledWith("/tmp/paste", expect.any(Number));
    expect(s.prompt.attached()).toEqual(["shell", "Image 1", "Image 2"]);
    read.mockResolvedValue(null);
    await s.input(bytes("\x1b[118;9u"));
    expect(s.message).toBe("No image on the clipboard");
    // A dropped image file pastes its path, which goes as the image.
    writeFileSync(join(dir, "drop.png"), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    await s.input(bytes(`\x1b[200~${join(dir, "drop.png")}\x1b[201~`));
    expect(s.prompt.attached()).toEqual(["shell", "Image 1", "Image 2", "Image 3"]);
    // Over SSH, this machine's clipboard isn't the user's.
    s.remote_links = true;
    await s.input(bytes("\x16"));
    expect(s.message).toBe("Over SSH, images paste only from terminals that send them");
  } finally {
    read.mockRestore();
    rmSync(dir, { recursive: true, force: true });
    viewer.close(s);
  }
});

test("a remote paste card cannot follow a pane ID onto the local machine", async () => {
  const s = controller(),
    local = s.machine,
    remote = workMachine();
  s.receiveSnapshot(folders("/local"));
  s.adopt(remote);
  s.receiveSnapshot(folders("/remote"), remote);
  s.input_state.attached = true;
  s.host.clipboard = Object.assign(new hostClipboard.State(), { support: "unsupported" });
  remote.remote_links = true;
  try {
    s.switchMachine(remote);
    await s.input(bytes("\x1b[118;9u"));
    expect(s.paste_card?.pane).toBe(1);
    s.switchMachine(local);
    expect(s.focused()?.id).toBe(1);
    expect(s.paste_card).toBeNull();
    await s.input(bytes("\x1b[118;9u"));
    expect(s.paste_card).toBeNull();
  } finally {
    s.switchMachine(local);
    remote.runtime.destroy();
    viewer.close(s);
  }
});

test("esc closes the paste card and does nothing else; a click or another key also closes it", async () => {
  expect(cardEffect("\x1b[27u")).toBe("dismiss");
  expect(cardEffect("\x1b[<0;5;5M")).toBe("close");
  expect(cardEffect("\x1b[<64;5;5M")).toBe("close");
  expect(cardEffect("\x1b[<35;5;5M")).toBe("keep");
  expect(cardEffect("\x1b[<0;5;5m")).toBe("keep");
  expect(cardEffect("\x1b[I")).toBe("keep");
  expect(cardEffect("\x1b[A")).toBe("close");
  const s = controller();
  s.paste_card = { pane: 1, notice: {}, pressed: false, copied: false };
  await s.key(27);
  expect(s.paste_card).toBeNull();
});

test("Esc or Backspace with nothing typed leaves the launcher's search, then Esc closes the launcher", async () => {
  const s = controller();
  s.receiveSnapshot(folders("/a"));
  s.input_state.attached = true;
  s.agent_launcher = new LauncherMenu({ workspace: 1, selected: "codex", last: "codex", pinned: true });
  const view = s.agent_launcher.resume_view;
  // A conversation elsewhere: the search here finds nothing to pick.
  s.agent_launcher.history = {
    pending: false,
    entries: [launcherResume.historyEntry({ provider: "claude", session: "x", title: "Elsewhere", cwd: "/b" })],
  };
  view.focused = true;
  view.startSearch();
  view.query = Dialog.init({ pane: 0 }, "ab");
  await s.key(27);
  // Esc leaves the search, query and all, for the newest few it began from.
  expect(s.agent_launcher).not.toBeNull();
  expect([view.searching, view.expanded, view.query.name()]).toEqual([false, false, ""]);
  // Backspace edits the query, and with nothing left leaves the search.
  view.startSearch();
  await s.key(120);
  expect(view.query.name()).toBe("x");
  await s.key(127);
  expect(view.searching).toBe(true);
  await s.key(127);
  expect([view.searching, view.expanded]).toEqual([false, false]);
  // Moving with nothing to pick keeps the keyboard in the search.
  view.startSearch();
  await s.input(bytes("\x1b[B"));
  await s.input(bytes("\x1b[A"));
  expect([view.searching, view.focused]).toEqual([true, true]);
  await s.key(27);
  // From the expanded list, leaving the search goes back to it.
  view.expand();
  view.startSearch();
  await s.key(27);
  expect([view.searching, view.expanded]).toEqual([false, true]);
  await s.key(27);
  expect(view.expanded).toBe(false);
  await s.key(27);
  expect(s.agent_launcher).toBeNull();
});

test.each([false, true])("a failed fallback terminal keeps the empty launcher attached (search: %s)", async search => {
  const commands: unknown[] = [];
  const s = new Controller(
    transport(async (op, fields) => {
      if (op === "session.command") {
        commands.push(fields);
        throw Error("ShellNotFound");
      }
      if (op === "viewer.sync") return { viewer_protocol: protocol.viewer_version, detach: true };
      throw Error("UnexpectedRequest");
    }),
  );
  s.receiveSnapshot(paneless());
  s.input_state.attached = true;
  s.agent_launcher = new LauncherMenu({ workspace: 1, cwd: "/other-checkout", pinned: true });
  try {
    if (search) {
      Object.assign(s.agent_launcher.resume_view, {
        focused: true,
        searching: true,
        query: Dialog.init({ pane: 0 }, "ab"),
      });
      await s.input(bytes("\x1b[27u"));
      expect(s.agent_launcher.resume_view.query.name()).toBe("");
      expect(commands).toEqual([]);
    }
    await s.input(bytes("\x1b[27u"));
    expect(commands).toEqual([
      { command: { "pane.create": { workspace: 1, cwd: "/workspace", command: null, title: "" } } },
    ]);
    expect(s.agent_launcher?.pinned).toBe(true);
    await s.tasks.idle();
    expect(s.message).toBe("ShellNotFound");
    expect(await viewer.sync(s, { seq: 0n }, false)).toBe(true);
  } finally {
    viewer.close(s);
  }
});

test.each([false, true])("empty viewers ignore the legacy detach flag (%s)", async detach => {
  const s = new Controller(transport(async () => ({ viewer_protocol: protocol.viewer_version, detach })));
  s.receiveSnapshot(paneless());
  s.input_state.attached = true;
  try {
    expect(await viewer.sync(s, { seq: 0n }, false)).toBe(true);
    await s.perform({ name: "detach" });
    expect(await viewer.sync(s, { seq: 0n }, false)).toBe(false);
  } finally {
    viewer.close(s);
  }
});

test("the launcher reopens on the row from before a terminal", async () => {
  const { s } = recording(folders("/src/app"));
  s.launch_previews.preview = agentLauncher.preview({ pending: false });
  s.launch_previews.cwd = "/src/app";
  s.openLauncher(true);
  s.agent_launcher.selected = "claude";
  s.closeLauncher();
  s.openLauncher(true);
  await s.key("t".charCodeAt(0));
  expect(s.agent_launcher).toBeNull();
  s.openLauncher(true);
  expect(s.agent_launcher.selected).toBe("claude");
  // Leaving it on the terminal row doesn't stick either.
  s.agent_launcher.selected = "terminal";
  s.closeLauncher();
  s.openLauncher(true);
  expect(s.agent_launcher.selected).toBe("claude");
});

test("a fork's name is its title marked as a fork, cut to fit", () => {
  expect(forkName("refactor")).toBe("refactor (fork)");
  const long = forkName("x".repeat(72) + "⑂⑂");
  expect(long).toBe("x".repeat(72) + " (fork)");
  expect(Buffer.from(long).toString()).toBe(long);
});

test("a refused rename says why, naming a busy agent's provider", () => {
  const remove = sim.register();
  try {
    expect(agentMessage("AgentBusy", "", agent({ provider: sim.sim }))).toBe(
      " Sim is busy: rename it once its input box is empty",
    );
    expect(agentMessage("AgentBusy", "", undefined)).toBe(" This agent is busy: rename it once its input box is empty");
    expect(agentMessage("RenameUnavailable", "", undefined)).toBe(" This agent can't be renamed from outside");
    expect(agentMessage("NoConversation", "", undefined)).toBe(" This agent has no conversation yet");
    expect(agentMessage("InvalidName", "", undefined)).toBe(" Names are one line of up to 80 characters");
    expect(agentMessage("Timeout", " Could not rename this agent", undefined)).toBe(" Could not rename this agent");
  } finally {
    remove();
  }
});

test("Copy details names the harness, session, id and paths, leaving out what isn't known", () => {
  const pane = (label: string, fields: object) => ({ label, cwd: "/repo/sub", agent: agent(fields) }) as Pane;
  const claude = pane("", {
    provider: "claude",
    name: "fix sidebar hover",
    session: "0b8e1c2a",
    cwd: "/repo",
    transcript: "/home/u/.claude/projects/-repo/0b8e1c2a.jsonl",
  });
  expect(breadcrumbs(claude)).toBe(
    [
      "harness: Claude Code",
      "session: fix sidebar hover",
      "id: 0b8e1c2a",
      "cwd: /repo",
      "transcript: /home/u/.claude/projects/-repo/0b8e1c2a.jsonl",
    ].join("\n"),
  );
  // A pane's own name wins; the pane's folder stands in for the agent's.
  expect(breadcrumbs(pane("review", { provider: "codex", name: "thread", session: "019a" }))).toBe(
    ["harness: Codex", "session: review", "id: 019a", "cwd: /repo/sub"].join("\n"),
  );
});

test("an agent's menu leaves Review changes out outside git, even when git answers after it opens", async () => {
  const s = controller();
  s.receiveSnapshot(pair());
  let answer = (_root: string | null) => {};
  const changed = s.review_summaries.changed;
  s.review_summaries = new summaries.Summaries(
    () => new Promise(resolve => (answer = root => resolve({ root, runs: [] }))),
  );
  s.review_summaries.changed = changed;
  const items = () => s.tab_menu.entries().map((entry: any) => entry.item);
  try {
    await s.openAgentMenu(1, 0, 0);
    await s.tasks.idle();
    expect(s.tab_menu.highlightedItem()).toBe("review");
    answer(null);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(items()).not.toContain("review");
    expect(s.tab_menu.highlightedItem()).toBe("copy-details");
    // Known before it opens, the row is never there.
    s.closeMenu();
    await s.openAgentMenu(1, 0, 0);
    await s.tasks.idle();
    expect(items()).not.toContain("review");
    // The menu checks again, so after `git init` the row comes back.
    answer("/a");
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(items()).toContain("review");
    expect(s.tab_menu.highlightedItem()).toBe("copy-details");
  } finally {
    viewer.close(s);
  }
});

test("Copy details stays available before the session is identified", async () => {
  const s = controller();
  s.receiveSnapshot(pair());
  s.review_summaries.ask = () => {};
  try {
    expect(s.pane(1).agent.session).toBe("");
    await s.openAgentMenu(1, 0, 0);
    await s.tasks.idle();
    expect(s.tab_menu.off.has("copy-details")).toBe(false);
    expect(breadcrumbs(s.pane(1))).toBe("harness: Claude Code\nsession: agent 1");
  } finally {
    viewer.close(s);
  }
});

test("an agent marked unread stays unread in view until focus moves onto it", async () => {
  const sent: [string, any][] = [];
  const s: any = new Controller({
    request: transport(async (op, fields) => {
      sent.push([op, fields]);
      return { ok: true };
    }).request,
  });
  const seen = () => {
    const snapshot = pair();
    for (const p of snapshot.panes) p.agent.observation = { completed: 1, read: 1 };
    return snapshot;
  };
  /** The daemon's snapshot once pane `id` is marked unread. */
  const marked = (id: number) => {
    const snapshot = seen();
    Object.assign(snapshot.panes[id - 1].agent, { attention: "finished", observation: { completed: 1, read: 0 } });
    return snapshot;
  };
  const acknowledged = async () => {
    sent.length = 0;
    await viewer.presented(s);
    return sent.filter(([op]) => op === "pane.acknowledge").map(([, fields]) => fields.pane);
  };
  s.receiveSnapshot(seen());
  try {
    s.focusPane(1);
    s.tab_menu = new TabMenu({ tab: 2, agent: true, anchor_x: 0 });
    await s.tabMenuAction("mark-unread");
    await s.tasks.idle();
    expect(sent.at(-1)).toEqual(["pane.mark_unread", { pane: 2, binding: 0n, conversation: 0, session: "" }]);
    s.receiveSnapshot(marked(2));
    expect(await acknowledged()).toEqual([]);
    s.focusPane(2);
    expect(await acknowledged()).toEqual([2]);
    // Marked while focused, it waits for focus to leave and come back.
    s.tab_menu = new TabMenu({ tab: 2, agent: true, anchor_x: 0 });
    await s.tabMenuAction("mark-unread");
    await s.tasks.idle();
    s.receiveSnapshot(marked(2));
    expect(await acknowledged()).toEqual([]);
    s.focusPane(1);
    expect(await acknowledged()).toEqual([]);
    s.focusPane(2);
    expect(await acknowledged()).toEqual([2]);
    // Out of view, the mark is let go; showing the pane again reads it.
    s.tab_menu = new TabMenu({ tab: 1, agent: true, anchor_x: 0 });
    await s.tabMenuAction("mark-unread");
    await s.tasks.idle();
    s.receiveSnapshot(marked(1));
    s.switchWorkspace(2);
    await acknowledged();
    expect(s.marked_unread.size).toBe(0);
  } finally {
    viewer.close(s);
  }
});

test("edit workspace opens the current workspace's menu centered in its row, and r renames it", async () => {
  const s = controller();
  s.receiveSnapshot(folders("/a", "/b"));
  try {
    s.sidebar_open = false;
    await s.perform({ name: "edit-workspace" });
    expect([s.tab_menu?.anchor_x, s.tab_menu?.anchor_y]).toEqual([36, 1]);
    s.sidebar_open = true;
    s.navigation.workspace_id = 2;
    await s.perform({ name: "edit-workspace" });
    expect(s.tab_menu?.workspace).toBe(true);
    expect(s.tab_menu?.tab).toBe(2);
    expect(s.tab_menu?.entries().map((e: Row) => e.label)).toEqual([
      "Rename",
      "Change folder",
      "Archive workspace",
      "Close",
    ]);
    expect([s.tab_menu?.anchor_x, s.tab_menu?.anchor_y]).toEqual([0, 6]);
    await s.key(114);
    expect(s.tab_menu).toBeNull();
    expect(s.name_dialog).toBeNull();
    expect(s.inline_rename?.target).toBe(viewerRef.workspace(s.machine.id, 2));
    expect(s.inline_rename.drawer).toBe(false);
  } finally {
    viewer.close(s);
  }
});

test("change folder works in a terminal too short for the folder list", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "corgi-change-folder-")));
  mkdirSync(join(root, "app/next"), { recursive: true });
  const snapshot: any = folders(join(root, "app"));
  snapshot.workspaces[0].name = "app";
  const { s, sent: commands } = recording(snapshot);
  s.height = 12;
  try {
    s.tab_menu = new TabMenu({ tab: 1, workspace: true, anchor_x: 0 });
    await s.tabMenuAction("change-folder");
    expect(s.frame()).toContain("Change folder");
    await s.input(bytes("\tnext\r"));
    await s.settle();
    expect(commands).toEqual([{ "workspace.edit": { target: 1, name: "next", cwd: join(root, "app/next") } }]);
  } finally {
    viewer.close(s);
    rmSync(root, { recursive: true, force: true });
  }
});

test("a workspace menu shows its folder's control characters as ?", async () => {
  const { s } = recording(folders("/src/a\nb"));
  try {
    await s.perform({ name: "edit-workspace" });
    expect(s.tab_menu.details.get("change-folder").runs).toEqual([["/src/a?b", "faint"]]);
  } finally {
    viewer.close(s);
  }
});

test("change folder browses from the workspace's folder and moves it there", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "corgi-change-folder-")));
  for (const dir of ["app/next", "other"]) mkdirSync(join(root, dir), { recursive: true });
  const snapshot: any = folders(join(root, "app"), join(root, "other"));
  snapshot.workspaces[0].name = "app";
  snapshot.workspaces[1].name = "custom";
  const { s, sent: commands } = recording(snapshot);
  /** Waits for the dialog's reads of this disk. */
  const read = async () => {
    for (let i = 0; i < 400 && s.name_dialog?.browser.reading; i++) await Bun.sleep(5);
  };
  try {
    await s.perform({ name: "edit-workspace" });
    expect(s.tab_menu.details.get("change-folder").runs).toEqual([[join(root, "app"), "faint"]]);
    await s.key(102);
    await read();
    const d = s.name_dialog;
    expect(d).toBeInstanceOf(newWorkspace.Dialog);
    expect([d.moving, d.browser.focused, d.browser.folder(), d.browser.entries]).toEqual([
      1,
      true,
      join(root, "app"),
      ["next"],
    ]);
    // A name that is its folder's follows the folder.
    await s.input(bytes("next"));
    expect(d.name()).toBe("next");
    await s.input(bytes("\r"));
    await s.settle();
    expect(commands).toEqual([{ "workspace.edit": { target: 1, name: "next", cwd: join(root, "app/next") } }]);
    expect(s.name_dialog).toBeNull();
    // A name of its own stays.
    s.tab_menu = new TabMenu({ tab: 2, workspace: true, anchor_x: 0 });
    await s.tabMenuAction("change-folder");
    await read();
    await s.input(bytes("\x1b[D"));
    await read();
    expect(s.name_dialog.browser.folder()).toBe(join(root, "other"));
    await s.input(bytes("\x1b[A"));
    expect(s.name_dialog.browser.folder()).toBe(join(root, "app"));
    await s.input(bytes("\r"));
    await s.settle();
    expect(commands.at(-1)).toEqual({ "workspace.edit": { target: 2, name: "custom", cwd: join(root, "app") } });
  } finally {
    viewer.close(s);
    rmSync(root, { recursive: true, force: true });
  }
});

test("open shows the workspace already on that folder", async () => {
  const s = controller();
  s.receiveSnapshot(folders("/a", "/b"));
  try {
    await s.perform({ name: "open", value: "/b" });
    await s.tasks.idle();
    expect(s.current().id).toBe(2);
    await expect(s.perform({ name: "open", value: "b" })).rejects.toThrow("InvalidDirectory");
  } finally {
    viewer.close(s);
  }
});

test("a new viewer scrolls the agent list where the last one left the same list", () => {
  const update = spyOn(preferences, "update").mockImplementation(() => {});
  const s = controller();
  s.receiveSnapshot(folders("/a", "/b"));
  try {
    s.navigation.workspace_id = 2;
    s.prefs.agent_scroll = { workspace: 1, offset: 3 };
    s.restoreAgentScroll();
    expect(s.agentOffset().get()).toBe(0);
    s.prefs.agent_scroll = { workspace: 2, offset: 3 };
    s.restoreAgentScroll();
    expect(s.agentOffset().get()).toBe(3);
    s.saveAgentScroll();
    expect(update).not.toHaveBeenCalled();
    s.agentOffset().set(5);
    s.saveAgentScroll();
    expect(update).toHaveBeenLastCalledWith({ agent_scroll: { workspace: 2, offset: 5 } });
    // The "All" list keeps its own scroll.
    s.prefs.sidebar_render = "dual_all";
    s.prefs.sidebar_sorts = { dual_all: "manual" };
    s.restoreAgentScroll();
    expect(s.agentOffset().get()).toBe(0);
    s.saveAgentScroll();
    expect(update).toHaveBeenLastCalledWith({ agent_scroll: { workspace: null, offset: 0 } });
  } finally {
    update.mockRestore();
    viewer.close(s);
  }
});

test("open adds a workspace for a folder no workspace is on", async () => {
  const commands: any[] = [];
  let snapshot = folders("/a");
  const s = new Controller({
    request: transport(async (op, fields) => {
      if (op === "launcher.catalog") return { agents: [], data: { accounts: [], removed: [] } };
      if (op !== "session.command") return snapshot;
      commands.push(protocol.decode("session.command", fields).command);
      snapshot = folders("/a", "/b");
      return { result: { pane: 2, workspace: 2 } };
    }).request,
  });
  s.receiveSnapshot(snapshot);
  try {
    await s.perform({ name: "open", value: "/b" });
    await s.tasks.idle();
    expect(commands).toEqual([{ "workspace.create": { name: "", cwd: "/b" } }]);
    expect(s.current().id).toBe(2);
  } finally {
    viewer.close(s);
  }
});

test("a new workspace goes on the machine its dialog chose, which the viewer then shows", async () => {
  const s = controller(async op => {
    if (op === "launcher.catalog") return { agents: [], data: { accounts: [], removed: [] } };
    throw Error("UnexpectedRequest");
  });
  const sent: unknown[] = [];
  const other = new Machine(
    {
      request: transport(async (op, fields: any) => {
        switch (op) {
          case "folder.list":
            return { folders: ["infra"], home: "/home/w" };
          case "folder.find":
            return { deepest: { path: fields.path, found: { kind: "folder", size: 0, modified: 0 } } };
          case "folder.open":
            sent.push({ [op]: fields.path });
            return { opened: { path: fields.path } };
          case "session.command":
            sent.push(fields.command);
            return { result: { workspace: 4 } };
          default:
            return folders("/w");
        }
      }).request,
    },
    "work",
    true,
  );
  s.adopt(other);
  s.receiveSnapshot(folders("/a"));
  s.input_state.attached = true;
  const chosen: [string, unknown][] = [];
  s.onMachine = (machine: Machine, focus: unknown) => void chosen.push([machine.name, focus]);
  try {
    await s.perform({ name: "new-workspace" });
    const d = s.name_dialog;
    expect(d.machines).toEqual([s.machine, other]);
    // ^O, down to work, and ↵ choose it; ↵ again creates it there.
    await s.input(bytes("\x0f\x1b[B\r"));
    expect(d.machine).toBe(other);
    for (let i = 0; i < 100 && d.browser.reading; i++) await Bun.sleep(1);
    expect(d.browser.entries).toEqual(["infra"]);
    const name = d.name(),
      cwd = d.browser.folder();
    await s.input(bytes("\r"));
    await other.tasks.idle();
    expect(sent).toEqual([{ "folder.open": cwd }, { "workspace.create": { name, cwd } }]);
    expect(chosen).toEqual([["work", { workspace: 4 }]]);
    expect(s.name_dialog).toBeNull();
    // The next dialog browses work from that folder; a cancel there keeps it.
    expect(other.new_workspace_folder).toBe(cwd);
    await s.perform({ name: "new-workspace" });
    const again = s.name_dialog;
    await s.input(bytes("\x0f\x1b[B\r"));
    expect(again.browser.folder()).toBe(cwd);
    await s.input(bytes("\tinfra"));
    expect(again.browser.folder()).not.toBe(cwd);
    await s.input(bytes("\x1b[27u"));
    expect(s.name_dialog).toBeNull();
    expect(other.new_workspace_folder).toBe(cwd);
    // The machine shown starts at its remembered folder too, past its workspace's.
    s.machine.new_workspace_folder = "/a/b";
    await s.perform({ name: "new-workspace" });
    expect(s.name_dialog.browser.folder()).toBe("/a/b");
  } finally {
    viewer.close(s);
    other.runtime.destroy();
  }
});

test("a machine list the screen shrank under closes before the pointer lands", async () => {
  const s = controller(async op => {
    if (op === "launcher.catalog") return { agents: [], data: { accounts: [], removed: [] } };
    throw Error("UnexpectedRequest");
  });
  const other = new Machine({ request: transport(async () => folders("/w")).request }, "work", true);
  s.adopt(other);
  s.receiveSnapshot(folders("/a"));
  s.input_state.attached = true;
  try {
    await s.perform({ name: "new-workspace" });
    const d = s.name_dialog;
    await s.input(bytes("\x0f"));
    expect(d.choosing).toBe(true);
    s.height = 12;
    await s.input(bytes("\x1b[<35;1;1M"));
    expect(d.choosing).toBe(false);
  } finally {
    viewer.close(s);
    other.runtime.destroy();
  }
});

/** Two agents side by side in workspace 1, and one in workspace 2. */
function pair() {
  return {
    workspaces: [
      {
        id: 1,
        name: "/a",
        cwd: "/a",
        model: {
          nodes: [{ split: { axis: "horizontal", ratio: 500, first: 1, second: 2 } }, { pane: 1 }, { pane: 2 }],
          tabs: [{ id: 1, root: 0, title: "" }],
          revision: 0,
        },
      },
      {
        id: 2,
        name: "/b",
        cwd: "/b",
        model: { nodes: [{ pane: 3 }], tabs: [{ id: 2, root: 0, title: "" }], revision: 0 },
      },
    ],
    panes: [1, 2, 3].map(id => ({
      id,
      workspace: id < 3 ? 1 : 2,
      tab: id < 3 ? 1 : 2,
      cols: 40,
      rows: 24,
      agent: {
        provider: "claude",
        name: `agent ${id}`,
        state: "idle",
        attention: "none",
        observation: { completed: 0, read: 0 },
      },
    })),
    conversations: [],
    headless_sessions: [],
  };
}
test("the compact sidebar lists every workspace's agents in one tree, and its lines switch workspace", async () => {
  const s = controller(),
    snapshot: any = pair();
  // Workspace 2 holds only a shell, so it has no agents of its own.
  snapshot.panes[2].agent = { ...snapshot.panes[2].agent, provider: null };
  s.prefs.sidebar_render = "dual_workspace";
  s.prefs.sidebar_sorts = { dual_workspace: "activity" };
  try {
    s.receiveSnapshot(snapshot);
    await s.perform({ name: "compact-sidebar" });
    expect(s.prefs.compactSidebar()).toBe(true);
    const entries = s.agentEntries() as sidebar.Entry[];
    const w = (id: number) => viewerRef.workspace(s.machine.id, id),
      p = (id: number) => viewerRef.pane(s.machine.id, id);
    // The scope and sort are kept for the full sidebar, but compact lists all, by workspace.
    expect(entries.map(e => e.target)).toEqual([{ group: w(1) }, p(1), p(2), { group: w(2) }]);
    expect(entries.every(e => e.compact)).toBe(true);
    // A folded workspace hides its agents from the tree, but not from search.
    s.machine.folded_groups.push(1);
    expect((s.agentEntries() as sidebar.Entry[]).map(e => e.target)).toEqual([{ group: w(1) }, { group: w(2) }]);
    expect((s.agentEntries(true) as sidebar.Entry[]).map(e => e.target)).toEqual([
      { group: w(1) },
      p(1),
      p(2),
      { group: w(2) },
    ]);
    s.machine.folded_groups.length = 0;
    // The same tree follows the sidebar between top and left.
    s.prefs.sidebar_position = "top";
    expect(s.sidebarView(entries).band).not.toBeNull();
    expect(s.agentEntries().map((e: sidebar.Entry) => e.target)).toEqual(entries.map(e => e.target));
    // A short terminal uses the left column even when the preferred dock is on top.
    const height = s.height;
    s.height = 16;
    expect(s.sidebarView(entries).band).toBeNull();
    expect(s.agentEntries().map((e: sidebar.Entry) => e.target)).toEqual(entries.map(e => e.target));
    s.height = height;
    // Switching from Dual View to Unified moves its workspace cursor into the tree.
    s.prefs.sidebar_render = "dual_workspace";
    await s.perform({ name: "choose-workspace" });
    expect(s.sidebar_focus!.section()).toBe("workspaces");
    s.prefs.sidebar_position = "left";
    s.prefs.sidebar_render = "unified_workspace";
    s.prefs.sidebar_sorts = { unified_workspace: "activity" };
    (s as any).focusEntries();
    expect(s.sidebar_focus!.cursor).toEqual({ entry: p(1) });
    s.giveKeyboard("pane");
    s.selectAgent({ group: w(2) });
    expect(s.current().id).toBe(2);
    await s.perform({ name: "compact-sidebar" });
    expect(s.prefs.compactSidebar()).toBe(false);
    expect((s.agentEntries() as sidebar.Entry[]).some(e => e.compact)).toBe(false);
  } finally {
    viewer.close(s);
  }
});

test("workspace headers count working, needs input, and unread without double-counting or showing idle", () => {
  const s = controller(),
    snapshot: any = pair();
  // Add panes 4, 5, 6 to workspace 1: working (with prior unread), blocked (with prior unread),
  // idle unread, idle read, and done (with unread observation).
  for (const id of [4, 5, 6]) {
    snapshot.workspaces[0].model.nodes.push({ pane: id });
    snapshot.workspaces[0].model.tabs.push({ id, root: snapshot.workspaces[0].model.nodes.length - 1, title: "" });
    snapshot.panes.push({
      ...snapshot.panes[0],
      id,
      tab: id,
      agent: { ...snapshot.panes[0].agent, name: `agent-${id}`, session: `s-${id}` },
    });
  }
  snapshot.panes[0].agent = {
    ...snapshot.panes[0].agent,
    state: "working",
    attention: "finished",
    observation: { completed: 1, read: 0 },
  };
  snapshot.panes[1].agent = {
    ...snapshot.panes[1].agent,
    state: "blocked",
    attention: "needs_input",
    observation: { completed: 2, read: 0 },
  };
  snapshot.panes[3].agent = {
    ...snapshot.panes[3].agent,
    state: "idle",
    attention: "finished",
    observation: { completed: 1, read: 0 },
  };
  snapshot.panes[4].agent = {
    ...snapshot.panes[4].agent,
    state: "idle",
    attention: "none",
    observation: { completed: 1, read: 1 },
  };
  snapshot.panes[5].agent = {
    ...snapshot.panes[5].agent,
    state: "done",
    attention: "none",
    observation: { completed: 1, read: 0 },
  };
  // Workspace 2 has only a read idle agent.
  snapshot.panes[2].agent = {
    ...snapshot.panes[2].agent,
    state: "idle",
    attention: "none",
    observation: { completed: 1, read: 1 },
  };
  s.prefs.sidebar_render = "unified_workspace";
  s.prefs.sidebar_sorts = { unified_workspace: "activity" };
  try {
    s.receiveSnapshot(snapshot);
    const headers = (s.agentEntries() as sidebar.Entry[]).filter(e => sidebar.isGroup(e.target));
    expect(headers.map(h => h.group)).toEqual([
      expect.objectContaining({ agents: 5, working: 1, attention: 1, unread: 1 }),
      expect.objectContaining({ agents: 1, working: 0, attention: 0, unread: 0 }),
    ]);
    const frame = s.frame().replace(/\x1b\[[0-9;:?]*[a-zA-Z]/g, "");
    expect(frame).toContain("1▶ 1● 1●");
    expect(frame).not.toMatch(/[0-9]○/);
  } finally {
    viewer.close(s);
  }
});

test("compact sidebar sorts by activity piles with starred agents first, without section headers", async () => {
  const snapshot: any = pair();
  // Add panes 4, 5, 6, 7 to workspace 1: 2 starred (1, 2), 1 working (4), 1 ready (5), 2 idle (6, 7).
  for (const id of [4, 5, 6, 7]) {
    snapshot.workspaces[0].model.nodes.push({ pane: id });
    snapshot.workspaces[0].model.tabs.push({ id, root: snapshot.workspaces[0].model.nodes.length - 1, title: "" });
    snapshot.panes.push({
      ...snapshot.panes[0],
      id,
      tab: id,
      agent: {
        ...snapshot.panes[0].agent,
        name: `agent-${id}`,
        session: `s-${id}`,
        state: id === 4 ? "working" : "idle",
        attention: id === 5 ? "finished" : "none",
      },
    });
  }
  snapshot.workspaces[0].pinned_agents = [{ pane: 2 }, { pane: 1 }];
  snapshot.workspaces[0].activity_order = [
    { pane: 7 },
    { pane: 5 },
    { pane: 6 },
    { pane: 4 },
    { pane: 1 },
    { pane: 2 },
  ];
  const { s, sent } = recording(snapshot);
  s.width = 100;
  s.height = 30;
  try {
    await s.perform({ name: "compact-sidebar" });
    const w = (id: number) => viewerRef.workspace(s.machine.id, id),
      p = (id: number) => viewerRef.pane(s.machine.id, id);
    // Default is sorted: starred by pinned_agents (2, 1), then working (4), ready (5), idle by activity_order (7, 6).
    expect(s.prefs.compactSidebar()).toBe(true);
    let entries = s.agentEntries() as sidebar.Entry[];
    expect(entries.some(e => sidebar.isSection(e.target))).toBe(false);
    expect(entries.map(e => e.target)).toEqual([
      { group: w(1) },
      p(2),
      p(1),
      p(4),
      p(5),
      p(7),
      p(6),
      { group: w(2) },
      p(3),
    ]);
    // Dragging within starred sends agent.pin; dragging within an activity pile sends agent.place.
    const side = s.sidebarView(entries);
    expect(side.scopeQualifier()).toBe("Unified");
    const rowY = (index: number) => {
      for (let y = 0; y < s.height; y++) {
        const hit = side.hit(5, y);
        if (hit.tag === "entry" && hit.entry === index) return y + 1;
      }
      throw Error(`row ${index} not visible`);
    };
    // Drag p(1) (index 2) above p(2) (index 1) within starred.
    await s.input(bytes(`\x1b[<0;6;${rowY(2)}M\x1b[<32;6;${rowY(1)}M\x1b[<0;6;${rowY(1)}m`));
    await s.settle();
    expect(sent.at(-1)).toEqual({
      "agent.pin": { workspace: 1, target: { pane: 1 }, before: { pane: 2 }, pinned: true },
    });
    // Drag p(6) (index 6) above p(7) (index 5) within idle.
    await s.input(bytes(`\x1b[<0;6;${rowY(6)}M\x1b[<32;6;${rowY(5)}M\x1b[<0;6;${rowY(5)}m`));
    await s.settle();
    expect(sent.at(-1)).toEqual({ "agent.place": { workspace: 1, target: { pane: 6 }, before: { pane: 7 } } });
  } finally {
    viewer.close(s);
  }
});

test("compact All agents shares manual order and pins the workspace and worktree above one-line agents", async () => {
  const snapshot = pair();
  snapshot.panes[0].agent.state = "done";
  snapshot.panes[2].agent.state = "working";
  const { s } = recording({
    ...snapshot,
    headless_sessions: Array.from({ length: 16 }, (_, i) => ({
      id: i + 1,
      workspace: 2,
      provider: "codex",
      state: "idle",
      attention: "none",
    })),
  });
  try {
    const ws = s.runtime.workspaces.items[0];
    ws.pinned_agents = [{ pane: 1 }];
    ws.agent_order = [{ pane: 2 }, { pane: 1 }];
    ws.worktrees = worktrees.app(
      [1, 2].map(pane => ({
        target: { pane },
        path: "/src/app-topic",
        source: "write",
        stale: false,
      })),
    );
    const manual: sidebar.Entry[] = s.agentEntries(false, { render: "dual_all", sort: "manual" });
    s.folded_sections.add("working");
    s.prefs.sidebar_render = "unified_all";
    s.prefs.sidebar_sorts = { unified_all: "manual" };
    const entries: sidebar.Entry[] = s.agentEntries();
    expect(entries.map(e => e.target)).toEqual(manual.map(e => e.target));
    expect(entries.slice(0, 5).map(e => e.name)).toEqual(["/a", "topic", "agent 2", "agent 1", "/b"]);
    expect(entries[3].starred).toBe(true);
    expect(entries.every(e => sidebar.View.height(e) === 1)).toBe(true);
    s.height = 14;
    s.agentOffset().set(3);
    const view = s.sidebarView(entries);
    const top = view.middle() + 2;
    expect(view.pinned(view.offset)).toEqual([0, 1]);
    expect([0, 1, 2].map(dy => view.hit(5, top + dy))).toEqual([0, 1, 3].map(entry => ({ tag: "entry", entry })));
    expect(view.pinned(5)).toEqual([4]);
    await s.input(bytes(`\x1b[<0;6;${top + 1}M\x1b[<0;6;${top + 1}m`));
    expect(s.machine.folded_groups).toContain(ws.id);
    expect(s.agentEntries().some((e: sidebar.Entry) => e.name === "agent 1")).toBe(false);
    expect(s.agentEntries(true).some((e: sidebar.Entry) => e.name === "agent 1")).toBe(true);
    expect(s.folded_sections.has("working")).toBe(true);
  } finally {
    viewer.close(s);
  }
});

test("the layout menu previews behind a fixed anchor, keeps sticky sort per view, slides into Agent sort options, and saves only on click or Enter", async () => {
  const { s } = recording(pair());
  s.prefs.sidebar_render = "unified_workspace";
  s.prefs.sidebar_sorts = { unified_workspace: "activity" };
  s.width = 100;
  s.height = 30;
  const save = spyOn(preferences, "update").mockImplementation(() => {});
  const side = () => s.sidebarView(s.agentEntries()) as sidebar.View;
  const click = (x: number, y: number) => s.input(bytes(`\x1b[<0;${x + 1};${y + 1}M\x1b[<0;${x + 1};${y + 1}m`));
  const move = (x: number, y: number) => s.input(bytes(`\x1b[<35;${x + 1};${y + 1}M`));
  const lines = () => screen.lines(s.frame(), s.width, s.height);
  const settleSlide = () => s.scope_menu?.transition.tick(Date.now() + 500);
  try {
    const compact = side(),
      bounds = sidebar.ScopeMenu.bounds(compact, s.width, s.height);
    await click(compact.scopeStart(), compact.middle());
    await move(bounds.x + 3, bounds.y + 5);
    expect(lines()[14]).toContain("agents:");
    expect(lines().join("\n")).toContain("idle");
    expect(lines()[bounds.y + 2]).toMatch(/✓ By Workspace +Adaptive ▶ ● ○ ›/);
    expect(lines()[bounds.y + 5]).toMatch(/  By Workspace +Adaptive ▶ ● ○ ›/);
    expect(s.prefs.compactSidebar()).toBe(true);
    await move(bounds.x + 3, bounds.y + 6);
    expect(lines()[14]).toContain("agents: all");
    expect(lines()[bounds.y + 6]).toMatch(/All agents +Adaptive ▶ ● ○ ›/);
    await move(80, 1);
    expect(lines()[compact.middle()]).toContain("Unified");
    expect(save).not.toHaveBeenCalled();
    // Arrow down moves to the next view, → slides into Agent sort options for that view, ← slides back, Esc closes.
    await s.input(bytes("\x1b[B"));
    expect(s.scope_menu.hovered).toBe("unified_all");
    await s.input(bytes("\x1b[C"));
    expect(s.scope_menu.editing).toBe("unified_all");
    expect(s.scope_menu.transition.active).toBe(true);
    settleSlide();
    expect(lines()[bounds.y]).toContain("← back ─ Agent sort options");
    expect(lines()[bounds.y + 1]).toContain("Unified View · All agents");
    await s.input(bytes("\x1b[B"));
    expect(s.scope_menu.edit_hovered).toBe("manual");
    await s.input(bytes("\x1b[D"));
    expect(s.scope_menu.editing).toBeNull();
    expect(s.scope_menu.hovered).toBe("unified_all");
    settleSlide();
    await s.input(bytes("\x1b[27u"));
    expect(s.scope_menu).toBeNull();
    expect(lines()[compact.middle()]).toContain("Unified");
    expect(save).not.toHaveBeenCalled();
    // Clicking Unified · By Workspace's inline sort/chevron slides to Agent sort options and picking Manual saves it for that view only.
    await click(compact.scopeStart(), compact.middle());
    lines();
    await click(bounds.x + bounds.w - 3, bounds.y + 2);
    expect(s.scope_menu.editing).toBe("unified_workspace");
    settleSlide();
    await click(bounds.x + 3, bounds.y + 3);
    expect(save).toHaveBeenLastCalledWith({ sidebar_sorts: { unified_workspace: "manual" } });
    // Menu slides back to Screen 1 showing Manual › on Unified · By Workspace while Dual · All agents stays Adaptive ›.
    expect(s.scope_menu?.editing).toBeNull();
    settleSlide();
    expect(lines()[bounds.y + 2]).toMatch(/✓ By Workspace +Manual ›/);
    expect(lines()[bounds.y + 6]).toMatch(/  All agents +Adaptive ▶ ● ○ ›/);
    // Switching view to Dual → All agents keeps Dual → All agents on Adaptive, and returning to Unified → By Workspace restores Manual.
    await click(bounds.x + 3, bounds.y + 6);
    expect(save).toHaveBeenLastCalledWith({ sidebar_render: "dual_all" });
    expect(s.prefs.agentListMode()).toEqual({ render: "dual_all", sort: "activity" });
    const split = side(),
      split_bounds = sidebar.ScopeMenu.bounds(split, s.width, s.height);
    await click(split.scopeStart(), split.middle());
    await move(split_bounds.x + 3, split_bounds.y + 2);
    expect(lines()[compact.middle()]).toContain("Unified");
    expect(lines()[split_bounds.y + 2]).toMatch(/  By Workspace +Manual ›/);
    expect(lines()[split_bounds.y + 6]).toMatch(/✓ All agents +Adaptive ▶ ● ○ ›/);
    await s.input(bytes("\r"));
    expect(save).toHaveBeenLastCalledWith({ sidebar_render: "unified_workspace" });
    expect(s.prefs.compactSidebar()).toBe(true);
    expect(s.prefs.sidebarSort()).toBe("manual");
    expect(s.scope_menu).toBeNull();
  } finally {
    save.mockRestore();
    viewer.close(s);
  }
});

test("Dual View defaults to By Workspace (Adaptive), Manual lists agents without headers, and Dual All Adaptive omits state headers", async () => {
  const { s } = recording(pair());
  const save = spyOn(preferences, "update").mockImplementation(() => {});
  const click = (x: number, y: number) => s.input(bytes(`\x1b[<0;${x + 1};${y + 1}M\x1b[<0;${x + 1};${y + 1}m`));
  try {
    expect(s.prefs.compactSidebar()).toBe(false);
    expect(s.prefs.agentListMode()).toEqual({ render: "dual_workspace", sort: "activity" });
    const ws = s.runtime.workspaces.items[0];
    const adaptiveEntries: sidebar.Entry[] = s.agentEntries();
    expect(adaptiveEntries.some(e => sidebar.isSection(e.target))).toBe(true);
    expect(ws.id).toBe(s.current().id);
    // Clicking the already-active default in the layout menu closes it without saving to config.json.
    s.width = 100;
    s.height = 30;
    const view = s.sidebarView(adaptiveEntries) as sidebar.View;
    const bounds = sidebar.ScopeMenu.bounds(view, s.width, s.height);
    await click(view.scopeStart(), view.middle());
    await click(bounds.x + 3, bounds.y + 5);
    expect(s.scope_menu).toBeNull();
    expect(save).not.toHaveBeenCalled();
    // Dual View → By Workspace (Manual) lists only the current workspace's agents without headers.
    const manualEntries: sidebar.Entry[] = s.agentEntries(false, { render: "dual_workspace", sort: "manual" });
    expect(manualEntries.length).toBeGreaterThan(0);
    expect(manualEntries.every(e => sidebar.isAgent(e.target) || sidebar.isSubhead(e.target))).toBe(true);
    expect(manualEntries.some(e => sidebar.isGroup(e.target) || sidebar.isSection(e.target))).toBe(false);
    // Dual View → All agents (Adaptive) omits state headers and orders each workspace by starred + recent.
    const dualAllAdaptive: sidebar.Entry[] = s.agentEntries(false, { render: "dual_all", sort: "activity" });
    expect(dualAllAdaptive.some(e => sidebar.isGroup(e.target))).toBe(true);
    expect(dualAllAdaptive.some(e => sidebar.isSection(e.target))).toBe(false);
    // Preserving right_header_push when right column offset does not change avoids shifting clicked rows.
    (s as any).right_agent_offset = 2;
    (s as any).right_header_push = 1;
    (s as any).setColumnOffset(1, 2);
    expect((s as any).right_header_push).toBe(1);
    (s as any).setColumnOffset(1, 3);
    expect((s as any).right_header_push).toBeNull();
  } finally {
    save.mockRestore();
    viewer.close(s);
  }
});

test("hovering a compact workspace row opens its resource card and moving along the row keeps it open", async () => {
  const { s } = steering();
  s.width = 120;
  s.height = 40;
  s.prefs.sidebar_position = "left";
  s.prefs.sidebar_render = "unified_workspace";
  s.prefs.sidebar_sorts = { unified_workspace: "activity" };
  s.prefs.resources.enabled = true;
  s.runtime.resources.workspaces = [{ id: 1, known: true, cpu: 1, processes: [] }];
  try {
    const side: sidebar.View = s.sidebarView(s.sidebarEntries());
    const row = side.middle() + 3;
    const workspace = s.workspaceRef(1);
    await s.input(bytes(`\x1b[<35;5;${row}M`));
    s.frame();
    expect(s.link_tooltip.target).toEqual({ resource: workspace });
    s.link_tooltip.since -= 1000;
    s.frame();
    expect(s.resourceDetail()).toBe(workspace);

    await s.input(bytes(`\x1b[<35;6;${row}M`));
    s.frame();
    expect(s.resourceDetail()).toBe(workspace);
  } finally {
    viewer.close(s);
  }
});

test.each(["workspace", "agent"])("clicking a visible %s keeps the compact sidebar scrolled in place", async kind => {
  const s = controller(),
    snapshot = pair();
  for (let id = 3; id <= 9; id++) {
    snapshot.workspaces.push({
      id,
      name: `/workspace-${id}`,
      cwd: `/workspace-${id}`,
      model: { nodes: [{ pane: id + 1 }], tabs: [{ id, root: 0, title: "" }], revision: 0 },
    });
    snapshot.panes.push({ ...snapshot.panes[2], id: id + 1, workspace: id, tab: id });
  }
  s.input_state.attached = true;
  s.width = 100;
  s.height = 13;
  s.prefs.sidebar_position = "left";
  s.prefs.sidebar_render = "unified_workspace";
  s.prefs.sidebar_sorts = { unified_workspace: "activity" };
  try {
    s.receiveSnapshot(snapshot);
    await s.input(bytes("\x1b[<65;6;8M".repeat(9)));
    const entries: sidebar.Entry[] = s.sidebarEntries(),
      side: sidebar.View = s.sidebarView(entries),
      target = kind === "workspace" ? { group: s.workspaceRef(5) } : viewerRef.pane(s.machine.id, 6);
    const index = entries.findIndex(e => sidebar.sameTarget(e.target, target));
    const y = Array.from({ length: s.height }, (_, row) => row).find(row => {
      const hit = side.hit(5, row);
      return hit.tag === "entry" && hit.entry === index;
    });
    expect(side.offset).toBe(5);
    expect(y).toBeDefined();
    await s.input(bytes(`\x1b[<0;6;${y! + 1}M\x1b[<0;6;${y! + 1}m`));
    if (kind === "workspace") {
      expect(s.current().id).toBe(1);
      expect(s.machine.folded_groups).toEqual([5]);
    } else expect(s.current().id).toBe(5);
    expect(s.sidebarView(s.sidebarEntries()).offset).toBe(side.offset);
  } finally {
    viewer.close(s);
  }
});

test.each([0, 4])("opening a folded workspace keeps its bar in place with saved offset %d", async saved_offset => {
  const s = controller(),
    snapshot = pair();
  const model = snapshot.workspaces[1].model;
  for (let id = 4; id <= 13; id++) {
    snapshot.panes.push({ ...snapshot.panes[2], id, workspace: 2, tab: id });
    model.tabs.push({ id, root: model.nodes.length, title: "" });
    model.nodes.push({ pane: id });
  }
  s.input_state.attached = true;
  s.width = 100;
  s.height = 16;
  s.prefs.sidebar_position = "left";
  s.prefs.sidebar_render = "unified_workspace";
  s.prefs.sidebar_sorts = { unified_workspace: "activity" };
  try {
    s.receiveSnapshot(snapshot);
    s.machine.folded_groups.push(2);
    s.host.prefs.agent_scroll = { workspace: null, offset: saved_offset };
    s.restoreAgentScroll();
    const workspace = s.workspaceRef(2);
    const view = (): sidebar.View => s.sidebarView(s.sidebarEntries());
    const before = view();
    const y = before.compactWorkspaceSlot(workspace)!.y;
    expect(before.offset).toBe(0);

    await s.input(bytes(`\x1b[<0;6;${y + 1}M\x1b[<0;6;${y + 1}m`));

    expect(s.machine.folded_groups).toEqual([]);
    const after = view();
    expect(after.offset).toBe(before.offset);
    expect(after.compactWorkspaceSlot(workspace)?.y).toBe(y);
    expect(after.entries.some(e => e.target === viewerRef.pane(s.machine.id, 3))).toBe(true);
  } finally {
    viewer.close(s);
  }
});

test("scrolling the compact sidebar pushes the outgoing workspace header up one row at a time", async () => {
  const s = controller(),
    snapshot = pair();
  for (let id = 4; id <= 13; id++) {
    snapshot.panes.push({ ...snapshot.panes[2], id, workspace: 2, tab: id });
    const model = snapshot.workspaces[1].model;
    model.tabs.push({ id, root: model.nodes.length, title: "" });
    model.nodes.push({ pane: id });
  }
  s.input_state.attached = true;
  s.width = 100;
  s.height = 13;
  s.prefs.sidebar_position = "left";
  s.prefs.sidebar_render = "unified_workspace";
  s.prefs.sidebar_sorts = { unified_workspace: "activity" };
  try {
    s.receiveSnapshot(snapshot);
    const view = () => s.sidebarView(s.sidebarEntries()) as sidebar.View;
    const top = view().middle() + 2;
    const wheel = (up = false) => s.input(bytes(`\x1b[<${up ? 64 : 65};6;${top + 4}M`));
    const visible = (row: number) => {
      const side = view();
      const found = side.hit(5, top + row);
      return found.tag === "entry" ? side.entries[found.entry].target : null;
    };
    const a = { group: s.workspaceRef(1) },
      b = { group: s.workspaceRef(2) };
    await wheel();
    await wheel();
    expect(visible(0)).toEqual(a);
    expect(visible(2)).toBe(viewerRef.pane(s.machine.id, 2));
    expect(visible(3)).toEqual(b);

    await wheel();
    expect(visible(1)).toEqual(a);
    expect(visible(2)).toEqual(b);
    await wheel();
    expect(visible(0)).toEqual(a);
    expect(visible(1)).toEqual(b);
    const clipped = view();
    const slot = clipped.compactWorkspaceSlot(a.group)!;
    expect(slot.y).toBe(top - 1);
    expect(clipped.compactMetaAt(5, top)?.id).toBe(a.group);
    const lines = screen.lines(s.frame(), s.width, s.height);
    expect(lines[top]).not.toContain("/a");
    expect(lines[top + 1]).toContain("/b");

    await wheel();
    expect(visible(0)).toEqual(b);
    await wheel(true);
    expect(visible(1)).toEqual(b);
    await wheel(true);
    expect(visible(2)).toEqual(b);
    await wheel(true);
    expect(visible(2)).toBe(viewerRef.pane(s.machine.id, 2));
  } finally {
    viewer.close(s);
  }
});

test("compact workspace bar folds on click outside worktree and git controls", async () => {
  const sent: { op: string; params: Record<string, unknown> }[] = [];
  const s = controller(async (op, params) => {
    sent.push({ op, params: (params ?? {}) as Record<string, unknown> });
    return {};
  });
  const checkout = (path: string, primary: boolean) => ({
    path,
    head: "abc",
    branch: primary ? "main" : "feature",
    primary,
    bare: false,
    detached: false,
    locked: null,
    holder: null,
    prunable: null,
    available: true,
    comparison: null,
    changes: null,
    created: null,
    edited: null,
    stale: false,
  });
  s.input_state.attached = true;
  s.width = 120;
  s.height = 40;
  s.prefs.sidebar_position = "left";
  s.prefs.sidebar_render = "unified_workspace";
  s.prefs.sidebar_sorts = { unified_workspace: "activity" };
  try {
    s.receiveSnapshot(pair());
    const ws = s.runtime.workspaces.items[0];
    ws.git_ahead = 3;
    ws.git_ref = "refs/heads/main";
    ws.git_commits = [
      {
        hash: "abc1234",
        subject: "Fix layout",
        author: "Tal",
        date: "now",
        timestamp: 1,
        diff: { files: 1, insertions: 5, deletions: 2 },
      },
    ];
    ws.worktrees = {
      common_dir: "/a/.git",
      base: null,
      entries: [checkout("/a", true), checkout("/a-wt", false)],
      agents: [],
      stale: false,
    };
    const rows = s.workspaceRows(),
      entries = s.sidebarEntries(),
      side = s.sidebarView(entries, rows),
      ref = s.workspaceRef(1),
      badge = sidebar.worktreeBadge(side, rows, ref)!;
    expect(badge).not.toBeNull();
    // Clicking anywhere on the bar outside git/worktree (line 2 rail/gap or line 1 name/chevron) folds and restores.
    await s.input(bytes(`\x1b[<0;2;${badge.y + 1}M\x1b[<0;2;${badge.y + 1}m`));
    expect(s.machine.folded_groups).toEqual([1]);
    await s.input(bytes(`\x1b[<0;${badge.x};${badge.y + 1}M\x1b[<0;${badge.x};${badge.y + 1}m`));
    expect(s.machine.folded_groups).toEqual([]);
    await s.input(bytes(`\x1b[<0;8;${badge.y}M\x1b[<0;8;${badge.y}m`));
    expect(s.machine.folded_groups).toEqual([1]);
    await s.input(bytes(`\x1b[<0;2;${badge.y}M\x1b[<0;2;${badge.y}m`));
    expect(s.machine.folded_groups).toEqual([]);

    // Clicking the worktree badge opens the worktree card without folding.
    await s.input(bytes(`\x1b[<0;${badge.x + 1};${badge.y + 1}M\x1b[<0;${badge.x + 1};${badge.y + 1}m`));
    expect(s.worktreeDetail()).toBe(ref);
    expect(s.machine.folded_groups).toEqual([]);
    await s.perform({ name: "worktree-close" });
    expect(s.worktreeDetail()).toBeNull();
    await s.input(bytes("\x1b[<35;60;35M"));
    s.frame();

    // Hovering the worktree badge on the right opens the worktree card cleanly.
    await s.input(bytes(`\x1b[<35;${badge.x + 1};${badge.y + 1}M`));
    s.frame();
    expect(s.link_tooltip.target).toEqual({ worktree: ref });
    s.link_tooltip.since -= 1000;
    s.frame();
    expect(s.worktreeDetail()).toBe(ref);

    // Move away to close the worktree card, then hover and click the git badge on the left of line 2.
    await s.input(bytes("\x1b[<35;60;35M"));
    s.frame();
    expect(s.worktreeDetail()).toBeNull();
    await s.input(bytes(`\x1b[<35;4;${badge.y + 1}M`));
    s.frame();
    expect(s.git_hover).toBe(ref);
    expect(s.link_tooltip.target).toEqual({ git: ref });
    s.link_tooltip.since -= 1000;
    s.frame();
    // Moving right from the git badge across the worktree badge toward the push card keeps the push card open.
    await s.input(bytes(`\x1b[<35;${badge.x + 1};${badge.y + 1}M`));
    s.frame();
    expect(s.worktreeDetail()).toBeNull();
    await s.input(bytes(`\x1b[<35;4;${badge.y + 1}M`));
    s.frame();
    await s.input(bytes(`\x1b[<0;4;${badge.y + 1}M\x1b[<0;4;${badge.y + 1}m`));
    await Bun.sleep(10);
    expect(sent.some(call => call.op === "git.push" && call.params.workspace === 1)).toBe(true);
    expect(s.machine.folded_groups).toEqual([]);
  } finally {
    viewer.close(s);
  }
});

test("dragging a compact workspace bar reorders workspaces without folding, and Esc cancels it", async () => {
  const snapshot = pair(),
    { s, sent } = recording(snapshot);
  s.input_state.attached = true;
  s.width = 120;
  s.height = 40;
  s.prefs.sidebar_position = "left";
  s.prefs.sidebar_render = "unified_workspace";
  s.prefs.sidebar_sorts = { unified_workspace: "activity" };
  try {
    const view = () => s.sidebarView(s.sidebarEntries());
    const slot1 = view().compactWorkspaceSlot(s.workspaceRef(1))!,
      slot2 = view().compactWorkspaceSlot(s.workspaceRef(2))!;
    // Dragging ws 1 below ws 2 previews the reorder and sends workspace.move without folding.
    await s.input(bytes(`\x1b[<0;6;${slot1.y + 1}M`));
    expect(s.workspace_drag?.compact).toBe(true);
    await s.input(bytes(`\x1b[<32;6;${slot2.y + 3}M`));
    expect(s.workspace_drag?.dragging).toBe(true);
    expect(s.workspace_drag?.preview).toBe(1);
    const previewLines = screen.lines(s.frame(), s.width, s.height);
    expect(previewLines[slot1.y]).toContain("/b");
    await s.input(bytes(`\x1b[<0;6;${slot2.y + 3}m`));
    expect(sent).toContainEqual({ "workspace.move": { target: 1, before: 1 } });
    expect(s.machine.folded_groups).toEqual([]);

    // Cancelling a drag with Esc neither reorders nor folds on release.
    const countBefore = sent.length;
    const afterSlot = view().compactWorkspaceSlot(s.workspaceRef(2))!;
    await s.input(bytes(`\x1b[<0;6;${afterSlot.y + 1}M`));
    await s.input(bytes(`\x1b[<32;6;${afterSlot.y + 4}M`));
    await s.key(27);
    expect(s.workspace_drag?.cancelled).toBe(true);
    await s.input(bytes(`\x1b[<0;6;${afterSlot.y + 4}m`));
    expect(sent.length).toBe(countBefore);
    expect(s.machine.folded_groups).toEqual([]);
  } finally {
    viewer.close(s);
  }
});

test.each(["compact", "full"] as const)(
  "workspace drag edge-scrolls in %s sidebar and reorders on drop",
  async mode => {
    const snapshot = pair();
    for (let id = 3; id <= 8; id++) {
      snapshot.workspaces.push({
        id,
        name: `/workspace-${id}`,
        cwd: `/workspace-${id}`,
        model: { nodes: [{ pane: id + 1 }], tabs: [{ id, root: 0, title: "" }], revision: 0 },
      });
      snapshot.panes.push({ ...snapshot.panes[2], id: id + 1, workspace: id, tab: id });
    }
    const { s, sent } = recording(snapshot);
    s.input_state.attached = true;
    s.width = 100;
    s.height = 13;
    s.prefs.sidebar_position = "left";
    s.prefs.sidebar_render = mode === "compact" ? "unified_workspace" : "dual_workspace";
    s.prefs.sidebar_sorts = mode === "compact" ? { unified_workspace: "activity" } : { dual_workspace: "manual" };
    try {
      setSystemTime(new Date(1000));
      const side = s.sidebarView(s.sidebarEntries());
      const startY = mode === "compact" ? side.compactWorkspaceSlot(s.workspaceRef(1))!.y : side.workspaceY(0);
      const edgeY = mode === "compact" ? s.height - 1 : side.workspaceEnd();
      await s.input(bytes(`\x1b[<0;6;${startY + 1}M`));
      await s.input(bytes(`\x1b[<32;6;${edgeY + 1}M`));
      expect(s.workspace_drag?.scrolling()).toBe(true);
      expect(s.frameDelay()).toBe(30);

      // Before the pause ends, nothing scrolls.
      setSystemTime(new Date(1399));
      await s.expireInput();
      expect(mode === "compact" ? s.sidebarView(s.sidebarEntries()).offset : s.workspace_offset).toBe(0);

      // After the 400ms pause, expireInput advances one step; 180ms later, another step.
      setSystemTime(new Date(1400));
      await s.expireInput();
      expect(mode === "compact" ? s.sidebarView(s.sidebarEntries()).offset : s.workspace_offset).toBe(1);
      setSystemTime(new Date(1580));
      await s.expireInput();
      expect(mode === "compact" ? s.sidebarView(s.sidebarEntries()).offset : s.workspace_offset).toBe(2);

      // Dropping at the scrolled edge reorders workspace 1 past the visible workspaces.
      await s.input(bytes(`\x1b[<0;6;${edgeY + 1}m`));
      expect(s.workspace_drag).toBeNull();
      expect(sent.some((cmd: any) => cmd["workspace.move"]?.target === 1)).toBe(true);
    } finally {
      setSystemTime();
      viewer.close(s);
    }
  },
);

test("clicking an empty workspace bar in Unified View selects it instead of folding", async () => {
  const snapshot = pair();
  snapshot.workspaces.push({
    id: 3,
    name: "/empty",
    cwd: "/empty",
    model: { nodes: [{ pane: 4 }], tabs: [{ id: 3, root: 0, title: "" }], revision: 0 },
  });
  // Shell-only pane (no agent) so workspace 3 has 0 agents.
  (snapshot.panes as any[]).push({ id: 4, workspace: 3, tab: 3, cols: 80, rows: 24 });
  const { s } = recording(snapshot);
  s.input_state.attached = true;
  s.width = 120;
  s.height = 40;
  s.prefs.sidebar_position = "left";
  s.prefs.sidebar_render = "unified_workspace";
  s.prefs.sidebar_sorts = { unified_workspace: "activity" };
  try {
    const slot = s.sidebarView(s.sidebarEntries()).compactWorkspaceSlot(s.workspaceRef(3))!;
    await s.input(bytes(`\x1b[<0;6;${slot.y + 1}M\x1b[<0;6;${slot.y + 1}m`));
    expect(s.current().id).toBe(3);
    expect(s.machine.folded_groups).toEqual([]);
  } finally {
    viewer.close(s);
  }
});

test("two-column top band supports independent column wheel scroll, keyboard column crossing, and boundary workspace drag", async () => {
  const snapshot = pair();
  for (let id = 3; id <= 8; id++) {
    snapshot.workspaces.push({
      id,
      name: `/workspace-${id}`,
      cwd: `/workspace-${id}`,
      model: { nodes: [{ pane: id + 1 }], tabs: [{ id, root: 0, title: "" }], revision: 0 },
    });
    snapshot.panes.push({ ...snapshot.panes[2], id: id + 1, workspace: id, tab: id });
  }
  const { s, sent } = recording(snapshot);
  s.input_state.attached = true;
  s.width = 140;
  s.height = 40;
  s.prefs.sidebar_position = "top";
  s.prefs.sidebar_render = "unified_workspace";
  s.prefs.sidebar_sorts = { unified_workspace: "activity" };
  try {
    const view = () => s.sidebarView(s.sidebarEntries());
    const initial = view();
    expect(initial.hasColumns()).toBe(true);
    const split = initial.lists().columnSplit();

    // Independent wheel scroll in column 1 does not scroll column 0.
    await s.input(bytes(`\x1b[<65;${split + 8};6M`));
    expect(view().offset).toBe(0);
    expect(view().columns!.right_offset).toBe(1);
    await s.input(bytes(`\x1b[<64;${split + 8};6M`));
    expect(view().columns!.right_offset).toBe(0);

    // Dragging the last workspace of column 0 onto the top of column 1 adjusts split without workspace.move.
    const left_groups = initial.columns!.left.filter((i: number) => sidebar.isGroup(initial.entries[i].target));
    const last_left_entry = initial.entries[left_groups[left_groups.length - 1]];
    const last_left_ws = (last_left_entry.target as { group: viewerRef.Workspace }).group;
    const before_split = s.top_columns.workspaceSplit();
    // Scroll column 0 so last_left_ws is visible if needed, then drag it to top of column 1.
    const revealed = initial.revealInColumn(left_groups[left_groups.length - 1], "group");
    s.setColumnOffset(revealed.column, revealed.offset);
    const ready = view();
    const srcSlot = ready.compactWorkspaceSlot(last_left_ws)!;
    const movesBefore = sent.filter((c: any) => "workspace.move" in c).length;
    await s.input(bytes(`\x1b[<0;6;${srcSlot.y + 1}M`));
    await s.input(bytes(`\x1b[<32;${split + 8};5M`));
    await s.input(bytes(`\x1b[<0;${split + 8};5m`));
    expect(s.top_columns.workspaceSplit()).toBe(`g:${last_left_ws}`);
    expect(s.top_columns.workspaceSplit()).not.toBe(before_split);
    expect(sent.filter((c: any) => "workspace.move" in c).length).toBe(movesBefore);

    // Dragging the right-column anchor workspace to the top of column 0 keeps prior col-0 workspaces in col 0.
    const afterBoundary = view();
    const anchor_key = s.top_columns.workspaceSplit()!;
    const anchor_ws = afterBoundary.entries
      .flatMap((e: sidebar.Entry) => (sidebar.isGroup(e.target) ? [e.target.group] : []))
      .find((id: viewerRef.Workspace) => `g:${id}` === anchor_key)!;
    const anchor_idx = afterBoundary.entries.findIndex(
      (e: sidebar.Entry) => sidebar.isGroup(e.target) && e.target.group === anchor_ws,
    );
    const anchorReveal = afterBoundary.revealInColumn(anchor_idx, "group");
    s.setColumnOffset(anchorReveal.column, anchorReveal.offset);
    s.setColumnOffset(0, 0);
    const anchorView = view();
    const anchorSlot = anchorView.compactWorkspaceSlot(anchor_ws)!;
    await s.input(bytes(`\x1b[<0;${split + 8};${anchorSlot.y + 1}M`));
    await s.input(bytes(`\x1b[<32;6;5M`));
    await s.input(bytes(`\x1b[<0;6;5m`));
    expect(s.top_columns.workspaceSplit()).toBe(before_split);

    // Dragging col 0's sole workspace into col 1 between col 1's first two workspaces keeps it in col 1.
    const ids3 = s.runtime.workspaces.items.map((w: { id: number }) => s.workspaceRef(w.id));
    s.top_columns.pinWorkspaceSplit(`g:${ids3[1]}`);
    s.setColumnOffset(0, 0);
    s.setColumnOffset(1, 0);
    const soleView = view();
    const soleSlot = soleView.compactWorkspaceSlot(ids3[0])!;
    const targetSlot = soleView.compactWorkspaceSlot(ids3[2])!;
    await s.input(bytes(`\x1b[<0;6;${soleSlot.y + 1}M`));
    await s.input(bytes(`\x1b[<32;${split + 8};${targetSlot.y + 1}M`));
    await s.input(bytes(`\x1b[<0;${split + 8};${targetSlot.y + 1}m`));
    expect(s.top_columns.workspaceSplit()).toBe(`g:${ids3[0]}`);
  } finally {
    viewer.close(s);
  }
});

test("the compact tree puts each machine's line above its workspaces, and the line folds them", async () => {
  const s = controller(),
    other = new Machine({ request: transport(async () => ({})).request }, "work", true);
  s.input_state.attached = true;
  s.width = 120;
  s.height = 40;
  s.prefs.sidebar_position = "left";
  s.adopt(other);
  try {
    s.receiveSnapshot(pair());
    s.receiveSnapshot(pair(), other);
    await s.perform({ name: "compact-sidebar" });
    const kinds = (unfolded = false) =>
      (s.agentEntries(unfolded) as sidebar.Entry[]).map(e =>
        sidebar.isMachine(e.target)
          ? `machine ${e.target.machine}`
          : sidebar.isGroup(e.target)
            ? `ws ${e.name}`
            : "agent",
      );
    expect(other.presence().online).toBe(true);
    expect(kinds()).toEqual([
      `machine ${s.machine.name}`,
      "ws /a",
      "agent",
      "agent",
      "ws /b",
      "agent",
      "machine work",
      "ws /a",
      "agent",
      "agent",
      "ws /b",
      "agent",
    ]);
    // The machine's line names it, so its workspaces' lines don't.
    expect(
      (s.agentEntries() as sidebar.Entry[]).filter(e => sidebar.isGroup(e.target)).map(e => e.group.machine),
    ).toEqual(["", "", "", ""]);
    expect(
      (s.agentEntries() as sidebar.Entry[]).filter(e => sidebar.isMachine(e.target)).map(e => e.group.gap),
    ).toEqual([false, true]);
    const ref = s.workspaceRef(2);
    const slot = s.sidebarView(s.sidebarEntries()).compactWorkspaceSlot(ref)!;
    const click = (column: number) =>
      s.input(bytes(`\x1b[<0;${column};${slot.y + 1}M\x1b[<0;${column};${slot.y + 1}m`));
    await click(sidebar.lists_x + 3);
    expect(s.current().id).toBe(1);
    expect(s.machine.folded_groups).toEqual([2]);
    await click(sidebar.lists_x + 1);
    expect(s.machine.folded_groups).toEqual([]);
    await click(sidebar.lists_x + 3);
    expect(s.machine.folded_groups).toEqual([2]);
    await click(sidebar.lists_x + 3);
    expect(s.machine.folded_groups).toEqual([]);
    s.selectAgent({ machine: "work" });
    expect(other.collapsed).toBe(true);
    expect(kinds().slice(-1)).toEqual(["machine work"]);
    // Search still finds the folded machine's agents.
    expect(kinds(true).slice(6)).toEqual(["machine work", "ws /a", "agent", "agent", "ws /b", "agent"]);
  } finally {
    viewer.close(s);
    other.runtime.destroy();
  }
});

test("an agent the daemon holds as starting shows dimmed in working until it lets go", () => {
  const s = controller(),
    snapshot: any = pair();
  snapshot.workspaces[0].starting_agents = [{ pane: 1 }];
  s.prefs.sidebar_render = "dual_workspace";
  s.prefs.sidebar_sorts = { dual_workspace: "activity" };
  s.folded_sections.clear();
  try {
    s.receiveSnapshot(snapshot);
    const row = (pane: number) =>
      (s.agentEntries() as sidebar.Entry[]).find(e => e.target === viewerRef.pane(s.machine.id, pane));
    expect(row(1)).toMatchObject({ section: "working", state: "idle", starting: true });
    expect(row(2)).toMatchObject({ section: "idle", starting: false });
    snapshot.workspaces[0].starting_agents = [];
    s.receiveSnapshot(snapshot);
    expect(row(1)).toMatchObject({ section: "idle", starting: false });
  } finally {
    viewer.close(s);
  }
});

test("dropping an opened ready agent keeps its new position", async () => {
  const snapshot: any = pair();
  snapshot.workspaces[0].activity_order = [{ pane: 1 }, { pane: 2 }];
  for (const pane of snapshot.panes.slice(0, 2)) {
    pane.agent.attention = "finished";
    pane.agent.observation.completed = 1;
  }
  const { s, sent } = recording(snapshot),
    ready = () => (s.agentEntries() as sidebar.Entry[]).filter(e => e.section === "ready").map(e => e.target),
    mouse = (button: number, y: number, release = false) => `\x1b[<${button};6;${y + 1}${release ? "m" : "M"}`;
  s.prefs.sidebar_render = "dual_workspace";
  s.prefs.sidebar_sorts = { dual_workspace: "activity" };
  s.width = 100;
  s.height = 30;
  try {
    expect(ready()).toEqual([viewerRef.pane(s.machine.id, 1), viewerRef.pane(s.machine.id, 2)]);
    s.focusPane(2);
    snapshot.panes[1].agent.attention = "none";
    snapshot.panes[1].agent.observation.read = 1;
    snapshot.workspaces[0].activity_order = [{ pane: 2 }, { pane: 1 }];
    s.receiveSnapshot(snapshot);
    expect(ready()).toEqual([viewerRef.pane(s.machine.id, 1), viewerRef.pane(s.machine.id, 2)]);
    const entries: sidebar.Entry[] = s.sidebarEntries(),
      side: sidebar.View = s.sidebarView(entries),
      ys = Array.from({ length: s.height }, (_, y) => y),
      from = ys.find(y => {
        const hit = side.hit(5, y);
        return hit.tag === "entry" && entries[hit.entry].target === viewerRef.pane(s.machine.id, 2);
      })!,
      to = ys.find(y => side.agentDrop(5, y)?.index === 1)!;
    expect(from).toBeDefined();
    expect(to).toBeDefined();
    await s.input(bytes(mouse(0, from) + mouse(32, to) + mouse(0, to, true)));
    await s.settle();
    expect(sent).toContainEqual({ "agent.place": { workspace: 1, target: { pane: 2 }, before: { pane: 1 } } });
    expect(ready()).toEqual([viewerRef.pane(s.machine.id, 2), viewerRef.pane(s.machine.id, 1)]);
    expect(s.focused().id).toBe(2);
  } finally {
    viewer.close(s);
  }
});

test.each(["unified_workspace", "dual_workspace"] as const)(
  "starring and unstarring an opened ready agent keeps its place in %s until focus leaves",
  render => {
    const snapshot = pair(),
      workspace = {
        ...snapshot.workspaces[0],
        activity_order: [{ pane: 1 }, { pane: 2 }],
        pinned_agents: [] as { pane: number }[],
      };
    snapshot.workspaces[0] = workspace;
    for (const pane of snapshot.panes.slice(0, 2)) {
      pane.agent.attention = "finished";
      pane.agent.observation.completed = 1;
    }
    const { s } = recording(snapshot),
      one = viewerRef.pane(s.machine.id, 1),
      two = viewerRef.pane(s.machine.id, 2),
      inSection = (section: sidebar.Entry["section"]) =>
        (s.agentEntries() as sidebar.Entry[])
          .filter(e => e.section === section && viewerRef.isPane(e.target))
          .map(e => e.target);
    s.prefs.sidebar_render = render;
    s.prefs.sidebar_sorts = { [render]: "activity" };
    try {
      expect(inSection("ready")).toEqual([one, two]);
      s.focusPane(2);
      snapshot.panes[1].agent.attention = "none";
      snapshot.panes[1].agent.observation.read = 1;
      workspace.activity_order = [{ pane: 2 }, { pane: 1 }];
      s.receiveSnapshot(snapshot);
      expect(inSection("ready")).toEqual([one, two]);

      workspace.pinned_agents = [{ pane: 2 }];
      s.receiveSnapshot(snapshot);
      expect(inSection("starred")).toEqual([two]);
      expect(inSection("ready")).toEqual([one]);

      workspace.pinned_agents = [];
      s.receiveSnapshot(snapshot);
      expect(s.focused().id).toBe(2);
      expect(inSection("ready")).toEqual([one, two]);

      s.focusPane(1);
      expect(inSection("idle")).toContain(two);
    } finally {
      viewer.close(s);
    }
  },
);

test("agent entries keep tab order and pane order within splits after a new snapshot", () => {
  const s = controller(),
    snapshot = pair();
  snapshot.workspaces[0].model.nodes.push({ pane: 4 });
  snapshot.workspaces[0].model.tabs.unshift({ id: 3, root: 3, title: "first" });
  snapshot.panes.push({ ...snapshot.panes[0], id: 4, tab: 3 });
  snapshot.panes.reverse();
  const targets = () =>
    (s.machineAgents(1).map(({ entry }: any) => entry) as import("./agent_rows").Entry[]).map(e => e.target);
  try {
    s.receiveSnapshot(snapshot);
    expect(targets()).toEqual([{ pane: 4 }, { pane: 2 }, { pane: 1 }]);
    snapshot.workspaces[0].model.tabs.reverse();
    snapshot.workspaces[0].model.revision++;
    s.receiveSnapshot(snapshot);
    expect(targets()).toEqual([{ pane: 2 }, { pane: 1 }, { pane: 4 }]);
  } finally {
    viewer.close(s);
  }
});
/** A controller on `pair()` that records what panes are sent. */
function steering() {
  const s = controller();
  s.input_state.attached = true;
  s.receiveSnapshot(pair());
  const sent: [number, string][] = [];
  s.sendInput = (term: any, data: any) => sent.push([term.id, Buffer.from(data).toString()]);
  return { s, sent };
}

test("in the compact tree, Left folds an agent's workspace onto its line and Right unfolds it again", async () => {
  const { s } = steering();
  try {
    await s.perform({ name: "compact-sidebar" });
    s.focusPane(1);
    await s.perform({ name: "choose-agent" });
    const w = (id: number) => viewerRef.workspace(s.machine.id, id),
      p = (id: number) => viewerRef.pane(s.machine.id, id);
    expect(s.sidebar_focus.cursor).toEqual({ entry: p(1) });
    await s.input(bytes("\x1b[D"));
    expect(s.machine.folded_groups).toEqual([1]);
    expect(s.sidebar_focus.cursor).toEqual({ entry: { group: w(1) } });
    await s.input(bytes("\x1b[C"));
    expect(s.machine.folded_groups).toEqual([]);
    expect(s.sidebar_focus.cursor).toEqual({ entry: p(1) });
  } finally {
    viewer.close(s);
  }
});

test("Right opens a workspace at the bottom of the sidebar in place", async () => {
  const s = controller(),
    snapshot = pair();
  const model = snapshot.workspaces[0].model;
  for (let id = 4; id <= 6; id++) {
    snapshot.panes.push({ ...snapshot.panes[0], id, tab: id });
    model.tabs.push({ id, root: model.nodes.length, title: "" });
    model.nodes.push({ pane: id });
  }
  s.input_state.attached = true;
  s.width = 100;
  s.height = 13;
  s.prefs.sidebar_position = "left";
  s.prefs.sidebar_render = "unified_workspace";
  s.prefs.sidebar_sorts = { unified_workspace: "activity" };
  try {
    s.receiveSnapshot(snapshot);
    s.machine.folded_groups.push(2);
    await s.perform({ name: "choose-agent" });
    const header = { entry: { group: s.workspaceRef(2) } };
    s.sidebar_focus.cursor = header;

    await s.input(bytes("\x1b[C"));
    s.frame();

    expect(s.machine.folded_groups).toEqual([]);
    expect(s.sidebarView(s.sidebarEntries()).offset).toBe(0);
    expect(s.sidebar_focus.cursor).toEqual(header);
    await s.input(bytes("\x1b[B"));
    expect(s.sidebar_focus.cursor).toEqual({ entry: viewerRef.pane(s.machine.id, 3) });
  } finally {
    viewer.close(s);
  }
});

test("prefixed arrows walk the panes into the sidebar, which opens the agent under its cursor", async () => {
  const { s, sent } = steering();
  try {
    s.prefs.sidebar_render = "dual_workspace";
    s.prefs.sidebar_sorts = { dual_workspace: "activity" };
    s.focusPane(2);
    await s.input(bytes("\x02\x1b[D"));
    expect(s.focused().id).toBe(1);
    // Inside the repeat window, the next arrow needs no prefix.
    await s.input(bytes("\x1b[D"));
    expect(s.sidebar_focus.cursor).toEqual({ entry: viewerRef.pane(s.machine.id, 1) });
    expect(s.frame()).toContain("↑↓ move");
    // Plain arrows stay in the agent list and wrap, past its section's
    // header, inside the repeat window too.
    await s.input(bytes("\x1b[B"));
    expect(s.sidebar_focus.cursor).toEqual({ entry: viewerRef.pane(s.machine.id, 2) });
    await s.input(bytes("\x1b[B"));
    expect(s.sidebar_focus.cursor).toEqual({ entry: { section: "idle" } });
    await s.input(bytes("\x1b[B"));
    expect(s.sidebar_focus.cursor).toEqual({ entry: viewerRef.pane(s.machine.id, 1) });
    // A prefixed arrow crosses to the workspaces, and back to the agent it left.
    await s.input(bytes("\x02\x1b[A"));
    expect(s.sidebar_focus.cursor).toEqual({ workspace: s.workspaceRef(1) });
    await s.input(bytes("\x02\x1b[B\x1b[A\x1b[A"));
    expect(s.sidebar_focus.cursor).toEqual({ entry: viewerRef.pane(s.machine.id, 2) });
    await s.key(13);
    expect(s.sidebar_focus).toBeNull();
    expect(s.focused().id).toBe(2);
    expect(sent).toEqual([]);
  } finally {
    viewer.close(s);
  }
});

test("a workspace row opens that workspace; Esc leaves the sidebar as it was", async () => {
  const { s, sent } = steering();
  try {
    s.focusPane(1);
    await s.input(bytes("\x02\x1b[D\x02\x1b[A\x1b[B"));
    expect(s.sidebar_focus.cursor).toEqual({ workspace: s.workspaceRef(2) });
    await s.key(27);
    expect(s.sidebar_focus).toBeNull();
    expect(s.current().id).toBe(1);
    await s.input(bytes("\x02\x1b[D\x02\x1b[A\x1b[A\x1b[C"));
    expect(s.sidebar_focus).toBeNull();
    expect(s.current().id).toBe(2);
    expect(sent).toEqual([]);
  } finally {
    viewer.close(s);
  }
});

test("j and k move the workspace drawer's cursor like the arrows", async () => {
  const update = spyOn(preferences, "update").mockImplementation(() => {});
  const { s, sent } = steering();
  try {
    s.sidebar_open = false;
    s.focusPane(1);
    await s.input(bytes("\x02w"));
    expect(s.sidebar_focus?.drawer).toBe("workspaces");
    expect(s.sidebar_focus!.cursor).toEqual({ workspace: s.workspaceRef(1) });
    await s.key(106);
    expect(s.sidebar_focus!.cursor).toEqual({ workspace: s.workspaceRef(2) });
    await s.key(107);
    expect(s.sidebar_focus!.cursor).toEqual({ workspace: s.workspaceRef(1) });
    expect(sent).toEqual([]);
  } finally {
    update.mockRestore();
    viewer.close(s);
  }
});

test("search finds agents in folded sections and opening one unfolds its section", () => {
  const { s } = steering();
  try {
    s.prefs.sidebar_render = "dual_workspace";
    s.prefs.sidebar_sorts = { dual_workspace: "activity" };
    s.focusPane(1);
    s.folded_sections.add("idle");
    expect((s.agentEntries() as sidebar.Entry[]).some(e => sidebar.isAgent(e.target))).toBe(false);
    s.openAgentPicker();
    s.agent_picker.query = Dialog.init({ pane: 0 }, "agent 2");
    expect(s.pickerEntries().map((e: sidebar.Entry) => e.target)).toEqual([viewerRef.pane(s.machine.id, 2)]);
    s.acceptAgentPicker();
    expect(s.focused().id).toBe(2);
    expect(s.folded_sections.has("idle")).toBe(false);
  } finally {
    viewer.close(s);
  }
});

test.each(["pane", "headless"])("selecting a %s in manual sorting preserves activity section folds", kind => {
  const s = controller();
  try {
    s.receiveSnapshot({
      ...pair(),
      headless_sessions: [{ id: 7, workspace: 1, provider: "codex", state: "idle", attention: "none" }],
    });
    s.prefs.sidebar_render = "dual_all";
    s.prefs.sidebar_sorts = { dual_all: "manual" };
    s.folded_sections.add("idle");
    s.selectAgent(kind === "pane" ? viewerRef.pane(s.machine.id, 2) : viewerRef.headless(s.machine.id, 7));
    s.prefs.sidebar_render = "dual_workspace";
    s.prefs.sidebar_sorts = { dual_workspace: "activity" };
    expect(s.folded_sections.has("idle")).toBe(true);
    expect((s.agentEntries() as sidebar.Entry[]).some(e => sidebar.isAgent(e.target))).toBe(false);
  } finally {
    viewer.close(s);
  }
});

test("/ searches the focused agent list and Esc comes back to it; letters and the workspace list don't search", async () => {
  const { s, sent } = steering();
  try {
    s.focusPane(1);
    await s.input(bytes("\x02\x1b[D"));
    expect(s.sidebar_focus.cursor).toEqual({ entry: viewerRef.pane(s.machine.id, 1) });
    expect(s.frame()).toContain("Space select");
    await s.input(bytes("x"));
    expect(s.agent_picker).toBeNull();
    await s.input(bytes("\x1b[B"));
    await s.input(bytes("/zz"));
    expect(s.agent_picker.query.raw()).toBe("zz");
    expect(s.sidebar_focus).toBeNull();
    await s.key(27);
    expect(s.agent_picker).toBeNull();
    expect(s.sidebar_focus.cursor).toEqual({ entry: viewerRef.pane(s.machine.id, 2) });
    await s.input(bytes("\x02\x1b[A"));
    await s.input(bytes("/"));
    expect(s.agent_picker).toBeNull();
    expect(s.sidebar_focus.cursor).toEqual({ workspace: s.workspaceRef(1) });
    expect(s.frame()).not.toContain("/ search");
    expect(sent).toEqual([]);
  } finally {
    viewer.close(s);
  }
});

test("prefix w opens a folded sidebar's workspaces as a drawer over the panes, or focuses an open one", async () => {
  const update = spyOn(preferences, "update").mockImplementation(() => {});
  const { s, sent } = steering();
  try {
    s.sidebar_open = false;
    s.focusPane(1);
    const area = s.area();
    await s.input(bytes("\x02w"));
    expect(s.sidebar_focus.drawer).toBe("workspaces");
    expect(s.sidebar_focus.cursor).toEqual({ workspace: s.workspaceRef(1) });
    expect(s.area()).toEqual(area);
    expect(s.frame()).not.toContain("agents");
    // Its own key puts it away; a prefixed arrow keeps to the workspaces.
    await s.input(bytes("\x02w"));
    expect(s.sidebar_focus).toBeNull();
    expect(s.sidebar_open).toBe(false);
    await s.input(bytes("\x02w\x02\x1b[B"));
    expect(s.sidebar_focus.cursor).toEqual({ workspace: s.workspaceRef(1) });
    await s.input(bytes("\x1b[B"));
    await s.key(13);
    expect(s.current().id).toBe(2);
    expect(s.sidebar_focus).toBeNull();
    expect(s.sidebar_open).toBe(false);
    s.sidebar_open = true;
    await s.input(bytes("\x02w"));
    expect(s.sidebar_focus.drawer).toBeNull();
    expect(s.sidebar_focus.cursor).toEqual({ workspace: s.workspaceRef(2) });
    expect(sent).toEqual([]);
  } finally {
    update.mockRestore();
    viewer.close(s);
  }
});

test("a workspace drawer click follows saved display order", async () => {
  const { s } = steering();
  try {
    s.sidebar_open = false;
    s.adopt(workMachine());
    s.machine_filter = s.machine;
    s.prefs.workspace_order = [2, 1].map(id => JSON.stringify([s.machine.order_scope || s.machine.name, id]));
    expect(s.workspaceList().map((ws: any) => ws.id)).toEqual([1, 2]);
    expect(s.workspaceRows().map((ws: sidebar.WorkspaceEntry) => ws.id)).toEqual([
      s.workspaceRef(2),
      s.workspaceRef(1),
    ]);
    for (const [index, id] of [2, 1].entries()) {
      await s.input(bytes("\x02w"));
      const side = s.sidebarView(s.sidebarEntries()),
        y = side.workspaceY(index);
      expect(side.hit(2, y)).toEqual({ tag: "workspace", workspace: index });
      await s.input(bytes(`\x1b[<0;3;${y + 1}M\x1b[<0;3;${y + 1}m`));
      expect(s.current().id).toBe(id);
      expect(s.sidebar_focus).toBeNull();
      expect(s.sidebar_open).toBe(false);
    }
  } finally {
    viewer.close(s);
  }
});

test("one machine keeps daemon workspace order despite a saved multi-machine order", async () => {
  const snapshot = pair(),
    { s, sent } = recording(snapshot);
  try {
    s.sidebar_open = true;
    s.prefs.workspace_order = [2, 1].map(id => JSON.stringify([s.machine.order_scope || s.machine.name, id]));
    const ids = () => s.workspaceRows().map((ws: sidebar.WorkspaceEntry) => ws.id);
    expect(ids()).toEqual([s.workspaceRef(1), s.workspaceRef(2)]);
    const side = s.sidebarView([]),
      first = side.workspaceY(0),
      second = side.workspaceY(1);
    s.workspaceDragInput(2, second, 0, false);
    s.workspaceDragInput(2, first, 32, false);
    s.workspaceDragInput(2, first, 0, true);
    expect(sent).toContainEqual({ "workspace.move": { target: 2, before: 1 } });
    snapshot.workspaces.reverse();
    await s.settle();
    expect(ids()).toEqual([s.workspaceRef(2), s.workspaceRef(1)]);
  } finally {
    viewer.close(s);
  }
});

test("closing the only machine's last workspace leaves no selectable placeholder", () => {
  const { s } = steering();
  try {
    s.receiveSnapshot({ workspaces: [], panes: [] });
    expect(s.current().id).toBe(0);
    expect(s.workspaceRows()).toEqual([]);
    s.navigateWorkspace(true);
    expect(s.current().id).toBe(0);
  } finally {
    viewer.close(s);
  }
});

test("arrows the sidebar takes keep the repeat window open, so focus goes in and out without the prefix", async () => {
  const { s, sent } = steering();
  try {
    s.focusPane(1);
    await s.input(bytes("\x02\x1b[D"));
    for (let i = 0; i < 3; i++) {
      expect(s.sidebar_focus.cursor).toEqual({ entry: viewerRef.pane(s.machine.id, 1) });
      await s.input(bytes("\x1b[C"));
      expect(s.sidebar_focus).toBeNull();
      expect(s.focused().id).toBe(1);
      await s.input(bytes("\x1b[D"));
    }
    expect(s.sidebar_focus).not.toBeNull();
    // Once the window lapses, the sidebar still takes its arrows, but the next one leaves for the pane.
    s.repeat_until = Date.now() - 1;
    await s.input(bytes("\x1b[C\x1b[D"));
    expect(s.sidebar_focus).toBeNull();
    expect(sent.map(([, text]) => text).join("")).toContain("\x1b[D");
  } finally {
    viewer.close(s);
  }
});

test("the repeat window closes with time or another key, and the arrow goes to the pane", async () => {
  const { s, sent } = steering();
  try {
    s.focusPane(1);
    await s.input(bytes("\x02\x1b[C"));
    expect(s.focused().id).toBe(2);
    s.repeat_until = Date.now() - 1;
    await s.input(bytes("\x1b[D"));
    expect(s.focused().id).toBe(2);
    await s.input(bytes("\x02\x1b[Dx\x1b[C"));
    expect(s.focused().id).toBe(1);
    expect(sent.map(([, text]) => text).join("")).toContain("x");
    expect(sent.at(-1)![0]).toBe(1);
  } finally {
    viewer.close(s);
  }
});

test("a folded sidebar takes focus only as a drawer, which a prefixed command puts away", async () => {
  const update = spyOn(preferences, "update").mockImplementation(() => {});
  const { s } = steering();
  try {
    s.sidebar_open = false;
    s.focusPane(1);
    const area = s.area();
    await s.input(bytes("\x02\x1b[D"));
    expect(s.sidebar_focus).toBeNull();
    expect(s.sidebar_open).toBe(false);
    await s.input(bytes("\x02a"));
    expect(s.sidebar_focus.drawer).toBe("agents");
    expect(s.sidebar_focus.cursor).toEqual({ entry: viewerRef.pane(s.machine.id, 1) });
    expect(s.area()).toEqual(area);
    expect(s.frame()).not.toContain("workspaces");
    await s.key(27);
    expect(s.sidebar_open).toBe(false);
    await s.input(bytes("\x02a"));
    // The prefix keeps the drawer for an arrow, which stays in its list ...
    await s.input(bytes("\x02\x1b[A"));
    expect(s.sidebar_focus.cursor).toEqual({ entry: viewerRef.pane(s.machine.id, 1) });
    // ... and gives the keyboard back for anything else.
    await s.input(bytes("\x02m"));
    expect(s.sidebar_focus).toBeNull();
    expect(s.sidebar_open).toBe(false);
    expect(s.focused().id).toBe(1);
  } finally {
    update.mockRestore();
    viewer.close(s);
  }
});

test("the sidebar's cursor ghosts an agent no pane shows, where entering it puts it", async () => {
  const { s } = steering();
  try {
    s.prefs.sidebar_render = "dual_all";
    s.prefs.sidebar_sorts = { dual_all: "manual" };
    s.focusPane(1);
    await s.input(bytes("\x02\x1b[D\x1b[B"));
    // Pane 2 is on screen, so nothing is ghosted.
    expect(s.sidebar_focus.cursor).toEqual({ entry: viewerRef.pane(s.machine.id, 2) });
    expect(s.sidebarGhost()).toBeNull();
    // Cross the next workspace header to its agent.
    await s.input(bytes("\x1b[B\x1b[B"));
    expect(s.sidebar_focus.cursor).toEqual({ entry: viewerRef.pane(s.machine.id, 3) });
    const ghost = s.sidebarGhost();
    expect(ghost.pane.id).toBe(3);
    expect(ghost.area).toEqual(s.area());
    // Selecting and then deselecting the row must keep the current pane visible.
    await s.input(bytes(" "));
    expect(s.sidebarGhost()).toBeNull();
    await s.input(bytes(" "));
    expect(s.agent_selection.targets).toEqual([]);
    expect(s.sidebarGhost()).toBeNull();
    await s.key(13);
    expect(s.focused().id).toBe(3);
    expect(s.layoutView().placements(s.area())).toEqual([{ id: 3, rect: ghost.rect }]);
    // Ghosting a hibernated agent doesn't wake it, and a drawer's ghost
    // is laid out in the folded sidebar's area.
    s.focusPane(1);
    s.pane(3).dormant = true;
    s.sidebar_open = false;
    // Up passes the workspace header, then wraps.
    await s.input(bytes("\x02a\x1b[A\x1b[A"));
    expect(s.sidebar_focus.cursor).toEqual({ entry: viewerRef.pane(s.machine.id, 3) });
    expect(s.sidebarGhost().area.x).toBe(0);
    await s.expireInput();
    expect(s.pane(3).dormant).toBe(true);
  } finally {
    viewer.close(s);
  }
});

test("the sidebar's cursor previews a workspace it isn't on, as switching to it shows it", async () => {
  const { s } = steering();
  try {
    s.focusPane(1);
    await s.input(bytes("\x02w"));
    expect(s.sidebar_focus.cursor).toEqual({ workspace: s.workspaceRef(1) });
    expect(s.sidebarWorkspaceGhost()).toBeNull();
    expect(s.frame()).not.toContain("┄┄ ");
    await s.input(bytes("\x1b[B"));
    const ghost = s.sidebarWorkspaceGhost();
    expect(ghost.name).toBe("/b");
    expect(s.frame()).toContain("┄┄ ");
    await s.key(13);
    expect(s.current().id).toBe(2);
    expect(s.layoutView().placements(s.area())).toEqual(ghost.view.placements(s.area()));
    expect(s.frame()).not.toContain("┄┄ ");
  } finally {
    viewer.close(s);
  }
});

test("prefixed arrows walk past the last pane into the review panel, and left goes back to the focused pane", async () => {
  const { s, sent } = steering();
  try {
    s.focusPane(1);
    await s.input(bytes("\x02e"));
    expect(s.keyboard).toBe("review");
    await s.input(bytes("\x02\x1b[D"));
    expect(s.keyboard).toBe("pane");
    expect(s.focused().id).toBe(1);
    await s.input(bytes("\x02\x1b[C\x02\x1b[C"));
    expect(s.focused().id).toBe(2);
    expect(s.keyboard).toBe("review");
    // Inside the repeat window, the panel takes plain arrows itself.
    await s.input(bytes("\x1b[D\x1b[B"));
    expect(s.keyboard).toBe("review");
    // Prefixed, up and down move between its file list and the diff under it,
    // as between the sidebar's lists; past either, and right, focus stays.
    s.frame();
    expect(s.review.pane).toBe(2);
    await s.input(bytes("\x02\x1b[B"));
    expect(s.review.review(2).part).toBe("diff");
    await s.input(bytes("\x02\x1b[B\x02\x1b[C"));
    expect(s.keyboard).toBe("review");
    expect(s.review.review(2).part).toBe("diff");
    await s.input(bytes("\x02\x1b[A"));
    expect(s.review.review(2).part).toBe("tree");
    await s.input(bytes("\x02\x1b[A"));
    expect(s.keyboard).toBe("review");
    await s.input(bytes("\x02\x1b[D"));
    expect(s.keyboard).toBe("pane");
    expect(s.focused().id).toBe(2);
    // A closed panel takes nothing.
    await s.input(bytes("\x02\x1b[C\x02e\x02\x1b[C"));
    expect(s.review.open).toBe(false);
    expect(s.keyboard).toBe("pane");
    expect(sent).toEqual([]);
  } finally {
    s.review.hide();
    viewer.close(s);
  }
});

test("the keyboard has one holder: the sidebar, the review panel and a press hand it between them", async () => {
  const update = spyOn(preferences, "update").mockImplementation(() => {});
  const { s } = steering();
  try {
    s.focusPane(2);
    await s.input(bytes("\x02e\x02w"));
    expect(s.sidebar_focus.cursor).toEqual({ workspace: s.workspaceRef(1) });
    expect(s.reviewKeys()).toBe(false);
    await s.input(bytes("\x02e"));
    expect(s.keyboard).toBe("review");
    expect(s.sidebar_focus).toBeNull();
    // Moving to the review panel puts a drawer away.
    s.sidebar_open = false;
    await s.input(bytes("\x02a\x02e"));
    expect(s.keyboard).toBe("review");
    expect(s.sidebar_open).toBe(false);
    // A press on a pane gives the keyboard back; one in the panel takes it.
    await mouseInput(s, "\x1b[<0;5;5M");
    await mouseInput(s, "\x1b[<0;5;5m");
    expect(s.keyboard).toBe("pane");
    await mouseInput(s, `\x1b[<0;${s.width - 5};5M`);
    await mouseInput(s, `\x1b[<0;${s.width - 5};5m`);
    expect(s.keyboard).toBe("review");
    // Closing the panel gives the keyboard back too.
    await s.input(bytes("\x02e"));
    expect(s.review.open).toBe(false);
    expect(s.keyboard).toBe("pane");
  } finally {
    s.review.hide();
    update.mockRestore();
    viewer.close(s);
  }
});

test("the launcher names a new worktree, then adds it before starting the agent there", async () => {
  const snapshot = folders("/src/app");
  Object.assign(snapshot.workspaces[0], { worktrees: worktrees.app() });
  const sent: [string, any][] = [];
  let refuse: string | null = "BranchExists";
  const s: any = new Controller({
    request: transport(async (op, fields) => {
      sent.push([op, fields]);
      if (op === "worktree.add" && refuse) return { err: refuse };
      if (op === "session.command") return { result: { pane: 1 } };
      if (op === "git.branches")
        return {
          branches: [
            { ref: "refs/heads/main", name: "main", at: 2 },
            { ref: "refs/heads/topic", name: "topic", at: 1 },
          ],
        };
      return snapshot;
    }).request,
  });
  s.receiveSnapshot(snapshot);
  s.input_state.attached = true;
  s.openLauncher(true, "/src/app-topic");
  s.agent_launcher.selected = "claude";
  await s.key("w".charCodeAt(0));
  expect([s.agent_launcher.worktree.mode, s.agent_launcher.worktree.focus]).toEqual(["open", "branch"]);
  // Browsing fills Branch while preserving the list and its caret.
  await s.input(bytes("\x1b[A"));
  expect([s.agent_launcher.worktree.focus, s.agent_launcher.worktree.field.name()]).toEqual(["branch", "topic"]);
  await s.input(bytes("\x1bOA"));
  expect(s.agent_launcher.worktree.field.name()).toBe("main");
  await s.key(13);
  expect(s.agent_launcher.cwd).toBe("/src/app");
  await s.key("w".charCodeAt(0));
  await s.input(bytes("\x1b[200~top\x1b[201~"));
  expect(s.agent_launcher.worktree.typed).toBe("top");
  const box = () => s.agent_launcher.worktreeBox(s.width, s.height, s.sidebarView([]));
  const mouse = (button: number, x: number, y: number, release = false) =>
    s.input(bytes(`\x1b[<${button};${x + 1};${y + 1}${release ? "m" : "M"}`));
  await mouse(35, box().label_x, box().list);
  expect(s.agent_launcher.worktree.field.name()).toBe("top");
  await mouse(0, box().label_x, box().list);
  await mouse(0, box().label_x, box().list, true);
  expect(s.agent_launcher.worktree.field.name()).toBe("topic");
  expect(s.agent_launcher.worktree.focus).toBe("branch");
  // Escape closes the box from the form in one press.
  await s.key(27);
  expect([s.agent_launcher.worktree.mode, s.agent_launcher === null]).toEqual(["closed", false]);
  await s.key("w".charCodeAt(0));
  for (const byte of bytes("log in")) await s.key(byte);
  // Tab moves to From, which searches the branches the daemon listed.
  await s.key(9);
  expect(s.agent_launcher.worktree.focus).toBe("from");
  // There Escape only dismisses From's list.
  await s.key(27);
  expect([s.agent_launcher.worktree.mode, s.agent_launcher.worktree.focus]).toEqual(["open", "branch"]);
  await s.key(9);
  for (const byte of bytes("top")) await s.key(byte);
  await s.key(13);
  expect(s.agent_launcher.worktree.focus).toBe("branch");
  // Enter plans the new worktree at once.
  await s.key(13);
  expect(s.agent_launcher.worktree.mode).toBe("closed");
  expect(s.agent_launcher.worktree.planned).toEqual({
    branch: "log-in",
    base: "refs/heads/topic",
    base_name: "topic",
    path: "/src/app/.worktrees/log-in",
  });
  expect(s.agent_launcher.place().label).toBe("log-in");
  expect(sent.some(([op]) => op === "session.command" || op === "worktree.add")).toBe(false);
  // Git refuses: the form comes back with why, and nothing launches.
  await s.key("a".charCodeAt(0));
  expect([s.agent_launcher.worktree.mode, s.agent_launcher.worktree.focus]).toEqual(["open", "branch"]);
  expect(s.agent_launcher.worktree.error).toBe("A branch named log-in exists already");
  expect(sent.some(([op]) => op === "session.command")).toBe(false);
  refuse = null;
  // So does a click on the footer's button.
  const button = box();
  await mouse(0, button.rect.x + button.rect.w - 5, button.footer);
  expect(s.agent_launcher.worktree.mode).toBe("closed");
  await mouse(0, button.rect.x + button.rect.w - 5, button.footer, true);
  await s.key("a".charCodeAt(0));
  const add = sent.findLast(([op]) => op === "worktree.add")!;
  expect(add[1]).toEqual({
    workspace: 1,
    path: "/src/app/.worktrees/log-in",
    branch: "log-in",
    base: "refs/heads/topic",
  });
  const create = sent.find(([op]) => op === "session.command")!;
  expect(create[1].command["agent.create"]).toEqual({
    workspace: 1,
    cwd: "/src/app/.worktrees/log-in",
    provider: "claude",
  });
});

/** An attached controller whose session commands land in `sent`, each making
 * pane 1, unless `fail` names the error one gets instead. */
function recording(snapshot: any, fail?: (command: any) => string | undefined) {
  const sent: any[] = [];
  const s = controller(async (op, fields: any) => {
    const runtime = {
      panes: s.runtime.panes.map((p: Pane) => ({ agent: () => p.agent, account: () => p.account })),
      workspaces: s.runtime.workspaces,
      sessions: [],
      account_hidden: s.runtime.account_hidden,
      changed() {},
    } as unknown as Runtime;
    if (op === "account.remove")
      return { deleted: await accountService.remove(runtime, fields.provider, fields.account) };
    if (op === "account.restore") return { account: accountService.restore(runtime, fields.provider, fields.account) };
    if (op === "launcher.catalog") return { agents: [], data: { accounts: [], removed: [] } };
    if (op !== "session.command") return snapshot;
    sent.push(fields.command);
    const err = fail?.(fields.command);
    return err === undefined ? { result: { pane: 1 } } : { err };
  });
  s.receiveSnapshot(snapshot);
  s.input_state.attached = true;
  return { s, sent };
}

test("both launch screens discover snapshot accounts before offering them", () => {
  const { s } = recording({
    ...folders("/src/app"),
    accounts: [{ provider: "claude", account: "/accounts/work", name: "work", managed: true }],
  });
  s.openLauncher(true);
  const launch: agentLauncher.Menu = s.agent_launcher;
  launch.profiles = [];
  const row = agentLauncher.Row.of("claude", "/accounts/work");
  expect(launch.rows()).toContain(row);
  expect(launch.shown(row)).toBe(false);
  expect(launch.discovering()).toContain("Claude Code · work");
  expect(launch.cells(row)).toContain("Claude Code · work");
  launch.manage();
  expect(launch.manageModel().agents.map(a => a.label)).toContain("Claude Code · work");
  expect(launch.manageModel().agents.find(a => a.account === "/accounts/work")?.managed).toBe(true);
  expect(launch.manager.items(launch.manageModel()).have).toEqual([]);
});

test.each(["\x1b[H", "\x1b[F"])("explicit launcher selection survives discovery (%j)", async key => {
  const { s } = recording(folders("/src/app"));
  s.openLauncher(true);
  const launch: agentLauncher.Menu = s.agent_launcher;
  launch.profiles = [];
  launch.select("claude");
  expect(launch.selected).toBe("terminal");
  await s.input(bytes(key));
  launch.preview = agentLauncher.preview({ pending: false });
  launch.normalize();
  expect(launch.selected).toBe("terminal");
});

test("an account's row starts its agent there, and resuming keeps a conversation's account", async () => {
  const snapshot = {
    ...folders("/src/app"),
    accounts: [{ provider: "claude", account: "/accounts/work", name: "work", managed: true }],
  };
  const { s, sent } = recording(snapshot);
  Object.assign(s.launch_previews, {
    cwd: "/src/app",
    preview: agentLauncher.preview({
      pending: false,
      accounts: [{ provider: "claude", account: "/accounts/work", name: "work" }],
    }),
  });
  s.openLauncher(true);
  // Codex, Claude Code, then Claude Code · work.
  await s.key("2".charCodeAt(0));
  expect(sent.at(-1)["agent.create"]).toEqual({
    workspace: 1,
    cwd: "/src/app",
    provider: "claude",
    account: "/accounts/work",
  });
  s.openLauncher(true);
  expect(s.agent_launcher.selected).toBe(agentLauncher.Row.of("claude", "/accounts/work"));
  await s.key(13);
  expect(sent.at(-1)["agent.create"].account).toBe("/accounts/work");
  await s.resumeEntry(
    {
      provider: "claude",
      account: "/accounts/work",
      session: "s1",
      title: "",
      first: "",
      last: "",
      cwd: "/src/app",
      branch: "",
      updated_at: 1,
      interrupted: false,
    },
    1,
  );
  expect(sent.at(-1)["agent.resume"]).toEqual({
    workspace: 1,
    cwd: "/src/app",
    provider: "claude",
    session: "s1",
    account: "/accounts/work",
  });
});

test.each(["launcher", "settings"] as const)(
  "%s management saves names, flags and environment in the shared model",
  async source => {
    using _folder = accountsFolder("corgi-manage-", base => ({ CLAUDE_CONFIG_DIR: join(base, "default") }));
    const { s, sent } = recording(folders("/src/app"));
    s.launch_previews.preview = agentLauncher.preview({ pending: false });
    s.launch_previews.cwd = "/src/app";
    const launch = await openManagement(s, source);
    launch.manager.at = agentManager.agentKey("claude", "");
    await s.key(13);
    for (const ch of "home") await s.key(ch.charCodeAt(0));
    await s.key(9);
    await s.key(9);
    for (const ch of "--model sonnet") await s.key(ch.charCodeAt(0));
    await s.key(9);
    await s.key(13);
    for (const ch of "API_TIMEOUT_MS") await s.key(ch.charCodeAt(0));
    await s.key(9);
    for (const ch of "60000") await s.key(ch.charCodeAt(0));
    await s.key(13);
    expect(accounts.launchOptions("claude", "")).toEqual({ flags: "", env: [] });
    await s.input(bytes("\x1b[B"));
    await s.key(13);
    expect(sent).toEqual([
      {
        "agent.launcher.configure": {
          row: "claude",
          name: "home",
          model: "auto",
          effort: "default",
          flags: "--model sonnet",
          env: '{"API_TIMEOUT_MS":"60000"}',
        },
      },
    ]);
    // The viewer sends one save; only the daemon writes shared configuration.
    expect(accounts.launchOptions("claude", "")).toEqual({ flags: "", env: [] });
    expect(launch.label("claude")).toBe("Claude Code · home");
    expect(launch.manager.page).toBe("list");
  },
);

test.each(["launcher", "settings"] as const)(
  "cancelling sign-in returns to %s management with its search and selection",
  async source => {
    // Its folder is staged at once, so in a state folder of its own, sharing
    // a default account's setup of its own.
    using folder = accountsFolder("corgi-manage-", base => ({
      CORGI_CLAUDE_BIN: "/usr/bin/true",
      CLAUDE_CONFIG_DIR: join(base, "claude"),
    }));
    const { s, sent } = recording(folders("/src/app"));
    try {
      s.remoteSignin = (provider: Provider, account: string, adding: boolean, host: signin.Host) =>
        signin.adding(provider, null, host);
      await openManagement(s, source);
      await s.key(27);
      expect(s.agent_launcher).toBeNull();
      expect(s.corgi_setup).toBeNull();
      const launch = await openManagement(s, source),
        setup = s.corgi_setup;
      await s.key(47);
      for (const ch of "claude") await s.key(ch.charCodeAt(0));
      launch.manager.at = "add:claude";
      await s.key(9);
      const before = sent.length;
      await s.key(13);
      expect(s.agent_launcher).toBeNull();
      // It signs in straight away, with no agent or name to ask for.
      expect(s.signin).toMatchObject({ adding: true, provider: "claude", name: null, cwd: "/src/app" });
      expect(s.signin.staged.dir).toBe(join(folder.base, "corgi", "accounts", "claude", "1"));
      expect(s.signin.stage.kind === "signin" || s.signin.stage.dialog.heading.includes("didn't start")).toBe(true);
      expect(sent.length).toBe(before);
      const staged = s.signin.staged;
      await s.input(bytes("\x03"));
      expect(s.signin).toBeNull();
      expect(s.agent_launcher).toBe(source === "launcher" ? launch : null);
      expect(s.corgi_setup).toBe(setup);
      expect(launch.managing).toBe(true);
      expect(launch.manager.query.name()).toBe("claude");
      expect(launch.manager.at).toBe("add:claude");
      expect(launch.manager.focus).toBe("list");
      expect(existsSync(staged.dir)).toBe(false);
      expect(existsSync(staged.temp)).toBe(false);
    } finally {
      s.signin?.abandon();
    }
  },
);

test("the launcher's history leaves out conversations from a provider the viewer doesn't know", () => {
  const { s } = recording(folders("/src/app")),
    entry = (provider: string, session: string) => ({
      provider,
      session,
      title: session,
      first: "",
      last: "",
      cwd: "/src/app",
      branch: "",
      updated_at: 1,
      interrupted: false,
    });
  s.launch_previews.history = { pending: false, entries: [entry("future", "a"), entry("codex", "b")] as any };
  s.openLauncher(true);
  expect(s.agent_launcher.history.entries.map((e: any) => [e.provider, e.session])).toEqual([["codex", "b"]]);
});
test("history stars follow the current workspace and refresh while the launcher stays open", () => {
  const base = folders("/a", "/b"),
    snapshot = {
      ...base,
      workspaces: base.workspaces.map(ws => ({
        ...ws,
        starred_sessions: [{ provider: "claude", session: ws.id === 1 ? "first" : "second" }],
      })),
    },
    { s } = recording(snapshot),
    stars = () => (s.agent_launcher.history.entries as launcherResume.Entry[]).map(e => [e.session, e.starred]);
  s.launch_previews.history = {
    pending: false,
    entries: ["first", "second"].map(session =>
      launcherResume.historyEntry({ provider: "claude", session, cwd: "/a", updated_at: 1 }),
    ),
  };
  try {
    s.openLauncher(true);
    expect(stars()).toEqual([
      ["first", true],
      ["second", false],
    ]);
    s.switchWorkspace(2);
    s.openLauncher(true);
    expect(stars()).toEqual([
      ["first", false],
      ["second", true],
    ]);
    snapshot.workspaces[0].starred_sessions.push({ provider: "claude", session: "second" });
    snapshot.workspaces[1].starred_sessions = [];
    s.receiveSnapshot(snapshot);
    expect(stars()).toEqual([
      ["first", false],
      ["second", false],
    ]);
    s.switchWorkspace(1);
    s.openLauncher(true);
    expect(stars()).toEqual([
      ["first", true],
      ["second", true],
    ]);
  } finally {
    viewer.close(s);
  }
});

/** The launcher over a preview that lists Claude Code's `work` account. */
function withWork(option: object = {}) {
  const recorded = recording(folders("/src/app"));
  Object.assign(recorded.s.launch_previews, {
    cwd: "/src/app",
    preview: agentLauncher.preview({
      pending: false,
      accounts: [{ provider: "claude", account: "/accounts/work", name: "work", option }],
    }),
  });
  recorded.s.openLauncher(true);
  return recorded;
}
const work = agentLauncher.Row.of("claude", "/accounts/work");

test.each([false, true])(
  "Manage deletes secondary accounts, guarding running agents and external folders (created: %s)",
  async created => {
    using folder = accountsFolder("corgi-manage-remove-", () => ({ CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR }));
    const signOut = spyOn(signin, "signOut").mockResolvedValue(undefined),
      dir = join(folder.base, "imported");
    mkdirSync(dir);
    try {
      const account = created
        ? await accounts.adopt(accounts.stage("claude", "work"))
        : accounts.add("claude", "work", dir);
      const accountFile = readFileSync(accounts.path(), "utf8");
      const credential = join(account.dir, "test-credential");
      writeFileSync(credential, "signed in");
      const { s, sent } = withWork();
      s.runtime.panes[0].agent.provider = "claude";
      s.runtime.panes[0].account = account.dir;
      s.agent_launcher.preview.accounts[0].account = account.dir;
      await s.input(bytes("\x1b[C"));
      const manager = s.agent_launcher.manager;
      manager.at = agentManager.agentKey("claude", account.dir);
      await s.key(47);
      for (const ch of "work") await s.key(ch.charCodeAt(0));
      for (let now = 1000; now <= 3000; now += 50) {
        setSystemTime(new Date(now));
        await s.key(127);
      }
      expect(manager.removal).toBeNull();
      expect(accounts.named("work")).not.toBeNull();
      expect(s.textField()).toBe(manager.query.area);
      await s.key(9);
      expect(manager.focus).toBe("list");
      expect(s.textField()).toBeNull();
      await s.input(bytes("\x1b[200~ignore me\x1b[201~"));
      expect(manager.query.name()).toBe("");
      for (let now = 4000; now <= 7000; now += 50) {
        setSystemTime(new Date(now));
        await s.key(127);
        if (manager.error) break;
      }
      expect(accounts.named("work")).not.toBeNull();
      expect(readFileSync(credential, "utf8")).toBe("signed in");
      expect(readFileSync(accounts.path(), "utf8")).toBe(accountFile);
      expect(sent).toEqual([]);
      await Promise.all([...s.account_removals.values()].map((job: any) => job.task));
      await s.finishAccountRemovals();
      expect(manager.error).toContain("Close the agent");
      expect(signOut).not.toHaveBeenCalled();
      s.runtime.panes[0].agent.provider = null;
      manager.open(agentManager.agentKey("claude", account.dir));
      for (let now = 9000; now <= 12000; now += 50) {
        setSystemTime(new Date(now));
        await s.key(127);
      }
      await Promise.all([...s.account_removals.values()].map((job: any) => job.task));
      await s.finishAccountRemovals();
      expect(accounts.named("work")).toBeNull();
      expect(s.agent_launcher.preview.accounts).toEqual([]);
      expect(manager.error).toBe("");
      expect(existsSync(account.dir)).toBe(!created);
      if (created) expect(signOut).toHaveBeenCalledWith(account);
      else {
        expect(signOut).not.toHaveBeenCalled();
        expect(readFileSync(credential, "utf8")).toBe("signed in");
      }
      accounts.reset();
      expect(accounts.named("work")).toBeNull();
    } finally {
      setSystemTime();
      signOut.mockRestore();
    }
  },
);

test("a signed-out account's row signs in to it over the panes instead of starting its agent", async () => {
  using _bin = scopedEnv({ CORGI_CLAUDE_BIN: "/usr/bin/true" });
  const { s, sent } = withWork({ signed_in: false });
  s.remoteSignin = (provider: Provider, account: string, adding: boolean, host: signin.Host) =>
    signin.signingIn({ provider, dir: account, name: "work", managed: true }, host);
  s.agent_launcher.selected = work;
  await s.key(13);
  expect(sent).toEqual([]);
  expect(s.agent_launcher).toBeNull();
  expect(s.signin).toMatchObject({ adding: false, provider: "claude", name: "work", dir: "/accounts/work" });
  s.signin.abandon();
});

test("space in Manage hides a row in the current workspace's picker only", async () => {
  const { s, sent } = withWork(),
    id = s.current().id;
  await s.input(bytes("\x1b[C"));
  s.agent_launcher.manager.at = agentManager.agentKey("claude", "/accounts/work");
  await s.key(32);
  expect(sent.at(-1)).toEqual({ "agent.workspace_visibility": { workspace: id, row: work, shown: false } });
  expect(s.agent_launcher.shown(work)).toBe(false);
  expect(s.agent_launcher.manageModel().agents.find((a: agentManager.Agent) => a.account)).toMatchObject({
    shown: true,
    here: false,
  });
  // The daemon's snapshot keeps it so.
  s.current().launcher_hidden = [work];
  await s.pollLauncher(false);
  expect(s.agent_launcher.shown(work)).toBe(false);
  expect(s.agent_launcher.manager.at).toBe(agentManager.agentKey("pi", ""));
  s.agent_launcher.manager.at = agentManager.agentKey("claude", "/accounts/work");
  await s.key(32);
  expect(sent.at(-1)).toEqual({ "agent.workspace_visibility": { workspace: id, row: work, shown: true } });
  expect(s.agent_launcher.shown(work)).toBe(true);
});

test("an account's row has a YOLO and launcher membership of its own, apart from its provider's", async () => {
  const { s, sent } = withWork();
  s.agent_launcher.selected = work;
  // The toggle shows once the daemon has it; input doesn't wait for it.
  await s.key("y".charCodeAt(0));
  await s.settle();
  expect(sent.at(-1)).toEqual({ "agent.yolo": { provider: "claude", enabled: true, account: "/accounts/work" } });
  expect([s.agent_launcher.yoloOf(work), s.agent_launcher.yoloOf("claude")]).toEqual([true, false]);
  s.agent_launcher.selected = "claude";
  // An older daemon refuses an account, so the default's row sends none.
  await s.key("y".charCodeAt(0));
  await s.settle();
  expect(sent.at(-1)).toEqual({ "agent.yolo": { provider: "claude", enabled: true } });
  await s.input(bytes("\x1b[C"));
  s.agent_launcher.manager.at = agentManager.agentKey("claude", "/accounts/work");
  s.runtime.account_hidden = ["/accounts/work"];
  s.agent_launcher.account_hidden = ["/accounts/work"];
  await s.manageAction({
    kind: "show",
    agent: s.agent_launcher.manageModel().agents.find((a: agentManager.Agent) => a.account === "/accounts/work"),
  });
  expect(sent.at(-2)).toEqual({
    "agent.visibility": { hidden: byProvider(() => false), hidden_accounts: [] },
  });
  expect(sent.at(-1)).toEqual({ "agent.workspace_visibility": { workspace: s.current().id, row: work, shown: true } });
  expect([s.agent_launcher.hiddenOf(work), s.agent_launcher.hiddenOf("claude")]).toEqual([false, false]);
  s.agent_launcher.manager.at = agentManager.agentKey("claude", "");
  await s.manageAction({
    kind: "remove",
    agent: s.agent_launcher.manageModel().agents.find((a: agentManager.Agent) => a.provider === "claude" && !a.account),
  });
  expect(sent.at(-1)).toEqual({
    "agent.visibility": { hidden: byProvider(p => p === "claude") },
  });
});

test.each(["pi", "omp"] as const)(
  "Add agent keeps an explicit signed-out %s choice in the launcher",
  async provider => {
    const { s, sent } = withWork(),
      launch = s.agent_launcher;
    launch.preview.installed[provider] = true;
    Object.assign(launch.preview.options[provider], { signed_in: false, pending: false });
    expect(launch.shown(provider)).toBe(false);
    launch.manage();
    launch.manager.open(`found:${provider}:`);
    const action = launch.manager.key(13, launch.manageModel());
    expect(action?.kind).toBe("show");
    await s.manageAction(action);
    expect(sent.at(-1)).toEqual({
      "agent.workspace_visibility": { workspace: s.current().id, row: provider, shown: true },
    });
    expect(launch.added).toContain(provider);
    expect(launch.shown(provider)).toBe(true);
    expect(launch.manageModel().agents.find((a: agentManager.Agent) => a.provider === provider)?.shown).toBe(true);
  },
);

test("dragging a signed-out default from Add agent remembers the explicit choice", async () => {
  const { s, sent } = withWork(),
    launch = s.agent_launcher;
  launch.preview.installed.pi = true;
  Object.assign(launch.preview.options.pi, { signed_in: false, pending: false });
  expect(launch.shown("pi")).toBe(false);
  await s.manageAction({ kind: "move", row: "pi", before: "claude", order: ["claude", "pi"], shown: true });
  expect(sent.at(-1)).toEqual({
    "agent.launcher.move": {
      workspace: s.current().id,
      row: "pi",
      before: "claude",
      order: ["claude", "pi"],
      shown: true,
    },
  });
  expect(launch.added).toContain("pi");
  expect(launch.shown("pi")).toBe(true);
  launch.preview.options.claude.signed_in = true;
  expect(launch.shown("pi")).toBe(true);
});

test("the launcher lights the checkout it starts agents in, as the overview lights a worktree", () => {
  const snapshot = folders("/src/app");
  Object.assign(snapshot.workspaces[0], { worktrees: worktrees.app() });
  const { s } = recording(snapshot);
  s.openLauncher(true, "/src/app-topic");
  expect(s.spotlight()).toEqual({ workspace: s.workspaceRef(1), path: "/src/app-topic" });
  expect(s.agent_launcher.place().aside).toBe(true);
  s.closeLauncher();
  expect(s.spotlight()).toBeNull();
  // The main checkout lights the workspace's own rows; a worktree yet to be
  // added has no rows, so everything fades.
  s.openLauncher(true, "/src/app");
  expect(s.spotlight()).toEqual({ workspace: s.workspaceRef(1), path: null });
  expect(s.agent_launcher.place().aside).toBe(false);
  s.agent_launcher.worktree.planned = { branch: "next", base: "refs/heads/main", base_name: "main", path: "/src/n" };
  expect(s.spotlight()).toEqual({ workspace: s.workspaceRef(1), path: "/src/n" });
  s.closeLauncher();
  // An agent started on main that writes in topic is listed under topic,
  // so the launcher opened beside it starts there.
  Object.assign(snapshot.panes[0], { cwd: "/src/app", agent: { ...snapshot.panes[0].agent, provider: "codex" } });
  (snapshot.workspaces[0] as any).worktrees.agents = [
    { target: { pane: 1 }, path: "/src/app-topic", source: "write", stale: false },
  ];
  s.receiveSnapshot(snapshot);
  s.openLauncher(true);
  expect([s.agent_launcher.cwd, s.agent_launcher.place().label]).toEqual(["/src/app-topic", "topic"]);
  expect(s.spotlight()).toEqual({ workspace: s.workspaceRef(1), path: "/src/app-topic" });
  s.closeLauncher();
  // Beside a terminal in a folder of main it starts at the workspace's root,
  // beside an agent in a folder of topic at topic's root.
  Object.assign(snapshot.panes[0], { cwd: "/src/app/lib", agent: { ...snapshot.panes[0].agent, provider: null } });
  (snapshot.workspaces[0] as any).worktrees.agents = [];
  s.receiveSnapshot(snapshot);
  s.openLauncher(true);
  expect(s.agent_launcher.cwd).toBe("/src/app");
  s.closeLauncher();
  Object.assign(snapshot.panes[0], {
    cwd: "/src/app-topic/lib",
    agent: { ...snapshot.panes[0].agent, provider: "codex" },
  });
  s.receiveSnapshot(snapshot);
  s.openLauncher(true);
  expect(s.agent_launcher.cwd).toBe("/src/app-topic");
});

test("an agent's review and the launcher's Where read the checkout the list puts it under", () => {
  // Two workspaces on one repository, each with a Codex pane started on main.
  const snapshot = folders("/src/app", "/src/app");
  snapshot.panes.forEach((pane, i) =>
    Object.assign(pane, {
      cwd: "/src/app",
      agent: { ...pane.agent, provider: "codex", cwd: "/src/app", session: `s${i + 1}` },
    }),
  );
  for (const ws of snapshot.workspaces) Object.assign(ws, { worktrees: worktrees.app() });
  const { s } = recording(snapshot);
  const placed = () => s.running.map((o: launcherResume.Open) => [o.session, o.folder]);
  expect(s.reviewTarget().cwd).toBe("/src/app");
  expect(placed()).toEqual([
    ["s1", "/src/app"],
    ["s2", "/src/app"],
  ]);
  // Started on main but writing in topic, it's listed under topic, by its
  // own workspace while another is current.
  (snapshot.workspaces[0] as any).worktrees.agents = [
    { target: { pane: 1 }, path: "/src/app-topic", source: "write", stale: false },
  ];
  (snapshot.workspaces[1] as any).worktrees.agents = [
    { target: { pane: 2 }, path: "/src/app-topic", source: "write", stale: false },
  ];
  s.receiveSnapshot(snapshot);
  expect(s.current().id).toBe(1);
  expect(s.reviewTarget().cwd).toBe("/src/app-topic");
  expect(placed()).toEqual([
    ["s1", "/src/app-topic"],
    ["s2", "/src/app-topic"],
  ]);
  // Unplaced, it's where its agent is now, not where it started.
  (snapshot.workspaces[1] as any).worktrees.agents = [];
  Object.assign(snapshot.panes[1].agent, { cwd: "/src/app-topic/lib" });
  s.receiveSnapshot(snapshot);
  expect(placed()[1]).toEqual(["s2", "/src/app-topic/lib"]);
});

test("a worktree's menu shows its diff line and opens its folder in a waiting shell or a new tab", async () => {
  const snapshot = folders("/src/app");
  Object.assign(snapshot.panes[0], {
    cwd: "/src/app-topic",
    agent: { ...snapshot.panes[0].agent, provider: "codex", cwd: "/src/app-topic" },
  });
  Object.assign(snapshot.workspaces[0], {
    worktrees: worktrees.app([{ target: { pane: 1 }, path: "/src/app-topic", source: "write", stale: false }]),
  });
  const sent: [string, any][] = [];
  let waiting: number[] = [];
  const s: any = new Controller({
    request: transport(async (op, fields) => {
      sent.push([op, fields]);
      if (op === "pane.idle")
        return { panes: waiting.map(pane => ({ pane, tab: 1, workspace: 1, cwd: "/src/app-topic" })) };
      if (op === "session.command") return { result: { pane: 1 } };
      return snapshot;
    }).request,
  });
  const changed = s.review_summaries.changed;
  s.review_summaries = new summaries.Summaries(async cwd => ({ root: cwd, runs: [[`${cwd} changed`, "faint"]] }));
  s.review_summaries.changed = changed;
  s.width = 120;
  s.height = 40;
  s.receiveSnapshot(snapshot);
  // Its agent's section names the worktree in a subhead, which opens its menu.
  const heading = s.sidebarEntries().find((e: sidebar.Entry) => sidebar.isSubhead(e.target));
  expect(heading.target).toMatchObject({ workspace: s.workspaceRef(1), checkout: "/src/app-topic" });
  s.openWorktreeMenu(heading, 5, 5);
  expect(s.tab_menu.highlightedItem()).toBe("review");
  expect(s.tab_menu.details.get("review").runs).toBeNull();
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(s.tab_menu.details.get("review").runs).toEqual([["/src/app-topic changed", "faint"]]);
  expect(s.tab_menu.details.get("copy-path").runs).toEqual([["../app-topic", "faint"]]);
  s.input_state.attached = true;
  await s.input(Buffer.from("c"));
  expect(s.tab_menu).toBeNull();
  expect(s.clipboard).toBe("/src/app-topic");
  expect(s.copy_feedback_until).toBeGreaterThan(0);
  s.openWorktreeMenu(heading, 5, 5);
  // No shell waits there, so it opens a tab in the folder.
  await s.tabMenuAction("open-folder");
  expect(sent.find(([op]) => op === "pane.idle")![1]).toEqual({ workspace: 1, cwd: "/src/app-topic", first: true });
  expect(sent.find(([op]) => op === "session.command")![1].command["pane.create"]).toMatchObject({
    workspace: 1,
    cwd: "/src/app-topic",
  });
  // One that waits is focused instead.
  sent.length = 0;
  waiting = [1];
  s.openWorktreeMenu(heading, 5, 5);
  await s.tabMenuAction("open-folder");
  expect(sent.some(([op]) => op === "session.command")).toBe(false);
  expect(s.focused().id).toBe(1);
});

test("the agent menu's diff line is read ahead for the focused agent, its neighbours and a hovered row", async () => {
  const panes = [1, 2, 3, 4, 5],
    state = (completed: number) => ({
      workspaces: [
        {
          id: 1,
          name: "/w",
          cwd: "/w",
          model: {
            nodes: panes.map(pane => ({ pane })),
            tabs: panes.map(id => ({ id, root: id - 1, title: "" })),
            revision: 0,
          },
        },
      ],
      panes: panes.map(id => ({
        id,
        workspace: 1,
        tab: id,
        cols: 40,
        rows: 24,
        cwd: "/w",
        agent: {
          provider: "claude",
          name: `agent ${id}`,
          cwd: `/w/${id}`,
          state: "idle",
          attention: "none",
          observation: { completed: id === 2 ? completed : 0, read: 0 },
        },
      })),
      conversations: [],
      headless_sessions: [],
    });
  const s = controller(),
    reads: string[] = [];
  s.review_summaries = new summaries.Summaries(async cwd => {
    reads.push(cwd);
    return { root: cwd, runs: [[cwd, "faint"]] };
  });
  s.width = 120;
  s.height = 40;
  s.input_state.attached = true;
  s.receiveSnapshot(state(0));
  const settle = () => new Promise(resolve => setTimeout(resolve, 10));
  try {
    setSystemTime(new Date(1_000_000));
    s.focusPane(2);
    s.frame();
    await settle();
    // One at a time: the focused agent first, then those beside it.
    expect(reads).toEqual(["/w/2", "/w/1", "/w/3"]);
    // A hovered row waits a moment first, so a sweep down the list reads nothing.
    const entries = s.sidebarEntries(),
      view = s.sidebarView(entries);
    const y = Array.from({ length: 40 }, (_, y) => y).find(y => {
      const target = sidebar.agentAt(view, entries, 5, y)?.target;
      return target === viewerRef.pane(s.machine.id, 5);
    });
    expect(y).toBeDefined();
    s.pointer = { x: 5, y };
    s.frame();
    setSystemTime(new Date(1_000_050));
    s.frame();
    await settle();
    expect(reads).toHaveLength(3);
    setSystemTime(new Date(1_000_150));
    s.frame();
    await settle();
    expect(reads.slice(3)).toEqual(["/w/5"]);
    // Nothing is read again while nothing changes; a turn ending reads its checkout.
    s.frame();
    s.receiveSnapshot(state(1));
    s.frame();
    await settle();
    expect(reads.slice(4)).toEqual(["/w/2"]);
  } finally {
    setSystemTime();
  }
});

test("setup requests models as soon as Clever Corgi is visible without waiting for discovery", async () => {
  const requests: protocol.Op[] = [],
    s = new Controller({
      request: transport(async op => {
        requests.push(op);
        if (op === "inference.configure") return new Promise(() => {});
        return { ok: true };
      }).request,
    }) as any;
  s.receiveSnapshot(folders("/a"));
  s.input_state.attached = true;
  s.width = 100;
  s.height = 30;
  try {
    s.openSetup();
    expect(s.frame()).toContain("Corgi setup");
    await s.corgi_setup.poll(s.rpc(), s.width, s.height);
    expect(requests.filter(op => op === "inference.configure")).toHaveLength(0);
    s.corgi_setup.item = "clever_corgi";
    await s.corgi_setup.poll(s.rpc(), s.width, s.height);
    expect(requests.filter(op => op === "inference.configure")).toHaveLength(1);
    await s.key(13);
    await s.key(13);
    await s.corgi_setup.poll(s.rpc(), s.width, s.height);
    expect(requests.filter(op => op === "inference.configure")).toHaveLength(1);
    expect(s.frame()).toContain("Search models");
    await s.input(bytes("\x1b[D"));
    expect(s.corgi_setup.modelSearch()).toBeNull();
  } finally {
    viewer.close(s);
  }
});

test("About enters Moonlander without sending game input to panes and returns to the same spaceship", async () => {
  const s = controller();
  s.input_state.attached = true;
  s.receiveSnapshot(folders("/a"));
  s.width = 100;
  s.height = 30;
  const setup = SetupMenu.open();
  setup.item = "about";
  setup.openOptions(s.runtime.inference, s.prefs);
  setup.move(false, s.runtime.inference, s.prefs);
  s.corgi_setup = setup;
  await s.input(bytes("\r"));
  expect(s.moonlander).not.toBeNull();
  expect(s.coversPanes()).toBe(true);
  expect(s.overlayOpen()).toBe(true);
  expect(s.frame()).toContain("moonlander");
  await viewer.presented(s);
  await s.input(bytes(" \x1b[D "));
  expect(s.moonlander.engine.game.state).toBe("flying");
  expect(s.moonlander.engine.keys.up).toBe(true);
  expect(s.moonlander.engine.lander.a).toBe(-0.12);
  await s.input(bytes("\x1b[O"));
  expect(s.moonlander.engine.game.paused).toBe(true);
  expect(s.moonlander.engine.keys.up).toBe(false);
  await s.input(bytes("q"));
  expect(s.moonlander).toBeNull();
  expect(s.corgi_setup).toBe(setup);
  expect(setup.item).toBe("about");
  expect(setup.enter(s.runtime.inference, s.prefs)).toEqual({ kind: "moonlander" });
});

test("the About spaceship responds to a click and the game back button restores About", async () => {
  const s = controller();
  s.input_state.attached = true;
  s.receiveSnapshot(folders("/a"));
  s.width = 100;
  s.height = 30;
  const setup = SetupMenu.open();
  setup.item = "about";
  setup.openOptions(s.runtime.inference, s.prefs);
  setup.move(false, s.runtime.inference, s.prefs);
  s.corgi_setup = setup;
  let target: { x: number; y: number } | null = null;
  for (let y = 0; y < 30 && !target; y++)
    for (let x = 0; x < 100; x++) {
      const hit = setup.hit(100, 30, x, y, s.runtime.inference, s.prefs);
      if (hit && "option" in hit && hit.option === setup.cursor) {
        target = { x, y };
        break;
      }
    }
  expect(target).not.toBeNull();
  await s.input(bytes(`\x1b[<0;${target!.x + 1};${target!.y + 1}M\x1b[<0;${target!.x + 1};${target!.y + 1}m`));
  expect(s.moonlander).not.toBeNull();
  await s.input(bytes("\x1b[<0;4;1M\x1b[<0;4;1m"));
  expect(s.moonlander).toBeNull();
  expect(s.corgi_setup).toBe(setup);
});

/** Open either host through its ordinary navigation. */
async function openManagement(s: any, source: "launcher" | "settings"): Promise<LauncherMenu> {
  if (source === "launcher") {
    s.openLauncher(true);
    await s.input(bytes("\x1b[C"));
    return s.agent_launcher;
  }
  s.openSetup();
  while (s.corgi_setup.item !== "agents") await s.key(14);
  await s.key(13);
  return s.corgi_setup.agents;
}

test("settings routes manager paste, command saving, visibility and Back through the shared handlers", async () => {
  const { s, sent } = recording(folders("/src/app"));
  const launch = await openManagement(s, "settings"),
    setup = s.corgi_setup;
  expect(s.agent_launcher).toBeNull();
  launch.manager.at = agentManager.agentKey("claude", "");
  await s.manageAction({
    kind: "remove",
    agent: launch.manageModel().agents.find((a: agentManager.Agent) => a.provider === "claude"),
  });
  expect(sent.at(-1)["agent.visibility"].hidden.claude).toBe(true);
  await s.input(bytes("\x1b[D"));
  expect(setup.focus).toBe("list");
  expect(s.corgi_setup).toBe(setup);
  await s.key(13);
  await s.key(47);
  await s.input(bytes("\x1b[200~custom\x1b[201~"));
  expect(launch.manager.query.name()).toBe("custom");
  expect(s.textField()).toBe(launch.manager.query.area);
  await s.key(9);
  await s.key(13);
  await s.input(bytes("\x1b[200~claude --model opus\x1b[201~"));
  launch.manager.form.save_requested = true;
  await s.input(bytes("\x1b[27u"));
  expect(s.corgi_setup).toBe(setup);
  expect(launch.manager.page).toBe("list");
  expect(launch.manager.query.name()).toBe("custom");
  expect(launch.manager.form.save_requested).toBe(false);
  expect(sent.some((command: any) => "agent.command" in command)).toBe(false);
  await s.key(13);
  expect(launch.manager.form.editor.name()).toBe("");
  await s.input(bytes("\x1b[200~claude --model opus\x1b[201~"));
  const f = launch.manager.form;
  expect(f.editor.name()).toBe("claude --model opus");
  // The daemon has resolved this draft, so Enter saves that exact result.
  f.draft.set(f.editor.name());
  f.resolution = agentLauncher.resolution({
    pending: false,
    semantics: { provider: "claude", suggested_name: "Opus" },
  });
  f.resolution.command.set(f.editor.name());
  await s.key(13);
  expect(sent.at(-1)["agent.command"]).toMatchObject({
    index: 0,
    command: "claude --model opus",
    name: "Opus",
    resolve: false,
  });
  expect(launch.manager.page).toBe("list");
  await s.key(27);
  expect(s.corgi_setup).toBeNull();
  expect(sent.some((command: any) => "pane.create" in command)).toBe(false);
});

test.each([false, true])(
  "slow account deletion returns input immediately and ignores a reopened manager (reopen: %s)",
  async reopen => {
    const { s } = withWork(),
      known = { provider: "claude" as const, dir: "/accounts/work", name: "work", managed: true },
      gate = Promise.withResolvers<void>(),
      find = spyOn(accounts, "find").mockReturnValue(known),
      owns = spyOn(accounts, "owns").mockReturnValue(true),
      signOut = spyOn(signin, "signOut").mockReturnValue(gate.promise),
      remove = spyOn(accounts, "remove").mockResolvedValue(true);
    let pending: Promise<void> | null = null;
    try {
      await s.input(bytes("\x1b[C"));
      const launch = s.agent_launcher,
        manager = launch.manager;
      manager.at = agentManager.agentKey("claude", known.dir);
      manager.key(127, launch.manageModel(), 0);
      let returned = false;
      pending = s.manageAction({
        kind: "remove",
        agent: launch.manageModel().agents.find((a: agentManager.Agent) => a.account === known.dir),
      });
      void pending!.then(() => {
        returned = true;
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(returned).toBe(true);
      expect(signOut).toHaveBeenCalledTimes(1);
      expect(remove).not.toHaveBeenCalled();
      await s.key(9);
      expect(manager.focus).toBe("search");
      if (reopen) {
        manager.open();
        manager.fail("New manager state");
        // A second request cannot start another logout for the same account.
        await s.manageAction({
          kind: "remove",
          agent: launch.manageModel().agents.find((a: agentManager.Agent) => a.account === known.dir),
        });
        expect(signOut).toHaveBeenCalledTimes(1);
        manager.at = agentManager.agentKey("claude", "");
        manager.focus = "list";
        manager.key(127, launch.manageModel(), 1000);
      }
      const newer = reopen ? manager.removal : null;
      gate.resolve();
      await Promise.all([...s.account_removals.values()].map((job: any) => job.task));
      await s.finishAccountRemovals();
      expect(remove).toHaveBeenCalledTimes(1);
      expect(launch.preview.accounts).toEqual([]);
      if (reopen) {
        expect(manager.removal).toBe(newer);
        expect(manager.removal.phase).toBe("held");
      }
    } finally {
      gate.resolve();
      await pending?.catch(() => {});
      await Promise.all([...s.account_removals.values()].map((job: any) => job.task));
      for (const mock of [find, owns, signOut, remove]) mock.mockRestore();
    }
  },
);

test("a failed background logout restores the account row and reports the failure", async () => {
  const { s } = withWork(),
    known = { provider: "claude" as const, dir: "/accounts/work", name: "work", managed: true },
    find = spyOn(accounts, "find").mockReturnValue(known),
    owns = spyOn(accounts, "owns").mockReturnValue(true),
    signOut = spyOn(signin, "signOut").mockRejectedValue(Error("LogoutFailed")),
    remove = spyOn(accounts, "remove").mockResolvedValue(true);
  try {
    await s.input(bytes("\x1b[C"));
    const launch = s.agent_launcher,
      manager = launch.manager;
    manager.at = agentManager.agentKey("claude", known.dir);
    manager.focus = "list";
    manager.key(127, launch.manageModel(), 0);
    await s.manageAction({
      kind: "remove",
      agent: launch.manageModel().agents.find((a: agentManager.Agent) => a.account === known.dir),
    });
    await Promise.all([...s.account_removals.values()].map((job: any) => job.task));
    await s.finishAccountRemovals();
    expect(remove).not.toHaveBeenCalled();
    expect(manager.removal).toBeNull();
    expect(manager.error).toContain("LogoutFailed");
    expect(launch.preview.accounts).toHaveLength(1);
  } finally {
    await Promise.all([...s.account_removals.values()].map((job: any) => job.task));
    for (const mock of [find, owns, signOut, remove]) mock.mockRestore();
  }
});

test("Add agent adds a removed account back, its row there at once and shown in every workspace", async () => {
  const { s, sent } = withWork(),
    old = { provider: "claude" as const, dir: "/accounts/old", name: "old", managed: false },
    restore = spyOn(accounts, "restore").mockReturnValue(old),
    row = agentLauncher.Row.of("claude", old.dir);
  try {
    await s.input(bytes("\x1b[C"));
    const launch = s.agent_launcher,
      ws = s.runtime.workspaces.items[0];
    // `corgi account remove` left it hidden in a workspace.
    ws.launcher_hidden = [row];
    launch.workspace_hidden = [row];
    await s.manageAction({ kind: "restore", provider: "claude", account: old.dir });
    expect(restore).toHaveBeenCalledWith("claude", old.dir);
    expect(ws.launcher_hidden).toEqual([]);
    expect(launch.workspace_hidden).toEqual([]);
    expect(launch.manageModel().agents.find((a: agentManager.Agent) => a.account === old.dir)).toMatchObject({
      label: "Claude Code · old",
      shown: true,
    });
    expect(s.added_feedback.label).toBe("Claude Code · old");
    restore.mockImplementation(() => {
      throw Error("AccountNotFound");
    });
    await s.manageAction({ kind: "restore", provider: "claude", account: old.dir });
    expect(launch.manager.error).toBe("Corgi doesn't list this account any more.");
  } finally {
    restore.mockRestore();
  }
});

test("custom keys resolve legacy, CSI-u, Alt and fragmented UTF-8 input", async () => {
  const s = controller();
  s.receiveSnapshot(folders("/a"));
  s.input_state.attached = true;
  s.prefs.keys = { sidebar: ["ctrl+y", "alt+é", "prefix+é", "ctrl+alt+k"] };
  const perform = spyOn(s, "perform").mockResolvedValue(undefined);
  try {
    for (const input of ["\x19", "\x1b[121;5u", "\x1bé", "\x1b[107;7u"]) {
      await s.input(bytes(input));
      expect(perform).toHaveBeenLastCalledWith({ name: "sidebar" });
    }
    expect(perform).toHaveBeenCalledTimes(4);
    await s.input(Uint8Array.of(2, 195));
    expect(perform).toHaveBeenCalledTimes(4);
    await s.input(Uint8Array.of(169));
    expect(perform).toHaveBeenCalledTimes(5);
    expect(s.prefix).toBe(false);
    await s.input(bytes("\x02b"));
    expect(perform).toHaveBeenCalledTimes(5);
  } finally {
    perform.mockRestore();
    viewer.close(s);
  }
});

const prefixed = (s: any, key: string) => "\x02" + key;

test("prefix Space opens the prompt over the panes, and closes it again", async () => {
  const s = controller();
  s.receiveSnapshot(folders("/a"));
  s.input_state.attached = true;
  try {
    await s.input(bytes(prefixed(s, " ")));
    expect(s.prompt.open).toBe(true);
    expect(s.prompt.context).toMatchObject({
      cwd: "/a",
      workspace: "/a",
      workspace_id: 1,
      focus: { title: "shell", provider: null, activity: "", pane: 1 },
      herd: [],
    });
    // The pane it opened over goes with the next message; the workspace goes in its instructions.
    expect(s.prompt.attached()).toEqual(["shell"]);
    expect(s.overlayOpen()).toBe(true);
    expect(s.frame()).toContain("Ask Corgi anything");
    // Esc after the prefix goes back to the prompt.
    await s.input(bytes(prefixed(s, "\x1b[27u")));
    expect([s.prompt.open, s.prefix]).toEqual([true, false]);
    await s.input(bytes(prefixed(s, " ")));
    expect(s.prompt.open).toBe(false);
    // Another command leaves it.
    await s.input(bytes(prefixed(s, " ")));
    await s.input(bytes(prefixed(s, "b")));
    expect([s.prompt.open, s.sidebar_open]).toEqual([false, false]);
    // Opening another menu puts it away too.
    await s.perform({ name: "prompt" });
    await s.perform({ name: "new" });
    expect(s.prompt.open).toBe(false);
    expect(s.agent_launcher).not.toBeNull();
  } finally {
    viewer.close(s);
  }
});

test("the shortcut recorder owns direct commands and ignores bracketed paste", async () => {
  const s = controller();
  s.receiveSnapshot(folders("/a"));
  s.input_state.attached = true;
  try {
    await s.perform({ name: "keybindings" });
    s.frame();
    await s.input(bytes("\r\r"));
    expect(s.help.edit.listening).toBe(true);
    await s.input(bytes("\x1b[200~do not bind this\x1b[201~"));
    expect(s.help.edit.recorded).toHaveLength(0);
    await s.input(bytes("\x1b[116;5u"));
    expect(s.help.edit.recorded).toHaveLength(1);
    expect(s.agent_launcher).toBeNull();
    expect(s.help.edit.recorded[0].mods.ctrl).toBe(true);
  } finally {
    viewer.close(s);
  }
});

test("while the prompt shows it takes keys, sequences, pastes and the pointer ahead of the pane", async () => {
  const s = controller();
  s.receiveSnapshot(folders("/a"));
  s.input_state.attached = true;
  const sent = spyOn(s, "sendInput").mockImplementation(() => {}),
    key = spyOn(s.prompt, "key"),
    sequence = spyOn(s.prompt, "sequence"),
    paste = spyOn(s.prompt, "pasteByte"),
    click = spyOn(s.prompt, "click"),
    scroll = spyOn(s.prompt, "scroll");
  try {
    await s.perform({ name: "prompt" });
    await s.input(bytes("hi"));
    expect(key.mock.calls.map(c => c[0])).toEqual([104, 105]);
    // The prefix twice types it into the prompt, not the pane behind.
    await s.input(bytes(prefixed(s, prefixed(s, ""))));
    expect(key).toHaveBeenLastCalledWith(2);
    await s.input(bytes("\x1b[A"));
    expect(sequence).toHaveBeenLastCalledWith("\x1b[A");
    // Alt+Enter from a legacy terminal and Shift+Enter from a Kitty one make a new line.
    await s.input(bytes("\x1b\r"));
    expect(sequence).toHaveBeenLastCalledWith("\x1b\r");
    await s.input(bytes("\x1b[13;2u"));
    expect(sequence).toHaveBeenLastCalledWith("\x1b\r");
    expect(s.prompt.open).toBe(true);
    await s.input(bytes("\x1b[200~ok\x1b[201~"));
    expect(paste.mock.calls.map(c => c[0])).toEqual([111, 107]);
    // The wheel says where the pointer is, so a list under it can scroll.
    await s.input(bytes("\x1b[<65;10;5M"));
    expect(scroll).toHaveBeenLastCalledWith(true, 9, 4);
    // A move with the button down drags its selection, and the release copies it; other moves hover.
    const drag = spyOn(s.prompt, "drag").mockReturnValue(true),
      hover = spyOn(s.prompt, "hover").mockReturnValue(false),
      release = spyOn(s.prompt, "release").mockReturnValue({ kind: "copy", text: "picked" });
    await s.input(bytes("\x1b[<32;12;5M\x1b[<35;13;5M\x1b[<0;12;5m"));
    expect(drag.mock.calls).toEqual([[11, 4]]);
    expect(hover.mock.calls).toEqual([[12, 4]]);
    expect(release).toHaveBeenCalledTimes(1);
    expect(s.clipboard).toBe("picked");
    for (const spy of [drag, hover, release]) spy.mockRestore();
    expect(sent).not.toHaveBeenCalled();
    // Esc closes it.
    await s.input(bytes("\x1b[27u"));
    expect(key).toHaveBeenLastCalledWith(27);
    expect(s.prompt.open).toBe(false);
    // A press outside its card closes it and goes no further.
    await s.perform({ name: "prompt" });
    s.frame();
    await s.input(bytes("\x1b[<0;1;1M\x1b[<0;1;1m"));
    expect(click).toHaveBeenLastCalledWith(0, 0);
    expect(s.prompt.open).toBe(false);
    expect(sent).not.toHaveBeenCalled();
  } finally {
    viewer.close(s);
  }
});

test("UTF-8 continuation bytes do not trigger character shortcuts", async () => {
  const s = controller();
  s.receiveSnapshot(folders("/a"));
  s.input_state.attached = true;
  s.prefs.keys = { sidebar: "Ã" };
  const perform = spyOn(s, "perform").mockResolvedValue(undefined);
  try {
    await s.input(bytes("é"));
    await s.input(bytes("\x02é"));
    expect(perform).not.toHaveBeenCalled();
    expect(s.prefix).toBe(false);
  } finally {
    perform.mockRestore();
    viewer.close(s);
  }
});

/** A one-pane controller whose `click` presses and releases a pane cell
 * and returns the click series count at the press. */
function clickSeries() {
  const s = controller();
  s.receiveSnapshot(folders("/a"));
  s.width = 100;
  s.height = 30;
  s.input_state.attached = true;
  // Only clock.advance moves time between presses.
  setSystemTime(new Date(1000));
  const rect = s.layoutView().placements(s.area())[0].rect;
  const at = { x: rect.x + 2, y: rect.y + 2 };
  const mouse = (button: number, x: number, y: number, release = false) =>
    mouseInput(s, `\x1b[<${button};${x + 1};${y + 1}${release ? "m" : "M"}`);
  const click = async (x = at.x, y = at.y, button = 0) => {
    await mouse(button, x, y);
    const count = s.click_series?.count ?? 0;
    await mouse(button, x, y, true);
    return count;
  };
  return { s, at, mouse, click };
}

test("presses on one pane cell within the double-click window count up to three", async () => {
  const { s, at, click } = clickSeries();
  try {
    expect(await click()).toBe(1);
    clock.advance(clock.double_click_ms);
    expect(await click()).toBe(2);
    clock.advance(100);
    expect(await click()).toBe(3);
    clock.advance(100);
    expect(await click()).toBe(3);
    clock.advance(clock.double_click_ms + 1);
    expect(await click()).toBe(1);
    clock.advance(50);
    // Shift still counts; Ctrl and Alt end the series.
    expect(await click(at.x, at.y, 4)).toBe(2);
    clock.advance(50);
    expect(await click(at.x, at.y, 16)).toBe(0);
    clock.advance(50);
    expect(await click()).toBe(1);
    clock.advance(50);
    expect(await click(at.x, at.y, 8)).toBe(0);
    clock.advance(50);
    expect(await click()).toBe(1);
    clock.advance(50);
    expect(await click(at.x + 1)).toBe(1);
  } finally {
    setSystemTime();
    clock.reset();
    viewer.close(s);
  }
});

const chat = (fields: Partial<ChatArgs>): ChatArgs => ({
  handoff: "",
  provider: "codex",
  session: "",
  account: "",
  model: "",
  effort: null,
  incognito: false,
  cwd: "",
  workspace: null,
  ...fields,
});

test("the card takes its conversation back only when the daemon refuses the pane", async () => {
  const snapshot = folders("/a");
  const { s } = recording(snapshot, () => "NoWorkspace");
  const reclaim = spyOn(s.prompt, "reclaim").mockImplementation(() => {}),
    effect = { kind: "chat", chat: chat({ handoff: "/tmp/h.json" }), cwd: "/w" };
  try {
    await s.promptEffect(effect);
    expect(reclaim).toHaveBeenCalledWith("/tmp/h.json", "NoWorkspace");
    reclaim.mockClear();
    // Made, then reading the change failed: the pane goes on with it.
    const made = spyOn(s, "execute").mockImplementation(async (_command: unknown, done?: () => void) => {
      done?.();
      throw Error("ConnectionClosed");
    });
    await s.promptEffect(effect);
    made.mockRestore();
    // Lost before the reply: a pane may still open and read the handoff.
    const lost = spyOn(s, "execute").mockRejectedValue(Error("ConnectionClosed"));
    await s.promptEffect(effect);
    lost.mockRestore();
    expect(reclaim).not.toHaveBeenCalled();
  } finally {
    reclaim.mockRestore();
    viewer.close(s);
  }
});

test("the prompt opens a pane for what it hands off, and keeps its last pick for the next viewer", async () => {
  const { s, sent } = recording(folders("/a"));
  const choice = { provider: "claude", account: "", model: "claude-haiku-4-5", name: "Haiku 4.5", effort: null },
    update = spyOn(preferences, "update").mockImplementation(() => {}),
    load = spyOn(preferences, "load").mockReturnValue(
      Object.assign(new preferences.Preferences(), { onboarding_complete: true, prompt_model: choice }),
    );
  try {
    await s.promptEffect({
      kind: "pane",
      argv: ["env", "CLAUDE_CONFIG_DIR=/a b", "claude", "--resume", "s1"],
      cwd: "/w",
    });
    expect(sent.at(-1)).toEqual({
      "pane.create": { workspace: 1, cwd: "/w", command: "env 'CLAUDE_CONFIG_DIR=/a b' claude --resume s1", title: "" },
    });
    await s.promptEffect({ kind: "pick", choice: { ...choice, effort: "low" } });
    expect(update).toHaveBeenCalledWith({ prompt_model: { ...choice, effort: "low" } });
    s.loadPreferences();
    expect(s.prompt.choice).toEqual(choice);
  } finally {
    update.mockRestore();
    load.mockRestore();
    viewer.close(s);
  }
});

test("the prompt's conversation is a Corgi agent while a Corgi pane holds it, and not while it's in the card", () => {
  const s = controller(),
    corgi = {
      id: 7,
      workspace: 1,
      provider: "claude",
      corgi: true,
      session: "c1",
      state: "blocked",
      attention: "needs_input",
      observation: { completed: 2, read: 0 },
    },
    agent = { id: 8, workspace: 1, provider: "codex", session: "x1", state: "idle", attention: "none" };
  // The viewer reloaded while its prompt's session ran.
  using _session = scopedEnv({ CORGI_PROMPT_SESSION: "claude:c1" });
  s.receiveSnapshot({ ...folders("/a"), headless_sessions: [corgi, agent] });
  try {
    // In the card: the status line speaks for it, not the agent list.
    expect(s.agentEntries().some((e: sidebar.Entry) => e.name === "Corgi")).toBe(false);
    expect(s.workspaceEntries()[0]).toMatchObject({ agents: 1, attention: 0, unread: 0 });
    // It goes on in it.
    expect([s.prompt.conversation.provider, s.prompt.conversation.session]).toEqual(["claude", "c1"]);
    // In a pane: a Corgi agent, counted, jumped to, and chosen it goes to the pane.
    s.receiveSnapshot({ ...folders("/a", "/b"), headless_sessions: [{ ...corgi, pane: 1 }, agent] });
    const entries = s.agentEntries();
    expect(entries.map((e: sidebar.Entry) => [e.target, e.name])).toContainEqual([
      viewerRef.headless(s.machine.id, 7),
      "Corgi",
    ]);
    expect(entries.find((e: sidebar.Entry) => e.name === "Corgi")).toMatchObject({ state: "blocked", unread: true });
    expect(s.workspaceEntries()[0]).toMatchObject({ agents: 2, attention: 1, unread: 1 });
    expect(s.firstUnreadAgent(1)).toEqual(viewerRef.headless(s.machine.id, 7));
    s.switchWorkspace(2);
    expect(s.focused().id).toBe(2);
    s.selectAgent(viewerRef.headless(s.machine.id, 7));
    expect(s.focused().id).toBe(1);
    expect(s.prompt.open).toBe(false);
    // Its row's menu stays open while the row does.
    const menu = new TabMenu({ tab: 7, headless: true, anchor_x: 0 });
    expect(s.tabMenuStale(menu)).toBe(false);
    // Once it exits, it leaves the list.
    s.receiveSnapshot({ ...folders("/a"), headless_sessions: [{ ...corgi, pane: 1, exited: true }] });
    expect(s.agentEntries().some((e: sidebar.Entry) => e.name === "Corgi")).toBe(false);
    expect(s.tabMenuStale(menu)).toBe(true);
  } finally {
    viewer.close(s);
  }
});

test("a paused agent counts as working in workspace tallies and stays out of unread counts until unpaused", () => {
  const s = controller();
  try {
    const base = folders("/a");
    const pane = (paused: boolean) => ({
      ...base.panes[0],
      agent: {
        provider: "claude",
        session: "11111111-1111-4111-8111-111111111111",
        state: "idle",
        attention: "finished",
        paused,
        observation: { completed: 1, read: 0 },
      },
    });
    s.receiveSnapshot({ ...base, panes: [pane(true)] });
    expect(s.workspaceEntries()[0]).toMatchObject({ agents: 1, working: 1, unread: 0 });
    expect(s.firstUnreadAgent(1)).toBeNull();
    s.receiveSnapshot({ ...base, panes: [pane(false)] });
    expect(s.workspaceEntries()[0]).toMatchObject({ agents: 1, working: 0, unread: 1 });
    expect(s.firstUnreadAgent(1)).toEqual(viewerRef.pane(s.machine.id, 1));
  } finally {
    viewer.close(s);
  }
});

test("put away, the prompt says in the status line when it needs you or has answered", () => {
  const s = controller();
  s.receiveSnapshot(folders("/a"));
  const attention = spyOn(s.prompt, "attention").mockReturnValue("needs_input");
  try {
    s.dirty = false;
    s.pollPrompt();
    expect(s.dirty).toBe(true);
    expect(s.frame().replace(/\x1b\[[0-9;:?]*[a-zA-Z]/g, "")).toContain("● Corgi needs you · Ctrl+B Space");
    s.dirty = false;
    s.pollPrompt();
    expect(s.dirty).toBe(false);
    attention.mockReturnValue("finished");
    expect(s.promptCue()).toEqual({ text: "Corgi answered · Ctrl+B Space", tone: "accent" });
    attention.mockReturnValue("working");
    expect(s.promptCue()).toBeNull();
    attention.mockReturnValue("needs_input");
    s.perform({ name: "prompt" });
    expect(s.promptCue()).toBeNull();
  } finally {
    viewer.close(s);
  }
});

test("put away, Corgi sounds its own when it answers or needs you, once, and not while its card shows", async () => {
  const s = controller();
  s.receiveSnapshot(folders("/a"));
  const attention = spyOn(s.prompt, "attention").mockReturnValue("working");
  try {
    s.pollPrompt();
    expect(s.prompt_chime).toBeNull();
    attention.mockReturnValue("finished");
    s.pollPrompt();
    expect(s.prompt_chime).toBe("finished");
    // The viewer plays it and clears it; it doesn't come again for the same answer.
    s.prompt_chime = null;
    s.pollPrompt();
    expect(s.prompt_chime).toBeNull();
    attention.mockReturnValue("needs_input");
    s.pollPrompt();
    expect(s.prompt_chime).toBe("needs_input");
    // With the card open it's in view: no sound.
    s.prompt_chime = null;
    attention.mockReturnValue("working");
    s.pollPrompt();
    await s.perform({ name: "prompt" });
    attention.mockReturnValue("finished");
    s.pollPrompt();
    expect(s.prompt_chime).toBeNull();
  } finally {
    viewer.close(s);
  }
});

/** A recording controller on `pair()` whose sidebar rows take presses at
 * their field's cell, and whose pane input lands in `typed`. */
function renaming(fail?: (command: any) => string | undefined, snapshot: any = pair()) {
  const { s, sent } = recording(snapshot, fail);
  for (const method of ["input", "key"]) {
    const run = s[method].bind(s);
    s[method] = async (...args: any[]) => {
      await run(...args);
      await s.settle();
    };
  }
  const typed: string[] = [];
  s.sendInput = (_term: any, data: any) => typed.push(Buffer.from(data).toString());
  const rect = (target: { agent: number } | { workspace: number }) =>
    s
      .sidebarView(s.sidebarEntries())
      .fieldRect(
        "agent" in target ? viewerRef.pane(s.machine.id, target.agent) : s.workspaceRef(target.workspace),
        s.workspaceRows(),
      );
  const press = (x: number, y: number, button = 0) =>
    s.input(bytes(`\x1b[<${button};${x + 1};${y + 1}M\x1b[<${button};${x + 1};${y + 1}m`));
  const twice = async (target: any) => {
    const at = rect(target);
    await press(at.x, at.y);
    await press(at.x, at.y);
  };
  return { s, sent, typed, rect, press, twice };
}
const probe = (pane: number) => ({ "agent.rename": { target: pane } });

test("a double-click on an agent row renames it in place, with the dialog's outcome", async () => {
  const { s, sent, typed, twice } = renaming();
  try {
    setSystemTime(new Date(1000));
    await twice({ agent: 2 });
    expect(s.focused().id).toBe(2);
    expect(s.inline_rename?.target).toBe(viewerRef.pane(s.machine.id, 2));
    expect(s.inline_rename.field.raw()).toBe("agent 2");
    expect(s.inline_rename.field.cursor).toBe(s.inline_rename.field.len);
    expect(s.inline_rename.field.selected).toBe(true);
    expect(sent).toEqual([probe(2)]);
    expect(s.frame()).toContain("agent 2");
    // The name starts selected, so typing replaces it.
    await s.input(bytes("Fix API\r"));
    expect(sent.at(-1)).toEqual({ "agent.rename": { target: 2, name: "Fix API" } });
    expect(s.inline_rename).toBeNull();
    expect(typed).toEqual([]);
  } finally {
    setSystemTime();
    viewer.close(s);
  }
});

test("a double-click anywhere in the field's columns renames, not only on the name", async () => {
  const { s, sent, rect, press } = renaming();
  const at = rect({ agent: 2 });
  try {
    setSystemTime(new Date(1000));
    await press(at.x, at.y);
    await press(at.x + at.width - 1, at.y);
    expect(s.inline_rename?.target).toBe(viewerRef.pane(s.machine.id, 2));
    expect(sent).toEqual([probe(2)]);
  } finally {
    setSystemTime();
    viewer.close(s);
  }
});

test("a double-click along a workspace row's name line renames it; the message line below does not", async () => {
  const { s, rect, press } = renaming();
  const at = rect({ workspace: 1 });
  try {
    setSystemTime(new Date(1000));
    await press(at.x, at.y);
    await press(at.x, at.message_y);
    await press(at.x, at.y);
    expect(s.inline_rename).toBeNull();
    await press(at.x + at.width - 1, at.y);
    expect(s.inline_rename?.target).toBe(viewerRef.workspace(s.machine.id, 1));
  } finally {
    setSystemTime();
    viewer.close(s);
  }
});

test("a double-click on a workspace row's Git columns, past the link bound, does not rename", async () => {
  const { s, rect, press } = renaming();
  const at = rect({ workspace: 1 });
  const entries = s.workspaceRows();
  const columns = sidebar.linkRange(s.sidebarView(s.sidebarEntries()), entries[0], entries).start;
  try {
    setSystemTime(new Date(1000));
    await press(columns, at.y);
    await press(columns, at.y);
    expect(s.inline_rename).toBeNull();
    // The name line left of them still renames after them.
    await press(at.x, at.y);
    await press(at.x, at.y);
    expect(s.inline_rename?.target).toBe(viewerRef.workspace(s.machine.id, 1));
  } finally {
    setSystemTime();
    viewer.close(s);
  }
});

test("a press on the sidebar's border between name-line presses starts the double-click over", async () => {
  const { s, rect, press } = renaming();
  const at = rect({ agent: 2 });
  const border = s.sidebarView(s.sidebarEntries()).width - 1;
  try {
    setSystemTime(new Date(1000));
    await press(at.x, at.y);
    await press(border, at.y);
    await press(at.x, at.y);
    expect(s.inline_rename).toBeNull();
    await press(at.x, at.y);
    expect(s.inline_rename?.target).toBe(viewerRef.pane(s.machine.id, 2));
  } finally {
    setSystemTime();
    viewer.close(s);
  }
});

test("the name line right of the field neither opens a rename nor keeps one", async () => {
  const { s, rect, press } = renaming();
  const at = rect({ agent: 2 });
  try {
    setSystemTime(new Date(1000));
    await press(at.x + at.width, at.y);
    await press(at.x + at.width, at.y);
    expect(s.inline_rename).toBeNull();
    setSystemTime(new Date(2000));
    await press(at.x, at.y);
    await press(at.x + at.width - 1, at.y);
    expect(s.inline_rename?.target).toBe(viewerRef.pane(s.machine.id, 2));
    await press(at.x + at.width - 1, at.y);
    expect(s.inline_rename?.target).toBe(viewerRef.pane(s.machine.id, 2));
    await press(at.x + at.width, at.y);
    expect(s.inline_rename).toBeNull();
  } finally {
    setSystemTime();
    viewer.close(s);
  }
});

test("a press past the sidebar on the field's line closes the rename; the border resizes", async () => {
  const { s, rect, press } = renaming();
  const at = rect({ agent: 2 });
  const side = s.sidebarView(s.sidebarEntries());
  try {
    setSystemTime(new Date(1000));
    await press(at.x, at.y);
    await press(at.x, at.y);
    expect(s.inline_rename?.target).toBe(viewerRef.pane(s.machine.id, 2));
    // A terminal pane on the field's screen line takes the press and closes the field.
    await press(side.width + 2, at.y);
    expect(s.inline_rename).toBeNull();
    // The row still renames by double-click afterwards.
    await press(at.x, at.y);
    await press(at.x, at.y);
    expect(s.inline_rename?.target).toBe(viewerRef.pane(s.machine.id, 2));
    // The border column resizes the sidebar rather than keeping the field.
    await s.input(bytes(`\x1b[<0;${side.width};${at.y + 1}M`));
    expect(s.inline_rename).toBeNull();
    expect(s.sidebar_drag).toBe("width");
    await s.input(bytes(`\x1b[<0;${side.width};${at.y + 1}m`));
  } finally {
    setSystemTime();
    viewer.close(s);
  }
});

test("a held drag along the row between the presses starts the double-click over", async () => {
  const { s, rect, press } = renaming();
  const at = rect({ agent: 2 });
  const report = (button: number, x: number, y: number) => s.input(bytes(`\x1b[<${button};${x + 1};${y + 1}M`));
  try {
    setSystemTime(new Date(1000));
    // The first press stays held: sideways motion drags the row, which ends
    // the double-click even back on the line it started from.
    await report(0, at.x, at.y);
    await report(32, at.x + 1, at.y);
    await report(32, at.x, at.y);
    await s.input(bytes(`\x1b[<0;${at.x + 1};${at.y + 1}m`));
    await press(at.x, at.y);
    expect(s.inline_rename).toBeNull();
    // Without the drag, the same presses still rename.
    await press(at.x, at.y);
    expect(s.inline_rename?.target).toBe(viewerRef.pane(s.machine.id, 2));
  } finally {
    setSystemTime();
    viewer.close(s);
  }
});

test("a held drag of a workspace row between the presses starts the double-click over", async () => {
  const { s, rect, press } = renaming();
  const at = rect({ workspace: 1 });
  const report = (button: number, x: number, y: number) => s.input(bytes(`\x1b[<${button};${x + 1};${y + 1}M`));
  try {
    setSystemTime(new Date(1000));
    await report(0, at.x, at.y);
    expect(s.workspace_drag).not.toBeNull();
    await report(32, at.x + 1, at.y);
    await report(32, at.x, at.y);
    await s.input(bytes(`\x1b[<0;${at.x + 1};${at.y + 1}m`));
    await press(at.x, at.y);
    expect(s.inline_rename).toBeNull();
    await press(at.x, at.y);
    expect(s.inline_rename?.target).toBe(viewerRef.workspace(s.machine.id, 1));
  } finally {
    setSystemTime();
    viewer.close(s);
  }
});

test("unheld motion off the name line and back starts the double-click over", async () => {
  const { s, rect, press } = renaming();
  const at = rect({ agent: 2 });
  const pane = s.sidebarView(s.sidebarEntries()).width + 2;
  const hover = (x: number) => s.input(bytes(`\x1b[<35;${x + 1};${at.y + 1}M`));
  try {
    setSystemTime(new Date(1000));
    // Along the line the double-click holds.
    await press(at.x, at.y);
    await hover(at.x + at.width - 1);
    await press(at.x, at.y);
    expect(s.inline_rename?.target).toBe(viewerRef.pane(s.machine.id, 2));
    await s.input(bytes("\x1b[27u"));
    // Into the terminal on the same screen line and back, it doesn't.
    await press(at.x, at.y);
    await hover(pane);
    await hover(at.x);
    await press(at.x, at.y);
    expect(s.inline_rename).toBeNull();
    await press(at.x, at.y);
    expect(s.inline_rename?.target).toBe(viewerRef.pane(s.machine.id, 2));
  } finally {
    setSystemTime();
    viewer.close(s);
  }
});

test("a press on a workspace's port link or Git figure between name-line presses starts the double-click over", async () => {
  const snapshot: any = pair();
  snapshot.workspaces[0].git_ahead = 2;
  snapshot.ports = {
    workspaces: [
      {
        id: 1,
        background: 0,
        endpoints: [
          {
            label: "",
            label_pending: false,
            pid: 12,
            pane: 1,
            name: "web",
            transport: "tcp",
            bind_address: "127.0.0.1",
            port: 3000,
            ipv6: false,
            interfaces: [],
            scheme: "http",
            http_status: 200,
            probed_at: 0,
          },
        ],
      },
    ],
  };
  const { s, rect, press } = renaming(undefined, snapshot);
  const at = rect({ workspace: 1 });
  const side = s.sidebarView(s.sidebarEntries()),
    entries = s.workspaceRows();
  const port = sidebar.linkRange(side, entries[0], entries).start,
    git = side.width - 3;
  try {
    expect(sidebar.portWorkspace(side, entries, port, at.y)?.id).toBe(s.workspaceRef(1));
    expect(sidebar.gitActionWorkspace(side, entries, null, git, at.y)?.id).toBe(s.workspaceRef(1));
    setSystemTime(new Date(1000));
    for (const between of [port, git]) {
      await press(at.x, at.y);
      await press(between, at.y);
      await press(at.x, at.y);
      expect(s.inline_rename).toBeNull();
      setSystemTime(new Date(Date.now() + 2000));
    }
    await press(at.x, at.y);
    await press(at.x, at.y);
    expect(s.inline_rename?.target).toBe(viewerRef.workspace(s.machine.id, 1));
  } finally {
    setSystemTime();
    viewer.close(s);
  }
});

test("unheld motion along the name line keeps the double-click", async () => {
  const { s, sent, rect, press } = renaming();
  const at = rect({ agent: 2 });
  const report = (button: number, x: number, y: number) => s.input(bytes(`\x1b[<${button};${x + 1};${y + 1}M`));
  try {
    setSystemTime(new Date(1000));
    await press(at.x, at.y);
    // Unheld motion along the name line keeps the double-click.
    await report(35, at.x + 1, at.y);
    await report(35, at.x, at.y);
    await press(at.x, at.y);
    expect(s.inline_rename?.target).toBe(viewerRef.pane(s.machine.id, 2));
    expect(sent).toEqual([probe(2)]);
  } finally {
    setSystemTime();
    viewer.close(s);
  }
});

test("unheld motion off the name line ends the double-click", async () => {
  const { s, rect, press } = renaming();
  const at = rect({ agent: 2 });
  const report = (button: number, x: number, y: number) => s.input(bytes(`\x1b[<${button};${x + 1};${y + 1}M`));
  try {
    setSystemTime(new Date(1000));
    await press(at.x, at.y);
    await report(35, at.x, at.y + 1);
    await report(35, at.x, at.y);
    await press(at.x, at.y);
    expect(s.inline_rename).toBeNull();
    // The wheel starts it over as well.
    await report(65, at.x, at.y);
    await press(at.x, at.y);
    expect(s.inline_rename).toBeNull();
  } finally {
    setSystemTime();
    viewer.close(s);
  }
});

test("scrolling, resizing or dragging off the cell ends a click series", async () => {
  const { s, at, mouse, click } = clickSeries();
  try {
    const term = s.pane(1).terminal;
    term.bottom = 10;
    expect(await click()).toBe(1);
    term.scrollViewport({ delta: -3 });
    clock.advance(50);
    expect(await click()).toBe(1);
    clock.advance(50);
    expect(await click()).toBe(2);
    clock.advance(50);
    await mouse(64, at.x, at.y);
    expect(s.click_series).toBeNull();
    clock.advance(50);
    expect(await click()).toBe(1);
    // Scrolling away and back leaves the same top row.
    s.scroll(-1);
    s.scroll(1);
    clock.advance(50);
    expect(await click()).toBe(1);
    s.width = 90;
    clock.advance(50);
    expect(await click()).toBe(1);
    clock.advance(50);
    await mouse(0, at.x, at.y);
    await mouse(32, at.x, at.y);
    expect(s.click_series?.count).toBe(2);
    await mouse(32, at.x + 1, at.y);
    expect(s.click_series).toBeNull();
    await mouse(32, at.x, at.y);
    await mouse(0, at.x, at.y, true);
    clock.advance(50);
    expect(await click()).toBe(1);
  } finally {
    setSystemTime();
    clock.reset();
    viewer.close(s);
  }
});

test("a double-click on a workspace row edits its name; Escape keeps the old one", async () => {
  const { s, sent, twice } = renaming();
  try {
    setSystemTime(new Date(1000));
    await twice({ workspace: 1 });
    expect(s.inline_rename?.target).toBe(viewerRef.workspace(s.machine.id, 1));
    expect(s.inline_rename.field.raw()).toBe("/a");
    expect(s.inline_rename.fallback).toBe("a");
    await s.input(bytes("\x03Edited"));
    await s.key(27);
    expect(s.inline_rename).toBeNull();
    expect(sent).toEqual([]);
    await twice({ workspace: 1 });
    await s.input(bytes("\x03Edited\r"));
    expect(sent).toEqual([{ "workspace.edit": { target: 1, name: "Edited" } }]);
    expect(s.inline_rename).toBeNull();
    // An empty name is refused, as in the dialog; the field stays open.
    await twice({ workspace: 1 });
    await s.input(bytes("\x03\r"));
    expect(sent).toHaveLength(1);
    expect(s.inline_rename.message).toBe("Enter a workspace name.");
    expect(s.frame()).toContain("Enter a workspace name.");
    await s.key(27);
    expect(s.inline_rename).toBeNull();
    expect(sent).toHaveLength(1);
  } finally {
    setSystemTime();
    viewer.close(s);
  }
});

test("presses in copy mode don't count a click series", async () => {
  const { s, click } = clickSeries();
  try {
    expect(await click()).toBe(1);
    s.copy_mode = true;
    clock.advance(50);
    expect(await click()).toBe(0);
    expect(s.click_series).toBeNull();
  } finally {
    setSystemTime();
    clock.reset();
    viewer.close(s);
  }
});

// The name opens selected: Right keeps it with the caret at its end, and
// typing without it replaces the name.
test.each([
  ["the prefix and its new-tab key", "\x1b[C\x02c", "agent 1c"],
  ["arrows", "\x1b[C\x1b[Dx", "agent x1"],
  ["a paste", "\x1b[C\x1b[200~a\nb\x1b[201~", "agent 1ab"],
  ["Kitty-encoded text, prefix and new-tab key", "\x1b[120u\x1b[98;5u\x1b[99u", "xc"],
  ["a character bound to an action", "é", "é"],
])("the open field takes %s: nothing reaches the pane and no binding runs", async (_, input, raw) => {
  const { s, sent, typed, twice } = renaming();
  const defaults = s.prefs.bindings(),
    bound = spyOn(s.prefs, "bindings").mockReturnValue([
      ...defaults,
      { key: 0xe9, mods: {}, prefixed: false, action: { name: "new-workspace" } },
    ]);
  try {
    setSystemTime(new Date(1000));
    await twice({ agent: 1 });
    const count = s.model().count;
    await s.input(bytes(input));
    expect(s.inline_rename.field.raw()).toBe(raw);
    expect([s.prefix, s.model().count, s.name_dialog]).toEqual([false, count, null]);
    expect(sent).toEqual([probe(1)]);
    expect(typed).toEqual([]);
  } finally {
    bound.mockRestore();
    setSystemTime();
    viewer.close(s);
  }
});

/** An attached 100×30 controller on `snapshot` whose daemon answers with `daemon`,
 * its clock held at 1 s and its first pane showing `text`. `done` puts it away. */
function showing(
  text: string,
  daemon: Parameters<typeof transport>[0],
  snapshot = folders("/a", "/b"),
  remote = false,
) {
  const connection = { request: transport(daemon).request };
  const s: any = new Controller(remote ? new Machine(connection, "atlas", true) : connection);
  s.receiveSnapshot(snapshot);
  s.width = 100;
  s.height = 30;
  s.input_state.attached = true;
  setSystemTime(new Date(1000));
  const rect = s.layoutView().placements(s.area())[0].rect;
  const native = NativeTerminal.create(rect.w, rect.h);
  const term = s.pane(1).terminal;
  native.feed(text);
  term.receive(native.surface(1));
  const done = () => {
    native.destroy();
    setSystemTime();
    clock.reset();
    viewer.close(s);
  };
  return { s, term, rect, done };
}

/** A controller whose focused pane shows "  hello there", whose daemon answers every
 * pick with "hello" at its cells but the shown text in `reply.shown`, and
 * records each pick it was asked in `asks`. */
function picking() {
  const reply = { shown: "hello" };
  const asks: any[] = [];
  const { s, term, rect, done } = showing("  hello there", async (op, fields) => {
    // A sync sees nothing new, and focus changes are accepted.
    if (op === "viewer.sync") return { ok: true, viewer_protocol: 4 };
    if (op === "session.command") return { ok: true, result: protocol.emptyResult() };
    if (op !== "viewer.pick") throw Error("UnexpectedRequest");
    asks.push(fields);
    return { ok: true, match: { x: 2, y: 0, end_x: 6, end_y: 0 }, shown: reply.shown, copy: "hello" };
  });
  const at = `${rect.x + 4};${rect.y + 1}`;
  const doubleClick = async () => {
    clock.advance(clock.double_click_ms + 1);
    s.clearEffects();
    await s.input(bytes(`\x1b[<0;${at}M\x1b[<0;${at}m\x1b[<0;${at}M\x1b[<0;${at}m`));
  };
  return { s, term, rect, reply, asks, doubleClick, done };
}

test("a pick whose text the pane no longer shows copies nothing", async () => {
  const { s, term, rect, reply, doubleClick, done } = picking();
  try {
    reply.shown = "world";
    await doubleClick();
    expect(s.effects).toEqual([]);
    expect(s.copy_feedback_until).toBe(0);
    expect(term.selection).toBeNull();
    expect(s.picked).toBeNull();
    // The same answer copies once it matches what the pane shows.
    reply.shown = "hello";
    await doubleClick();
    clock.advance(clock.double_click_ms);
    await s.expireInput();
    expect(s.effects).toEqual([{ write_terminal: `\x1b]52;c;${Buffer.from("hello").toString("base64")}\x07` }]);
    expect(s.copy_feedback_until).not.toBe(0);
    expect(term.selection).toEqual({ x: 2, y: 0, end_x: 6, end_y: 0 });
    expect(term.holding_selection).toBe(false);
    expect(s.picked).toEqual({ pane: 1, w: rect.w, h: rect.h });
  } finally {
    done();
  }
});

test("a double-click copies its word once a third press can no longer pick the line", async () => {
  const { s, rect, asks, doubleClick, done } = picking();
  const at = `${rect.x + 4};${rect.y + 1}`;
  const copies = () => s.effects.filter((effect: any) => "write_terminal" in effect).length;
  try {
    await doubleClick();
    expect(s.pending_copy).toEqual({ text: "hello", due: clock.milliTimestamp() + clock.double_click_ms });
    clock.advance(clock.double_click_ms - 1);
    await s.expireInput();
    expect(copies()).toBe(0);
    clock.advance(1);
    await s.expireInput();
    expect(copies()).toBe(1);
    expect(s.pending_copy).toBeNull();
    // A third press picks the line, and only the line is copied.
    await doubleClick();
    clock.advance(100);
    await s.input(bytes(`\x1b[<0;${at}M\x1b[<0;${at}m`));
    expect(asks.at(-1)?.unit).toBe("line");
    expect(s.pending_copy).toBeNull();
    expect(copies()).toBe(1);
    clock.advance(clock.double_click_ms);
    await s.expireInput();
    expect(copies()).toBe(1);
    // A key or a press elsewhere copies the word at once.
    await doubleClick();
    await s.input(bytes("x"));
    expect(copies()).toBe(1);
    await doubleClick();
    await s.input(bytes(`\x1b[<0;${rect.x + 10};${rect.y + 1}M`));
    expect(copies()).toBe(1);
  } finally {
    done();
  }
});

test("a pick's highlight goes on a click, key, scroll, copy mode, resize or focus change", async () => {
  const { s, term, rect, doubleClick, done } = picking();
  const elsewhere = `${rect.x + 10};${rect.y + 1}`;
  const picked = async () => {
    await doubleClick();
    expect(term.pinned).toBe("hello");
    expect(s.picked).not.toBeNull();
  };
  const cleared = () => {
    expect(term.selection).toBeNull();
    expect(term.pinned).toBeNull();
    expect(s.picked).toBeNull();
  };
  try {
    await picked();
    // Frames and syncs alone keep it.
    await viewer.sync(s, { seq: 0n }, false);
    expect(s.picked).not.toBeNull();
    await s.input(bytes(`\x1b[<0;${elsewhere}M\x1b[<0;${elsewhere}m`));
    cleared();
    await picked();
    await s.input(bytes("x"));
    cleared();
    await picked();
    s.scroll(-1);
    cleared();
    await picked();
    await s.perform({ name: "copy-mode" });
    cleared();
    s.copy_mode = false;
    await picked();
    s.width = 90;
    await viewer.sync(s, { seq: 0n }, false);
    cleared();
    await picked();
    s.focusPane(2);
    await viewer.sync(s, { seq: 0n }, false);
    cleared();
  } finally {
    done();
  }
});

test("a held double-click ends on a scroll, a key or a focus change", async () => {
  const { s, term, rect, done } = picking();
  const at = `${rect.x + 4};${rect.y + 1}`;
  const hold = async () => {
    clock.advance(clock.double_click_ms + 1);
    await s.input(bytes(`\x1b[<0;${at}M\x1b[<0;${at}m\x1b[<0;${at}M`));
    await s.gesture.pending;
    expect(term.holding_selection).toBe(true);
  };
  const ended = () => {
    expect(s.gesture).toBeNull();
    expect(term.selection).toBeNull();
    expect(term.holding_selection).toBe(false);
    expect(s.effects).toEqual([]);
  };
  try {
    await hold();
    // A sync keeps the held frame and its gesture.
    await viewer.sync(s, { seq: 0n }, false);
    expect(s.gesture).not.toBeNull();
    expect(term.holding_selection).toBe(true);
    s.scroll(-1);
    ended();
    await hold();
    await s.input(bytes("x"));
    ended();
    await hold();
    s.focusPane(2);
    await viewer.sync(s, { seq: 0n }, false);
    ended();
  } finally {
    done();
  }
});

test("a drag past its pane's edges asks for the pane's edge cells", async () => {
  const { s, rect, asks, done } = picking();
  const at = `${rect.x + 4};${rect.y + 1}`;
  try {
    clock.advance(clock.double_click_ms + 1);
    await s.input(bytes(`\x1b[<0;${at}M\x1b[<0;${at}m\x1b[<0;${at}M`));
    await s.gesture.pending;
    await s.input(bytes(`\x1b[<32;${rect.x - 4};${rect.y + rect.h + 4}M`));
    await s.gesture.pending;
    expect(asks.at(-1)).toMatchObject({ x: 3, y: 0, to_x: 0, to_y: rect.h - 1 });
    await s.input(bytes(`\x1b[<32;${rect.x + rect.w + 6};${rect.y + 1}M`));
    await s.gesture.pending;
    expect(asks.at(-1)).toMatchObject({ to_x: rect.w - 1, to_y: 0 });
  } finally {
    done();
  }
});

test("a pick answered after its pane closed changes nothing", async () => {
  const answers: (() => void)[] = [];
  const { s, rect, done } = showing("  hello there", async op => {
    if (op !== "viewer.pick") throw Error("UnexpectedRequest");
    return new Promise(resolve =>
      answers.push(() =>
        resolve({ ok: true, match: { x: 2, y: 0, end_x: 6, end_y: 0 }, shown: "hello", copy: "hello" }),
      ),
    );
  });
  const at = `${rect.x + 4};${rect.y + 1}`;
  try {
    await s.input(bytes(`\x1b[<0;${at}M\x1b[<0;${at}m\x1b[<0;${at}M`));
    const g = s.gesture;
    const select = spyOn(s.pane(1).terminal, "select");
    const closed = folders("/a", "/b");
    closed.workspaces = closed.workspaces.slice(1);
    closed.panes = closed.panes.slice(1);
    s.receiveSnapshot(closed);
    // Its terminal is gone; selecting on it would throw with nothing to catch it.
    answers[0]();
    await g.pending;
    expect(select).not.toHaveBeenCalled();
    expect(s.effects).toEqual([]);
  } finally {
    done();
  }
});

test("the prompt's picker offers each installed agent's models per account, with plan and limits", async () => {
  const now = Math.floor(Date.now() / 1000),
    base = folders("/a");
  const s = controller(),
    read: string[] = [];
  // As the viewer's own cache does, a catalog arriving has the prompt told again.
  s.model_cache = new agentModels.Cache(
    () => (s.prompt_stale = true),
    async (provider, account) => {
      read.push(`${provider}:${account}`);
      return provider === "claude"
        ? [
            { id: "claude-opus-4-7", name: "Opus 4.7", efforts: ["low", "medium", "high"], default_effort: "high" },
            { id: "claude-haiku-4-5", name: "Haiku 4.5" },
          ]
        : [{ id: "gpt-6", name: "GPT-6", efforts: ["low", "high"], default_effort: "low" }];
    },
  );
  s.receiveSnapshot({
    ...base,
    panes: [{ ...base.panes[0], agent: { ...base.panes[0].agent, provider: "claude", conversation: 3 } }],
    conversations: [{ id: 3, model: "claude-opus-4-7", agent: { provider: "claude" } }],
    accounts: [{ provider: "claude", account: "/accounts/work", name: "work", managed: true }],
    inference: { provider: "claude", model: "claude-haiku-4-5", launches: { claude: 9, codex: 2 } },
  });
  s.input_state.attached = true;
  Object.assign(s.launch_previews, {
    received: true,
    preview: agentLauncher.preview({
      installed: { claude: true, codex: true, pi: false, opencode2: false, omp: false },
      names: { claude: "personal" },
      options: {
        claude: {
          signed_in: true,
          plan: "Max",
          limits: {
            windows: [
              { minutes: 10080, used: 48, reset_at: null },
              { minutes: 300, used: 12, reset_at: null },
            ],
          },
          usage_fetched_at: now,
        },
        codex: { signed_in: true, plan: "Pro" },
      },
      accounts: [
        { provider: "claude", account: "/accounts/work", name: "work", option: { signed_in: true, plan: "Team" } },
      ],
    }),
  });
  const options = spyOn(accounts, "launchOptions").mockReturnValue({ flags: "", env: [], effort: "medium" }),
    catalog = spyOn(s.prompt, "catalog"),
    update = spyOn(preferences, "update").mockImplementation(() => {});
  try {
    await s.perform({ name: "prompt" });
    // Suggestions wait for the catalogs, so the model offered doesn't change
    // under the user; till then the prompt says they're loading.
    expect(catalog.mock.calls.at(-1)![1]).toEqual([]);
    expect(catalog.mock.calls.at(-1)![4]).toBe(true);
    await Bun.sleep(1);
    expect(read.sort()).toEqual(["claude:", "claude:/accounts/work", "codex:"]);
    s.pollPrompt();
    const [entries, suggested, briefs, , loading] = catalog.mock.calls.at(-1) as [
      modelPicker.Entry[],
      modelPicker.Choice[],
      modelPicker.Brief[],
      modelPicker.Choice | null,
      boolean,
    ];
    expect(loading).toBe(false);
    expect(entries.map(e => `${e.provider}:${e.account}:${e.model}`).sort()).toEqual([
      "claude:/accounts/work:claude-haiku-4-5",
      "claude:/accounts/work:claude-opus-4-7",
      "claude::claude-haiku-4-5",
      "claude::claude-opus-4-7",
      "codex::gpt-6",
    ]);
    expect(entries.find(e => e.provider === "claude" && e.account === "")).toMatchObject({ account_name: "personal" });
    // Each account's header has its plan and limits in columns.
    expect(briefs.find(b => b.provider === "claude" && b.account === "")).toMatchObject({
      ...modelPicker.brief("claude", "", ["Max", "5h 12%", "7d 48%"]),
      plan: "Max",
      limits: ["5h 12%", "7d 48%"],
    });
    expect(briefs.find(b => b.provider === "claude" && b.account === "/accounts/work")).toMatchObject({
      plan: "Team",
      limits: [],
    });
    // Opus at the effort the launcher runs it with leads; Clever Corgi's Haiku is the quick one.
    expect(suggested[0]).toMatchObject({ provider: "claude", account: "", model: "claude-opus-4-7", effort: "medium" });
    expect(suggested.some(c => c.model === "claude-haiku-4-5")).toBe(true);
    // Tab opens the picker on Auto, and Enter keeps following it.
    await s.input(bytes("\t\r"));
    expect(update).toHaveBeenCalledWith({ prompt_model: "auto" });
  } finally {
    options.mockRestore();
    update.mockRestore();
    viewer.close(s);
  }
});

test("a press outside the field, plain, modified or middle, closes it unsaved and still acts; a plain one inside puts the caret there", async () => {
  const { s, sent, rect, press, twice } = renaming();
  try {
    setSystemTime(new Date(1000));
    await twice({ agent: 1 });
    const inside = rect({ agent: 1 });
    const name = s.inline_rename.field.raw();
    expect(s.inline_rename.field.selected).toBe(true);
    // Past the double-click window, so it is a plain press.
    setSystemTime(new Date(2000));
    await press(inside.x + 2, inside.y);
    expect(s.inline_rename?.target).toBe(viewerRef.pane(s.machine.id, 1));
    expect(s.inline_rename.field.selected).toBe(false);
    expect(s.inline_rename.field.cursor).toBe(2);
    await s.input(bytes("x"));
    expect(s.inline_rename.field.raw()).toBe(name.slice(0, 2) + "x" + name.slice(2));
    const other = rect({ agent: 2 });
    await press(other.x, other.y);
    expect(s.inline_rename).toBeNull();
    expect(s.focused().id).toBe(2);
    // The message line counts as outside.
    await twice({ agent: 1 });
    s.inline_rename.message = "busy";
    const at = rect({ agent: 1 });
    await press(at.x, at.message_y);
    expect(s.inline_rename).toBeNull();
    // A modified or middle press inside keeps it, and outside closes it too.
    await twice({ agent: 1 });
    await press(inside.x + 1, inside.y, 4);
    expect(s.inline_rename.target).toBe(viewerRef.pane(s.machine.id, 1));
    await press(60, 10, 4);
    expect(s.inline_rename).toBeNull();
    await twice({ agent: 1 });
    await press(60, 10, 1);
    expect(s.inline_rename).toBeNull();
    expect(sent).toEqual([probe(1), probe(1), probe(1), probe(1)]);
  } finally {
    setSystemTime();
    viewer.close(s);
  }
});

test("a field starts with the label, else the agent name, else empty; a workspace's with its name", async () => {
  const snapshot = pair();
  (snapshot.panes[0] as any).name = "tag";
  snapshot.panes[1].agent.name = "";
  (snapshot.workspaces[1] as any).name = "Custom";
  const { s, sent, twice } = renaming(undefined, snapshot);
  try {
    setSystemTime(new Date(1000));
    await twice({ agent: 1 });
    expect(s.inline_rename.field.raw()).toBe("tag");
    await s.key(27);
    await twice({ agent: 2 });
    expect(s.inline_rename.field.raw()).toBe("");
    expect(s.inline_rename.fallback).toBe("Claude");
    // Return on an empty agent field sends nothing, as the dialog does.
    await s.key(13);
    expect(s.inline_rename).toBeNull();
    expect(sent).toEqual([probe(1), probe(2)]);
    await twice({ workspace: 2 });
    expect(s.inline_rename.field.raw()).toBe("Custom");
    expect(s.inline_rename.fallback).toBe("b");
  } finally {
    setSystemTime();
    viewer.close(s);
  }
});

test("a double-click the agent refuses to rename opens no field: the second press still starts a drag", async () => {
  const { s, sent, rect } = renaming(c => (c["agent.rename"]?.name === undefined ? "RenameUnavailable" : undefined));
  try {
    setSystemTime(new Date(1000));
    const at = rect({ agent: 2 });
    const down = (x: number, y: number) => s.input(bytes(`\x1b[<0;${x + 1};${y + 1}M`));
    await down(at.x, at.y);
    await s.input(bytes(`\x1b[<0;${at.x + 1};${at.y + 1}m`));
    await down(at.x, at.y);
    expect(s.inline_rename).toBeNull();
    expect(s.focused().id).toBe(2);
    expect(s.agent_drag).not.toBeNull();
    expect(sent).toEqual([probe(2)]);
  } finally {
    setSystemTime();
    viewer.close(s);
  }
});

test("a double-click on row B while A's field is open edits B", async () => {
  const { s, twice } = renaming();
  try {
    setSystemTime(new Date(1000));
    await twice({ agent: 1 });
    await twice({ agent: 2 });
    expect(s.inline_rename?.target).toBe(viewerRef.pane(s.machine.id, 2));
    expect(s.inline_rename.field.raw()).toBe("agent 2");
  } finally {
    setSystemTime();
    viewer.close(s);
  }
});

test("a double-click opens no field on a headless row", async () => {
  const snapshot = {
    ...pair(),
    headless_sessions: [{ id: 7, workspace: 1, provider: "codex", cwd: "/a", state: "working" }],
  };
  const { s } = recording(snapshot);
  try {
    setSystemTime(new Date(1000));
    const entries = s.sidebarEntries();
    const index = entries.findIndex((e: any) => viewerRef.isHeadless(e.target));
    expect(index).toBeGreaterThan(-1);
    const view = s.sidebarView(entries);
    let y = view.middle() + 2;
    while (y < s.height) {
      const hit = view.hit(6, y);
      if (hit.tag === "entry" && hit.entry === index) break;
      y++;
    }
    expect(y).toBeLessThan(s.height);
    for (let i = 0; i < 2; i++) await s.input(bytes(`\x1b[<0;7;${y + 1}M\x1b[<0;7;${y + 1}m`));
    expect(s.inline_rename).toBeNull();
    expect(s.clicks.target).toBeNull();
  } finally {
    setSystemTime();
    viewer.close(s);
  }
});

test("a drag keeps one pick out and copies the answer for where it ended", async () => {
  const asks: { to_x: number | null; answer: (copy: string) => void }[] = [];
  const { s, rect, done } = showing(
    "  hello there",
    async (op, fields: any) => {
      if (op !== "viewer.pick") throw Error("UnexpectedRequest");
      return new Promise(resolve =>
        asks.push({
          to_x: fields.to_x,
          answer: copy => resolve({ ok: true, match: { x: 2, y: 0, end_x: 6, end_y: 0 }, shown: "hello", copy }),
        }),
      );
    },
    folders("/a"),
  );
  const cell = (dx: number) => `${rect.x + 4 + dx};${rect.y + 1}`;
  try {
    await s.input(bytes(`\x1b[<0;${cell(0)}M\x1b[<0;${cell(0)}m\x1b[<0;${cell(0)}M`));
    await s.input(bytes(`\x1b[<32;${cell(1)}M\x1b[<32;${cell(2)}M\x1b[<32;${cell(3)}M`));
    // The first ask is still out, so the drag asks nothing more yet.
    expect(asks.map(ask => ask.to_x)).toEqual([null]);
    const released = s.input(bytes(`\x1b[<0;${cell(3)}m`));
    asks[0].answer("stale");
    while (asks.length < 2) await Bun.sleep(1);
    // One more ask, for where the drag ended.
    expect(asks.map(ask => ask.to_x)).toEqual([null, 6]);
    asks[1].answer("dragged");
    await released;
    expect(s.effects).toEqual([{ write_terminal: `\x1b]52;c;${Buffer.from("dragged").toString("base64")}\x07` }]);
    expect(asks.length).toBe(2);
  } finally {
    done();
  }
});

test("a double-click on the name line renames, not one on the row's other lines", async () => {
  const snapshot = pair();
  snapshot.panes[2].agent.observation = { completed: 2, read: 0 };
  const { s, sent, rect, press } = renaming(undefined, snapshot);
  const twice = async (x: number, y: number) => {
    await press(x, y);
    await press(x, y);
  };
  try {
    setSystemTime(new Date(1000));
    const ws = s.workspaceEntries()[1];
    const view = s.sidebarView(s.sidebarEntries());
    const badge = view.unreadRange(ws).start,
      name = rect({ workspace: 2 });
    expect(view.unreadHit(ws, badge, name.y + 1)).toBe(true);
    // The unread mark on the message line jumps instead of renaming.
    await twice(badge, name.y + 1);
    expect([s.current().id, s.inline_rename]).toEqual([2, null]);
    // Anywhere along the name line renames, past the name's text too.
    await twice(name.x + displayWidth(ws.name), name.y);
    expect(s.inline_rename?.target).toBe(viewerRef.workspace(s.machine.id, 2));
    await s.input(bytes("\x1b[27u"));
    const agent = rect({ agent: 3 });
    // The agent row's second line only selects.
    await twice(agent.x, agent.y + 1);
    expect([s.focused().id, s.inline_rename, sent]).toEqual([3, null, []]);
    await twice(agent.x + displayWidth("agent 3"), agent.y);
    expect(s.inline_rename?.target).toBe(viewerRef.pane(s.machine.id, 3));
  } finally {
    setSystemTime();
    viewer.close(s);
  }
});

/** A controller on two workspaces whose focused pane shows "  hello there",
 * "hello" a link to `url`, and whose daemon fails every request (an old
 * daemon has no viewer.pick). `click` presses and releases `dx` cells right
 * of the link's second cell. */
function linking(url = "https://example.com/hello", remote = false) {
  const { s, term, rect, done } = showing(
    `  \x1b]8;;${url}\x1b\\hello\x1b]8;;\x1b\\ there`,
    async op => {
      throw Error(op === "viewer.pick" ? "UnknownOperation" : "UnexpectedRequest");
    },
    folders("/a", "/b"),
    remote,
  );
  const mouse = (button: number, dx = 0, release = false) =>
    mouseInput(s, `\x1b[<${button};${rect.x + 4 + dx};${rect.y + 1}${release ? "m" : "M"}`);
  const click = async (button = 0, dx = 0) => {
    await mouse(button, dx);
    await mouse(button, dx, true);
  };
  /** The links opened by the time the viewer's next tick runs. */
  const opened = async () => {
    await s.expireInput();
    const urls = s.effects.filter((effect: any) => "open_url" in effect).map((effect: any) => effect.open_url);
    s.clearEffects();
    return urls;
  };
  return { s, url, term, mouse, click, opened, done };
}

test("the pointer on a link to an SSH machine's loopback reserves its port, and the link points there", async () => {
  const { s, url, mouse, done } = linking("http://localhost:5173/app", true);
  const local = "http://localhost:49999/app",
    reserved: string[] = [];
  s.machine.forwards = {
    hover: (uri: string | null) => uri !== null && reserved.push(uri),
    local: (uri: string) => (uri === url ? local : null),
  };
  try {
    await mouse(35);
    expect(reserved).toEqual([url]);
    // The host terminal's own Cmd+click opens what the link says.
    const frame = s.frame();
    expect(frame).toContain(`;${local}\x1b\\`);
    expect(frame).not.toContain(`;${url}\x1b\\`);
    expect(frame).toContain(`${url}  →  ${local}`);
    // Resting on it asks nothing more.
    await mouse(35);
    expect(reserved).toEqual([url]);
  } finally {
    done();
  }
});

test("when link_forwards is off (headless/SSH viewer), manual forwards do not reserve or rewrite pane links", async () => {
  const { s, url, mouse, done } = linking("http://localhost:5173/app", true);
  const local = "http://localhost:49999/app",
    reserved: string[] = [];
  s.machine.link_forwards = false;
  s.machine.forwards = {
    hover: (uri: string | null) => uri !== null && reserved.push(uri),
    local: (uri: string) => (uri === url ? local : null),
  };
  try {
    await mouse(35);
    expect(reserved).toEqual([]);
    const frame = s.frame();
    expect(frame).not.toContain(`;${local}\x1b\\`);
    expect(frame).toContain(`;${url}\x1b\\`);
    expect(s.workspaceRows()[0].link_forwards).toBeNull();
  } finally {
    done();
  }
});

test("the link under a pointer at rest is noticed, and a machine switched away from lets its link go", async () => {
  const { s, url, done } = linking("http://localhost:5173/app", true);
  const hovered: (string | null)[] = [];
  s.machine.forwards = { hover: (uri: string | null) => hovered.push(uri), local: () => null };
  try {
    // The pointer was already there when the link came.
    const { rect } = s.layoutView().placements(s.area())[0];
    s.pointer = { x: rect.x + 3, y: rect.y };
    await s.expireInput();
    expect(hovered).toEqual([url]);
    s.switchMachine(new Machine(s.connection, "borealis", true));
    expect(hovered).toEqual([url, null]);
  } finally {
    done();
  }
});

test("a sidebar link to an SSH machine's loopback server reserves its port, and a click opens it from there", async () => {
  const { s, done } = linking("https://example.com/", true);
  const url = "http://localhost:8888",
    hovered: (string | null)[] = [];
  s.machine.forwards = { hover: (uri: string | null) => hovered.push(uri), local: () => null };
  const server = { label: "", label_pending: false, pid: 9, pane: 1, name: "python3", transport: "tcp" };
  s.machine.runtime.ports = {
    workspaces: [
      {
        id: s.machine.runtime.workspaces.items[0].id,
        background: 0,
        endpoints: [
          {
            ...server,
            bind_address: "127.0.0.1",
            port: 8888,
            ipv6: false,
            interfaces: [{ name: "lo", address: "127.0.0.1", kind: "loopback", ipv6: false }],
            scheme: "http",
            http_status: 200,
            probed_at: 0,
          },
        ],
      },
    ],
  };
  try {
    const view = s.sidebarView([]),
      rows = s.workspaceRows();
    let at: { x: number; y: number } | null = null;
    for (let y = 0; y < s.height && !at; y++)
      for (let x = 0; x < view.width && !at; x++) if (sidebar.portLink(view, rows, x, y) === url) at = { x, y };
    expect(at).not.toBeNull();
    await mouseInput(s, `\x1b[<35;${at!.x + 1};${at!.y + 1}M`);
    expect(hovered).toEqual([url]);
    await mouseInput(s, `\x1b[<0;${at!.x + 1};${at!.y + 1}M`);
    await mouseInput(s, `\x1b[<0;${at!.x + 1};${at!.y + 1}m`);
    expect(s.effects).toEqual([{ open_url: url, machine: s.machine.id }]);
  } finally {
    done();
  }
});

test("compact links follow their workspace bar, coalesce duplicate binds and open their individual remote URLs", async () => {
  const { s, done } = linking("https://example.com/", true);
  const hovered: (string | null)[] = [];
  s.machine.forwards = {
    hover: (uri: string | null) => hovered.push(uri),
    opens: (uri: string) => uri,
    local: () => null,
  };
  s.prefs.sidebar_render = "unified_workspace";
  s.prefs.sidebar_sorts = { unified_workspace: "activity" };
  const owner = s.machine.runtime.workspaces.items[1].id,
    workspace = s.workspaceRef(owner);
  const endpoint = { label: "", scheme: "http", http_status: 200, bind_address: "127.0.0.1", interfaces: [] };
  const urls = ["http://localhost:3000", "http://localhost:4000"];
  s.machine.runtime.ports = {
    workspaces: [
      {
        id: owner,
        endpoints: [
          { ...endpoint, port: 3000, label: "Docs" },
          { ...endpoint, port: 4000 },
          { ...endpoint, port: 4000, needs_attention: true },
          { ...endpoint, port: 9000, scheme: "unknown", http_status: null },
        ],
      },
    ],
  };
  try {
    const entries: sidebar.Entry[] = s.sidebarEntries(),
      rows = s.workspaceRows(),
      view = s.sidebarView(entries, rows);
    const group = entries.findIndex(e => sidebar.isGroup(e.target) && e.target.group === workspace);
    const links = entries.filter(e => sidebar.isLink(e.target));
    expect(entries.slice(group + 1, group + 3)).toEqual(links);
    expect(links.map(e => [e.target, e.name, e.attention])).toEqual([
      [{ workspace, url: urls[0] }, "Docs · :3000", "none"],
      [{ workspace, url: urls[1] }, "localhost:4000", "needs_input"],
    ]);
    const slot = view.compactWorkspaceSlot(workspace)!;
    expect(sidebar.portLink(view, rows, 4, slot.y + 2)).toBe(urls[0]);
    expect(sidebar.portLink(view, rows, 4, slot.y + 3)).toBe(urls[1]);
    const row = slot.y + 4;
    for (const sequence of [`35;5;${row}M`, `0;5;${row}M`, `0;5;${row}m`]) await mouseInput(s, "\x1b[<" + sequence);
    expect(hovered).toContain(urls[1]);
    expect(s.effects).toEqual([{ open_url: urls[1], machine: s.machine.id }]);
    expect(s.port_menu).toBeNull();
    s.clearEffects();
    s.enterSidebar("agents");
    s.sidebar_focus.cursor = { entry: links[0].target };
    await s.openSidebarRow(false);
    expect(s.effects).toEqual([{ open_url: urls[0], machine: s.machine.id }]);
    expect(s.foldCompact(false)).toBe(true);
    const folded = s.agentEntries() as sidebar.Entry[];
    expect(folded.some(e => sidebar.isLink(e.target))).toBe(false);
    const out = new Writer();
    s.sidebarView(folded, rows).draw(out, folded, rows);
    expect(screen.lines(out.buffered(), s.width, s.height).some(line => line.includes("1!"))).toBe(true);
  } finally {
    done();
  }
});

test("the tab indicator on the right of a compact link takes the viewer to its server's split pane", async () => {
  const snapshot = pair(),
    model = snapshot.workspaces[0].model;
  model.tabs.unshift({ id: 9, root: model.nodes.length, title: "notes" });
  model.nodes.push({ pane: 4 });
  snapshot.panes.push({ ...snapshot.panes[0], id: 4, tab: 9 });
  const { s } = recording(snapshot);
  s.prefs.sidebar_render = "unified_workspace";
  s.prefs.sidebar_sorts = { unified_workspace: "activity" };
  s.width = 100;
  s.height = 30;
  const url = "http://localhost:8080",
    pane = viewerRef.pane(s.machine.id, 2);
  const endpoint = { port: 8080, scheme: "http", http_status: 200, bind_address: "127.0.0.1", interfaces: [] };
  s.runtime.ports = {
    workspaces: [
      {
        id: 1,
        endpoints: [
          { ...endpoint, pane: 1 },
          { ...endpoint, pane: 2, needs_attention: true },
        ],
      },
    ],
  };
  const link = () => (s.agentEntries() as sidebar.Entry[]).find(e => sidebar.isLink(e.target))!;
  try {
    s.switchWorkspace(2);
    // The untitled tab currently names pane 1. The link's server runs in pane 2.
    expect(link().link_pane).toEqual({ pane, label: "2 agent 1" });
    s.runtime.workspaces.items[0].model.tabs[1].rename("api");
    s.prefs.preset = "tmux";
    expect(link().link_pane).toEqual({ pane, label: "1 api" });
    s.prefs.preset = "corgi";
    const entries = s.sidebarEntries(),
      rows = s.workspaceRows(),
      view = s.sidebarView(entries, rows);
    const out = new Writer();
    view.draw(out, entries, rows);
    const lines = screen.lines(out.buffered(), s.width, s.height);
    const y = lines.findIndex(line => line.includes("2 api"));
    expect(y).toBeGreaterThan(0);
    const x = lines[y].indexOf("2 api");
    expect(x).toBeGreaterThan(lines[y].indexOf("8080") + 3);
    for (let col = x; col < x + 5; col++) {
      expect(view.hit(col, y)).toEqual({ tag: "link_pane", pane });
      expect(sidebar.portLink(view, rows, col, y)).toBeNull();
    }
    expect(sidebar.portLink(view, rows, 4, y)).toBe(url);
    await mouseInput(s, `\x1b[<0;${x + 1};${y + 1}M\x1b[<0;${x + 1};${y + 1}m`);
    expect([s.current().id, s.nav().active, s.focused().id]).toEqual([1, 1, 2]);
    expect(s.effects.some((effect: object) => "open_url" in effect)).toBe(false);
    s.focusPane(1);
    s.enterSidebar("agents");
    s.sidebar_focus.cursor = { entry: link().target };
    await s.steerSidebar("right");
    expect(s.focused().id).toBe(2);
  } finally {
    viewer.close(s);
  }
});

test("a link's scheme is matched whatever its case", async () => {
  expect(webLinks.openable("HTTPS://example.com/")).toBe(true);
  expect(webLinks.openable("Http://example.com/")).toBe(true);
  expect(webLinks.openable("ftp://example.com/")).toBe(false);
  expect(webLinks.openable("https://example.com/\nrm")).toBe(false);
  const { s, done } = linking("https://example.com/", true);
  try {
    await s.perform({ name: "open-url", value: "HTTPS://example.com/" });
    expect(s.effects).toEqual([{ open_url: "HTTPS://example.com/", machine: s.machine.id }]);
  } finally {
    done();
  }
});

test("a pane's program opens a link through its BROWSER, as a click on it would", async () => {
  const { s, done } = linking("https://example.com/", true);
  try {
    await s.perform({ name: "open-url", value: "http://localhost:1455/auth" });
    expect(s.effects).toEqual([{ open_url: "http://localhost:1455/auth", machine: s.machine.id }]);
    s.clearEffects();
    await expect(s.perform({ name: "open-url", value: "file:///etc/passwd" })).rejects.toThrow("InvalidURL");
    expect(s.effects).toEqual([]);
  } finally {
    done();
  }
});

test("a link in an SSH machine's pane names the machine, whose loopback it may point at", async () => {
  const { s, url, click, opened, done } = linking("http://localhost:5173/app", true);
  try {
    await click(16);
    expect(s.effects).toEqual([{ open_url: url, machine: s.machine.id }]);
    s.clearEffects();
    clock.advance(clock.double_click_ms);
    await click();
    clock.advance(clock.double_click_ms);
    await s.expireInput();
    expect(s.effects).toEqual([{ open_url: url, machine: s.machine.id }]);
    s.clearEffects();
    // A pending open is the machine's: another machine shown drops it.
    clock.advance(clock.double_click_ms);
    await click();
    s.pending_open.machine = new Machine(s.connection, "borealis", true);
    clock.advance(clock.double_click_ms);
    expect(await opened()).toEqual([]);
  } finally {
    done();
  }
});

test("a plain click on a pane link opens it once the double-click window has passed, unless its pane loses focus or closes", async () => {
  const { s, url, mouse, click, opened, done } = linking();
  try {
    expect(
      s
        .pane(1)
        .terminal.hyperlinks()
        .map((link: any) => link.uri),
    ).toEqual([url]);
    const at = clock.milliTimestamp();
    await click();
    expect(s.effects).toEqual([]);
    expect(s.pending_open).toEqual({ url, machine: s.machine, file: null, pane: 1, due: at + clock.double_click_ms });
    expect(await opened()).toEqual([]);
    clock.advance(clock.double_click_ms - 1);
    expect(await opened()).toEqual([]);
    clock.advance(1);
    expect(await opened()).toEqual([url]);
    expect(s.pending_open).toBeNull();
    clock.advance(clock.double_click_ms);
    expect(await opened()).toEqual([]);
    // Held past the window, it opens at its release.
    await mouse(0);
    clock.advance(clock.double_click_ms + 100);
    expect(await opened()).toEqual([]);
    await mouse(0, 0, true);
    expect(await opened()).toEqual([url]);
    // Its pane losing focus or closing drops it.
    clock.advance(clock.double_click_ms);
    await click();
    s.focusPane(2);
    clock.advance(clock.double_click_ms);
    expect(await opened()).toEqual([]);
    s.focusPane(1);
    clock.advance(clock.double_click_ms);
    await click();
    expect(s.pending_open).not.toBeNull();
    const closed = folders("/a", "/b");
    closed.workspaces = closed.workspaces.slice(1);
    closed.panes = closed.panes.slice(1);
    s.receiveSnapshot(closed);
    clock.advance(clock.double_click_ms);
    expect(await opened()).toEqual([]);
  } finally {
    done();
  }
});

/** Pane 1 of workspace /a on a first tab and 2 on a second, 3 in /b, whose agent
 * is "Fix the parser", and 4 in /c, which is archived. */
function referenceable() {
  const workspace = (id: number, cwd: string, panes: number[], archived = false) => ({
    id,
    name: cwd,
    cwd,
    archived,
    model: {
      nodes: panes.map(pane => ({ pane })),
      tabs: panes.map((id, root) => ({ id, root, title: "" })),
      revision: 0,
    },
  });
  const pane = (id: number, workspace: number, agent: object = {}) => ({
    id,
    workspace,
    tab: id,
    cols: 80,
    rows: 24,
    cwd: "/a",
    agent: { provider: null, attention: "none", observation: { completed: 0, read: 0 }, ...agent },
  });
  return {
    workspaces: [workspace(1, "/a", [1, 2]), workspace(2, "/b", [3]), workspace(3, "/c", [4], true)],
    panes: [pane(1, 1), pane(2, 1), pane(3, 2, { provider: "claude", name: "Fix the parser" }), pane(4, 3)],
    conversations: [] as object[],
    headless_sessions: [] as object[],
  };
}
/** `referenceable` once pane 3 has closed. */
function without3() {
  const snapshot = referenceable();
  snapshot.workspaces.splice(1, 1);
  snapshot.panes.splice(2, 1);
  return snapshot;
}
/** A controller whose focused pane shows `text`, with the pointer aimed by
 * the words it rests on. Its daemon notes each request in `asked`. */
function referring(
  text: string,
  {
    snapshot = referenceable() as any,
    remote = false,
    reply = (async () => ({})) as Parameters<typeof transport>[0],
  } = {},
) {
  const asked: [string, any][] = [];
  const { s, term, rect, done } = showing(
    text,
    async (op, fields) => {
      asked.push([op, fields]);
      return reply(op, fields);
    },
    snapshot,
    remote,
  );
  const plain = text.replace(/\x1b\[[?\d;]*[A-Za-z]/g, "");
  const mouse = (button: number, words: string, release = false, dx = 1) =>
    mouseInput(s, `\x1b[<${button};${rect.x + 1 + plain.indexOf(words) + dx};${rect.y + 1}${release ? "m" : "M"}`);
  /** The status line and whether something in a pane is underlined. */
  const shown = () => {
    const frame = s.frame();
    return {
      status: screen
        .lines(frame, s.width, s.height)
        .at(-1)!
        .replace(/│?\s*$/, "")
        .trim(),
      underlined: frame.includes("\x1b[4mp"),
      frame,
    };
  };
  return {
    s,
    term,
    rect,
    asked,
    done,
    mouse,
    shown,
    hover: async (words: string) => {
      await mouse(35, words);
      return shown();
    },
    /** Rests the pointer until a link's card would open, or an agent's after 500 ms, and returns the screen. */
    rest: async (words: string, ms = 150) => {
      await mouse(35, words);
      s.frame();
      clock.advance(ms);
      return screen.text(s.frame(), s.width, s.height);
    },
    click: async (words: string, button = 0) => {
      await mouse(button, words);
      await mouse(button, words, true);
    },
    /** Waits out the double-click window. */
    settle: async () => {
      clock.advance(clock.double_click_ms);
      await s.expireInput();
    },
  };
}

test("a reference shows dots under it without the pointer, while it leads somewhere", async () => {
  const { s, mouse, done } = referring("ask Session 3 or pane 4711 about src.ts");
  const dotted = () => [...s.frame().matchAll(/\x1b\[4:4m([^\x1b]*)/g)].map(([, text]) => text);
  try {
    expect(dotted()).toEqual(["Session 3"]);
    // The pointer turns them into a line.
    await mouse(35, "Session 3");
    expect(dotted()).toEqual([]);
    expect(s.frame()).toContain("\x1b[4mSession 3");
    await mouse(35, "ask");
    expect(dotted()).toEqual(["Session 3"]);
    s.receiveSnapshot(without3());
    expect(dotted()).toEqual([]);
  } finally {
    done();
  }
});

test("a pane an agent names is underlined and named while it exists, and other text stays plain", async () => {
  const { s, asked, hover, done } = referring("ask pane 3, pane 2 or pane 4711 about src.ts, not pane 2.5");
  try {
    expect(await hover("pane 3")).toMatchObject({ status: "pane 3  →  Fix the parser", underlined: true });
    expect(s.frame()).toContain("\x1b]22;pointer\x1b\\");
    expect(await hover("pane 2")).toMatchObject({ status: "pane 2  →  a", underlined: true });
    expect(await hover("ask")).toMatchObject({ status: "", underlined: false });
    expect(await hover("pane 4711")).toMatchObject({ status: "", underlined: false });
    expect(await hover("pane 2.5")).toMatchObject({ status: "", underlined: false });
    // Once its pane has closed, it's text again.
    expect((await hover("pane 3")).underlined).toBe(true);
    s.receiveSnapshot(without3());
    expect(await hover("pane 3")).toMatchObject({ status: "", underlined: false });
    expect([...s.file_refs.checks]).toEqual([]);
    expect(asked.filter(([op]) => op.startsWith("file."))).toEqual([]);
  } finally {
    done();
  }
});

test.each([
  ["another tab", 2, 1],
  ["another workspace", 3, 2],
  ["an archived workspace", 4, 3],
  ["its own", 1, 1],
])("a click on a pane in %s shows it once the double-click window has passed", async (_, pane, workspace) => {
  const { s, click, mouse, settle, done } = referring(`see pane ${pane} now`);
  try {
    await click(`pane ${pane}`);
    expect(s.focused().id).toBe(1);
    // Leaving it in the meantime changes nothing.
    await mouse(35, "now");
    await settle();
    expect([s.current().id, s.focused().id]).toEqual([workspace, pane]);
    // As selecting its workspace does.
    if (workspace === 3) expect(s.unarchive_pending).toBe(3);
    expect(s.effects).toEqual([]);
  } finally {
    done();
  }
});

test("a click on a pane's number opens it in a program that takes the mouse, which keeps every other press", async () => {
  const { s, term, click, mouse, settle, done } = referring("\x1b[?1002h\x1b[?1006hsee pane 3 now");
  const send = spyOn(term, "send");
  const sent = () => send.mock.calls.map(([data]) => Buffer.from(data as Uint8Array).toString());
  try {
    await click("now");
    expect(sent()).toHaveLength(2);
    send.mockClear();
    // A drag from it is the program's, from its press on.
    await mouse(0, "pane 3");
    expect(sent()).toEqual([]);
    await mouse(32, "now");
    await mouse(0, "now", true);
    expect(sent()).toEqual(["\x1b[<0;6;1M", "\x1b[<32;13;1M", "\x1b[<0;13;1m"]);
    await settle();
    expect(s.focused().id).toBe(1);
    send.mockClear();
    await click("pane 3");
    expect(s.focused().id).toBe(3);
    expect(sent()).toEqual([]);
  } finally {
    send.mockRestore();
    done();
  }
});

test("a Ctrl+click on a pane's number opens it at once", async () => {
  const { s, click, done } = referring("see pane 3 now");
  try {
    await click("pane 3", 16);
    expect(s.focused().id).toBe(3);
  } finally {
    done();
  }
});

test("dragging over a pane's number, or clicking it twice or three times, selects and opens nothing", async () => {
  const { s, mouse, click, settle, done } = referring("see pane 3 now", {
    reply: async op => {
      if (op === "viewer.pick") throw Error("UnknownOperation");
      return {};
    },
  });
  try {
    await mouse(0, "pane 3");
    await mouse(32, "now");
    expect(s.selection).toMatchObject({ pane: 1 });
    await mouse(0, "now", true);
    await settle();
    expect(s.focused().id).toBe(1);
    for (const presses of [2, 3]) {
      clock.advance(clock.double_click_ms + 1);
      for (let i = 0; i < presses; i++) await click("pane 3");
      expect(s.click_series.count).toBe(presses);
      await settle();
      expect(s.focused().id).toBe(1);
    }
  } finally {
    done();
  }
});

test("a pane's number wrapped at the edge is one reference, never the shorter number before the edge", async () => {
  const probe = referring("");
  const { w } = probe.rect;
  probe.done();
  // The first digit is the row's last cell.
  const { s, hover, click, settle, done } = referring("x".repeat(w - 7) + " pane 31 now");
  try {
    expect(await hover("pane")).toMatchObject({ status: "", underlined: false });
    await click("pane");
    await settle();
    expect(s.focused().id).toBe(1);
    const snapshot: any = referenceable();
    snapshot.panes[2].id = snapshot.panes[2].tab = 31;
    snapshot.workspaces[1].model = { nodes: [{ pane: 31 }], tabs: [{ id: 31, root: 0, title: "" }], revision: 1 };
    s.receiveSnapshot(snapshot);
    expect(await hover("pane")).toMatchObject({ status: "pane 31  →  Fix the parser", underlined: true });
    clock.advance(1);
    await click("pane");
    await settle();
    expect(s.focused().id).toBe(31);
  } finally {
    done();
  }
});

test("a pane that closes while its click waits opens nothing and says nothing", async () => {
  const { s, click, settle, done } = referring("see pane 3 now");
  try {
    s.notice("Earlier news");
    await click("pane 3");
    s.receiveSnapshot(without3());
    await settle();
    expect(s.focused().id).toBe(1);
    expect(s.message).toBe("");
  } finally {
    done();
  }
});

test("a press elsewhere opens a waiting reference, and means nothing on the tab it shows", async () => {
  const { s, click, mouse, done } = referring("see pane 3 now");
  try {
    await click("pane 3");
    await mouse(0, "now");
    expect(s.focused().id).toBe(3);
    expect(s.selection).toBeNull();
    await mouse(0, "now", true);
    expect(s.ui_mouse_down).toBe(false);
  } finally {
    done();
  }
});

test("a pane's number in a remote machine's pane means that machine's pane", async () => {
  const { s, hover, click, settle, done } = referring("see pane 3 now", { remote: true });
  const local = new Machine({ request: transport(async () => ({})).request });
  s.adopt(local);
  const snapshot = referenceable();
  Object.assign(snapshot.panes[2].agent, { name: "The local one" });
  s.receiveSnapshot(snapshot, local);
  const chosen: unknown[] = [];
  s.onMachine = (machine: Machine) => void chosen.push(machine.name);
  try {
    expect((await hover("pane 3")).status).toBe("pane 3  →  Fix the parser");
    await click("pane 3");
    await settle();
    expect(s.focused().id).toBe(3);
    expect(chosen).toEqual([]);
  } finally {
    done();
    local.runtime.destroy();
  }
});

test("a shell's pane opens no card, so keys go on to the pane under the pointer", async () => {
  const { s, term, rest, done } = referring("see pane 2 now");
  const send = spyOn(term, "send");
  try {
    expect(await rest("pane 2", 500)).not.toMatch(/Copy|Tokens/);
    await s.input(bytes("c"));
    expect(s.clipboard).toBeNull();
    expect(send).toHaveBeenCalled();
  } finally {
    send.mockRestore();
    done();
  }
});

test("a pane showing a file has no references", async () => {
  const { s, hover, click, settle, done } = referring("see pane 3 now");
  try {
    s.pane(1).view = { path: "/a/app.ts", line: null, end_line: null, column: null };
    expect(s.reference({ source: s.pane(1).terminal, uri: "pane 3", path: true })).toBeNull();
    await click("pane 3");
    await settle();
    expect(s.focused().id).toBe(1);
    s.pane(1).view = null;
    expect((await hover("pane 3")).underlined).toBe(true);
  } finally {
    done();
  }
});

const talked = "0f315d2b-dd8d-4ce2-93db-6831458ca975";
/** `snapshot` with conversation `talked` open in `pane`. */
function talking(pane: number, snapshot: any = referenceable()) {
  Object.assign(snapshot.panes.find((p: any) => p.id === pane).agent, { provider: "claude", session: talked });
  return snapshot;
}
/** `snapshot` with conversation `talked` listed as headless session 7. */
function headlessly(snapshot: any = referenceable(), fields: object = {}) {
  snapshot.headless_sessions.push({
    id: 7,
    workspace: 1,
    provider: "claude",
    session: talked,
    cwd: "/a",
    state: "working",
    attention: "none",
    agent: { provider: "claude", session: talked, name: "Nightly check" },
    ...fields,
  });
  return snapshot;
}
/** Adds a connected machine called "work" to `s`, which notes where the
 * viewer is sent in `chosen` and what its daemon is asked in `asked`. */
function withWorkMachine(s: any, snapshot: any, reply: (op: string) => unknown = () => ({}), name = "work") {
  const asked: string[] = [],
    chosen: [string, unknown][] = [],
    presence = { online: true };
  const work = new Machine(
    {
      request: transport(async op => {
        asked.push(op);
        return reply(op) as object;
      }).request,
    },
    name,
    true,
  );
  const base = work.presence();
  work.presence = () => ({ ...base, ...presence });
  s.adopt(work);
  s.receiveSnapshot(snapshot, work);
  s.onMachine = (machine: Machine, focus: unknown) => void chosen.push([machine.name, focus]);
  return { work, asked, chosen, presence };
}

test("a pane named with its machine is that machine's, and nothing while none is called that", async () => {
  const { s, hover, click, settle, done } = referring("see pane 3 on Work, pane 2 on trurl or pane 1 on this one");
  const theirs = referenceable();
  Object.assign(theirs.panes[2].agent, { name: "Their parser" });
  const { work, chosen, presence } = withWorkMachine(s, theirs);
  try {
    expect((await hover("pane 3")).status).toBe("pane 3 on Work  →  Their parser");
    expect(await hover("pane 2")).toMatchObject({ status: "", underlined: false });
    expect((await hover("pane 1")).status).toStartWith("pane 1  →");
    await click("pane 3");
    await settle();
    expect(chosen).toEqual([["work", { pane: 3 }]]);
    // This machine has a pane 3 too, which isn't meant.
    presence.online = false;
    expect(await hover("pane 3")).toMatchObject({ status: "", underlined: false });
  } finally {
    done();
    work.runtime.destroy();
  }
});

test("a conversation open in a pane is named and shown by its ID; an unknown one stays text", async () => {
  const { s, hover, click, settle, done } = referring(`see claude:${talked}, codex:${talked}`, {
    snapshot: talking(3),
  });
  try {
    expect(await hover("claude")).toMatchObject({ status: `claude:${talked}  →  Fix the parser` });
    expect(await hover("codex")).toMatchObject({ status: "" });
    // Nor does one on a machine that isn't connected.
    const online = s.machine.presence();
    s.machine.presence = () => ({ ...online, online: false });
    expect(await hover("claude")).toMatchObject({ status: "" });
    s.machine.presence = () => online;
    await click("claude");
    await settle();
    expect(s.focused().id).toBe(3);
  } finally {
    done();
  }
});

/** `snapshot` whose agent in `pane` has conversation 5, at `step`. */
function stepping(step: string, pane = 3, snapshot: any = referenceable()) {
  const agent = snapshot.panes.find((p: any) => p.id === pane).agent;
  Object.assign(agent, { state: "working", conversation: 5 });
  snapshot.conversations.push({
    id: 5,
    workspace: 2,
    agent: { ...agent },
    timeline: { points: [{ at: 1, activity: step, usage: {} }], pending: {} },
  });
  return snapshot;
}

test("resting on an agent's pane opens the card its sidebar row has, with where it is, and takes no keys", async () => {
  const { s, mouse, rest, click, settle, done } = referring("see pane 3 now", { snapshot: stepping("Running tests") });
  const typed: string[] = [];
  s.sendInput = (_: unknown, data: Uint8Array | number[]) => typed.push(Buffer.from(data).toString());
  const text = () => screen.text(s.frame(), s.width, s.height);
  try {
    // It waits as in the sidebar, longer than a link's own card.
    expect(await rest("pane 3", 499)).not.toContain("Running tests");
    clock.advance(1);
    const shown = text();
    expect(shown).toMatch(/│  Fix the parser .*Working +│/);
    expect(shown).toMatch(/│  in \/b +Tools +Tokens +Cached +│/);
    expect(shown).toContain("Running tests");
    expect(shown).toContain("see pane 3 now");
    expect(shown).toContain("pane 3  →  Fix the parser");
    expect(shown).not.toContain("Copy reference");
    // Moving along the reference keeps it, leaving closes it.
    await mouse(35, "pane 3", false, 4);
    expect(text()).toContain("Running tests");
    await mouse(35, "now");
    expect(text()).not.toContain("Running tests");
    expect(await rest("pane 3", 500)).toContain("Running tests");
    await s.input(bytes("c"));
    expect(typed).toEqual(["c"]);
    expect(s.clipboard).toBeFalsy();
    expect(text()).not.toContain("Running tests");
    await rest("now");
    expect(await rest("pane 3", 500)).toContain("Running tests");
    await click("pane 3");
    await settle();
    expect(s.focused().id).toBe(3);
  } finally {
    done();
  }
});

test("a referenced agent's card closes with its pane", async () => {
  const { s, rest, done } = referring("see pane 3 now", { snapshot: stepping("Running tests") });
  try {
    expect(await rest("pane 3", 500)).toContain("Running tests");
    s.receiveSnapshot(without3());
    expect(s.frame()).not.toContain("Running tests");
  } finally {
    done();
  }
});

test("an agent on another machine shows its own steps, and that machine", async () => {
  // Both machines number a conversation 5.
  const { s, rest, done } = referring("see pane 3 on work", { snapshot: stepping("Steps here") });
  const theirs = stepping("Steps there");
  theirs.panes[2].account = "/accounts/ci";
  theirs.workspaces[1].name = "a-workspace-with-quite-a-long-descriptive-name-of-its-own";
  const { work } = withWorkMachine(s, theirs);
  try {
    const shown = await rest("pane 3", 500);
    expect(shown).toContain("Claude · ci");
    expect(shown).toContain("Steps there");
    expect(shown).not.toContain("Steps here");
    // A long workspace's name gives way to the machine's.
    expect(shown).toMatch(/│  in a-workspace-with-[\w-]+… on work +Tools/);
  } finally {
    done();
    work.runtime.destroy();
  }
});

test("a narrow window's card keeps the whole name of an agent's machine", async () => {
  const { s, rest, done } = referring("pane 3 on production-east-01", { snapshot: stepping("Steps here") });
  const { work } = withWorkMachine(s, stepping("Steps there"), undefined, "production-east-01");
  try {
    s.width = 40;
    s.prefs.sidebar_open = false;
    const rect = s.layoutView().placements(s.area())[0].rect;
    await mouseInput(s, `\x1b[<35;${rect.x + 2};${rect.y + 1}M`);
    s.frame();
    clock.advance(500);
    expect(screen.text(s.frame(), s.width, s.height)).toMatch(/│  production-east-01 +Tokens/);
  } finally {
    done();
    work.runtime.destroy();
  }
});

test.each([
  ["open in a pane", () => stepping("Running tests", 3, talking(3)), "Fix the parser"],
  ["headless", () => headlessly(), "Nightly check"],
])("a conversation %s shows its agent's card, with nothing to copy", async (_, snapshot, name) => {
  const { rest, done } = referring(`see claude:${talked} now`, { snapshot: snapshot() });
  try {
    const shown = await rest("claude", 500);
    expect(shown).toMatch(new RegExp(`│  ${name} .*Working +│`));
    expect(shown).not.toContain("Copy reference");
  } finally {
    done();
  }
});

test("a referenced agent's card leaves both rows of a wrapped reference readable", async () => {
  const probe = referring("");
  const { w } = probe.rect;
  probe.done();
  const { rest, done } = referring("x".repeat(w - 5) + " pane 3 now", { snapshot: stepping("Running tests") });
  try {
    const shown = await rest("pane", 500);
    expect(shown).toContain("Running tests");
    expect(shown).toContain(" 3 now");
  } finally {
    done();
  }
});

test("a window too small for an agent's card only names the agent, and keeps the cursor", async () => {
  const { s, rest, done } = referring("\r\n\r\n\r\n\r\n\r\n\r\nsee pane 3 now", {
    snapshot: stepping("Running tests"),
  });
  s.height = 14;
  try {
    const rect = s.layoutView().placements(s.area())[0].rect;
    await mouseInput(s, `\x1b[<35;${rect.x + 6};${rect.y + 7}M`);
    s.frame();
    clock.advance(500);
    const frame = s.frame(),
      shown = screen.text(frame, s.width, s.height);
    expect(shown).not.toContain("Tokens");
    expect(shown).toContain("pane 3  →  Fix the parser");
    expect(frame.lastIndexOf("\x1b[?25h")).toBeGreaterThan(frame.lastIndexOf("\x1b[?25l"));
  } finally {
    done();
  }
});

test("an agent's card closes once its conversation moves to another pane", async () => {
  const { s, rest, done } = referring(`see claude:${talked} now`, { snapshot: stepping("Old steps", 3, talking(3)) });
  try {
    expect(await rest("claude", 500)).toContain("Old steps");
    const moved = talking(2, stepping("Old steps"));
    moved.panes[2].agent.session = "11111111-dd8d-4ce2-93db-6831458ca975";
    s.receiveSnapshot(moved);
    expect(s.frame()).not.toContain("Old steps");
  } finally {
    done();
  }
});

test("a conversation that opens or closes while the pointer rests swaps its card", async () => {
  const { s, rest, text_shown, done } = closedReference();
  try {
    expect(await rest("claude")).toContain("Copy reference");
    s.receiveSnapshot(stepping("Running tests", 3, talking(3)));
    expect(text_shown()).not.toContain("Copy reference");
    clock.advance(500);
    expect(text_shown()).toContain("Running tests");
    s.receiveSnapshot(without3());
    expect(text_shown()).not.toContain("Running tests");
    clock.advance(150);
    expect(text_shown()).toContain("Copy reference");
  } finally {
    done();
  }
});

test("a pane that holds a Corgi chat opens that chat's card", async () => {
  const snapshot: any = referenceable();
  snapshot.headless_sessions.push({
    id: 7,
    workspace: 1,
    provider: "claude",
    session: talked,
    cwd: "/a",
    state: "working",
    attention: "none",
    corgi: true,
    pane: 2,
  });
  const { rest, done } = referring("see pane 2 now", { snapshot });
  try {
    expect(await rest("pane 2", 500)).toMatch(/│  Corgi .*Working +│/);
  } finally {
    done();
  }
});

test("each number in a list of panes leads to its own pane", async () => {
  const { s, hover, rest, click, settle, done } = referring("see panes 2/3 now", {
    snapshot: stepping("Running tests"),
  });
  try {
    expect((await hover("panes 2")).status).toBe("panes 2  →  a");
    expect((await hover("/3")).status).toBe("pane 3  →  Fix the parser");
    expect(await rest("/3", 500)).toContain("Running tests");
    await click("/3");
    await settle();
    expect(s.focused().id).toBe(3);
  } finally {
    done();
  }
});

test("a closed conversation's card copies its reference as written, and closes with it", async () => {
  const { s, rest, done } = closedReference();
  try {
    expect(await rest("claude")).toMatch(/│  c  Copy reference +│/);
    await s.input(bytes("c"));
    expect(s.clipboard).toBe(`claude:${talked}`);
    clock.advance(1000);
    await s.expireInput();
    expect(s.frame()).toContain("Copy reference");
    s.launch_previews.history = { pending: false, entries: [] };
    expect(s.frame()).not.toContain("Copy reference");
    expect(s.linkCard()).toBeNull();
  } finally {
    done();
  }
});

test("a conversation open in several panes, and headless too, shows its first pane", async () => {
  const { s, click, settle, done } = referring(`see claude:${talked}`, {
    snapshot: headlessly(talking(4, talking(2))),
  });
  try {
    await click("claude");
    await settle();
    expect(s.focused().id).toBe(2);
  } finally {
    done();
  }
});

test("a conversation open on another machine shows there, while that machine is connected", async () => {
  const { s, hover, click, settle, done } = referring(`see claude:${talked}`);
  // Closed on the machine shown.
  s.launch_previews.history = { pending: false, entries: [{ provider: "claude", session: talked, title: "Old" }] };
  const { work, chosen, presence } = withWorkMachine(s, talking(3));
  try {
    expect((await hover("claude")).status).toBe(`claude:${talked}  →  work · Fix the parser`);
    await click("claude");
    await settle();
    expect(chosen).toEqual([["work", { pane: 3 }]]);
    // A pane there comes before a headless session here, but not before a pane here.
    s.receiveSnapshot(headlessly());
    expect((await hover("claude")).status).toContain("work · Fix the parser");
    s.receiveSnapshot(talking(3));
    expect((await hover("claude")).status).toBe(`claude:${talked}  →  Fix the parser`);
    s.receiveSnapshot(referenceable());
    presence.online = false;
    s.launch_previews.history = { pending: false, entries: [] };
    expect(await hover("claude")).toMatchObject({ status: "" });
  } finally {
    done();
    work.runtime.destroy();
  }
});

test.each([
  ["running", { state: "working" }],
  ["ended", { state: "idle", exited: true }],
])(
  "a %s headless conversation shows as its sidebar row does, with its notice over the reference",
  async (_, fields) => {
    const { s, asked, shown, hover, click, settle, done } = referring(`see claude:${talked}`, {
      snapshot: headlessly(referenceable(), fields),
    });
    try {
      expect((await hover("claude")).status).toBe(`claude:${talked}  →  Nightly check`);
      await click("claude");
      await settle();
      expect(s.headless_notice).toBe(7);
      expect(shown().status).toStartWith(`Claude session ${talked}: ${fields.state}.`);
      // Its name is back once the pointer has left and returned.
      await hover("see");
      expect((await hover("claude")).status).toBe(`claude:${talked}  →  Nightly check`);
      expect(asked.some(([op]) => op === "session.command")).toBe(false);
    } finally {
      done();
    }
  },
);

test("a headless conversation on another machine shows there", async () => {
  const { s, click, settle, done } = referring(`see claude:${talked}`);
  const { work, chosen } = withWorkMachine(s, headlessly());
  try {
    await click("claude");
    await settle();
    expect(chosen).toEqual([["work", { headless: 7 }]]);
  } finally {
    done();
    work.runtime.destroy();
  }
});

/** `referring` to conversation `talked`, closed, in the shown machine's history,
 * with what reaches the panes in `typed` and each resume sent in `resumed`. */
function closedReference(options: Parameters<typeof referring>[1] = {}, text = `see claude:${talked} here`) {
  const r = referring(text, options);
  r.s.launch_previews.history = {
    pending: false,
    entries: [{ provider: "claude", session: talked, title: "Write the changelog", cwd: "/b/docs", updated_at: 1 }],
  };
  const typed: string[] = [];
  r.s.sendInput = (_: unknown, data: Uint8Array | number[]) => typed.push(Buffer.from(data).toString());
  const resumed = () =>
    r.asked.flatMap(([op, fields]) =>
      op === "session.command" && fields.command["agent.resume"] ? [fields.command["agent.resume"]] : [],
    );
  const text_shown = () => screen.text(r.s.frame(), r.s.width, r.s.height);
  /** Clicks the reference and waits for its offer. */
  const offer = async () => {
    clock.advance(clock.double_click_ms + 1);
    await r.click("claude");
    await r.settle();
    return text_shown();
  };
  return { ...r, typed, resumed, text_shown, offer };
}
const its_resume = { workspace: 2, cwd: "/b/docs", provider: "claude", session: talked };

test("a click on a closed conversation starts nothing and offers to resume it", async () => {
  const { s, hover, rest, offer, resumed, done } = closedReference();
  try {
    expect((await hover("claude")).status).toBe(`claude:${talked}  →  Write the changelog`);
    expect(await rest("claude")).toMatch(/│  c  Copy reference +│/);
    expect(s.frame()).not.toContain("Resume");
    // The pointer already rested there, with its card open.
    const shown = await offer();
    expect(shown).toMatch(/│  c  Copy reference +│/);
    expect(shown).toMatch(/│  r  Resume +│/);
    expect(resumed()).toEqual([]);
  } finally {
    done();
  }
});

test.each([false, true])("a Ctrl+click offers at once and the offer stays (mouse-aware program: %s)", async aware => {
  const { s, click, settle, text_shown, resumed, done } = closedReference(
    {},
    `${aware ? "\x1b[?1000h\x1b[?1006h" : ""}see claude:${talked} here`,
  );
  try {
    await click("claude", 16);
    expect(text_shown()).toContain("Resume");
    await settle();
    expect(text_shown()).toContain("Resume");
    expect(s.link_tooltip.target?.offer).toBe(true);
    expect(resumed()).toEqual([]);
  } finally {
    done();
  }
});

test("a press that ends the double-click wait never lands on the offer it would open", async () => {
  const { s, click, offer, text_shown, resumed, done } = closedReference();
  try {
    await offer();
    const card = s.linkCardRect(s.linkCard());
    await s.perform({ name: "link-close" });
    clock.advance(clock.double_click_ms + 1);
    await click("claude");
    for (const end of ["M", "m"]) await mouseInput(s, `\x1b[<0;${card.x + 5};${card.y + 3}${end}`);
    await s.settle();
    expect(resumed()).toEqual([]);
    expect(text_shown()).not.toContain("Resume");
  } finally {
    done();
  }
});

test("typing, or leaving the reference, even for its card, while a click waits opens no offer", async () => {
  const { s, rest, click, mouse, settle, typed, text_shown, resumed, done } = closedReference();
  try {
    await click("claude");
    await s.input(bytes("a"));
    await settle();
    await s.input(bytes("r"));
    expect(typed).toEqual(["a", "r"]);
    clock.advance(clock.double_click_ms + 1);
    await click("claude");
    await mouse(35, "here");
    await settle();
    expect(text_shown()).not.toContain("Resume");
    expect(s.link_tooltip.target?.offer).toBeUndefined();
    clock.advance(clock.double_click_ms + 1);
    await click("claude");
    await rest("see");
    await rest("claude");
    const card = s.linkCardRect(s.linkCard());
    await mouseInput(s, `\x1b[<35;${card.x + 5};${card.y + 2}M`);
    await settle();
    expect(text_shown()).toContain("Copy reference");
    expect(text_shown()).not.toContain("Resume");
    await s.settle();
    expect(resumed()).toEqual([]);
  } finally {
    done();
  }
});

test("without a click, r on a reference's card reaches the pane and starts nothing", async () => {
  const { s, rest, typed, resumed, done } = closedReference();
  try {
    expect(await rest("claude")).toContain("Copy reference");
    await s.perform({ name: "resume-link" });
    await s.input(bytes("r"));
    expect(typed).toEqual(["r"]);
    await s.settle();
    expect(resumed()).toEqual([]);
  } finally {
    done();
  }
});

test.each(["r", "row", "arrows"])("%s accepts the offer once, in the workspace that holds its folder", async how => {
  const { s, offer, typed, resumed, text_shown, done } = closedReference();
  try {
    await offer();
    const rect = s.linkCardRect(s.linkCard());
    if (how === "r") await s.input(bytes("r"));
    else if (how === "arrows") await s.input(bytes("\x1b[A\r"));
    else for (const end of ["M", "m"]) await mouseInput(s, `\x1b[<0;${rect.x + 5};${rect.y + 3}${end}`);
    await s.settle();
    expect(resumed()).toEqual([its_resume]);
    expect(typed).toEqual([]);
    expect(text_shown()).not.toContain("Copy reference");
  } finally {
    done();
  }
});

test("Escape closes the offer without reaching the pane; another key closes it and does", async () => {
  const { s, offer, typed, text_shown, resumed, done } = closedReference();
  try {
    for (const escape of ["\x1b", "\x1b[27u"]) {
      expect(await offer()).toContain("Resume");
      await s.input(bytes(escape));
      await s.input(s.input_parser.expire(Infinity));
      expect(text_shown()).not.toContain("Resume");
      expect(typed).toEqual([]);
      expect(s.focused().id).toBe(1);
    }
    expect(await offer()).toContain("Resume");
    await s.input(bytes("x"));
    expect(typed).toEqual(["x"]);
    expect(text_shown()).not.toContain("Resume");
    expect(resumed()).toEqual([]);
  } finally {
    done();
  }
});

test("moving away, new output above it and a click elsewhere close the offer", async () => {
  const { s, term, rect, mouse, offer, text_shown, typed, resumed, done } = closedReference();
  try {
    expect(await offer()).toContain("Resume");
    // Its card is part of it.
    const card = s.linkCardRect(s.linkCard());
    await mouseInput(s, `\x1b[<35;${card.x + 4};${card.y + 2}M`);
    expect(text_shown()).toContain("Resume");
    await mouse(35, "here");
    expect(text_shown()).not.toContain("Resume");
    await mouse(35, "claude");
    clock.advance(200);
    s.frame();
    expect(text_shown()).not.toContain("Resume");

    expect(await offer()).toContain("Resume");
    await mouse(0, "here");
    expect(text_shown()).not.toContain("Resume");
    expect(s.selection).toMatchObject({ pane: 1 });
    await mouse(0, "here", true);

    expect(await offer()).toContain("Resume");
    const native = NativeTerminal.create(rect.w, rect.h);
    native.feed(`more output\r\nsee claude:${talked} here`);
    term.receive(native.surface(1));
    native.destroy();
    await s.input(bytes("r"));
    expect(typed).toEqual(["r"]);
    expect(text_shown()).not.toContain("Resume");
    expect(resumed()).toEqual([]);
  } finally {
    done();
  }
});

test.each([
  ["a pane", () => talking(3), 3, null],
  ["a headless session", () => headlessly(), 1, 7],
] as const)("a conversation %s opened after the offer shows instead of resuming", async (_, opened, pane, headless) => {
  const { s, offer, resumed, done } = closedReference();
  try {
    await offer();
    s.receiveSnapshot(opened());
    expect(s.frame()).toContain("Resume");
    await s.input(bytes("r"));
    await s.settle();
    expect(s.focused().id).toBe(pane);
    expect(s.headless_notice).toBe(headless);
    expect(resumed()).toEqual([]);
  } finally {
    done();
  }
});

test("a resume that fails says so in place of the reference's name, until the pointer leaves", async () => {
  const { s, offer, shown, hover, done } = closedReference({
    reply: async (op, fields: any) => {
      if (op === "session.command" && fields.command["agent.resume"]) throw Error("Not signed in");
      return {};
    },
  });
  try {
    await offer();
    await s.input(bytes("r"));
    await s.settle();
    expect(s.message).toContain("Not signed in");
    expect(shown().status).toContain("Not signed in");
    await hover("here");
    expect((await hover("claude")).status).toContain("Write the changelog");
  } finally {
    done();
  }
});

test("an offer that doesn't fit says so, and one that no longer fits takes no keys", async () => {
  const { s, offer, typed, text_shown, resumed, done } = closedReference();
  try {
    await offer();
    s.height = 4;
    expect(s.linkCard()).toBeNull();
    await s.input(bytes("r"));
    expect(typed).toEqual(["r"]);
    expect(await offer()).toContain("Enlarge the terminal");
    expect(s.link_tooltip.target?.offer).toBeUndefined();
    s.height = 30;
    expect(text_shown()).not.toContain("Resume");
    expect(resumed()).toEqual([]);
  } finally {
    done();
  }
});

test("while the review panel has the keyboard, only a click accepts the offer", async () => {
  const { s, offer, resumed, done } = closedReference();
  try {
    const review = spyOn(s, "reviewKeys").mockReturnValue(true);
    expect(await offer()).toMatch(/│ {5}Resume +│/);
    expect(s.linkCardKey({ codepoint: "r".charCodeAt(0), mods: {} })).toBeNull();
    expect(s.linkCardKey({ codepoint: 27, mods: {} })).toBeNull();
    const rect = s.linkCardRect(s.linkCard());
    for (const end of ["M", "m"]) await mouseInput(s, `\x1b[<0;${rect.x + 5};${rect.y + 3}${end}`);
    review.mockRestore();
    await s.settle();
    expect(resumed()).toEqual([its_resume]);
  } finally {
    done();
  }
});

/** A reference to conversation `talked`, which only machine "work" may know. */
function closedElsewhere(reply: (n: number) => unknown) {
  const r = closedReference();
  r.s.launch_previews.history = { pending: false, entries: [] };
  const snapshot = referenceable();
  let n = 0;
  const machine = withWorkMachine(r.s, snapshot, op => {
    if (op === "agent.history") return reply(++n);
    return op === "session.snapshot" ? snapshot : { result: { pane: 9 } };
  });
  /** Lets the viewer's tick look at the pointer, `ms` later, and any answer arrive. */
  const tick = async (ms = 250) => {
    clock.advance(ms);
    await r.s.expireInput();
    await Bun.sleep(0);
  };
  return { ...r, ...machine, asked: r.asked, histories: () => n, tick };
}
const known_elsewhere = {
  history: {
    pending: false,
    entries: [{ provider: "claude", session: talked, title: "Fix the build", cwd: "/elsewhere", updated_at: 1 }],
  },
};

test("another machine's history is read only when the pointer is on a conversation, and again after 30 seconds", async () => {
  const { s, hover, tick, histories, presence, work, done } = closedElsewhere(() => known_elsewhere);
  try {
    s.frame();
    await tick();
    await hover("see");
    await tick();
    expect(histories()).toBe(0);
    // Text until the machine answers.
    expect(await hover("claude")).toMatchObject({ status: "" });
    await tick();
    expect((await hover("claude")).status).toBe(`claude:${talked}  →  work · Fix the build`);
    for (let i = 0; i < 200; i++) await tick();
    expect(histories()).toBe(1);
    // A later pointing asks again, and shows the old answer meanwhile.
    await hover("see");
    await tick();
    expect((await hover("claude")).status).toContain("Fix the build");
    await tick();
    expect(histories()).toBe(2);
    await hover("see");
    await tick();
    await hover("claude");
    await tick();
    expect(histories()).toBe(2);
    // Its answers go with its connection.
    presence.online = false;
    await tick();
    expect(await hover("claude")).toMatchObject({ status: "" });
    presence.online = true;
    expect(await hover("claude")).toMatchObject({ status: "" });
    await tick();
    expect(histories()).toBe(3);
  } finally {
    done();
    work.runtime.destroy();
  }
});

test("a history still being read is asked for again a second later; one that failed waits for a later pointing", async () => {
  const { hover, tick, histories, work, done } = closedElsewhere(n => {
    if (n < 3) return { history: { pending: true, entries: known_elsewhere.history.entries } };
    throw Error("Unavailable");
  });
  try {
    await hover("claude");
    await tick();
    expect(histories()).toBe(1);
    expect(await hover("claude")).toMatchObject({ status: "" });
    await tick(500);
    expect(histories()).toBe(1);
    await tick(500);
    expect(histories()).toBe(2);
    await tick(1000);
    expect(histories()).toBe(3);
    for (let i = 0; i < 8; i++) await tick(1000);
    expect(histories()).toBe(3);
    await hover("see");
    await tick();
    await hover("claude");
    await tick();
    expect(histories()).toBe(4);
  } finally {
    done();
    work.runtime.destroy();
  }
});

test("a conversation closed on another machine resumes there, in its first workspace when none holds its folder", async () => {
  const { s, hover, tick, offer, resumed, work, chosen, asked, done } = closedElsewhere(() => known_elsewhere);
  const sent = spyOn(s, "execute");
  try {
    await hover("claude");
    await tick();
    expect(await offer()).toContain("Resume");
    await s.input(bytes("r"));
    for (let i = 0; i < 5; i++) await Bun.sleep(0);
    expect(sent.mock.calls.map(([command]: any) => command)).toEqual([
      { "agent.resume": { workspace: 1, cwd: "/elsewhere", provider: "claude", session: talked } },
    ]);
    expect(resumed()).toEqual([]);
    expect(asked.some(([op]) => op === "agent.history")).toBe(false);
    expect(chosen).toEqual([["work", { pane: 9 }]]);
  } finally {
    sent.mockRestore();
    done();
    work.runtime.destroy();
  }
});

test("a file's name peeks after the pointer rests on it, and a click opens it in a pane", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "corgi-peek-")));
  mkdirSync(join(dir, "src"));
  const file = join(dir, "src", "app.ts");
  writeFileSync(file, Array.from({ length: 80 }, (_, i) => `const v${i + 1} = ${i + 1};`).join("\n"));
  const s: any = new Controller({ request: transport(async () => ({})).request });
  const snapshot: any = folders(dir);
  snapshot.panes[0].cwd = dir;
  s.receiveSnapshot(snapshot);
  s.width = 120;
  s.height = 40;
  s.input_state.attached = true;
  setSystemTime(new Date(1000));
  const created: unknown[][] = [];
  s.create = async (...args: unknown[]) => {
    created.push(args);
    return 2;
  };
  const rect = s.layoutView().placements(s.area())[0].rect;
  const native = NativeTerminal.create(rect.w, rect.h);
  try {
    native.feed("  see src/app.ts:30 here");
    s.pane(1).terminal.receive(native.surface(1));
    const at = (dx: number, dy = 0) => [rect.x + 7 + dx, rect.y + 1 + dy];
    const mouse = (button: number, [x, y]: number[], release = false) =>
      mouseInput(s, `\x1b[<${button};${x};${y}${release ? "m" : "M"}`);
    await mouse(35, at(0));
    s.frame();
    await Promise.all(s.file_refs.checks);
    s.frame();
    await s.file_peeks.current.opened;
    // Moving along the name keeps its wait.
    clock.advance(100);
    await mouse(35, at(5));
    s.frame();
    clock.advance(49);
    expect(s.frame()).not.toContain("click to open");
    clock.advance(1);
    const shown = s.frame().replace(/\x1b\[[\d;?]*[A-Za-z]/g, "");
    expect(shown).toContain("click to open");
    expect(shown).toContain("30 const v30 = 30;");
    // The wheel scrolls the peek only while over the card; a sideways scroll
    // leaves it open, and a click opens the line under it.
    const base_card = s.fileCard().rect;
    await mouse(35, [base_card.x + 5, base_card.y + 4]);
    s.frame();
    clock.advance(filePeek.expand_duration_ms);
    s.frame();
    const card = s.fileCard().rect;
    const before = s.file_peeks.current.reader.top;
    await mouse(65, [card.x + 5, card.y + 4]);
    expect(s.file_peeks.current.reader.top).toBe(before + 3);
    await mouse(66, [card.x + 5, card.y + 4]);
    await mouse(64, [card.x + 5, card.y + 4]);
    await mouse(65, [card.x + 5, card.y + 4]);
    expect(s.file_peeks.current.reader.top).toBe(before + 3);
    expect(s.fileCard()).not.toBeNull();
    const line = s.file_peeks.current.lineAt(2, filePeek.bodyRows(card));
    await mouse(0, [card.x + 5, card.y + 5]);
    await mouse(0, [card.x + 5, card.y + 5], true);
    expect(created).toHaveLength(1);
    expect(created[0][0]).toBe("horizontal");
    expect(created[0][1]).toBe(join(dir, "src"));
    expect(created[0][2]).toMatch(new RegExp(`^exec .* __view ${file} --line ${line}$`));
    expect(s.fileCard()).toBeNull();
    // Scrolling while resting on the file name dismisses the peek rather than capturing the wheel.
    await mouse(35, at(5));
    s.frame();
    await s.file_peeks.current.opened;
    clock.advance(200);
    s.frame();
    expect(s.fileCard()).not.toBeNull();
    const top_on_name = s.file_peeks.current.reader.top;
    await mouse(65, at(5));
    expect(s.file_peeks.current.reader.top).toBe(top_on_name);
    expect(s.fileCard()).toBeNull();
    // A plain click on the name itself opens it at its line.
    clock.advance(clock.double_click_ms * 2);
    await mouse(0, at(2));
    await mouse(0, at(2), true);
    clock.advance(clock.double_click_ms);
    await s.expireInput();
    expect(created).toHaveLength(2);
    expect(created[1][2]).toMatch(/ __view .*app\.ts --line 30$/);
  } finally {
    native.destroy();
    setSystemTime();
    clock.reset();
    viewer.close(s);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("source peeking a line range centers the range for both plain paths and file:// links", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "corgi-peek-range-")));
  mkdirSync(join(dir, "src"));
  const file = join(dir, "src", "account.ts");
  writeFileSync(file, Array.from({ length: 400 }, (_, i) => `const v${i + 1} = ${i + 1};`).join("\n"));
  const s: any = new Controller({ request: transport(async () => ({})).request });
  const snapshot: any = folders(dir);
  snapshot.panes[0].cwd = dir;
  s.receiveSnapshot(snapshot);
  s.width = 120;
  s.height = 40;
  s.input_state.attached = true;
  setSystemTime(new Date(1000));
  const rect = s.layoutView().placements(s.area())[0].rect;
  const native = NativeTerminal.create(rect.w, rect.h);
  try {
    native.feed(
      `  src/account.ts:313-316\r\n  \x1b]8;;file://${file}#L313-L316\x1b\\src/account.ts:313-316\x1b]8;;\x1b\\`,
    );
    s.pane(1).terminal.receive(native.surface(1));
    const mouse = (button: number, [x, y]: number[], release = false) =>
      mouseInput(s, `\x1b[<${button};${x};${y}${release ? "m" : "M"}`);
    for (const [label, pt] of [
      // Hovering over the `-316` tail of the plain path still peeks the full range.
      ["plain", [rect.x + 24, rect.y + 1]],
      // Hovering over an OSC 8 file://...#L313-L316 link peeks the range instead of line 1.
      ["osc8", [rect.x + 8, rect.y + 2]],
    ] as const) {
      await mouse(35, [...pt]);
      s.frame();
      await Promise.all(s.file_refs.checks);
      s.frame();
      await s.file_peeks.current.opened;
      clock.advance(200);
      const shown = s.frame().replace(/\x1b\[[\d;?]*[A-Za-z]/g, "");
      expect(shown, label).toContain("account.ts:313-316");
      expect(shown, label).toContain("313 const v313 = 313;");
      expect(shown, label).toContain("316 const v316 = 316;");
      expect(shown, label).not.toContain("1 const v1 = 1;");
      // Move off the link so the next iteration opens fresh.
      await mouse(35, [rect.x + 1, rect.y + 5]);
      s.frame();
    }
  } finally {
    native.destroy();
    setSystemTime();
    clock.reset();
    viewer.close(s);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("hovering over a file peek doubles its height and moving back to the link shrinks it", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "corgi-peek-hover-")));
  mkdirSync(join(dir, "src"));
  const file = join(dir, "src", "app.ts");
  writeFileSync(file, Array.from({ length: 200 }, (_, i) => `const v${i + 1} = ${i + 1};`).join("\n"));
  const s: any = new Controller({ request: transport(async () => ({})).request });
  const snapshot: any = folders(dir);
  snapshot.panes[0].cwd = dir;
  s.receiveSnapshot(snapshot);
  s.width = 120;
  s.height = 40;
  s.input_state.attached = true;
  setSystemTime(new Date(1000));
  const created: unknown[][] = [];
  s.create = async (...args: unknown[]) => {
    created.push(args);
    return 2;
  };
  const rect = s.layoutView().placements(s.area())[0].rect;
  const native = NativeTerminal.create(rect.w, rect.h);
  try {
    native.feed("  see src/app.ts:30 here");
    s.pane(1).terminal.receive(native.surface(1));
    const link_pt = [rect.x + 8, rect.y + 1];
    const mouse = (button: number, [x, y]: number[], release = false) =>
      mouseInput(s, `\x1b[<${button};${x};${y}${release ? "m" : "M"}`);
    await mouse(35, link_pt);
    s.frame();
    await Promise.all(s.file_refs.checks);
    s.frame();
    await s.file_peeks.current.opened;
    clock.advance(200);
    const base_text = s.frame().replace(/\x1b\[[\d;?]*[A-Za-z]/g, "");
    const base = s.fileCard().rect;
    expect(base.h).toBe(filePeek.rows + 3);
    expect(base_text).toContain("30 const v30 = 30;");
    expect(base_text).not.toContain("44 const v44 = 44;");
    // Moving the pointer onto the peek card doubles its body height without moving visible lines.
    const rowOf = (line: number) => {
      const card = s.fileCard().rect,
        total = filePeek.bodyRows(card);
      for (let r = 0; r < total; r++) if (s.file_peeks.current.lineAt(r, total) === line) return card.y + 2 + r;
      return -1;
    };
    const line30_before = rowOf(30);
    await mouse(35, [base.x + 5, base.y + 3]);
    s.frame();
    expect(s.nextFrame()).toBeLessThan(Infinity);
    // Card sits immediately at its final rect while the title materializes via braille and code appends with the wave.
    expect(s.fileCard().rect.h).toBe(filePeek.expanded_rows + 3);
    clock.advance(Math.round(filePeek.expand_duration_ms * 0.25));
    const early = s.frame().replace(/\x1b\[[\d;?]*[A-Za-z]/g, "");
    expect(s.fileCard().rect.h).toBe(filePeek.expanded_rows + 3);
    expect(early).toMatch(/[\u2800-\u28ff]/);
    expect(rowOf(30)).toBe(line30_before);
    clock.advance(filePeek.expand_duration_ms);
    const expanded_text = s.frame().replace(/\x1b\[[\d;?]*[A-Za-z]/g, "");
    const expanded = s.fileCard().rect;
    expect(expanded.h).toBe(filePeek.expanded_rows + 3);
    expect(expanded_text).toContain("44 const v44 = 44;");
    expect(rowOf(30)).toBe(line30_before);
    expect(s.nextFrame()).toBe(Infinity);
    // Moving into the lower half keeps it expanded, and clicking opens that row's line.
    const low_pt = [expanded.x + 5, expanded.y + 3 + 18];
    await mouse(35, low_pt);
    s.frame();
    expect(s.fileCard().rect.h).toBe(filePeek.expanded_rows + 3);
    // Moving back onto the file link animates it back down without closing it.
    await mouse(35, link_pt);
    s.frame();
    expect(s.nextFrame()).toBeLessThan(Infinity);
    clock.advance(filePeek.expand_duration_ms);
    s.frame();
    expect(s.fileCard().rect.h).toBe(filePeek.rows + 3);
    expect(s.nextFrame()).toBe(Infinity);
    // Hovering again and clicking a row in the lower half opens the line under it.
    await mouse(35, [base.x + 5, base.y + 3]);
    s.frame();
    clock.advance(filePeek.expand_duration_ms);
    s.frame();
    await mouse(35, low_pt);
    s.frame();
    const expected_line = s.file_peeks.current.lineAt(18, filePeek.expanded_rows);
    await mouse(0, low_pt);
    await mouse(0, low_pt, true);
    expect(created).toHaveLength(1);
    expect(created[0][2]).toMatch(new RegExp(`^exec .* __view ${file} --line ${expected_line}$`));
  } finally {
    native.destroy();
    setSystemTime();
    clock.reset();
    viewer.close(s);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("clicking a range link or inside its peek carries the full range into the file viewer", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "corgi-range-open-")));
  mkdirSync(join(dir, "src"));
  const file = join(dir, "src", "account.ts");
  writeFileSync(file, Array.from({ length: 400 }, (_, i) => `const v${i + 1} = ${i + 1};`).join("\n"));
  const s: any = new Controller({ request: transport(async () => ({})).request });
  const snapshot: any = folders(dir);
  snapshot.panes[0].cwd = dir;
  s.receiveSnapshot(snapshot);
  s.width = 120;
  s.height = 40;
  s.input_state.attached = true;
  setSystemTime(new Date(1000));
  const created: unknown[][] = [];
  s.create = async (...args: unknown[]) => {
    created.push(args);
    return 2;
  };
  const rect = s.layoutView().placements(s.area())[0].rect;
  const native = NativeTerminal.create(rect.w, rect.h);
  try {
    native.feed("  src/account.ts:313-316");
    s.pane(1).terminal.receive(native.surface(1));
    const link_pt = [rect.x + 8, rect.y + 1];
    const mouse = (button: number, [x, y]: number[], release = false) =>
      mouseInput(s, `\x1b[<${button};${x};${y}${release ? "m" : "M"}`);
    await mouse(35, link_pt);
    s.frame();
    await Promise.all(s.file_refs.checks);
    s.frame();
    await s.file_peeks.current.opened;
    clock.advance(200);
    s.frame();
    // Hover over the peek and click line 315 inside the highlighted range: full range carries over.
    const base = s.fileCard().rect;
    await mouse(35, [base.x + 5, base.y + 3]);
    s.frame();
    clock.advance(filePeek.expand_duration_ms);
    s.frame();
    const expanded = s.fileCard().rect;
    const total = filePeek.bodyRows(expanded);
    let row315 = -1,
      row320 = -1;
    for (let r = 0; r < total; r++) {
      const line = s.file_peeks.current.lineAt(r, total);
      if (line === 315) row315 = r;
      if (line === 320) row320 = r;
    }
    expect(row315).toBeGreaterThanOrEqual(0);
    expect(row320).toBeGreaterThanOrEqual(0);
    const pt315 = [expanded.x + 5, expanded.y + 3 + row315];
    await mouse(0, pt315);
    await mouse(0, pt315, true);
    expect(created).toHaveLength(1);
    expect(created[0][2]).toMatch(new RegExp(`^exec .* __view ${file} --line 313 --end-line 316$`));
    // Re-open the peek and click a line outside the range (320): opens only line 320.
    clock.advance(clock.double_click_ms * 2);
    await mouse(35, link_pt);
    s.frame();
    await s.file_peeks.current.opened;
    clock.advance(200);
    s.frame();
    await mouse(35, [base.x + 5, base.y + 3]);
    s.frame();
    clock.advance(filePeek.expand_duration_ms);
    s.frame();
    const pt320 = [expanded.x + 5, expanded.y + 3 + row320];
    await mouse(0, pt320);
    await mouse(0, pt320, true);
    expect(created).toHaveLength(2);
    expect(created[1][2]).toMatch(new RegExp(`^exec .* __view ${file} --line 320$`));
    // Plain-clicking the range link itself also carries the full range.
    clock.advance(clock.double_click_ms * 2);
    await mouse(0, link_pt);
    await mouse(0, link_pt, true);
    clock.advance(clock.double_click_ms);
    await s.expireInput();
    expect(created).toHaveLength(3);
    expect(created[2][2]).toMatch(new RegExp(`^exec .* __view ${file} --line 313 --end-line 316$`));
  } finally {
    native.destroy();
    setSystemTime();
    clock.reset();
    viewer.close(s);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("opening a file updates the last-used viewer pane in the tab instead of splitting a new pane", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "corgi-reuse-viewer-")));
  mkdirSync(join(dir, "src"));
  const first_file = join(dir, "src", "first.ts");
  const second_file = join(dir, "src", "second.ts");
  writeFileSync(first_file, Array.from({ length: 100 }, (_, i) => `const a${i + 1} = ${i + 1};`).join("\n"));
  writeFileSync(second_file, Array.from({ length: 100 }, (_, i) => `const b${i + 1} = ${i + 1};`).join("\n"));
  const commands: unknown[] = [];
  // Tab 1 has pane 1 (agent) split beside two viewer panes (2 and 3); Tab 2 has pane 4 (agent).
  const snapshot: any = {
    workspaces: [
      {
        id: 1,
        name: dir,
        cwd: dir,
        model: {
          nodes: [
            { split: { axis: "horizontal", first: 1, second: 2, ratio: 500 } },
            { pane: 1 },
            { split: { axis: "vertical", first: 3, second: 4, ratio: 500 } },
            { pane: 2 },
            { pane: 3 },
            { pane: 4 },
          ],
          tabs: [
            { id: 1, root: 0, title: "" },
            { id: 2, root: 5, title: "" },
          ],
          revision: 0,
        },
      },
    ],
    panes: [
      { id: 1, cwd: dir, view: null },
      { id: 2, cwd: dir, view: { path: first_file, line: 10, end_line: null, column: null, switchable: true } },
      { id: 3, cwd: dir, view: { path: first_file, line: 20, end_line: null, column: null, switchable: true } },
      { id: 4, cwd: dir, view: null },
    ],
  };
  const s: any = new Controller({
    request: transport(async (op, fields) => {
      if (op === "session.command") commands.push((fields as any).command);
      if (op === "session.snapshot") return snapshot;
      return {};
    }).request,
  });
  s.receiveSnapshot(snapshot);
  s.width = 120;
  s.height = 40;
  s.input_state.attached = true;
  setSystemTime(new Date(1000));
  const created: unknown[][] = [];
  s.create = async (...args: unknown[]) => {
    created.push(args);
    return 99;
  };
  const rect1 = s
    .layoutView()
    .placements(s.area())
    .find((p: any) => p.id === 1).rect;
  const native = NativeTerminal.create(rect1.w, rect1.h);
  try {
    native.feed("  src/second.ts:40-44");
    s.pane(1).terminal.receive(native.surface(1));
    s.frame();
    const link_pt = [rect1.x + 6, rect1.y + 1];
    const mouse = (button: number, [x, y]: number[], release = false) =>
      mouseInput(s, `\x1b[<${button};${x};${y}${release ? "m" : "M"}`);
    await mouse(35, link_pt);
    s.frame();
    await Promise.all(s.file_refs.checks);
    s.frame();
    // Focus pane 2 so it becomes the most recently used viewer pane, then click the link in pane 1.
    s.focusPane(2);
    s.pane(2).terminal.pending.length = 0;
    s.pane(3).terminal.pending.length = 0;
    commands.length = 0;
    await mouse(0, link_pt);
    await mouse(0, link_pt, true);
    clock.advance(clock.double_click_ms);
    await s.expireInput();
    expect(created).toHaveLength(0);
    const expected = { path: second_file, line: 40, end_line: 44, column: null };
    expect(Buffer.from(s.pane(2).terminal.pending).toString("latin1")).toBe(filePane.openRequest(expected));
    expect(s.pane(3).terminal.pending).toHaveLength(0);
    expect(commands.filter((c: any) => "pane.rename" in c)).toHaveLength(0);
    expect(s.file_panes.get(2).file).toEqual(expected);
    expect(s.focused().id).toBe(2);
    // Focusing pane 3 makes pane 3 the last-used viewer pane for the next click.
    s.focusPane(3);
    s.pane(2).terminal.pending.length = 0;
    s.pane(3).terminal.pending.length = 0;
    clock.advance(clock.double_click_ms * 2);
    await mouse(0, link_pt);
    await mouse(0, link_pt, true);
    clock.advance(clock.double_click_ms);
    await s.expireInput();
    expect(created).toHaveLength(0);
    expect(Buffer.from(s.pane(3).terminal.pending).toString("latin1")).toBe(filePane.openRequest(expected));
    expect(s.pane(2).terminal.pending).toHaveLength(0);
    expect(s.focused().id).toBe(3);
    // Switching to tab 2 (which has no viewer pane) opens a new viewer pane instead of jumping tabs.
    s.focusPane(4);
    const rect4 = s
      .layoutView()
      .placements(s.area())
      .find((p: any) => p.id === 4).rect;
    const native4 = NativeTerminal.create(rect4.w, rect4.h);
    try {
      native4.feed("  src/second.ts:40-44");
      s.pane(4).terminal.receive(native4.surface(1));
      s.frame();
      const pt4 = [rect4.x + 6, rect4.y + 1];
      await mouse(35, pt4);
      s.frame();
      await Promise.all(s.file_refs.checks);
      s.frame();
      clock.advance(clock.double_click_ms * 2);
      await mouse(0, pt4);
      await mouse(0, pt4, true);
      clock.advance(clock.double_click_ms);
      await s.expireInput();
      expect(created).toHaveLength(1);
      expect(created[0][2]).toMatch(new RegExp(`^exec .* __view ${second_file} --line 40 --end-line 44$`));
    } finally {
      native4.destroy();
    }
  } finally {
    native.destroy();
    setSystemTime();
    clock.reset();
    viewer.close(s);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("older viewer panes without switchable support are not reused, and failed switches notice and restore", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "corgi-file-reuse-compat-")));
  mkdirSync(join(dir, "src"));
  const first_file = join(dir, "src/first.ts"),
    second_file = join(dir, "src/second.ts");
  writeFileSync(first_file, "const first = 1;\n");
  writeFileSync(second_file, "const second = 2;\n");
  const snapshot: any = {
    workspaces: [
      {
        id: 1,
        name: dir,
        cwd: dir,
        model: {
          nodes: [{ split: { axis: "horizontal", ratio: 500, first: 1, second: 2 } }, { pane: 1 }, { pane: 2 }],
          tabs: [{ id: 1, root: 0, title: "" }],
          revision: 0,
        },
      },
    ],
    panes: [
      { id: 1, cwd: dir, view: null },
      // Older `__view` kept through a live update omits `switchable`.
      { id: 2, cwd: dir, view: { path: first_file, line: 1, column: null } },
    ],
  };
  const s: any = new Controller({ request: transport(async () => ({})).request });
  s.receiveSnapshot(snapshot);
  s.width = 120;
  s.height = 40;
  s.input_state.attached = true;
  const created: unknown[][] = [];
  s.create = async (...args: unknown[]) => {
    created.push(args);
    return 99;
  };
  try {
    await s.openFile(second_file, 1, null, null);
    expect(created).toHaveLength(1);
    expect(s.pane(2).terminal.pending).toHaveLength(0);
    // Once a switchable viewer exists, failing to open a deleted file notices and restores the prior file.
    snapshot.panes[1].view = { path: first_file, line: 1, end_line: null, column: null, switchable: true };
    s.receiveSnapshot(snapshot);
    rmSync(second_file);
    await s.openFile(second_file, 1, null, null);
    expect(created).toHaveLength(1);
    for (let i = 0; i < 50 && !s.message; i++) await Bun.sleep(5);
    expect(s.message).toContain("Couldn't open second.ts: ENOENT");
    s.frame();
    expect(s.file_panes.get(2).file.path).toBe(first_file);
  } finally {
    viewer.close(s);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a pane that names a file shows it from this viewer, and its keys scroll here", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "corgi-file-pane-")));
  const file = join(dir, "app.ts");
  writeFileSync(file, Array.from({ length: 200 }, (_, i) => `const v${i + 1} = ${i + 1};`).join("\n"));
  const s: any = new Controller({ request: transport(async () => ({})).request });
  const snapshot: any = folders(dir);
  snapshot.panes[0].view = { path: file, line: 100, column: null };
  s.receiveSnapshot(snapshot);
  s.width = 120;
  s.height = 40;
  s.input_state.attached = true;
  s.focusPane(1);
  const rect = s.layoutView().placements(s.area())[0].rect;
  const native = NativeTerminal.create(rect.w, rect.h);
  try {
    // Its process draws nothing, and takes the mouse so the wheel comes here.
    native.feed("\x1b[?1049h\x1b[?1003h\x1b[?1006h");
    const terminal = s.pane(1).terminal,
      pending = () => Buffer.from(terminal.pending).toString("latin1");
    terminal.receive(native.surface(1));
    const shown = () => s.frame().replace(/\x1b\[[\d;?]*[A-Za-z]/g, "");
    expect(shown()).toContain("Reading…");
    // Its process hears that this viewer draws the file.
    expect(pending()).toBe(filePane.quiet_request);
    terminal.pending.length = 0;
    const hosted = s.file_panes.get(1);
    while (!hosted.view) await Bun.sleep(1);
    expect(shown()).toContain("const v100 = 100;");
    const top = hosted.view.reader.top;
    await s.input(bytes("j"));
    expect(hosted.view.reader.top).toBe(top + 1);
    await mouseInput(s, `\x1b[<65;${rect.x + 5};${rect.y + 5}M`);
    expect(hosted.view.reader.top).toBe(top + 4);
    expect(pending()).toBe("");
    // A paste is no keys.
    await s.input(bytes("\x1b[200~q\x1b[201~"));
    expect(pending()).toBe("");
    expect(hosted.view.reader.top).toBe(top + 4);
    // The editor and closing are its process's.
    await s.input(bytes("e"));
    expect(pending()).toBe(filePane.editRequest(hosted.view.lineShown(rect.h)));
    terminal.pending.length = 0;
    await s.input(bytes("q"));
    expect(pending()).toBe(filePane.quit_request);
    // While the editor has the pane, it is a terminal again.
    snapshot.panes[0].view = null;
    s.receiveSnapshot(snapshot);
    expect(shown()).not.toContain("const v");
    expect(s.file_panes.get(1)).toBeNull();
  } finally {
    native.destroy();
    viewer.close(s);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("dragging to a file pane's top or bottom edge autoscrolls across screens and copies on release anywhere", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "corgi-file-autoscroll-")));
  const file = join(dir, "many.ts");
  const lines = Array.from({ length: 150 }, (_, i) => `const line_${String(i + 1).padStart(3, "0")} = ${i + 1};`);
  writeFileSync(file, lines.join("\n"));
  const s: any = new Controller({ request: transport(async () => ({})).request });
  const snapshot: any = folders(dir);
  snapshot.panes[0].view = { path: file, line: 1, column: null };
  s.receiveSnapshot(snapshot);
  s.width = 120;
  s.height = 24;
  s.input_state.attached = true;
  s.focusPane(1);
  const rect = s.layoutView().placements(s.area())[0].rect;
  const native = NativeTerminal.create(rect.w, rect.h);
  try {
    native.feed("\x1b[?1049h\x1b[?1003h\x1b[?1006h");
    s.pane(1).terminal.receive(native.surface(1));
    s.frame();
    const hosted = s.file_panes.get(1);
    while (!hosted.view) await Bun.sleep(1);
    const frame0 = s.frame();
    const tx = hosted.view.textColumn;
    // Hovering code emits the text I-beam pointer shape; hovering scrollbar thumb emits grab.
    await mouseInput(s, `\x1b[<35;${rect.x + tx + 2 + 1};${rect.y + 3 + 1}M`);
    expect(s.frame()).toContain("\x1b]22;text\x1b\\");
    await mouseInput(s, `\x1b[<35;${rect.x + rect.w};${rect.y + 2}M`);
    expect(s.frame()).toContain("\x1b]22;grab\x1b\\");

    // Click line 3, drag to footer (bottom edge of pane): schedules 15ms autoscroll ticks.
    await mouseInput(s, `\x1b[<0;${rect.x + tx + 1};${rect.y + 3 + 1}M`);
    await mouseInput(s, `\x1b[<32;${rect.x + tx + 15};${rect.y + rect.h}M`);
    expect(hosted.autoscroll).toBe("down");
    expect(s.frameDelay()).toBe(filePane.autoscroll_ms);
    expect(s.frame()).toContain("\x1b]22;text\x1b\\");
    expect(s.nextFrame()).toBeLessThan(Infinity);

    // Advance 30 ticks (more than the whole pane height!) while pointer stays at the bottom edge.
    const body = filePane.View.body(rect.h);
    for (let i = 0; i < body + 12; i++) {
      clock.advance(filePane.autoscroll_ms);
      await s.expireInput();
    }
    expect(hosted.view.reader.top).toBe(body + 12);
    expect(frame0).toContain("line_001");

    // Releasing even outside the pane (over the sidebar at x = 1) copies the full multi-screen selection!
    await mouseInput(s, `\x1b[<0;2;${rect.y + rect.h}m`);
    expect(hosted.autoscroll).toBe("none");
    const copied = s.clipboard.split("\n");
    expect(copied.length).toBeGreaterThan(body + 8);
    expect(copied[0]).toBe(lines[2]);
    expect(copied.at(-1)).toContain(`line_${String(body + 12 + body).padStart(3, "0")}`);

    // A dropped release (unexpected hover report while dragging) cancels autoscroll cleanly.
    await mouseInput(s, `\x1b[<0;${rect.x + tx + 1};${rect.y + 5}M`);
    await mouseInput(s, `\x1b[<32;${rect.x + tx + 5};${rect.y + 1}M`);
    expect(hosted.autoscroll).toBe("up");
    await mouseInput(s, `\x1b[<35;${rect.x + tx + 5};${rect.y + 5}M`);
    expect(hosted.autoscroll).toBe("none");
    expect(hosted.dragging).toBe(false);
  } finally {
    clock.reset();
    native.destroy();
    viewer.close(s);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("on another computer, a file's name peeks through that computer's daemon and opens with its Corgi", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "corgi-peek-remote-")));
  writeFileSync(join(dir, "app.ts"), Array.from({ length: 80 }, (_, i) => `const v${i + 1} = ${i + 1};`).join("\n"));
  const asked: string[] = [];
  const s: any = new Controller({ request: transport(async () => ({})).request });
  const other = new Machine(
    {
      request: transport(async (op, fields) => {
        if (!op.startsWith("file.")) return {};
        asked.push(op);
        return fileAccess.answer(protocol.decoded(op, fields) as any);
      }).request,
    },
    "work",
    true,
  );
  s.adopt(other);
  const snapshot: any = folders(dir);
  snapshot.panes[0].cwd = dir;
  s.receiveSnapshot(folders("/a"));
  s.receiveSnapshot(snapshot, other);
  s.switchMachine(other);
  other.executable = "/opt/corgi";
  s.width = 120;
  s.height = 40;
  s.input_state.attached = true;
  setSystemTime(new Date(1000));
  const created: unknown[][] = [];
  s.create = async (...args: unknown[]) => {
    created.push(args);
    return 2;
  };
  const rect = s.layoutView().placements(s.area())[0].rect;
  const native = NativeTerminal.create(rect.w, rect.h);
  try {
    native.feed("  see app.ts:30 here");
    s.pane(1).terminal.receive(native.surface(1));
    const at = [rect.x + 7, rect.y + 1];
    const mouse = (button: number, [x, y]: number[], release = false) =>
      mouseInput(s, `\x1b[<${button};${x};${y}${release ? "m" : "M"}`);
    await mouse(35, at);
    s.frame();
    await Promise.all(s.file_refs.checks);
    s.frame();
    await s.file_peeks.current.opened;
    clock.advance(1000);
    expect(s.frame().replace(/\x1b\[[\d;?]*[A-Za-z]/g, "")).toContain("30 const v30 = 30;");
    expect(asked).toContain("file.stat");
    expect(asked).toContain("file.read");
    // A click opens it with the Corgi on that computer.
    clock.advance(clock.double_click_ms * 2);
    await mouse(0, at);
    await mouse(0, at, true);
    clock.advance(clock.double_click_ms);
    await s.expireInput();
    expect(created).toHaveLength(1);
    expect(created[0][2]).toBe(`exec /opt/corgi __view ${join(dir, "app.ts")} --line 30`);
  } finally {
    native.destroy();
    setSystemTime();
    clock.reset();
    viewer.close(s);
    other.runtime.destroy();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("on a high-latency machine, an OSC 8 file link waits past latency before Copy path and upgrades late replies to a peek", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "corgi-peek-latency-")));
  const first = join(dir, "one.ts"),
    second = join(dir, "two.ts"),
    third = join(dir, "three.ts"),
    fourth = join(dir, "four.ts"),
    fifth = join(dir, "five.ts"),
    sixth = join(dir, "six.ts"),
    bin = join(dir, "archive.bin"),
    missing = join(dir, "missing.ts");
  writeFileSync(first, "const first = 1;\n");
  writeFileSync(second, "const second = 2;\n");
  writeFileSync(third, "const third = 3;\n");
  writeFileSync(fourth, "const fourth = 4;\n");
  writeFileSync(fifth, "const fifth = 5;\n");
  writeFileSync(sixth, "const sixth = 6;\n");
  writeFileSync(bin, Buffer.from([0x00, 0x01, 0x02, 0x03]));
  const pending = new Map<string, () => void>(),
    gated = new Set<string>();
  const s: any = new Controller({ request: transport(async () => ({})).request });
  const other = new Machine(
    {
      request: transport(async (op, fields) => {
        if (op === "file.stat") {
          const path = (fields as { path: string }).path;
          if (!gated.has(path)) {
            gated.add(path);
            await new Promise<void>(resolve => pending.set(path, resolve));
          }
          return fileAccess.answer(protocol.decoded(op, fields) as any);
        }
        if (op.startsWith("file.")) return fileAccess.answer(protocol.decoded(op, fields) as any);
        return {};
      }).request,
    },
    "work",
    true,
  );
  other.latency = () => 250;
  s.adopt(other);
  const snapshot: any = folders(dir);
  snapshot.panes[0].cwd = dir;
  s.receiveSnapshot(folders("/a"));
  s.receiveSnapshot(snapshot, other);
  s.switchMachine(other);
  s.width = 120;
  s.height = 40;
  s.input_state.attached = true;
  setSystemTime(new Date(1000));
  const rect = s.layoutView().placements(s.area())[0].rect;
  const native = NativeTerminal.create(rect.w, rect.h);
  const mouse = (button: number, [x, y]: number[], release = false) =>
    mouseInput(s, `\x1b[<${button};${x};${y}${release ? "m" : "M"}`);
  const plain = () => s.frame().replace(/\x1b\[[\d;?]*[A-Za-z]/g, "");
  try {
    native.feed(
      `  \x1b]8;;file://${first}\x1b\\one.ts\x1b]8;;\x1b\\\r\n` +
        `  \x1b]8;;file://${second}\x1b\\two.ts\x1b]8;;\x1b\\\r\n` +
        `  \x1b]8;;file://${third}\x1b\\three.ts\x1b]8;;\x1b\\\r\n\r\n\r\n\r\n` +
        `  \x1b]8;;file://${fourth}\x1b\\four.ts\x1b]8;;\x1b\\\r\n\r\n\r\n\r\n` +
        `  \x1b]8;;file://${fifth}\x1b\\five.ts\x1b]8;;\x1b\\\r\n\r\n\r\n\r\n` +
        `  \x1b]8;;file://${sixth}\x1b\\six.ts\x1b]8;;\x1b\\\r\n\r\n\r\n\r\n` +
        `  \x1b]8;;file://${bin}\x1b\\archive.bin\x1b]8;;\x1b\\\r\n\r\n\r\n\r\n\r\n` +
        `  \x1b]8;;file://${missing}\x1b\\missing.ts\x1b]8;;\x1b\\`,
    );
    s.pane(1).terminal.receive(native.surface(1));
    // 1) Stat returns at 200 ms (past base 150 ms, inside latency + 150 ms): never shows Copy path, opens peek.
    await mouse(35, [rect.x + 4, rect.y + 1]);
    s.frame();
    expect(s.nextFrame()).toBe(Date.now() + 400);
    clock.advance(200);
    expect(plain()).not.toContain("Copy path");
    pending.get(first)!();
    await Promise.all(s.file_refs.checks);
    s.frame();
    await s.file_peeks.current.opened;
    clock.advance(150);
    const peeked = plain();
    expect(peeked).toContain("const first = 1;");
    expect(peeked).not.toContain("Copy path");

    // 2) Spike past latency + 150 ms shows Copy path as fallback, then upgrades immediately to peek when stat resolves.
    await mouse(35, [rect.x + 4, rect.y + 2]);
    s.frame();
    clock.advance(400);
    expect(plain()).toContain("Copy path");
    pending.get(second)!();
    await Promise.all(s.file_refs.checks);
    const immediate = plain();
    expect(immediate).toContain("two.ts");
    expect(immediate).not.toContain("Copy path");
    await s.file_peeks.current.opened;
    const upgraded = plain();
    expect(upgraded).toContain("const second = 2;");
    expect(upgraded).not.toContain("Copy path");

    // 3) Moving onto the fallback Copy path card keeps it under the pointer even when stat resolves.
    await mouse(35, [rect.x + 4, rect.y + 3]);
    s.frame();
    clock.advance(400);
    expect(plain()).toContain("Copy path");
    const card_rect = s.linkCardRect(s.linkCard());
    await mouse(35, [card_rect.x + 4, card_rect.y + 2]);
    s.frame();
    pending.get(third)!();
    await Promise.all(s.file_refs.checks);
    clock.advance(200);
    const kept = plain();
    expect(kept).toContain("Copy path");
    expect(kept).not.toContain("const third = 3;");

    // 4) Arrow-key selection on the fallback Copy path card keeps it from upgrading out from under keyboard control.
    await mouse(35, [rect.x + 4, rect.y + 7]);
    s.frame();
    clock.advance(400);
    expect(plain()).toContain("Copy path");
    await s.perform({ name: "link-next" });
    expect(s.linkCard()?.selected).toBe("copy");
    pending.get(fourth)!();
    await Promise.all(s.file_refs.checks);
    const selected = plain();
    expect(selected).toContain("Copy path");
    expect(selected).not.toContain("const fourth = 4;");

    // 5) An active mouse press dragged from the fallback card back onto the link cannot be upgraded mid-press.
    await mouse(35, [rect.x + 4, rect.y + 11]);
    s.frame();
    clock.advance(400);
    expect(plain()).toContain("Copy path");
    const press_rect = s.linkCardRect(s.linkCard());
    await mouse(0, [press_rect.x + 4, press_rect.y + 2]);
    expect(s.link_press).not.toBeNull();
    await mouse(32, [rect.x + 4, rect.y + 11]);
    pending.get(fifth)!();
    await Promise.all(s.file_refs.checks);
    const pressing = plain();
    expect(pressing).toContain("Copy path");
    expect(pressing).not.toContain("const fifth = 5;");
    await mouse(0, [rect.x + 4, rect.y + 11], true);

    // 6) A copied confirmation stays visible while `card.copied` holds.
    await mouse(35, [rect.x + 4, rect.y + 15]);
    s.frame();
    clock.advance(400);
    expect(plain()).toContain("Copy path");
    await s.perform({ name: "copy-link" });
    expect(s.linkCard()?.copied).toBe(true);
    pending.get(sixth)!();
    await Promise.all(s.file_refs.checks);
    const copied = plain();
    expect(copied).toContain("Copied");
    expect(copied).not.toContain("const sixth = 6;");

    // 7) A remote binary link waits past latency so Download appears together with Copy path.
    await mouse(35, [rect.x + 4, rect.y + 19]);
    s.frame();
    clock.advance(200);
    expect(plain()).not.toContain("Copy path");
    pending.get(bin)!();
    await Promise.all(s.file_refs.checks);
    const binary_card = plain();
    expect(binary_card).toContain("Copy path");
    expect(binary_card).toContain("Download");

    // 8) A missing file link drops back to the base 150 ms wait as soon as stat finishes.
    await mouse(35, [rect.x + 4, rect.y + 24]);
    s.frame();
    clock.advance(200);
    expect(plain()).not.toContain("Copy path");
    pending.get(missing)!();
    await Promise.all(s.file_refs.checks);
    expect(plain()).toContain("Copy path");
  } finally {
    for (const resolve of pending.values()) resolve();
    native.destroy();
    setSystemTime();
    clock.reset();
    viewer.close(s);
    other.runtime.destroy();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("reusing a remote file pane forwards the machine's latency to the optimistic hold", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "corgi-file-pane-latency-")));
  const first_file = join(dir, "first.ts"),
    second_file = join(dir, "second.ts");
  writeFileSync(first_file, "const first = 1;\n");
  writeFileSync(second_file, "const second = 2;\n");
  const s: any = new Controller({ request: transport(async () => ({})).request });
  const other = new Machine(
    {
      request: transport(async (op, fields) =>
        op.startsWith("file.") ? fileAccess.answer(protocol.decoded(op, fields) as any) : {},
      ).request,
    },
    "work",
    true,
  );
  other.latency = () => 600;
  s.adopt(other);
  const snapshot: any = {
    workspaces: [
      {
        id: 1,
        name: dir,
        cwd: dir,
        model: {
          nodes: [{ split: { axis: "horizontal", ratio: 500, first: 1, second: 2 } }, { pane: 1 }, { pane: 2 }],
          tabs: [{ id: 1, root: 0, title: "" }],
          revision: 0,
        },
      },
    ],
    panes: [
      { id: 1, cwd: dir, view: null },
      { id: 2, cwd: dir, view: { path: first_file, line: 1, end_line: null, column: null, switchable: true } },
    ],
  };
  s.receiveSnapshot(folders("/a"));
  s.receiveSnapshot(snapshot, other);
  s.switchMachine(other);
  s.width = 120;
  s.height = 40;
  s.input_state.attached = true;
  setSystemTime(new Date(1000));
  try {
    await s.openFile(second_file, 1, null, null);
    // Past the 2 s base hold, still inside 2 s + 600 ms remote latency, stale snapshot keeps the new file.
    setSystemTime(new Date(3200));
    s.receiveSnapshot(snapshot, other);
    s.frame();
    expect(s.file_panes.get(2).file.path).toBe(second_file);
    // Once past 2 s + 600 ms without confirmation, the snapshot's file takes over again.
    setSystemTime(new Date(3700));
    s.receiveSnapshot(snapshot, other);
    s.frame();
    expect(s.file_panes.get(2).file.path).toBe(first_file);
  } finally {
    setSystemTime();
    viewer.close(s);
    other.runtime.destroy();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("on another computer, an image link's card shows the picture that computer's daemon shrank and opens it here", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "corgi-thumb-remote-")));
  const path = join(dir, "shot.png");
  writeFileSync(path, await new Bun.Image(Buffer.from(png_base64, "base64")).resize(1000, 400).png().buffer());
  const asked: string[] = [];
  const s: any = new Controller({ request: transport(async () => ({})).request });
  const other = new Machine(
    {
      request: transport(async (op, fields) => {
        if (!op.startsWith("file.")) return {};
        asked.push(op);
        return fileAccess.answer(protocol.decoded(op, fields) as any);
      }).request,
    },
    "work",
    true,
  );
  s.adopt(other);
  const snapshot: any = folders(dir);
  snapshot.panes[0].cwd = dir;
  s.receiveSnapshot(folders("/a"));
  s.receiveSnapshot(snapshot, other);
  s.switchMachine(other);
  s.width = 120;
  s.height = 40;
  s.input_state.attached = true;
  s.supports_kitty_graphics = true;
  s.host.opens_desktop = true;
  s.cell_pixels = { width: 10, height: 20 };
  setSystemTime(new Date(1000));
  const rect = s.layoutView().placements(s.area())[0].rect;
  const native = NativeTerminal.create(rect.w, rect.h);
  try {
    // Its link names that computer, not this one.
    native.feed(`\x1b]8;;file://work-box${path}\x1b\\[Image #1]\x1b]8;;\x1b\\`);
    s.pane(1).terminal.receive(native.surface(1));
    await mouseInput(s, `\x1b[<35;${rect.x + 3};${rect.y + 1}M`);
    s.frame();
    await Promise.all(s.file_refs.checks);
    s.frame();
    await s.thumbnails.loading;
    setSystemTime(new Date(1200));
    const frame = s.frame();
    expect(frame).toContain("Copy path");
    expect(frame).toContain("Open image");
    expect(frame).toContain("Download");
    // The card places the picture, which the viewer sends ahead of the frame.
    const shown = s.host.images.present(),
      id = /\x1b_Ga=p,i=(\d+),/.exec(shown.draw)?.[1];
    expect(id).toBeDefined();
    expect(shown.send).toContain(`\x1b_Ga=t,t=d,f=100,i=${id},q=1,m=`);
    // Only the shrunk picture crossed: the image itself was never read.
    expect(asked).toEqual(["file.stat", "file.thumbnail"]);
    // Opening it names that computer, whose copy the viewer opens here.
    await s.perform({ name: "open-image" });
    expect(s.effects).toEqual([{ open_image: path, machine: other.id }]);
    // Downloading it queues a download from that computer.
    s.clearEffects();
    await s.input(Buffer.from("d"));
    expect(s.effects).toEqual([{ download_file: path, machine: other.id }]);
    // Clicking the remote image link directly downloads and opens it.
    s.clearEffects();
    clock.advance(clock.double_click_ms * 2);
    await mouseInput(s, `\x1b[<0;${rect.x + 3};${rect.y + 1}M`);
    await mouseInput(s, `\x1b[<0;${rect.x + 3};${rect.y + 1}m`);
    clock.advance(clock.double_click_ms);
    await s.expireInput();
    expect(s.effects).toEqual([{ open_image: path, machine: other.id }]);
    // A viewer with no desktop of its own hides Open image, but still offers Download.
    s.clearEffects();
    s.host.opens_desktop = false;
    await mouseInput(s, `\x1b[<35;${rect.x + 20};${rect.y + 5}M`);
    setSystemTime(new Date(1400));
    await mouseInput(s, `\x1b[<35;${rect.x + 3};${rect.y + 1}M`);
    s.frame();
    setSystemTime(new Date(1600));
    const headless = s.frame();
    expect(headless).toContain("Copy path");
    expect(headless).not.toContain("Open image");
    expect(headless).toContain("Download");
    await s.perform({ name: "open-image" });
    expect(s.effects).toEqual([]);
    await s.input(Buffer.from("d"));
    expect(s.effects).toEqual([{ download_file: path, machine: other.id }]);
  } finally {
    native.destroy();
    setSystemTime();
    clock.reset();
    viewer.close(s);
    other.runtime.destroy();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("on another computer, a binary file's card offers Copy path, Open, Download and clicking downloads and opens it", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "corgi-binary-remote-")));
  const path = join(dir, "report.pdf");
  writeFileSync(path, Buffer.from("%PDF-1.7\n\x00binary-data"));
  const asked: string[] = [];
  const s: any = new Controller({ request: transport(async () => ({})).request });
  const other = new Machine(
    {
      request: transport(async (op, fields) => {
        if (!op.startsWith("file.")) return {};
        asked.push(op);
        return fileAccess.answer(protocol.decoded(op, fields) as any);
      }).request,
    },
    "work",
    true,
  );
  s.adopt(other);
  const snapshot: any = folders(dir);
  snapshot.panes[0].cwd = dir;
  s.receiveSnapshot(folders("/a"));
  s.receiveSnapshot(snapshot, other);
  s.switchMachine(other);
  s.width = 120;
  s.height = 40;
  s.input_state.attached = true;
  s.host.opens_desktop = true;
  setSystemTime(new Date(1000));
  const created: unknown[][] = [];
  s.create = async (...args: unknown[]) => {
    created.push(args);
    return 2;
  };
  const rect = s.layoutView().placements(s.area())[0].rect;
  const native = NativeTerminal.create(rect.w, rect.h);
  const mouse = (button: number, [x, y]: number[], release = false) =>
    mouseInput(s, `\x1b[<${button};${x};${y}${release ? "m" : "M"}`);
  try {
    native.feed("  see report.pdf here");
    s.pane(1).terminal.receive(native.surface(1));
    const at = [rect.x + 7, rect.y + 1];
    await mouse(35, at);
    s.frame();
    await Promise.all(s.file_refs.checks);
    s.frame();
    // It uses the link card rather than opening a file peek.
    expect(s.file_peeks.current).toBeNull();
    expect(asked).toEqual(["file.stat"]);
    setSystemTime(new Date(1200));
    const frame = s.frame();
    expect(frame).toContain("Copy path");
    expect(frame).toContain("Open");
    expect(frame).not.toContain("Open image");
    expect(frame).toContain("Download");

    // Keyboard shortcuts on the card: c copies, o opens, d downloads.
    await s.input(Buffer.from("c"));
    expect(s.clipboard).toBe("report.pdf");
    s.clearEffects();
    await s.input(Buffer.from("o"));
    expect(s.effects).toEqual([{ open_file: path, machine: other.id }]);
    s.clearEffects();
    await s.input(Buffer.from("d"));
    expect(s.effects).toEqual([{ download_file: path, machine: other.id }]);

    // Arrow navigation reaches Download and Enter runs it.
    s.clearEffects();
    await s.input(Buffer.from("\x1b[A"));
    await s.input(Buffer.from("\r"));
    expect(s.effects).toEqual([{ download_file: path, machine: other.id }]);
    s.clearEffects();
    await s.input(Buffer.from("\x1b[A"));
    await s.input(Buffer.from("\r"));
    expect(s.effects).toEqual([{ open_file: path, machine: other.id }]);

    // Clicking Open and Download buttons on the card (SGR mouse coordinates are 1-based).
    const card = s.linkCard();
    const card_rect = s.linkCardRect(card);
    s.clearEffects();
    await mouse(0, [card_rect.x + 4, card_rect.y + 3]);
    await mouse(0, [card_rect.x + 4, card_rect.y + 3], true);
    expect(s.effects).toEqual([{ open_file: path, machine: other.id }]);
    s.clearEffects();
    await mouse(0, [card_rect.x + 4, card_rect.y + 4]);
    await mouse(0, [card_rect.x + 4, card_rect.y + 4], true);
    expect(s.effects).toEqual([{ download_file: path, machine: other.id }]);

    // Clicking the binary file link directly downloads and opens it rather than spawning __view.
    s.clearEffects();
    clock.advance(clock.double_click_ms * 2);
    await mouse(0, at);
    await mouse(0, at, true);
    clock.advance(clock.double_click_ms);
    await s.expireInput();
    expect(created).toHaveLength(0);
    expect(s.effects).toEqual([{ open_file: path, machine: other.id }]);

    // Without a desktop, Open is hidden and direct click does nothing, while Download still works.
    s.clearEffects();
    s.host.opens_desktop = false;
    await mouse(35, [rect.x + 20, rect.y + 5]);
    setSystemTime(new Date(2000));
    await mouse(35, at);
    s.frame();
    setSystemTime(new Date(2200));
    const headless = s.frame();
    expect(headless).toContain("Copy path");
    expect(headless).not.toContain("Open");
    expect(headless).toContain("Download");
    await s.input(Buffer.from("d"));
    expect(s.effects).toEqual([{ download_file: path, machine: other.id }]);
    s.clearEffects();
    clock.advance(clock.double_click_ms * 2);
    await mouse(0, at);
    await mouse(0, at, true);
    clock.advance(clock.double_click_ms);
    await s.expireInput();
    expect(created).toHaveLength(0);
    expect(s.effects).toEqual([]);
  } finally {
    native.destroy();
    setSystemTime();
    clock.reset();
    viewer.close(s);
    other.runtime.destroy();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a second press on a pane link cancels its open; another press or a Ctrl+click opens it at once, and only once", async () => {
  const { s, url, mouse, click, opened, done } = linking();
  try {
    // The second press of a double-click.
    await click();
    clock.advance(100);
    await mouse(0);
    expect(await opened()).toEqual([]);
    await mouse(0, 0, true);
    clock.advance(clock.double_click_ms);
    expect(await opened()).toEqual([]);
    // A press on another cell of the pane opens it before it lands.
    clock.advance(clock.double_click_ms);
    await click();
    clock.advance(50);
    await mouse(0, 20);
    expect(s.effects).toEqual([{ open_url: url }]);
    s.clearEffects();
    await mouse(0, 20, true);
    clock.advance(clock.double_click_ms);
    expect(await opened()).toEqual([]);
    // A wheel step isn't a press.
    clock.advance(clock.double_click_ms);
    await click();
    clock.advance(50);
    await mouse(64);
    clock.advance(clock.double_click_ms);
    expect(await opened()).toEqual([url]);
    // One cell over, which starts a new click rather than a double-click.
    clock.advance(clock.double_click_ms);
    await click();
    clock.advance(100);
    await click(0, 1);
    expect(s.effects).toEqual([]);
    clock.advance(clock.double_click_ms);
    expect(await opened()).toEqual([url]);
    // A Ctrl+click opens at once, and only then.
    clock.advance(clock.double_click_ms);
    await click(16);
    expect(s.effects).toEqual([{ open_url: url }]);
    expect(s.pending_open).toBeNull();
    s.clearEffects();
    clock.advance(clock.double_click_ms);
    expect(await opened()).toEqual([]);
    // After a plain click too.
    clock.advance(clock.double_click_ms);
    await click();
    clock.advance(50);
    await mouse(16);
    expect(s.effects).toEqual([]);
    await mouse(16, 0, true);
    expect(s.effects).toEqual([{ open_url: url }]);
    s.clearEffects();
    clock.advance(clock.double_click_ms);
    expect(await opened()).toEqual([]);
    // Nor once its pane lost focus before the press.
    clock.advance(clock.double_click_ms);
    await click();
    s.focusPane(2);
    await click(0, 20);
    clock.advance(clock.double_click_ms);
    expect(await opened()).toEqual([]);
  } finally {
    done();
  }
});

test("a double-click the daemon can't pick leaves nothing selected, copied or opened", async () => {
  const { s, term, click, opened, done } = linking();
  try {
    const message = s.message;
    // On the link and on a word.
    for (const dx of [0, 7]) {
      clock.advance(clock.double_click_ms + 1);
      await click(0, dx);
      await click(0, dx);
      expect(s.click_series?.count).toBe(2);
      expect(s.gesture).toBeNull();
      expect(s.effects).toEqual([]);
      expect(s.copy_feedback_until).toBe(0);
      expect(s.clipboard).not.toBe("hello");
      expect(term.selection).toBeNull();
      expect(term.holding_selection).toBe(false);
      expect(s.picked).toBeNull();
      expect(s.message).toBe(message);
      clock.advance(clock.double_click_ms);
      expect(await opened()).toEqual([]);
    }
  } finally {
    done();
  }
});
test("Esc calls off a retry still waiting, and goes to the agent once the retry is under way", async () => {
  const calls: [string, unknown][] = [],
    snapshot: any = pair();
  snapshot.panes[0].agent = { ...snapshot.panes[0].agent, provider: "codex", state: "working", retry_at: 60_000 };
  const s: any = new Controller({
    request: transport(async (op, fields) => {
      calls.push([op, fields]);
      return {};
    }).request,
  });
  s.receiveSnapshot(snapshot);
  s.input_state.attached = true;
  const sent: string[] = [];
  s.sendInput = (_: unknown, data: Uint8Array | number[]) => sent.push(Buffer.from(data).toString());
  try {
    s.focusPane(1);
    setSystemTime(new Date(45_000));
    await s.input(bytes("\x1b[27u"));
    expect(calls).toEqual([["retry.cancel", { pane: 1 }]]);
    expect(sent).toEqual([]);
    setSystemTime(new Date(61_000));
    await s.input(bytes("\x1b[27u"));
    expect(calls).toHaveLength(1);
    expect(sent).toEqual(["\x1b"]);
  } finally {
    setSystemTime();
    viewer.close(s);
  }
});

test("the prompt's catalogs are read ahead of it, once, only where the launcher lists an agent or the user picked one", async () => {
  const s = controller(),
    read: string[] = [];
  s.model_cache = new agentModels.Cache(
    () => {},
    async (provider, account) => {
      read.push(`${provider}:${account}`);
      return [];
    },
  );
  s.receiveSnapshot(folders("/a"));
  Object.assign(s.launch_previews, {
    received: true,
    preview: agentLauncher.preview({
      installed: { claude: true, codex: true, pi: true, opencode2: false, omp: true },
      options: { claude: { signed_in: true }, codex: { signed_in: true }, pi: { signed_in: true }, omp: {} },
    }),
  });
  s.runtime.agent_hidden.pi = true;
  s.runtime.agent_hidden.omp = true;
  s.prefs.prompt_model = { provider: "omp", account: "", model: "sonnet", name: "Sonnet", effort: null };
  try {
    s.pollPrompt();
    await Bun.sleep(1);
    expect(read.sort()).toEqual(["claude:", "codex:", "omp:"]);
    // Neither time nor finding agents on opening Manage reads them again;
    // the Find agents button does.
    const again = async () => {
      s.prompt_warmed_at = 0;
      s.pollPrompt();
      await Bun.sleep(1);
    };
    await again();
    expect(read.length).toBe(3);
    s.connection = { request: async () => ({ ok: true }) };
    s.findAgents();
    await s.finding_agents;
    await again();
    expect(read.length).toBe(3);
    s.finding_agents_until = 0;
    s.findAgents(true);
    await s.finding_agents;
    await again();
    expect(read.length).toBe(6);
    // Pressed while the automatic search runs, it reads them once that ends.
    s.finding_agents_until = 0;
    s.findAgents();
    s.findAgents(true);
    await s.finding_agents;
    await again();
    expect(read.length).toBe(9);
  } finally {
    viewer.close(s);
  }
});
test("the prompt offers an agent hidden in Manage agents that the user runs, and every one when it would offer none", async () => {
  const s = controller(),
    read: string[] = [];
  s.model_cache = new agentModels.Cache(
    () => {},
    async (provider, account) => {
      read.push(`${provider}:${account}`);
      return [];
    },
  );
  s.receiveSnapshot(folders("/a"));
  Object.assign(s.launch_previews, {
    received: true,
    preview: agentLauncher.preview({
      installed: { claude: true, codex: true, pi: true, opencode2: false, omp: false },
      options: { claude: { signed_in: true }, codex: { signed_in: true }, pi: { signed_in: false } },
    }),
  });
  for (const p of Provider.all) s.runtime.agent_hidden[p] = true;
  try {
    // Nothing listed or run: every signed-in agent.
    s.pollPrompt();
    await Bun.sleep(1);
    expect(read.sort()).toEqual(["claude:", "codex:"]);
    // Claude runs from a saved command in a pane: only it.
    const places = () => (s as any).promptPlaces().map((p: { provider: string }) => p.provider);
    s.runtime.panes[0].agent.provider = "claude";
    expect(places()).toEqual(["claude"]);
    // Launched once long ago isn't running it; a saved command that starts it is.
    s.runtime.panes[0].agent.provider = null;
    s.runtime.inference.launches.claude = 5;
    const saved = s.runtime.agent_commands[0];
    saved.command = "codex";
    Object.assign(saved.semantics, { provider: "codex", default_account: true });
    expect(places()).toEqual(["codex"]);
  } finally {
    viewer.close(s);
  }
});

test("the field closes when its item goes, scrolls away or is covered, and follows a reorder", async () => {
  const { s, twice } = renaming();
  try {
    setSystemTime(new Date(1000));
    await twice({ agent: 2 });
    // The same rows in another order keep the field on its item.
    const reordered = pair();
    reordered.panes.reverse();
    s.receiveSnapshot(reordered);
    expect(s.inline_rename?.target).toBe(viewerRef.pane(s.machine.id, 2));
    // The pane goes.
    const without = pair();
    without.workspaces[0].model = { nodes: [{ pane: 1 }], tabs: [{ id: 1, root: 0, title: "" }], revision: 1 };
    without.panes = without.panes.filter(p => p.id !== 2);
    s.receiveSnapshot(without);
    expect(s.inline_rename).toBeNull();
    s.receiveSnapshot(pair());
    // The workspace goes.
    expect(s.beginInlineRename(s.workspaceRef(2))).toBe(true);
    const one = pair();
    one.workspaces.pop();
    one.panes.pop();
    s.receiveSnapshot(one);
    expect(s.inline_rename).toBeNull();
    s.receiveSnapshot(pair());
    // The sidebar hides, or a menu opens over it.
    await twice({ agent: 1 });
    s.sidebar_open = false;
    s.frame();
    expect(s.inline_rename).toBeNull();
    s.sidebar_open = true;
    await twice({ agent: 1 });
    s.openLauncher(true);
    s.frame();
    expect(s.inline_rename).toBeNull();
    s.closeMenu();
    await twice({ agent: 1 });
    s.beginRename();
    s.frame();
    expect(s.inline_rename).toBeNull();
  } finally {
    setSystemTime();
    viewer.close(s);
  }
});

test("the prompt offers the other workspaces with what they hold, and an attached one tells its overview", async () => {
  const s = controller();
  s.receiveSnapshot(folders("/a", "/api"));
  try {
    const mentions = s.promptContext().mentions,
      api = { id: 2, name: "/api" };
    expect(mentions.slice(-3)).toEqual([
      { kind: "workspace", id: 2, name: "/api", cwd: "/api" },
      { kind: "agent", pane: 2, name: "shell", provider: null, activity: "/api", workspace: api },
      { kind: "diff", cwd: "/api", workspace: api },
    ]);
    expect(await s.resolveMention(mentions.at(-3))).toBe(
      ["Workspace /api (id 2), in /api.", "Other panes:", "- shell (pane 2) in /api"].join("\n"),
    );
  } finally {
    viewer.close(s);
  }
});

test("the prompt offers the workspace's panes, the selection and the diff, and reads what they hold", async () => {
  const commands: unknown[] = [];
  const s: any = new Controller({
    request: transport(async (op, fields: any) => {
      if (op !== "session.command") throw Error("UnexpectedRequest");
      commands.push(fields.command);
      return { ok: true, result: { pane: 1, tab: 1, workspace: 1, text: "$ bun test\n1 fail\x1b[2J\tdone\n" } };
    }).request,
  });
  s.receiveSnapshot(folders("/a"));
  const selection = spyOn(s.pane(1).terminal, "selectedText").mockReturnValue("the \x1b]52;c;eA==\x07words");
  const run = spyOn(subprocess, "run").mockImplementation(async (argv: string[]) => {
    const out = (text: string, code = 0) => new subprocess.Output({ exited: code }, Buffer.from(text), Buffer.alloc(0));
    if (argv.includes("rev-parse")) return out("abc\n");
    return out(argv.includes("--stat") ? " a.ts | 1 +\n" : "diff --git a/a.ts b/a.ts\n+x\n");
  });
  try {
    const context = s.promptContext();
    expect(context.mentions).toEqual([
      { kind: "agent", pane: 1, name: "shell", provider: null, activity: "/a" },
      { kind: "selection", pane: 1, name: "shell" },
      { kind: "diff", cwd: "/a" },
    ]);
    expect(await s.resolveMention(context.mentions[0])).toBe("$ bun test\n1 fail  done");
    expect(commands).toEqual([{ "pane.read": { target: 1, lines: 80n, view: "history" } }]);
    expect(await s.resolveMention(context.mentions[1])).toBe("the words");
    expect(await s.resolveMention(context.mentions[2])).toBe(" a.ts | 1 +\n\ndiff --git a/a.ts b/a.ts\n+x\n");
    expect(run.mock.calls.map(c => c[0].slice(0, 3))).toEqual([
      ["git", "-C", "/a"],
      ["git", "-C", "/a"],
      ["git", "-C", "/a"],
    ]);
    expect(run.mock.calls.slice(1).map(c => c[0].slice(5))).toEqual([
      ["diff", "--stat", "HEAD"],
      ["diff", "HEAD"],
    ]);
    // A clean checkout says so; no selection, no selection offered.
    run.mockImplementation(
      async (argv: string[]) =>
        new subprocess.Output({ exited: 0 }, Buffer.from(argv.includes("rev-parse") ? "abc\n" : ""), Buffer.alloc(0)),
    );
    expect(await s.resolveMention({ kind: "diff", cwd: "/a" })).toBe("No uncommitted changes.");
    selection.mockReturnValue("");
    expect(s.promptContext().mentions.map((m: any) => m.kind)).toEqual(["agent", "diff"]);
  } finally {
    run.mockRestore();
    selection.mockRestore();
    viewer.close(s);
  }
});

test("Ctrl+Shift+K opens and closes the prompt; plain Ctrl+K goes to the pane", async () => {
  const s = controller();
  s.receiveSnapshot(folders("/a"));
  s.input_state.attached = true;
  const sent = spyOn(s, "sendInput").mockImplementation(() => {});
  try {
    await s.input(bytes("\x1b[107;6u"));
    expect(s.prompt.open).toBe(true);
    await s.input(bytes("\x1b[107;6u"));
    expect(s.prompt.open).toBe(false);
    await s.input(bytes("\x0b"));
    expect(s.prompt.open).toBe(false);
    expect(sent.mock.calls.map(c => c[1])).toEqual([[11]]);
  } finally {
    viewer.close(s);
  }
});

test("a viewer that starts leaves alone a prompt session a Corgi pane holds", () => {
  const s = controller();
  s.receiveSnapshot({
    ...folders("/a"),
    headless_sessions: [
      { id: 7, workspace: 1, provider: "claude", corgi: true, session: "held", pane: 1, state: "idle" },
    ],
  });
  try {
    expect(s.runtime.corgi_sessions.map((h: any) => [h.session, h.pane])).toEqual([["held", 1]]);
    expect(s.prompt.conversation.session).toBe("");
    // Its row shows focused while its pane is.
    const row = s.agentEntries().find((e: any) => e.target === viewerRef.headless(s.machine.id, 7));
    expect([row?.name, row?.focused]).toEqual(["Corgi", true]);
  } finally {
    viewer.close(s);
  }
});

test("a reloaded viewer goes on with its own prompt session; another viewer's stays theirs", async () => {
  const sessions = [
    { id: 7, workspace: 1, provider: "claude", corgi: true, session: "mine", pane: null, state: "idle" },
    { id: 8, workspace: 1, provider: "claude", corgi: true, session: "theirs", pane: null, state: "idle" },
  ];
  const viewers = (count: number) =>
    controller(async op => {
      if (op === "viewer.list") return { viewers: Array.from({ length: count }, (_, i) => ({ id: i + 1 })) };
      throw Error("UnexpectedRequest");
    });
  const reloaded = viewers(2),
    second = viewers(2),
    only = viewers(1);
  try {
    // The reload exec'd it in place; its environment names its session.
    using _session = scopedEnv({ CORGI_PROMPT_SESSION: "claude:mine" });
    reloaded.receiveSnapshot({ ...folders("/a"), headless_sessions: sessions });
    await Bun.sleep(1);
    expect(reloaded.prompt.conversation.session).toBe("mine");
    // A second viewer takes neither while another viewer is on.
    delete process.env.CORGI_PROMPT_SESSION;
    second.receiveSnapshot({ ...folders("/a"), headless_sessions: sessions });
    await Bun.sleep(1);
    expect(second.prompt.conversation.session).toBe("");
    // The only viewer picks up the newest one left behind.
    only.receiveSnapshot({ ...folders("/a"), headless_sessions: sessions });
    await Bun.sleep(1);
    expect(only.prompt.conversation.session).toBe("theirs");
  } finally {
    for (const s of [reloaded, second, only]) viewer.close(s);
  }
});

/** Thirty agent tabs, numbered 10 through 39. */
function agentTabs() {
  const snapshot = pair();
  const ids = Array.from({ length: 30 }, (_, i) => i + 10);
  snapshot.workspaces[0].model = {
    nodes: ids.map(id => ({ pane: id })),
    tabs: ids.map((id, i) => ({ id, root: i, title: "" })),
    revision: 0,
  };
  snapshot.panes = ids.map(id => ({
    id,
    workspace: 1,
    tab: id,
    cols: 40,
    rows: 24,
    agent: {
      provider: "claude",
      name: `agent ${id}`,
      state: "idle",
      attention: "none",
      observation: { completed: 0, read: 0 },
    },
  }));
  return snapshot;
}

test("tab and agent navigation only scroll for offscreen agents", async () => {
  const { s } = recording(agentTabs());
  s.width = 100;
  s.height = 24;
  s.prefs.sidebar_position = "left";
  s.prefs.sidebar_sorts = { dual_workspace: "manual" };
  const view = (): sidebar.View => s.sidebarView(s.sidebarEntries());
  const nameRow = (id: number) => view().fieldRect(viewerRef.pane(s.machine.id, id), s.workspaceRows())?.y;
  try {
    expect(nameRow(25)).toBeUndefined();
    await s.perform({ name: "tab", value: 16 });
    expect(nameRow(25)).toBe(17);
    const centered = view().offset;
    await s.perform({ name: "next-agent" });
    expect(s.focused().id).toBe(26);
    expect(view().offset).toBe(centered);
    await s.perform({ name: "tab", value: 14 });
    expect(s.focused().id).toBe(23);
    expect(view().offset).toBe(centered);
    await s.input(bytes("\x1b[<65;5;18M".repeat(7)));
    s.frame();
    expect(nameRow(23)).toBeUndefined();
    const offset = view().offset;
    await s.input(bytes("\x1b[<0;6;14M\x1b[<0;6;14m"));
    expect(s.focused().id).toBe(30);
    expect(view().offset).toBe(offset);
    await s.perform({ name: "tab", value: 30 });
    expect(view().offset).toBe(view().maxOffset());
    expect(nameRow(39)).toBe(21);
    await s.perform({ name: "tab", value: 1 });
    expect(view().offset).toBe(0);
  } finally {
    viewer.close(s);
  }
});

test("switching to a Corgi tab reveals the live conversation held by its pane", async () => {
  const snapshot = agentTabs();
  const chat = { id: 7, workspace: 1, provider: "claude", corgi: true, session: "chat", pane: 25 };
  const { s } = recording({
    ...snapshot,
    panes: snapshot.panes.map(p => (p.id === chat.pane ? { ...p, agent: undefined } : p)),
    headless_sessions: [{ ...chat, id: 6, session: "old", exited: true }, chat],
  });
  s.width = 100;
  s.height = 17;
  s.prefs.sidebar_position = "left";
  s.prefs.sidebar_render = "unified_workspace";
  s.current().agent_order = snapshot.panes.map(p => (p.id === chat.pane ? { headless: chat.id } : { pane: p.id }));
  s.machine.folded_groups.push(1);
  try {
    await s.perform({ name: "tab", value: 16 });
    expect(s.focused().id).toBe(chat.pane);
    expect(s.machine.folded_groups).toEqual([]);
    expect(screen.lines(s.frame(), s.width, s.height)[10]).toContain("Corgi");
  } finally {
    viewer.close(s);
  }
});

test("search opens a folded workspace and centers its agent below the sticky heading", () => {
  const { s } = recording(agentTabs());
  s.width = 100;
  s.height = 17;
  s.prefs.sidebar_position = "left";
  s.prefs.sidebar_render = "unified_workspace";
  s.machine.folded_groups.push(1, 2);
  try {
    s.openAgentPicker();
    s.agent_picker.query = Dialog.init({ pane: 0 }, "agent 25");
    s.acceptAgentPicker();
    expect(s.machine.folded_groups).toEqual([2]);
    const lines = screen.lines(s.frame(), s.width, s.height);
    expect(lines[4]).toContain("/a");
    expect(lines[10]).toContain("agent 25");
  } finally {
    viewer.close(s);
  }
});

test("a delayed launch and both arrow badges center in the agent's own column", async () => {
  const snapshot = agentTabs();
  snapshot.panes[9].agent.state = "working";
  snapshot.panes[23].agent.attention = "finished";
  const { s } = recording(snapshot);
  s.width = 160;
  s.height = 48;
  s.prefs.sidebar_position = "top";
  s.prefs.sidebar_height = 14;
  s.prefs.sidebar_sorts = { dual_workspace: "manual" };
  const view = (): sidebar.View => s.sidebarView(s.sidebarEntries());
  const row = (id: number) => view().fieldRect(viewerRef.pane(s.machine.id, id), s.workspaceRows())?.y;
  const click = async (side: "above" | "below") => {
    const list = view(),
      badge = list.agentColumnView(1).badge(side)!;
    const x = list.agentsX() + sidebar.lists_x + list.agents().lists().columnSplit() + badge.x + 1;
    await s.input(bytes(`\x1b[<0;${x};${badge.y + 1}M\x1b[<0;${x};${badge.y + 1}m`));
  };
  try {
    s.runtime.pane(25).agent.provider = null;
    s.showLaunched(25);
    s.frame();
    expect(view().columns?.right_offset).toBe(0);
    s.receiveSnapshot(snapshot);
    s.frame();
    expect(row(25)).toBe(7);
    await click("below");
    expect(row(33)).toBe(7);
    await click("above");
    expect(row(19)).toBe(7);
    expect(view().offset).toBe(0);
    expect(s.focused().id).toBe(25);
  } finally {
    viewer.close(s);
  }
});

test("arrow badges count offscreen folded workspaces and unfold them to center the relevant agent", async () => {
  const workspaces = Array.from({ length: 6 }, (_, i) => {
    const ids = Array.from({ length: 6 }, (_, t) => (i + 1) * 10 + t + 1);
    return {
      id: i + 1,
      cwd: `/ws${i + 1}`,
      name: `ws${i + 1}`,
      model: {
        nodes: ids.map(id => ({ pane: id })),
        tabs: ids.map((id, t) => ({ id, root: t, title: `w${i + 1}a${t + 1}` })),
        revision: 0,
      },
    };
  });
  const panes = workspaces.flatMap((ws, i) =>
    Array.from({ length: 6 }, (_, t) => ({
      id: (i + 1) * 10 + t + 1,
      workspace: ws.id,
      tab: (i + 1) * 10 + t + 1,
      cwd: ws.cwd,
      title: `w${i + 1}a${t + 1}`,
      label: `w${i + 1}a${t + 1}`,
      cols: 80,
      rows: 24,
      agent: {
        provider: "claude",
        name: `w${i + 1}a${t + 1}`,
        state: (i === 0 && t === 1) || (i === 5 && t === 3) ? "working" : "idle",
        attention: i === 0 && t === 4 ? "finished" : i === 5 && t === 4 ? "needs_input" : "none",
        activity: "",
        session: `s-${i + 1}-${t + 1}`,
        observation: { completed: 0, read: 0 },
      },
    })),
  );
  const { s } = recording({ workspaces, panes });
  s.width = 100;
  s.height = 14;
  s.prefs.sidebar_position = "left";
  s.prefs.sidebar_render = "unified_workspace";
  s.prefs.sidebar_sorts = { unified_workspace: "manual" };
  s.switchWorkspace(3);
  // Fold ws1 (above: 1 working, 1 unread), ws2 (above: idle only), ws5 (below: idle only), ws6 (below: 1 working, 1 attention).
  s.machine.folded_groups.push(1, 2, 5, 6);
  const view = (): sidebar.View => s.sidebarView(s.sidebarEntries());
  const row = (id: number) => view().fieldRect(viewerRef.pane(s.machine.id, id), s.workspaceRows())?.y;
  const click = async (side: "above" | "below") => {
    const badge = view().lists().badge(side)!;
    await s.input(
      bytes(
        `\x1b[<0;${badge.x + sidebar.lists_x + 1};${badge.y + 1}M\x1b[<0;${badge.x + sidebar.lists_x + 1};${badge.y + 1}m`,
      ),
    );
  };
  try {
    // Scroll into ws3 so ws1/ws2 are above and ws5/ws6 are below.
    s.all_offset = 4;
    expect(s.focused().id).toBe(31);
    expect(view().lists().badge("above")).toMatchObject({ working: 1, attention: 0, unread: 1 });
    expect(view().lists().badge("below")).toMatchObject({ working: 1, attention: 1, unread: 0 });
    // Clicking ↓ unfolds ws6 (leaving idle ws5 folded) and centers its relevant agents without changing focus.
    await click("below");
    expect(s.machine.folded_groups).toEqual([1, 2, 5]);
    expect(row(64)).toBeDefined();
    expect(row(65)).toBeDefined();
    expect(view().lists().badge("below")).toBeNull();
    expect(s.focused().id).toBe(31);
    // Clicking ↑ unfolds ws1 (leaving idle ws2 folded) and centers its relevant agents.
    await click("above");
    expect([...s.machine.folded_groups].sort()).toEqual([2, 5]);
    expect(row(12)).toBeDefined();
    expect(row(15)).toBeDefined();
    expect(view().lists().badge("above")).toBeNull();
    expect(s.focused().id).toBe(31);
    // Works the same in Dual View → All agents.
    s.prefs.sidebar_render = "dual_all";
    s.prefs.sidebar_sorts = { dual_all: "manual" };
    s.machine.folded_groups = [1, 2, 5, 6];
    s.all_offset = 4;
    expect(view().lists().badge("below")).toMatchObject({ working: 1, attention: 1, unread: 0 });
    await click("below");
    expect([...s.machine.folded_groups].sort()).toEqual([1, 2, 5]);
    expect(row(64)).toBeDefined();
    expect(s.focused().id).toBe(31);
  } finally {
    viewer.close(s);
  }
});

test("unfolding a large folded workspace via ↑ or ↓ centers its nearest active agent", async () => {
  const mkWs = (id: number, count: number) => {
    const ids = Array.from({ length: count }, (_, t) => id * 100 + t + 1);
    return {
      ws: {
        id,
        cwd: `/ws${id}`,
        name: `ws${id}`,
        model: {
          nodes: ids.map(pane => ({ pane })),
          tabs: ids.map((pane, t) => ({ id: pane, root: t, title: `w${id}a${t + 1}` })),
          revision: 0,
        },
      },
      ids,
    };
  };
  const w1 = mkWs(1, 20),
    w2 = mkWs(2, 10),
    w3 = mkWs(3, 20);
  const panes = [w1, w2, w3].flatMap(({ ws, ids }) =>
    ids.map((id, t) => ({
      id,
      workspace: ws.id,
      tab: id,
      cwd: ws.cwd,
      title: `w${ws.id}a${t + 1}`,
      label: `w${ws.id}a${t + 1}`,
      cols: 80,
      rows: 24,
      agent: {
        provider: "claude",
        name: `w${ws.id}a${t + 1}`,
        state: (ws.id === 1 && (t === 2 || t === 17)) || (ws.id === 3 && t === 14) ? "working" : "idle",
        attention: "none",
        activity: "",
        session: `s-${id}`,
        observation: { completed: 0, read: 0 },
      },
    })),
  );
  const { s } = recording({ workspaces: [w1.ws, w2.ws, w3.ws], panes });
  s.width = 100;
  s.height = 14;
  s.prefs.sidebar_position = "left";
  s.prefs.sidebar_render = "unified_workspace";
  s.prefs.sidebar_sorts = { unified_workspace: "manual" };
  s.switchWorkspace(2);
  s.machine.folded_groups.push(1, 3);
  const view = (): sidebar.View => s.sidebarView(s.sidebarEntries());
  const row = (id: number) => view().fieldRect(viewerRef.pane(s.machine.id, id), s.workspaceRows())?.y;
  const click = async (side: "above" | "below") => {
    const badge = view().lists().badge(side)!;
    await s.input(
      bytes(
        `\x1b[<0;${badge.x + sidebar.lists_x + 1};${badge.y + 1}M\x1b[<0;${badge.x + sidebar.lists_x + 1};${badge.y + 1}m`,
      ),
    );
  };
  try {
    s.all_offset = 1;
    // Below: ws3 has 20 agents with only #15 (pane 315) working; clicking ↓ unfolds ws3 and centers pane 315.
    expect(view().lists().badge("below")).toMatchObject({ working: 1, attention: 0, unread: 0 });
    await click("below");
    expect(s.machine.folded_groups).toEqual([1]);
    expect(row(315)).toBeDefined();
    expect(row(301)).toBeUndefined();
    expect(view().lists().badge("below")).toBeNull();
    // Above: ws1 has 20 agents with #3 (pane 103) and #18 (pane 118) working; first ↑ unfolds ws1 and centers #18.
    expect(view().lists().badge("above")).toMatchObject({ working: 2, attention: 0, unread: 0 });
    await click("above");
    expect(s.machine.folded_groups).toEqual([]);
    expect(row(118)).toBeDefined();
    expect(row(103)).toBeUndefined();
    expect(view().lists().badge("above")).toMatchObject({ working: 1, attention: 0, unread: 0 });
    // Second ↑ centers #3 and clears the badge.
    await click("above");
    expect(row(103)).toBeDefined();
    expect(view().lists().badge("above")).toBeNull();
  } finally {
    viewer.close(s);
  }
});

test("arrow badges count offscreen folded sections and unfold them while ignoring done", async () => {
  const snapshot = agentTabs();
  snapshot.panes[0].agent.state = "working";
  snapshot.panes[1].agent.state = "blocked";
  snapshot.panes[2].agent.attention = "finished";
  snapshot.panes[3].agent.state = "done";
  const { s } = recording(snapshot);
  s.width = 100;
  s.height = 18;
  s.prefs.sidebar_position = "left";
  s.prefs.sidebar_render = "dual_workspace";
  s.prefs.sidebar_sorts = { dual_workspace: "activity" };
  s.folded_sections.add("working");
  s.folded_sections.add("ready");
  const view = (): sidebar.View => s.sidebarView(s.sidebarEntries());
  const row = (id: number) => view().fieldRect(viewerRef.pane(s.machine.id, id), s.workspaceRows())?.y;
  const click = async (side: "above" | "below") => {
    const badge = view().lists().badge(side)!;
    await s.input(
      bytes(
        `\x1b[<0;${badge.x + sidebar.lists_x + 1};${badge.y + 1}M\x1b[<0;${badge.x + sidebar.lists_x + 1};${badge.y + 1}m`,
      ),
    );
  };
  try {
    // Scroll down into idle so folded working (working + blocked) and ready (unread) are above, and folded done is below.
    s.navigation.agentOffset(s.runtime.workspaces).set(10);
    expect(view().lists().badge("below")).toBeNull();
    expect(view().lists().badge("above")).toMatchObject({ working: 1, attention: 1, unread: 1 });
    // Nearest above is folded `ready`: clicking ↑ unfolds ready and shows its unread agent.
    await click("above");
    expect(s.folded_sections.has("ready")).toBe(false);
    expect(s.folded_sections.has("working")).toBe(true);
    expect(row(12)).toBeDefined();
    // Scroll down again so `ready` is visible or scroll so `working` is above, then unfold `working` via ↑.
    s.navigation.agentOffset(s.runtime.workspaces).set(1);
    expect(view().lists().badge("above")).toMatchObject({ working: 1, attention: 1, unread: 0 });
    await click("above");
    expect(s.folded_sections.has("working")).toBe(false);
    expect(row(10)).toBeDefined();
    expect(row(11)).toBeDefined();
    expect(s.folded_sections.has("done")).toBe(true);
  } finally {
    viewer.close(s);
  }
});

test("arrow badges count a collapsed remote machine and unfold nested folded workspaces", async () => {
  const s = controller(),
    other = new Machine({ request: transport(async () => ({})).request }, "work", true);
  s.input_state.attached = true;
  s.width = 100;
  s.height = 14;
  s.prefs.sidebar_position = "left";
  s.prefs.sidebar_render = "unified_workspace";
  s.prefs.sidebar_sorts = { unified_workspace: "manual" };
  s.adopt(other);
  const local = agentTabs();
  const remote = pair();
  remote.panes[2].agent.state = "working";
  remote.panes[2].agent.name = "remote-worker";
  const base_presence = other.presence();
  let remote_online = true;
  other.presence = () => ({ ...base_presence, online: remote_online });
  try {
    s.receiveSnapshot(local);
    s.receiveSnapshot(remote, other);
    other.collapsed = true;
    other.folded_groups.push(2);
    const view = (): sidebar.View => s.sidebarView(s.sidebarEntries());
    const row = (id: number) => view().fieldRect(viewerRef.pane(other.id, id), s.workspaceRows())?.y;
    // Offline remote machines do not advertise unreachable agents.
    remote_online = false;
    expect(view().lists().badge("below")).toBeNull();
    remote_online = true;
    expect(view().lists().badge("below")).toMatchObject({ working: 1, attention: 0, unread: 0 });
    const badge = view().lists().badge("below")!;
    await s.input(
      bytes(
        `\x1b[<0;${badge.x + sidebar.lists_x + 1};${badge.y + 1}M\x1b[<0;${badge.x + sidebar.lists_x + 1};${badge.y + 1}m`,
      ),
    );
    expect(other.collapsed).toBe(false);
    expect(other.folded_groups).toEqual([]);
    expect(row(3)).toBeDefined();
    expect(s.machine).not.toBe(other);
  } finally {
    viewer.close(s);
  }
});

test("top-band column badge unfolds a folded workspace and centers its agent in that column", async () => {
  const workspaces = Array.from({ length: 4 }, (_, i) => {
    const ids = Array.from({ length: 8 }, (_, t) => (i + 1) * 10 + t + 1);
    return {
      id: i + 1,
      cwd: `/w${i + 1}`,
      name: `w${i + 1}`,
      model: {
        nodes: ids.map(id => ({ pane: id })),
        tabs: ids.map((id, t) => ({ id, root: t, title: `w${i + 1}a${t + 1}` })),
        revision: 0,
      },
    };
  });
  const panes = workspaces.flatMap((ws, i) =>
    Array.from({ length: 8 }, (_, t) => ({
      id: (i + 1) * 10 + t + 1,
      workspace: ws.id,
      tab: (i + 1) * 10 + t + 1,
      cwd: ws.cwd,
      title: `w${i + 1}a${t + 1}`,
      label: `w${i + 1}a${t + 1}`,
      cols: 80,
      rows: 24,
      agent: {
        provider: "claude",
        name: `w${i + 1}a${t + 1}`,
        state: i === 3 && t === 5 ? "working" : "idle",
        attention: "none",
        activity: "",
        session: `s-${i + 1}-${t + 1}`,
        observation: { completed: 0, read: 0 },
      },
    })),
  );
  const { s } = recording({ workspaces, active_workspace: 1, panes });
  s.width = 160;
  s.height = 48;
  s.prefs.sidebar_position = "top";
  s.prefs.sidebar_height = 12;
  s.prefs.sidebar_render = "unified_workspace";
  s.prefs.sidebar_sorts = { unified_workspace: "manual" };
  s.machine.folded_groups.push(4);
  const view = (): sidebar.View => s.sidebarView(s.sidebarEntries());
  const row = (id: number) => view().fieldRect(viewerRef.pane(s.machine.id, id), s.workspaceRows())?.y;
  try {
    s.frame();
    const list = view(),
      badge = list.agentColumnView(1).badge("below")!;
    expect(badge).toMatchObject({ working: 1, attention: 0, unread: 0 });
    const x = list.agentsX() + sidebar.lists_x + list.agents().lists().columnSplit() + badge.x + 1;
    await s.input(bytes(`\x1b[<0;${x};${badge.y + 1}M\x1b[<0;${x};${badge.y + 1}m`));
    expect(s.machine.folded_groups).toEqual([]);
    expect(row(46)).toBeDefined();
    expect(view().offset).toBe(0);
    expect(s.focused().id).toBe(11);
  } finally {
    viewer.close(s);
  }
});

test("the field closes when its row scrolls out of the agent list", async () => {
  const { s } = recording(agentTabs());
  try {
    setSystemTime(new Date(1000));
    const at = s.sidebarView(s.sidebarEntries()).fieldRect(viewerRef.pane(s.machine.id, 10), s.workspaceRows());
    for (let i = 0; i < 2; i++)
      await s.input(bytes(`\x1b[<0;${at.x + 1};${at.y + 1}M\x1b[<0;${at.x + 1};${at.y + 1}m`));
    await s.settle();
    expect(s.inline_rename?.target).toBe(viewerRef.pane(s.machine.id, 10));
    const view = s.sidebarView(s.sidebarEntries());
    for (let i = 0; i < 3; i++) await s.input(bytes(`\x1b[<65;3;${view.middle() + 4}M`));
    expect(s.sidebarView(s.sidebarEntries()).fieldRect(viewerRef.pane(s.machine.id, 10), s.workspaceRows())).toBeNull();
    s.frame();
    expect(s.inline_rename).toBeNull();
  } finally {
    setSystemTime();
    viewer.close(s);
  }
});

test("a single press selects or switches at once, and only a second press on the same row renames", async () => {
  const { s, rect, press } = renaming();
  try {
    setSystemTime(new Date(1000));
    const agent = rect({ agent: 2 });
    await press(agent.x, agent.y);
    expect(s.focused().id).toBe(2);
    expect(s.inline_rename).toBeNull();
    const ws = rect({ workspace: 2 });
    await press(ws.x, ws.y);
    expect(s.current().id).toBe(2);
    expect(s.inline_rename).toBeNull();
    // Too late for a double-click.
    setSystemTime(new Date(1500));
    await press(ws.x, ws.y);
    expect(s.inline_rename).toBeNull();
    // The rows reorder between the presses: the second lands on another workspace.
    setSystemTime(new Date(1600));
    const swapped = pair();
    swapped.workspaces.reverse();
    s.receiveSnapshot(swapped);
    expect(s.workspaceEntries()[0].id).toBe(2);
    await press(ws.x, ws.y);
    expect(s.inline_rename).toBeNull();
    expect(s.current().id).toBe(1);
  } finally {
    setSystemTime();
    viewer.close(s);
  }
});

test("a drag between two presses is no double-click, and still reorders", async () => {
  const { s, sent, rect } = renaming();
  s.prefs.sidebar_render = "dual_all";
  s.prefs.sidebar_sorts = { dual_all: "manual" };
  try {
    setSystemTime(new Date(1000));
    const first = rect({ agent: 1 }),
      second = rect({ agent: 2 });
    await s.input(bytes(`\x1b[<0;${first.x + 1};${first.y + 1}M`));
    // Past the second row's middle, so the drop lands below it.
    await s.input(bytes(`\x1b[<32;${first.x + 1};${second.y + 3}M`));
    expect(s.agent_drag?.dragging).toBe(true);
    await s.input(bytes(`\x1b[<0;${first.x + 1};${second.y + 3}m`));
    expect(sent.at(-1)["agent.move"]).toBeDefined();
    const moved = rect({ agent: 1 });
    await s.input(bytes(`\x1b[<0;${moved.x + 1};${moved.y + 1}M\x1b[<0;${moved.x + 1};${moved.y + 1}m`));
    expect(s.inline_rename).toBeNull();
    // Motion within the pressed cell keeps the double-click; to another cell ends it.
    await s.input(bytes(`\x1b[<32;${moved.x + 1};${moved.y + 1}M`));
    await s.input(bytes(`\x1b[<0;${moved.x + 1};${moved.y + 1}m`));
    await s.input(bytes(`\x1b[<0;${moved.x + 1};${moved.y + 1}M\x1b[<0;${moved.x + 1};${moved.y + 1}m`));
    expect(s.inline_rename?.target).toBe(viewerRef.pane(s.machine.id, 1));
    await s.key(27);
    // Held motion off the name line ends the double-click.
    await s.input(bytes(`\x1b[<0;${moved.x + 1};${moved.y + 1}M\x1b[<32;${moved.x + 1};${moved.y + 2}M`));
    await s.input(bytes(`\x1b[<0;${moved.x + 1};${moved.y + 2}m`));
    await s.input(bytes(`\x1b[<0;${moved.x + 1};${moved.y + 1}M\x1b[<0;${moved.x + 1};${moved.y + 1}m`));
    expect(s.inline_rename).toBeNull();
  } finally {
    setSystemTime();
    viewer.close(s);
  }
});

test("Rename in a row's menu edits the row in place", async () => {
  const { s, sent } = renaming();
  try {
    s.tab_menu = new TabMenu({ tab: 1, agent: true, anchor_x: 0 });
    await s.tabMenuAction("rename");
    expect(s.name_dialog).toBeNull();
    expect(s.inline_rename?.target).toBe(viewerRef.pane(s.machine.id, 1));
    expect(s.inline_rename.field.raw()).toBe("agent 1");
    s.tab_menu = new TabMenu({ tab: 2, workspace: true, anchor_x: 0 });
    await s.tabMenuAction("rename");
    expect(s.name_dialog).toBeNull();
    expect(s.inline_rename?.target).toBe(viewerRef.workspace(s.machine.id, 2));
    expect(sent).toEqual([]);
  } finally {
    viewer.close(s);
  }
});

test("with the sidebar closed, prefix W then r renames the current workspace in its drawer", async () => {
  const { s, sent } = renaming();
  const rename = async () => {
    await s.perform({ name: "edit-workspace" });
    await s.key(114);
    expect(s.name_dialog).toBeNull();
    expect(s.sidebar_open).toBe(true);
    expect(s.sidebar_focus?.drawer).toBe("workspaces");
    expect(s.inline_rename?.target).toBe(viewerRef.workspace(s.machine.id, s.current().id));
    expect(s.inline_rename.drawer).toBe(true);
  };
  const away = () => {
    expect(s.inline_rename).toBeNull();
    expect(s.sidebar_open).toBe(false);
    expect(s.sidebar_focus).toBeNull();
  };
  try {
    s.sidebar_open = false;
    await rename();
    // The field's keys never move the drawer's cursor.
    await s.input(bytes("\x1b[B\x1b[A"));
    expect(s.sidebar_focus.cursor).toEqual({ workspace: s.workspaceRef(1) });
    await s.key(27);
    away();
    await rename();
    await s.input(bytes("\x03Drawer\r"));
    expect(sent).toEqual([{ "workspace.edit": { target: 1, name: "Drawer" } }]);
    away();
    // A press off the drawer puts both away.
    await rename();
    await s.input(bytes("\x1b[<0;70;12M\x1b[<0;70;12m"));
    away();
    // A press on another drawer row opens it, as the drawer does without a field.
    await rename();
    const at = s.sidebarView(s.sidebarEntries()).fieldRect(s.workspaceRef(2), s.workspaceRows());
    await s.input(bytes(`\x1b[<0;${at.x + 1};${at.y + 1}M\x1b[<0;${at.x + 1};${at.y + 1}m`));
    away();
    expect(s.current().id).toBe(2);
  } finally {
    viewer.close(s);
  }
});

test("rename reveals its workspace's row past archived workspaces listed before it", () => {
  const snapshot: any = folders(...Array.from({ length: 16 }, (_, i) => `/w${i + 1}`));
  for (const i of [0, 1, 2, 3, 4, 5]) {
    snapshot.workspaces[i].archived = true;
    snapshot.panes[i].dormant = true;
  }
  const { s } = recording(snapshot);
  try {
    const view = () => s.sidebarView(s.sidebarEntries());
    expect(view().workspaceCapacity()).toBeLessThan(10);
    s.beginWorkspace(9);
    expect([s.inline_rename?.target, s.name_dialog]).toEqual([s.workspaceRef(9), null]);
    expect(view().fieldRect(s.workspaceRef(9), s.workspaceRows())).not.toBeNull();
  } finally {
    viewer.close(s);
  }
});

test("a failed workspace rename in the drawer keeps the field and the drawer, with the message", async () => {
  const { s } = renaming(c => ("workspace.edit" in c ? "Boom" : undefined));
  try {
    s.sidebar_open = false;
    await s.perform({ name: "edit-workspace" });
    await s.key(114);
    await s.input(bytes("\x03Nope\r"));
    expect(s.inline_rename?.message).toBe("Could not rename this workspace");
    expect(s.inline_rename.field.raw()).toBe("Nope");
    expect(s.sidebar_open).toBe(true);
    expect(s.sidebar_focus?.drawer).toBe("workspaces");
    // Clipped to the drawer's width.
    expect(s.frame()).toContain("Could not rename this w…");
    await s.input(bytes("!"));
    expect(s.inline_rename.message).toBeNull();
  } finally {
    viewer.close(s);
  }
});

test("too narrow for any sidebar, r opens the centered rename dialog as before", async () => {
  const { s } = renaming();
  try {
    s.height = 12;
    s.sidebar_open = false;
    expect(s.sidebarView([]).width).toBe(0);
    await s.perform({ name: "edit-workspace" });
    await s.key(114);
    expect(s.inline_rename).toBeNull();
    expect(s.sidebar_open).toBe(false);
    expect(s.sidebar_focus).toBeNull();
    expect(s.name_dialog?.target).toEqual({ workspace_name: 1 });
  } finally {
    viewer.close(s);
  }
});

test.each([
  ["legacy Delete", "\x7f"],
  ["legacy Backspace", "\x08"],
  ["Kitty Backspace", "\x1b[127u"],
])("Backspace in the prompt's empty box takes back the chip (%s)", async (_name, backspace) => {
  const s = controller();
  s.receiveSnapshot(folders("/a"));
  s.input_state.attached = true;
  try {
    await s.perform({ name: "prompt" });
    expect(s.prompt.attached()).toEqual(["shell"]);
    expect(s.frame()).toContain("shell");
    await s.input(bytes("ab"));
    await s.input(bytes(backspace));
    await s.input(bytes(backspace));
    expect(s.prompt.attached()).toEqual(["shell"]);
    await s.input(bytes(backspace));
    expect(s.prompt.attached()).toEqual([]);
    expect(s.prompt.open).toBe(true);
  } finally {
    viewer.close(s);
  }
});

test("a viewer finds agents the first time it opens Manage agents, and again from Find agents", async () => {
  const asked: unknown[] = [],
    snapshot = folders("/src/app");
  let finish!: () => void;
  const s: any = new Controller({
    request: transport(async (op, fields) => {
      if (op === "agent.discover") {
        asked.push(fields);
        if (asked.length === 2) await new Promise<void>(resolve => (finish = resolve));
        return { ok: true };
      }
      if (op === "session.command") return { result: { pane: 1 } };
      return snapshot;
    }).request,
  });
  s.receiveSnapshot(snapshot);
  s.input_state.attached = true;
  const settle = async () => {
    await s.expireInput();
    await s.finding_agents;
    await s.expireInput();
  };
  setSystemTime(new Date(1000));
  try {
    let launch = await openManagement(s, "launcher");
    await settle();
    expect(asked).toEqual([{ provider: null, cwd: "/src/app" }]);
    // A quick reply keeps the spinner and disables refresh for 150 ms.
    setSystemTime(new Date(1149));
    await s.expireInput();
    expect(launch.finding).toBe(true);
    await s.manageAction({ kind: "find" });
    expect(asked).toHaveLength(1);
    setSystemTime(new Date(1150));
    s.dirty = false;
    await s.expireInput();
    expect(launch.finding).toBe(false);
    expect(s.dirty).toBe(true);
    // Opening it again doesn't look again; the button does.
    s.closeLauncher();
    launch = await openManagement(s, "launcher");
    await settle();
    expect(asked).toHaveLength(1);
    await s.manageAction({ kind: "find" });
    await s.expireInput();
    expect(launch.finding).toBe(true);
    setSystemTime(new Date(1550));
    await s.expireInput();
    expect(launch.finding).toBe(true);
    finish();
    await settle();
    expect(launch.finding).toBe(false);
    expect(asked).toHaveLength(2);
  } finally {
    setSystemTime();
    viewer.close(s);
  }
});

test.each([
  ["AgentBusy", "Claude is busy: rename it once its input box is empty"],
  ["Whatever", "Could not rename this agent"],
])("a rename refused with %s keeps the field, says why, and retries on Return", async (err, message) => {
  let failing = true;
  const { s, sent, twice } = renaming(c => (failing && c["agent.rename"]?.name !== undefined ? err : undefined));
  try {
    setSystemTime(new Date(1000));
    await twice({ agent: 1 });
    await s.input(bytes("\x03New name\r"));
    expect(s.inline_rename?.field.raw()).toBe("New name");
    expect(s.inline_rename.message).toBe(message);
    expect(s.remembered_names.get(1)).toBe("New name");
    expect(s.frame()).toContain(message.slice(0, 12));
    // Typing clears the message; Return tries again with the current text.
    await s.input(bytes("!"));
    expect(s.inline_rename.message).toBeNull();
    await s.key(13);
    expect(s.inline_rename.message).toBe(message);
    expect(sent.filter(c => c["agent.rename"]?.name !== undefined)).toEqual([
      { "agent.rename": { target: 1, name: "New name" } },
      { "agent.rename": { target: 1, name: "New name!" } },
    ]);
    failing = false;
    await s.key(13);
    expect(s.inline_rename).toBeNull();
    expect(s.remembered_names.size).toBe(0);
  } finally {
    setSystemTime();
    viewer.close(s);
  }
});

test("startup waits open from the shared banner and cancel the selected task through the daemon", async () => {
  const requests: unknown[] = [],
    view = new Controller({
      request: transport(async (op, fields) => {
        requests.push({ op, fields });
        return { ok: true };
      }).request,
    });
  try {
    view.receiveSnapshot({
      ...folders("/a"),
      startup_waits: [
        {
          id: "slow-start",
          pane: 1,
          provider: "opencode2",
          phase: "installing",
          detail: "mise downloading",
          started_at: Date.now() - 12000,
          cancelled: false,
        },
      ],
    });
    view.input_state.attached = true;
    expect(view.frame()).toContain("1 waiting");
    await view.input(bytes(`\x1b[<0;${view.width - 2};${view.height}M`));
    expect(view.startup_card).not.toBeNull();
    await view.input(bytes("x"));
    expect(requests).toContainEqual({ op: "startup.kill", fields: { id: "slow-start" } });
    expect(view.runtime.startup_waits[0].cancelled).toBe(true);
    expect(view.frame()).toContain("Stopping OpenCode");
    await view.input(bytes("\x1b"));
  } finally {
    view.runtime.destroy();
  }
});

test("a failed workspace rename keeps the field with its explanation, and isn't remembered", async () => {
  const { s, twice } = renaming(c => ("workspace.edit" in c ? "NoWorkspace" : undefined));
  try {
    setSystemTime(new Date(1000));
    await twice({ workspace: 1 });
    await s.input(bytes("\x03Nope\r"));
    expect(s.inline_rename?.field.raw()).toBe("Nope");
    expect(s.inline_rename.message).toBe("No such workspace");
    expect(s.remembered_names.size).toBe(0);
  } finally {
    setSystemTime();
    viewer.close(s);
  }
});

test("a rename that can't reach the daemon says so, for a workspace or an agent", async () => {
  const { s, twice } = renaming();
  const edit = spyOn(s, "edit").mockRejectedValue(Object.assign(Error("write EPIPE"), { code: "EPIPE" }));
  try {
    setSystemTime(new Date(1000));
    await twice({ workspace: 1 });
    await s.input(bytes("\x03Nope\r"));
    expect(s.inline_rename.message).toBe("No daemon connection");
    await s.input(bytes("\x1b[27u"));
    edit.mockRejectedValue(Error("ConnectionClosed"));
    await twice({ agent: 2 });
    await s.input(bytes("\x03Fix API\r"));
    expect([s.inline_rename.target, s.inline_rename.message]).toEqual([
      viewerRef.pane(s.machine.id, 2),
      "No daemon connection",
    ]);
  } finally {
    edit.mockRestore();
    setSystemTime();
    viewer.close(s);
  }
});

test("a remembered name prefills the next rename until Escape, success or the pane going drops it", async () => {
  const { s, rect, press, twice } = renaming(c => (c["agent.rename"]?.name !== undefined ? "AgentBusy" : undefined));
  try {
    setSystemTime(new Date(1000));
    await twice({ agent: 1 });
    await s.input(bytes("\x03Kept\r"));
    expect(s.inline_rename?.message).toContain("busy");
    // Click-away keeps it for the next rename.
    const other = rect({ agent: 2 });
    await press(other.x, other.y);
    expect(s.inline_rename).toBeNull();
    expect(s.remembered_names.get(1)).toBe("Kept");
    await twice({ agent: 1 });
    expect(s.inline_rename?.field.raw()).toBe("Kept");
    s.closeInlineRename();
    s.tab_menu = new TabMenu({ tab: 1, agent: true, anchor_x: 0 });
    await s.tabMenuAction("rename");
    expect(s.inline_rename?.field.raw()).toBe("Kept");
    // Escape drops it.
    await s.key(27);
    expect(s.remembered_names.size).toBe(0);
    await twice({ agent: 1 });
    expect(s.inline_rename?.field.raw()).toBe("agent 1");
    await s.input(bytes("\x03Gone\r"));
    expect(s.remembered_names.get(1)).toBe("Gone");
    // The pane going drops it.
    const without = pair();
    without.workspaces[0].model = { nodes: [{ pane: 2 }], tabs: [{ id: 1, root: 0, title: "" }], revision: 1 };
    without.panes = without.panes.filter(p => p.id !== 1);
    s.receiveSnapshot(without);
    expect(s.inline_rename).toBeNull();
    expect(s.remembered_names.size).toBe(0);
  } finally {
    setSystemTime();
    viewer.close(s);
  }
});

test("unread on a workspace of the machine not shown opens its first unread agent", async () => {
  const s = controller(async () => ({}));
  const other = workMachine();
  s.adopt(other);
  const local: any = pair();
  // Agent 3, alone on /b, finished unseen.
  local.panes[2].agent.observation = { completed: 2, read: 0 };
  s.receiveSnapshot(local);
  s.receiveSnapshot(folders("/w"), other);
  s.input_state.attached = true;
  const chosen: [string, unknown][] = [];
  s.onMachine = (machine: Machine, focus: unknown) => void chosen.push([machine.name, focus]);
  const clickUnread = async () => {
    const rows = s.workspaceRows(),
      row = rows.find((row: sidebar.WorkspaceEntry) => row.name === "/b"),
      view = s.sidebarView(s.sidebarEntries()),
      x = view.unreadRange(row).start,
      y = view.fieldRect(row.id, rows).y + 1;
    expect(view.unreadHit(row, x, y)).toBe(true);
    await s.input(bytes(`\x1b[<0;${x + 1};${y + 1}M\x1b[<0;${x + 1};${y + 1}m`));
    await s.settle();
  };
  try {
    // Shown here, the click lands on agent 3.
    await clickUnread();
    expect([s.current().id, s.focused().id]).toEqual([2, 3]);
    s.switchWorkspace(1);
    // Shown on work, the same click should ask for agent 3 on this computer.
    s.switchMachine(other);
    await clickUnread();
    expect(chosen).toEqual([["local", { pane: 3 }]]);
  } finally {
    viewer.close(s);
    other.runtime.destroy();
  }
});

test("switching machines shows the other's data and closes what named the old one's ids", () => {
  const s = controller();
  const other = workMachine();
  s.adopt(other);
  s.receiveSnapshot(folders("/a", "/b"));
  s.receiveSnapshot(folders("/w"), other);
  const chosen: [string, number | null][] = [];
  s.onMachine = (machine: Machine, focus: any) => void chosen.push([machine.name, focus?.workspace ?? null]);
  try {
    const rows = s.workspaceRows();
    expect(rows.map((row: any) => row.name)).toEqual(["/a", "/b", "/w"]);
    s.selectRow(rows[2].id);
    expect(chosen).toEqual([["work", 1]]);
    s.tab_menu = new TabMenu({ tab: 1, anchor_x: 0 });
    s.switchMachine(other);
    expect(s.tab_menu).toBeNull();
    expect(s.runtime).toBe(other.runtime);
    expect(s.connection).toBe(other.connection);
    // Row ids don't change with the machine shown.
    expect(s.workspaceRows().map((row: any) => row.id)).toEqual(rows.map((row: any) => row.id));
    s.selectRow(rows[0].id);
    expect(chosen).toEqual([
      ["work", 1],
      ["local", 1],
    ]);
  } finally {
    viewer.close(s);
    other.runtime.destroy();
  }
});

/** A controller on "here" that has adopted "work", whose daemons note each op in
 * `asked` with the machine's name and answer with `reply`. */
function twoMachines(reply: (op: string) => unknown) {
  const asked: [string, string][] = [];
  const daemon = (name: string) =>
    transport(async (op: string) => {
      asked.push([name, op]);
      return reply(op);
    });
  const s = new Controller(daemon("here"));
  const other = new Machine({ request: daemon("work").request }, "work", true);
  s.adopt(other);
  return { s, other, asked };
}

test("a click waiting out the double-click window doesn't open on a machine switched to meanwhile", () => {
  const { s, other } = twoMachines(() => ({}));
  try {
    const file = { path: "/a/app.ts", line: 3, end_line: null, column: null };
    s.pending_open = { url: "/a/app.ts:3", machine: s.machine, file, pane: 1, due: 0 };
    s.switchMachine(other);
    expect(s.pending_open).toBeNull();
  } finally {
    viewer.close(s);
    other.runtime.destroy();
  }
});

test("the prompt's conversation stays on the machine it started on when another is shown", async () => {
  const { s, other, asked } = twoMachines(op =>
    op === "headless.start" ? { provider: "codex", session: "s" } : { events: [] },
  );
  try {
    const prompt = Reflect.get(s, "promptDaemon").call(s);
    s.switchMachine(other);
    s.prompt.conversation.session = (await prompt.start({})).session;
    s.switchMachine(s.machines[0]);
    await prompt.call("headless.events", { provider: "codex", session: "s" });
    expect(asked).toEqual([
      ["work", "headless.start"],
      ["work", "headless.events"],
    ]);
  } finally {
    viewer.close(s);
    other.runtime.destroy();
  }
});

test("an image pasted into the prompt goes to the machine its conversation runs on", async () => {
  const s = controller();
  const uploaded: string[] = [];
  const other = new Machine(
    {
      ...transport(async () => ({})),
      image: async (path: string) => {
        uploaded.push(path);
        return "/remote/image.png";
      },
    },
    "work",
    true,
  );
  s.adopt(other);
  const attached = spyOn(s.prompt, "attachImage").mockImplementation(() => {});
  try {
    // A conversation running on work, with this computer shown.
    Reflect.get(s, "prompt_sessions").set("codex:s", other);
    s.prompt.conversation.provider = "codex";
    s.prompt.conversation.session = "s";
    Reflect.set(s, "paste_target", "prompt");
    await s.pasteResult({ path: "/tmp/image.png" });
    expect(uploaded).toEqual(["/tmp/image.png"]);
    expect(attached.mock.calls.map(c => c[0])).toEqual(["/remote/image.png"]);
    // A new chat meanwhile starts here, where work's path means nothing.
    Reflect.set(s, "paste_target", "prompt");
    const pasting = s.pasteResult({ path: "/tmp/image.png" });
    s.prompt.conversation.session = "";
    await pasting;
    expect(attached).toHaveBeenCalledTimes(1);
    // Nor does another conversation on the same machine.
    Reflect.get(s, "prompt_sessions").set("codex:t", other);
    s.prompt.conversation.session = "s";
    Reflect.set(s, "paste_target", "prompt");
    const replaced = s.pasteResult({ path: "/tmp/image.png" });
    s.prompt.conversation.session = "t";
    await replaced;
    expect(attached).toHaveBeenCalledTimes(1);
  } finally {
    attached.mockRestore();
    viewer.close(s);
    other.runtime.destroy();
  }
});

test("clearing a prompt conversation stops it on its own machine, whichever is shown", async () => {
  const { s, other, asked } = twoMachines(op =>
    op === "headless.start" ? { provider: "codex", session: "s" } : { events: [], next_seq: 1 },
  );
  try {
    s.switchMachine(other);
    const conversation = s.prompt.conversation;
    conversation.session = (await Reflect.get(s, "promptDaemon").call(s).start({})).session;
    conversation.attach({ provider: "codex", account: "", persist: false } as any, "s", false);
    s.switchMachine(s.machines[0]);
    asked.length = 0;
    // As /new does: the session is let go before its last calls.
    await conversation.reset(null);
    expect(asked.filter(([, op]) => op === "headless.stop")).toEqual([["work", "headless.stop"]]);
  } finally {
    viewer.close(s);
    other.runtime.destroy();
  }
});

test("a prompt conversation's commit references read its own machine's checkout, whichever is shown", async () => {
  const { s, other, asked } = twoMachines(op =>
    op === "headless.start" ? { provider: "codex", session: "s" } : { events: [], next_seq: 1 },
  );
  try {
    const daemon = Reflect.get(s, "promptDaemon").call(s);
    // With no conversation, they read the machine shown.
    await daemon.review("review.recognize", { cwd: "/a", hashes: [] });
    expect(asked.filter(([, op]) => op.startsWith("review."))).toEqual([["here", "review.recognize"]]);
    s.switchMachine(other);
    const conversation = s.prompt.conversation;
    conversation.session = (await daemon.start({})).session;
    conversation.attach({ provider: "codex", account: "", persist: false, cwd: "/w/app" } as any, "s", false);
    s.switchMachine(s.machines[0]);
    s.prompt.show({ cwd: "/a", mentions: [] } as any);
    asked.length = 0;
    await daemon.review("review.recognize", { cwd: "/w/app", hashes: [] });
    expect(asked).toEqual([["work", "review.recognize"]]);
    // And name its folder there, not the workspace the prompt opened in.
    const resolved = Reflect.get(s.prompt, "resolveReview").call(s.prompt, {
      folder: "",
      source: { kind: "commit", hash: "abc1234" },
    });
    expect(resolved.cwd).toBe("/w/app");
  } finally {
    viewer.close(s);
    other.runtime.destroy();
  }
});

test("a prompt conversation resumed after a reload stays on its machine when another is shown", async () => {
  const { s, other, asked } = twoMachines(op => (op === "viewer.list" ? { viewers: [{}] } : { events: [] }));
  s.receiveSnapshot(folders("/a"));
  s.receiveSnapshot(
    {
      ...folders("/w"),
      headless_sessions: [
        { id: 7, workspace: 1, provider: "claude", corgi: true, session: "left", pane: null, state: "idle" },
      ],
    },
    other,
  );
  try {
    s.switchMachine(other);
    await Reflect.get(s, "resumePrompt").call(s);
    expect(s.prompt.conversation.session).toBe("left");
    s.switchMachine(s.machines[0]);
    asked.length = 0;
    await Reflect.get(s, "promptDaemon").call(s).call("headless.events", { provider: "claude", session: "left" });
    expect(asked).toEqual([["work", "headless.events"]]);
  } finally {
    viewer.close(s);
    other.runtime.destroy();
  }
});

test("a remote machine's review reads go to its own daemon, and its panel keeps its own notes", async () => {
  const asked: [string, string][] = [];
  const daemon = (name: string) =>
    transport(async (op: string) => {
      asked.push([name, op]);
      if (op === "review.summary") return { root: "/a", base: "main", totals: { files: 2, adds: 5, dels: 1 } };
      if (op === "review.read") return { root: null, hash: "", same: false, checkout: null };
      throw Error("UnexpectedRequest");
    });
  const s = new Controller(daemon("here"));
  const other = new Machine({ request: daemon("work").request }, "work", true);
  s.adopt(other);
  s.receiveSnapshot(folders("/a"));
  s.receiveSnapshot(folders("/a"), other);
  try {
    const here = s.review;
    // This computer has /a too: the remote agent's line is the remote checkout's.
    s.switchMachine(other);
    expect(s.review).not.toBe(here);
    Reflect.get(s, "openReview").call(s);
    expect(s.review.open).toBe(true);
    s.review_summaries.ask("/a");
    await s.review.refresh();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(asked.filter(([name]) => name === "here")).toEqual([]);
    expect(new Set(asked.map(([, op]) => op))).toEqual(new Set(["review.read", "review.summary"]));
    const line = s.review_summaries.get("/a") ?? [];
    expect(line.map(([text]) => text).join("")).toBe("2 files  +5 −1");
    // Switching back closes it and shows this computer's panel.
    s.switchMachine(s.machines[0]);
    expect(s.review).toBe(here);
    expect(s.review.open).toBe(false);
  } finally {
    s.review.hide();
    viewer.close(s);
    other.runtime.destroy();
  }
});

test("a chat moved to a pane on another computer runs that computer's Corgi, from the handoff its daemon wrote", async () => {
  const s = controller(),
    here = s.machine,
    sent: any[] = [],
    handoffs: unknown[] = [],
    uploads = new handoffUpload.Uploads();
  let refuse = false,
    parts = 0;
  const other = new Machine(
    {
      request: transport(async (op, fields: any) => {
        if (op === "headless.handoff") {
          if (refuse) throw Error("UnknownOperation");
          parts++;
          const whole = uploads.add(other, fields);
          if (whole === null) return { path: "" };
          handoffs.push(JSON.parse(whole));
          return { path: "/tmp/corgi-chat-there.json" };
        }
        if (op !== "session.command") return folders("/a");
        sent.push(fields.command);
        return { result: { pane: 1 } };
      }).request,
    },
    "work",
    true,
  );
  s.adopt(other);
  s.receiveSnapshot(folders("/a"));
  s.receiveSnapshot(folders("/a"), other);
  const dir = mkdtempSync(join(tmpdir(), "corgi-chat-remote-")),
    handoff = (name: string) => {
      const path = join(dir, name);
      writeFileSync(path, "{}");
      return path;
    };
  const reclaim = spyOn(s.prompt, "reclaim").mockImplementation(() => {});
  try {
    s.switchMachine(other);
    other.executable = "/home/me/.local/bin/corgi";
    Reflect.get(s, "prompt_sessions").set("codex:s", other);
    const moved = handoff("moved.json"),
      long = { items: "x".repeat(handoffUpload.part_chars * 2) };
    writeFileSync(moved, JSON.stringify(long));
    await s.promptEffect({ kind: "chat", chat: chat({ handoff: moved, session: "s", cwd: "/a" }), cwd: "/a" });
    // Its pane can't read this computer's handoff: that computer's daemon writes it there, sent in
    // parts its screens share the connection with, and it doesn't linger here.
    expect(handoffs).toEqual([long]);
    expect(parts).toBe(3);
    expect(sent.at(-1)["pane.create"].command).toBe(
      "/home/me/.local/bin/corgi __chat /tmp/corgi-chat-there.json --provider codex --session s --cwd /a",
    );
    expect(existsSync(moved)).toBe(false);
    expect(reclaim).not.toHaveBeenCalled();
    // A daemon that can't take it leaves the pane to follow the session from that daemon.
    refuse = true;
    const followed = handoff("followed.json");
    await s.promptEffect({ kind: "chat", chat: chat({ handoff: followed, session: "s", cwd: "/a" }), cwd: "/a" });
    expect(sent.at(-1)["pane.create"].command).toBe(
      "/home/me/.local/bin/corgi __chat --provider codex --session s --cwd /a",
    );
    expect(existsSync(followed)).toBe(false);
    // A file opens with that Corgi too; before its hello, the one on the pane's PATH.
    expect(Reflect.get(s, "corgiOn").call(s, other)).toEqual(["/home/me/.local/bin/corgi"]);
    other.executable = "";
    expect(Reflect.get(s, "corgiOn").call(s, other)).toEqual(["corgi"]);
    // With this computer shown, the chat can't move into its panes: the card keeps it.
    s.switchMachine(here);
    const kept = handoff("kept.json");
    await s.promptEffect({ kind: "chat", chat: chat({ handoff: kept, session: "s" }), cwd: "/a" });
    expect(reclaim).toHaveBeenCalledWith(kept, "the chat runs on work");
    expect(s.message).toContain("the chat runs on work");
    expect(sent).toHaveLength(2);
  } finally {
    reclaim.mockRestore();
    rmSync(dir, { recursive: true, force: true });
    viewer.close(s);
    other.runtime.destroy();
  }
});

test("a remote machine's launcher lists the agents saved on that computer, not this one's", async () => {
  const opus = {
    agent: "profile/opus",
    row: "profile:opus",
    label: "Opus",
    launcher: true,
    provider: "claude",
    account: "",
    name: "Opus",
    options: { flags: "", env: [], model: "claude-opus-5-5" },
    yolo: false,
  };
  const local = spyOn(agentProfiles, "list").mockReturnValue([
    { id: "here", provider: "codex", account: "", name: "Here", options: { flags: "", env: [] }, yolo: false },
  ]);
  const asked: unknown[] = [],
    sent: unknown[] = [];
  const s = controller();
  const other = new Machine(
    {
      request: transport(async (op, fields: any) => {
        if (op === "launcher.catalog") {
          asked.push(fields);
          return { agents: [opus] };
        }
        if (op === "session.snapshot") return folders("/w");
        if (op !== "session.command") throw Error("UnexpectedRequest");
        sent.push(fields.command);
        return { result: {} };
      }).request,
    },
    "work",
    true,
  );
  s.adopt(other);
  s.receiveSnapshot(folders("/w"), other);
  s.switchMachine(other);
  try {
    s.openLauncher(true);
    expect(s.agent_launcher.profiles).toEqual([]);
    await other.tasks.idle();
    await s.pollLauncher(false);
    expect(asked).toEqual([{ workspace: 1, cwd: "/w", preview: false }]);
    expect(s.agent_launcher.profiles.map((p: agentProfiles.Profile) => p.name)).toEqual(["Opus"]);
    expect(s.agent_launcher.shown("profile:opus")).toBe(true);
    // Read once it's shown, then again only as a launcher opens.
    await s.pollLauncher(false);
    await other.tasks.idle();
    expect(asked).toHaveLength(1);
    s.agent_launcher.selected = "profile:opus";
    await s.key("y".charCodeAt(0));
    await other.tasks.idle();
    expect(sent.at(-1)).toEqual({ "agent.launcher.configure": { row: "profile:opus", yolo: true } });
    expect(s.agent_launcher.yoloOf("profile:opus")).toBe(true);
  } finally {
    local.mockRestore();
    viewer.close(s);
    other.runtime.destroy();
  }
});

test("all agents lists each online machine's under its name, and its rows switch to it", () => {
  const s = controller();
  const other = workMachine();
  let online = true;
  other.presence = () => ({
    online,
    link_quality: null,
    connecting: false,
    stopped: false,
    connection_status: null,
    description: "",
    cached: [],
    seen: true,
    stale: false,
  });
  s.adopt(other);
  const agents = (...cwds: string[]) => {
    const snapshot = folders(...cwds);
    for (const p of snapshot.panes) p.agent.provider = "codex" as any;
    return snapshot;
  };
  s.receiveSnapshot(agents("/a"));
  s.receiveSnapshot(agents("/w", "/x"), other);
  s.host.prefs.sidebar_render = "dual_all";
  s.host.prefs.sidebar_sorts = { dual_all: "manual" };
  const chosen: [string, unknown][] = [];
  s.onMachine = (machine: Machine, focus: unknown) => void chosen.push([machine.name, focus]);
  try {
    const entries = s.agentEntries();
    const names = entries.map((e: sidebar.Entry) =>
      sidebar.isGroup(e.target) ? `${e.name} ${e.group.machine}` : e.target,
    );
    // Each row keeps its owner even when another machine is selected.
    expect(names).toEqual([
      "/a local",
      viewerRef.pane(s.machine.id, 1),
      "/w work",
      viewerRef.pane(other.id, 1),
      "/x work",
      viewerRef.pane(other.id, 2),
    ]);
    s.selectAgent(entries[3].target);
    expect(chosen).toEqual([["work", { pane: 1 }]]);
    // Folding another machine's group keeps to that machine.
    s.selectAgent(entries[2].target);
    expect(other.folded_groups).toEqual([1]);
    expect(s.folded_groups).toEqual([]);
    expect(s.agentEntries()).toHaveLength(5);
    online = false;
    expect(s.agentEntries()).toHaveLength(2);
    online = true;
    s.machine_filter = s.machine;
    expect(s.agentEntries()).toHaveLength(2);
  } finally {
    viewer.close(s);
    other.runtime.destroy();
  }
});

test("a remote paste that never reached the daemon is typed into the pane instead, and one that may have isn't", async () => {
  let failure = "StaleConnection";
  const s = new Controller({
    ...transport(async op => {
      if (op === "pane.paste") throw Error(failure);
      throw Error("UnexpectedRequest");
    }),
    image: async () => "/remote/image.png",
  });
  s.receiveSnapshot(folders("/a"));
  s.input_state.attached = true;
  s.host.clipboard = new hostClipboard.State();
  try {
    const terminal = s.runtime.panes[0].terminal;
    Reflect.set(s, "paste_target", { pane: s.runtime.panes[0].id });
    await s.pasteResult({ relay: { text: "kept", image: null } });
    expect(Buffer.from(terminal.pending).toString()).toContain("kept");
    expect(terminal.pasting()).toBe(true);
    terminal.pending = [];
    // Sent before the connection went, it may have run: typing it could paste it twice.
    failure = "ReplyLost";
    Reflect.set(s, "paste_target", { pane: s.runtime.panes[0].id });
    await s.pasteResult({ relay: { text: "once", image: null } });
    expect(s.message).toContain("Connection lost before the reply");
    expect(terminal.pending).toEqual([]);
    // An image that never reached the machine has no path there to type.
    s.connection.image = async () => {
      throw Error("ImageUploadFailed");
    };
    Reflect.set(s, "paste_target", { pane: s.runtime.panes[0].id });
    await s.pasteResult({ relay: { text: null, image: { mime: "image/png", path: "/tmp/image.png" } } });
    expect(s.message).toBe("ImageUploadFailed");
    expect(terminal.pending).toEqual([]);
    expect(terminal.pasting()).toBe(false);
  } finally {
    viewer.close(s);
  }
});

test("a paste whose machine is no longer shown isn't typed into the shown one's pane", async () => {
  let refuse!: (error: Error) => void;
  const s = new Controller(
    transport(async op => {
      if (op === "pane.paste") return new Promise((_, reject) => (refuse = reject));
      throw Error("UnexpectedRequest");
    }),
  );
  const other = workMachine();
  s.adopt(other);
  s.receiveSnapshot(folders("/a"));
  s.receiveSnapshot(folders("/w"), other);
  s.input_state.attached = true;
  s.host.clipboard = new hostClipboard.State();
  try {
    const id = s.runtime.panes[0].id;
    expect(other.runtime.pane(id)).not.toBeNull();
    Reflect.set(s, "paste_target", { pane: id });
    const pasting = s.pasteResult({ relay: { text: "kept", image: null } });
    s.switchMachine(other);
    refuse(Error("StaleConnection"));
    await pasting;
    expect(other.runtime.pane(id)!.terminal.pending).toEqual([]);
  } finally {
    viewer.close(s);
    other.runtime.destroy();
  }
});

test("a remote image paste the clipboard never brought leaves no progress behind", () => {
  const s = new Controller({ ...transport(async () => ({})), image: async () => "/remote/image.png" });
  s.receiveSnapshot(folders("/a"));
  try {
    Reflect.get(s, "expectPaste").call(s, { pane: s.runtime.panes[0].id }, true);
    expect(s.paste_progress).not.toBeNull();
    // A reconnect or a switch dropped the clipboard read.
    s.pasteDropped();
    expect(s.paste_progress).toBeNull();
    expect(Reflect.get(s, "paste_target")).toBeNull();
  } finally {
    viewer.close(s);
  }
});

test("remote image progress covers preparation, receipts and failure without leaking into a later paste", async () => {
  let report!: ImageProgress;
  let resolve!: (path: string) => void;
  let reject!: (error: Error) => void;
  const s = new Controller({
    ...transport(async () => {
      throw Error("UnexpectedRequest");
    }),
    image: (_path, _mime, progress) => {
      report = progress!;
      return new Promise<string>((yes, no) => {
        resolve = yes;
        reject = no;
      });
    },
  });
  s.receiveSnapshot(folders("/a"));
  s.input_state.attached = true;
  s.host.clipboard = new hostClipboard.State();
  try {
    await s.pasteEvent("image/png");
    expect(s.paste_progress?.phase).toBe("preparing");
    const first = s.pasteResult({ path: "/tmp/image.png" });
    s.dirty = false;
    report(512, 1024);
    expect(s.dirty).toBe(true);
    expect(s.paste_progress?.phase).toBe("uploading");
    expect(s.paste_progress?.received).toBe(512);
    s.dirty = false;
    resolve("/remote/image.png");
    await first;
    expect(s.dirty).toBe(true);
    expect(s.paste_progress?.phase).toBe("done");
    s.frame();
    expect(s.nextFrame()).toBeLessThanOrEqual(s.paste_progress!.until);
    expect(s.runtime.panes[0].terminal.pending.length).toBeGreaterThan(0);
    // The pane takes another paste once the path has gone to the daemon.
    s.runtime.panes[0].terminal.pending = [];

    s.host.clipboard.reading = null;
    await s.pasteEvent("image/png");
    const failed = s.pasteResult({ path: "/tmp/image.png" });
    reject(Error("ImageUploadFailed"));
    // The paste is a task: its failure is told, not thrown at the viewer.
    await failed;
    expect(s.message).toBe("ImageUploadFailed");
    expect(s.paste_progress?.phase).toBe("failed");

    s.host.clipboard.reading = null;
    await s.pasteEvent("image/png");
    const canceled = s.pasteResult({ path: "/tmp/image.png" });
    s.paste_progress = null;
    s.host.clipboard.reading = null;
    await s.pasteEvent("image/png");
    report(1024, 1024);
    reject(Error("StaleConnection"));
    await canceled;
    const current = () => s.paste_progress;
    expect(current()?.phase).toBe("preparing");
    expect(current()?.received).toBe(0);
  } finally {
    viewer.close(s);
  }
});

test("input past 80 bytes is refused and says so until the next edit", async () => {
  const { s, twice } = renaming();
  try {
    setSystemTime(new Date(1000));
    await twice({ agent: 1 });
    await s.input(bytes("a".repeat(80)));
    expect(s.inline_rename.field.len).toBe(80);
    expect(s.inline_rename.message).toBeNull();
    await s.input(bytes("a"));
    expect(s.inline_rename.field.len).toBe(80);
    expect(s.inline_rename.message).toBe("Names fit in 80 characters");
    await s.input(bytes("\x1b[200~bb\x1b[201~"));
    expect(s.inline_rename.message).toBe("Names fit in 80 characters");
    await s.key(127);
    expect(s.inline_rename.field.len).toBe(79);
    expect(s.inline_rename.message).toBeNull();
  } finally {
    setSystemTime();
    viewer.close(s);
  }
});

test("Escape while a save is in flight closes the field; the late failure neither reopens it nor remembers", async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => (release = resolve));
  const s: any = new Controller({
    request: transport(async (op, fields: any) => {
      if (op !== "session.command") return pair();
      if (fields.command["agent.rename"]?.name !== undefined) {
        await gate;
        return { err: "AgentBusy" };
      }
      return { result: { pane: 1 } };
    }).request,
  });
  s.receiveSnapshot(pair());
  s.input_state.attached = true;
  try {
    setSystemTime(new Date(1000));
    const at = s.sidebarView(s.sidebarEntries()).fieldRect(viewerRef.pane(s.machine.id, 1), s.workspaceRows());
    for (let i = 0; i < 2; i++)
      await s.input(bytes(`\x1b[<0;${at.x + 1};${at.y + 1}M\x1b[<0;${at.x + 1};${at.y + 1}m`));
    await s.input(bytes("\x03Late"));
    const saving = s.key(13);
    // The gate holds the rename, so a tick lets the save start without ending it.
    await Bun.sleep(0);
    expect(s.inline_rename?.saving).toBe(true);
    await s.key(13);
    await s.key(27);
    expect(s.inline_rename).toBeNull();
    release();
    await saving;
    expect(s.inline_rename).toBeNull();
    expect(s.remembered_names.size).toBe(0);
  } finally {
    setSystemTime();
    viewer.close(s);
  }
});

test("a split waiting on a slow daemon leaves input free and takes focus only where it opened", async () => {
  const workspace = (id: number, panes: number[]) => ({
    id,
    name: `ws${id}`,
    cwd: "/tmp",
    model: {
      nodes: panes.map(pane => ({ pane })),
      tabs: panes.map((_, i) => ({ id: id * 10 + i, root: i, title: "" })),
      revision: 0,
    },
  });
  const pane = (id: number, ws: number, tab: number) => ({
    id,
    workspace: ws,
    tab,
    cols: 80,
    rows: 24,
    agent: { provider: null, attention: "none", observation: { completed: 0, read: 0 } },
  });
  const before = {
    workspaces: [workspace(1, [1]), workspace(2, [2])],
    panes: [pane(1, 1, 10), pane(2, 2, 20)],
    conversations: [],
    headless_sessions: [],
  };
  const after = {
    ...before,
    workspaces: [workspace(1, [1, 3]), workspace(2, [2])],
    panes: [...before.panes, pane(3, 1, 11)],
  };
  for (const moved of [true, false]) {
    let release!: () => void;
    const commands: unknown[] = [];
    const s: any = new Controller({
      request: transport(async (op, fields: any) => {
        if (op === "session.snapshot") return after;
        commands.push(fields.command);
        await new Promise<void>(resolve => (release = resolve));
        return { ok: true, result: { pane: 3 } };
      }).request,
    });
    try {
      s.receiveSnapshot(before);
      s.switchWorkspace(1);
      await s.perform({ name: "split", value: "right" });
      expect(commands).toHaveLength(1);
      // The reply hasn't come; the viewer still takes input.
      if (moved) s.switchWorkspace(2);
      expect(s.current().id).toBe(moved ? 2 : 1);
      release();
      await s.tasks.idle();
      expect(s.current().id).toBe(moved ? 2 : 1);
      expect(s.focused()?.id).toBe(moved ? 2 : 3);
    } finally {
      viewer.close(s);
    }
  }
});

/** One workspace with panes 1 and 2, over a daemon whose commands wait until
 * the test lets them go, then give `reply`; snapshots answer at once. */
function slowDaemon(reply: (command: any) => object = () => ({ ok: true, result: { pane: 2 } })) {
  const snapshot = {
    workspaces: [
      {
        id: 1,
        name: "one",
        cwd: "/tmp",
        model: {
          nodes: [{ pane: 1 }, { pane: 2 }],
          tabs: [
            { id: 10, root: 0, title: "" },
            { id: 11, root: 1, title: "" },
          ],
          revision: 4,
        },
      },
    ],
    panes: [1, 2].map(id => ({
      id,
      workspace: 1,
      tab: id === 1 ? 10 : 11,
      cols: 80,
      rows: 24,
      agent: { provider: "codex", attention: "none", observation: { completed: 0, read: 0 } },
    })),
    conversations: [],
    headless_sessions: [],
  };
  const commands: any[] = [];
  const replies: (() => void)[] = [];
  const s: any = new Controller({
    request: transport(async (op, fields: any) => {
      if (op === "session.snapshot") return snapshot;
      commands.push(fields.command);
      await new Promise<void>(resolve => replies.push(resolve));
      return reply(fields.command);
    }).request,
  });
  s.receiveSnapshot(snapshot);
  /** Lets every reply go, including ones for requests the replies lead to. */
  const answer = async () => {
    let idle = false;
    void s.tasks.idle().then(() => (idle = true));
    while (!idle) {
      while (replies.length) replies.shift()!();
      await Bun.sleep(0);
    }
  };
  return { s, commands, answer };
}

test("a name saved on a slow daemon waits for it, and a second Enter doesn't fork twice", async () => {
  const { s, commands, answer } = slowDaemon();
  try {
    s.name_dialog = Dialog.init({ fork: 1 }, "copy");
    s.finishName(true);
    s.finishName(true);
    expect(commands).toEqual([{ "agent.fork": { target: 1, name: "copy" } }]);
    expect(s.name_dialog).not.toBeNull();
    await answer();
    expect(s.name_dialog).toBeNull();
    expect(commands).toHaveLength(1);
  } finally {
    viewer.close(s);
  }
});

test("a full input box still opens the field on a double-click and keeps Rename in the menu", async () => {
  const busy = (c: any) => (c["agent.rename"]?.name === undefined ? "AgentBusy" : undefined);
  const { s, twice } = renaming(busy);
  try {
    setSystemTime(new Date(1000));
    await twice({ agent: 1 });
    expect(s.inline_rename?.target).toBe(viewerRef.pane(s.machine.id, 1));
    s.closeInlineRename();
    await s.openAgentMenu(1, 0, 0);
    await s.settle();
    expect(s.tab_menu?.off.has("rename")).toBe(false);
  } finally {
    setSystemTime();
    viewer.close(s);
  }
  const { s: refused } = renaming(c => (c["agent.rename"]?.name === undefined ? "RenameUnavailable" : undefined));
  try {
    await refused.openAgentMenu(1, 0, 0);
    await refused.settle();
    expect(refused.tab_menu?.off.has("rename")).toBe(true);
  } finally {
    viewer.close(refused);
  }
});

test("a divider dragged over a slow daemon sends the latest ratio once the last one lands", async () => {
  const { s, commands, answer } = slowDaemon();
  try {
    const drag = { cancelled: false };
    for (const ratio of [0.3, 0.4, 0.5]) s.resizeSplit(drag, { target: 1, other: 2, ratio });
    expect(commands).toEqual([{ "split.ratio": { target: 1, other: 2, ratio: 0.3, expected: 4n } }]);
    await answer();
    expect(commands.map(c => c["split.ratio"].ratio)).toEqual([0.3, 0.5]);
  } finally {
    viewer.close(s);
  }
});

test("an agent menu opens once the daemon says what it allows, unless Esc came first", async () => {
  for (const escaped of [false, true]) {
    const { s, answer } = slowDaemon();
    try {
      s.openAgentMenu(1, 0, 0);
      expect(s.tab_menu).toBeNull();
      if (escaped) s.closeMenu();
      await answer();
      expect(s.tab_menu !== null).toBe(!escaped);
    } finally {
      viewer.close(s);
    }
  }
});

test("a pane still opening has the keyboard, and no pane shows focus until it arrives with what was typed", async () => {
  const { s, commands, answer } = slowDaemon();
  try {
    s.input_state.attached = true;
    s.focusPane(1);
    await s.input(bytes("\x02vls"));
    expect(Object.keys(commands[0])).toEqual(["pane.split"]);
    expect(s.openingFocus()).not.toBeNull();
    expect(s.pane(1).terminal.pending).toEqual([]);
    await answer();
    expect(s.openingFocus()).toBeNull();
    expect(s.focused()?.id).toBe(2);
    expect(Buffer.from(s.pane(2).terminal.pending).toString()).toBe("ls");
    expect(s.pane(1).terminal.pending).toEqual([]);
  } finally {
    viewer.close(s);
  }
});

test("Corgi's keys run at once while a pane opens", async () => {
  const { s, commands } = slowDaemon();
  try {
    s.input_state.attached = true;
    s.focusPane(1);
    await s.input(bytes("\x02v\x02q"));
    expect(Object.keys(commands[0])).toEqual(["pane.split"]);
    expect(s.input_state.attached).toBe(false);
  } finally {
    viewer.close(s);
  }
});

test("focus chosen while a pane opens takes the keyboard back; what was typed before still reaches the pane", async () => {
  const { s, answer } = slowDaemon();
  try {
    s.input_state.attached = true;
    s.focusPane(1);
    await s.input(bytes("\x02vab"));
    // Choosing the pane that had focus counts, though focus stays put.
    s.focusPane(1);
    await s.input(bytes("cd"));
    await answer();
    const pending = (id: number) => Buffer.from(s.pane(id).terminal.pending).toString();
    expect(s.focused()?.id).toBe(1);
    expect(pending(1)).toBe("cd");
    expect(pending(2)).toBe("ab");
  } finally {
    viewer.close(s);
  }
});

test("closing a pane still opening closes it as it arrives, and other pane actions wait for it", async () => {
  const { s, commands, answer } = slowDaemon();
  try {
    s.input_state.attached = true;
    s.focusPane(1);
    await s.input(bytes("\x02v\x02v"));
    expect(commands.filter(c => "pane.split" in c)).toHaveLength(1);
    expect(s.message).toBe(" The new pane is still opening");
    await s.input(bytes("\x02xls"));
    await answer();
    expect(commands.at(-1)).toEqual({ "pane.close": { target: 2 } });
    expect(Buffer.from(s.pane(1).terminal.pending).toString()).toBe("ls");
    expect(s.pane(2).terminal.pending).toEqual([]);
  } finally {
    viewer.close(s);
  }
});

test("a pane that fails to open drops what was typed for it and says why", async () => {
  const { s, answer } = slowDaemon(() => ({ err: "TooManyPanes" }));
  try {
    s.input_state.attached = true;
    s.focusPane(1);
    await s.input(bytes("\x02vls"));
    await answer();
    expect(s.message).toBe("TooManyPanes");
    expect(s.focused()?.id).toBe(1);
    expect(s.runtime.panes.flatMap((p: any) => p.terminal.pending)).toEqual([]);
  } finally {
    viewer.close(s);
  }
});

test("a launcher shortcut the daemon refuses says so instead of ending the viewer", async () => {
  const { s, answer } = slowDaemon(() => ({ err: "NoWorkspace" }));
  try {
    s.input_state.attached = true;
    s.focusPane(1);
    s.openLauncher(true);
    await s.input(bytes("t"));
    expect(s.agent_launcher).toBeNull();
    await answer();
    expect(s.message).toBe("NoWorkspace");
  } finally {
    viewer.close(s);
  }
});

/** One tab with panes 1 and 2 side by side. A split of pane 1 answers pane 3,
 * which snapshots show only once the daemon has made it. */
function splittingDaemon() {
  const pane = (id: number) => ({
    id,
    workspace: 1,
    tab: 10,
    cols: 40,
    rows: 24,
    agent: { provider: null, attention: "none", observation: { completed: 0, read: 0 } },
  });
  const workspace = (nodes: object[], revision: number) => ({
    id: 1,
    name: "one",
    cwd: "/tmp",
    model: { nodes, tabs: [{ id: 10, root: 0, title: "" }], revision },
  });
  const side = (first: number, second: number) => ({ split: { axis: "horizontal", first, second, ratio: 500 } });
  const before = {
    workspaces: [workspace([side(1, 2), { pane: 1 }, { pane: 2 }], 1)],
    panes: [pane(1), pane(2)],
    conversations: [],
    headless_sessions: [],
  };
  const after = {
    ...before,
    workspaces: [workspace([side(1, 2), side(3, 4), { pane: 2 }, { pane: 1 }, { pane: 3 }], 2)],
    panes: [pane(1), pane(2), pane(3)],
  };
  let made = false;
  const replies: (() => void)[] = [];
  const s: any = new Controller({
    request: transport(async op => {
      if (op === "session.snapshot") return made ? after : before;
      await new Promise<void>(resolve => replies.push(resolve));
      made = true;
      return { ok: true, result: { pane: 3 } };
    }).request,
  });
  s.receiveSnapshot(before);
  s.input_state.attached = true;
  s.width = 120;
  s.height = 40;
  s.focusPane(1);
  const answer = async () => {
    while (replies.length) replies.shift()!();
    await s.tasks.idle();
  };
  return { s, answer };
}

test("a pane that appears only once the daemon makes it takes focus and what was typed, and shows focus then", async () => {
  const { s, answer } = splittingDaemon();
  try {
    expect(s.frame()).toContain(render.divider_focused);
    await s.input(bytes("\x02vls"));
    // Nothing on screen claims the keyboard while the pane is on its way.
    expect(s.frame()).not.toContain(render.divider_focused);
    await answer();
    expect(s.focused()?.id).toBe(3);
    expect(Buffer.from(s.pane(3).terminal.pending).toString()).toBe("ls");
    expect(s.pane(1).terminal.pending).toEqual([]);
    expect(s.frame()).toContain(render.divider_focused);
  } finally {
    viewer.close(s);
  }
});

test("a pane opening on one machine gets its keys and its close there, whichever machine is shown", async () => {
  for (const close of [false, true]) {
    const { s, commands, answer } = slowDaemon();
    const home = s.machine,
      sent: unknown[] = [];
    const other = new Machine(
      {
        request: transport(async (op, fields: any) => {
          if (op === "session.snapshot") return pair();
          sent.push(fields.command);
          return { ok: true, result: {} };
        }).request,
      },
      "work",
      true,
    );
    s.adopt(other);
    s.receiveSnapshot(pair(), other);
    try {
      s.input_state.attached = true;
      s.focusPane(1);
      await s.input(bytes(close ? "\x02v\x02x" : "\x02vls"));
      s.switchMachine(other);
      await answer();
      await other.tasks.idle();
      expect(sent).toEqual([]);
      expect(other.runtime.panes.flatMap(p => p.terminal.pending)).toEqual([]);
      if (close) expect(commands.at(-1)).toEqual({ "pane.close": { target: 2 } });
      else expect(Buffer.from(home.runtime.pane(2)!.terminal.pending).toString()).toBe("ls");
    } finally {
      home.runtime.destroy();
      viewer.close(s);
    }
  }
});

test("a paste made while a pane opens is dropped, and typing still reaches the pane", async () => {
  const { s, answer } = slowDaemon();
  const clipboard = Object.assign(new hostClipboard.State(), { support: "on" });
  s.host.clipboard = clipboard;
  try {
    s.input_state.attached = true;
    s.focusPane(1);
    await s.input(bytes("\x02v\x1b[200~pasted\x1b[201~ls"));
    await s.pasteEvent("text/plain");
    expect(s.paste_target).toBeNull();
    await answer();
    expect(Buffer.from(s.pane(2).terminal.pending).toString()).toBe("ls");
    expect(s.pane(1).terminal.pending).toEqual([]);
  } finally {
    viewer.close(s);
  }
});

test("Esc typed for a pane opening reaches it, not the old pane's retry", async () => {
  const { s, commands, answer } = slowDaemon();
  try {
    s.input_state.attached = true;
    s.focusPane(1);
    const p = s.pane(1);
    p.agent.state = "working";
    p.agent.retry_at = Date.now() + 100_000;
    await s.input(bytes("\x02v\x1b"));
    // A lone Esc goes once the tick knows no sequence follows it.
    await s.input(s.input_parser.expire(s.input_parser.due()));
    await s.expireInput();
    await answer();
    expect(commands.some(c => "retry.cancel" in c)).toBe(false);
    expect(s.pane(2).terminal.pending).toEqual([27]);
  } finally {
    viewer.close(s);
  }
});

test("a wheel over the old pane scrolls it without taking the keyboard from a pane opening", async () => {
  const { s, answer } = splittingDaemon();
  try {
    await s.input(bytes("\x02v"));
    const place = s.layoutView().placements(s.area())[0];
    await s.input(bytes(`\x1b[<65;${place.rect.x + 3};${place.rect.y + 3}M`));
    await s.input(bytes("ls"));
    await answer();
    expect(Buffer.from(s.pane(3).terminal.pending).toString()).toBe("ls");
    expect(s.pane(1).terminal.pending).toEqual([]);
  } finally {
    viewer.close(s);
  }
});

test("a split ends copy mode, so keys for the new pane aren't read as copy-mode commands", async () => {
  const { s, answer } = splittingDaemon();
  try {
    s.copy_mode = true;
    await s.input(bytes("\x02vls"));
    expect(s.copy_mode).toBe(false);
    await answer();
    expect(Buffer.from(s.pane(3).terminal.pending).toString()).toBe("ls");
  } finally {
    viewer.close(s);
  }
});

test("the first agent launched in an empty workspace is shown once it opens", async () => {
  const empty = {
    workspaces: [{ id: 1, name: "one", cwd: "/tmp", model: { nodes: [], tabs: [], revision: 1 } }],
    panes: [],
    conversations: [],
    headless_sessions: [],
  };
  const full = {
    ...empty,
    workspaces: [
      {
        id: 1,
        name: "one",
        cwd: "/tmp",
        model: { nodes: [{ pane: 5 }], tabs: [{ id: 10, root: 0, title: "" }], revision: 2 },
      },
    ],
    panes: [
      {
        id: 5,
        workspace: 1,
        tab: 10,
        cols: 80,
        rows: 24,
        agent: { provider: "codex", attention: "none", observation: { completed: 0, read: 0 } },
      },
    ],
  };
  let made = false;
  const s: any = new Controller({
    request: transport(async op => {
      if (op === "session.snapshot") return made ? full : empty;
      made = true;
      return { ok: true, result: { pane: 5 } };
    }).request,
  });
  s.receiveSnapshot(empty);
  try {
    await s.launchAgent("codex", "", " Signed in");
    await s.tasks.idle();
    expect(s.launched).toBe(5);
    expect(s.focused()?.id).toBe(5);
    expect(s.message).toBe(" Signed in");
  } finally {
    viewer.close(s);
  }
});

test("YOLO flips at once, holds through a refresh until the daemon has it, and a quick second press turns it back", async () => {
  const { s, sent } = withWork();
  try {
    s.toggleLauncherYolo(work);
    expect(s.agent_launcher.yoloOf(work)).toBe(true);
    // The launcher's refresh from what the daemon last said keeps the value on its way.
    s.syncLauncherYolo(s.agent_launcher);
    expect(s.agent_launcher.yoloOf(work)).toBe(true);
    s.toggleLauncherYolo(work);
    expect(s.agent_launcher.yoloOf(work)).toBe(false);
    await s.settle();
    expect(sent.filter(c => "agent.yolo" in c).map(c => c["agent.yolo"].enabled)).toEqual([true, false]);
    expect(s.agent_launcher.yoloOf(work)).toBe(false);
    // Once both are answered, the launcher shows what the daemon says again.
    expect(s.yolo_pending.size).toBe(0);
    s.runtime.account_yolo = ["/accounts/work"];
    s.syncLauncherYolo(s.agent_launcher);
    expect(s.agent_launcher.yoloOf(work)).toBe(true);
  } finally {
    viewer.close(s);
  }
});

test("an acknowledged inventory YOLO toggle survives a launcher sync", async () => {
  const { s, sent } = withWork();
  try {
    await s.settle();
    s.machine.profiles.data = {
      accounts: [
        { row: work, folder: "/accounts/work", suggest: "work", options: { flags: "", env: [] }, yolo: false },
      ],
      removed: [],
    };
    s.syncLauncherYolo(s.agent_launcher);
    s.toggleLauncherYolo(work);
    await s.settle();
    expect(sent.some(c => c["agent.yolo"]?.enabled)).toBe(true);
    s.syncLauncherYolo(s.agent_launcher);
    expect(s.agent_launcher.yoloOf(work)).toBe(true);
  } finally {
    viewer.close(s);
  }
});
test("a launcher reopened while a YOLO change is on its way shows it, so the next press turns it back", async () => {
  const { s, sent } = withWork();
  try {
    s.toggleLauncherYolo(work);
    s.closeMenu();
    s.openLauncher(true);
    expect(s.agent_launcher.yoloOf(work)).toBe(true);
    s.toggleLauncherYolo(work);
    await s.settle();
    expect(sent.filter(c => "agent.yolo" in c).map(c => c["agent.yolo"].enabled)).toEqual([true, false]);
  } finally {
    viewer.close(s);
  }
});

test("a YOLO change the daemon refuses goes back to what it has", async () => {
  const { s } = recording(folders("/src/app"), c => ("agent.yolo" in c ? "Busy" : undefined));
  try {
    s.openLauncher(true);
    s.toggleLauncherYolo("claude");
    expect(s.agent_launcher.yoloOf("claude")).toBe(true);
    await s.settle();
    expect(s.agent_launcher.yoloOf("claude")).toBe(false);
    expect(s.message).toBe("Busy");
  } finally {
    viewer.close(s);
  }
});

test("a terminal launched while its worktree is added opens in the workspace it was asked for", async () => {
  let added!: () => void;
  const commands: any[] = [];
  const s: any = new Controller({
    request: transport(async (op, fields: any) => {
      if (op === "worktree.add") await new Promise<void>(resolve => (added = resolve));
      if (op !== "session.command") return pair();
      commands.push(fields.command);
      return { ok: true, result: { pane: 1 } };
    }).request,
  });
  s.receiveSnapshot(pair());
  s.input_state.attached = true;
  try {
    s.switchWorkspace(1);
    s.openLauncher(true);
    s.agent_launcher.worktree.planned = { branch: "b", base: "main", base_name: "main", path: "/a/b" };
    await s.input(bytes("t"));
    // Input carries on while Git adds the worktree.
    s.closeMenu();
    s.switchWorkspace(2);
    added();
    await s.settle();
    expect(commands).toEqual([{ "pane.create": { workspace: 1, cwd: "/a/b", command: null, title: "" } }]);
    expect(s.current().id).toBe(2);
  } finally {
    viewer.close(s);
  }
});

test("a pane takes one paste at a time by every way a paste comes, says so, and typing still goes", async () => {
  const { s, answer } = slowDaemon();
  try {
    s.input_state.attached = true;
    s.focusPane(1);
    const terminal = s.pane(1).terminal,
      pending = () => Buffer.from(terminal.pending).toString();
    await s.input(bytes("\x1b[200~one\x1b[201~x\x1b[200~two\x1b[201~y"));
    expect(pending()).toBe("onexy");
    expect(s.message).toBe(" Still sending the last paste; paste again once it lands");
    s.clipboard = "three";
    await s.perform({ name: "paste" });
    s.pasteText({ pane: 1 }, "four");
    expect(pending()).toBe("onexy");
    // Once the daemon has it, the next paste goes.
    const sent = terminal.flush();
    await answer();
    await sent;
    s.pasteText({ pane: 1 }, "five");
    expect(pending()).toBe("five");
  } finally {
    viewer.close(s);
  }
});

test("while a pane's input waits, only hovers give way: clicks, drags and the wheel reach it whole", async () => {
  const s: any = new Controller(transport(async () => ({ ok: true })));
  s.width = 100;
  s.height = 30;
  s.sidebar_open = false;
  s.input_state.attached = true;
  const snapshot = folders("/tmp");
  Object.assign(snapshot.panes[0], { cols: 100, rows: 29 });
  s.receiveSnapshot(snapshot);
  const source = new NativeTerminal(100, 29);
  try {
    // A program that tracks every motion, reported as SGR.
    source.feed("\x1b[?1003h\x1b[?1006h");
    s.runtime.pane(1).terminal.receive(source.surface(1));
    s.frame();
    const place = s.layoutView().placements(s.area())[0].rect;
    const at = (button: number, x: number, release = false) =>
      `\x1b[<${button};${place.x + x + 1};${place.y + 3}${release ? "m" : "M"}`;
    const reports = () =>
      [
        ...Buffer.from(s.runtime.pane(1).terminal.pending)
          .toString()
          .matchAll(/\x1b\[<(\d+);(\d+);\d+([Mm])/g),
      ].map(([, button, x, kind]) => `${button}@${Number(x) - 1}${kind}`);
    await s.input(bytes(at(35, 1) + at(35, 2) + at(35, 3)));
    expect(reports()).toEqual(["35@3M"]);
    await s.input(bytes(at(0, 3) + at(32, 4) + at(32, 5) + at(32, 6) + at(0, 6, true) + at(64, 6) + at(64, 6)));
    expect(reports()).toEqual(["35@3M", "0@3M", "32@4M", "32@5M", "32@6M", "0@6m", "64@6M", "64@6M"]);
  } finally {
    source.destroy();
    viewer.close(s);
  }
});

test("input that came while its machine dropped it reaches no pane, pairing presses with releases", async () => {
  const s: any = new Controller(transport(async () => ({ ok: true })));
  s.width = 100;
  s.height = 30;
  s.sidebar_open = false;
  s.input_state.attached = true;
  s.receiveSnapshot({
    workspaces: [
      {
        id: 1,
        name: "one",
        cwd: "/tmp",
        model: { nodes: [{ pane: 1 }], tabs: [{ id: 1, root: 0, title: "" }], revision: 0 },
      },
    ],
    panes: [
      {
        id: 1,
        workspace: 1,
        tab: 1,
        cols: 100,
        rows: 29,
        agent: { provider: null, attention: "none", observation: { completed: 0, read: 0 } },
      },
    ],
    conversations: [],
    headless_sessions: [],
  });
  const source = new NativeTerminal(100, 29);
  try {
    source.feed("\x1b[?1003h\x1b[?1006h");
    s.runtime.pane(1).terminal.receive(source.surface(1));
    s.frame();
    const place = s.layoutView().placements(s.area())[0].rect;
    const at = (button: number, x: number, release = false) =>
      `\x1b[<${button};${place.x + x + 1};${place.y + 3}${release ? "m" : "M"}`;
    const terminal = s.runtime.pane(1).terminal,
      pane = s.runtime.pane(1);
    const take = () => {
      const text = Buffer.from(terminal.pending).toString();
      terminal.pending = [];
      return text;
    };
    const dropped = (text: string) => s.input(bytes(text), () => true, true);
    pane.agent.attention = "needs_input";
    await dropped("y" + at(35, 1));
    expect(take()).toBe("");
    // A key that never reached the agent doesn't answer it.
    expect(pane.agent.attention).toBe("needs_input");
    await s.input(bytes("pwd"));
    expect(take()).toBe("pwd");
    // A press that went keeps its drag and release; one dropped drops them.
    await s.input(bytes(at(0, 3)));
    await dropped(at(32, 4) + at(0, 4, true));
    expect(
      [...take().matchAll(/\x1b\[<(\d+);(\d+);\d+([Mm])/g)].map(([, b, x, k]) => `${b}@${Number(x) - 1}${k}`),
    ).toEqual(["0@3M", "32@4M", "0@4m"]);
    await dropped(at(0, 5));
    await s.input(bytes(at(32, 6) + at(0, 6, true)));
    expect(take()).toBe("");
    // A paste goes or is dropped whole, as its start was.
    await dropped("\x1b[200~one");
    await s.input(bytes(" two\x1b[201~\x1b[200~three"));
    await s.input(bytes(" four\x1b[201~"));
    expect(take()).toBe("three four");
  } finally {
    source.destroy();
    viewer.close(s);
  }
});

test("a paste cut off by an input reset, or failing part-way, never leaves its pane refusing pastes", async () => {
  const { s, answer } = slowDaemon();
  try {
    s.input_state.attached = true;
    s.focusPane(1);
    const terminal = s.pane(1).terminal,
      text = () => Buffer.from(terminal.pending).toString();
    // Its end never comes: the viewer gave up the input it was in, and the
    // paste, none of which had gone, goes not at all.
    await s.input(bytes("x\x1b[200~par"));
    s.cancelInput();
    expect(text()).toBe("x");
    expect(terminal.pasting()).toBe(false);
    // The stream still owns the cancelled paste until its terminator arrives.
    await s.input(bytes("ignored\x02c\r\x1b[201~"));
    expect(text()).toBe("x");
    terminal.pending = [];
    // Too big to fit, a paste goes whole or not at all, and ends either way.
    s.clipboard = "x".repeat(1024 * 1024 + 1);
    await expect(s.perform({ name: "paste" })).rejects.toThrow("InputBackpressure");
    expect(terminal.pending).toEqual([]);
    expect(terminal.pasting()).toBe(false);
    // Failing part-way, the rest of the paste is dropped up to its end, and
    // what follows is read as usual.
    const full = new Array(1024 * 1024 - 2).fill(97);
    terminal.pending = [...full];
    await expect(s.input(bytes("\x1b[200~four\x1b[201~ls"))).rejects.toThrow("InputBackpressure");
    expect(text().slice(full.length)).toBe("ls");
    expect(s.input_state.paste).toBeNull();
    // When its end comes in later input, what comes before it is never typed.
    terminal.pending = [...full, 97];
    await expect(s.input(bytes("\x1b[200~fo"))).rejects.toThrow("InputBackpressure");
    terminal.pending = [];
    await s.input(bytes("ur\nrm -rf x\x1b[201~ls"));
    expect(text()).toBe("ls");
    await answer();
    s.pasteText({ pane: 1 }, "five");
    expect(text()).toBe("lsfive");
  } finally {
    viewer.close(s);
  }
});

test("through the viewer's routing, a workspace name's double-click renames and a click in its field stays there", async () => {
  const { s, rect } = renaming();
  // As the viewer routes a click: workspace drags first, the rest as input.
  const click = async (x: number, y: number) => {
    for (const release of [false, true])
      if (!s.workspaceDragInput(x, y, 0, release))
        await s.input(bytes(`\x1b[<0;${x + 1};${y + 1}${release ? "m" : "M"}`));
  };
  try {
    setSystemTime(new Date(1000));
    const at = rect({ workspace: 2 });
    await click(at.x, at.y);
    await click(at.x, at.y);
    expect(s.inline_rename?.target).toBe(viewerRef.workspace(s.machine.id, 2));
    expect(s.workspaceDragInput(at.x + 1, at.y, 0, false)).toBe(false);
  } finally {
    setSystemTime();
    viewer.close(s);
  }
});

test.each([1, 2])(
  "through the viewer's routing, workspace %i's message line interrupts its rename double-click",
  async workspace => {
    const { s, rect } = renaming();
    const click = async (x: number, y: number) => {
      for (const release of [false, true])
        if (!s.workspaceDragInput(x, y, 0, release))
          await s.input(bytes(`\x1b[<0;${x + 1};${y + 1}${release ? "m" : "M"}`));
    };
    try {
      setSystemTime(new Date(1000));
      const at = rect({ workspace });
      await click(at.x, at.y);
      await click(at.x, at.message_y);
      await click(at.x, at.y);
      expect(s.inline_rename).toBeNull();
      await click(at.x + 1, at.y);
      expect(s.inline_rename?.target).toBe(viewerRef.workspace(s.machine.id, workspace));
    } finally {
      setSystemTime();
      viewer.close(s);
    }
  },
);

test("a press after a drag on a workspace's name starts no rename", async () => {
  const { s, rect } = renaming();
  try {
    setSystemTime(new Date(1000));
    const at = rect({ workspace: 2 });
    expect(s.workspaceDragInput(at.x, at.y, 0, false)).toBe(true);
    expect(s.workspaceDragInput(at.x + 1, at.y, 32, false)).toBe(true);
    expect(s.workspaceDragInput(at.x, at.y, 32, false)).toBe(true);
    expect(s.workspaceDragInput(at.x, at.y, 0, true)).toBe(true);
    expect(s.workspaceDragInput(at.x, at.y, 0, false)).toBe(true);
    expect(s.inline_rename).toBeNull();
  } finally {
    setSystemTime();
    viewer.close(s);
  }
});

test("closing the workspace shown settles on the next, unless the user went elsewhere; closing another leaves the view", async () => {
  for (const moved of [false, true]) {
    let closed = false,
      release!: () => void;
    const after = { ...pair(), workspaces: pair().workspaces.filter(w => w.id !== 1), panes: [pair().panes[2]] };
    const s: any = new Controller({
      request: transport(async op => {
        if (op === "session.snapshot") return closed ? after : pair();
        await new Promise<void>(resolve => (release = resolve));
        closed = true;
        return { ok: true, result: {} };
      }).request,
    });
    try {
      s.receiveSnapshot(pair());
      s.switchWorkspace(1);
      s.closeWorkspace(1, false);
      if (moved) s.switchWorkspace(2);
      const settle = spyOn(s, "switchWorkspace");
      release();
      await s.settle();
      expect(s.current().id).toBe(2);
      // The settling switch reveals and visits the workspace landed on.
      expect(settle.mock.calls).toEqual(moved ? [] : [[2]]);
    } finally {
      viewer.close(s);
    }
  }
  const { s } = recording(pair());
  try {
    s.switchWorkspace(1);
    const settle = spyOn(s, "switchWorkspace");
    s.closeWorkspace(2, false);
    await s.settle();
    expect(settle).not.toHaveBeenCalled();
  } finally {
    viewer.close(s);
  }
});

test("a delayed command refreshes its owning machine after the viewer switches", async () => {
  const pending = Promise.withResolvers<unknown>();
  let reads = 0;
  const first = new Machine(
    transport(async op => {
      if (op === "session.command") return pending.promise;
      if (op === "session.snapshot") {
        reads++;
        return folders("/updated");
      }
      throw Error("UnexpectedRequest");
    }),
  );
  const second = new Machine(
    transport(async () => {
      throw Error("WrongMachine");
    }),
    "work",
    true,
  );
  const s: any = new Controller(first);
  s.adopt(second);
  s.receiveSnapshot(folders("/local"));
  s.receiveSnapshot(folders("/remote"), second);
  try {
    s.command({ "pane.rename": { target: 1, name: "renamed" } });
    s.switchMachine(second);
    pending.resolve({ ok: true, result: { pane: 1 } });
    await first.tasks.idle();
    expect(reads).toBe(1);
    expect(first.runtime.workspaces.items[0].cwd).toBe("/updated");
    expect(s.current().cwd).toBe("/remote");
  } finally {
    first.runtime.destroy();
    viewer.close(s);
  }
});

test("Manual keeps same-numbered agents on different machines distinct", () => {
  const s = controller();
  const other = workMachine();
  s.adopt(other);
  const snapshot = (cwd: string) => {
    const value = folders(cwd);
    value.panes[0].agent.provider = "codex" as any;
    return value;
  };
  s.receiveSnapshot(snapshot("/local"));
  s.receiveSnapshot(snapshot("/remote"), other);
  s.prefs.sidebar_render = "dual_all";
  s.prefs.sidebar_sorts = { dual_all: "manual" };
  const chosen: unknown[] = [];
  s.onMachine = (machine: Machine, focus: unknown) => chosen.push([machine.name, focus]);
  try {
    const agents = s.agentEntries().filter((e: sidebar.Entry) => sidebar.isAgent(e.target));
    const ids = [viewerRef.pane(s.machine.id, 1), viewerRef.pane(other.id, 1)];
    expect(agents.map((e: sidebar.Entry) => e.target)).toEqual(ids);
    s.selectAgent(agents[1].target);
    expect(chosen).toEqual([["work", { pane: 1 }]]);
    const local = s.machine;
    s.switchMachine(other);
    expect(
      s
        .agentEntries()
        .filter((e: sidebar.Entry) => sidebar.isAgent(e.target))
        .map((e: sidebar.Entry) => e.target),
    ).toEqual(ids);
    s.selectAgent(agents[0].target);
    expect(chosen.at(-1)).toEqual([local.name, { pane: 1 }]);
  } finally {
    other.runtime.destroy();
    viewer.close(s);
  }
});

test("remote sign-in asks its daemon and never starts a local account process", async () => {
  const calls: [string, unknown][] = [];
  const s: any = new Controller(
    new Machine(
      transport(async (op, fields) => {
        calls.push([op, fields]);
        return op === "account.signin.sync" ? { state: null } : {};
      }),
      "work",
      true,
    ),
  );
  const local = spyOn(signin.Signin.prototype, "open").mockRejectedValue(Error("LocalSignin"));
  s.receiveSnapshot(folders("/remote"));
  try {
    s.openSignin((host: signin.Host) => s.remoteSignin("claude", "", true, host));
    await Bun.sleep(1);
    expect(local).not.toHaveBeenCalled();
    expect(calls.find(([op]) => op === "account.signin.open")?.[1]).toMatchObject({
      provider: "claude",
      cwd: "/remote",
      add: true,
    });
    expect(s.signin).not.toBeNull();
  } finally {
    viewer.close(s);
    local.mockRestore();
  }
});

test("a remote resource card sends signals and pane navigation to its owner", async () => {
  const s = controller(),
    calls: unknown[] = [];
  const other = new Machine(
    transport(async (op, fields) => {
      calls.push([op, fields]);
      return { ok: true };
    }),
    "work",
    true,
  );
  s.adopt(other);
  s.receiveSnapshot(folders("/local"));
  s.receiveSnapshot(folders("/remote"), other);
  const process = { pid: 42, start: 7n, name: "cat", pane: 1, cpu: 0 };
  const key = s.workspaceRef(1, other);
  other.runtime.resources.workspaces = [{ id: 1, known: true, processes: [process] }] as any;
  const chosen: unknown[] = [];
  s.onMachine = (machine: Machine, focus: unknown) => chosen.push([machine.name, focus]);
  try {
    await s.perform({ name: "resources", value: s.workspaceRef(1, other) });
    expect(s.resource_card.workspace).toBe(key);
    expect(s.resource_card.pinned).toBe(true);
    expect(s.machine).not.toBe(other);
    expect(s.resourceDetail()).toBe(key);
    s.resource_card.update({ id: key, known: true, processes: [process] }, false);
    s.resource_card.pin({ pid: 42, start: "7" });
    await s.signalProcesses("term");
    expect(calls).toEqual([]);
    await s.signalProcesses("term");
    expect(calls).toEqual([["process.signal", { workspace: 1, pid: 42, start: 7n, signal: "term" }]]);
    await s.perform({ name: "resource-go" });
    expect(chosen).toEqual([["work", { pane: 1 }]]);
  } finally {
    other.runtime.destroy();
    viewer.close(s);
  }
});

test("switching machines during an awaited key discards the old batch's tail", async () => {
  const s = controller(),
    pending = Promise.withResolvers<void>();
  const other = workMachine();
  s.adopt(other);
  s.receiveSnapshot(folders("/local"));
  s.receiveSnapshot(folders("/remote"), other);
  s.input_state.attached = true;
  const sent: [string, number][] = [];
  s.key = async (byte: number) => {
    sent.push([s.machine.name, byte]);
    if (byte === 97) await pending.promise;
  };
  try {
    const batch = s.input(bytes("ab"));
    s.switchMachine(other);
    await s.input(bytes("c"));
    pending.resolve();
    await batch;
    expect(sent).toEqual([
      ["local", 97],
      ["work", 99],
    ]);
    expect(s.input_parser.due()).toBe(Infinity);
  } finally {
    pending.resolve();
    other.runtime.destroy();
    viewer.close(s);
  }
});

test.each([false, true])("stale input cannot enter the selected machine's buffer (dropped: %s)", async dropped => {
  const s = controller(),
    local = s.machine,
    other = new Machine(
      transport(async () => ({})),
      "work",
      true,
    );
  s.receiveSnapshot(folders("/local"));
  s.adopt(other);
  s.receiveSnapshot(folders("/remote"), other);
  s.input_state.attached = true;
  try {
    s.switchMachine(other);
    await s.input(bytes("stale"), () => s.machine === local, dropped);
    expect(other.runtime.pane(1)!.terminal.pending).toEqual([]);
    expect(s.input_state.active).toBe(false);
    await s.expireInput();
    await s.input(bytes("fresh"));
    expect(Buffer.from(other.runtime.pane(1)!.terminal.pending).toString()).toBe("fresh");
    expect(local.runtime.pane(1)!.terminal.pending).toEqual([]);
  } finally {
    other.runtime.destroy();
    viewer.close(s);
  }
});

test.each(["local", "work"])(
  "unheld motion along %s workspace names keeps the double-click with multiple machines",
  async name => {
    const s = controller(),
      local = s.machine,
      remote = new Machine(
        transport(async () => pair()),
        "work",
        true,
      );
    s.height = 60;
    s.receiveSnapshot(pair());
    s.adopt(remote);
    s.receiveSnapshot(pair(), remote);
    s.input_state.attached = true;
    try {
      setSystemTime(new Date(1000));
      if (name === "work") s.switchMachine(remote);
      const at = s.sidebarView(s.sidebarEntries()).fieldRect(s.workspaceRef(1), s.workspaceRows());
      const press = async (x: number) => {
        await s.input(bytes(`\x1b[<0;${x + 1};${at.y + 1}M\x1b[<0;${x + 1};${at.y + 1}m`));
      };
      await press(at.x);
      await s.input(bytes(`\x1b[<35;${at.x + 2};${at.y + 1}M`));
      await press(at.x + 1);
      expect(s.inline_rename?.target).toBe(viewerRef.workspace(s.machine.id, 1));
    } finally {
      setSystemTime();
      s.switchMachine(local);
      remote.runtime.destroy();
      viewer.close(s);
    }
  },
);

test("remote workspace renaming uses its row below the machine header and keeps failed names on their machine", () => {
  const s = controller(),
    local = s.machine,
    remote = new Machine(
      transport(async () => pair()),
      "work",
      true,
    );
  s.height = 60;
  s.receiveSnapshot(pair());
  s.adopt(remote);
  s.receiveSnapshot(pair(), remote);
  try {
    local.remembered_names.set(1, "local draft");
    s.switchMachine(remote);
    expect(s.remembered_names.size).toBe(0);
    s.remembered_names.set(1, "remote draft");
    expect(s.beginInlineRename(s.workspaceRef(1))).toBe(true);
    const rows = s.workspaceRows(),
      target = s.workspaceRef(1, remote),
      view = s.sidebarView(s.sidebarEntries()),
      rect = view.fieldRect(target, rows);
    expect(view.rename?.target).toEqual(target);
    expect(view.hit(rect!.x, rect!.y)).toEqual({
      tag: "workspace",
      workspace: rows.findIndex((row: sidebar.WorkspaceEntry) => row.id === target),
    });
    expect(s.frame()).toContain("/a");
    expect(s.inline_rename?.target).toBe(viewerRef.workspace(s.machine.id, 1));
    s.switchMachine(local);
    expect(s.inline_rename).toBeNull();
    expect(s.remembered_names.get(1)).toBe("local draft");
    expect(remote.remembered_names.get(1)).toBe("remote draft");
  } finally {
    s.switchMachine(local);
    remote.runtime.destroy();
    viewer.close(s);
  }
});

test.each(["probe", "save"])(
  "a slow remote rename %s leaves input processing free and cannot change another machine",
  async mode => {
    const pending = Promise.withResolvers<void>(),
      commands: unknown[] = [],
      s = controller(),
      local = s.machine,
      remote = new Machine(
        transport(async (op, fields: any) => {
          if (op !== "session.command") return pair();
          commands.push(fields.command);
          await pending.promise;
          return mode === "probe" ? { result: { pane: 1 } } : { err: "AgentBusy" };
        }),
        "work",
        true,
      );
    s.receiveSnapshot(pair());
    s.adopt(remote);
    s.receiveSnapshot(pair(), remote);
    s.input_state.attached = true;
    try {
      s.switchMachine(remote);
      if (mode === "probe") {
        const at = s.sidebarView(s.sidebarEntries()).fieldRect(viewerRef.pane(s.machine.id, 1), s.workspaceRows());
        for (let i = 0; i < 2; i++)
          await s.input(bytes(`\x1b[<0;${at.x + 1};${at.y + 1}M\x1b[<0;${at.x + 1};${at.y + 1}m`));
      } else {
        expect(s.beginInlineRename(viewerRef.pane(s.machine.id, 1))).toBe(true);
        await s.input(bytes("\x03remote name\r"));
        expect(s.inline_rename.saving).toBe(true);
      }
      expect(commands).toHaveLength(1);
      s.switchMachine(local);
      expect(s.inline_rename).toBeNull();
      local.remembered_names.set(1, "local draft");
      pending.resolve();
      await remote.tasks.idle();
      expect(s.machine).toBe(local);
      expect(s.inline_rename).toBeNull();
      expect(local.remembered_names.get(1)).toBe("local draft");
      expect(remote.remembered_names.size).toBe(0);
    } finally {
      pending.resolve();
      await remote.tasks.idle();
      s.switchMachine(local);
      remote.runtime.destroy();
      viewer.close(s);
    }
  },
);

test("Escape cancels an agent rename probe before its slow reply opens the field", async () => {
  const { s, commands, answer } = slowDaemon();
  try {
    s.doubleClickAgent(1);
    expect(commands).toEqual([probe(1)]);
    await s.key(27);
    await answer();
    expect(s.inline_rename).toBeNull();
  } finally {
    await answer();
    viewer.close(s);
  }
});

test("remote management reads options from its daemon and refreshes a saved configuration", async () => {
  const local = spyOn(accounts, "launchOptions").mockImplementation(() => {
    throw Error("LocalAccountRead");
  });
  let settings = { flags: "--remote", env: [] as [string, string][], model: "remote-model" };
  const asked: string[] = [];
  const snapshot = folders("/remote");
  const remote = new Machine(
    transport(async (op, fields: any) => {
      asked.push(op);
      if (op === "launcher.catalog")
        return {
          agents: [],
          data: {
            accounts: [{ row: "claude", folder: "/remote/.claude", suggest: "Remote", options: settings }],
            removed: [],
          },
        };
      if (op === "session.snapshot") return snapshot;
      if (op === "session.command") {
        settings = { ...settings, ...fields.command["agent.launcher.configure"] };
        return { result: {} };
      }
      return {};
    }),
    "remote",
    true,
  );
  const s: any = new Controller(remote);
  s.receiveSnapshot(snapshot);
  s.launch_previews.preview = agentLauncher.preview({
    pending: false,
    installed: byProvider(p => p === "claude"),
    options: { claude: { signed_in: true } },
  });
  try {
    s.openLauncher(true);
    await remote.tasks.idle();
    await s.pollLauncher(false);
    await s.openManager();
    expect(s.agent_launcher.managing).toBe(true);
    const model = s.agent_launcher.manageModel(),
      a = model.agents.find((a: agentManager.Agent) => a.provider === "claude");
    expect(model.options(a)).toEqual(settings);
    expect(model.folder("claude", "")).toBe("/remote/.claude");
    await s.manageAction({ kind: "model", agent: a, model: "updated-model", effort: "high" });
    await s.pollLauncher(false);
    await remote.tasks.idle();
    await s.pollLauncher(false);
    expect(s.agent_launcher.manageModel().options(a).model).toBe("updated-model");
    expect(asked.filter(op => op === "launcher.catalog")).toHaveLength(2);
    expect(local).not.toHaveBeenCalled();
  } finally {
    local.mockRestore();
    viewer.close(s);
  }
});

test.each(["before", "after"])(
  "a preview pushed %s the catalog reply refreshes the open launcher's saved model name",
  async order => {
    const cwd = "/remote",
      model = "custom-agy-model",
      first = Promise.withResolvers<void>(),
      message = (pending: boolean) => ({ type: "agent.preview", cwd, preview: { pending } });
    let reads = 0,
      model_name = "",
      push!: (event: protocol.Event) => void;
    const connection = transport(async op => {
      if (op === "agent.subscribe") return message(true);
      if (op !== "launcher.catalog") return {};
      const account = {
        row: "antigravity",
        folder: cwd,
        suggest: "Antigravity",
        options: { model, flags: "", env: [] },
        model_name,
      };
      if (++reads === 1) await first.promise;
      return { agents: [], data: { accounts: [account], removed: [] } };
    });
    connection.onEvent = listener => {
      push = listener;
      return () => {};
    };
    const s: any = new Controller(connection);
    const finishFirstRead = async () => {
      first.resolve();
      await s.machine.tasks.idle();
      await s.pollLauncher(false);
    };
    try {
      s.receiveSnapshot(folders(cwd));
      s.launch_previews.connect(connection);
      s.openLauncher(true);
      await s.pollLauncher(false);
      if (order === "after") {
        await finishFirstRead();
        expect(s.agent_launcher.modelCell("antigravity").name).toBe(model);
      }
      model_name = "Custom Antigravity Model";
      push(protocol.event(message(false))!);
      await s.pollLauncher(false);
      if (order === "before") await finishFirstRead();
      await s.machine.tasks.idle();
      await s.pollLauncher(false);
      expect(s.agent_launcher.modelCell("antigravity").name).toBe(model_name);
      expect(reads).toBe(2);
    } finally {
      first.resolve();
      await s.machine.tasks.idle();
      viewer.close(s);
    }
  },
);

test.each(["model", "configure"])(
  "reopening settings after %s waits for a fresh catalog, including an older reply in flight",
  async kind => {
    let settings = { flags: "--old", env: [["SETTING", "old"]] as [string, string][], model: "old-model" };
    let reads = 0;
    const stale = Promise.withResolvers<void>(),
      fresh = Promise.withResolvers<void>(),
      snapshot = folders("/remote");
    const machine = new Machine(
      transport(async (op, fields: any) => {
        if (op === "session.snapshot") return snapshot;
        if (op === "launcher.catalog") {
          const options = structuredClone(settings),
            read = ++reads;
          if (read === 2) await stale.promise;
          if (read === 3) await fresh.promise;
          return {
            agents: [],
            data: { accounts: [{ row: "claude", folder: "/remote/.claude", suggest: "Remote", options }], removed: [] },
          };
        }
        if (op === "session.command") {
          const patch = { ...fields.command["agent.launcher.configure"] };
          if (patch.effort === "default") delete patch.effort;
          settings = { ...settings, ...patch, env: patch.env ? Object.entries(JSON.parse(patch.env)) : settings.env };
          return { result: {} };
        }
        return {};
      }),
      "remote",
      true,
    );
    const s: any = new Controller(machine);
    s.receiveSnapshot(snapshot);
    s.updateLaunchPreview = () => {};
    s.launch_previews.cwd = "/remote";
    s.launch_previews.preview = agentLauncher.preview({
      pending: false,
      installed: byProvider(p => p === "claude"),
      options: { claude: { signed_in: true } },
    });
    try {
      s.openLauncher(true);
      await machine.tasks.idle();
      await s.pollLauncher(false);
      await s.openManager();
      const launch = s.agent_launcher,
        manager = launch.manager;
      const agent = launch.manageModel().agents.find((a: agentManager.Agent) => a.provider === "claude");
      s.readProfiles(true);
      expect(reads).toBe(2);
      await s.manageAction(
        kind === "model"
          ? { kind, agent, model: "new-model", effort: "high" }
          : { kind, agent, name: "New", options: { model: "new-model", flags: "--new", env: [["SETTING", "new"]] } },
      );
      const reopen = () => {
        manager.open(agentManager.agentKey("claude", ""));
        expect(manager.selected(launch.manageModel())?.kind).toBe("agent");
        manager.key(101, launch.manageModel());
      };
      reopen();
      expect(manager.page).toBe("list");
      stale.resolve();
      await machine.tasks.idle();
      await s.pollLauncher(false);
      expect(reads).toBe(3);
      reopen();
      expect(manager.page).toBe("list");
      fresh.resolve();
      await machine.tasks.idle();
      await s.pollLauncher(false);
      reopen();
      expect(manager.page).toBe("agent");
      expect(manager.agent_form.options().model).toBe("new-model");
      expect(manager.agent_form.options().flags).toBe(settings.flags);
      expect(manager.agent_form.options().env).toEqual(settings.env);
      await s.manageAction({ kind: "configure", agent, name: "Rename only", options: manager.agent_form.options() });
      expect(settings.model).toBe("new-model");
      expect(settings.flags).toBe(kind === "configure" ? "--new" : "--old");
      expect(settings.env).toEqual([["SETTING", kind === "configure" ? "new" : "old"]]);
    } finally {
      stale.resolve();
      fresh.resolve();
      await machine.tasks.idle();
      viewer.close(s);
    }
  },
);

test("model catalogs belong to the selected machine even when account paths match", async () => {
  const home = new Machine(transport(async () => ({ models: [{ id: "local", name: "Local" }] })));
  const away = new Machine(
    transport(async () => ({ models: [{ id: "remote", name: "Remote" }] })),
    "remote",
    true,
  );
  const s: any = new Controller(home);
  s.receiveSnapshot(folders("/same"));
  s.receiveSnapshot(folders("/same"), away);
  try {
    const here = s.model_cache.get("claude", "/same/account", "/same");
    await Bun.sleep(0);
    expect(here.values[0].id).toBe("local");
    s.switchMachine(away);
    const there = s.model_cache.get("claude", "/same/account", "/same");
    await Bun.sleep(0);
    expect(there.values[0].id).toBe("remote");
  } finally {
    viewer.close(s);
    home.runtime.destroy();
  }
});

test("coalesced wheel bursts scroll panes and the sidebar by the full delta and forward every tick to mouse apps", async () => {
  const s = controller();
  s.width = 120;
  s.height = 30;
  s.input_state.attached = true;
  const ids = Array.from({ length: 20 }, (_, i) => i + 1);
  s.receiveSnapshot({
    workspaces: [
      {
        id: 1,
        name: "work",
        cwd: "/work",
        model: {
          nodes: ids.map(pane => ({ pane })),
          tabs: ids.map((id, root) => ({ id, root, title: `a${id}` })),
          revision: 0,
        },
      },
    ],
    panes: ids.map(id => ({
      id,
      workspace: 1,
      tab: id,
      cols: 92,
      rows: 29,
      label: `a${id}`,
      cwd: "/work",
      agent: { provider: "claude", state: "idle", observation: { completed: 0, read: 0 } },
    })),
    conversations: [],
    headless_sessions: [],
  });
  try {
    // Sidebar agent list wheel burst: 4 identical wheel-down ticks advance offset by 4.
    const sb_wheel = "\x1b[<65;5;20M".repeat(4);
    await s.input(bytes(sb_wheel));
    expect(s.sidebarView(s.sidebarEntries()).offset).toBe(4);

    // Pane viewport scroll burst: 5 wheel-up ticks scroll by 15 lines in one call.
    const pane = s.runtime.panes[0];
    const deltas: number[] = [];
    pane.terminal.scrollViewport = (arg: any) => {
      if (typeof arg === "object" && "delta" in arg) deltas.push(arg.delta);
    };
    await s.input(bytes("\x1b[<64;60;15M".repeat(5)));
    expect(deltas).toEqual([-15]);

    // Mouse-aware pane still receives every individual wheel tick in a burst.
    let sent = 0;
    const orig_send = s.sendMouse.bind(s);
    s.sendMouse = (...args: Parameters<Controller["sendMouse"]>) => {
      sent += 1;
      return orig_send(...args);
    };
    pane.terminal.mouseEvents = () => true;
    await s.input(bytes("\x1b[<64;60;15M".repeat(5)));
    expect(sent).toBe(5);
  } finally {
    viewer.close(s);
  }
});

test("coalesced round-trip hover in one batch still re-arms suppressed hover", async () => {
  const s = controller();
  s.width = 120;
  s.height = 30;
  s.input_state.attached = true;
  s.receiveSnapshot({
    workspaces: [
      {
        id: 1,
        name: "work",
        cwd: "/work",
        model: { nodes: [{ pane: 1 }], tabs: [{ id: 1, root: 0, title: "a1" }], revision: 0 },
      },
    ],
    panes: [
      {
        id: 1,
        workspace: 1,
        tab: 1,
        cols: 92,
        rows: 29,
        label: "a1",
        cwd: "/work",
        agent: { provider: "claude", state: "idle", observation: { completed: 0, read: 0 } },
      },
    ],
    conversations: [],
    headless_sessions: [],
  });
  try {
    // Establish pointer at (4, 9) and suppress hover (as a click or key does).
    await s.input(bytes("\x1b[<35;5;10M"));
    expect(s.pointer).toEqual({ x: 4, y: 9 });
    s.link_tooltip.cancel();
    expect(s.link_tooltip.suppressed).toBe(true);

    // Duplicate same-cell hover reports do not count as movement.
    await s.input(bytes("\x1b[<35;5;10M\x1b[<35;5;10M"));
    expect(s.link_tooltip.suppressed).toBe(true);

    // Moving away to (1, 1) and back to (4, 9) in one input batch still counts as movement.
    await s.input(bytes("\x1b[<35;2;2M\x1b[<35;5;10M"));
    expect(s.pointer).toEqual({ x: 4, y: 9 });
    expect(s.link_tooltip.suppressed).toBe(false);
  } finally {
    viewer.close(s);
  }
});

test("starting a top-band drag keeps hover-stabilized order instead of cancelling", async () => {
  const s = controller();
  s.width = 120;
  s.height = 40;
  s.prefs.sidebar_position = "top";
  s.prefs.sidebar_render = "unified_workspace";
  s.prefs.sidebar_sorts = { unified_workspace: "activity" };
  s.receiveSnapshot({
    workspaces: [
      { id: 1, name: "alpha", cwd: "/alpha", model: { nodes: [{ pane: 1 }], tabs: [{ id: 1, root: 0 }], revision: 0 } },
      { id: 2, name: "beta", cwd: "/beta", model: { nodes: [{ pane: 2 }], tabs: [{ id: 2, root: 0 }], revision: 0 } },
      { id: 3, name: "gamma", cwd: "/gamma", model: { nodes: [{ pane: 3 }], tabs: [{ id: 3, root: 0 }], revision: 0 } },
    ],
    panes: [1, 2, 3].map(id => ({
      id,
      workspace: id,
      tab: id,
      cols: 80,
      rows: 20,
      label: `a${id}`,
      cwd: `/w${id}`,
      agent: { provider: "claude", state: "idle", observation: { completed: 0, read: 0 } },
    })),
    conversations: [],
    headless_sessions: [],
  });
  try {
    const groupNames = (entries: sidebar.Entry[]) => entries.filter(e => sidebar.isGroup(e.target)).map(e => e.name);
    // Hover inside the top band so stabilize() freezes the workspace order.
    s.pointer = { x: 4, y: 4 };
    const before: sidebar.Entry[] = s.sidebarEntries();
    expect(groupNames(before)).toEqual(["alpha", "beta", "gamma"]);
    // Reorder workspaces underneath while hovered: stabilized list holds [alpha, beta, gamma].
    s.runtime.workspaces.items.reverse();
    const held: sidebar.Entry[] = s.sidebarEntries();
    expect(groupNames(held)).toEqual(["alpha", "beta", "gamma"]);
    // Press on alpha's bar to start a compact workspace drag; motion must stay stabilized and not cancel.
    const side = s.sidebarView(held);
    const alpha_y = side.entryTop(0, 0);
    await mouseInput(s, `\x1b[<0;5;${alpha_y + 1}M`);
    expect(s.workspace_drag).not.toBeNull();
    await mouseInput(s, `\x1b[<32;5;${alpha_y + 3}M`);
    expect(s.workspace_drag).not.toBeNull();
    expect(groupNames(s.sidebarEntries())).toEqual(["alpha", "beta", "gamma"]);
  } finally {
    viewer.close(s);
  }
});

test("interleaved multi-machine compact workspaces keep distinct machine headings while hovered", () => {
  const s = controller(),
    other = new Machine({ request: transport(async () => ({})).request }, "work", true);
  s.width = 120;
  s.height = 40;
  s.prefs.sidebar_position = "top";
  s.prefs.sidebar_render = "unified_workspace";
  s.prefs.sidebar_sorts = { unified_workspace: "activity" };
  s.adopt(other);
  s.receiveSnapshot({
    workspaces: [
      { id: 1, name: "l1", cwd: "/l1", model: { nodes: [{ pane: 1 }], tabs: [{ id: 1, root: 0 }], revision: 0 } },
      { id: 2, name: "l2", cwd: "/l2", model: { nodes: [{ pane: 2 }], tabs: [{ id: 2, root: 0 }], revision: 0 } },
    ],
    panes: [1, 2].map(id => ({
      id,
      workspace: id,
      tab: id,
      cols: 80,
      rows: 20,
      label: `l${id}`,
      cwd: `/l${id}`,
      agent: { provider: "claude", state: "idle", observation: { completed: 0, read: 0 } },
    })),
    conversations: [],
    headless_sessions: [],
  });
  s.receiveSnapshot(
    {
      workspaces: [
        { id: 10, name: "w1", cwd: "/w1", model: { nodes: [{ pane: 10 }], tabs: [{ id: 10, root: 0 }], revision: 0 } },
      ],
      panes: [
        {
          id: 10,
          workspace: 10,
          tab: 10,
          cols: 80,
          rows: 20,
          label: "w1",
          cwd: "/w1",
          agent: { provider: "claude", state: "idle", observation: { completed: 0, read: 0 } },
        },
      ],
      conversations: [],
      headless_sessions: [],
    },
    other,
  );
  s.prefs.workspace_order = [
    JSON.stringify([s.machine.name, 1]),
    JSON.stringify([other.name, 10]),
    JSON.stringify([s.machine.name, 2]),
  ];
  try {
    s.pointer = { x: 4, y: 4 };
    const first: sidebar.Entry[] = s.sidebarEntries();
    const second: sidebar.Entry[] = s.sidebarEntries();
    const machineTargets = (entries: sidebar.Entry[]) =>
      entries.filter(e => sidebar.isMachine(e.target)).map(e => e.target);
    expect(machineTargets(first)).toEqual([
      { machine: s.machine.name },
      { machine: "work" },
      { machine: s.machine.name, run: 1 },
    ]);
    expect(machineTargets(second)).toEqual([
      { machine: s.machine.name },
      { machine: "work" },
      { machine: s.machine.name, run: 1 },
    ]);
    expect(second.filter(e => sidebar.isMachine(e.target)).map(e => e.group.gap)).toEqual([false, true, true]);
  } finally {
    viewer.close(s);
  }
});

test("renaming a workspace while the compact sidebar is folded does not leak the agents drawer", () => {
  const s = controller();
  s.width = 120;
  s.height = 40;
  s.prefs.sidebar_render = "unified_workspace";
  s.prefs.sidebar_sorts = { unified_workspace: "activity" };
  s.sidebar_open = false;
  s.receiveSnapshot({
    workspaces: [
      { id: 1, name: "alpha", cwd: "/alpha", model: { nodes: [{ pane: 1 }], tabs: [{ id: 1, root: 0 }], revision: 0 } },
    ],
    panes: [{ id: 1, workspace: 1, tab: 1, cols: 80, rows: 20, label: "shell", cwd: "/alpha" }],
    conversations: [],
    headless_sessions: [],
  });
  try {
    expect((s as any).beginInlineRename(s.workspaceRef(1))).toBe(false);
    expect(s.sidebar_open).toBe(false);
    expect(s.sidebar_focus).toBeNull();
  } finally {
    viewer.close(s);
  }
});

test("resuming an open conversation past 64 panes focuses the existing pane instead of spawning a duplicate", async () => {
  const count = 70,
    panes = Array.from({ length: count }, (_, i) => {
      const id = i + 1;
      return {
        id,
        workspace: 1,
        tab: id,
        cols: 80,
        rows: 20,
        label: "",
        cwd: "/src/app",
        agent: {
          provider: "antigravity",
          state: "idle",
          session: `session-${id}`,
          name: `Agent ${id}`,
          observation: { completed: 0, read: 0 },
        },
      };
    });
  const { s, sent } = recording({
    workspaces: [
      {
        id: 1,
        name: "app",
        cwd: "/src/app",
        model: {
          nodes: panes.map(p => ({ pane: p.id })),
          tabs: panes.map((p, i) => ({ id: p.id, root: i })),
          revision: 0,
        },
      },
    ],
    panes,
    conversations: [],
    headless_sessions: [],
  });
  try {
    expect(s.running).toHaveLength(count);
    await s.resumeEntry(
      {
        provider: "antigravity",
        account: "",
        session: `session-${count}`,
        title: `Agent ${count}`,
        first: "",
        last: "",
        cwd: "/src/app",
        branch: "",
        updated_at: 1,
        interrupted: false,
        starred: false,
      },
      1,
    );
    expect(sent.filter(c => "agent.resume" in c)).toEqual([]);
    expect(s.focused()?.id).toBe(count);
  } finally {
    viewer.close(s);
  }
});

function mouseInput(view: any, sequence: string): Promise<void> {
  const event = new terminalInput.Parser().feed(Buffer.from(sequence))[0];
  if (event.kind !== "mouse") throw Error("InvalidMouseFixture");
  return view.mouse(event.mouse);
}

test.each(["corgi", "tmux", "herdr", "cmux"] as const)(
  "agent multiselection stays in the list with the %s keymap",
  async preset => {
    const { s, sent } = steering();
    try {
      s.prefs.preset = preset;
      s.prefs.sidebar_sorts = { dual_workspace: "manual" };
      s.focusPane(1);
      await s.input(bytes(" v"));
      expect(sent.map(([, data]) => data).join("")).toBe(" v");
      sent.length = 0;
      await s.perform({ name: "choose-agent" });
      await s.input(bytes(" "));
      expect(s.agent_selection.targets).toEqual([viewerRef.pane(s.machine.id, 1)]);
      expect(s.sidebar_focus.cursor).toEqual({ entry: viewerRef.pane(s.machine.id, 1) });
      await s.input(bytes(" "));
      expect(s.agent_selection.targets).toEqual([]);
      await s.input(bytes("v\x1b[B"));
      expect(s.agent_selection.targets).toEqual([viewerRef.pane(s.machine.id, 1), viewerRef.pane(s.machine.id, 2)]);
      // A snapshot during a range must retain unmarked potential members.
      s.receiveSnapshot(pair());
      await s.input(bytes("\x1b[A"));
      expect(s.agent_selection.targets).toEqual([viewerRef.pane(s.machine.id, 1)]);
      await s.input(bytes("\r"));
      expect(s.agent_selection.visual).toBe(false);
      expect(s.sidebar_focus).not.toBeNull();
      expect(s.focused().id).toBe(1);
      await s.key(27);
      expect(s.agent_selection.targets).toEqual([]);
      await s.key(27);
      expect(s.sidebar_focus).toBeNull();
      expect(sent).toEqual([]);
    } finally {
      viewer.close(s);
    }
  },
);

test.each(["dual_all", "unified_workspace", "unified_all"] as const)(
  "Shift ranges in %s work in legacy and Kitty encodings across workspaces",
  async render => {
    const { s } = steering();
    try {
      s.prefs.sidebar_render = render;
      s.prefs.sidebar_sorts = { [render]: "manual" };
      s.focusPane(1);
      await s.perform({ name: "choose-agent" });
      await s.input(bytes("\x1b[1;2B"));
      expect(s.agent_selection.targets).toEqual([viewerRef.pane(s.machine.id, 1), viewerRef.pane(s.machine.id, 2)]);
      await s.input(bytes("\x1b[57353;2u"));
      expect(s.agent_selection.targets).toEqual([
        viewerRef.pane(s.machine.id, 1),
        viewerRef.pane(s.machine.id, 2),
        viewerRef.pane(s.machine.id, 3),
      ]);
      await s.input(bytes("\x1b[57352;2u"));
      expect(s.agent_selection.targets).toEqual([viewerRef.pane(s.machine.id, 1), viewerRef.pane(s.machine.id, 2)]);
      s.receiveSnapshot(pair());
      await s.input(bytes("\x1b[1;2B"));
      expect(s.agent_selection.targets).toEqual([
        viewerRef.pane(s.machine.id, 1),
        viewerRef.pane(s.machine.id, 2),
        viewerRef.pane(s.machine.id, 3),
      ]);
    } finally {
      viewer.close(s);
    }
  },
);

test.each(["ctrl+a", "ctrl+b"] as const)("custom agent shortcuts retain the %s prefix", async prefix => {
  const { s } = steering();
  try {
    s.prefs.prefix = prefix;
    s.prefs.keys = {
      "agent-select-toggle": "prefix+z",
      "agent-select-range": "ctrl+v",
      "agent-select-menu": "alt+m",
      "agent-select-all": "cmd+a",
    };
    s.focusPane(1);
    await s.perform({ name: "choose-agent" });
    expect(s.agentSelectionView(s.sidebarEntries())).toMatchObject({
      toggle: keymap.prefixName(prefix) + " z",
      range: "Ctrl+V",
      menu: "Opt+M",
      all: "Cmd+A",
    });
    const lead = prefix === "ctrl+a" ? "\x01" : "\x02";
    await s.input(bytes(lead + "z"));
    expect(s.agent_selection.targets).toEqual([viewerRef.pane(s.machine.id, 1)]);
    expect(s.sidebar_focus).not.toBeNull();
    await s.input(bytes("\x1b[118;5u"));
    expect(s.agent_selection.visual).toBe(true);
    expect(s.frame()).toContain("↑↓ select more");
    await s.input(bytes(lead));
    expect(s.prefix).toBe(true);
  } finally {
    viewer.close(s);
  }
});

test.each([
  ["alt+z", "\x1bz"],
  ["alt+z", "\x1b[122;3u"],
  ["é", "é"],
  ["é", "\x1b[233u"],
  ["alt+é", "\x1bé"],
  ["prefix+alt+z", "\x02\x1bz"],
  ["prefix+é", "\x02é"],
  ["prefix+alt+é", "\x02\x1bé"],
])("agent shortcut %s handles complete and fragmented input %j", async (chord, input) => {
  const { s, sent } = steering();
  try {
    s.prefs.keys = { "agent-select-toggle": chord };
    s.focusPane(1);
    await s.perform({ name: "choose-agent" });
    await s.input(bytes(input));
    expect(s.agent_selection.targets).toEqual([viewerRef.pane(s.machine.id, 1)]);
    for (const byte of bytes(input)) await s.input(Uint8Array.of(byte));
    expect(s.agent_selection.targets).toEqual([]);
    expect(s.sidebar_focus?.section()).toBe("agents");
    expect(s.prefix).toBe(false);
    expect(sent).toEqual([]);
  } finally {
    viewer.close(s);
  }
});

test("agent shortcuts do not interpret UTF-8 bytes or bracketed paste as keys", async () => {
  const { s, sent } = steering();
  try {
    s.prefs.keys = { "agent-select-toggle": ["Ã", "©", "alt+z"] };
    s.focusPane(1);
    await s.perform({ name: "choose-agent" });
    await s.input(bytes("é\x1b[200~Ã©\x1bz\x1b[201~"));
    expect(s.agent_selection.targets).toEqual([]);
    expect(s.sidebar_focus?.section()).toBe("agents");
    expect(sent).toEqual([]);
  } finally {
    viewer.close(s);
  }
});

test("changing agent scope refreshes rows and ranges while keeping hidden marks", async () => {
  const { s } = steering(),
    update = spyOn(preferences, "update").mockImplementation(() => {});
  const targets = () =>
    (s.sidebarEntries() as sidebar.Entry[]).filter(e => sidebar.isAgent(e.target)).map(e => e.target);
  try {
    s.prefs.sidebar_sorts = { dual_workspace: "manual", dual_all: "manual" };
    s.focusPane(1);
    await s.perform({ name: "choose-agent" });
    await s.input(bytes("v"));
    expect(targets()).toEqual([viewerRef.pane(s.machine.id, 1), viewerRef.pane(s.machine.id, 2)]);
    s.setAgentScope("dual_all");
    expect(targets()).toEqual([
      viewerRef.pane(s.machine.id, 1),
      viewerRef.pane(s.machine.id, 2),
      viewerRef.pane(s.machine.id, 3),
    ]);
    expect(s.agent_selection.targets).toEqual([viewerRef.pane(s.machine.id, 1)]);
    expect(s.agent_selection.visual).toBe(false);
    await s.perform({ name: "choose-agent" });
    await s.input(bytes("\x1b[1;2B\x1b[1;2B"));
    expect(s.agent_selection.targets).toEqual([
      viewerRef.pane(s.machine.id, 1),
      viewerRef.pane(s.machine.id, 2),
      viewerRef.pane(s.machine.id, 3),
    ]);
    s.receiveSnapshot(pair());
    s.setAgentScope("dual_workspace");
    expect(targets()).toEqual([viewerRef.pane(s.machine.id, 1), viewerRef.pane(s.machine.id, 2)]);
    expect(s.agentSelectionView(s.sidebarEntries())).toMatchObject({ count: 3, hidden: 1 });
    s.setAgentScope("dual_all");
    expect(targets()).toEqual([
      viewerRef.pane(s.machine.id, 1),
      viewerRef.pane(s.machine.id, 2),
      viewerRef.pane(s.machine.id, 3),
    ]);
    expect(s.agentSelectionView(s.sidebarEntries())).toMatchObject({ count: 3, hidden: 0 });
  } finally {
    update.mockRestore();
    viewer.close(s);
  }
});

test.each([...sidebar.sidebar_sorts])(
  "switching the sidebar layout keeps marks and uses the new %s rows",
  async sort => {
    const { s } = steering();
    const update = spyOn(preferences, "update").mockImplementation(() => {});
    const rows = (): sidebar.Entry[] => s.sidebarEntries();
    const marked = () =>
      rows()
        .filter(e => e.marked)
        .map(e => e.target);
    const panes = [1, 2, 3].map(id => viewerRef.pane(s.machine.id, id));
    try {
      s.prefs.sidebar_sorts = { dual_workspace: sort, unified_workspace: sort, dual_all: sort, unified_all: sort };
      s.focusPane(1);
      await s.perform({ name: "choose-agent" });
      await s.input(bytes("a"));
      expect(marked()).toEqual(panes.slice(0, 2));
      s.setAgentScope("unified_workspace");
      expect(rows().every(e => e.compact)).toBe(true);
      expect(marked()).toEqual(panes.slice(0, 2));
      await s.input(bytes("\x1b[D"));
      expect(s.agentSelectionView(rows())).toMatchObject({ count: 2, hidden: 2 });
      await s.input(bytes("a"));
      expect(marked()).toEqual([panes[2]]);
      const before = s.sidebarView(rows()).offset;
      await s.input(bytes("\x1b[C"));
      expect(s.sidebarView(rows()).offset).toBe(before);
      expect(marked()).toEqual(panes);
      for (const render of ["dual_all", "unified_all", "dual_workspace"] as const) {
        s.setAgentScope(render);
        const entries = rows();
        expect(entries.map(e => e.target)).toEqual(s.agentEntries().map((e: sidebar.Entry) => e.target));
        expect(
          entries
            .filter(e => sidebar.isAgent(e.target))
            .every(e => e.marked && e.compact === sidebar.isCompact(render)),
        ).toBe(true);
        expect(s.agentSelectionView(entries)).toMatchObject({ count: 3, hidden: render === "dual_workspace" ? 1 : 0 });
      }
      expect(s.focused().id).toBe(1);
    } finally {
      update.mockRestore();
      viewer.close(s);
    }
  },
);

test.each(["dual_all", "unified_workspace"] as const)(
  "Shift-click reaches a workspace unfolded during a visual range in %s",
  async render => {
    const { s } = steering();
    try {
      s.height = 42;
      s.prefs.sidebar_render = render;
      s.prefs.sidebar_sorts = { [render]: "manual" };
      s.machine.folded_groups.push(2);
      s.focusPane(1);
      await s.perform({ name: "choose-agent" });
      await s.input(bytes("v"));
      const panes = [1, 2, 3].map(id => viewerRef.pane(s.machine.id, id));
      const entries = (): sidebar.Entry[] => s.sidebarEntries();
      expect(entries().some(e => e.target === panes[2])).toBe(false);
      s.toggleGroup(viewerRef.workspace(s.machine.id, 2));
      const rows = entries(),
        view = s.sidebarView(rows);
      for (let y = view.middle() + 2; y < s.height - 3; y++) {
        const hit = view.hit(6, y);
        if (hit.tag !== "entry" || rows[hit.entry].target !== panes[2]) continue;
        await s.input(bytes(`\x1b[<4;7;${y + 1}M\x1b[<4;7;${y + 1}m`));
        break;
      }
      expect(s.agent_selection.targets).toEqual(panes);
      expect(s.agent_selection.visual).toBe(false);
      expect(s.focused().id).toBe(1);
    } finally {
      viewer.close(s);
    }
  },
);

test("changing agent sort refreshes held ordering and grouping without clearing marks", async () => {
  const { s } = steering(),
    update = spyOn(preferences, "update").mockImplementation(() => {}),
    snapshot = pair();
  const rows = () => (s.sidebarEntries() as sidebar.Entry[]).map(e => ({ target: e.target, section: e.section }));
  try {
    snapshot.panes[1].agent.state = "working";
    s.receiveSnapshot(snapshot);
    s.prefs.sidebar_sorts = { dual_workspace: "manual" };
    s.focusPane(1);
    await s.perform({ name: "choose-agent" });
    await s.input(bytes(" "));
    const manual = rows();
    s.setAgentScope({ render: "dual_workspace", sort: "activity" });
    expect(
      rows()
        .filter(e => sidebar.isAgent(e.target))
        .map(e => e.target),
    ).toEqual([viewerRef.pane(s.machine.id, 2), viewerRef.pane(s.machine.id, 1)]);
    expect(rows()).not.toEqual(manual);
    s.setAgentScope({ render: "dual_workspace", sort: "manual" });
    expect(rows()).toEqual(manual);
    expect(s.agent_selection.targets).toEqual([viewerRef.pane(s.machine.id, 1)]);
  } finally {
    update.mockRestore();
    viewer.close(s);
  }
});

test.each([...sidebar.render_methods])(
  "Ctrl-click toggles agents and Shift-click extends the selection in %s",
  async render => {
    const { s } = steering();
    try {
      s.prefs.sidebar_render = render;
      s.prefs.sidebar_sorts = { [render]: "manual" };
      s.focusPane(1);
      const click = async (button: number, x: number, y: number) => {
        await s.input(bytes(`\x1b[<${button};${x + 1};${y + 1}M\x1b[<${button};${x + 1};${y + 1}m`));
      };
      await click(0, 3, s.sidebarView([]).middle() + 1);
      expect(s.sidebar_focus).toBeNull();
      await s.perform({ name: "choose-agent" });
      expect(s.sidebar_focus).not.toBeNull();
      const view = s.sidebarView(s.sidebarEntries());
      const row = (pane: number) => {
        for (let y = view.middle() + 2; y < s.height - 3; y++) {
          const hit = view.hit(2, y);
          if (hit.tag === "entry" && s.sidebarEntries()[hit.entry].target === viewerRef.pane(s.machine.id, pane))
            return y;
        }
        throw Error("MissingAgentRow");
      };
      await click(16, 2, row(1));
      expect(s.agent_selection.targets).toEqual([viewerRef.pane(s.machine.id, 1)]);
      await click(16, 12, row(2));
      expect(s.agent_selection.targets).toEqual([viewerRef.pane(s.machine.id, 1), viewerRef.pane(s.machine.id, 2)]);
      expect(s.focused().id).toBe(1);
      expect(s.sidebar_focus.cursor).toEqual({ entry: viewerRef.pane(s.machine.id, 2) });
      await click(16, 12, row(2));
      expect(s.agent_selection.targets).toEqual([viewerRef.pane(s.machine.id, 1)]);
      expect(s.focused().id).toBe(1);
      await s.input(bytes(" "));
      expect(s.agent_selection.targets).toEqual([viewerRef.pane(s.machine.id, 1), viewerRef.pane(s.machine.id, 2)]);
      await s.input(bytes(" "));
      await click(4, 12, row(1));
      expect(s.agent_selection.targets).toEqual([viewerRef.pane(s.machine.id, 1), viewerRef.pane(s.machine.id, 2)]);
      expect(s.agent_drag).toBeNull();
      await s.input(bytes("v"));
      await click(16, 12, row(2));
      expect(s.agent_selection.visual).toBe(false);
      expect(s.focused().id).toBe(1);
      // An ordinary click opens the row; its release refreshes from the daemon.
      s.refresh = async () => s.receiveSnapshot(pair());
      await click(0, 2, row(2));
      expect(s.focused().id).toBe(2);
      expect(s.agent_selection.targets).toEqual([]);
    } finally {
      viewer.close(s);
    }
  },
);

test.each([1, 2])("first Ctrl-click on pane %s starts from the previously focused row", async clicked => {
  const { s } = steering();
  try {
    s.prefs.sidebar_sorts = { dual_workspace: "manual" };
    s.focusPane(1);
    expect(s.sidebar_focus).toBeNull();
    const click = async () => {
      const entries = s.sidebarEntries(),
        view = s.sidebarView(entries);
      for (let y = view.middle() + 2; y < s.height - 3; y++) {
        const hit = view.hit(6, y);
        if (hit.tag !== "entry" || entries[hit.entry].target !== viewerRef.pane(s.machine.id, clicked)) continue;
        await s.input(bytes(`\x1b[<16;7;${y + 1}M\x1b[<16;7;${y + 1}m`));
        return;
      }
      throw Error("MissingAgentRow");
    };
    await click();
    expect(s.focused().id).toBe(1);
    expect(s.sidebar_focus.cursor).toEqual({ entry: viewerRef.pane(s.machine.id, clicked) });
    expect(s.agent_selection.targets).toEqual(
      clicked === 1 ? [] : [viewerRef.pane(s.machine.id, 1), viewerRef.pane(s.machine.id, 2)],
    );
    // Once the list owns focus, an empty set is deliberate and must stay empty until toggled.
    await s.perform({ name: "agent-select-clear" });
    await click();
    expect(s.agent_selection.targets).toEqual([viewerRef.pane(s.machine.id, clicked)]);
  } finally {
    viewer.close(s);
  }
});

test.each(["dual_all", "unified_workspace", "unified_all"] as const)(
  "Ctrl-click selects across workspaces without switching the presented agent in %s",
  async render => {
    const { s, sent } = steering();
    try {
      s.height = 40;
      s.prefs.sidebar_render = render;
      s.focusPane(1);
      const click = async (pane: number) => {
        const entries = s.sidebarEntries(),
          view = s.sidebarView(entries);
        for (let y = view.middle() + 2; y < s.height - 3; y++) {
          const hit = view.hit(6, y);
          if (hit.tag !== "entry" || entries[hit.entry].target !== viewerRef.pane(s.machine.id, pane)) continue;
          await s.input(bytes(`\x1b[<16;7;${y + 1}M\x1b[<16;7;${y + 1}m`));
          return;
        }
        throw Error("MissingAgentRow");
      };
      await click(3);
      expect(s.current().id).toBe(1);
      expect(s.focused().id).toBe(1);
      expect(s.agent_selection.targets).toEqual([viewerRef.pane(s.machine.id, 1), viewerRef.pane(s.machine.id, 3)]);
      expect(s.sidebar_focus.cursor).toEqual({ entry: viewerRef.pane(s.machine.id, 3) });
      expect(s.sidebarGhost()).toBeNull();
      s.receiveSnapshot(pair());
      expect(s.agent_selection.targets).toEqual([viewerRef.pane(s.machine.id, 1), viewerRef.pane(s.machine.id, 3)]);
      await click(1);
      expect(s.current().id).toBe(1);
      expect(s.focused().id).toBe(1);
      expect(s.agent_selection.targets).toEqual([viewerRef.pane(s.machine.id, 3)]);
      expect(s.sidebar_focus.cursor).toEqual({ entry: viewerRef.pane(s.machine.id, 1) });
      await click(3);
      expect(s.agent_selection.targets).toEqual([]);
      expect(s.focused().id).toBe(1);
      expect(s.sidebarGhost()).toBeNull();
      s.switchWorkspace(2);
      expect(s.agent_selection.targets).toEqual([]);
      expect(sent).toEqual([]);
    } finally {
      viewer.close(s);
    }
  },
);

test("bulk actions use the captured selection, revalidate identities and confirm closing panes", async () => {
  const sent: protocol.CommandInput[] = [];
  const snapshot = pair();
  const s = controller(async (op, fields) => {
    if (op === "session.command") {
      sent.push((fields as protocol.RequestInput<"session.command">).command);
      return { result: {} };
    }
    return snapshot;
  });
  s.input_state.attached = true;
  s.receiveSnapshot(snapshot);
  try {
    const expected: protocol.AgentIdentity = { provider: "claude", session: "", conversation: 0, binding: 0n };
    s.prefs.sidebar_sorts = { dual_workspace: "manual" };
    s.focusPane(1);
    await s.perform({ name: "choose-agent" });
    await s.input(bytes("am"));
    s.pane(2).binding++;
    await s.input(bytes("s"));
    await s.tasks.idle();
    expect(sent).toEqual([{ "agent.pin": { workspace: 1, target: { pane: 1 }, pinned: true, expected } }]);
    expect(s.message).toContain("1 skipped");
    expect(s.sidebar_focus).not.toBeNull();
    s.receiveSnapshot(pair());
    sent.length = 0;
    await s.input(bytes("mx"));
    expect(sent).toEqual([]);
    expect(s.tab_menu.selection.confirm).toBe(true);
    await s.input(bytes("\r")); // Cancel is the default.
    expect(sent).toEqual([]);
    await s.input(bytes("mxy"));
    // Closing panes deselect immediately without waiting on snapshots.
    expect(s.agent_selection.targets).toEqual([]);
    await s.tasks.idle();
    expect(sent).toEqual([{ "pane.close": { target: 1, expected } }, { "pane.close": { target: 2, expected } }]);
  } finally {
    viewer.close(s);
  }
});

test("a daemon refusing a stale selection skips that agent and continues without retrying unguarded", async () => {
  const sent: number[] = [];
  const snapshot = pair();
  const s = controller(async (op, fields) => {
    if (op === "session.command") {
      const command = (fields as protocol.RequestInput<"session.command">).command;
      if (!("pane.close" in command)) throw Error("UnexpectedCommand");
      const { target, expected } = command["pane.close"];
      sent.push(target);
      if (!expected) throw Error("MissingIdentity");
      if (target === 1) return { err: "StaleAgent" };
      return { result: {} };
    }
    return snapshot;
  });
  s.input_state.attached = true;
  s.receiveSnapshot(snapshot);
  try {
    s.prefs.sidebar_sorts = { dual_workspace: "manual" };
    s.focusPane(1);
    await s.perform({ name: "choose-agent" });
    await s.input(bytes("amxy"));
    await s.tasks.idle();
    expect(sent).toEqual([1, 2]);
    expect(s.message).toContain("1 agents updated · 1 skipped · 0 failed");
  } finally {
    viewer.close(s);
  }
});

test("folding keeps selected agents hidden, while a new conversation drops its inherited mark", async () => {
  const { s } = steering();
  try {
    s.prefs.sidebar_sorts = { dual_workspace: "activity" };
    s.focusPane(1);
    await s.perform({ name: "choose-agent" });
    await s.input(bytes("a"));
    s.folded_sections.add("idle");
    expect(s.agentSelectionView(s.sidebarEntries()).hidden).toBe(2);
    s.pane(2).binding++;
    s.receiveSnapshot(pair());
    expect(s.agent_selection.targets).toEqual([viewerRef.pane(s.machine.id, 1), viewerRef.pane(s.machine.id, 2)]);
    const snapshot: any = pair();
    Object.assign(snapshot.panes[1].agent, { session: "replacement" });
    s.receiveSnapshot(snapshot);
    expect(s.agent_selection.targets).toEqual([viewerRef.pane(s.machine.id, 1)]);
    s.folded_sections.delete("idle");
    s.sidebar_rows.discard();
    s.sidebar_focus.cursor = { entry: viewerRef.pane(s.machine.id, 2) };
    await s.perform({ name: "agent-select-toggle" });
    s.receiveSnapshot(snapshot);
    expect(s.agent_selection.targets).toEqual([viewerRef.pane(s.machine.id, 1), viewerRef.pane(s.machine.id, 2)]);
  } finally {
    viewer.close(s);
  }
});

test("bulk actions route equal pane IDs to their owning machines and keep the displayed agent", async () => {
  const sent: { machine: string; command: unknown }[] = [];
  const make = (name: string, remote: boolean) => {
    const snapshot = pair();
    Object.assign(snapshot.panes[0].agent, { session: name, conversation: 42 });
    const machine = new Machine(
      transport(async (op, fields) => {
        if (op === "session.command") {
          sent.push({ machine: name, command: (fields as protocol.RequestInput<"session.command">).command });
          return { result: {} };
        }
        return snapshot;
      }),
      name,
      remote,
    );
    return { machine, snapshot };
  };
  const local = make("local", false),
    remote = make("work", true);
  const s: any = new Controller(local.machine);
  s.adopt(remote.machine);
  s.input_state.attached = true;
  s.receiveSnapshot(local.snapshot);
  s.receiveSnapshot(remote.snapshot, remote.machine);
  try {
    s.prefs.sidebar_render = "dual_all";
    s.prefs.sidebar_sorts = { dual_all: "manual" };
    s.focusPane(1);
    await s.perform({ name: "choose-agent" });
    for (const machine of [local.machine, remote.machine]) s.agent_selection.toggle(viewerRef.pane(machine.id, 1));
    s.captureAgentSelection();
    expect(s.sidebarEntries().filter((e: sidebar.Entry) => e.marked)).toHaveLength(2);
    await s.input(bytes("ms"));
    await Promise.all([local.machine.tasks.idle(), remote.machine.tasks.idle()]);
    expect(sent).toEqual(
      ["local", "work"].map(machine => ({
        machine,
        command: {
          "agent.pin": {
            workspace: 1,
            target: { pane: 1 },
            pinned: true,
            expected: { provider: "claude", session: machine, conversation: 42, binding: 0n },
          },
        },
      })),
    );
    expect(s.machine).toBe(local.machine);
    expect(s.focused().id).toBe(1);
    expect(s.agent_selection.targets).toHaveLength(2);
    const replacement = pair();
    Object.assign(replacement.panes[0].agent, { session: "new-remote-conversation" });
    s.receiveSnapshot(replacement, remote.machine);
    expect(s.agent_selection.targets).toEqual([viewerRef.pane(local.machine.id, 1)]);
  } finally {
    viewer.close(s);
    remote.machine.runtime.destroy();
  }
});

test("bulk actions cap concurrency, stay responsive, recheck queued identities, and refresh once", async () => {
  const total = 20;
  const makeMany = () => ({
    workspaces: [
      {
        id: 1,
        name: "work",
        cwd: "/a",
        model: {
          nodes: Array.from({ length: total }, (_, i) => ({ pane: i + 1 })),
          tabs: Array.from({ length: total }, (_, i) => ({ id: i + 1, root: i, title: `Agent-${i + 1}` })),
          revision: 0,
        },
        agent_order: Array.from({ length: total }, (_, i) => ({ pane: i + 1 })),
        pinned_agents: [] as { pane: number }[],
      },
    ],
    panes: Array.from({ length: total }, (_, i) => ({
      id: i + 1,
      workspace: 1,
      tab: i + 1,
      cols: 80,
      rows: 24,
      exited: false,
      agent: { provider: "claude", session: `s-${i + 1}`, conversation: i + 1 },
      binding: 0n,
    })),
  });
  const snapshot = makeMany();
  const sent: number[] = [];
  const releases: Array<() => void> = [];
  let inFlight = 0,
    maxInFlight = 0,
    snapshots = 0;
  const s = controller(async (op, fields) => {
    if (op === "session.command") {
      const cmd = (fields as protocol.RequestInput<"session.command">).command;
      if ("agent.pin" in cmd && "pane" in cmd["agent.pin"].target) sent.push(cmd["agent.pin"].target.pane);
      inFlight++;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      await new Promise<void>(resolve => releases.push(resolve));
      inFlight--;
      return { result: {} };
    }
    if (op === "session.snapshot") snapshots++;
    return snapshot;
  });
  s.input_state.attached = true;
  s.receiveSnapshot(snapshot);
  try {
    s.prefs.sidebar_sorts = { dual_workspace: "manual" };
    s.focusPane(1);
    await s.perform({ name: "choose-agent" });
    await s.input(bytes("ams"));
    expect(sent).toHaveLength(16);
    expect(maxInFlight).toBe(16);
    await s.perform({ name: "agent-select-clear" });
    expect(s.agent_selection.targets).toEqual([]);
    const replaced = makeMany();
    replaced.panes[18].agent.session = "replacement";
    s.receiveSnapshot(replaced);
    while (releases.length) {
      releases.shift()!();
      await Bun.sleep(0);
    }
    await s.tasks.idle();
    expect(maxInFlight).toBe(16);
    expect(sent).not.toContain(19);
    expect(sent).toHaveLength(19);
    expect(snapshots).toBe(1);
    expect(s.message).toContain("19 agents updated · 1 skipped · 0 failed");
  } finally {
    while (releases.length) releases.shift()!();
    await s.tasks.idle();
    viewer.close(s);
  }
});

test.each(["cancel", "star"])("the selection menu returns to its drawer after %s", async action => {
  const { s } = steering();
  try {
    s.sidebar_open = false;
    s.prefs.sidebar_sorts = { dual_workspace: "manual" };
    s.focusPane(1);
    s.edit = async () => {};
    await s.perform({ name: "choose-agent" });
    await s.input(bytes(" m"));
    expect(s.tab_menu.selection).toEqual({ confirm: false });
    if (action === "cancel") await s.key(27);
    else {
      await s.input(bytes("s"));
      await s.tasks.idle();
    }
    expect(s.sidebar_open).toBe(true);
    expect(s.sidebar_focus?.drawer).toBe("agents");
    expect(s.sidebar_focus?.cursor).toEqual({ entry: viewerRef.pane(s.machine.id, 1) });
    expect(s.sidebarView(s.sidebarEntries()).width).toBeGreaterThan(0);
    expect(s.frame()).toContain("1 selected");
    await s.key(27);
    await s.key(27);
    expect(s.sidebar_open).toBe(false);
    expect(s.sidebar_focus).toBeNull();
  } finally {
    viewer.close(s);
  }
});
