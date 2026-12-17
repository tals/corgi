import * as json from "./json";
import { Theme } from "./theme";
import type { View as SurfaceView, Patch as SurfacePatch } from "./pane/surface";
import { Provider, type ByProvider } from "./providers";
import type { Target } from "./agent_order";
import * as checklist from "./activity/checklist";
import * as text from "./text";
import * as wire_websocket from "./wire_websocket";

/** Decode Corgi's own checklist, as the daemon sends or saves it, without provider cleanup. */
export function decodeChecklist(value: unknown): checklist.List {
  if (value === undefined) return new checklist.List();
  const source: Record<string, unknown> = json.object(value);
  if (!["items", "partial", "at"].every(key => Object.hasOwn(source, key))) throw Error("MissingField");
  const { items, partial, at } = source;
  if (
    !Array.isArray(items) ||
    typeof partial !== "boolean" ||
    typeof at !== "number" ||
    !Number.isSafeInteger(at) ||
    at < 0
  )
    throw Error("UnexpectedToken");
  if (items.length > checklist.max_items) throw Error("Overflow");
  return new checklist.List(
    items.map((value: unknown): checklist.Item => {
      const item: Record<string, unknown> = json.object(value);
      if (!["text", "status", "group"].every(key => Object.hasOwn(item, key))) throw Error("MissingField");
      if (typeof item.text !== "string" || typeof item.status !== "string" || typeof item.group !== "string")
        throw Error("UnexpectedToken");
      if (text.byteLength(item.text) > checklist.text_bytes || text.byteLength(item.group) > checklist.group_bytes)
        throw Error("Overflow");
      const status = checklist.statuses.find(status => status === item.status);
      if (status === undefined) throw Error("InvalidEnumTag");
      return { text: item.text, status, group: item.group };
    }),
    partial,
    at,
  );
}

export interface Control {
  seq: bigint;
  kind: "focus" | "workspace" | "action";
  id?: number;
  name?: string;
  value?: string;
}
export interface Opened {
  viewer_protocol: number;
  bell_seq: bigint;
  workspace: number;
  focus: number | null;
}
export interface View<Session = unknown, Resources = unknown> {
  type: "view";
  viewer_protocol: number;
  session: Session | null;
  session_hash: bigint;
  resources: Resources | null;
  resources_hash: bigint;
  surfaces: SurfaceView[];
  patches?: SurfacePatch[];
  bell_seq: bigint;
  bell_kind: "none" | "finished" | "needs_input";
  controls: Control[];
  viewer: number;
  /** Always false; retained for older viewers. Detach uses an action control. */
  detach: boolean;
}
export const version = 5;
export const management_version = 1;
export const viewer_version = 4;
/** HTTP management v1 includes a committed reload reply across handoff. */
export const transports = { http: 1, websocket: wire_websocket.protocol } as const;
export const encodings = ["zstd"] as const;
export type Encoding = (typeof encodings)[number];
export function encoding(value: unknown): Encoding | null {
  return encodings.find(encoding => encoding === value) ?? null;
}
export type Op = (typeof operations)[number];
type PaneDestination = { new_tab: string } | { beside: Normalized<typeof structures.beside> };
type TabDestination = { workspace: number } | { before: number } | { after: number };
export type CommandName = keyof typeof commands;
export type CommandPayloads = { [K in CommandName]: Normalized<(typeof commands)[K]> };
export type Command = { [K in CommandName]: { [P in K]: CommandPayloads[K] } }[CommandName];
export type CommandInputs = { [K in CommandName]: Input<(typeof commands)[K]> };
export type CommandInput = { [K in CommandName]: { [P in K]: CommandInputs[K] } }[CommandName];
export type DecodedCommand = { [K in CommandName]: { op: K; payload: CommandPayloads[K] } }[CommandName];
export function command(value: Command): DecodedCommand {
  const op = Object.keys(value)[0] as CommandName;
  return { op, payload: (value as Record<string, unknown>)[op] } as DecodedCommand;
}
/** How `agent.message` reached its agent: its provider's channel, or the
 * pane's keyboard. */
export type Delivery = "message" | "typed";
/** What `agent.message` addresses: a pane, a headless session, or a live
 * conversation by provider and session ID. */
