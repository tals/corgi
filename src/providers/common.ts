import type * as checklist from "../activity/checklist";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { BoundedText } from "../bounded_text";
import path from "node:path";
import { field, str } from "../json";
import { max_image_bytes, type Image, type Permissions, type Programs, type Service } from "./adapter";
export { field, str } from "../json";
export type Outcome = "completed" | "interrupted" | "failed";
/** The subscription behind a Pi or omp model provider's OAuth sign-in. */
export function service(model_provider: string): Service | null {
  switch (model_provider) {
    case "openai-codex":
      return "chatgpt";
    case "anthropic":
      return "claude";
    default:
      return null;
  }
}
export type SessionRef = { id: string } | { path: string };
export const refText = (r: SessionRef) => ("id" in r ? r.id : r.path);
export function validRef(r: SessionRef) {
  const s = refText(r);
  return (
    s.length > 0 && Buffer.byteLength(s) <= 4096 && !/[\x00-\x1f\x7f]/.test(s) && ("id" in r || path.isAbsolute(s))
  );
}
export class Text extends BoundedText(Infinity) {}
/** What a call to a host tool is about: the words it was given, which its
 * row shows after the tool's name. */
export function hostSummary(input: unknown): string {
  const args = field(input, "args");
  return (Array.isArray(args) ? args.filter(a => typeof a === "string") : []).join(" ");
}
/** A token count `v` reports at `key`: a whole number that fits 64 bits. */
export function number(v: any, key: string): bigint | null {
  const n = field(v, key);
  if (typeof n === "bigint") return n >= 0n && n <= (1n << 64n) - 1n ? n : null;
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? BigInt(n) : null;
}
/** A provider's settings directory: `variable` when it's set, else `dir` in HOME. */
export function configHome(env: NodeJS.ProcessEnv, variable: string, dir: string) {
  const configured = env[variable];
  if (configured !== undefined) return configured;
  if (!env.HOME) throw Error("NoHome");
  return path.join(env.HOME, dir);
}
/** `command` inside macOS app bundles: `names` first, then every other app,
 * in the user's Applications and then the system's. */
export function appBundles(names: string[], command: string, at: { home: string | null; root: string }) {
  if (process.platform !== "darwin") return [];
  const paths: string[] = [];
  for (const apps of [at.home ? path.join(at.home, "Applications") : null, at.root + "/Applications"]) {
    if (!apps) continue;
    let found: string[] = [];
    try {
      found = readdirSync(apps)
        .filter(x => x.endsWith(".app"))
        .sort();
    } catch {}
    for (const name of [...names, ...found]) paths.push(path.join(apps, name, "Contents/Resources", command));
  }
  return paths;
}
/** A screen's last rows, lowercased, as screen readers compare them. */
export function screenTail(screen: string) {
  return screen.trimEnd().split("\n").slice(-8).join("\n").slice(0, 8192).toLowerCase();
}
/** What the prompts Claude Code and Codex share show: a question waiting
 * for an answer, or a turn the user can interrupt. */
export function sharedPrompt(screen: string): "initializing" | "blocked" | "working" | null {
  const text = screenTail(screen);
  if (
    (text.includes("enter to confirm") && text.includes("esc to cancel")) ||
    text.includes("enter to submit answer") ||
    text.includes("enter to submit all")
  )
    return "blocked";
  if (text.includes("initializing (esc to interrupt)")) return "initializing";
  return text.includes("esc to interrupt") ? "working" : null;
}

export function planLabel(code: string) {
  return new Text(
    code
      .split(/[_ ]+/)
      .filter(Boolean)
      .map(w => w[0].toUpperCase() + w.slice(1))
      .join(" ")
      .slice(0, 160),
  );
}
export function timestampMs(s: string): number | null {
  if (s.length < 20 || s[4] !== "-" || s[7] !== "-" || s[10] !== "T" || !s.endsWith("Z")) return null;
  const n = [s.slice(0, 4), s.slice(5, 7), s.slice(8, 10), s.slice(11, 13), s.slice(14, 16), s.slice(17, 19)];
  if (n.some(x => !/^\d+$/.test(x))) return null;
  const [y, m, d, h, min, sec] = n.map(Number);
  if (y < 1970 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31 || h > 23 || min > 59 || sec > 59) return null;
  let ms = 0;
  if (s.length >= 24 && s[19] === ".") {
    if (!/^\d{3}$/.test(s.slice(20, 23))) return null;
    ms = Number(s.slice(20, 23));
  }
  return Date.UTC(y, m - 1, d, h, min, sec, ms);
}
export type Hook = ReturnType<Hooks["decode"]>;
/** A subagent's own hooks name it in agent_id. The session that runs it
 * follows its start and stop, a permission it asks for, and the end of a
 * tool call, which shows the subagent went on. */
