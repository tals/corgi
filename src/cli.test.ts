import { test, expect, spyOn } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import * as websocket_server from "./fixtures/websocket_server";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Memory } from "./prompt_memory";
import * as rpc_http from "./rpc_http";
import {
  asksHelp,
  handles,
  help,
  helpFor,
  historyText,
  idle,
  launcher,
  launcherText,
  layout,
  list,
  messaged,
  openConversation,
  parse,
  read,
  run,
  usage,
  words,
  workspaceFor,
} from "./cli";
import { Provider, adapter } from "./providers";
import * as i18n from "./i18n";

test("palette CLI configures unseen string or structured keys and resets overrides", async () => {
  expect((await parse(["tricks", "palette", "list", "--json"])).command).toEqual({ "tricks.palettes": {} });
  expect((await parse(["tricks", "palette", "show", "account-colors/accounts"])).command).toEqual({
    "tricks.palette": { palette: "account-colors/accounts" },
  });
  expect((await parse(["tricks", "palette", "set", "globals.accounts", "work", "#aabbcc"])).command).toEqual({
    "tricks.palette.set": { palette: "globals.accounts", key: "work", color: "#aabbcc", all: false },
  });
  expect(
    (await parse(["tricks", "palette", "set", "globals.accounts", '["claude","work"]', "syntax.type", "--key-json"]))
      .command,
  ).toEqual({
    "tricks.palette.set": {
      palette: "globals.accounts",
      key: ["claude", "work"],
      color: { syntax: "type" },
      all: false,
    },
  });
  expect((await parse(["tricks", "palette", "reset", "globals.accounts"])).command).toEqual({
    "tricks.palette.set": { palette: "globals.accounts", key: null, color: null, all: true },
  });
  expect((await parse(["tricks", "palette", "colors", "globals.accounts", "auto"])).command).toEqual({
    "tricks.palette.colors": { palette: "globals.accounts", colors: null },
  });
  expect((await parse(["tricks", "palette", "colors", "globals.accounts", '["steelblue","#f80"]'])).command).toEqual({
    "tricks.palette.colors": { palette: "globals.accounts", colors: ["#4682b4", "#ff8800"] },
  });
  expect((await parse(["tricks", "palette", "set", "globals.accounts", "work", "terminal.blue"])).command).toEqual({
    "tricks.palette.set": { palette: "globals.accounts", key: "work", color: { hue: "blue" }, all: false },
  });
  for (const args of [
    ["colors", "globals.accounts", "unknown"],
    ["colors", "globals.accounts", "[]"],
    ["set", "globals.accounts", "work", "not-a-color"],
    ["show", "../accounts"],
    ["set", "accounts", "work", "warm"],
    ["reset", "globals.accounts", "--key-json"],
  ])
    await expect(parse(["tricks", "palette", ...args])).rejects.toThrow();
});

test("help is asked for only before --", () => {
  expect(asksHelp(["move", "3", "--help"])).toBe(true);
  expect(asksHelp(["read", "-h"])).toBe(true);
  expect(asksHelp(["send", "3", "--", "--help"])).toBe(false);
  expect(asksHelp(["send", "3", "help"])).toBe(false);
  expect(asksHelp(["launcher", "edit", "codex", "--flags", "--help"])).toBe(false);
  expect(asksHelp(["account", "add", "--dir", "--help"])).toBe(false);
  expect(asksHelp(["launcher", "edit", "codex", "--flags", "--help", "-h"])).toBe(true);
});
test("help only skips values consumed by the command's parser", () => {
  for (const args of [
    ["shutdown", "--name", "--help"],
    ["shutdown", "--cwd", "-h"],
    ["action", "rename", "--name", "--help"],
    ["reload", "--flags", "--help"],
    ["account", "remove", "--name", "--help"],
    ["account", "remove", "--dir", "--help"],
    ["integration", "uninstall", "--dir", "--help"],
    ["headless", "list", "--workspace", "--help"],
    ["headless", "start", "codex", "--workspace", "--help"],
  ])
    expect(asksHelp(args)).toBe(true);
  for (const args of [
    ["tab", "new", "--name", "--help"],
    ["tab", "new", "--command", "--help"],
    ["launcher", "edit", "codex", "--flags", "--help"],
    ["account", "add", "codex", "work", "--dir", "--help"],
    ["integration", "status", "--account", "--help"],
    ["headless", "start", "codex", "prompt", "--workspace", "--help"],
    ["pane", "send", "current", "--", "--help"],
  ])
    expect(asksHelp(args)).toBe(false);
});
test("usage finds the lines for the longest command a line names", () => {
  expect(usage(help, ["pane", "split", "3", "--righ"]).map(line => line.trim())).toEqual([
    "corgi pane split ID|current --right|--left|--up|--down [--cwd DIR] [--command SHELL_COMMAND]",
  ]);
  expect(usage(help, ["pane", "move"])).toHaveLength(2);
  expect(usage(help, ["workspace", "new", "X"]).every(line => line.includes("corgi workspace"))).toBe(true);
  expect(usage(help, ["tab", "bogus"]).every(line => line.trim().startsWith("corgi tab "))).toBe(true);
  expect(usage(help, ["bogus"])).toEqual([]);
  expect(usage(help, ["claim", "--clear"]).map(line => line.trim())).toEqual([
    "corgi claim PROVIDER [--pane ID|current] [--owner PID]",
    "corgi claim --clear [--pane ID|current] [--owner PID]",
  ]);
  expect(usage(help, ["workspace", "new"])).toEqual(["  corgi workspace new NAME [--cwd DIR]"]);
  expect(usage(help, ["launcher", "show"])).toEqual([
    "  corgi launcher show AGENT... [--workspace ID]  in one workspace only",
  ]);
  expect(helpFor(help, ["launcher", "edit"])).toContain("[--flags FLAGS] [--env JSON_OBJECT]");
  expect(helpFor(help, ["launcher", "clone"])).toContain("[--flags FLAGS] [--env JSON_OBJECT]");
  expect(helpFor(help, ["pane", "read"])).not.toContain("corgi tab");
  expect(helpFor(help, ["tab", "new"])).toContain("[--command SHELL_COMMAND]");
  expect(helpFor(help, ["pane", "split"])).toContain("[--command SHELL_COMMAND]");
  expect(helpFor(help, [])).toBe(help);
});

