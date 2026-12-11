import * as viewerRef from "./viewer_ref";
import { localEndpoint } from "./machine_connection";
import { sshEndpoint } from "./ssh_path";
import { expect, setSystemTime, spyOn, test } from "bun:test";
import { Workspaces } from "./machine_sidebar";
import * as machineAdd from "./machine_add";
import { Endpoint, type Status } from "./machine_connection";
import { Probe } from "./terminal_info";
import { Host } from "./host";
import * as sidebar from "./sidebar";
import * as sidebarFocus from "./sidebar_focus";
import * as corgiBadge from "./corgi_badge";
import { Writer } from "./text";
import { Terminal } from "./pane/terminal";
import * as terminalInput from "./terminal_input";
import { Controller } from "./controller";
import * as preferences from "./preferences";
import * as keybindingFile from "./keybinding_file";
import * as palette from "./palette";
import { Snapshot, Work, Process } from "./trackers/resources";
import { transport } from "./fixtures/transport";
import * as worktrees from "./fixtures/worktrees";

function endpoint(name: string): Endpoint {
  const endpoint =
    name === "local"
      ? localEndpoint("/socket", new Probe(), new Host())
      : sshEndpoint(
          { name, target: name, executable: "/corgi", socket: "/socket", home: "/home" },
          new Probe(),
          new Host(),
        );
  endpoint.instance = endpoint.workspaces_instance = `${name}-daemon`;
  endpoint.workspaces = [sidebar.workspaceEntry({ id: 1, name: `${name} project`, cwd: "/project", active: true })];
  return endpoint;
}
/** Machines shown by one view, as the machine viewer builds it. */
function world(...names: string[]) {
  const endpoints = names.map(endpoint);
  const view = new Controller(endpoints[0].machine, new Host());
  for (const e of endpoints) {
    view.adopt(e.machine);
    e.controller = view;
  }
  const chosen: { machine: string; workspace: number | null }[] = [];
  view.onMachine = (machine, focus) =>
    void chosen.push({ machine: machine.name, workspace: focus && "workspace" in focus ? focus.workspace : null });
  return { endpoints, view, chosen, workspaces: new Workspaces(endpoints, view) };
}
test("with this computer alone, the dropdown opens only to add a machine", () => {
  const { endpoints, view, workspaces } = world("local");
  workspaces.show();
  expect(workspaces.open).toBe(false);
  const adds = new machineAdd.Adds({ hosts: () => ["devbox"], saved: () => [], add: () => new Promise(() => {}) });
  const picker = new Workspaces(endpoints, view, adds);
  expect(picker.visible).toBe(false);
  picker.show();
  expect(picker.open).toBe(true);
  expect(picker.list.rows().map(row => row.kind)).toEqual(["all", "machine", "divider", "host"]);
});

test("opening the machine dropdown cancels a worktree entry waiting for history", async () => {
  const { view, workspaces } = world("local", "work");
  try {
    view.launch_previews.connect(transport(async () => ({ ok: true })));
    view.receiveSnapshot({
      workspaces: [
        {
          id: 1,
          name: "app",
          cwd: "/src/app",
          worktrees: worktrees.app(),
          model: { nodes: [], tabs: [], revision: 0 },
        },
      ],
      panes: [],
    });
    await view.perform({ name: "worktrees", value: view.workspaceRef(1) });
    await view.perform({ name: "worktree-enter" });
    expect(view.worktree_card.pending_enter).not.toBeNull();
    workspaces.show();
    expect(workspaces.open).toBe(true);
    view.launch_previews.applyHistory({ full: true, entries: [] });
    view.launch_previews.changed = true;
    view.updateLaunchPreview();
    expect(view.agent_launcher).toBeNull();
    expect(workspaces.open).toBe(true);
  } finally {
    view.launch_previews.disconnect();
    view.runtime.destroy();
  }
});
function screen(side: sidebar.View, entries: sidebar.WorkspaceEntry[], extra = "", now = 0): string {
  return frame(side, entries, extra, now).text;
}
function frame(side: sidebar.View, entries: sidebar.WorkspaceEntry[], extra = "", now = 0) {
  const writer = new Writer();
  side.drawAt(writer, [], entries, now);
  const terminal = new Terminal(side.cols, side.rows);
  try {
    terminal.feed(writer.buffered() + extra);
    return { text: terminal.text(), lines: terminal.surface(0).surface.lines };
  } finally {
    terminal.destroy();
  }
}
test("all workspaces list each machine's rows by their own ids, cached ones until it answers", () => {
  const {
    endpoints: [local, remote],
    view,
    chosen,
  } = world("local", "work");
  local.status = "online";
  expect(view.machineScope()).toBe("all");
  const [a, b] = view.workspaceRows();
  // Even local rows are qualified; both daemons may use the same local ID.
  expect(a.id).toBe(view.workspaceRef(1, local.machine));
  expect(view.rowOf(b.id)).toEqual({ machine: remote.machine, id: 1 });
  expect(b.unavailable).toContain("Connecting");
  // It glimmers once connecting has taken a second.
  expect(b.connecting).toBe(false);
  Reflect.set(remote, "connecting", { since: performance.now() - 1000, from: null });
  expect(view.workspaceRows()[1].connecting).toBe(true);
  expect(b.active).toBe(false);
  view.selectRow(b.id);
  expect(chosen).toEqual([{ machine: "work", workspace: 1 }]);
  remote.updated = 1;
  remote.status = "online";
  expect(view.machineScope()).toBe("all");
  expect(view.workspaceRows()[1].unavailable).toBe("");
  expect(view.workspaceRows()[1].connecting).toBe(false);
  remote.status = "offline";
  expect(view.machineScope()).toBe("all");
  expect(view.workspaceRows()[1].name).toBe("work project");
  expect(view.workspaceRows()[1].unavailable).toContain("offline");
  // A replacement daemon: select the machine, not an obsolete workspace ID.
  remote.instance = "replacement";
  view.selectRow(b.id);
  expect(chosen).toEqual([
    { machine: "work", workspace: 1 },
    { machine: "work", workspace: null },
  ]);
});
test("a connecting machine's glimmer asks for a frame at its next step", () => {
  const {
    endpoints: [local, remote],
    view,
  } = world("local", "work");
  view.prefs.sidebar_render = "dual_workspace";
  local.status = "online";
  view.width = 100;
  view.height = 30;
  view.prefs.corgi_intensity = 0;
  setSystemTime(new Date(10_030));
  try {
    // Its first second connecting is quiet: no glimmer, nothing to animate.
    view.compose(false);
    expect(view.nextFrame()).toBe(Infinity);
    Reflect.set(remote, "connecting", { since: performance.now() - 1000, from: null });
    view.compose(false);
    expect(view.nextFrame()).toBe(10_080);
    setSystemTime(new Date(10_080));
    view.compose(false);
    expect(view.nextFrame()).toBe(10_160);
    remote.updated = 1;
    remote.status = "online";
    view.compose(false);
    expect(view.nextFrame()).toBe(Infinity);
  } finally {
    setSystemTime();
    view.runtime.destroy();
  }
});
test("selecting a cached row on the shown machine waits for its live workspace", () => {
  const {
    endpoints: [, remote],
    view,
    chosen,
  } = world("local", "work");
  view.switchMachine(remote.machine);
  const row = view.workspaceRows().find(row => view.rowOf(row.id)?.machine === remote.machine)!;
  expect(remote.machine.runtime.workspaces.items).toHaveLength(0);
  view.selectRow(row.id);
  expect(chosen).toEqual([{ machine: "work", workspace: 1 }]);
});
test("a local-only viewer has the unchanged header and no machine decoration", () => {
  const {
    endpoints: [local],
    view,
    workspaces,
  } = world("local");
  local.status = "online";
  workspaces.show();
  expect(workspaces.open).toBe(false);
  const side = sidebar.View.init(100, 30, true, 0, 0).withWorkspaces(1, 0);
  const original = screen(
    side,
    view.workspaceRows().filter(row => view.rowOf(row.id)?.machine === local.machine),
  );
  side.workspace_scope = view.machineScope();
  expect(
    screen(
      side,
      view.workspaceRows().filter(row => view.rowOf(row.id)?.machine === local.machine),
    ),
  ).toBe(original);
  expect(side.workspaceScope()).toBeNull();
});
test("resource cards read each row's own machine and reject a replaced or disconnected daemon", () => {
  const {
    endpoints: [local, remote],
    view,
    workspaces,
  } = world("local", "work");
  for (const [index, e] of [local, remote].entries()) {
    e.status = "online";
    e.machine.runtime.resources = Object.assign(new Snapshot(), {
      cores: index + 2,
      workspaces: [
        Object.assign(new Work(1), { known: true, cpu: 10, processes: [new Process(index + 100, 1n, e.name)] }),
      ],
    });
  }
  const resources = (key: viewerRef.Workspace) => (view as any).rowResources(key);
  const detail = spyOn(view, "resourceDetail");
  try {
    const rows = view.workspaceRows();
    for (const [index, row] of rows.entries()) {
      const snapshot = resources(row.id)!;
      expect(snapshot.cores).toBe(index + 2);
      expect(snapshot.workspaces[0].id).toBe(row.id);
      expect(snapshot.workspaces[0].processes[0].pid).toBe(index + 100);
      expect([local, remote][index].machine.runtime.resources.workspaces[0].id).toBe(1);
      detail.mockReturnValue(row.id);
      workspaces.watchResources();
      expect(Reflect.get(local, "resource_detail")).toBe(index === 0 ? 1 : null);
      expect(Reflect.get(remote, "resource_detail")).toBe(index === 1 ? 1 : null);
    }
    remote.status = "offline";
    expect(resources(rows[1].id)).toBeNull();
    remote.status = "online";
    remote.instance = "new-daemon";
    expect(resources(rows[1].id)).toBeNull();
    detail.mockReturnValue(rows[1].id);
    workspaces.watchResources();
    expect(Reflect.get(remote, "resource_detail")).toBeNull();
  } finally {
    detail.mockRestore();
  }
});
test("the inline filter fits beside the badge and its hitbox follows the drawn text", () => {
  for (const width of [24, 28, 32, 40, 60])
    for (const mode of ["none", "emoji", "image"] as const) {
      const side = sidebar.View.init(100, 30, true, 0, 0).withWidth(width);
      side.corgi_badge = mode;
      side.workspace_scope = "all";
      const box = side.workspaceScope()!;
      expect(corgiBadge.overlaps(box)).toBe(false);
      expect(side.hit(box.x, 0).tag).toBe("workspace_scope");
      expect(side.hit(box.x + box.w - 1, 0).tag).toBe("workspace_scope");
      const header = screen(side, []).split("\n")[0];
      expect(header).toContain("all ▾");
      if (width >= 32) {
        expect(header).toContain("workspaces all ▾");
        expect(box.x).toBe(mode === "none" ? 13 : 17);
      }
      expect(header).toContain("[ + ]");
      const add = header.indexOf("[ + ]");
      for (let x = add; x < add + 5; x++) expect(side.hit(x, 0).tag).toBe("workspace_new");
      expect(header).toContain("<");
    }
});
test("the dropdown filters rows and keeps statuses available through outages", () => {
  const {
    endpoints: [local, remote],
    view,
    workspaces,
  } = world("local", "work");
  local.status = remote.status = "online";
  remote.updated = 1;
  workspaces.show();
  const side = sidebar.View.init(100, 30, true, 0, 0).withWidth(28).withWorkspaces(2, 0);
  side.workspace_scope = "all";
  const displayed = screen(side, view.workspaceRows(), workspaces.draw(side));
  expect(displayed).toContain("All workspaces");
  expect(displayed).toMatch(/work\s+online ●/);
  workspaces.move(2);
  workspaces.selectFilter();
  expect(view.machineScope()).toBe("work");
  expect(view.workspaceRows().map(row => row.name)).toEqual(["work project"]);
  remote.status = "incompatible";
  expect(view.workspaceRows()[0].unavailable).toContain("Incompatible");
  expect(view.workspaceRows()[0].connecting).toBe(false);
  workspaces.show();
  workspaces.retry();
  expect<Status>(remote.status).toBe("connecting");
  expect(workspaces.visible).toBe(true);
});
test("^X twice in a row removes the highlighted SSH machine, never this computer", () => {
  const {
    endpoints: [local, remote],
    view,
    workspaces,
  } = world("local", "work");
  local.status = remote.status = "online";
  remote.updated = 1;
  workspaces.show();
  const side = sidebar.View.init(100, 30, true, 0, 0).withWidth(28);
  const shown = () => screen(side, view.workspaceRows(), workspaces.draw(side));
  expect(shown()).toContain(" ^X  remove   !  details");
  workspaces.cursor = 1;
  expect([workspaces.remove(), workspaces.remove()]).toEqual([null, null]);
  workspaces.cursor = 2;
  expect(workspaces.remove()).toBeNull();
  expect(shown()).toMatch(/work\s+\^X  again to remove/);
  // Moving off it, or away and back, asks again.
  workspaces.move(-1);
  workspaces.move(1);
  expect(shown()).not.toContain("again");
  expect(workspaces.remove()).toBeNull();
  expect(workspaces.remove()).toBe(remote);
  expect(shown()).not.toContain("again");
});
test("a removed machine leaves the sidebar, its filter and the dropdown; its header menu removes it", async () => {
  const {
    endpoints: [local, remote],
    endpoints,
    view,
    workspaces,
  } = world("local", "work");
  local.status = remote.status = "online";
  remote.updated = 1;
  const removed: string[] = [];
  view.onRemoveMachine = machine => removed.push(machine.name);
  view.openMachineMenu(local.machine, 1, 2);
  expect(view.tab_menu).toBeNull();
  view.openMachineMenu(remote.machine, 1, 2);
  expect(view.tab_menu!.entries().map(entry => entry.label)).toEqual(["Fold", "Remove machine"]);
  expect(view.tab_menu!.highlightedItem()).toBe("fold");
  await Reflect.get(view, "key").call(view, "f".charCodeAt(0));
  expect([remote.machine.collapsed, view.tab_menu]).toEqual([true, null]);
  view.openMachineMenu(remote.machine, 1, 2);
  expect(view.tab_menu!.entries()[0].label).toBe("Unfold");
  await Reflect.get(view, "key").call(view, "x".charCodeAt(0));
  expect([removed, view.tab_menu]).toEqual([["work"], null]);
  // The viewer lets it go, and the highlight keeps to a row.
  workspaces.show();
  workspaces.cursor = 2;
  view.machine_filter = remote.machine;
  endpoints.splice(1, 1);
  view.forget(remote.machine);
  workspaces.settle();
  expect(workspaces.cursor).toBe(1);
  expect(view.machine_filter).toBeNull();
  expect(view.workspaceRows().map(row => row.name)).toEqual(["local project"]);
  expect(workspaces.visible).toBe(false);
  // The machine shown can't be let go.
  view.forget(local.machine);
  expect(view.machines).toEqual([local.machine]);
});