const subagent_kinds: Record<string, string> = {
  SubagentStart: "subagent_start",
  SubagentStop: "subagent_stop",
  PermissionRequest: "subagent_permission",
  PostToolUse: "subagent_tool",
  PostToolUseFailure: "subagent_tool",
};
const child_kinds = new Set(Object.values(subagent_kinds));
/** Whether a hook is about one of the session's subagents, not the session. */
export function childHook(event: { kind: string }) {
  return child_kinds.has(event.kind);
}
/** Whether a subagent's hook is about one of its tool calls. */
export function callHook(event: { kind: string }) {
  return event.kind === "subagent_permission" || event.kind === "subagent_tool";
}
/** Where Claude's EnterWorktree and ExitWorktree report moving the session. */
const moves: Record<string, string> = { EnterWorktree: "worktreePath", ExitWorktree: "restoredCwd" };
export class Hooks {
  decode(v: unknown) {
    if (!v || typeof v !== "object" || Array.isArray(v)) return null;
    const session_kinds: Record<string, string> = {
      SessionStart: "session_start",
      Idle: "idle",
      UserPromptSubmit: "prompt",
      PreToolUse: "tool_start",
      Activity: "activity",
      Checklist: "checklist",
      PostToolUse: "tool_finish",
      PostToolUseFailure: "tool_failure",
      PermissionRequest: "permission",
      PreCompact: "compact_start",
      PostCompact: "compact_end",
      Stop: "stop",
      Interrupt: "interrupt",
      SessionEnd: "session_end",
      Notification: "notification",
    };
    const agent = str(v, "agent_id"),
      kind = (agent ? subagent_kinds : session_kinds)[str(v, "hook_event_name")];
    const notification = str(v, "notification_type");
    if (!kind || (kind === "notification" && !["permission_prompt", "elicitation_dialog"].includes(notification)))
      return null;
    const tool = str(v, "tool_name"),
      input = field(v, "tool_input"),
      response = field(v, "tool_response"),
      launched = kind === "tool_finish" && str(response, "status") === "async_launched",
      moved = kind === "tool_finish" && moves[tool] ? str(response, moves[tool]) : "";
    return {
      kind,
      /** A provider settlement event, unlike a pre-completion Stop hook. */
      outcome: null as Outcome | null,
      awaiting_async_work: false,
      /** An invocation within an active turn, or a wakeup after a pause. */
      continuation: false,
      child_transcript: "",
      /** This event updates only its named child, not a session-wide child list. */
      independent_child: callHook({ kind }),
      owner_pid: 0,
      session: str(v, "session_id"),
      turn: str(v, "turn_id"),
      prompt: str(v, "prompt_id"),
      initial_request: "",
      transcript: str(v, "transcript_path"),
      cwd: str(v, "cwd"),
      model: str(v, "model"),
      /** The permission checks it runs with now, when it says. */
      permissions: (str(v, "permission_mode") === "bypassPermissions"
        ? "bypass"
        : str(v, "permission_mode")
          ? "default"
          : null) as Permissions | null,
      tool,
      tool_call_id: "",
      /** Which call a subagent's tool hook is about. Its permission request
       * carries no tool_use_id, only the tool and its input. */
      tool_call: agent && tool ? Bun.hash.wyhash(`${tool}\0${JSON.stringify(input ?? null)}`, 0n) : 0n,
      writes:
        kind === "tool_finish" &&
        !field(response, "is_error") &&
        ["Write", "Edit", "MultiEdit", "NotebookEdit"].includes(tool)
          ? [str(input, "file_path") || str(input, "notebook_path")]
              .filter(p => p.length > 0 && (path.isAbsolute(p) || path.isAbsolute(str(v, "cwd"))))
              .map(p => path.resolve(str(v, "cwd"), p))
          : [],
      location: path.isAbsolute(moved) ? moved : "",
      description: str(input, "description"),
      activity_amend: field(v, "amend") === true,
      /** The whole checklist this event reports, if it reports one. */
      checklist: null as checklist.List | null,
      background_tasks: field(v, "background_tasks"),
      session_crons: field(v, "session_crons"),
      subagent: agent || (launched ? str(response, "agentId") : ""),
      subagent_name: "",
      subagent_type: agent ? str(v, "agent_type") : launched ? str(input, "subagent_type") : "",
      target:
        ["file_path", "notebook_path", "pattern", "query", "url", "command", "skill"]
          .map(k => str(input, k))
          .find(Boolean) ?? "",
      asking: kind === "tool_start" && ["AskUserQuestion", "request_user_input"].includes(tool),
      permission_notification: kind === "notification" && notification === "permission_prompt",
      /** A permission hook blocks the agent at once, or only once its screen shows the prompt. */
      confirm: "now" as "now" | "screen",
    };
  }
}
/** Whether an executable, script or package at `path` is the one `programs` describes. */
export function owns(programs: Programs, p: string): boolean {
  return (
    programs.names.includes(path.basename(p)) ||
    (programs.markers ?? []).some(marker => p.includes(marker)) ||
    (programs.scripts ?? []).some(script => p.endsWith(script))
  );
}
/** Whether the image file at `path` is too big to send; false for one that
 * can't be read, which sending it reports. */
export function oversized(path: string): boolean {
  try {
    return statSync(path).size > max_image_bytes;
  } catch {
    return false;
  }
}
/** An image's bytes as base64, for a protocol that carries them inline. */
export function imageData(image: Image): string {
  return readFileSync(image.path).toString("base64");
}