test("bare command groups localize human help and preserve English agent help", async () => {
  const previous = i18n.language(),
    output = spyOn(process.stdout, "write").mockReturnValue(true);
  i18n.setLanguage("ja");
  try {
    for (const args of [["pane"], ["pane", "--help"], ["workspace"], ["launcher"]]) {
      output.mockClear();
      await run(new rpc_http.Client("/missing-corgi-help-test.sock"), args);
      const human = String(output.mock.calls[0]?.[0]);
      expect(human).toContain(`corgi ${args[0]}`);
      expect(human).toMatch(/[\u3040-\u30ff]/);
      expect(human).not.toContain("shells at their prompt");
      output.mockClear();
      await run(new rpc_http.Client("/missing-corgi-help-test.sock"), args, true);
      const machine = String(output.mock.calls[0]?.[0]);
      expect(machine).toStartWith("Usage:\n");
      expect(machine).toContain(`corgi ${args[0]}`);
      expect(machine).not.toMatch(/[\u3040-\u30ff]/);
      if (args[0] === "pane") expect(machine).toContain("shells at their prompt");
    }
  } finally {
    output.mockRestore();
    i18n.setLanguage(previous);
  }
});

test("command lines are rejected before connecting", async () => {
  const cases: [string[], string?, number?][] = [
    [["pane", "split"]],
    [["pane", "idle", "3"]],
    [["pane", "idle", "--workspace", "0"]],
    [["pane", "split", "0", "--right"]],
    [["pane", "split", "x", "--right"], "InvalidCharacter"],
    [["pane", "split", "current", "--right"], "NoCallerPane"],
    [["pane", "split", "3"]],
    [["pane", "split", "3", "--right", "--up"]],
    [["pane", "split", "3", "--right", "--unknown"]],
    [["pane", "split", "3", "--right", "--unknown", "value"]],
    [["pane", "split", "3", "--right", "--right"]],
    [["pane", "split", "3", "--righ"]],
    [["tab", "new", "--workspace", "1", "--name"]],
    [["pane", "move", "3"]],
    [["pane", "move", "3", "--new-tab", "--below", "3"]],
    [["pane", "move", "3", "--right-of", "0"]],
    [["pane", "swap", "3"]],
    [["pane", "resize", "3", "--width", "50%", "--height", "50%"]],
    [["pane", "resize", "3", "--width", "50"]],
    [["pane", "resize", "3", "--width", "95%"]],
    [["pane", "close", "3", "--cwd", "/tmp"]],
    [["pane", "read", "3", "--lines", "0"]],
    [["pane", "send", "3"]],
    [["message", "3"]],
    [["message", "3", ""]],
    [["message", "3", "hi", "--enter"]],
    [["message", "agent:3", "hi"], "InvalidCharacter"],
    [["message", "headless:0", "hi"], "InvalidCharacter"],
    [["message", "claude:", "hi"], "Usage"],
    [["message", "claude:bad id", "hi"], "Usage"],
    [["message", "current", "hi"], "NoCallerPane"],
    [["pane", "keys", "3"]],
    [["pane", "keys", "3", "enter", "invalid-key"], "InvalidKey"],
    [["pane", "bogus", "3"]],
    [["tab", "new"], "MissingWorkspace"],
    [["tab", "new", "--workspace", "1", "--name", "one", "--name", "two"]],
    [["tab", "rename", "4", "--clear", "oops"]],
    [["tab", "move", "4", "--before", "6", "--workspace", "1"]],
    [["tab", "merge", "4"]],
    [["workspace", "edit", "2", "--clear"]],
    [["workspace", "close", "2", "--cwd", "/tmp"]],
    [["workspace", "close", "current"], "Usage", 3],
    [["focus", "3"]],
    [["current"], "NoCallerPane"],
    [["list", "extra"]],
    [["list", "--json", "--json"]],
    [["list", "--text"]],
    [["launcher"]],
    [["launcher", "bogus"]],
    [["launcher", "list", "codex"]],
    [["launcher", "hide"]],
    [["launcher", "show", "--workspace", "1"]],
    [["launcher", "hide", "codex", "--workspace", "0"]],
    [["launcher", "hide", "codex"], "MissingWorkspace"],
  ];
  for (const [words, error = "Usage", caller = 0] of cases) await expect(parse(words, caller)).rejects.toThrow(error);
});
test("command lines parse to the request the daemon receives", async () => {
  const cases: [string[], any, number?][] = [
    [["list", "--json"], { action: "list", json: true }],
    [["workspace", "list"], { action: "list" }],
    [["current"], { action: "current" }, 5],
    [["focus", "3", "--viewer", "9"], { action: "focus", target: 3, viewer: 9 }],
    [["history"], { action: "history", history: { limit: 20 } }],
    [["history", "--limit", "5", "--json"], { action: "history", json: true, history: { limit: 5 } }],
    [
      ["resume", "claude", "0f31-ab", "--viewer", "7"],
      { action: "resume", open: { provider: "claude", session: "0f31-ab", workspace: null, viewer: 7 } },
    ],
    [["workspace", "switch", "2"], { action: "workspace.switch", target: 2 }],
    [
      ["tab", "new", "--workspace", "2", "--name", "Build", "--command", "make"],
      { action: "tab.new", command: { "pane.create": { workspace: 2, title: "Build", cwd: "", command: "make" } } },
    ],
    [
      ["tab", "new"],
      { action: "tab.new", command: { "pane.create": { workspace: 0, title: "", cwd: "", command: null } } },
      5,
    ],
    [
      ["tab", "rename", "4", "Backend"],
      { action: "tab.rename", target: 4, command: { "tab.rename": { target: 4, name: "Backend" } } },
    ],
    [
      ["tab", "rename", "4", "--clear"],
      { action: "tab.rename", target: 4, command: { "tab.rename": { target: 4, name: "" } } },
    ],
    [
      ["tab", "move", "4", "--after", "6"],
      { action: "tab.move", target: 4, command: { "tab.move": { target: 4, destination: { after: 6 } } } },
    ],
    [
      ["tab", "move", "4", "--workspace", "2"],
      { action: "tab.move", target: 4, command: { "tab.move": { target: 4, destination: { workspace: 2 } } } },
    ],
    [
      ["tab", "merge", "4", "--below", "7"],
      { action: "tab.merge", target: 4, command: { "tab.merge": { target: 4, other: 7, direction: "down" } } },
    ],
    [["tab", "close", "4"], { action: "tab.close", target: 4, command: { "tab.close": { target: 4 } } }],
    [
      ["pane", "split", "3", "--left", "--command", "make"],
      {
        action: "pane.split",
        target: 3,
        command: { "pane.split": { target: 3, direction: "left", cwd: "", command: "make" } },
      },
    ],
    [
      ["pane", "move", "3", "--left-of", "7"],
      {
        action: "pane.move",
        target: 3,
        command: { "pane.move": { target: 3, destination: { beside: { other: 7, direction: "left" } } } },
      },
    ],
    [
      ["pane", "move", "3", "--new-tab", "--name", "Logs"],
      { action: "pane.move", target: 3, command: { "pane.move": { target: 3, destination: { new_tab: "Logs" } } } },
    ],
    [["pane", "swap", "3", "7"], { action: "pane.swap", target: 3, command: { "pane.swap": { target: 3, other: 7 } } }],
    [
      ["pane", "resize", "3", "--height", "60%"],
      { action: "pane.resize", target: 3, command: { "pane.resize": { target: 3, axis: "vertical", ratio: 600 } } },
    ],
    [["pane", "close", "3"], { action: "pane.close", target: 3, command: { "pane.close": { target: 3 } } }],
    [
      ["pane", "send", "3", "--enter", "--", "--literal"],
      { action: "pane.send", target: 3, command: { "pane.send": { target: 3, text: "--literal", enter: true } } },
    ],
    [
      ["message", "3", "--", "--literal"],
      { action: "message", target: 3, command: { "agent.message": { target: { pane: 3 }, text: "--literal" } } },
    ],
    [
      ["message", "pane:3", "hi"],
      { action: "message", target: 3, command: { "agent.message": { target: { pane: 3 }, text: "hi" } } },
    ],
    [
      ["message", "current", "hi"],
      { action: "message", target: 5, command: { "agent.message": { target: { pane: 5 }, text: "hi" } } },
      5,
    ],
    [
      ["message", "headless:4", "hi"],
      { action: "message", command: { "agent.message": { target: { headless: 4 }, text: "hi" } } },
    ],
    [
      ["message", "claude:215fd3a8-b4a9-4752-af10-6a3a743691d9", "hi"],
      {
        action: "message",
        command: {
          "agent.message": {
            target: { conversation: { provider: "claude", session: "215fd3a8-b4a9-4752-af10-6a3a743691d9" } },
            text: "hi",
          },
        },
      },
    ],
    [
      ["message", "pi:2026-11-01T12:34:56Z_abc", "hi"],
      {
        action: "message",
        command: {
          "agent.message": {
            target: { conversation: { provider: "pi", session: "2026-11-01T12:34:56Z_abc" } },
            text: "hi",
          },
        },
      },
    ],
    [
      ["pane", "keys", "3", "ctrl+c", "enter"],
      { action: "pane.keys", target: 3, command: { "pane.keys": { target: 3, text: "ctrl+c enter" } } },
    ],
    [
      ["workspace", "new", "Project", "--cwd", "/tmp"],
      { action: "workspace.new", command: { "workspace.create": { name: "Project", cwd: realpathSync("/tmp") } } },
    ],
    [
      ["workspace", "edit", "2", "--cwd", "/tmp"],
      {
        action: "workspace.edit",
        target: 2,
        command: { "workspace.edit": { target: 2, name: null, cwd: realpathSync("/tmp") } },
      },
    ],
    [
      ["workspace", "close", "2"],
      { action: "workspace.close", target: 2, command: { "workspace.close": { target: 2 } } },
    ],
    [["pane", "idle"], { action: "pane.idle", idle: { workspace: 0, cwd: "", first: false } }],
    [
      ["pane", "idle", "--workspace", "2", "--cwd", "/tmp", "--first"],
      { action: "pane.idle", idle: { workspace: 2, cwd: realpathSync("/tmp"), first: true } },
    ],
    [["launcher", "list"], { action: "launcher.list", launcher: { workspace: 0, agents: [] } }],
    [
      ["launcher", "hide", "codex", "claude/work", "--workspace", "2"],
      { action: "launcher.hide", launcher: { workspace: 2, agents: ["codex", "claude/work"] } },
    ],
    [
      ["launcher", "show", "review-bot"],
      { action: "launcher.show", launcher: { workspace: 0, agents: ["review-bot"] } },
      5,
    ],
  ];
  for (const [words, want, caller = 0] of cases)
    expect(await parse(words, caller)).toEqual({
      target: 0,
      current: false,
      json: false,
      viewer: null,
      command: null,
      idle: null,
      launcher: null,
      ...want,
    });
  expect(await parse(["pane", "read", "current", "--lines", "10", "--json"], 5)).toEqual({
    action: "pane.read",
    target: 5,
    current: true,
    json: true,
    viewer: null,
    command: { "pane.read": { target: 5, lines: 10 } },
    idle: null,
    launcher: null,
  });
});
test("external agent claims default to the caller pane and parent owner", async () => {
  expect(handles(["claim", "claude"])).toBe(true);
  expect(await parse(["claim", "claude"], 7)).toMatchObject({
    action: "claim",
    claim: { pane: 7, provider: "claude", owner: process.ppid },
  });
  expect(await parse(["claim", "codex", "--pane", "9", "--owner", "123", "--json"])).toMatchObject({
    json: true,
    claim: { pane: 9, provider: "codex", owner: 123 },
  });
  expect(await parse(["claim", "--clear", "--owner", "123"], 7)).toMatchObject({
    claim: { pane: 7, provider: null, owner: 123 },
  });
  expect(await parse(["claim", "--clear", "--pane", "9", "--owner", "123"])).toMatchObject({
    claim: { pane: 9, provider: null, owner: 123 },
  });
  await expect(parse(["claim", "claude"])).rejects.toThrow("NoCallerPane");
  await expect(parse(["claim", "--clear"])).rejects.toThrow("NoCallerPane");
  for (const args of [
    ["claim"],
    ["claim", "bogus"],
    ["claim", "--clear", "claude"],
    ["claim", "claude", "codex"],
    ["claim", "clear"],
    ["claim", "claude", "--owner", "1"],
    ["claim", "claude", "--owner", "2147483648"],
    ["claim", "claude", "--name", "remote"],
    ["pane", "agent", "claim", "claude"],
  ])
    await expect(parse(args, 7)).rejects.toThrow("Usage");
});