test("a remote machine with forwarding offers Forward port in its header menu", async () => {
  const {
    endpoints: [, remote],
    view,
  } = world("local", "work");
  remote.machine.forwards = {} as any;
  const opened: { name: string; x: number; y: number }[] = [];
  view.onRemoveMachine = () => {};
  view.onForwardPort = (machine, anchor) => opened.push({ name: machine.name, x: anchor.x, y: anchor.y });
  view.openMachineMenu(remote.machine, 5, 6);
  expect(view.tab_menu!.entries().map(entry => entry.label)).toEqual(["Fold", "Forward port", "Remove machine"]);
  await Reflect.get(view, "key").call(view, "p".charCodeAt(0));
  expect(opened).toEqual([{ name: "work", x: 5, y: 6 }]);
  expect(view.tab_menu).toBeNull();
});

test("under a divider, the dropdown lists the SSH config's other hosts, searches as typed, and ↵ adds one in place", () => {
  const {
    endpoints: [local, remote],
    endpoints,
    view,
  } = world("local", "work");
  local.status = remote.status = "online";
  remote.updated = 1;
  const runs: { name: string; target: string }[] = [];
  const adds = new machineAdd.Adds({
    hosts: () => ["work", "devbox", "pi"],
    saved: () => [],
    add: (name, target) => {
      runs.push({ name, target });
      return new Promise(() => {});
    },
  });
  const workspaces = new Workspaces(endpoints, view, adds);
  workspaces.show();
  const side = sidebar.View.init(100, 30, true, 0, 0).withWidth(28).withWorkspaces(2, 0);
  side.workspace_scope = "all";
  const rows = () => frame(side, [], workspaces.draw(side)).text.split("\n");
  const open = rows();
  expect(open[3]).toMatch(/│ +Search or type a host +│/);
  expect(open[4]).toMatch(/✓ all +All workspaces/);
  expect(open[5]).toMatch(/local +online ●/);
  expect(open[6]).toMatch(/work +online ●/);
  expect(open[7]).toMatch(/├─+┤/);
  expect(open[8]).toMatch(/│ +devbox +│/);
  expect(open[9]).toMatch(/│ +pi +│/);
  const bottom = open.findIndex(line => line.includes("╰"));
  // Down from the last machine steps over the divider, and up steps back.
  workspaces.cursor = 2;
  workspaces.move(1);
  expect(workspaces.list.row()).toMatchObject({ kind: "host", name: "devbox" });
  expect(rows()[8]).toMatch(/devbox +add/);
  workspaces.move(-1);
  expect(workspaces.cursor).toBe(2);
  // The field and the divider are no rows to press, but inside the box.
  const x = open[7].indexOf("├") + 2;
  expect([3, 7, 8].map(y => workspaces.hit(side, x, y))).toEqual(["inside", "inside", 4]);
  expect(workspaces.hit(side, x, 20)).toBeNull();
  // Typing searches, and offers a host nothing names; the box stays put.
  for (const byte of Buffer.from("nas")) workspaces.list.key(byte);
  let shown = rows();
  expect(shown[3]).toMatch(/│  nas +│/);
  // The cursor sits in the field, past what's typed.
  const field_x = shown[3].indexOf("nas");
  expect(workspaces.draw(side)).toEndWith(`\x1b[4;${field_x + 4}H\x1b[?25h`);
  expect(shown[4]).toMatch(/├─+┤/);
  expect(shown[5]).toMatch(/\+ nas/);
  expect(shown.findIndex(line => line.includes("╰"))).toBe(bottom);
  expect(workspaces.list.row()).toMatchObject({ kind: "host", target: "nas", typed: true });
  // Typing reaches no host: until ↵, its row only says ↵ adds it.
  expect(rows()[5]).toMatch(/\+ nas +add/);
  // ↵ adds it, and the list stays open with the add's progress.
  expect(workspaces.selectFilter()).toBe(false);
  expect([workspaces.open, runs]).toEqual([true, [{ name: "nas", target: "nas" }]]);
  expect(rows()[5]).toMatch(/\+ nas +Checking…/);
  expect(view.machineScope()).toBe("all");
  // Esc leaves the search before the dropdown.
  expect(workspaces.list.leave()).toBe(true);
  shown = rows();
  expect(shown[3]).toMatch(/Search or type a host/);
  workspaces.hide();
  expect(workspaces.list.query).toBeNull();
});
test("machine filter colors connection states and measured reception, including clipped notes", () => {
  const {
    endpoints: [local, remote],
    view,
    workspaces,
  } = world("local", "a-long-remote-machine-name");
  local.status = "online";
  remote.updated = 1;
  workspaces.show();
  // A connect after a stall shows at once.
  const cases: [Status, palette.Token, string][] = [
    ["online", "accent", "▂▄▆█"],
    ["stalled", "warm", "Connection"],
    ["connecting", "warm", "Connecting"],
    ["offline", "hot", "offline"],
    ["incompatible", "hot", "Incompatible"],
  ];
  remote.stats.answer(20, false);
  // The remote's row is under the field, "all" and local.
  for (const width of [28, 44, 64]) {
    const side = sidebar.View.init(100, 30, true, 0, 0).withWidth(width);
    for (const [status, color, label] of cases) {
      remote.status = status;
      for (const cursor of [0, 2]) {
        workspaces.cursor = cursor;
        const rendered = frame(side, [], workspaces.draw(side));
        expect(rendered.text.split("\n")[6]).toContain(label);
        expect(rendered.lines[6]).toContain(`38;2;${palette.colors[color].join(";")}`);
        if (status !== "online") expect(rendered.text.split("\n")[6]).not.toContain("▂▄▆█");
      }
    }
  }
  // One from online still looks online for its first second, as the sidebar does.
  const side = sidebar.View.init(100, 30, true, 0, 0).withWidth(64);
  remote.status = "online";
  remote.status = "connecting";
  expect(frame(side, [], workspaces.draw(side)).text.split("\n")[6]).toContain("online ▂▄▆█");
  expect(view.machine_filter).toBeNull();
});

test("ghost workspace cards keep readings and move their connection indicator to the header", () => {
  const row = sidebar.workspaceEntry({
    id: viewerRef.workspace(1, 1),
    name: "my project",
    cwd: "/project",
    active: true,
    working: 2,
    machine: "work",
    link_quality: 4,
  });
  Object.assign(row.resources, { known: true, cpu: 17, memory: 12582912n });
  const side = sidebar.View.init(100, 30, true, 0, 0).withWidth(44).withWorkspaces(1, 0, ["work"]);
  side.resources.enabled = true;
  const live = screen(side, [row]).split("\n");
  expect(live[2]).toContain("▂▄▆█");
  row.unavailable = "Connecting…";
  row.link_quality = 0;
  const ghost = screen(side, [row]).split("\n");
  expect(ghost[2]).toContain("work");
  expect(ghost[2]).toContain("▂▄▆█");
  expect(ghost[3]).toBe(live[3]);
  expect(ghost[4]).toContain("▶2");
  expect(ghost[4]).not.toMatch(/work|↔|×/);
  expect(ghost[5]).toBe(live[5]);
  expect(ghost[5]).toContain("CPU 17%");
  expect(ghost[5]).toContain("Memory 12M");
  row.connecting = true;
  row.connection_status = { label: "connecting", seconds: 4, color: "warm" };
  expect(screen(side, [row]).split("\n")[2]).toContain("connecting 4s");
  expect(screen(side, [row]).split("\n")[2]).not.toContain("▂▄▆█");
  const first = frame(side, [row], "", 0);
  const next = frame(side, [row], "", 800);
  expect(next.text).toBe(first.text);
  expect(next.lines[3]).not.toBe(first.lines[3]);
  expect(next.lines.filter((line, i) => line !== first.lines[i])).toHaveLength(1);
  expect(frame(side, [row], "", 2000)).toEqual(first);
  row.connecting = false;
  row.connection_status = null;
  expect(frame(side, [row], "", 800)).toEqual(frame(side, [row], "", 0));
});

