/** Companion programs publishing sidebar status alongside agents (`corgi pane status`). */
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { table, type World } from "../sandbox";
import * as rpc from "../../src/rpc";

const whistle = String.raw`
import { spawnSync } from "node:child_process";

const bin = "corgi";
const questions = [
  { id: 1, title: "Deploy billing-api v2.14 to prod?", source: "release-bot", detail: "4 checks passed · canary ready" },
  { id: 2, title: "Allow read access to prod-logs?", source: "oncall-agent", detail: "session #842 · 15m TTL" },
  { id: 3, title: "Retry 2 failed webhook deliveries?", source: "stripe-sync", detail: "endpoint: /hooks/invoice" },
];
let pending = [...questions];
let mode = "needs_input";

function publish(args) {
  spawnSync(bin, ["pane", "status", "current", ...args], { stdio: "ignore" });
}

function syncStatus() {
  if (mode === "cleared") {
    publish(["--clear"]);
    return;
  }
  if (mode === "working") {
    publish(["--name", "Whistle", "--state", "working", "--text", "Syncing replies"]);
    return;
  }
  if (pending.length > 0) {
    const label = pending.length === 1 ? "1 question" : pending.length + " questions";
    publish(["--name", "Whistle", "--state", "blocked", "--attention", "needs_input", "--text", label]);
    return;
  }
  mode = "finished";
  publish(["--name", "Whistle", "--attention", "finished", "--text", "Inbox clear"]);
}

function draw() {
  const lines = [
    "\x1b[2J\x1b[H",
    "\x1b[1;33m● Whistle\x1b[0m  \x1b[2mCompanion approval inbox · corgi pane status\x1b[0m\r\n",
    "\x1b[2m──────────────────────────────────────────────────────────────\x1b[0m\r\n",
    "\r\n",
  ];
  if (pending.length === 0) {
    lines.push("  \x1b[32m✓ All questions answered.\x1b[0m\r\n");
    lines.push("  \x1b[2mStatus reported: --attention finished --text \"Inbox clear\"\x1b[0m\r\n");
  } else {
    for (let i = 0; i < pending.length; i++) {
      const q = pending[i];
      const cursor = i === 0 ? "\x1b[1;33m▸\x1b[0m" : " ";
      lines.push("  " + cursor + " \x1b[1m[" + q.id + "] " + q.title + "\x1b[0m\r\n");
      lines.push("      \x1b[2m" + q.source + " · " + q.detail + "\x1b[0m\r\n\r\n");
    }
  }
  const badge =
    mode === "cleared"
      ? "\x1b[2mcleared (no sidebar row)\x1b[0m"
      : mode === "working"
        ? "\x1b[36mworking · Syncing replies\x1b[0m"
        : pending.length > 0
          ? "\x1b[33mblocked / needs_input · " + pending.length + (pending.length === 1 ? " question" : " questions") + "\x1b[0m"
          : "\x1b[32midle / finished · Inbox clear\x1b[0m";
  lines.push("\x1b[2m──────────────────────────────────────────────────────────────\x1b[0m\r\n");
  lines.push("  Sidebar status: " + badge + "\r\n");
  lines.push("  \x1b[2m[y] approve next  [w] working  [r] reset  [c] clear  [q] quit\x1b[0m\r\n");
  process.stdout.write(lines.join(""));
}

if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.resume();
syncStatus();
draw();

process.stdin.on("data", buf => {
  for (const byte of buf) {
    const ch = String.fromCharCode(byte);
    if (ch === "q" || byte === 3) {
      // Exit directly without calling --clear so Corgi clears the row on owner exit.
      if (process.stdin.isTTY) process.stdin.setRawMode(false);
      process.stdout.write("\x1b[2J\x1b[H\x1b[2mWhistle exited without --clear (sidebar row auto-cleared on owner PID exit).\x1b[0m\r\n\r\n");
      process.exit(0);
    } else if (ch === "y" || ch === "\r" || ch === "\n") {
      if (pending.length > 0) pending.shift();
      mode = pending.length > 0 ? "needs_input" : "finished";
      syncStatus();
      draw();
    } else if (ch === "w") {
      mode = "working";
      syncStatus();
      draw();
    } else if (ch === "r") {
      pending = [...questions];
      mode = "needs_input";
      syncStatus();
      draw();
    } else if (ch === "c") {
      mode = "cleared";
      syncStatus();
      draw();
    }
  }
});
`;