export type MessageTarget = Target | { conversation: { provider: Provider; session: string } };
/** The agent shown when a viewer selected a target. Only panes have a binding in the snapshot. */
export type AgentIdentity = Normalized<typeof structures.agentIdentity>;
export function sameAgent(expected: AgentIdentity, actual: AgentIdentity | null): boolean {
  return (
    actual !== null &&
    expected.binding === actual.binding &&
    expected.conversation === actual.conversation &&
    expected.provider === actual.provider &&
    expected.session === actual.session
  );
}
export type Result = {
  pane: number;
  tab: number;
  workspace: number;
  text: string | null;
  closed_panes: number[];
  /** Headless session that received `agent.message`, when it wasn't a pane. */
  headless?: number;
  /** How `agent.message` reached its agent. */
  delivery?: Delivery;
  queued?: boolean;
  /** Launcher entries `agent.resume_as` can continue the pane's conversation in. */
  entries?: ResumeEntry[];
};
/** A launcher entry that can continue the pane's own conversation. */
export interface ResumeEntry {
  /** The launcher row, sent back to switch. */
  row: string;
  name: string;
  /** The account's name, for display. */
  account: string;
  /** The model's name or id; "" for Auto. */
  model: string;
  yolo: boolean;
}
/** A reply's `entries`, normalized; anything malformed is left out. */
export function resumeEntries(value: unknown): ResumeEntry[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(item => {
    if (item === null || typeof item !== "object") return [];
    const { row, name, account, model, yolo } = item as Record<string, unknown>;
    if (typeof row !== "string" || !row) return [];
    const text = (field: unknown) => (typeof field === "string" ? field : "");
    return [{ row, name: text(name), account: text(account), model: text(model), yolo: yolo === true }];
  });
}
export const emptyResult = (): Result => ({ pane: 0, tab: 0, workspace: 0, text: null, closed_panes: [] });
export const operations = [
  "hello",
  "link.open",
  "link.resume",
  "session.command",
  "session.locate",
  "workspace.archive.preview",
  "session.list",
  "launcher.catalog",
  "launcher.models",
  "account.signin.open",
  "account.signin.sync",
  "account.signin.close",
  "account.refresh",
  "account.unlock",
  "account.restore",
  "account.remove",
  "session.snapshot",
  "session.subscribe",
  "viewer.watch",
  "agent.subscribe",
  "viewer.open",
  "viewer.sync",
  "viewer.surfaces",
  "viewer.stream",
  "viewer.stream.configure",
  "viewer.data",
  "viewer.receipt",
  "viewer.search",
  "viewer.pick",
  "viewer.image",
  "pane.acknowledge",
  "pane.mark_unread",
  "pane.paste",
  "pane.idle",
  "pane.agent",
  "pane.view",
  "conversation.list",
  "conversation.acknowledge",
  "conversation.grep",
  "conversation.grep.cancel",
  "pane.surface",
  "server.reload",
  "recovery.save",
  "inference.configure",
  "shell.configure",
  "smart_links.configure",
  "retry.configure",
  "retry.cancel",
  "git.push",
  "worktree.remove",
  "worktree.stop",
  "worktree.brief",
  "process.signal",
  "worktree.add",
  "git.branches",
  "review.read",
  "review.diffs",
  "review.summary",
  "review.recognize",
  "file.stat",
  "file.read",
  "file.count",
  "file.scan",
  "file.thumbnail",
  "job.poll",
  "job.cancel",
  "folder.list",
  "folder.find",
  "folder.open",
  "onboarding.status",
  "onboarding.handoff",
  "onboarding.copy",
  "agent.command.preview",
  "agent.preview",
  "agent.preview.cached",
  "agent.track_usage",
  "agent.discover",
  "agent.history",
  "viewer.list",
  "action",
  "focus",
  "workspace.switch",
  "headless.start",
  "headless.list",
  "headless.stop",
  "headless.send",
  "headless.events",
  "headless.handoff",
  "headless.search",
  "headless.memory",
  "theme",
  "viewer.terminal",
  "bugreport",
  "log.list",
  "hook",
  "startup",
  "startup.kill",
  "ping",
  "shutdown",
  "test.settle",
  "test.advance",
] as const;
const local = new Set([
  // Local progress callbacks, like provider hooks; no native CLI imports needed.
  "headless.search",
  "headless.memory",
  "viewer.list",
  "action",
  "focus",
  "workspace.switch",
  "theme",
  "viewer.terminal",
  "bugreport",
  "hook",
  "startup",
  "ping",
  "shutdown",
  "test.settle",
  "test.advance",
]);
export function check(op: string): "none" | "management" | "runtime" | "viewer" {
  if (op === "hello" || op === "server.reload") return "management";
  if (
    op === "viewer.open" ||
    op === "viewer.sync" ||
    op === "viewer.stream" ||
    op === "viewer.stream.configure" ||
    op === "viewer.data" ||
    op === "viewer.receipt"
  )
    return "viewer";
  return local.has(op) ? "none" : "runtime";
}
export const capabilities = operations.filter(op => op !== "hello" && check(op) !== "none");
/** The protocol versions a request for `op` carries. */
export function versions(op: string): { protocol?: number; runtime_protocol?: number; viewer_protocol?: number } {
  return {
    ...(check(op) !== "none" ? { protocol: check(op) === "management" ? management_version : version } : {}),
    ...(op === "hello" ? { runtime_protocol: version } : {}),
    ...(check(op) === "viewer" ? { viewer_protocol: viewer_version } : {}),
  };
}
/** Requests a client numbers over a link, so each runs once even when it's
 * sent again after a reconnect. Reads, and requests the daemon can safely
 * take twice, go unnumbered. Deferred checkouts use a separate connection
 * and report a lost result rather than replaying before completion. */
export function once(op: Op): boolean {
  switch (op) {
    case "account.refresh":
    case "account.unlock":
    case "account.restore":
    case "account.remove":
    case "session.command":
    case "pane.paste":
    case "pane.mark_unread":
    case "git.push":
    case "worktree.remove":
    case "worktree.stop":
    case "worktree.brief":
    case "inference.configure":
    case "shell.configure":
    case "smart_links.configure":
    case "agent.track_usage":
    case "onboarding.copy":
    case "onboarding.handoff":
      return true;
    default:
      return false;
  }
}
/** Requests whose reply time reflects server-side work, waiting, or auth rather
 * than established-path round-trip latency. */
const non_rtt_ops: ReadonlySet<string> = new Set<Op>([
  "hello",
  "server.reload",
  "review.read",
  "review.diffs",
  "review.summary",
  "review.recognize",
  "git.push",
  "git.branches",
  "worktree.add",
  "worktree.remove",
  "worktree.brief",
  "workspace.archive.preview",
  "file.scan",
  "file.thumbnail",
  "file.count",
  "job.poll",
  "folder.list",
  "folder.find",
  "folder.open",
  "conversation.grep",
  "onboarding.copy",
  "headless.start",
  "launcher.models",
  "launcher.catalog",
  "agent.discover",
  "agent.preview",
  "agent.subscribe",
  "agent.track_usage",
  "account.remove",
  "account.signin.sync",
  "recovery.save",
]);
/** Deferred session commands whose reply waits on provider work rather than RTT. */
const non_rtt_commands: ReadonlySet<string> = new Set<CommandName>(["agent.message", "agent.fork", "agent.resume_as"]);
/** Whether `message`'s reply duration represents path round-trip latency. */
export function learnsLatency(message: { op?: unknown; command?: unknown }): boolean {
  if (typeof message.op !== "string") return true;
  if (non_rtt_ops.has(message.op)) return false;
  if (message.op === "session.command" && message.command && typeof message.command === "object") {
    const cmd = Object.keys(message.command as Record<string, unknown>)[0];
    if (cmd && non_rtt_commands.has(cmd)) return false;
  }
  return true;
}
export function envelope(op: string, payload: Record<string, unknown> = {}): object {
  const fields = op === "viewer.open" ? { cwd: "", onboarding: false, theme: null, ...payload } : payload;
  return {
    op,
    ...versions(op),
    ...Object.fromEntries(Object.entries(fields).filter(([key, value]) => value !== null || key === "theme")),
  };
}
export function parse(value: unknown): Op | null {
  if (value === null || typeof value !== "object") return null;
  const op = (value as Record<string, unknown>).op;
  return typeof op === "string" && (operations as readonly string[]).includes(op) ? (op as Op) : null;
}
/** Correlation for RPC; raw requests and subscriptions may omit it. */
export function requestId(value: unknown): number | null {
  if (!value || typeof value !== "object" || !Object.hasOwn(value, "request_id")) return null;
  const id = (value as Record<string, unknown>).request_id;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) throw Error("InvalidRequestId");
  return id;
}
export function require(value: any, negotiated: number | null, kind: "runtime" | "management" = "runtime"): void {
  if (!Object.hasOwn(value, "protocol") && negotiated === null) throw Error("ProtocolRequired");
  const expected = kind === "management" ? management_version : version;
  if ((Object.hasOwn(value, "protocol") ? value.protocol : negotiated) !== expected)
    throw Error(kind === "management" ? "UnsupportedManagementProtocol" : "UnsupportedProtocol");
}
export function id(value: any, field: string): number {
  if (!Object.hasOwn(value, field)) throw Error("MissingField");
  const n = value[field];
  if (!Number.isInteger(n) || n <= 0 || n > 0xffffffff) throw Error("InvalidId");
  return n;
}
export function exclusion(op: string): "none" | "layout" | "import" | "push" | "reload" | "shutdown" {
  if (op === "session.command") return "layout";
  if (op === "onboarding.handoff" || op === "onboarding.copy") return "import";
  if (op === "git.push") return "push";
  if (op === "server.reload") return "reload";
  if (op === "shutdown") return "shutdown";
  return "none";
}
export type DockSource = { tab: number } | { pane: number };
export type DockDrop =
  | { kind: "beside"; pane: number; direction: "left" | "right" | "up" | "down"; whole: boolean }
  | { kind: "swap"; pane: number }
  | { kind: "tab"; index: number };