test("machine header bands use the palette and keep reception bars right aligned", () => {
  const name = "a-machine-name-wider-than-the-sidebar";
  const row = sidebar.workspaceEntry({
    id: viewerRef.workspace(1, 1),
    name: "project",
    cwd: "/project",
    active: false,
    machine: name,
  });
  try {
    for (const theme of ["corgi", "animal_style"] as const) {
      palette.use(theme, { foreground: [25, 25, 25], background: [245, 245, 245], ansi: Array(16).fill(null) });
      for (const width of [24, 28, 44]) {
        const side = sidebar.View.init(100, 30, true, 0, 0).withWidth(width).withWorkspaces(1, 0, [name]);
        for (const quality of [0, 1, 2, 3, 4, null] as const) {
          row.link_quality = quality;
          const rendered = frame(side, [row]);
          const header = rendered.text.split("\n")[2];
          const indicator = quality === null ? "" : "▂▄▆█";
          if (indicator) expect(header.indexOf(indicator)).toBe(width - 6);
          else expect(header).not.toMatch(/[▁▂▄▆█]/);
          expect(rendered.lines[2]).toContain(`48;2;${palette.colors.surface.join(";")}`);
          expect(rendered.text.split("\n")[3]).toContain("project");
          expect(side.hit(3, 3)).toEqual({ tag: "workspace", workspace: 0 });
        }
      }
    }
  } finally {
    palette.use("corgi");
  }
});

test("build and upload metrics fit on the machine row at both sidebar widths", () => {
  const machine = "nocap";
  const row = sidebar.workspaceEntry({
    id: viewerRef.workspace(1, 1),
    name: "project",
    cwd: "/project",
    active: true,
    machine,
  });
  for (const [label, compact, metrics] of [
    ["Building linux-x64…", "Building…", "12s"],
    ["Uploading", "↑", "42% 512 KiB/s"],
    ["Installing…", "Installing…", ""],
  ]) {
    row.connection_status = { label, compact, metrics, color: "warm", seconds: null };
    for (const width of [28, 44]) {
      const side = sidebar.View.init(100, 30, true, 0, 0).withWidth(width).withWorkspaces(1, 0, [machine]);
      const lines = screen(side, [row]).split("\n");
      expect(lines[2]).toContain("nocap");
      expect(lines[2]).toContain([width === 28 ? compact : label, metrics].filter(Boolean).join(" "));
      expect(lines[3]).toContain("project");
      expect(side.hit(3, 3)).toEqual({ tag: "workspace", workspace: 0 });
    }
  }
  const longName = "build-server-with-a-long-name";
  row.machine = longName;
  row.connection_status = { label: "Uploading", compact: "↑", metrics: "42% 512 KiB/s", color: "warm", seconds: null };
  const narrow = sidebar.View.init(100, 30, true, 0, 0).withWidth(28).withWorkspaces(1, 0, [longName]);
  expect(screen(narrow, [row]).split("\n")[2]).toMatch(/… +(?:↑ +)?42% 512 KiB\/s/);
});

test("header quality comes from the current connection, without rating local or offline machines as healthy", () => {
  const {
    endpoints: [local, remote],
    view,
  } = world("local", "work");
  local.updated = remote.updated = 1;
  // Nothing is measured, nor shown, in a first connect's first second.
  expect(view.workspaceRows().map(row => row.link_quality)).toEqual([null, null]);
  local.status = remote.status = "online";
  expect(view.workspaceRows().map(row => row.link_quality)).toEqual([null, null]);
  local.stats.answer(20, false);
  remote.stats.answer(20, false);
  expect(view.workspaceRows().map(row => row.link_quality)).toEqual([null, 4]);
  for (const status of ["stalled", "offline", "connecting", "incompatible"] as const) {
    remote.status = status;
    expect(view.workspaceRows().map(row => row.link_quality)).toEqual([null, 0]);
  }
});
test("machine headers keep their timer visible when a state or machine name is clipped", () => {
  const {
    endpoints: [local, remote],
    view,
  } = world("local", "a-machine-name-wider-than-the-sidebar");
  local.updated = remote.updated = 1;
  remote.status = "connecting";
  Reflect.set(remote, "task", Promise.resolve());
  Reflect.set(remote, "task_started", performance.now() - 123000);
  Reflect.set(remote, "connecting", { since: performance.now() - 123000, from: null });
  const row = view.workspaceRows()[1];
  expect(row.connection_status?.seconds).toBe(123);
  for (const width of [24, 28, 44]) {
    const side = sidebar.View.init(100, 30, true, 0, 0).withWidth(width).withWorkspaces(1, 0, [row.machine]);
    const header = screen(side, [row]).split("\n")[2];
    expect(header).toContain("123s");
    expect(header).toContain("a-m");
    expect(header).not.toContain("retrying");
    expect(header).not.toContain("▂▄▆█");
    expect(header.indexOf("123s")).toBe(width - 6);
  }
});
test("connection transitions never move workspace content or status hitboxes", () => {
  for (const width of [24, 28, 44])
    for (const machine of ["work", "a-machine-name-wider-than-the-sidebar"])
      for (const active of [false, true])
        for (const resources of [false, true]) {
          const row = sidebar.workspaceEntry({
            id: viewerRef.workspace(1, 1),
            name: "my 世界 project é with a long title",
            cwd: "/project",
            active,
            machine,
            working: 2,
            attention: 1,
            unread: 3,
          });
          Object.assign(row.resources, { known: true, cpu: 17, memory: 12582912n });
          const side = sidebar.View.init(100, 30, true, 0, 0).withWidth(width).withWorkspaces(1, 0);
          side.resources.enabled = resources;
          const live = screen(side, [row]);
          const unread = side.unreadRange(row);
          for (const connecting of [true, false]) {
            row.unavailable = connecting ? "Connecting…" : "Incompatible";
            row.connecting = connecting;
            for (const now of [0, 400, 800, 1200, 1600])
              expect(screen(side, [row], "", now).replace(/[↔×]/g, " ")).toBe(live);
            expect(side.unreadRange(row)).toEqual(unread);
          }
          row.unavailable = "";
          row.connecting = false;
          row.connection_status = null;
          expect(screen(side, [row])).toBe(live);
        }
});
test("cached rows select only the machine while its replacement is loading", () => {
  const {
    endpoints: [, remote],
    view,
    chosen,
  } = world("local", "work");
  const old = view.workspaceRows()[1].id;
  remote.instance = "new-daemon";
  expect(view.workspaceRows()[1].id).toBe(old);
  view.selectRow(old);
  expect(chosen).toEqual([{ machine: "work", workspace: null }]);
  remote.workspaces_instance = remote.instance;
  view.selectRow(view.workspaceRows()[1].id);
  expect(chosen).toEqual([
    { machine: "work", workspace: null },
    { machine: "work", workspace: 1 },
  ]);
});

test("workspaces can be interleaved across disconnected machines and keep their saved order", () => {
  const {
    endpoints: [local, remote],
    view,
  } = world("local", "work");
  view.prefs.sidebar_render = "dual_workspace";
  local.updated = remote.updated = 1;
  local.workspaces.push(sidebar.workspaceEntry({ id: 2, name: "second local", cwd: "/second", active: false }));
  view.width = 100;
  view.height = 50;
  const save = spyOn(preferences, "update").mockImplementation(() => {});
  try {
    const before = view.workspaceRows().map(row => row.id);
    const side = view.sidebarView([]);
    const from = side.workspaceY(2),
      to = side.workspaceY(1);
    expect(view.workspaceDragInput(5, from, 0, false)).toBe(true);
    view.workspaceDragInput(5, to, 32, false);
    view.workspaceDragInput(5, to, 0, true);
    expect(view.workspaceRows().map(row => row.id)).toEqual([before[0], before[2], before[1]]);
    const saved = [...view.prefs.workspace_order];
    const other = world("local", "work");
    for (const endpoint of other.endpoints)
      endpoint.instance = endpoint.workspaces_instance = `${endpoint.name}-restarted`;
    other.endpoints[0].workspaces = local.workspaces;
    other.endpoints[0].updated = other.endpoints[1].updated = 1;
    other.view.prefs.workspace_order = saved;
    expect(other.view.workspaceRows().map(row => row.id)).toEqual([
      other.view.workspaceRef(1, other.endpoints[0].machine),
      other.view.workspaceRef(1, other.endpoints[1].machine),
      other.view.workspaceRef(2, other.endpoints[0].machine),
    ]);
    const grouped = view.sidebarView([]);
    expect([0, 1, 2].map(i => grouped.workspaceHeader(i))).toEqual([true, true, true]);
  } finally {
    save.mockRestore();
  }
});

test("a machine ordering workspaces by activity keeps its places among the others in its own order", () => {
  const {
    endpoints: [local, remote],
    view,
  } = world("local", "work");
  local.status = remote.status = "online";
  const model = { nodes: [], tabs: [], revision: 0 },
    snapshot = (names: string[], ids: number[], enabled: boolean) => ({
      workspace_auto_order: { enabled, pause_after: 5, stale_after: 10, archive_after: 480 },
      workspaces: ids.map(id => ({ id, name: names[id - 1], cwd: "/project", model })),
    });
  const locals = ["L1", "L2", "L3"],
    remotes = ["W1", "W2"];
  local.machine.runtime.receive(null as any, snapshot(locals, [1, 2, 3], false));
  remote.machine.runtime.receive(null as any, snapshot(remotes, [1, 2], false));
  const names = () => view.workspaceRows(true).map(row => row.name);
  // The viewer interleaves the machines: L1 W1 L2 W2 L3.
  const byName = new Map(view.workspaceRows(true).map(row => [row.name, row.id]));
  view.prefs.workspace_order = ["L1", "W1", "L2", "W2", "L3"].map(name => {
    const row = view.rowOf(byName.get(name)!)!;
    return JSON.stringify([row.machine.order_scope || row.machine.name, row.id]);
  });
  expect(names()).toEqual(["L1", "W1", "L2", "W2", "L3"]);
  // The local daemon orders its own by activity: L3, L1, L2.
  local.machine.runtime.receive(null as any, snapshot(locals, [3, 1, 2], true));
  expect(names()).toEqual(["L3", "W1", "L1", "W2", "L2"]);
  // The other machine, with auto-order off, keeps the viewer's order.
  remote.machine.runtime.receive(null as any, snapshot(remotes, [2, 1], false));
  expect(names()).toEqual(["L3", "W1", "L1", "W2", "L2"]);
});
test("a workspace missing from the saved order joins its own machine's rows", () => {
  const {
    endpoints: [local, remote],
    view,
  } = world("local", "work");
  local.status = remote.status = "online";
  const model = { nodes: [], tabs: [], revision: 0 },
    snapshot = (names: string[]) => ({
      workspaces: names.map((name, i) => ({ id: i + 1, name, cwd: "/project", model })),
    });
  local.machine.runtime.receive(null as any, snapshot(["L1", "L2"]));
  remote.machine.runtime.receive(null as any, snapshot(["W1"]));
  const names = () => view.workspaceRows(true).map(row => row.name);
  view.prefs.workspace_order = view.workspaceRows(true).map(row => {
    const ref = view.rowOf(row.id)!;
    return JSON.stringify([ref.machine.order_scope || ref.machine.name, ref.id]);
  });
  expect(names()).toEqual(["L1", "L2", "W1"]);
  // New on each machine: below its own last saved row, not after every machine.
  local.machine.runtime.receive(null as any, snapshot(["L1", "L2", "L3"]));
  remote.machine.runtime.receive(null as any, snapshot(["W1", "W2"]));
  expect(names()).toEqual(["L1", "L2", "L3", "W1", "W2"]);
});
test("collapsing an interleaved machine hides its cards without changing selection or saved order", () => {
  const {
    endpoints: [local, remote],
    view,
    chosen,
    workspaces,
  } = world("local", "work");
  local.status = remote.status = "online";
  remote.workspaces.push(sidebar.workspaceEntry({ id: 2, name: "second remote", cwd: "/second", active: false }));
  const original = view.workspaceRows().map(row => row.id);
  view.prefs.workspace_order = [original[1], original[0], original[2]].map(id =>
    JSON.stringify([view.rowOf(id)!.machine.order_scope, view.rowOf(id)!.id]),
  );
  const order = [...view.prefs.workspace_order];
  const machine = view.machine;
  view.toggleMachine(remote.machine);
  const folded = view.workspaceRows();
  expect(folded.map(row => row.id)).toEqual([original[1], original[0]]);
  expect(folded[0].collapsed).toBe(true);
  const side = sidebar.View.init(100, 30, true, 0, 0)
    .withWidth(44)
    .withWorkspaces(
      folded.length,
      0,
      folded.map(row => row.machine),
      folded.map(row => row.collapsed),
    );
  const rendered = screen(side, folded);
  expect(rendered).toContain("▸  work");
  expect(rendered).not.toContain("work project");
  expect(rendered).not.toContain("second remote");
  expect(rendered).toContain("local project");
  const header = sidebar.machineHeaderAt(side, 3, 2);
  expect(header?.machine).toBe("work");
  expect(side.hit(3, 2).tag).toBe("none");
  expect(side.hit(3, side.workspaceY(1))).toEqual({ tag: "workspace", workspace: 1 });
  expect(view.machine).toBe(machine);
  expect(chosen).toEqual([]);
  workspaces.show();
  workspaces.cursor = 2;
  workspaces.selectFilter();
  expect(view.machine).toBe(machine);
  expect(chosen).toEqual([]);
  expect(view.workspaceRows()).toHaveLength(1);
  view.toggleMachine(remote.machine);
  expect(view.workspaceRows().map(row => row.id)).toEqual([original[1], original[2]]);
  expect(view.prefs.workspace_order).toEqual(order);
});

