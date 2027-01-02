import { getLogger } from "../../log";
import * as effort from "../effort";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import { Hooks, field, planLabel } from "../common";
import type { Adapter } from "../adapter";
import { teamMod } from "./team_mod";
import * as hooksFile from "../hooks_file";
import { Watcher } from "./screen";
import * as daemon from "./daemon";
import * as peer from "./peer";
import { Claude, summaryArgs } from "./headless";
import { transcript } from "./transcript";
import * as usage from "./usage";
import * as conversation from "./conversation";
import * as history from "./history";
import { hookOrigin, unnest } from "./process";
export { BlockType, Line, MessageType, TaskNotice, TaskStatus, TranscriptLine } from "./transcript";
import { caps, identity, info, keeping, vocabulary } from "./info";
import { signin } from "./signin";
import * as commandLine from "../command_line";
import { configDir, settingsModel } from "./config";
export { configDir };
/** Where `account` keeps its settings, "" for the default's. */
const dir = (account: string) => account || configDir();
export function subagentTranscript(transcript: string, session: string, agent: string) {
  return path.join(path.dirname(transcript), session, "subagents", `agent-${agent}.jsonl`);
}
export function plan(kind: string, tier: string) {
  const code = (s: string) => s.replace(/^default_/, "").replace(/^claude_/, "");
  const named = planLabel(code(kind)),
    refined = planLabel(code(tier));
  return named.len > 0 && refined.text().startsWith(named.text()) ? refined : named;
}
/** The hook events Corgi listens to. */
export const events = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PermissionRequest",
  "Stop",
  "SessionEnd",
  "PreCompact",
  "Notification",
  "PostToolUseFailure",
  "SubagentStart",
  "SubagentStop",
];
const settings = (account: string) =>
  new hooksFile.File("claude", dir(account), "settings.json", events, account ? configDir() : null);
const hooks = new Hooks();
export const adapter: Adapter = {
  ...info,
  caps,
  inspect: c => commandLine.inspect(c, vocabulary),
  installs: ({ home, root }) => [
    ...(home
      ? [".claude/local", ".local/bin", ".bun/bin", ".npm-global/bin", ".volta/bin"].map(dir =>
          path.join(home, dir, "claude"),
        )
      : []),
    ...["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].map(dir => root + dir + "/claude"),
  ],
  distribution: { packages: ["@anthropic-ai/claude-code"], version: v => `${v} (Claude Code)` },
  accounts: {
    service: "claude",
    env: vocabulary.config_env,
    home: configDir,
    prefix: ".claude-",
    identity: root => identity(root, root === configDir() && !process.env[vocabulary.config_env]),
    variant: async () => "",
    configured: async (root, cwd) => !!settingsModel(cwd, { ...process.env, [vocabulary.config_env]: root }).model,
    // Its setup; the login and the conversations stay the account's own.
    shared: {
      dirs: ["skills", "agents", "commands", "plugins", "hooks", "themes", "output-styles"],
      files: ["settings.json", "CLAUDE.md", "history.jsonl", "keybindings.json"],
    },
    signin,
  },
  watch: () => new Watcher(),
  hook(v) {
    const hook = hooks.decode(v);
    if (hook?.kind === "stop" && field(v, "corgi_team_complete") === true) hook.outcome = "completed";
    return hook;
  },
  origin: hookOrigin,
  unnest,
  launch: {
    options: (args, model, value) => effort.apply("--effort", model ? commandLine.withoutModel(args) : args, value),
    start: s => [
      ...(s.permissions === "bypass" ? [vocabulary.yolo] : []),
      ...(s.model ? ["--model", s.model] : []),
      ...s.args,
    ],
    keep: c => commandLine.keep(c, keeping),
    resume: session => ["--resume", session],
    // Its background daemon holds sessions that `--resume` refuses.
    attach(session, account) {
      try {
        const job = daemon.jobIn(path.join(dir(account), "sessions"), session);
        return job ? ["attach", job.text()] : null;
      } catch {
        return null;
      }
    },
    fork({ session, transcript }, name) {
      if (session.length !== 36) return null;
      // The fork copies its transcript: nothing to fork until there is one.
      if (transcript)
        try {
          lstatSync(transcript);
        } catch {
          return null;
        }
      const id = randomUUID();
      return {
        args: ["--resume", session, "--fork-session", "--session-id", id, ...(name ? ["--name", name] : [])],
        session: id,
        named: true,
      };
    },
    forks: args => args.some(arg => arg.split("=")[0] === "--fork-session"),
  },
  rename: {
    async channel(session, _connected, account) {
      const found = await peer.peerIn(path.join(dir(account), "sessions"), session);
      return found ? name => peer.rename(found, session, name) : null;
    },
  },
  message: {
    async channel(session, _connected, account) {
      const found = await peer.peerIn(path.join(dir(account), "sessions"), session);
      return found ? text => peer.message(found, session, text) : null;
    },
  },
  headless: {
    start: at => Claude.session(at),
    restore: Claude.restore,
    tools: true,
  },
  inference: {
    model: "claude-haiku-5-5",
    catalog: "native",
    source: "Anthropic",
    models: (account, quit, cwd) => import("./models").then(m => m.read(account, quit, cwd)),
    start: (r, at) => Claude.start({ ...at, cwd: "/tmp" }, summaryArgs(r), { schema: r.schema !== null }),
    restore: Claude.restore,
  },
  launcher: (account, command) => import("./launcher").then(m => m.open(account, command)),
  history: account => import("./history").then(m => m.open(account)),
  locate: (session, account) => history.locate(session, account),
  search: () => import("./search").then(m => m.conversations),
  transcript: {
    ...transcript,
    continuation: (transcript, session) => path.join(path.dirname(transcript), session + ".jsonl"),
    reader: () => usage.open(),
  },
  conversation,
  integration: {
    directory: dir,
    install: async account => [settings(account).install(), teamMod(dir(account), "install")],
    async uninstall(account) {
      const file = settings(account),
        { result } = file.uninstall();
      const mod = teamMod(dir(account), "uninstall");
      if (result.outcome === "no_config" || result.outcome === "failed") return [result, mod];
      return [result, mod, ...file.cleanup([file.path + ".corgi-backup"])];
    },
    status: async account => [settings(account).status(), teamMod(dir(account), "status")],
    async startup(account) {
      for (const result of [settings(account).install(), teamMod(dir(account), "install")])
        if (result.outcome === "failed") getLogger("claude.setup").warn("hook setup failed", { err: result.error });
    },
  },
};