const commands = {
  "layout.dock": {
    workspace: "u32",
    viewer: "u32",
    expected: "u64",
    source: "dockSource",
    drop: "dockDrop",
    focus: "u32",
    selected: "u32",
    cols: "u16",
    rows: "u16",
  },
  "layout.history": { workspace: "u32", viewer: "u32", expected: "u64", direction: "undo|redo" },
  "agent.move": { workspace: "u32", target: "target", before: ["?target", null] },
  "agent.pin": {
    workspace: "u32",
    target: "target",
    before: ["?target", null],
    pinned: ["bool", true],
    expected: ["?agentIdentity", null],
  },
  "agent.place": { workspace: "u32", target: "target", before: ["?target", null] },
  "agent.recent": { workspace: "u32", target: "target", before: ["?target", null] },
  "agent.message": { target: "messageTarget", text: "string" },
  "agent.command": {
    index: "u64",
    command: "string",
    hidden: ["bool", false],
    name: ["?string", null],
    original: ["?string", null],
    semantics: ["?semantics", null],
    resolve: ["bool", true],
    cwd: ["?string", null],
  },
  "agent.command.create": { workspace: "u32", cwd: ["string", ""], index: "u64" },
  "agent.visibility": { hidden: "visibility", hidden_accounts: ["?[]string", null] },
  "agent.workspace_visibility": { workspace: "u32", row: "string", shown: "bool" },
  "agent.launcher.move": {
    workspace: "u32",
    row: "string",
    before: ["?string", null],
    order: "[]string",
    shown: "bool",
  },
  "agent.launcher.copy": { from: "u32", workspace: "u32" },
  "agent.launcher.configure": {
    row: "string",
    clone: ["bool", false],
    name: ["?string", null],
    model: ["?string", null],
    effort: ["?string", null],
    flags: ["?string", null],
    env: ["?string", null],
    yolo: ["?bool", null],
  },
  "agent.launcher.remove": { row: "string" },
  "agent.profile.create": { workspace: "u32", cwd: ["string", ""], id: "string" },
  "agent.yolo": { provider: "provider", enabled: "bool", account: ["string", ""] },
  "agent.create": { workspace: "u32", cwd: ["string", ""], provider: ["?provider", null], account: ["string", ""] },
  "agent.resume": {
    workspace: "u32",
    cwd: "string",
    provider: "provider",
    session: "string",
    asleep: ["bool", false],
    name: ["string", ""],
    account: ["string", ""],
  },
  "agent.rename": { target: "u32", name: ["?string", null] },
  "agent.fork": { target: "u32", name: ["?string", null], check: ["bool", false] },
  "agent.resume_as": { target: "u32", row: ["string", ""], check: ["bool", false] },
  "pane.create": {
    workspace: "u32",
    from: ["?u32", null],
    cwd: ["string", ""],
    command: ["?string", null],
    title: ["string", ""],
  },
  "pane.split": {
    target: "u32",
    direction: ["left|right|up|down", "right"],
    cwd: ["string", ""],
    command: ["?string", null],
    title: ["string", ""],
  },
  "pane.close": { target: "u32", expected: ["?agentIdentity", null] },
  "tab.close": { target: "u32" },
  "pane.restore": { workspace: "u32" },
  "pane.wake": { target: "u32", shell: ["bool", false] },
  "pane.hibernate": { targets: "[]u32" },
  "workspace.create": { name: ["string", ""], cwd: "string" },
  "workspace.edit": { target: "u32", name: ["?string", null], cwd: ["?string", null] },
  "workspace.close": { target: "u32", close_contents: ["bool", false] },
  "workspace.archive": { target: "u32" },
  "workspace.unarchive": { target: "u32" },
  "workspace.move": { target: "u32", before: "u32" },
  "pane.rename": { target: "u32", name: "string" },
  "tab.rename": { target: "u32", name: "string" },
  "pane.swap": { target: "u32", other: "u32" },
  "pane.resize": { target: "u32", axis: "horizontal|vertical", ratio: "u16" },
  "split.resize": { target: "u32", direction: "left|right|up|down" },
  "split.ratio": { target: "u32", other: "u32", ratio: "u16", expected: "u64" },
  "pane.move": { target: "u32", destination: "paneDestination" },
  "tab.move": { target: "u32", destination: "tabDestination" },
  "tab.merge": { target: "u32", other: "u32", direction: ["left|right|up|down", "right"] },
  "pane.read": { lines: ["u64", 100n], view: ["history|screen", "history"], target: "u32" },
  "pane.send": { target: "u32", text: "string", enter: ["bool", false] },
  "pane.keys": { target: "u32", text: "string" },
  "pane.input": { target: "u32", data: "string" },
} as const satisfies Record<string, Fields>;
export function decodeCommand(value: unknown): Command {
  const source = json.object(value),
    names = Object.keys(source);
  if (names.length !== 1) throw Error("UnexpectedToken");
  const name = names[0];
  if (!Object.hasOwn(commands, name)) throw Error("UnknownField");
  return { [name]: struct(source[name], commands[name as CommandName], true) } as Command;
}
export function decode<K extends Op>(op: K, input: unknown): Requests[K] {
  const value = json.object(input);
  if (op === "session.command") {
    if (!Object.hasOwn(value, "command")) throw Error("MissingField");
    return { command: decodeCommand(value.command) } as Requests[K];
  }
  const spec = (requests as Partial<Record<Op, Fields>>)[op];
  return (spec ? struct(value, spec, false) : {}) as Requests[K];
}
/** An enum's members; `provider` stands for every provider. */
type Member<T extends string> = T extends "provider" ? Provider : T;
type Alternatives<T extends string> = T extends `${infer Head}|${infer Tail}`
  ? Member<Head> | Alternatives<Tail>
  : Member<T>;