test("workspace cycling skips intervention states but retains recovery and reveals collapsed machines", () => {
  const {
    endpoints: [local, remote],
    view,
  } = world("local", "work");
  local.status = "online";
  const select = spyOn(view, "selectRow").mockImplementation(() => {});
  try {
    for (const status of ["incompatible", "attention"] as const) {
      remote.status = status;
      view.navigateWorkspace(false);
      expect(select.mock.calls.at(-1)![0]).toBe(view.workspaceRef(1, local.machine));
    }
    for (const status of ["connecting", "stalled", "offline", "online"] as const) {
      remote.status = status;
      remote.machine.collapsed = true;
      view.navigateWorkspace(false);
      expect(select.mock.calls.at(-1)![0]).toBe(view.workspaceRef(1, remote.machine));
    }
  } finally {
    select.mockRestore();
  }
  view.selectRow(view.workspaceRef(1, remote.machine));
  expect(remote.machine.collapsed).toBe(false);
});

/** Machines whose daemons answer `workspace_auto_order.configure` as a
 * daemon does, each starting from `start`; null for one too old for it.
 * `sent` has what each received, `refuse` names those turning changes down. */
function autoOrderWorld(start: Record<string, { enabled: boolean; stale_after: number } | null>) {
  const names = Object.keys(start),
    w = world(...names),
    sent: Record<string, unknown[]> = {},
    refuse = new Set<string>(),
    settings = new Map<string, object | null>(),
    model = { nodes: [], tabs: [], revision: 0 },
    // The section's order, kept as machines report, stays off disk.
    save = spyOn(preferences, "update").mockImplementation(() => {});
  const snapshot = (name: string) => ({
    workspace_auto_order: settings.get(name) ?? undefined,
    workspaces: [{ id: 1, name: `${name} project`, cwd: "/project", model }],
    panes: [],
  });
  for (const e of w.endpoints) {
    const begin = start[e.name];
    settings.set(e.name, begin && { pause_after: 5, archive_after: 480, ...begin });
    sent[e.name] = [];
    e.updated = 1;
    e.status = "online";
    e.machine.connection = transport(async (op, fields: any) => {
      if (op !== "workspace_auto_order.configure") throw Error("UnexpectedRequest");
      sent[e.name].push(fields);
      if (refuse.has(e.name)) return { err: "InvalidThresholds" };
      const next = { ...settings.get(e.name), ...fields };
      settings.set(e.name, next);
      return { ok: true, workspace_auto_order: next };
    });
    w.view.receiveSnapshot(snapshot(e.name), e.machine);
  }
  const view: any = w.view;
  return {
    ...w,
    sent,
    refuse,
    settings,
    snapshot,
    /** Applies a setup choice, then waits for every machine's answer. */
    apply: async (value: object): Promise<void> => {
      await Reflect.get(view, "applySetup").call(view, value);
      await view.settle();
    },
    others: () => view.corgi_setup.auto_order_others,
    restore: () => save.mockRestore(),
  };
}
test("setup's auto-order changes go to every connected machine with the values shown", async () => {
  const on = { enabled: true, stale_after: 10 };
  const { endpoints, view, sent, refuse, settings, snapshot, apply, others, restore } = autoOrderWorld({
    local: { enabled: false, stale_after: 10 },
    work: { enabled: false, stale_after: 15 },
    pi: { enabled: true, stale_after: 10 },
    oldbox: null,
  });
  const [, work, pi] = endpoints;
  (view as any).openSetup();
  try {
    // Opening setup compares the others with this machine.
    expect(others()).toEqual([
      { name: "work", order: { enabled: false, pause_after: 5, stale_after: 15, archive_after: 480 }, rejected: false },
      { name: "pi", order: { ...on, pause_after: 5, archive_after: 480 }, rejected: false },
      { name: "oldbox", order: null, rejected: false },
    ]);
    // One switch turns every machine on with this one's thresholds; the one
    // too old for it hears nothing.
    await apply({ kind: "auto_order", on: true });
    const values = { ...on, archive_after: 480 };
    expect(sent).toEqual({ local: [values], work: [values], pi: [values], oldbox: [] });
    expect(others().map((m: any) => m.order)).toEqual([
      { ...values, pause_after: 5 },
      { ...values, pause_after: 5 },
      null,
    ]);
    // A machine away keeps its own values; nothing is queued for it.
    pi.status = "offline";
    await apply({ kind: "auto_order_threshold", field: "stale_after", minutes: 30 });
    expect(sent.pi).toEqual([values]);
    expect(sent.work.at(-1)).toEqual({ ...values, stale_after: 30 });
    expect(others().map((m: any) => m.name)).toEqual(["work", "oldbox"]);
    // Coming back sends nothing; setup names its difference.
    pi.status = "online";
    view.receiveSnapshot(snapshot("pi"), pi.machine);
    expect(sent.pi).toEqual([values]);
    expect(others()[1]).toEqual({ name: "pi", order: { ...values, pause_after: 5 }, rejected: false });
    // A machine turning the change down is named; the rest take it.
    refuse.add("work");
    await apply({ kind: "auto_order_threshold", field: "stale_after", minutes: 30 });
    expect(sent.pi.at(-1)).toEqual({ ...values, stale_after: 30 });
    expect(settings.get("pi")).toMatchObject({ stale_after: 30 });
    expect(view.message).toBe(" Auto-order: work did not accept the change");
    expect(others()[0]).toMatchObject({ name: "work", rejected: true });
    // Its next change that goes through clears it.
    refuse.delete("work");
    await apply({ kind: "auto_order_threshold", field: "archive_after", minutes: null });
    expect(sent.work.at(-1)).toEqual({ ...values, stale_after: 30, archive_after: 0 });
    expect(others()[0]).toMatchObject({ name: "work", rejected: false });
    // So does disconnecting.
    refuse.add("work");
    await apply({ kind: "auto_order", on: true });
    expect(others()[0].rejected).toBe(true);
    work.status = "offline";
    view.receiveSnapshot(snapshot("pi"), pi.machine);
    work.status = "online";
    view.receiveSnapshot(snapshot("work"), work.machine);
    expect(others()[0]).toMatchObject({ name: "work", rejected: false });
  } finally {
    restore();
    for (const e of endpoints) e.machine.runtime.destroy();
  }
});
test("quick auto-order changes add up, and every failure is told", async () => {
  const { endpoints, view, sent, refuse, apply, others, restore } = autoOrderWorld({
    local: { enabled: true, stale_after: 10 },
    work: { enabled: true, stale_after: 10 },
  });
  const [, work] = endpoints;
  view.width = 100;
  view.height = 30;
  try {
    // The second goes out before the first is answered, and keeps it.
    await Promise.all([
      apply({ kind: "auto_order_threshold", field: "stale_after", minutes: 30 }),
      apply({ kind: "auto_order_threshold", field: "archive_after", minutes: null }),
    ]);
    expect(sent.work).toEqual([
      { enabled: true, stale_after: 30, archive_after: 480 },
      { enabled: true, stale_after: 30, archive_after: 0 },
    ]);
    expect(view.runtime.workspace_auto_order).toMatchObject({ stale_after: 30, archive_after: null });
    // This machine and another turn it down: both are told.
    refuse.add("local");
    refuse.add("work");
    await apply({ kind: "auto_order", on: false });
    expect(view.message).toBe(
      " Stale after must be longer than the pause and shorter than archive after · Auto-order: work did not accept the change",
    );
    // A machine that drops while setup is closed is cleared of its refusal.
    work.status = "offline";
    view.compose(false);
    work.status = "online";
    (view as any).openSetup();
    expect(others()).toEqual([expect.objectContaining({ name: "work", rejected: false })]);
  } finally {
    restore();
    for (const e of endpoints) e.machine.runtime.destroy();
  }
});
test("a machine that drops mid-change holds up neither input nor the next change", async () => {
  const { endpoints, view, sent, settings, restore } = autoOrderWorld({
    local: { enabled: true, stale_after: 10 },
    work: { enabled: true, stale_after: 10 },
  });
  const [local, work] = endpoints;
  // Its answers wait for it to come back.
  const answers: ((reply: object) => void)[] = [];
  const answer = () => {
    for (const [i, reply] of answers.splice(0).entries())
      reply({ ok: true, workspace_auto_order: { pause_after: 5, ...(sent.work[i] as object) } });
  };
  work.machine.connection = transport(
    (op, fields: any) =>
      new Promise(resolve => {
        sent.work.push(fields);
        answers.push(resolve);
      }),
  );
  const apply = (value: object): Promise<void> => Reflect.get(view, "applySetup").call(view, value);
  try {
    (view as any).openSetup();
    await apply({ kind: "auto_order_threshold", field: "stale_after", minutes: 30 });
    // This machine took it, and setup shows it.
    await Bun.sleep(0);
    expect(settings.get("local")).toMatchObject({ stale_after: 30 });
    expect(view.corgi_setup?.auto_order).toMatchObject({ stale_after: 30 });
    // The next change builds on what setup shows, here another viewer's 20.
    view.receiveSnapshot(
      {
        workspace_auto_order: { enabled: true, pause_after: 5, stale_after: 20, archive_after: 480 },
        workspaces: [{ id: 1, name: "local project", cwd: "/project", model: { nodes: [], tabs: [], revision: 0 } }],
        panes: [],
      },
      local.machine,
    );
    await apply({ kind: "auto_order", on: false });
    expect(sent.local.at(-1)).toEqual({ enabled: false, stale_after: 20, archive_after: 480 });
    expect(sent.work).toHaveLength(2);
    // Once it answers, the change is told.
    answer();
    await view.settle();
    expect(work.machine.runtime.workspace_auto_order).toMatchObject({ enabled: false, stale_after: 20 });
    expect(view.message).toBe(" Auto-order workspaces off");
  } finally {
    answer();
    restore();
    for (const e of endpoints) e.machine.runtime.destroy();
  }
});
test("a change from setup on another machine builds on its values, not on one still unanswered", async () => {
  const { endpoints, view, sent, refuse, restore } = autoOrderWorld({
    local: { enabled: true, stale_after: 10 },
    work: { enabled: true, stale_after: 15 },
  });
  const [local, work] = endpoints;
  const answers: ((reply: object) => void)[] = [];
  local.machine.connection = transport(
    (op, fields: any) =>
      new Promise(resolve => {
        sent.local.push(fields);
        answers.push(resolve);
      }),
  );
  const apply = (value: object): Promise<void> => Reflect.get(view, "applySetup").call(view, value);
  try {
    // Work turns it down; this machine's answer is still out as the user moves to work.
    refuse.add("work");
    await apply({ kind: "auto_order", on: false });
    refuse.delete("work");
    view.switchMachine(work.machine);
    await apply({ kind: "auto_order_threshold", field: "archive_after", minutes: null });
    expect(sent.work.at(-1)).toEqual({ enabled: true, stale_after: 15, archive_after: 0 });
  } finally {
    for (const answer of answers)
      answer({
        ok: true,
        workspace_auto_order: { pause_after: 5, enabled: false, stale_after: 10, archive_after: 480 },
      });
    restore();
    for (const e of endpoints) e.machine.runtime.destroy();
  }
});
test("a machine connected before its first snapshot still takes setup's change", async () => {
  const { endpoints, view, sent, apply, others, restore } = autoOrderWorld({
    local: { enabled: false, stale_after: 10 },
    work: { enabled: false, stale_after: 10 },
  });
  const [, work] = endpoints;
  try {
    // Its settings are the ones cached from its last session.
    work.machine.runtime.workspaces.loaded = false;
    (view as any).openSetup();
    expect(others()).toEqual([]);
    await apply({ kind: "auto_order", on: true });
    expect(sent.work).toEqual([{ enabled: true, stale_after: 10, archive_after: 480 }]);
  } finally {
    restore();
    for (const e of endpoints) e.machine.runtime.destroy();
  }
});
test("connecting or reconnecting a machine never changes its auto-order", () => {
  const { endpoints, view, sent, snapshot, restore } = autoOrderWorld({
    local: { enabled: true, stale_after: 10 },
    work: { enabled: false, stale_after: 30 },
  });
  const [, work] = endpoints;
  try {
    work.status = "offline";
    work.status = "online";
    view.receiveSnapshot(snapshot("work"), work.machine);
    expect(sent).toEqual({ local: [], work: [] });
    expect(work.machine.runtime.workspace_auto_order?.enabled).toBe(false);
  } finally {
    restore();
  }
});
type Item = [id: number, name: string, step?: number, archived?: boolean];
/** Machines listing `machines`' workspaces (id, name, fade step, archived),
 * each ordering by activity unless `manual` names it; the combined section on. */
