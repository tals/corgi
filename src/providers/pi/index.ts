import { getLogger } from "../../log";
import * as effort from "../effort";
import path from "node:path";
import type { Adapter } from "../adapter";
import { Hooks, field, str, type Hook, type Outcome } from "../common";
import { ScreenWatcher } from "../watcher";
import * as commandLine from "../command_line";
import { Pi, summaryArgs } from "./headless";
import { directory, extension } from "./integration";
import { transcript } from "./transcript";
import * as socket from "./socket";
import { info } from "./info";
import { accounts } from "./accounts";
import * as locations from "./locations";
import * as conversation from "./conversation";
import { clip } from "../../activity/tools";
const hooks = new Hooks();
/** A hook Corgi's extension sent, as Pi and omp send them. */
export function decode(v: unknown): Hook {
  const event = str(v, "event");
  if (event === "SubagentStart" || event === "SubagentStop") {
    const hook = hooks.decode({
      hook_event_name: event,
      session_id: str(v, "session"),
      agent_id: str(v, "subagent"),
      agent_type: str(v, "subagent_type"),
    });
    if (!hook) return null;
    hook.independent_child = true;
    hook.subagent_name = str(v, "subagent_name");
    hook.description = str(v, "description");
    hook.child_transcript = str(v, "child_transcript");
    hook.model = str(v, "model");
    const outcome = str(v, "outcome");
    if (event === "SubagentStop" && ["completed", "interrupted", "failed"].includes(outcome))
      hook.outcome = outcome as Outcome;
    return hook;
  }
  const input = field(v, "input"),
    tool = str(v, "tool");
  const hook = hooks.decode({
    hook_event_name: str(v, "event"),
    session_id: str(v, "session"),
    turn_id: str(v, "turn"),
    prompt_id: str(v, "event") === "UserPromptSubmit" ? str(v, "turn") : "",
    transcript_path: str(v, "transcript"),
    cwd: str(v, "cwd"),
    model: str(v, "model"),
    tool_name: tool,
    tool_input: {
      command: str(input, "command"),
      file_path: str(input, "path"),
      description: str(input, "description"),
    },
  });
  if (hook && hook.kind === "prompt") hook.initial_request = clip(str(v, "initial_request"), 2048);
  const outcome = str(v, "outcome");
  if (hook && hook.kind === "stop" && ["completed", "interrupted", "failed"].includes(outcome))
    hook.outcome = outcome as Outcome;
  if (hook && hook.kind === "tool_finish" && ["write", "edit"].includes(tool) && str(input, "path"))
    hook.writes = [path.resolve(hook.cwd, str(input, "path"))];
  return hook;
}
export const adapter: Adapter = {
  ...info,
  caps: {
    prompt_turns: true,
    children_from_hooks: true,
    follows_cd: false,
    titles_once_loaded: false,
    transcript_tools: true,
  },
  installs: ({ home, root }) => [
    ...(home ? [".bun/bin", ".local/bin", ".npm-global/bin"].map(d => path.join(home, d, "pi")) : []),
    ...["/opt/homebrew/bin/pi", "/usr/local/bin/pi"].map(p => root + p),
  ],
  version: v => /^(?:[1-9]\d*)\.\d+\.\d+(?:[-+].*)?$/.test(v.trim()),
  distribution: {
    packages: ["@earendil-works/pi-coding-agent", "@mariozechner/pi-coding-agent"],
    version: v => v,
  },
  requires: "1.0.0 or newer",
  async inspect(c) {
    const result = await commandLine.inspect(c, {
      config_env: "PI_CODING_AGENT_DIR",
      account_home: ".pi/agent",
      yolo: "--approve",
      profile_flags: ["--provider"],
      settings_flags: ["--api-key"],
      credential_env: ["OPENAI_API_KEY", "ANTHROPIC_API_KEY"],
      endpoint_env: [],
      provider_env: [],
      account: async () => null,
    });
    // Project trust is not tool approval. Pi's tools use extension-defined policy.
    result.permissions = "default";
    const p = c.args.indexOf("--provider");
    if (p >= 0 && c.args[p + 1] && result.model && !result.model.includes("/"))
      result.model = c.args[p + 1] + "/" + result.model;
    return result;
  },
  accounts,
  watch: () =>
    new ScreenWatcher((_title, text) => {
      const tail = text.trimEnd().split("\n").slice(-10).join("\n").toLowerCase();
      if (tail.includes("esc to interrupt")) return "working";
      return null;
    }),
  hook(v) {
    const hook = decode(v);
    if (hook && (hook.kind === "session_start" || hook.kind === "stop"))
      locations.remember(str(v, "session"), str(v, "transcript"), str(v, "account"));
    return hook;
  },
  unnest: env => {
    delete env.CORGI_PI_OWNER;
    delete env.CORGI_PI_PARENT;
  },
  launch: {
    options: (args, model, value) =>
      effort.apply("--thinking", model ? commandLine.withoutModel(args, true) : args, value),
    start: s => [...(s.model ? ["--model", s.model] : []), ...s.args],
    resume: (session, account) => ["--session", locations.locate(session, account)],
    fork: ({ session, transcript }, name) =>
      session
        ? { args: ["--fork", transcript || session, ...(name ? ["--name", name] : [])], session: null, named: true }
        : null,
    keep: c =>
      commandLine.keep(c, {
        drop: [
          "--session",
          "--session-id",
          "--fork",
          "--continue",
          "-c",
          "--resume",
          "-r",
          "--model",
          "--name",
          "-n",
          "--mode",
          "--print",
          "-p",
          "--no-session",
        ],
        flags: [
          "--continue",
          "-c",
          "--resume",
          "-r",
          "--print",
          "-p",
          "--no-session",
          "--no-extensions",
          "-ne",
          "--no-tools",
          "-nt",
          "--no-mcp",
          "--offline",
          "--approve",
          "-a",
          "--no-approve",
          "-na",
          "--no-skills",
          "-ns",
          "--no-context-files",
          "-nc",
        ],
        env: /^(?:HOME|PI_.+|.+_API_KEY|.+_AUTH_TOKEN|.+_BASE_URL)$/,
      }),
  },
  rename: { channel: socket.channel, suggest: socket.suggest },
  message: { channel: socket.message },
  headless: { start: at => Pi.start(at), restore: (saved, live) => Pi.restore(saved, live), tools: true },
  inference: {
    model: "openai-codex/gpt-6-luna",
    models: (account, quit, cwd) => import("./models").then(m => m.read(account, quit, cwd)),
    start: (r, at) => Pi.start({ ...at, cwd: "/tmp" }, summaryArgs(r)),
    restore: (saved, live) => Pi.restore(saved, live),
  },
  launcher: (account, command) => import("./launcher").then(m => m.open(account, command)),
  history: account => import("./history").then(m => m.open(account)),
  search: () => import("./search").then(m => m.conversations),
  conversation,
  transcript,
  integration: {
    directory,
    prepare_on_launch: true,
    install: async account => [extension("install", account)],
    status: async account => [extension("status", account)],
    uninstall: async account => [extension("uninstall", account)],
    startup: async (account, _handoff, cwd) => {
      if (!(await import("../../discovery")).installed("pi", cwd)) return;
      const r = extension("install", account);
      if (r.outcome === "failed") getLogger("pi.setup").warn("hook setup failed", { err: r.error });
    },
  },
};