// Types with hand-written validators.
type CustomValues = {
  dockSource: DockSource;
  dockDrop: DockDrop;
  target: Target;
  messageTarget: MessageTarget;
  paneDestination: PaneDestination;
  tabDestination: TabDestination;
  visibility: Partial<ByProvider<boolean>>;
};
type Value<T extends string> = T extends `?${infer Inner}`
  ? Value<Inner> | null
  : T extends `[]${infer Inner}`
    ? Value<Inner>[]
    : T extends "string"
      ? string
      : T extends "bool"
        ? boolean
        : T extends "u64" | "i64"
          ? bigint
          : T extends `u${number}` | `i${number}`
            ? number
            : T extends "json"
              ? unknown
              : T extends "theme"
                ? Theme | null
                : T extends keyof CustomValues
                  ? CustomValues[T]
                  : T extends keyof typeof structures
                    ? Normalized<(typeof structures)[T]>
                    : Alternatives<T>;
type FieldValue<F extends Field> = Value<F extends string ? F : F[0]>;
type Normalized<S extends Fields> = { -readonly [K in keyof S]: FieldValue<S[K]> };
type InputValue<T extends string> = T extends `?${infer Inner}`
  ? InputValue<Inner> | null
  : T extends `[]${infer Inner}`
    ? InputValue<Inner>[]
    : T extends "u64" | "i64"
      ? number | bigint
      : T extends "theme"
        ? Partial<Pick<Theme, "foreground" | "background" | "palette">> | null
        : T extends "paneDestination"
          ? { new_tab: string } | { beside: Input<typeof structures.beside> }
          : T extends "visibility"
            ? Partial<ByProvider<boolean>>
            : T extends keyof typeof structures
              ? Input<(typeof structures)[T]>
              : Value<T>;