test("a tab's layout names each split's sides", () => {
  const nodes = [
    { split: { axis: "horizontal", first: 1, second: 2, ratio: 500 } },
    { pane: 9 },
    { split: { axis: "vertical", first: 3, second: 4, ratio: 500 } },
    { pane: 12 },
    { pane: 13 },
    null,
  ];
  expect(layout(nodes, 0)).toBe("9 left of (12 above 13)");
  expect(layout(nodes, 2)).toBe("12 above 13");
  expect(layout(nodes, 5)).toBe("");
});
test("list outlines workspaces, tabs, panes, headless agents and viewers", () => {
  const idle = { provider: null, state: "unknown", attention: "none", name: "", activity: "", recent_activity: "" };
  const reply = {
    ok: true,
    result: {
      conversations: [{ id: 1 }],
      workspaces: [
        {
          id: 2,
          name: "Corgi",
          cwd: "/src",
          model: {
            nodes: [{ split: { axis: "horizontal", first: 1, second: 2 } }, { pane: 9 }, { pane: 10 }, { pane: 15 }],
            tabs: [
              { id: 20, root: 0, title: "" },
              { id: 21, root: 3, title: "Logs" },
            ],
          },
        },
      ],
      panes: [
        { id: 9, name: "", cwd: "/src", exited: false, agent: idle },
        { id: 10, name: "", cwd: "/tmp", exited: false, agent: idle },
        {
          id: 15,
          name: "tail",
          cwd: "/src",
          exited: true,
          agent: {
            ...idle,
            provider: "claude",
            state: "blocked",
            attention: "needs_input",
            recent_activity: "used: Bash",
          },
        },
      ],
      headless_sessions: [
        {
          id: 4,
          workspace: 2,
          exited: false,
          state: "blocked",
          attention: "none",
          agent: { ...idle, provider: "codex", state: "idle", name: "Triage" },
        },
        // The Corgi prompt's chat isn't an agent to list.
        { id: 5, workspace: 2, corgi: true, exited: false, state: "idle", agent: { ...idle, provider: "claude" } },
      ],
    },
    viewers: [{ id: 1, workspace: 2, pane: 9, watched: true }],
  };
  expect(list(reply)).toBe(
    [
      'workspace 2 "Corgi" /src',
      "  tab 20: 9 left of 10",
      "    pane 9",
      "    pane 10 /tmp",
      '  tab 21 "Logs"',
      '    pane 15 "tail" exited claude blocked, needs input (used: Bash)',
      '  headless:4 codex blocked "Triage"',
      "viewer 1: workspace 2, pane 9",
      "",
    ].join("\n"),
  );
});
test("a chat whose commands run where its environment can't reach names itself with --chat", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "corgi-chat-"))),
    socket = join(dir, "control.sock"),
    heard: any[] = [],
    saved = ["CORGI_SOCKET", "CORGI_HEADLESS_ID", "CORGI_MEMORY"].map(k => [k, process.env[k]] as const);
  for (const [k] of saved) delete process.env[k];
  const answer = (request: any) => {
    heard.push(request);
    return request.op === "headless.list"
      ? {
          ok: true,
          sessions: [
            { id: 7, persist: true },
            { id: 8, persist: false },
          ],
        }
      : { ok: true, request_id: request.request_id };
  };
  const server = websocket_server.createServer(
    connection => {
      let buffer = "";
      connection.on("data", (chunk: Buffer) => {
        buffer += chunk;
        for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
          const request = JSON.parse(buffer.slice(0, end));
          buffer = buffer.slice(end + 1);
          connection.write(Buffer.from(JSON.stringify(answer(request)) + "\n"));
        }
      });
    },
    // The chat hears from `corgi memory` over HTTP.
    async request => Response.json(answer(await request.json())),
  );
  await new Promise<void>(resolve => server.listen(socket, resolve));
  const root = spyOn(Memory, "root").mockReturnValue(join(dir, "memory")),
    out = spyOn(process.stdout, "write").mockImplementation(() => true);
  try {
    await run(new rpc_http.Client(socket), ["memory", "add", "--chat", "7", "Ships on Fridays"]);
    const log = readdirSync(join(dir, "memory")).find(f => f.endsWith(".md"))!;
    expect(readFileSync(join(dir, "memory", log), "utf8")).toBe("- Ships on Fridays\n");
    expect(heard.find(r => r.op === "headless.memory")).toMatchObject({ id: 7, line: "- Ships on Fridays" });
    // An incognito chat's only reads; after `--` it's the line's own text.
    await expect(run(new rpc_http.Client(socket), ["memory", "add", "--chat", "8", "a secret"])).rejects.toThrow(
      "MemoryReadOnly",
    );
    await expect(run(new rpc_http.Client(socket), ["memory", "add", "--chat", "x", "y"])).rejects.toThrow("Usage");
    await run(new rpc_http.Client(socket), ["memory", "add", "--", "--chat", "8"]);
    expect(readFileSync(join(dir, "memory", log), "utf8")).toBe("- Ships on Fridays\n- --chat 8\n");
  } finally {
    out.mockRestore();
    root.mockRestore();
    server.close();
    for (const [k, v] of saved) if (v !== undefined) process.env[k] = v;
    rmSync(dir, { recursive: true, force: true });
  }
});
test("an incognito prompt session's memory commands only read", async () => {
  const before = process.env.CORGI_MEMORY;
  process.env.CORGI_MEMORY = "read";
  try {
    for (const args of [
      ["memory", "add", "a secret"],
      ["memory", "forget", "MEMORY.md:1"],
    ])
      await expect(run(new rpc_http.Client("/missing-corgi-memory-test.sock"), args)).rejects.toThrow("MemoryReadOnly");
  } finally {
    if (before === undefined) delete process.env.CORGI_MEMORY;
    else process.env.CORGI_MEMORY = before;
  }
});
test("hiding the provider row keeps its model presets on the workspace launcher", () => {
  const preset = (id: string, account: string) => ({
    agent: "profile/" + id,
    row: "profile:" + id,
    label: id,
    names: [id],
    provider: "codex",
    account,
    launcher: true,
  });
  const agents = [preset("astra", ""), preset("sol", ""), preset("work", "/work")];
  const [ws] = launcher({
    launcher_agents: agents,
    workspaces: [{ id: 5, launcher_hidden: ["codex", "profile:sol", "codex:/work"] }],
  });
  expect(ws.agents.map(a => [a.label, a.hidden])).toEqual([
    ["astra", false],
    ["sol", true],
    ["work", true],
  ]);
});
test("launcher names each agent and says where it shows", () => {
  const snapshot = {
    agent_hidden: { codex: false, claude: false },
    account_hidden: ["/accounts/side"],
    accounts: [
      { provider: "claude", account: "/accounts/work", name: "work", managed: true },
      { provider: "claude", account: "/accounts/side", name: "codex", managed: false },
    ],
    agent_commands: [
      { command: "", name: "", hidden: false },
      { command: "claude --model opus", name: "review-bot", hidden: false },
      { command: "codex --yolo", name: "", hidden: true },
    ],
    workspaces: [
      { id: 1, name: "corgi", launcher_hidden: ["claude:/accounts/work", "custom1"] },
      { id: 4, name: "", launcher_hidden: [] },
    ],
  };
  const text = launcherText(launcher(snapshot)),
    lines = text.trimEnd().split("\n"),
    rest = Provider.all.slice(3).map(p => [p, adapter(p).label, "shown"]);
  expect(lines.map(line => line.trim().split(/ {2,}/))).toEqual([
    ['workspace 1 "corgi"'],
    ["codex", "Codex", "shown"],
    ["claude", "Claude Code", "shown"],
    ["claude/work", "Claude Code · work", "hidden"],
    ["claude/codex", "Claude Code · codex", "not in the launcher"],
    ["pi", "Pi", "shown"],
    ...rest,
    ["command/2", "review-bot", "hidden"],
    ["command/3", "Codex command", "not in the launcher"],
    ["workspace 4"],
    ["codex", "Codex", "shown"],
    ["claude", "Claude Code", "shown"],
    ["claude/work", "Claude Code · work", "shown"],
    ["claude/codex", "Claude Code · codex", "not in the launcher"],
    ["pi", "Pi", "shown"],
    ...rest,
    ["command/2", "review-bot", "shown"],
    ["command/3", "Codex command", "not in the launcher"],
  ]);
  // Labels and places line up in columns.
  const agents = lines.filter(line => line.startsWith("  "));
  for (const column of [1, 2])
    expect(new Set(agents.map(line => line.indexOf(line.trim().split(/ {2,}/)[column]))).size).toBe(1);
  // Every spelling must fit one agent, including aliases of canonical names.
  const named = (...names: string[]) => launcher(snapshot, 1, names)[0].agents.map(a => a.agent);
  expect(named("codex/default", "work", "review-bot", "command/3", "claude/default", "work")).toEqual([
    "codex",
    "claude/work",
    "command/2",
    "command/3",
    "claude",
  ]);
  expect(() => named("codex")).toThrow("AmbiguousAgent");
  const colliding = {
    ...snapshot,
    accounts: [...snapshot.accounts, { provider: "claude", account: "/literal", name: "claude/work" }],
  };
  expect(() => launcher(colliding, 1, ["claude/work"])).toThrow("AmbiguousAgent");
  expect(launcher(colliding, 1, ["claude/claude/work"])[0].agents[0].agent).toBe("claude/claude/work");
  expect(() => named("default")).toThrow("UnknownAgent");
  expect(() => named("terminal")).toThrow("UnknownAgent");
  expect(() => launcher(snapshot, 2)).toThrow("NoWorkspace");
  expect(
    launcher({ ...snapshot, accounts: [...snapshot.accounts, { provider: "codex", account: "/w", name: "work" }] }, 4, [
      "codex/work",
    ])[0].agents,
  ).toEqual([{ agent: "codex/work", label: "Codex · work", launcher: true, hidden: false }]);
  expect(() =>
    launcher({ ...snapshot, accounts: [...snapshot.accounts, { provider: "codex", account: "/w", name: "work" }] }, 4, [
      "work",
    ]),
  ).toThrow("AmbiguousAgent");
});
test("other replies say what changed", () => {
  const result = { pane: 0, tab: 0, workspace: 0, text: null, closed_panes: [] };
  expect(words({ ok: true, result: { ...result, pane: 31, tab: 12, workspace: 2 } })).toBe(
    "pane 31 (tab 12, workspace 2)\n",
  );
  expect(words({ ok: true, result: { ...result, closed_panes: [3, 4] } })).toBe("closed pane 3, 4\n");
  expect(words({ ok: true, result })).toBe("ok\n");
  expect(words({ ok: true, viewer: 1, queued: true })).toBe("queued for viewer 1\n");
});
test("message says where it went, whether it was typed and whether it is queued", () => {
  const result = { pane: 31, tab: 12, workspace: 2, text: null, closed_panes: [] };
  expect(messaged({ ok: true, result: { ...result, delivery: "message", queued: false } }, { pane: 31 })).toBe(
    "messaged pane 31 (tab 12, workspace 2)\n",
  );
  expect(messaged({ ok: true, result: { ...result, delivery: "typed", queued: true } }, { pane: 31 })).toBe(
    "typed into pane 31 (tab 12, workspace 2), queued while it works\n",
  );
  expect(
    messaged(
      { ok: true, result: { pane: 0, tab: 0, workspace: 0, delivery: "message", queued: true } },
      { headless: 4 },
    ),
  ).toBe("messaged headless:4, queued while it works\n");
  expect(
    messaged(
      { ok: true, result: { ...result, delivery: "message", queued: false } },
      { conversation: { provider: "claude", session: "s-1" } },
    ),
  ).toBe("messaged pane 31 (tab 12, workspace 2)\n");
  expect(
    messaged(
      { ok: true, result: { pane: 0, tab: 0, workspace: 1, headless: 4, delivery: "message", queued: true } },
      { conversation: { provider: "codex", session: "t-1" } },
    ),
  ).toBe("messaged headless:4, queued while it works\n");
});
test("pane idle lists each waiting shell with its folder", () => {
  expect(
    idle({
      ok: true,
      panes: [
        { pane: 3, tab: 2, workspace: 1, cwd: "/repo" },
        { pane: 9, tab: 5, workspace: 1, cwd: "/repo" },
      ],
    }),
  ).toBe("pane 3 (tab 2, workspace 1) /repo\npane 9 (tab 5, workspace 1) /repo\n");
  expect(idle({ ok: true, panes: [] })).toBe("no idle shells\n");
});
test("pane read says when earlier lines exist", () => {
  expect(read("a\nb\nc", 2)).toBe("[corgi: last 2 lines shown; --lines N reads more]\nb\nc\n");
  expect(read("b\nc", 2)).toBe("b\nc\n");
  expect(read("", 2)).toBe("");
});
test("agent mode trims a read's line ends, rules and blank runs", () => {
  const rule = "─".repeat(80);
  expect(read(`${rule}\n❯ hi   \n\n\n\n${rule}`, 10)).toBe(`${rule}\n❯ hi   \n\n\n\n${rule}\n`);
  expect(read(`${rule}\n❯ hi   \n\n\n\n${rule}`, 10, true)).toBe("───\n❯ hi\n\n───\n");
});