function sectionWorld(machines: Record<string, Item[]>, manual: string[] = [], answer = true) {
  const w = world(...Object.keys(machines)),
    lists = new Map(Object.entries(machines)),
    model = { nodes: [], tabs: [], revision: 0 },
    saved: Partial<preferences.Preferences>[] = [],
    save = spyOn(preferences, "update").mockImplementation(change => void saved.push(change));
  const endpoint = (name: string) => w.endpoints.find(e => e.name === name)!;
  /** Its daemon's snapshot: `items` in its own order. */
  const send = (name: string, items = lists.get(name)!, auto = !manual.includes(name)) => {
    lists.set(name, items);
    w.view.receiveSnapshot(
      {
        workspace_auto_order: { enabled: auto, pause_after: 5, stale_after: 10, archive_after: 480 },
        workspaces: items.map(([id, name, step = 0, archived = false]) => ({
          id,
          name,
          cwd: "/project",
          model,
          stale_step: step,
          archived,
        })),
        panes: [],
      },
      endpoint(name).machine,
    );
  };
  for (const e of w.endpoints) {
    e.updated = 1;
    e.status = "online";
  }
  w.view.prefs.combine_active_workspaces = true;
  if (answer) for (const name of lists.keys()) send(name);
  const label = (row: sidebar.WorkspaceEntry) => (w.view.rowOf(row.id)!.id < 0 ? `[${row.machine}]` : row.name);
  /** The rows once moving cards have landed. */
  const settled = () => {
    w.view.workspace_rows.discard();
    return w.view.workspaceRows();
  };
  return {
    ...w,
    endpoint,
    send,
    saved,
    settled,
    label,
    restore: () => save.mockRestore(),
    /** The list as drawn once settled: section rows, then `[machine]` headers and their rows. */
    layout: (rows = settled()) => rows.map(label),
    /** The section's rows. */
    active: () =>
      settled()
        .slice(0, w.view.sidebarView([]).workspace_section ?? 0)
        .map(label),
    section: () => w.view.sidebarView([]).workspace_section,
  };
}
test("the combined section lists every machine's active workspaces above each machine's stale ones", () => {
  const s = sectionWorld(
    {
      local: [
        [1, "A1"],
        [2, "A2"],
        [3, "A3", 2],
      ],
      work: [
        [1, "B1"],
        [2, "B2", 1],
      ],
      old: [
        [1, "C1"],
        [2, "C2"],
      ],
    },
    ["old"],
  );
  try {
    // The machine without auto-order keeps all its rows, in its manual order, in its block.
    expect(s.layout()).toEqual(["A1", "A2", "B1", "[local]", "A3", "[work]", "B2", "[old]", "C1", "C2"]);
    expect(s.section()).toBe(3);
    // No machine header inside the section: its rows name their machine in a tag.
    const rows = s.view.workspaceRows();
    expect(rows.slice(0, 3).map(row => [row.machine, row.tag])).toEqual([
      ["", "local"],
      ["", "local"],
      ["", "work"],
    ]);
    expect(rows.slice(3).map(row => [row.machine, row.tag])).toEqual([
      ["local", ""],
      ["local", ""],
      ["work", ""],
      ["work", ""],
      ["old", ""],
      ["old", ""],
      ["old", ""],
    ]);
    const side = s.view.sidebarView([]);
    expect(rows.map((_, i) => side.workspaceHeader(i))).toEqual([
      false,
      false,
      false,
      true,
      false,
      true,
      false,
      true,
      false,
      false,
    ]);
    // A machine header takes only its header line.
    expect(side.workspace_collapsed).toEqual([false, false, false, true, false, true, false, true, false, false]);
    // A machine whose workspaces are all active keeps its header below the section.
    s.send("work", [
      [1, "B1"],
      [2, "B2"],
    ]);
    expect(s.layout()).toEqual(["A1", "A2", "B1", "B2", "[local]", "A3", "[work]", "[old]", "C1", "C2"]);
    // Every one stale: the heading stays, counting none.
    s.send("local", [
      [3, "A3", 2],
      [1, "A1", 1],
      [2, "A2", 1],
    ]);
    s.send("work", [
      [1, "B1", 1],
      [2, "B2", 1],
    ]);
    expect(s.layout()).toEqual(["[local]", "A3", "A1", "A2", "[work]", "B1", "B2", "[old]", "C1", "C2"]);
    expect(s.section()).toBe(0);
  } finally {
    s.restore();
  }
});
test("the compact tree never combines: it keeps each machine's rows under its own line", () => {
  const s = sectionWorld({
    local: [
      [1, "A1"],
      [2, "A2", 2],
    ],
    work: [
      [1, "B1"],
      [2, "B2", 1],
    ],
  });
  try {
    expect(s.section()).toBe(2);
    s.view.prefs.sidebar_render = "unified_workspace";
    s.view.workspace_rows.place();
    expect(s.section()).toBeNull();
    expect(s.layout()).not.toContain("[local]");
    expect(s.view.workspaceRows().every(row => row.tag === "")).toBe(true);
  } finally {
    s.restore();
  }
});
test("without the combined section's conditions the list is spec 010's", () => {
  const s = sectionWorld({
    local: [
      [1, "A1"],
      [2, "A2", 2],
    ],
    work: [[1, "B1"]],
  });
  try {
    expect(s.layout()).toEqual(["A1", "B1", "[local]", "A2", "[work]"]);
    const plain = () => {
      s.view.prefs.combine_active_workspaces = false;
      const rows = s.view.workspaceRows();
      s.view.prefs.combine_active_workspaces = true;
      return rows;
    };
    const off = plain();
    expect(s.layout(off)).toEqual(["A1", "A2", "B1"]);
    expect(off.map(row => [row.machine, row.tag])).toEqual([
      ["local", ""],
      ["local", ""],
      ["work", ""],
    ]);
    // The machine filter on one machine.
    s.view.machine_filter = s.endpoint("work").machine;
    expect(s.layout()).toEqual(["B1"]);
    expect(s.section()).toBeNull();
    s.view.machine_filter = null;
    expect(s.layout()).toEqual(["A1", "B1", "[local]", "A2", "[work]"]);
    // No listed machine ordering by activity.
    s.send("local", undefined, false);
    s.send("work", undefined, false);
    expect(s.view.workspaceRows()).toEqual(plain());
    expect(s.section()).toBeNull();
    // One machine alone.
    const single = sectionWorld({ local: [[1, "A1"]] });
    try {
      expect(single.layout()).toEqual(["A1"]);
      expect(single.section()).toBeNull();
    } finally {
      single.restore();
    }
  } finally {
    s.restore();
  }
});
test("the section keeps its order: joins go to the bottom, leaves close up, hidden machines keep their places", () => {
  const s = sectionWorld({
    local: [
      [1, "A1"],
      [2, "A2"],
      [3, "A3", 2],
    ],
    work: [
      [1, "B1"],
      [2, "B2", 1],
    ],
  });
  const work = s.endpoint("work");
  try {
    expect(s.active()).toEqual(["A1", "A2", "B1"]);
    const key = (machine: string, id: number) =>
      JSON.stringify([s.endpoint(machine).machine.order_scope || machine, id]);
    expect(s.view.prefs.active_order).toEqual([key("local", 1), key("local", 2), key("work", 1)]);
    expect(s.saved.at(-1)).toEqual({ active_order: s.view.prefs.active_order });
    // B2 wakes: the bottom of the section.
    s.send("work", [
      [1, "B1"],
      [2, "B2"],
    ]);
    expect(s.active()).toEqual(["A1", "A2", "B1", "B2"]);
    // A machine's own order changing inside the section changes nothing.
    s.send("local", [
      [2, "A2"],
      [1, "A1"],
      [3, "A3", 2],
    ]);
    expect(s.active()).toEqual(["A1", "A2", "B1", "B2"]);
    // B1 goes stale: it leaves, the rest keep their order.
    s.send("work", [
      [2, "B2"],
      [1, "B1", 1],
    ]);
    expect(s.layout()).toEqual(["A1", "A2", "B2", "[local]", "A3", "[work]", "B1"]);
    // Disconnected: its rows wait in its block, their places kept.
    work.status = "offline";
    expect(s.layout()).toEqual(["A1", "A2", "[local]", "A3", "[work]", "B2", "B1"]);
    // A3 wakes meanwhile: it joins after B2's kept place.
    s.send("local", [
      [2, "A2"],
      [1, "A1"],
      [3, "A3"],
    ]);
    expect(s.view.prefs.active_order).toEqual([key("local", 1), key("local", 2), key("work", 2), key("local", 3)]);
    work.status = "online";
    expect(s.active()).toEqual(["A1", "A2", "B2", "A3"]);
    // Reconnected but not loaded yet, or replaced and not answered yet: still kept.
    work.machine.runtime.workspaces.loaded = false;
    s.send("local");
    expect(s.view.prefs.active_order).toContain(key("work", 2));
    work.machine.runtime.workspaces.loaded = true;
    // Collapsed: its active rows stay in the section; only its stale B1 folds away.
    s.view.toggleMachine(work.machine);
    expect(s.layout()).toEqual(["A1", "A2", "B2", "A3", "[local]", "[work]"]);
    s.send("local");
    s.view.toggleMachine(work.machine);
    expect(s.layout()).toEqual(["A1", "A2", "B2", "A3", "[local]", "[work]", "B1"]);
    // Filtered out: the same.
    s.view.machine_filter = s.endpoint("local").machine;
    s.send("local");
    s.view.machine_filter = null;
    expect(s.active()).toEqual(["A1", "A2", "B2", "A3"]);
    // Archived or gone: it leaves.
    s.send("local", [
      [2, "A2", 0, true],
      [3, "A3"],
    ]);
    expect(s.active()).toEqual(["B2", "A3"]);
    // A machine let go takes its entries along.
    s.view.forget(work.machine);
    expect(s.view.prefs.active_order).toEqual([key("local", 3)]);
  } finally {
    s.restore();
  }
});
test("a machine going online after its first snapshot takes its place before it shows, with no reshuffle later", () => {
  const s = sectionWorld({ local: [[1, "A1"]], work: [[1, "B1"]] }, [], false);
  try {
    // Its first snapshot comes while it still connects, as at startup.
    s.endpoint("local").status = "offline";
    s.endpoint("local").status = "connecting";
    expect(s.endpoint("local").machine.presence().online).toBe(false);
    s.send("work");
    s.send("local");
    s.endpoint("local").status = "online";
    expect(s.view.workspaceRows().map(s.label)).toEqual(["A1", "B1", "[local]", "[work]"]);
    // The next snapshot changes nothing on screen.
    s.send("work");
    const rows = s.view.workspaceRows();
    expect(rows.map(s.label)).toEqual(["A1", "B1", "[local]", "[work]"]);
    expect(rows.every(row => row.fade === null)).toBe(true);
  } finally {
    s.restore();
  }
});
test("workspaces waking in one snapshot join the bottom in their machine's own order", () => {
  const s = sectionWorld({
    local: [[1, "A1"]],
    work: [
      [1, "B1"],
      [3, "B3", 1],
      [2, "B2", 1],
    ],
  });
  try {
    expect(s.active()).toEqual(["A1", "B1"]);
    s.send("work", [
      [1, "B1"],
      [3, "B3"],
      [2, "B2"],
    ]);
    expect(s.active()).toEqual(["A1", "B1", "B3", "B2"]);
  } finally {
    s.restore();
  }
});
test("after a start, workspaces with no saved place join in machine order, whichever machine answers first", () => {
  const s = sectionWorld(
    {
      local: [
        [2, "A2"],
        [1, "A1"],
      ],
      work: [
        [2, "B2"],
        [1, "B1"],
      ],
      pi: [[1, "C1"]],
    },
    [],
    false,
  );
  try {
    // A3 has a saved place from before; the rest woke while no viewer watched.
    const a3 = JSON.stringify([s.endpoint("local").machine.order_scope, 3]);
    s.view.prefs.active_order = [a3];
    // Kept whether or not the section shows.
    s.view.prefs.combine_active_workspaces = false;
    s.send("pi");
    s.send("work");
    s.send("local", [
      [3, "A3"],
      [2, "A2"],
      [1, "A1"],
    ]);
    s.view.prefs.combine_active_workspaces = true;
    expect(s.active()).toEqual(["A3", "A2", "A1", "B2", "B1", "C1"]);
    // One waking later joins the bottom.
    s.send("work", [
      [2, "B2"],
      [1, "B1"],
      [3, "B3"],
    ]);
    expect(s.active()).toEqual(["A3", "A2", "A1", "B2", "B1", "C1", "B3"]);
    // Rows not in the saved order yet, as before the upkeep, go in machine order too.
    s.view.prefs.active_order = [];
    expect(s.active()).toEqual(["A3", "A2", "A1", "B2", "B1", "B3", "C1"]);
  } finally {
    s.restore();
  }
});
test("a snapshot's upkeep of the section's order saves quietly, and again with the next snapshot", () => {
  const s = sectionWorld({
    local: [
      [1, "A1"],
      [2, "A2", 1],
    ],
    work: [[1, "B1"]],
  });
  try {
    s.view.message = "";
    expect(s.active()).toEqual(["A1", "B1"]);
    // Another viewer here holds the lock as A2 wakes.
    spyOn(preferences, "update").mockImplementationOnce(() => {
      throw Error("Preferences are being saved by another viewer. Try again.");
    });
    const saves = s.saved.length;
    s.send("local", [
      [1, "A1"],
      [2, "A2"],
    ]);
    expect(s.view.message).toBe("");
    expect(s.saved).toHaveLength(saves);
    expect(s.active()).toEqual(["A1", "B1", "A2"]);
    // The next snapshot saves it, though the order stayed.
    s.send("work");
    expect(s.saved.at(-1)).toEqual({ active_order: s.view.prefs.active_order });
    expect(s.view.prefs.active_order).toHaveLength(3);
  } finally {
    s.restore();
  }
});
test("the section's order outlives the viewer and follows another viewer on the computer", () => {
  const s = sectionWorld({
    local: [[1, "A1"]],
    work: [
      [1, "B1"],
      [2, "B2"],
    ],
  });
  try {
    expect(s.active()).toEqual(["A1", "B1", "B2"]);
    const saved = [...s.view.prefs.active_order].reverse();
    // Another viewer on this computer rearranged it.
    const watched = new Map<string, () => void>(),
      observe = spyOn(keybindingFile, "observe").mockImplementation((file, changed) => {
        watched.set(file, changed);
        return () => {};
      }),
      load = spyOn(preferences, "load").mockReturnValue(s.view.prefs),
      viewer = spyOn(preferences, "inspectViewer").mockReturnValue(
        Object.assign(new preferences.Preferences(), { active_order: saved }),
      );
    try {
      s.view.loadPreferences();
      watched.get(preferences.paths().viewer)!();
    } finally {
      observe.mockRestore();
      load.mockRestore();
      viewer.mockRestore();
    }
    expect(s.active()).toEqual(["B2", "B1", "A1"]);
    // A new viewer, its machines renamed but the same, takes up the saved order.
    const next = sectionWorld({
      local: [[1, "A1"]],
      lab: [
        [1, "B1"],
        [2, "B2"],
      ],
    });
    try {
      next.endpoint("lab").machine.order_scope = s.endpoint("work").machine.order_scope;
      next.endpoint("local").machine.order_scope = s.endpoint("local").machine.order_scope;
      next.view.prefs.active_order = saved;
      next.send("local");
      expect(next.active()).toEqual(["B2", "B1", "A1"]);
    } finally {
      next.restore();
    }
  } finally {
    s.restore();
  }
});
test("keyboard cycling follows the cards shown and skips collapsed machines' blocks", () => {
  const s = sectionWorld({
    local: [
      [1, "A1"],
      [2, "A2", 1],
    ],
    work: [
      [1, "B1"],
      [2, "B2", 1],
    ],
  });
  const select = spyOn(s.view, "selectRow").mockImplementation(() => {});
  try {
    const cycle = () => {
      const names: string[] = [];
      for (let i = 0; i < 4; i++) {
        s.view.navigateWorkspace(true);
        const key = select.mock.calls.at(-1)![0];
        names.push(s.view.workspaceRows(false, true).find(row => row.id === key)!.name);
        s.view.switchMachine(s.view.rowOf(key)!.machine);
        s.view.machine.navigation.workspace_id = s.view.rowOf(key)!.id;
      }
      return names;
    };
    expect(s.layout(s.view.workspaceRows(false, true))).toEqual(["A1", "B1", "A2", "B2"]);
    // A collapsed machine's section card stays in the cycle; its folded block doesn't.
    s.view.toggleMachine(s.endpoint("work").machine);
    expect(s.layout()).toEqual(["A1", "B1", "[local]", "A2", "[work]"]);
    expect(s.layout(s.view.workspaceRows(false, true))).toEqual(["A1", "B1", "A2"]);
    s.view.machine.navigation.workspace_id = 1;
    expect(cycle()).toEqual(["B1", "A2", "A1", "B1"]);
    // In B2 when its machine folds: the next step is the first section card.
    s.view.switchMachine(s.endpoint("work").machine);
    s.view.machine.navigation.workspace_id = 2;
    s.view.navigateWorkspace(true);
    expect(select.mock.calls.at(-1)![0]).toBe(s.view.workspaceRef(1, s.endpoint("local").machine));
  } finally {
    select.mockRestore();
    s.restore();
  }
});
test("selecting a folded machine's section card keeps it folded; a hidden card unfolds it", () => {
  const s = sectionWorld({
    local: [[1, "A1"]],
    work: [
      [1, "B1"],
      [2, "B2", 1],
    ],
  });
  const work = s.endpoint("work").machine;
  try {
    s.view.toggleMachine(work);
    s.view.selectRow(s.view.workspaceRef(1, work));
    expect(work.collapsed).toBe(true);
    s.view.selectRow(s.view.workspaceRef(2, work));
    expect(work.collapsed).toBe(false);
  } finally {
    s.restore();
  }
});
test("collapsing every machine leaves the section and one header line per machine", () => {
  const s = sectionWorld(
    {
      local: [
        [1, "A1"],
        [2, "A2", 1],
      ],
      work: [
        [1, "B1"],
        [2, "B2", 1],
      ],
      old: [[1, "C1"]],
    },
    ["old"],
  );
  try {
    for (const name of ["local", "work", "old"]) s.view.toggleMachine(s.endpoint(name).machine);
    expect(s.layout()).toEqual(["A1", "B1", "[local]", "[work]", "[old]"]);
    expect(s.section()).toBe(2);
    // Away while collapsed: its card leaves, then returns to its place, still collapsed.
    s.endpoint("work").status = "offline";
    expect(s.layout()).toEqual(["A1", "[local]", "[work]", "[old]"]);
    s.endpoint("work").status = "online";
    expect(s.layout()).toEqual(["A1", "B1", "[local]", "[work]", "[old]"]);
    expect(s.endpoint("work").machine.collapsed).toBe(true);
  } finally {
    s.restore();
  }
});
test("over many state changes, active workspaces stay above stale ones and keep their order", () => {
  const ids = [1, 2, 3, 4, 5];
  const s = sectionWorld({
    local: ids.map((id): Item => [id, `A${id}`]),
    work: ids.map((id): Item => [id, `B${id}`]),
  });
  try {
    // Each machine's daemon: active ones in their order, a waking one at their end, then stale ones.
    const daemons = {
      local: { active: [...ids], stale: [] as number[] },
      work: { active: [...ids], stale: [] as number[] },
    };
    let seed = 7;
    const next = () => (seed = (seed * 48271) % 2147483647) % 1000;
    let before = s.active();
    for (let step = 0; step < 60; step++) {
      const machine = next() % 2 ? "local" : "work",
        d = daemons[machine],
        id = ids[next() % ids.length],
        prefix = machine === "local" ? "A" : "B";
      if (d.stale.includes(id)) {
        d.stale = d.stale.filter(i => i !== id);
        d.active.push(id);
      } else if (next() % 3 === 0) {
        d.active = d.active.filter(i => i !== id);
        d.stale.unshift(id);
      }
      // Otherwise an agent changed state in an active workspace; the daemon keeps its order.
      s.send(machine, [...d.active.map((i): Item => [i, prefix + i]), ...d.stale.map((i): Item => [i, prefix + i, 1])]);
      const rows = s.settled(),
        count = s.section()!,
        shown = rows.slice(0, count).map(s.label);
      // SC-001: every section row is active, every stale one below it.
      for (const row of rows.slice(0, count)) expect(row.stale_step).toBe(0);
      for (const row of rows.slice(count)) if (s.view.rowOf(row.id)!.id > 0) expect(row.stale_step).toBeGreaterThan(0);
      // SC-003: the order changes only by joins and leaves.
      const kept = before.filter(name => shown.includes(name));
      expect(shown.slice(0, kept.length)).toEqual(kept);
      before = shown;
    }
  } finally {
    s.restore();
  }
});
test("a card that passes only machine headers joining or leaving the section fades too", () => {
  const s = sectionWorld({ local: [[1, "A1"]], work: [[1, "B1"]] });
  const land = () => s.view.workspace_rows.step(Number.MAX_SAFE_INTEGER);
  try {
    expect(s.layout()).toEqual(["A1", "B1", "[local]", "[work]"]);
    // B1 goes stale: no other card lies between its two places.
    s.send("work", [[1, "B1", 1]]);
    let rows = s.view.workspaceRows();
    expect(rows.map(s.label)).toEqual(["A1", "B1", "[local]", "[work]"]);
    expect(rows[1].fade).toBe(0);
    land();
    rows = s.view.workspaceRows();
    expect(rows.map(s.label)).toEqual(["A1", "[local]", "[work]", "B1"]);
    expect(rows[3].fade).toBe(1);
    // It wakes and comes back the same way.
    s.view.workspace_rows.step(Number.MAX_SAFE_INTEGER);
    s.send("work", [[1, "B1"]]);
    rows = s.view.workspaceRows();
    expect(rows.map(s.label)).toEqual(["A1", "[local]", "[work]", "B1"]);
    expect(rows[3].fade).toBe(0);
    land();
    expect(s.view.workspaceRows().map(s.label)).toEqual(["A1", "B1", "[local]", "[work]"]);
  } finally {
    s.restore();
  }
});
test("a collapsed machine's cards fade leaving and joining the section, without cutting other fades short", () => {
  const s = sectionWorld({
    local: [
      [1, "A1"],
      [2, "A2", 1],
    ],
    work: [
      [1, "B1"],
      [2, "B2", 1],
    ],
  });
  const drawn = () => {
    const rows = s.view.workspaceRows();
    return { names: rows.map(s.label), fades: rows.map(row => row.fade) };
  };
  const land = () => s.view.workspace_rows.step(Number.MAX_SAFE_INTEGER);
  // Only `land` moves a fade on.
  setSystemTime(new Date(10_000));
  try {
    s.view.toggleMachine(s.endpoint("work").machine);
    expect(drawn().names).toEqual(["A1", "B1", "[local]", "A2", "[work]"]);
    // A2 wakes while B1, on the folded machine, goes stale: both fade out where they are.
    s.send("local", [
      [1, "A1"],
      [2, "A2"],
    ]);
    s.send("work", [
      [1, "B1", 1],
      [2, "B2", 1],
    ]);
    expect(drawn()).toEqual({ names: ["A1", "B1", "[local]", "A2", "[work]"], fades: [null, 0, null, 0, null] });
    // B1 goes into its folded block; A2 fades in at the bottom of the section.
    land();
    expect(drawn()).toEqual({ names: ["A1", "A2", "[local]", "[work]"], fades: [null, 1, null, null] });
    // B1 wakes: it fades in at the bottom of the section.
    s.send("work", [
      [1, "B1"],
      [2, "B2", 1],
    ]);
    expect(drawn().names).toEqual(["A1", "A2", "[local]", "[work]"]);
    land();
    expect(drawn()).toEqual({ names: ["A1", "A2", "B1", "[local]", "[work]"], fades: [null, 1, 1, null, null] });
  } finally {
    setSystemTime();
    s.restore();
  }
});
test("joining and leaving the section fade; connecting, folding, filtering and the option snap", () => {
  const s = sectionWorld({
    local: [
      [1, "A1"],
      [2, "A2", 1],
    ],
    work: [
      [1, "B1"],
      [2, "B2", 1],
    ],
  });
  const drawn = () => {
    const rows = s.view.workspaceRows(),
      count = s.view.sidebarView([], rows).workspace_section;
    return { names: rows.map(s.label), count, rows };
  };
  const land = () => s.view.workspace_rows.step(Number.MAX_SAFE_INTEGER);
  try {
    expect(drawn().names).toEqual(["A1", "B1", "[local]", "A2", "[work]", "B2"]);
    // B2 wakes: it fades out in its block, still drawn as a block row...
    s.send("work", [
      [1, "B1"],
      [2, "B2"],
    ]);
    let now = drawn();
    expect(now.names).toEqual(["A1", "B1", "[local]", "A2", "[work]", "B2"]);
    expect(now.count).toBe(2);
    const fading = now.rows.at(-1)!;
    expect([fading.fade, fading.machine, fading.tag]).toEqual([0, "work", ""]);
    // ...then fades in at the bottom of the section, tagged.
    land();
    now = drawn();
    expect(now.names).toEqual(["A1", "B1", "B2", "[local]", "A2", "[work]"]);
    expect(now.count).toBe(3);
    expect([now.rows[2].fade, now.rows[2].machine, now.rows[2].tag]).toEqual([1, "", "work"]);
    // A1 goes stale: it leaves the same way.
    s.send("local", [
      [1, "A1", 1],
      [2, "A2", 1],
    ]);
    now = drawn();
    expect([now.names[0], now.rows[0].fade, now.rows[0].tag, now.count]).toEqual(["A1", 0, "local", 3]);
    land();
    expect(drawn().names).toEqual(["B1", "B2", "[local]", "A1", "A2", "[work]"]);
    s.view.workspace_rows.discard();
    // A machine dropping or coming back moves its rows at once.
    s.endpoint("work").status = "offline";
    now = drawn();
    expect(now.names).toEqual(["[local]", "A1", "A2", "[work]", "B1", "B2"]);
    expect(now.rows.every(row => row.fade === null)).toBe(true);
    s.endpoint("work").status = "online";
    expect(drawn().names).toEqual(["B1", "B2", "[local]", "A1", "A2", "[work]"]);
    // So do folding, the machine filter and the option.
    for (const change of [
      () => s.view.toggleMachine(s.endpoint("local").machine),
      () => (s.view.machine_filter = s.endpoint("work").machine),
      () => (s.view.prefs.combine_active_workspaces = false),
    ]) {
      const before = drawn().names;
      change();
      now = drawn();
      expect(now.names).not.toEqual(before);
      expect(now.rows.every(row => row.fade === null)).toBe(true);
      s.view.machine_filter = null;
      s.endpoint("local").machine.collapsed = false;
      s.view.prefs.combine_active_workspaces = true;
      drawn();
    }
  } finally {
    s.restore();
  }
});
test("the combine option switches the list at once, from setup or from another viewer on the computer", async () => {
  const s = sectionWorld({
    local: [
      [1, "A1"],
      [2, "A2", 1],
    ],
    work: [[1, "B1"]],
  });
  const combined = ["A1", "B1", "[local]", "A2", "[work]"],
    plain = ["A1", "A2", "B1"],
    drawn = () => s.view.workspaceRows();
  try {
    s.view.prefs.combine_active_workspaces = false;
    drawn();
    await Reflect.get(s.view, "applySetup").call(s.view, { kind: "combine_active", on: true });
    expect(s.saved.at(-1)).toEqual({ combine_active_workspaces: true });
    expect(s.view.message).toBe(" Active workspaces of all machines together on top");
    expect(drawn().map(s.label)).toEqual(combined);
    expect(drawn().every(row => row.fade === null)).toBe(true);
    // Another viewer here turns it off in config.json.
    const watched = new Map<string, () => void>(),
      observe = spyOn(keybindingFile, "observe").mockImplementation((file, changed) => {
        watched.set(file, changed);
        return () => {};
      }),
      load = spyOn(preferences, "load").mockReturnValue(s.view.prefs),
      config = spyOn(preferences, "inspectConfig").mockReturnValue({
        prefs: Object.assign(new preferences.Preferences(), { combine_active_workspaces: false }),
        problems: [],
      });
    try {
      s.view.loadPreferences();
      watched.get(preferences.paths().config)!();
    } finally {
      observe.mockRestore();
      load.mockRestore();
      config.mockRestore();
    }
    expect(s.view.prefs.combine_active_workspaces).toBe(false);
    expect(drawn().map(s.label)).toEqual(plain);
    expect(drawn().every(row => row.fade === null)).toBe(true);
    await Reflect.get(s.view, "applySetup").call(s.view, { kind: "combine_active", on: false });
    expect(s.view.message).toBe(" Active workspaces stay with their machines");
  } finally {
    s.restore();
  }
});
test("the combined list draws the gold heading, tagged section cards and machine headers below", () => {
  const s = sectionWorld({
    local: [
      [1, "api-server"],
      [2, "old-experiment", 2],
    ],
    work: [[1, "docs-site"]],
  });
  try {
    s.view.width = 100;
    s.view.height = 40;
    const rows = s.settled(),
      side = s.view.sidebarView([], rows).withWidth(40),
      lines = screen(side, rows).split("\n");
    const at = (text: string) => lines.findIndex(line => line.includes(text));
    expect(lines[2]).toMatch(/━ ▶ active 2 ━/);
    expect(lines[2]).not.toMatch(/[▾▸]/);
    expect(lines[at("api-server")]).toMatch(/api-server\s+local/);
    expect(lines[at("docs-site")]).toMatch(/docs-site\s+work/);
    // Below the section: each machine's header, its stale card untagged.
    expect(at("▾  local")).toBeGreaterThan(at("docs-site"));
    expect(lines[at("old-experiment")]).not.toMatch(/old-experiment\s+local/);
    expect(at("▾  work")).toBeGreaterThan(at("old-experiment"));
    // The heading is no machine header to click.
    expect(sidebar.machineHeaderAt(side, 3, 2)).toBeNull();
    expect(sidebar.machineHeaderAt(side, 3, at("▾  local"))?.machine).toBe("local");
  } finally {
    s.restore();
  }
});
test("the frame the viewer draws shows the combined layout its clicks hit", () => {
  const s = sectionWorld({
    local: [
      [1, "api-server"],
      [2, "old-experiment", 2],
    ],
    work: [[1, "docs-site"]],
  });
  try {
    s.view.width = 100;
    s.view.height = 40;
    s.view.prefs.corgi_intensity = 0;
    const output = s.view.compose(false) as string,
      terminal = new Terminal(100, 40);
    let lines: string[];
    try {
      terminal.feed(output);
      lines = terminal.text().split("\n");
    } finally {
      terminal.destroy();
    }
    const at = (text: string) => lines.findIndex(line => line.includes(text)),
      side = s.view.sidebarView([]);
    expect(lines[2]).toMatch(/▶ active 2/);
    expect(at("api-server")).toBe(side.workspaceY(0));
    expect(at("docs-site")).toBe(side.workspaceY(1));
    // A header with every row in the section draws no card of its own.
    expect(at("▾  work")).toBe(side.workspaceY(4) - 1);
    expect(lines[at("▾  work") + 1]).not.toMatch(/work/);
    expect(at("old-experiment")).toBe(side.workspaceY(3));
  } finally {
    s.view.runtime.destroy();
    s.restore();
  }
});
/** Drags row `from` of `s`'s list onto the pointer row of row `to`, or below the last row. */
function dragRow(s: ReturnType<typeof sectionWorld>, from: number, to: number) {
  const side = s.view.sidebarView([]),
    rows = s.view.workspaceRows(),
    y = to < rows.length ? side.workspaceY(to) : side.workspaceY(rows.length - 1) + side.workspaceRows();
  expect(s.view.workspaceDragInput(5, side.workspaceY(from), 0, false)).toBe(true);
  s.view.workspaceDragInput(5, y, 32, false);
  s.view.workspaceDragInput(5, y, 0, true);
}
test("section rows move anywhere in the section across machines, kept by the viewer alone", () => {
  const s = sectionWorld(
    {
      local: [
        [1, "A1"],
        [2, "A2"],
        [3, "A3", 1],
      ],
      work: [
        [1, "B1"],
        [2, "B2", 1],
      ],
      old: [
        [1, "C1"],
        [2, "C2"],
      ],
    },
    ["old"],
  );
  const moves = spyOn(s.view as any, "moveOn").mockImplementation(() => {});
  s.view.width = 100;
  s.view.height = 80;
  try {
    expect(s.layout()).toEqual(["A1", "A2", "B1", "[local]", "A3", "[work]", "B2", "[old]", "C1", "C2"]);
    const order = [...s.view.prefs.workspace_order];
    // B1 above A1, then A1 to the section's end.
    dragRow(s, 2, 0);
    expect(s.view.workspaceRows().every(row => row.fade === null)).toBe(true);
    expect(s.layout()).toEqual(["B1", "A1", "A2", "[local]", "A3", "[work]", "B2", "[old]", "C1", "C2"]);
    dragRow(s, 1, 3);
    expect(s.active()).toEqual(["B1", "A2", "A1"]);
    expect(s.saved.at(-1)).toEqual({ active_order: s.view.prefs.active_order });
    // No machine hears of it, and the order without the section stays.
    expect(moves).not.toHaveBeenCalled();
    expect(s.view.prefs.workspace_order).toEqual(order);
    // A folded machine's section card stays, and drags like any other.
    s.view.toggleMachine(s.endpoint("work").machine);
    expect(s.active()).toEqual(["B1", "A2", "A1"]);
    dragRow(s, 0, 3);
    expect(s.active()).toEqual(["A2", "A1", "B1"]);
    expect(s.endpoint("work").machine.collapsed).toBe(true);
    s.view.toggleMachine(s.endpoint("work").machine);
    // Kept for the next viewer.
    const next = sectionWorld(
      {
        local: [
          [1, "A1"],
          [2, "A2"],
          [3, "A3", 1],
        ],
        work: [
          [1, "B1"],
          [2, "B2", 1],
        ],
      },
      [],
      false,
    );
    try {
      for (const name of ["local", "work"])
        next.endpoint(name).machine.order_scope = s.endpoint(name).machine.order_scope;
      next.view.prefs.active_order = [...s.view.prefs.active_order];
      next.send("local");
      next.send("work");
      expect(next.active()).toEqual(["A2", "A1", "B1"]);
    } finally {
      next.restore();
    }
  } finally {
    moves.mockRestore();
    s.restore();
  }
});
test("in the combined layout only section rows and manual blocks move; the rest snaps back", () => {
  const s = sectionWorld(
    {
      local: [
        [1, "A1"],
        [2, "A2", 1],
      ],
      work: [
        [1, "B1"],
        [2, "B2", 1],
      ],
      old: [
        [1, "C1"],
        [2, "C2"],
        [3, "C3"],
      ],
    },
    ["old"],
  );
  const moves = spyOn(s.view as any, "moveOn").mockImplementation(() => {});
  s.view.width = 100;
  s.view.height = 80;
  try {
    const start = ["A1", "B1", "[local]", "A2", "[work]", "B2", "[old]", "C1", "C2", "C3"];
    expect(s.layout()).toEqual(start);
    const saved = { active: [...s.view.prefs.active_order], order: [...s.view.prefs.workspace_order] };
    const refused = (from: number, to: number) => {
      dragRow(s, from, to);
      expect(s.layout()).toEqual(start);
      expect([s.view.prefs.active_order, s.view.prefs.workspace_order]).toEqual([saved.active, saved.order]);
    };
    // A stale row; a section row into a block; a block row into the section or another block.
    refused(5, 3);
    refused(0, 5);
    refused(8, 0);
    refused(8, 3);
    expect(moves).not.toHaveBeenCalled();
    // A manual machine's row moves within its block; the others keep their saved places.
    const other = (key: string) =>
      !key.startsWith(JSON.stringify([s.endpoint("old").machine.order_scope]).slice(0, -1));
    const others = s.view
      .workspaceRows(true)
      .map(row => (s.view as any).workspaceOrderKey(row.id))
      .filter(other);
    dragRow(s, 9, 7);
    expect(s.layout()).toEqual(["A1", "B1", "[local]", "A2", "[work]", "B2", "[old]", "C3", "C1", "C2"]);
    dragRow(s, 7, 10);
    expect(s.layout().slice(6)).toEqual(["[old]", "C1", "C2", "C3"]);
    expect(s.view.prefs.workspace_order.filter(other)).toEqual(others);
    expect(s.view.prefs.active_order).toEqual(saved.active);
    expect(moves).not.toHaveBeenCalled();
  } finally {
    moves.mockRestore();
    s.restore();
  }
});
test("a machine with no workspaces listed keeps its placeholder in its block", () => {
  const s = sectionWorld({ local: [[1, "A1"]], work: [] });
  try {
    expect(s.layout()).toEqual(["A1", "[local]", "[work]", "work"]);
    const placeholder = s.view.workspaceRows().at(-1)!;
    expect([placeholder.machine, placeholder.unavailable]).toEqual(["work", "Loading workspaces…"]);
    // Under its header, it draws no second one.
    expect(s.view.sidebarView([]).workspaceHeader(3)).toBe(false);
  } finally {
    s.restore();
  }
});
test("new machines expose controls and error badges before their first successful connection", () => {
  const {
    endpoints: [, remote],
    view,
    workspaces,
  } = world("local", "work");
  remote.status = "attention";
  remote.issue = "auth";
  remote.error = "Permission denied (publickey).";
  workspaces.show();
  expect(workspaces.open).toBe(true);
  expect(view.machineScope()).toBe("all");
  const rows = view.workspaceRows();
  const side = sidebar.View.init(100, 30, true, 0, 0)
    .withWidth(44)
    .withWorkspaces(
      rows.length,
      0,
      rows.map(row => row.machine),
    );
  const rendered = screen(side, rows).split("\n");
  const y = side.workspaceY(1) - 1;
  const x = rendered[y].indexOf("! auth");
  expect(x).toBeGreaterThan(0);
  expect(sidebar.machineDiagnosticAt(side, rows, x, y)).toBe(true);
  expect(sidebar.machineDiagnosticAt(side, rows, 3, y)).toBe(false);
});