type InputField<F extends Field> = InputValue<F extends string ? F : F[0]>;
type Input<S extends Fields> = {
  -readonly [K in keyof S as S[K] extends string ? K : never]: InputField<S[K]>;
} & {
  -readonly [K in keyof S as S[K] extends string ? never : K]?: InputField<S[K]>;
};
export type Requests = {
  [K in Op]: K extends "session.command"
    ? { command: Command }
    : K extends keyof typeof requests
      ? Normalized<(typeof requests)[K]>
      : Record<string, never>;
};
export type RequestInputs = {
  [K in Op]: K extends "session.command"
    ? { command: CommandInput }
    : K extends keyof typeof requests
      ? Input<(typeof requests)[K]>
      : Record<string, never>;
};
export type Request<K extends Op> = Requests[K];
export type RequestInput<K extends Op> = RequestInputs[K];
export type DecodedRequest = { [K in Op]: { op: K; payload: Requests[K] } }[Op];
export function decoded(op: Op, value: unknown): DecodedRequest {
  return { op, payload: decode(op, value) } as DecodedRequest;
}
export const stamp_bucket = 5_000_000;
type Field = string | readonly [string, unknown];
type Fields = Record<string, Field>;
function target(value: unknown) {
  const t = json.object(value),
    keys = Object.keys(t);
  if (keys.length !== 1) throw Error("UnexpectedToken");
  if (!["pane", "headless"].includes(keys[0])) throw Error("UnknownField");
  return { [keys[0]]: validate(t[keys[0]], "u32") };
}
function messageTarget(value: unknown): MessageTarget {
  const t = json.object(value),
    keys = Object.keys(t);
  if (keys.length !== 1) throw Error("UnexpectedToken");
  switch (keys[0]) {
    case "pane":
    case "headless":
      return { [keys[0]]: validate(t[keys[0]], "u32") } as Target;
    case "conversation":
      return {
        conversation: struct(t.conversation, structures.conversation, true) as { provider: Provider; session: string },
      };
    default:
      throw Error("UnknownField");
  }
}
function destination(value: unknown, pane: boolean) {
  const source = json.object(value),
    tags = Object.keys(source);
  if (tags.length !== 1) throw Error("UnexpectedToken");
  const tag = tags[0];
  switch (tag) {
    case "new_tab":
      if (pane) return { new_tab: validate(source[tag], "string") };
      break;
    case "beside":
      if (pane) return { beside: struct(source[tag], structures.beside, true) };
      break;
    case "workspace":
    case "before":
    case "after":
      if (!pane) return { [tag]: validate(source[tag], "u32") };
      break;
  }
  throw Error("UnknownField");
}
function validate(value: any, type: string, strict = false): any {
  if (type[0] === "?") {
    if (value === null) return null;
    return validate(value, type.slice(1), strict);
  }
  if (type.startsWith("[]")) {
    if (!Array.isArray(value)) throw Error("UnexpectedToken");
    return value.map(v => validate(v, type.slice(2), strict));
  }
  if (type === "json") return value;
  if (type === "dockSource") {
    const source = json.object(value),
      keys = Object.keys(source);
    if (keys.length !== 1 || (keys[0] !== "tab" && keys[0] !== "pane")) throw Error("InvalidDestination");
    return { [keys[0]]: validate(source[keys[0]], "u32") };
  }
  if (type === "dockDrop") {
    const source = json.object(value);
    switch (source.kind) {
      case "beside":
        return struct(source, { kind: "beside", pane: "u32", direction: "left|right|up|down", whole: "bool" }, true);
      case "swap":
        return struct(source, { kind: "swap", pane: "u32" }, true);
      case "tab":
        return struct(source, { kind: "tab", index: "u32" }, true);
      default:
        throw Error("InvalidDestination");
    }
  }
  if (type === "target") return target(value);
  if (type === "messageTarget") return messageTarget(value);
  if (type === "paneDestination" || type === "tabDestination") return destination(value, type === "paneDestination");
  if (type === "visibility") {
    // Only the providers named: a client may know more or fewer than this daemon.
    const source = json.object(value),
      out: Partial<ByProvider<boolean>> = {};
    for (const p of Provider.all) if (Object.hasOwn(source, p)) out[p] = validate(source[p], "bool");
    return out;
  }
  if (type === "theme") {
    try {
      return Object.assign(
        new Theme(),
        struct(
          value,
          { foreground: ["?rgb", null], background: ["?rgb", null], palette: ["[]?rgb", Array(16).fill(null)] },
          false,
        ),
      );
    } catch {
      return null;
    }
  }
  if (type === "string" || type === "bool") {
    if (typeof value !== (type === "string" ? "string" : "boolean")) throw Error("UnexpectedToken");
    return value;
  }
  if (/^[ui](8|16|32|64)$/.test(type)) {
    if (typeof value !== "bigint") {
      if (typeof value !== "number" || !Number.isInteger(value)) throw Error("UnexpectedToken");
      if (!Number.isSafeInteger(value)) throw Error("Overflow");
    }
    const n = BigInt(value),
      bits = BigInt(type.slice(1)),
      signed = type[0] === "i",
      min = signed ? -(1n << (bits - 1n)) : 0n,
      max = signed ? (1n << (bits - 1n)) - 1n : (1n << bits) - 1n;
    if (n < min || n > max) throw Error("Overflow");
    return bits < 64n ? Number(n) : n;
  }
  if (type.includes("|") || type === "provider" || type === "beside" || type === "swap" || type === "tab") {
    if (typeof value !== "string") throw Error("UnexpectedToken");
    const members = type.split("|").flatMap(m => (m === "provider" ? Provider.all : [m]));
    if (!members.includes(value)) throw Error("InvalidEnumTag");
    return value;
  }
  const nested = (structures as Record<string, Fields>)[type];
  if (nested) return struct(value, nested, strict);
  throw Error("InvalidProtocolSchema");
}
function struct(value: any, fields: Fields, strict: boolean) {
  const source = json.object(value),
    out: Record<string, any> = {};
  if (strict) for (const key of Object.keys(source)) if (!Object.hasOwn(fields, key)) throw Error("UnknownField");
  for (const [key, field] of Object.entries(fields)) {
    const [type, defaultValue] = typeof field === "string" ? [field, undefined] : field;
    if (!Object.hasOwn(source, key)) {
      if (typeof field === "string") throw Error("MissingField");
      out[key] = validate(structuredClone(defaultValue), type, strict);
      continue;
    }
    out[key] = validate(source[key], type, strict);
  }
  if (fields === structures.rgb) return out;
  if (Object.hasOwn(out, "palette") && out.palette.length !== 16) throw Error("UnexpectedToken");
  return out;
}
const structures = {
  semantics: {
    provider: ["?provider", null],
    suggested_name: ["string", ""],
    model: ["string", ""],
    model_name: ["string", ""],
    account: ["string", ""],
    mode: ["string", ""],
    yolo: ["bool", false],
    default_account: ["bool", false],
  },
  beside: { other: "u32", direction: ["left|right|up|down", "right"] },
  conversation: { provider: "provider", session: "string" },
  agentIdentity: { provider: "provider", session: "string", conversation: "u32", binding: "?u64" },
  rgb: { r: "u8", g: "u8", b: "u8" },
  stamp: { identity: "u64", revision: "u64", offset: "?u64" },
  cell: { width: "u16", height: "u16" },
  interest: {
    pane: "u32",
    cols: "u16",
    rows: "u16",
    offset: ["?u64", null],
    known: ["?stamp", null],
    cell: ["?cell", null],
  },
  image: { mime: "string", path: "string" },
  ref: {
    root: ["string", ""],
    head: ["string", ""],
    branch: ["string", ""],
    remote: ["string", ""],
    destination: ["string", ""],
  },
  importPane: {
    id: "string",
    name: "string",
    cwd: ["string", ""],
    pid: ["?i32", null],
    url: ["string", ""],
    x: ["u16", 0],
    y: ["u16", 0],
    w: ["u16", 80],
    h: ["u16", 24],
    resume_available: ["bool", false],
    history: ["string", ""],
    screen: ["string", ""],
    restart_command: ["string", ""],
  },
  importTab: { id: "string", name: "string", panes: "[]importPane", nodes: ["[]json", []] },
  importWorkspace: {
    id: "string",
    name: "string",
    cwd: ["string", ""],
    socket: ["string", ""],
    session: ["u64", 0],
    activity: ["i64", 0],
    handoff: ["bool", false],
    recovery: ["full|layout|partial|workspace", "full"],
    recovery_note: ["string", ""],
    tabs: "[]importTab",
  },
} as const satisfies Record<string, Fields>;
const launch = { workspace: "u32", cwd: ["string", ""] } as const satisfies Fields;
const stream = {
  sequence: "u32",
  incremental: ["bool", false],
  interests: "[]interest",
  session_hash: ["?u64", null],
  focus: ["?u32", null],
  watched: ["bool", true],
  workspace: ["u32", 0],
  ack: ["u64", 0],
  active: ["bool", false],
  resource_detail: ["?u32", null],
  worktree_detail: ["?u32", null],
  resources: ["bool", true],
  resources_hash: ["?u64", null],
  /** The viewer opens links in a browser, for the `open-url` action. */
  links: ["bool", false],
  /** How often a stream with nothing new still sends a frame, to show it's
   * alive. A viewer slow to call a link stalled, as over SSH, asks for fewer. */
  heartbeat_ms: ["u32", 250],
} as const satisfies Fields;
const requests = {
  hello: { accept_encoding: ["[]string", []] },
  /** `output: false` leaves out pushes for terminal output alone, as a status display wants. */
  "session.subscribe": { output: ["bool", true] },
  "account.signin.open": {
    id: "string",
    provider: "provider",
    account: "string",
    add: "bool",
    cwd: "string",
    cols: "u32",
    rows: "u32",
  },
  "account.signin.sync": {
    id: "string",
    cols: "u32",
    rows: "u32",
    revision: ["u32", 0],
    input_seq: ["u32", 0],
    input: ["string", ""],
    raw: ["bool", false],
    x: ["i32", -1],
    y: ["i32", -1],
  },
  "account.signin.close": { id: "string" },
  "account.refresh": { input: ["?string", null], readonly: ["?string", null] },
  "account.unlock": {},
  "account.restore": { provider: "provider", account: "string" },
  "account.remove": { provider: "provider", account: "string" },
  "launcher.catalog": { workspace: ["u32", 0], cwd: ["string", ""], preview: ["bool", true] },
  "launcher.models": { row: "string", workspace: ["u32", 0], cwd: ["string", ""] },
  "link.resume": { link: "string" },
  "session.locate": { pane: "u32" },
  "session.snapshot": { resources: ["?bool", null], worktree_detail: ["?u32", null] },
  "viewer.watch": { viewer: "u32" },
  "agent.subscribe": launch,
  "agent.preview": launch,
  "agent.preview.cached": launch,
  "agent.track_usage": launch,
  "agent.discover": { provider: ["?provider", null], cwd: ["string", ""] },
  /** `pid` is the viewer's process, whose terminal window a desktop can raise. */
  "viewer.open": { cwd: ["string", ""], onboarding: ["bool", false], theme: ["theme", null], pid: ["u32", 0] },
  "viewer.sync": {
    interests: "[]interest",
    surfaces: ["bool", true],
    session_hash: ["?u64", null],
    focus: ["?u32", null],
    watched: ["bool", true],
    workspace: ["u32", 0],
    ack: ["u64", 0],
    active: ["bool", false],
    resource_detail: ["?u32", null],
    worktree_detail: ["?u32", null],
    resources: ["bool", true],
    resources_hash: ["?u64", null],
    links: ["bool", false],
  },
  "viewer.surfaces": {},
  "viewer.stream": stream,
  "viewer.stream.configure": stream,
  "viewer.data": { link: "string" },
  "viewer.receipt": { sequence: "u32", frame: "u64", active: ["bool", false] },
  "viewer.search": { pane: "u32", needle: "string", skip: ["u64", 0] },
  "viewer.pick": {
    pane: "u32",
    offset: "u64",
    unit: "word|line",
    x: "u16",
    y: "u16",
    to_x: ["?u16", null],
    to_y: ["?u16", null],
  },
  "viewer.image": { pane: "u32", image: "string", offset: "u32" },
  "pane.paste": { pane: "u32", text: ["?string", null], image: ["?image", null] },
  "pane.idle": { workspace: ["u32", 0], cwd: ["string", ""], first: ["bool", false] },
  "pane.agent": { pane: "u32", provider: ["?provider", null], owner: "i32" },
  // `corgi __view` names the file its pane's viewers show in its place, or
  // with no path takes the pane back; see file_pane.ts.
  "pane.view": {
    pane: "u32",
    path: ["?string", null],
    line: ["?u32", null],
    end_line: ["?u32", null],
    column: ["?u32", null],
    switchable: ["bool", false],
  },
  "pane.acknowledge": {
    pane: "u32",
    session: ["string", ""],
    through: ["u64", 0],
    binding: ["?u64", null],
    conversation: ["?u32", null],
    attention_at: ["?i64", null],
  },
  "pane.mark_unread": {
    pane: "u32",
    session: ["string", ""],
    binding: ["?u64", null],
    conversation: ["?u32", null],
  },
  "conversation.acknowledge": { conversation: "u32", through: "u64", attention_at: ["?i64", null] },
  /** `corgi grep`'s options; null takes its default. `workspace` is a workspace
   * ID, an absolute path or '*'; `max_age` is in seconds, 0 for any age. A new
   * search with this connection's `key` ends its last; `stream` sends matches
   * as `{more: true}` messages before the reply. */
  "conversation.grep": {
    patterns: "[]string",
    workspace: "string",
    case: ["sensitive|insensitive|smart", "sensitive"],
    fixed: ["bool", false],
    word: ["bool", false],
    line: ["bool", false],
    max_age: ["?u32", null],
    session: ["string", ""],
    provider: ["?provider", null],
    limit: ["?u32", null],
    max_count: ["?u32", null],
    context: ["?u32", null],
    before: ["?u32", null],
    after: ["?u32", null],
    tools: ["bool", false],
    only_matching: ["bool", false],
    list: ["bool", false],
    count: ["bool", false],
    max_line: ["?u32", null],
    key: ["string", ""],
    stream: ["bool", false],
  },
  /** Ends this connection's search under `key`, whether or not one runs. */
  "conversation.grep.cancel": { key: "string" },
  "pane.surface": { pane: "u32" },
  "server.reload": { executable: ["string", ""] },
  "inference.configure": {
    choice: ["?auto|provider|off", null],
    model: ["?string", null],
    account: ["?string", null],
    activity: ["?bool", null],
    worktrees: ["?bool", null],
  },
  "shell.configure": { shell: "string" },
  "smart_links.configure": { enabled: "bool" },
  "retry.configure": { enabled: "bool" },
  "retry.cancel": { pane: "u32" },
  "git.push": { workspace: "u32", ref: "ref" },
  "worktree.remove": { workspace: "u32", path: "string", locked: ["?string", null] },
  "worktree.stop": { workspace: "u32" },
  "workspace.archive.preview": { target: "u32", remote: ["bool", false] },
  "process.signal": { workspace: "u32", pid: "u32", start: "u64", signal: "term|kill" },
  "worktree.brief": { workspace: "u32" },
  "worktree.add": { workspace: "u32", path: "string", branch: "string", base: "string" },
  "git.branches": { workspace: "u32" },
  // The review panel's reads; review/service.ts decodes the JSON fields.
  "review.read": {
    cwd: "string",
    scope: "all|uncommitted|commits",
    pick: ["?string", null],
    reference: ["?json", null],
    known: ["string", ""],
  },
  "review.diffs": { root: "string", source: "json", files: "json" },
  "review.summary": { cwd: "string" },
  "review.recognize": { cwd: "string", hashes: "[]string" },
  // The file peek's and a link's picture's reads on another computer; see
  // file_access.ts. `id` is the file's as `file.stat` found it: a path that
  // names another refuses.
  "file.stat": { path: "string", cwd: ["string", ""] },
  "file.read": { path: "string", id: "string", at: "u64", length: "u32" },
  "file.count": { path: "string", id: "string", from: "u64", to: "u64" },
  // Starts the job that finds a line, scanning `budget` bytes at most
  // before it answers that the line is far; see jobs.ts for `wait`.
  "file.scan": { path: "string", id: "string", line: "u64", budget: "u64", wait: ["u32", 0] },
  "file.thumbnail": { path: "string", width: "u32", height: "u32", pixels: "u32" },
  // A job's news, waiting up to `wait` ms for some, and its end; see jobs.ts.
  "job.poll": { job: "u32", wait: ["u32", 0] },
  "job.cancel": { job: "u32" },
  "folder.list": { path: "string" },
  "folder.find": { path: "string" },
  "folder.open": { path: "string" },
  "onboarding.status": { operation: "u64" },
  "onboarding.handoff": { operation: "u64", viewer_pgid: "i32", socket: ["string", ""] },
  "onboarding.copy": {
    operation: "u64",
    source: "tmux|herdr|cmux",
    workspaces: "[]importWorkspace",
    herdr_session: ["?json", null],
    selected: ["[]string", []],
  },
  "agent.command.preview": { workspace: "u32", cwd: ["string", ""], request: "u64", command: ["string", ""] },
  "agent.history": { follow: ["bool", false] },
  action: { name: ["string", ""], value: ["string", ""], viewer: ["?u32", null], pane: ["?u32", null] },
  focus: { pane: "u32", viewer: ["?u32", null] },
  "workspace.switch": { workspace: "u32", viewer: ["?u32", null] },
  "headless.start": {
    provider: "provider",
    prompt: "string",
    cwd: ["string", ""],
    workspace: ["?u32", null],
    // An account folder Corgi knows, "" for the default; an effort `effort.parse` takes, "" for none.
    account: ["string", ""],
    model: ["string", ""],
    effort: ["string", ""],
    instructions: ["string", ""],
    persist: ["bool", true],
    corgi: ["bool", false],
    // Images the first prompt carries: [{ path, mime }].
    images: ["?json", null],
  },
  "headless.stop": { provider: "provider", session: "string" },
  "headless.send": { provider: "provider", session: "string", input: "json" },
  // A reader in a pane passes its pane, which claims the session: closing the pane stops it.
  "headless.events": { provider: "provider", session: "string", after: ["u64", 0], pane: ["?u32", null] },
  // Part of a prompt card's conversation, written on this computer once the
  // last part comes, for a `corgi __chat` pane here to go on with; see handoff_upload.ts.
  "headless.handoff": { upload: "string", part: "string", last: "bool" },
  "headless.search": { id: "u32", search: "json" },
  "headless.memory": {
    id: "u32",
    file: "string",
    line: "string",
    was_file: ["string", ""],
    was_line: ["string", ""],
  },
  theme: { theme: ["theme", null] },
  "viewer.terminal": { terminal: "json" },
  "log.list": {
    activity_and_warnings: ["bool", false],
    before: ["?u64", null],
    limit: ["u32", 100],
    query: ["string", ""],
    offset: ["i32", 0],
  },
  startup: {
    id: "string",
    pane: "u32",
    provider: "provider",
    phase: "discovering|service|session|installing|agent",
    detail: ["string", ""],
    started_at: "i64",
  },
  "startup.kill": { id: "string" },
  hook: {
    provider: "provider",
    event: "json",
    pane: ["u32", 0],
    seq: ["?i64", null],
    background: ["bool", false],
    pid: ["i32", 0],
  },
  "test.advance": { ms: "i64" },
} as const satisfies Partial<Record<Op, Fields>>;
/** JSON replies contain values and serialized fields, never class methods. */
export type Wire<T> = unknown extends T ? T : T extends { toJSON(): infer Value } ? WireFields<Value> : WireFields<T>;
type WireFields<T> = unknown extends T
  ? T
  : T extends bigint
    ? number | bigint
    : T extends readonly unknown[]
      ? { [K in keyof T]: Wire<T[K]> }
      : T extends object
        ? { [K in keyof T as T[K] extends (...args: never[]) => unknown ? never : K]: Wire<T[K]> }
        : T;