const testRunner = String.raw`
import { spawnSync } from "node:child_process";

const bin = "corgi";
let state = "idle";

function publish(args) {
  spawnSync(bin, ["pane", "status", "current", ...args], { stdio: "ignore" });
}

function syncStatus() {
  if (state === "cleared") publish(["--clear"]);
  else if (state === "working") publish(["--name", "Test runner", "--state", "working", "--text", "Running 14 suites"]);
  else if (state === "finished") publish(["--name", "Test runner", "--attention", "finished", "--text", "14 suites passed"]);
  else publish(["--name", "Test runner", "--state", "idle", "--text", "Watching 14 suites"]);
}

function draw() {
  const summary =
    state === "working"
      ? "\x1b[36m◐ Running 14 suites...\x1b[0m"
      : state === "finished"
        ? "\x1b[32m✓ 14 suites passed (2.1s)\x1b[0m"
        : state === "idle"
          ? "\x1b[2m○ Watching 14 suites (idle)\x1b[0m"
          : "\x1b[2m○ Status cleared (no sidebar row)\x1b[0m";
  process.stdout.write(
    [
      "\x1b[2J\x1b[H",
      "\x1b[1;36mTest runner\x1b[0m  \x1b[2mprojects/web · watch mode\x1b[0m\r\n",
      "\x1b[2m──────────────────────────────────────────────────────────────\x1b[0m\r\n\r\n",
      "  " + summary + "\r\n\r\n",
      "  \x1b[2m✓ auth.test.ts        (12 tests)\x1b[0m\r\n",
      "  \x1b[2m✓ billing.test.ts     (18 tests)\x1b[0m\r\n",
      "  \x1b[2m✓ search.test.ts      (9 tests)\x1b[0m\r\n\r\n",
      "\x1b[2m──────────────────────────────────────────────────────────────\x1b[0m\r\n",
      "  \x1b[2m[r] run suites  [p] mark passed  [c] clear status  [q] quit\x1b[0m\r\n",
    ].join(""),
  );
}

if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.resume();
syncStatus();
draw();

process.stdin.on("data", buf => {
  for (const byte of buf) {
    const ch = String.fromCharCode(byte);
    if (ch === "q" || byte === 3) {
      process.stdout.write("\x1b[2J\x1b[H\x1b[2mTest runner stopped.\x1b[0m\r\n");
      process.exit(0);
    } else if (ch === "p") {
      state = "finished";
      syncStatus();
      draw();
    } else if (ch === "r") {
      state = "working";
      syncStatus();
      draw();
    } else if (ch === "c") {
      state = "cleared";
      syncStatus();
      draw();
    }
  }
});
`;