test("folding an interleaved machine in compact view emits its heading once and keeps later workspaces reachable", () => {
  const {
    endpoints: [local, remote],
    view,
  } = world("local", "work");
  local.status = remote.status = "online";
  view.prefs.sidebar_render = "unified_workspace";
  view.prefs.sidebar_sorts = { unified_workspace: "activity" };
  const empty = { nodes: [], tabs: [], revision: 0 };
  view.receiveSnapshot(
    {
      workspaces: [
        { id: 1, name: "local project", cwd: "/local-1", model: empty },
        { id: 2, name: "local second", cwd: "/local-2", model: empty },
      ],
      panes: [],
    },
    local.machine,
  );
  view.receiveSnapshot(
    {
      workspaces: [
        { id: 1, name: "work project", cwd: "/remote-1", model: empty },
        { id: 2, name: "remote second", cwd: "/remote-2", model: empty },
      ],
      panes: [],
    },
    remote.machine,
  );
  const remoteA = view.workspaceRef(1, remote.machine),
    localA = view.workspaceRef(1, local.machine),
    remoteB = view.workspaceRef(2, remote.machine),
    localB = view.workspaceRef(2, local.machine);
  view.prefs.workspace_order = [remoteA, localA, remoteB, localB].map(id =>
    JSON.stringify([view.rowOf(id)!.machine.order_scope, view.rowOf(id)!.id]),
  );

  view.toggleMachine(remote.machine);
  const entries = view.agentEntries();
  const machineHeadings = entries.filter(e => sidebar.isMachine(e.target)).map(e => e.name);
  expect(machineHeadings).toEqual(["work", "local"]);
  expect(entries.filter(e => sidebar.isGroup(e.target)).map(e => e.name)).toEqual(["local project", "local second"]);

  // Keyboard navigation steps through the folded remote heading and both local workspaces without jumping back.
  const focus = new sidebarFocus.State({ entry: { machine: "work" } });
  const visited: unknown[] = [focus.cursor];
  for (let i = 0; i < 2; i++) {
    focus.move([], entries, true);
    visited.push(focus.cursor);
  }
  expect(visited).toEqual([{ entry: { machine: "work" } }, { entry: { group: localA } }, { entry: { group: localB } }]);
  local.machine.runtime.destroy();
  remote.machine.runtime.destroy();
});