/** What `corgi grep --json` prints, a line at a time. */
export type GrepLine = import("./conversation_grep_output").Line;
/** Matches a streamed `conversation.grep` sends before its reply. */
export type GrepMore = { more: true; matches: GrepLine[] };
export type GrepSummary = {
  /** Conversations in scope. */
  candidates: number;
  /** Conversations sent. */
  returned: number;
  /** The byte budget ran out before every match was sent. */
  truncated: boolean;
  /** `limit` conversations matched, so more may. */
  limit_reached: boolean;
  /** Conversations that may hold more than `max_count` matches. */
  capped_sessions: number;
  warnings: string[];
};
// RPC success payloads; opaque provider messages remain unknown.
type SessionSnapshot = ReturnType<typeof import("./session").snapshot>;
type ViewerSnapshot = ReturnType<typeof import("./session").viewerSnapshot>;
type Ok = { ok: true };
type ViewerInfo = { id: number; pid: number; active: number; workspace: number; pane: number | null; watched: boolean };
export interface ReplyPayloads {
  hello: {
    type: "hello";
    protocol: number;
    capabilities: Op[];
    server_pid: number;
    build_id: string;
    executable: string;
    release_version: string;
    release_commit?: string;
    source_hash?: string;
    update_abi: string;
    handoff?: number;
    transports?: { http: number; websocket: string };
    viewer_protocol?: number;
    instance?: string;
    content_encoding?: Encoding;
    /** The computer whose viewer moved this machine to this build. */
    moved_by?: string;
  };
  ping: Ok & { pid: number };
  /** From the daemon that took over, once it listens. */
  "server.reload": Ok & { server_pid: number; panes: number };
  "link.open": Ok & { link: string };
  /** `viewer` when the link was a viewer's, which is now this connection's. */
  "link.resume": Ok & { link: string; viewer: boolean };
  startup: Ok & { cancelled: boolean };
  "startup.kill": Ok;
  "session.command": Ok & { result: Result };
  "session.locate": Ok & { result: Result };
  "workspace.archive.preview": Ok & { preview: import("./workspace_archive").Preview };
  "launcher.catalog": Ok & { agents: import("./launcher_config").Agent[]; data: import("./launcher_data").Data };
  "account.signin.open": Ok;
  "account.signin.sync": Ok & { state: import("./signin_service").Snapshot | null };
  "account.signin.close": Ok;
  "account.refresh": Ok & { written?: { path: string; contents: string } };
  "account.unlock": Ok;
  "account.restore": Ok & { account: import("./accounts").Known };
  "account.remove": Ok & { deleted: boolean };
  "launcher.models": Ok & { models: import("./agent_models").Choice[] };
  "session.list": Ok & { result: SessionSnapshot; viewers: ViewerInfo[] };
  "session.snapshot": SessionSnapshot;
  "session.subscribe": SessionSnapshot;
  "viewer.open": Ok & Opened;
  "viewer.sync": View<ViewerSnapshot, import("./trackers/resources").Snapshot>;
  "viewer.surfaces": Ok & { surfaces: SurfaceView[] };
  "viewer.receipt": Ok & { stream: boolean };
  "viewer.data": Ok & { viewer: number };
  "viewer.stream.configure": Ok & { viewer_protocol: number };
  "viewer.stream": {
    type: "viewer.stream";
    viewer_protocol: number;
    sequence: number;
    frame?: bigint;
    view: View<ViewerSnapshot, import("./trackers/resources").Snapshot>;
  };
  "viewer.search": Ok & {
    offset: bigint | null;
    match?: { x: number; y: number; end_x: number; end_y: number } | null;
  };
  "viewer.pick": Ok & {
    match: { x: number; y: number; end_x: number; end_y: number } | null;
    /** The range's visible text, newlines removed. */
    shown: string;
    copy: string;
  };
  "viewer.list": Ok & { viewers: ViewerInfo[] };
  "viewer.image": Ok & { data: string | null };
  "pane.agent": Ok;
  "pane.view": Ok;
  "pane.paste": Ok & { pasted: boolean };
  "pane.idle": Ok & { panes: { pane: number; tab: number; workspace: number; cwd: string }[] };
  "pane.surface": {
    type: "surface";
    protocol: number;
    server_pid: number;
    revision: bigint;
    surface: SurfaceView["surface"];
  };
  "conversation.list": Ok & { conversations: SessionSnapshot["conversations"] };
  /** With `stream`, `matches` holds only what no `GrepMore` carried. */
  "conversation.grep": Ok & { matches: GrepLine[]; summary: GrepSummary };
  "conversation.grep.cancel": Ok;
  "recovery.save": Ok & { path: string };
  "inference.configure": Ok & { saved: boolean; inference: import("./corgi_setup").Status };
  "shell.configure": Ok & { shell: import("./launch/command").ShellStatus };
  "smart_links.configure": Ok & { smart_links: boolean };
  "retry.configure": Ok & { auto_retry: boolean };
  "retry.cancel": Ok;
  "worktree.remove": Ok & { removal: number };
  "git.branches": Ok & { branches: Awaited<ReturnType<typeof import("./worktree_add").branches>> };
  "review.read": Ok & import("./review/service").Read;
  "review.diffs": Ok & import("./review/service").Diffs;
  "review.summary": Ok & import("./review/service").Summary;
  "review.recognize": Ok & { found: [string, string][] };
  "file.stat": Ok & import("./file_access").Found;
  "file.read": Ok & { data: string };
  "file.count": Ok & { lines: number };
  "file.scan": Ok & { job: number } & import("./jobs").Poll;
  // Its PNGs in base64.
  "file.thumbnail": Ok &
    Omit<import("./picture").Picture, "png" | "frames"> & {
      png: string;
      frames: (Omit<import("./picture").Frame, "png"> & { png: string })[];
    };
  "job.poll": Ok & import("./jobs").Poll;
  "job.cancel": Ok;
  /** The folders in `path`, null when it can't be read, and the daemon's home folder. */
  "folder.list": Ok & { folders: string[] | null; home: string };
  "folder.find": Ok & { deepest: import("./folders").Deepest | null };
  "folder.open": Ok & { opened: import("./folders").Opened };
  "onboarding.status": Ok & {
    progress: import("./import/onboarding").Progress | ReturnType<import("./import/herdr").Manager["status"]>;
  };
  "agent.command.preview": Ok & { resolution: import("./launch/command").Resolution };
  "agent.preview": Ok & { preview: import("./launch/preview").Preview };
  "agent.preview.cached": Ok & { preview: import("./launch/preview").Preview };
  "agent.track_usage": Ok & { preview: import("./launch/preview").Preview };
  "agent.discover": Ok;
  "agent.subscribe": { type: "agent.preview"; cwd: string; preview: import("./launch/preview").Preview };
  /** Without history when following; updates arrive as `agent.history` events. */
  "agent.history": Ok & { history?: import("./launch/history").History };
  action: Ok & { viewer: number; queued: true };
  "log.list": Ok & import("./event_log").Page & { path?: string };
  bugreport: Ok & {
    pid: number;
    uptime_ms: number;
    /** Each viewer's terminal as it reported it, most recently used first. */
    viewers: { id: number; terminal: unknown }[];
    /** How long ago each conversation's last hook came, in ms, by its id. */
    hooks: Record<string, number>;
  };
  focus: Ok & { viewer: number; queued: true };
  "workspace.switch": Ok & { viewer: number; queued: true };
  "headless.start": Ok & { session: string; provider: Provider };
  "headless.list": Ok & { sessions: unknown[] };
  // Where the handoff was written, once its last part came; "" before.
  "headless.handoff": Ok & { path: string };
  "headless.events": Ok & {
    events: unknown[];
    transcript: string;
    pending_requests: unknown;
    next_seq: bigint;
    first_seq: bigint;
  };
}
// RPC returns raw JSON: small integer tokens are numbers until a consumer
// normalizes its model. WireReply never claims to contain bigint-only fields.
export type WireReply<K extends Op> = K extends keyof ReplyPayloads ? Wire<ReplyPayloads[K]> : Ok;
export type Reply<K extends Op> = WireReply<K>;
export type PickUnit = Request<"viewer.pick">["unit"];
/** What `viewer.pick` finds at a cell, as the native terminal and the viewer see it. */
export type PickResult = Omit<Reply<"viewer.pick">, "ok">;
/** Unsolicited updates share a connection with correlated replies. */
export type Event =
  | Reply<"viewer.stream">
  | { type: "viewer.frame"; sequence: number; frame?: Wire<bigint>; view: Reply<"viewer.sync"> }
  | { type: "viewer.controls"; controls: Wire<Control[]> }
  | { type: "viewer.wake" }
  /** The installation the daemon runs from was deleted, as `omarchy plugin remove` does; it's stopping. */
  | { type: "uninstalled" }
  | Wire<SessionSnapshot>
  | Reply<"agent.subscribe">
  | { type: "agent.history"; update: Wire<import("./launch/history").Update> };