test("history and resume reject what they can't use", async () => {
  for (const words of [
    ["resume"],
    ["resume", "claude"],
    ["resume", "nope", "abc"],
    ["resume", "claude", "a b"],
    ["history", "--limit", "0"],
    ["history", "3"],
  ])
    await expect(parse(words)).rejects.toThrow();
});
test("history names each conversation the way resume takes it", () => {
  const now = Date.UTC(2026, 9, 31, 12);
  const entry = { account: "", first: "", last: "", branch: "", interrupted: false };
  expect(
    historyText(
      [
        {
          ...entry,
          provider: "claude",
          session: "abc",
          title: "Fix the parser",
          cwd: "/p",
          updated_at: now / 1000 - 3 * 3600,
        },
        {
          ...entry,
          provider: "codex",
          session: "def",
          title: "",
          first: "hi",
          cwd: "/q",
          updated_at: now / 1000 - 300,
        },
      ],
      now,
    ),
  ).toBe('claude abc "Fix the parser" /p 3h\ncodex def "hi" /q 5m\n');
  expect(historyText([], now)).toBe("no conversations\n");
});
test("a conversation opens in the workspace whose folder holds it most closely", () => {
  const ws = [
    { id: 1, cwd: "/home/me" },
    { id: 2, cwd: "/home/me/corgi" },
    { id: 3, cwd: "/home/me/corgi-site" },
  ];
  expect(workspaceFor(ws, "/home/me/corgi/src", 9)).toBe(2);
  expect(workspaceFor(ws, "/home/me/corgi-site", 9)).toBe(3);
  expect(workspaceFor(ws, "/elsewhere", 9)).toBe(9);
  expect(workspaceFor(ws, "/elsewhere", null)).toBeNull();
  // An archived workspace isn't brought back for one.
  expect(workspaceFor([...ws, { id: 4, cwd: "/home/me/corgi/x", archived: true }], "/home/me/corgi/x/y", 9)).toBe(2);
});
test("resume jumps to a conversation already showing, or resumes it and shows that", async () => {
  const snapshot = {
    result: {
      workspaces: [
        { id: 1, cwd: "/home/me", model: { nodes: [{ pane: 31 }], tabs: [{ id: 10, root: 0 }] } },
        { id: 2, cwd: "/home/me/corgi", model: { nodes: [{ pane: 42 }], tabs: [{ id: 20, root: 0 }] } },
      ],
      panes: [
        { id: 31, agent: null },
        { id: 42, agent: { provider: "claude", session: "open-one" } },
      ],
    },
    viewers: [{ id: 7, workspace: 1, pane: 31 }],
  };
  const calls: [string, any][] = [];
  const conn = {
    call: async (op: string, payload?: any) => {
      calls.push([op, payload]);
      if (op === "session.list") return snapshot;
      if (op === "agent.history")
        return {
          history: {
            pending: false,
            entries: [
              { provider: "codex", session: "past-one", account: "", cwd: "/home/me/corgi/site", updated_at: 1 },
            ],
          },
        };
      if (op === "session.command") return { result: { pane: 50 } };
      return { ok: true };
    },
  } as any;
  expect(
    await openConversation(conn, { provider: "claude", session: "open-one", workspace: null, viewer: null }, null),
  ).toEqual({ pane: 42, workspace: 2, opened: false, viewer: 7 });
  expect(calls.at(-1)).toEqual(["focus", { pane: 42, viewer: 7 }]);
  calls.length = 0;
  expect(
    await openConversation(conn, { provider: "codex", session: "past-one", workspace: null, viewer: null }, 7),
  ).toEqual({
    pane: 50,
    workspace: 2,
    opened: true,
    viewer: 7,
  });
  expect(calls.map(c => c[0])).toEqual(["session.list", "agent.history", "session.command", "focus"]);
  expect(calls[2][1].command["agent.resume"]).toEqual({
    workspace: 2,
    cwd: "/home/me/corgi/site",
    provider: "codex",
    session: "past-one",
  });
  await expect(
    openConversation(conn, { provider: "codex", session: "missing", workspace: null, viewer: null }, 7),
  ).rejects.toThrow("NoConversation");
});
