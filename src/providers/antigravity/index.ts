import { getLogger } from "../../log";
import { join, resolve } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import type { Adapter } from "../adapter";
import * as commandLine from "../command_line";
import * as effort from "../effort";
import { info } from "./info";
import { home, configured, customizations, directory, identity, validSession } from "./config";
import { interactiveFork, launchSettings } from "./fork";
import * as hooks from "./hooks";
import * as status from "./status";
import { Watcher, rename } from "./screen";
import { transcript } from "./transcript";
import * as conversation from "./conversation";
import { Worker } from "./observer";
import { Antigravity } from "./headless";
import * as modelNames from "./model_names";

const bypass = "--dangerously-skip-permissions";
const bypassMode = '{"agentMode":""}';

function hasMode(args: string[]) {
  for (const arg of args) {
    if (arg === "--") break;
    if (arg === "--mode" || arg.startsWith("--mode=")) return true;
  }
  return false;
}

function splitSettings(args: string[]) {
  const rest: string[] = [];
  let value: string | undefined,
    found = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") {
      rest.push(...args.slice(i));
      break;
    }
    if (arg === "--settings") {
      found = true;
      value = args[++i];
    } else if (arg.startsWith("--settings=")) {
      found = true;
      value = arg.slice("--settings=".length);
    } else rest.push(arg);
  }
  return { rest, value, found };
}

/** agy v1.5.7+ defaults unset agentMode to auto even under --dangerously-skip-permissions. */
function defaultModeArgs(args: string[], read?: (file: string) => string) {
  if (hasMode(args)) return args;
  const { rest, value, found } = splitSettings(args);
  if (!found) return ["--settings", bypassMode, ...args];
  if (value === undefined) return args;
  const inline = value.trimStart().startsWith("{");
  if (!inline && !read) return args;
  try {
    const parsed: unknown = JSON.parse((inline ? value : read!(value)).replace(/^\uFEFF/, ""));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || Object.hasOwn(parsed, "agentMode"))
      return args;
    return ["--settings", JSON.stringify({ agentMode: "", ...parsed }), ...rest];
  } catch {
    return args;
  }
}

export const adapter: Adapter = {
  ...info,
  caps: {
    prompt_turns: true,
    children_from_hooks: true,
    follows_cd: false,
    titles_once_loaded: false,
    transcript_tools: false,
  },
  installs: ({ home, root }) => [
    ...(home ? [join(home, ".local/bin/agy")] : []),
    root + "/usr/local/bin/agy",
    root + "/opt/homebrew/bin/agy",
  ],
  accounts: {
    env: "HOME",
    home,
    prefix: "",
    identity,
    variant: async () => "",
    configured: root => configured(root),
    shared: { dirs: [], files: [] },
    signin: null,
  },
  inspect: c =>
    commandLine.inspect(c, {
      config_env: "HOME",
      account_home: "",
      yolo: bypass,
      profile_flags: [],
      settings_flags: ["--settings"],
      credential_env: ["GEMINI_API_KEY"],
      endpoint_env: [],
      provider_env: [],
      account: async root => (await identity(root))?.email ?? null,
    }),
  watch: () => new Watcher(),
  hook: hooks.decode,
  context: status.context,
  modelName: modelNames.lookup,
  observer: account => new Worker(account),
  launch: {
    options: (args, model, level) => effort.apply("--effort", model ? commandLine.withoutModel(args) : args, level),
    models: (account, quit, cwd) => import("./launcher").then(m => m.models(account, quit, cwd)),
    prepare: async args => {
      const end = args.indexOf("--"),
        flags = end < 0 ? args : args.slice(0, end);
      if (!flags.includes(bypass)) return { args };
      return { args: defaultModeArgs(args, file => readFileSync(resolve(process.cwd(), file), "utf8")) };
    },
    start: s => [
      ...(s.permissions === "bypass" ? [bypass] : []),
      ...(s.model ? ["--model", s.model] : []),
      ...(s.permissions === "bypass" ? defaultModeArgs(s.args) : s.args),
    ],
    resume: session => ["--conversation", session],
    fork: ({ session }) =>
      validSession(session)
        ? {
            args: ["--conversation", session],
            session: null,
            named: false,
            prepare: source => interactiveFork(session, source),
          }
        : null,
    keep: c => {
      const kept = commandLine.keep(c, {
        drop: [
          "-r",
          "--resume",
          "--conversation",
          "-c",
          "--continue",
          "--model",
          "-i",
          "--prompt-interactive",
          "-p",
          "--print",
          "--prompt",
          "--input-format",
          "--output-format",
          "--json-schema",
          "--print-timeout",
          "--new-project",
        ],
        flags: [
          "-c",
          "--continue",
          "--sandbox",
          "--new-project",
          "--disable-slash-commands",
          "--remote-agent",
          "--remote-control",
          bypass,
        ],
        env: /^(HOME|XDG_CONFIG_HOME|GEMINI_API_KEY|GOOGLE_APPLICATION_CREDENTIALS)$/,
      });
      return { args: launchSettings({ args: kept.args, cwd: c.cwd }).args, env: kept.env };
    },
  },
  rename: { channel: async () => null, typed: rename },
  message: { channel: async () => null, empty: rename.empty },
  headless: { start: at => Antigravity.start(at), restore: Antigravity.restore },
  inference: {
    model: "",
    models: (account, quit, cwd) => import("./launcher").then(m => m.models(account, quit, cwd)),
    start: (r, at) => Antigravity.start(at, r),
    restore: Antigravity.restore,
  },
  launcher: async account => (await import("./launcher")).open(account),
  history: async account => (await import("./history")).open(account),
  search: async () => (await import("./search")).conversations,
  transcript,
  conversation,
  integration: {
    directory: customizations,
    prepare_on_launch: true,
    install: async account => hooks.integration("install", account),
    uninstall: async account => hooks.integration("uninstall", account),
    status: async account => hooks.integration("status", account),
    async startup(account, _handoff, cwd) {
      if (!existsSync(directory(account)) && !(await import("../../discovery")).installed("antigravity", cwd)) return;
      for (const step of hooks.integration("install", account))
        if (step.outcome === "failed") getLogger("antigravity.setup").warn("hook setup failed", { err: step.error });
    },
  },
};