/** What arrives without a request id; anything else untagged fails the connection. */
export const event_types = [
  "viewer.stream",
  "viewer.frame",
  "viewer.controls",
  "viewer.wake",
  "uninstalled",
  "session",
  "agent.preview",
  "agent.history",
] as const;
// Fails to compile while an `Event` type is missing from the list.
true satisfies Exclude<Event["type"], (typeof event_types)[number]> extends never ? true : false;
export function event(message: { type?: unknown }): Event | null {
  return (event_types as readonly unknown[]).includes(message.type) ? (message as Event) : null;
}
/** Events that are never a reply, so a connection without request ids can
 * tell them from the answer it waits for. */
export function pushed(type: unknown): boolean {
  switch (type) {
    case "viewer.frame":
    case "viewer.controls":
    case "viewer.wake":
    case "uninstalled":
    case "agent.history":
      return true;
    default:
      return false;
  }
}
/** What a `ReloadBusy` reload waits out. */
export type Busy =
  | { op: "account.signin" | "account.remove" }
  | { op: "worktree.add"; path: string }
  | { op: "headless.start"; provider: Provider };
export type ErrorReply = { err: string; viewer_protocol?: number; busy?: Busy };
/** The `busy` of an error reply, or null when it names nothing this client knows. */
export function busy(reply: unknown): Busy | null {
  const value = reply && typeof reply === "object" ? (reply as { busy?: unknown }).busy : null;
  if (!value || typeof value !== "object") return null;
  const { op, path, provider } = value as Record<string, unknown>;
  switch (op) {
    case "account.signin":
    case "account.remove":
      return { op };
    case "worktree.add":
      return typeof path === "string" ? { op, path } : null;
    case "headless.start": {
      const id = typeof provider === "string" ? Provider.parse(provider) : null;
      return id ? { op, provider: id } : null;
    }
  }
  return null;
}
export type Response<K extends Op> = Reply<K> | ErrorReply;
export type Arguments<K extends Op> =
  {} extends RequestInput<K> ? [fields?: RequestInput<K>] : [fields: RequestInput<K>];