export const world: World = {
  configure(s) {
    const prefs = join(s.home, ".local/state/corgi/viewer.json");
    writeFileSync(
      prefs,
      JSON.stringify({ ...JSON.parse(readFileSync(prefs, "utf8")), agents: "all", agent_sort: "activity" }),
    );
  },
  seed(s) {
    s.write(join(s.dir, "projects/web/README.md"), "# web\n\nWeb app workspace.\n");
    s.write(join(s.dir, "projects/ops/README.md"), "# ops\n\nOperations workspace running Whistle.\n");
    s.write(
      join(s.home, ".claude/.claude.json"),
      JSON.stringify({
        oauthAccount: { emailAddress: "sandbox@example.com", accountUuid: "sandbox" },
        hasCompletedOnboarding: true,
      }),
    );
    const install = (name: string, body: string) => {
      const target = join(s.home, "bin", name);
      s.write(target, body);
      chmodSync(target, 0o700);
    };
    install("corgi", `#!/bin/sh\nexec ${JSON.stringify(s.exe)} "$@"\n`);
    install("whistle", `#!${process.execPath}\n${whistle}`);
    install("watch-tests", `#!${process.execPath}\n${testRunner}`);
  },
  async arrange(s) {
    const before: { id: number; model?: { tabs?: unknown[] } }[] = s.corgi(["workspace", "list"])?.workspaces ?? [];
    const webDir = join(s.dir, "projects/web");
    const opsDir = join(s.dir, "projects/ops");
    const web = s.corgi(["workspace", "new", "web", "--cwd", webDir]);
    const agentPane = s.corgi([
      "tab",
      "new",
      "--workspace",
      String(web.workspace),
      "--name",
      "Fix login redirect",
      "--cwd",
      webDir,
      "--command",
      "claude --sandbox-name 'Fix login redirect' --sandbox-state idle",
    ]).pane as number;
    const runnerPane = s.corgi([
      "tab",
      "new",
      "--workspace",
      String(web.workspace),
      "--name",
      "Test runner",
      "--cwd",
      webDir,
      "--command",
      "watch-tests",
    ]).pane as number;
    // Close the empty initial shell tab in web so tab 1 is the working agent.
    s.corgi(["pane", "close", String(web.pane)], false);

    const ops = s.corgi(["workspace", "new", "ops", "--cwd", opsDir]);
    const whistlePane = s.corgi([
      "tab",
      "new",
      "--workspace",
      String(ops.workspace),
      "--name",
      "Whistle",
      "--cwd",
      opsDir,
      "--command",
      'whistle; exec "$SHELL"',
    ]).pane as number;
    s.corgi(["pane", "close", String(ops.pane)], false);

    for (const w of before)
      if ((w.model?.tabs?.length ?? 0) === 0) s.corgi(["workspace", "close", String(w.id)], false);

    // Focus the working agent tab in `web` so `ops` / Whistle starts unwatched with attention.
    s.corgi(["focus", String(agentPane)], false);

    // ghostty_screenshot rewrites viewer.json before arrange(), so apply our sidebar defaults here too.
    const prefs = join(s.home, ".local/state/corgi/viewer.json");
    writeFileSync(
      prefs,
      JSON.stringify({ ...JSON.parse(readFileSync(prefs, "utf8")), agents: "all", agent_sort: "activity" }),
    );

    const connection = new rpc.Connection(s.env.CORGI_SOCKET);
    try {
      const deadline = Date.now() + 15000;
      for (;;) {
        const snapshot = (await connection.call("session.list")).result;
        const a = snapshot.panes.find(p => p.id === agentPane)?.agent;
        const runner = snapshot.panes.find(p => p.id === runnerPane)?.status;
        const inbox = snapshot.panes.find(p => p.id === whistlePane)?.status;
        if (
          a?.name === "Fix login redirect" &&
          BigInt(a.observation.completed) > 0n &&
          runner?.state === "idle" &&
          inbox?.attention === "needs_input"
        ) {
          await connection.call("pane.acknowledge", {
            pane: agentPane,
            session: a.session,
            through: a.observation.completed,
            attention_at: a.changed_at,
          });
          break;
        }
        if (Date.now() >= deadline) throw Error("SandboxPaneStatusNotReady");
        await Bun.sleep(100);
      }
    } finally {
      connection.close();
    }
  },
  intro(s) {
    return [
      '"web" runs a Claude agent and a Test runner companion; "ops" runs Whistle with 3 pending questions.',
      ...table([
        [`${s.prefixName} !`, "jump to Whistle's attention in ops (clears attention, keeps blocked status)"],
        ["y / w / c", "inside Whistle: approve a question, switch to working, or clear status"],
        ["q", "quit Whistle without --clear: its sidebar row disappears automatically"],
        ["p / r / c", "inside Test runner: mark passed, run again, or clear status"],
      ]),
    ];
  },
};