test("ctrl+click on a compact workspace copies its folded state only to workspaces on the same machine", async () => {
  const {
    endpoints: [local, remote],
    view,
  } = world("local", "work");
  local.status = remote.status = "online";
  view.input_state.attached = true;
  view.width = 120;
  view.height = 40;
  view.prefs.sidebar_position = "left";
  view.prefs.sidebar_render = "unified_workspace";
  view.prefs.sidebar_sorts = { unified_workspace: "activity" };
  const empty = { nodes: [], tabs: [], revision: 0 };
  view.receiveSnapshot(
    {
      workspaces: [
        { id: 1, name: "local one", cwd: "/local-1", model: empty },
        { id: 2, name: "local two", cwd: "/local-2", model: empty },
      ],
      panes: [],
    },
    local.machine,
  );
  view.receiveSnapshot(
    {
      workspaces: [
        { id: 1, name: "remote one", cwd: "/remote-1", model: empty },
        { id: 2, name: "remote two", cwd: "/remote-2", model: empty },
      ],
      panes: [],
    },
    remote.machine,
  );
  const ctrlClick = async (ref: ReturnType<typeof view.workspaceRef>) => {
    const entries = view.agentEntries();
    const slot = view.sidebarView(entries, view.workspaceRows()).compactWorkspaceSlot(ref)!;
    const parser = new terminalInput.Parser();
    await view.input(parser.feed(Buffer.from(`\x1b[<16;6;${slot.y + 1}M\x1b[<16;6;${slot.y + 1}m`)));
  };
  const localA = view.workspaceRef(1, local.machine),
    localB = view.workspaceRef(2, local.machine),
    remoteA = view.workspaceRef(1, remote.machine);
  try {
    await ctrlClick(localA);
    expect([...local.machine.folded_groups].sort((a, b) => a - b)).toEqual([1, 2]);
    expect(remote.machine.folded_groups).toEqual([]);

    await ctrlClick(remoteA);
    expect([...local.machine.folded_groups].sort((a, b) => a - b)).toEqual([1, 2]);
    expect([...remote.machine.folded_groups].sort((a, b) => a - b)).toEqual([1, 2]);

    await ctrlClick(localB);
    expect(local.machine.folded_groups).toEqual([]);
    expect([...remote.machine.folded_groups].sort((a, b) => a - b)).toEqual([1, 2]);
  } finally {
    local.machine.runtime.destroy();
    remote.machine.runtime.destroy();
  }
});
