import { isAbsolute } from "node:path";
import type { Wait as StartupWait } from "./startup";
import * as json from "./json";
import * as clock from "./clock";
import * as telemetry from "./telemetry";
import * as os from "./os";
import { Model, Tab } from "./layout";
import type { Axis } from "./layout";
import { Store, Workspace } from "./workspace";
import { Provider, byProvider, Text, validRef, adapter } from "./providers";
import { Agent } from "./agents";
import {
  Entry,
  anchorExecutable,
  capacity as command_capacity,
  commandLine,
  identify,
  max_length,
} from "./launch/command";
import * as accounts from "./accounts";
import * as agentOptions from "./agent_options";
import { Terminal } from "./pane/terminal";
import { Attachment, Registry, type Actor, type ActorId } from "./conversations";
import { Tracker, locate, process_buffer, type Foreground } from "./detection";
import type { Brand } from "./process_name";
import * as processName from "./process_name";
import * as archiveInventory from "./archive_inventory";
import * as accountLock from "./account_lock";
import * as integration from "./integration";
import * as resumeAs from "./resume_as";
import { ResumeHint } from "./resume_hint";
import { byteLength } from "./text";
import { waitpid, tcgetpgrp } from "./native_bridge";
import * as keys from "./keys";
import * as trackers from "./trackers";
import { Model as AgentModel } from "./providers/model";
import { Status as InferenceStatus } from "./inference/setup";
import { View as UsageView } from "./usage/live";
import { equal, index, key as agentKey, live as liveAgents, section, type Section, type Target } from "./agent_order";
import type { Session } from "./headless";
import { Briefs } from "./worktree_briefs";
import * as worktreeAgents from "./worktree_agents";
import { getLogger } from "./log";
import { WantedEffort } from "./agent_effort";
import * as effort from "./providers/effort";
import type { PreparedFork } from "./providers/adapter";
import type { HeldStop, Retry } from "./agent_retry";
const log = getLogger("runtime");
export type Create = {
  workspace: number;
  split?: { pane: number; axis: Axis; before?: boolean } | null;
  cwd: string;
  command?: string | null;
  interactive_command?: boolean;
  /** Variables its command runs with besides Corgi's own. */
  env?: [string, string][];
  title?: string;
  /** Dormant from the start: nothing runs until `Runtime.wake`. */
  asleep?: boolean;
  /** An effort its agent's command leaves to the provider's own channel. */
  effort?: effort.Effort | null;
  cols: number;
  rows: number;
  theme: any;
  socket: string;
  executable: string;
};
export type CommandWait = { done: Promise<string | null>; cancel: () => void };
export const closed_per_workspace = 8;
export class WantedName {
  static wait_ms = 20000;
  constructor(
    public pane: number,
    public name: string,
    public deadline: number,
    public session?: string,
  ) {}
}
export class TypedRename {
  static wait_ms = 2000;
  constructor(
    public pane: number,
    public name: string,
    public deadline: number,
    public session?: string,
  ) {}
}
/** A screen's non-blank rows: how many, and the last one. */
function rowsFilled(text: string) {
  let count = 0,
    last = -1;
  text.split("\n").forEach((row, i) => {
    if (!row.trim()) return;
    count++;
    last = i;
  });
  return { count, last };
}
/** Whether an agent has drawn about as much as its old screen held: most of
 * its rows, reaching about as far down. A resumed agent redraws its
 * conversation, not the same screen, and its startup screen is far emptier. */
export function filledLike(screen: string, old: string) {
  const now = rowsFilled(screen),
    before = rowsFilled(old);
  return now.count >= before.count * 0.75 && now.last >= before.last - 3;
}
export class Ghost {
  static quiet_ms = 300;
  static longest_ms = 2000;
  /** How long an agent may draw without looking loaded before it shows anyway. */
  static give_up_ms = 10000;
  old_screen = true;
  drawn_at: number | null = null;
  changed_at = 0;
  /** Whether the agent's screen holds about what the old screen did. */
  filled = false;
  /** The pane's title before its agent ran, for a provider that titles its
   * terminal only once its conversation has loaded. */
  untitled: string | null = null;
  /** Since when the agent has looked loaded. */
  loaded_at: number | null = null;
  fork: string | null = null;
  constructor(
    public terminal: Terminal,
    public revision: bigint,
    public text: string | null,
  ) {}
  due() {
    if (this.drawn_at === null) return null;
    if (this.loaded_at === null) return this.drawn_at + Ghost.give_up_ms;
    return Math.min(this.changed_at + Ghost.quiet_ms, this.loaded_at + Ghost.longest_ms);
  }
}
export class Launch {
  constructor(
    public agent?: {
      provider: Provider;
      yolo?: boolean;
      model?: string;
      /** The effort its launcher set, which `args` carry. Only this one, and
       * none someone wrote into its options, may move off the command. */
      effort?: effort.Effort;
      /** Options and variables kept from a command someone typed to start it. */
      args?: string[];
      env?: [string, string][];
      /** Read off an agent someone started in its pane's shell, which the
       * next one started there replaces. */
      observed?: boolean;
    },
    public command?: string,
  ) {}
  static from(value: any) {
    if (value instanceof Launch) return value;
    const { effort: saved, ...agent } = value.agent ?? {},
      chosen = effort.parse(saved);
    return new Launch(value.agent ? { ...agent, ...(chosen ? { effort: chosen } : {}) } : undefined, value.command);
  }
  /** Starts `provider` in `account`. */
  static in(provider: Provider, account: string, yolo = false, options = accounts.launchOptions(provider, account)) {
    const flags = agentOptions.args(options.flags),
      args = adapter(provider).launch.options(flags, options.model, options.effort),
      env = [
        ...options.env.filter(([key]) => key !== adapter(provider).accounts.env),
        ...accounts.env(provider, account),
      ];
    return new Launch({
      provider,
      yolo,
      ...(options.model ? { model: options.model } : {}),
      ...(options.effort ? { effort: options.effort } : {}),
      ...(args.length ? { args } : {}),
      ...(env.length ? { env } : {}),
    });
  }
  toJSON() {
    return this.agent ? { agent: this.agent } : { command: this.command };
  }
  private accounts?: Map<Provider, string>;
  private account_env: [string, string][] = [];
  private account_provider: Provider | null = null;
  withAccount(provider: Provider, account: string): Launch {
    if ((this.agent || this.account_provider === provider) && this.account(provider) === account) return this;
    const env = accounts.env(provider, account),
      chosen = new Launch(
        this.agent
          ? {
              ...this.agent,
              env: [...(this.agent.env ?? []).filter(([key]) => key !== adapter(provider).accounts.env), ...env],
            }
          : undefined,
        this.command,
      );
    chosen.accounts = new Map([[provider, account]]);
    chosen.account_env = env;
    chosen.account_provider = provider;
    return chosen;
  }
  /** Carries the original launcher into a new pane, including any options it needs after reopening. */
  withArgs(args: string[], cwd: string): Launch {
    return Object.assign(
      new Launch(),
      this,
      this.agent
        ? { agent: { ...this.agent, args: [...(this.agent.args ?? []), ...args], observed: false } }
        : { command: anchorExecutable(this.typed(args), cwd) },
    );
  }
  /** The account its `provider` agent runs in, as the variables it sets in
   * `cwd` pick it; "" for the default. */
  account(provider: Provider | null = this.agent?.provider ?? this.account_provider, cwd = "/"): string {
    if (!provider) return "";
    const known = (this.accounts ??= new Map());
    let found = known.get(provider);
    if (found === undefined) {
      const env = this.agent ? (this.agent.env ?? []) : this.command ? commandLine(this.command, cwd).env : [];
      known.set(provider, (found = accounts.of(provider, env, cwd)));
    }
    return found;
  }
  private wrapper(provider: Provider) {
    return accounts.inventoryAccount(provider, this.account(provider))?.command;
  }
  /** The command that starts it, followed by `then`, with the permission
   * checks and model `live` last saw. */
  typed(then: string[] | null = null, live: ResumeHint | null = null) {
    if (this.agent)
      return os.shellWords([
        ...(this.wrapper(this.agent.provider) ?? [this.agent.provider]),
        ...this.args(this.agent, then, live),
      ]);
    const start = this.command ?? "";
    return then?.length ? start + " " + os.shellWords(then) : start;
  }
  private args(agent: NonNullable<Launch["agent"]>, then: string[] | null, live: ResumeHint | null) {
    return [
      ...adapter(agent.provider).launch.start({
        permissions: live?.permissions ?? (agent.yolo ? "bypass" : "default"),
        model: live ? (live.model.len ? live.model.text() : null) : agent.model || null,
        args: agent.args ?? [],
      }),
      ...(then ?? []),
    ];
  }
  /** How the agent at `pid`, which someone started in a pane's shell, starts again. */
  static observed(provider: Provider, pid: number, cwd: string) {
    const info = pid > 0 ? os.processArgs(pid, process_buffer, { env: true }) : null,
      found = info?.complete ? locate(info.argv) : null,
      kept =
        info && found?.provider === provider
          ? adapter(provider).launch.keep?.({
              env: info.environ().flatMap(e => {
                const at = e.indexOf("=");
                return at > 0 ? [[e.slice(0, at), e.slice(at + 1)] as [string, string]] : [];
              }),
              args: info.argv.slice(found.at),
              flagged: false,
              cwd: os.processCwd(pid) ?? cwd,
            })
          : null;
    return new Launch({ provider, args: kept?.args ?? [], env: kept?.env ?? [], observed: true });
  }
  /** How a pane runs it, as `typed` would, or as `attached`. An effort its
   * provider sets over its own channel comes off the agent's command, for the
   * pane to set once the agent runs. */
  run(
    executable: string,
    then: string[] | null = null,
    live: ResumeHint | null = null,
    attached: string | null = null,
  ): Pick<Create, "command" | "interactive_command" | "env" | "effort"> {
    const { agent } = this;
    if (!agent) return { command: this.typed(then, live), interactive_command: true, env: this.account_env };
    const wrapper = this.wrapper(agent.provider),
      args = this.args(agent, then, live),
      found =
        agent.effort && attached === null ? adapter(agent.provider).launch.deferred?.(args, this.account()) : null,
      deferred = found?.effort === agent.effort ? found : null;
    return {
      command: `${os.shellQuote(executable)} ${wrapper ? "__account_agent " + os.shellQuote(JSON.stringify(wrapper)) : "agent"} ${attached ?? os.shellWords([agent.provider, ...(deferred?.args ?? args)])}`,
      interactive_command: false,
      env: agent.env ?? [],
      effort: deferred?.effort ?? null,
    };
  }
}
export class Pane {
  readonly holder = "pane";
  label = "";
  #attachment = new Attachment();
  get attachment(): Attachment {
    this.#attachment.owner ??= this;
    return this.#attachment;
  }
  set attachment(a: Attachment) {
    a.owner = this;
    this.#attachment = a;
  }
  detection = new Tracker();
  detected = { output: 0n, at: 0 };
  resume_hint = new ResumeHint();
  launch: Launch | null = null;
  /** The command that attaches to its agent where that already runs. */
  attached: string | null = null;
  ghost: Ghost | null = null;
  /** The composer is reserved until its native fork command finishes. */
  pending_fork = false;
  /** Recovered with nothing running: its old screen, faded, until `Runtime.wake`. */
  dormant = false;
  /** The file `corgi __view` asks this pane's viewers to show in its place,
   * while the connection that named it, `owner`, stays open; its process
   * names it again after a reload. */
  view: {
    path: string;
    line: number | null;
    end_line: number | null;
    column: number | null;
    switchable: boolean;
    owner: object;
  } | null = null;
  /** Archived commands wait at the prompt, including after cold recovery. */
  manual_resume = false;
  /** A program archiving found running, typed at the prompt when no agent
   * comes back. It lasts as long as `manual_resume`, apart from `launch`. */
  manual_command: string | null = null;
  /** A core resume command retained without its provider metadata. */
  recovery_command: string | null = null;
  /** The account the agent a saved command started reads from its own
   * environment, which can say what the command's text can't. */
  running_account: string | null = null;
  /** The program in front of its shell, "" at a prompt, and its brand. It
   * shows on a second look, so a quick command doesn't flash. */
  command = "";
  brand: Brand | null = null;
  /** The foreground group and program the last look saw. */
  private seen_front = "";
  private confirming = false;
  static quiet_detection_ms = 2000;
  constructor(
    public id: number,
    public terminal: Terminal,
    public cwd: string,
  ) {}
  agent(): Agent {
    return this.attachment.agent();
  }
  /** Releases detected identity without losing provisional completion receipts. */
  releaseDetection() {
    const observation = this.attachment.provisional.observation;
    this.attachment.detach();
    this.attachment.provisional.observation = observation;
    this.attachment.provisional.attention = observation.unread() ? "finished" : "none";
    this.detection = new Tracker();
  }
  /** The provider account its agent runs in, "" for the default. */
  account(): string {
    if (this.detection.claim) return "";
    const launch = this.resumeLaunch(),
      provider =
        this.agent().provider ?? launch?.agent?.provider ?? (launch?.command ? identify(launch.command) : null);
    if (launch?.command && this.running_account !== null && this.detection.pid > 0) return this.running_account;
    return launch?.account(provider, this.cwd) ?? "";
  }
  /** Follows its foreground group; true when `command` changed. */
  observeFront(front: Foreground | null) {
    const command = front?.program?.name ?? "",
      brand = (command && front?.program?.brand) || null,
      seen = front && command ? `${front.pgid} ${command}` : "";
    this.confirming = seen !== "" && seen !== this.seen_front;
    this.seen_front = seen;
    if (this.confirming || (command === this.command && brand === this.brand)) return false;
    this.command = command;
    this.brand = brand;
    return true;
  }
  detectionDue(now: number) {
    if (
      this.terminal.surface_revision !== this.detected.output ||
      now - this.detected.at >= Pane.quiet_detection_ms ||
      this.confirming
    )
      return true;
    const a = this.agent();
    if (
      this.detection.missing > 0 ||
      (a.last_seq === 0n && this.detection.candidate !== null && this.detection.candidate !== a.state)
    )
      return true;
    return ["working", "blocked", "initializing"].includes(a.state) || a.permission_review !== null;
  }
  displayed() {
    return this.ghost?.terminal ?? this.terminal;
  }
  watchGhost(now: number) {
    const g = this.ghost;
    if (!g) return false;
    if (g.revision !== this.terminal.surface_revision) {
      g.revision = this.terminal.surface_revision;
      const text = this.terminal.liveText();
      if (text !== g.text) {
        g.text = text;
        g.changed_at = now;
        g.drawn_at ??= now;
        const old = g.old_screen ? g.terminal.liveText() : null;
        if (text === old) {
          this.dropGhost();
          return true;
        }
        g.filled = old === null || filledLike(text, old);
      }
    }
    if (g.filled && (g.untitled === null || this.terminal.title !== g.untitled)) g.loaded_at ??= now;
    else g.loaded_at = null;
    const due = g.due();
    if (due === null || now < due) return false;
    this.dropGhost();
    return true;
  }
  dropGhost() {
    this.ghost?.terminal.destroy();
    this.ghost = null;
  }
  /** Typing into a restored agent shows it at once, so what's typed shows. */
  typed(data: string) {
    if (!this.ghost || keys.mouseReport(data)) return false;
    this.dropGhost();
    return true;
  }
  async resize(cols: number, rows: number) {
    await this.terminal.resize(cols, rows);
    if (this.ghost) {
      await this.ghost.terminal.resize(cols, rows);
      if (this.ghost.drawn_at === null) {
        this.ghost.revision = this.terminal.surface_revision;
        this.ghost.text = this.terminal.liveText();
      }
    }
  }
  /** The command a reopened agent runs while its old screen shows, or a
   * dormant one will run. */
  restoring() {
    if (!this.ghost && !this.dormant) return "";
    const launch = this.resumeLaunch(),
      args = this.resume_hint.args(launch?.account());
    return (
      this.ghost?.fork ??
      this.attached ??
      (args ? launch?.typed(args, this.resume_hint) : (this.manual_command ?? launch?.typed())) ??
      ""
    );
  }
  /** How its agent comes back: as it was launched, or as its provider starts. */
  resumeLaunch() {
    let launch =
      this.launch ?? (this.resume_hint.provider ? new Launch({ provider: this.resume_hint.provider }) : null);
    if (
      this.recovery_command !== null &&
      this.launch?.command === this.recovery_command &&
      this.resume_hint.args() !== null
    )
      launch = new Launch({
        provider: this.resume_hint.provider!,
        env: accounts.env(this.resume_hint.provider!, this.launch.account(this.resume_hint.provider, this.cwd)),
      });
    return launch && this.resume_hint.provider && this.resume_hint.account !== null
      ? launch.withAccount(this.resume_hint.provider, this.resume_hint.account)
      : launch;
  }
  /** Shows its saved screen, faded, with nothing running until `Runtime.wake`. */
  sleep() {
    const t = Terminal.create(this.terminal.cols, this.terminal.rows);
    t.feed((this.ghost?.terminal ?? this.terminal).fadedSnapshot());
    t.exited = true;
    this.terminal.destroy();
    this.terminal = t;
    this.dropGhost();
    this.dormant = true;
    const launch = this.resumeLaunch();
    this.attached = launch?.agent ? this.resume_hint.attach(launch.account()) : null;
  }
  failed() {
    return (
      this.terminal.exited && this.terminal.runs_command && this.launch !== null && this.terminal.exit_status !== 0
    );
  }
  keepFailed() {
    const t = this.terminal;
    if (t.pid < 0) return false;
    t.read();
    // A failed resume keeps its conversation for the next visit. Once the
    // agent has loaded, or if interrupted, leave the exited pane alone.
    const signal = t.exit_status & 127,
      code = (t.exit_status >>> 8) & 255,
      retry = this.ghost?.fork === null && this.resume_hint.args() !== null && !signal && code < 128;
    this.dropGhost();
    if (retry) this.dormant = true;
    else this.attachment.detach();
    t.feed(ending(t.exit_status));
    t.stop();
    return true;
  }
  /** A shell waiting at its prompt. Job-control shells (bash, zsh, fish and
   * the rest) give the terminal to each job they run and take it back after,
   * so the shell holds the foreground only while nothing runs in front. */
  idleShell() {
    const t = this.terminal;
    if (t.exited || t.runs_command || t.pid <= 0 || this.ghost) return false;
    return tcgetpgrp(t.fd) === t.pid;
  }
  refreshCwd() {
    const telemetry_started = telemetry.begin();
    try {
      if (this.terminal.exited) return;
      if (this.refreshCwdFrom(this.detection.pid)) return;
      if (this.refreshCwdFrom(tcgetpgrp(this.terminal.fd))) return;
      this.refreshCwdFrom(this.terminal.pid);
    } finally {
      telemetry.end("agent.cwd", telemetry_started);
    }
  }
  private refreshCwdFrom(pid: number): boolean {
    if (pid <= 0) return false;
    try {
      const cwd = os.processCwd(pid);
      if (typeof cwd === "string" && isAbsolute(cwd)) {
        this.cwd = cwd;
        return true;
      }
    } catch {}
    return false;
  }
}
export function ending(status: number) {
  return status & 127
    ? `\x1b[0m\r\n\x1b[2m# Ended by signal ${status & 127}\x1b[0m\r\n`
    : `\x1b[0m\r\n\x1b[2m# Exited with code ${(status >>> 8) & 255}\x1b[0m\r\n`;
}
export class ClosedAgent {
  label = "";
  launch: Launch | null = null;
  pane = 0;
  tab_index: number | null = null;
  constructor(
    public terminal: Terminal,
    public cwd: string,
    public tab: Tab,
    public workspace_id: number,
    public resume_hint: ResumeHint,
  ) {}
  destroy() {
    this.terminal.destroy();
  }
}
function clone(m: Model) {
  const next = Model.fromData(m.toJSON());
  next.next_id = m.next_id;
  return next;
}
export class Runtime {
  startup_waits: StartupWait[] = [];
  workspaces = new Store();
  panes: Pane[] = [];
  closed: ClosedAgent[] = [];
  stopped: number[] = [];
  sessions: Session[] = [];
  /** When the prompt's unread sessions were last checked, so a long gap reads as the machine sleeping. */
  sessions_retired_at = 0;
  renames: TypedRename[] = [];
  wanted_names: WantedName[] = [];
  wanted_efforts: WantedEffort[] = [];
  /** Whether Corgi starts a failed turn again when its condition may pass. */
  auto_retry = true;
  /** Conversations whose latest turn failed on a condition that may pass. */
  retries: Retry[] = [];
  /** Failed turns their transcripts ended, waiting on the observer. */
  held_stops: HeldStop[] = [];
  next_session = 1;
  last_agent: Provider = Provider.first;
  agent_yolo = byProvider(() => false);
  agent_hidden = byProvider(() => false);
  /** Native launcher rows the user explicitly added, independent of discovery. */
  launcher_added: string[] = [];
  /** The accounts whose rows have their own YOLO on, and those the picker hides. */
  account_yolo: string[] = [];
  account_hidden: string[] = [];
  agent_commands = Array.from({ length: command_capacity }, () => new Entry());
  conversations = new Registry();
  /** Live imports keep their bindings here until adoption or rollback. */
  pending_bindings = new Set<Attachment>();
  system_model = new AgentModel();
  staged_version = "";
  inference = new InferenceStatus();
  system_working = false;
  system_usage = new UsageView({ known: true });
  /** Viewers reload the launcher catalog even when only a launch's model or command changed. */
  account_inventory_revision = 0;
  revision = 1n;
  durable = 1n;
  shown = 1n;
  git_push = new trackers.git_push.Manager();
  git_status = new trackers.git_status.Tracker();
  worktree_tracker = new trackers.worktrees.Tracker();
  worktree_briefs = new Briefs();
  ports = new trackers.ports.Tracker();
  resources = new trackers.resources.Tracker();
  link_labels = new trackers.link_labels.Cache();
  changed() {
    telemetry.count("runtime.changed");
    this.revision = BigInt.asUintN(64, this.revision + 1n);
    this.durable = BigInt.asUintN(64, this.durable + 1n);
    this.shown = BigInt.asUintN(64, this.shown + 1n);
  }
  refreshed() {
    this.revision = BigInt.asUintN(64, this.revision + 1n);
    this.shown = BigInt.asUintN(64, this.shown + 1n);
  }
  wrote() {
    this.revision = BigInt.asUintN(64, this.revision + 1n);
    this.durable = BigInt.asUintN(64, this.durable + 1n);
  }
  adopt() {
    for (const p of [...this.panes, ...this.closed]) p.terminal.owner = "runtime";
    for (const s of this.sessions) s.adopt();
  }
  [Symbol.dispose]() {
    this.destroy();
  }
  destroy(exiting = false) {
    this.resources.close(exiting);
    this.ports.close();
    this.git_push.close();
    this.git_status.close();
    this.worktree_tracker.close();
    this.worktree_briefs.close();
    for (const p of this.panes) {
      p.dropGhost();
      p.terminal.destroy();
    }
    for (const p of this.closed) p.destroy();
    for (const s of this.sessions) s.destroy();
    this.panes = [];
    this.closed = [];
    this.sessions = [];
  }
  pane(id: number) {
    return this.panes.find(p => p.id === id) ?? null;
  }
  /** Panes whose shell waits at its prompt, by workspace then tab; take the
   * first and the rest go unchecked. `workspace` and `cwd` (a real path)
   * narrow them. */
  *idleShells(where: { workspace?: number; cwd?: string } = {}): Generator<Pane> {
    for (const ws of this.workspaces.items) {
      if (where.workspace !== undefined && ws.id !== where.workspace) continue;
      for (const tab of ws.model.tabs.slice(0, ws.model.count))
        for (const p of this.panes) {
          if (!ws.model.contains(tab.root, p.id) || !p.idleShell()) continue;
          if (where.cwd !== undefined) {
            p.refreshCwd();
            if (p.cwd !== where.cwd) continue;
          }
          yield p;
        }
    }
  }
  attachments(actor: any) {
    return (
      this.panes.filter(p => (p.dormant || !p.terminal.exited) && p.attachment.actor === actor).length +
      this.sessions.filter(s => !s.exited && s.members.includes(actor)).length
    );
  }
  /** Current attachments and their descendants, with each attachment's account when requested. */
  followed(accounts?: Map<Actor, string>): Set<Actor> {
    const roots = new Set<Actor>(),
      children = new Map<ActorId, Actor[]>();
    for (const pane of this.panes)
      if ((pane.dormant || !pane.terminal.exited) && pane.attachment.actor) {
        roots.add(pane.attachment.actor);
        accounts?.set(pane.attachment.actor, pane.account());
      }
    for (const session of this.sessions)
      if (!session.exited)
        for (const actor of session.members) {
          roots.add(actor);
          accounts?.set(actor, session.account);
        }
    for (const actor of this.conversations.items) {
      if (actor.parent === null) continue;
      const siblings = children.get(actor.parent);
      if (siblings) siblings.push(actor);
      else children.set(actor.parent, [actor]);
    }
    const followed = new Set(this.conversations.items.filter(actor => roots.has(actor)));
    // Set iteration visits added descendants once, including cyclic families.
    for (const actor of followed)
      for (const child of children.get(actor.id) ?? []) {
        if (followed.has(child)) continue;
        followed.add(child);
        accounts?.set(child, accounts.get(actor) ?? "");
      }
    return followed;
  }
  /** Forgets conversations no pane, pending import, closed agent or
   * headless session refers to. */
  pruneConversations() {
    const keep = new Set<ActorId>(),
      hinted = new Set<string>();
    const bound = (binding: Attachment) => {
      if (binding.actor) keep.add(binding.actor.id);
      for (const id of binding.known) keep.add(id);
    };
    const hint = (h: ResumeHint) => {
      if (h.provider) hinted.add(`${h.provider}:${h.session.text()}`);
    };
    for (const p of this.panes) {
      bound(p.attachment);
      hint(p.resume_hint);
    }
    for (const binding of this.pending_bindings) bound(binding);
    for (const c of this.closed) hint(c.resume_hint);
    for (const s of this.sessions) {
      bound(s.attachment);
      for (const actor of s.members) keep.add(actor.id);
      for (const request of s.approvals) if (request.actor) keep.add(request.actor.id);
    }
    for (const actor of this.conversations.items)
      if (hinted.has(`${actor.state.provider}:${actor.state.sessionId()}`)) keep.add(actor.id);
    return this.conversations.prune(keep);
  }
  getWorkspace(id: number) {
    const w = this.workspaces.get(id);
    if (!w) throw Error("NoWorkspace");
    return w;
  }
  lastAgent(ws: Workspace) {
    return (ws.last_agent ?? this.last_agent) as Provider;
  }
  /** Whether `provider`'s agent in `account` starts with YOLO: the provider's
   * own for the default, else the account's. */
  yolo(provider: Provider, account: string) {
    return (
      accounts.inventoryAccount(provider, account)?.options.yolo ??
      (account ? this.account_yolo.includes(account) : this.agent_yolo[provider])
    );
  }
  rememberAgent(id: number, p: Provider) {
    this.last_agent = p;
    const w = this.workspaces.owner(id);
    if (w) w.last_agent = p;
  }
  async create(opts: Create, prepared?: { model: Model; pane: number; expected: bigint }) {
    const ws = this.getWorkspace(opts.workspace),
      next = clone(prepared?.model ?? ws.model),
      allocated = this.workspaces.next_pane_id;
    if (prepared && ws.model.revision !== prepared.expected) throw Error("StaleLayout");
    if (!prepared) next.next_id = allocated;
    const id = prepared
      ? prepared.pane
      : opts.split
        ? next.split(opts.split.pane, opts.split.axis)
        : next.newTab(opts.title ?? "");
    if (opts.split?.before) next.swap(id, opts.split.pane);
    next.revision = BigInt.asUintN(64, next.revision + 1n);
    const dir = await Store.directory(opts.cwd),
      t = await Terminal.create(opts.cols, opts.rows);
    try {
      t.applyTheme(opts.theme);
      if (opts.asleep) t.exited = true;
      else
        await t.spawn(
          dir,
          opts.socket,
          id,
          opts.executable,
          opts.command ?? null,
          opts.interactive_command ?? false,
          opts.env ?? [],
        );
      if (
        prepared &&
        (this.workspaces.get(ws.id) !== ws ||
          ws.model.revision !== prepared.expected ||
          this.workspaces.next_pane_id !== allocated)
      )
        throw Error("StaleLayout");
    } catch (e) {
      t.destroy();
      throw e;
    }
    const p = new Pane(id, t, dir);
    p.dormant = opts.asleep === true;
    if (opts.effort && !p.dormant) this.wanted_efforts.push(new WantedEffort(id, t, opts.effort));
    this.panes.push(p);
    this.unarchiveWorkspace(ws.id);
    log.event({ kind: "pane.opened", message: "opened", subject: { kind: "pane", id: p.id } });
    ws.model = next;
    this.workspaces.next_pane_id = next.next_id;
    this.changed();
    return id;
  }
  close(id: number) {
    const owner = this.workspaces.owner(id);
    if (!owner) throw Error("NoPane");
    const tab = owner.model.tabForPane(id)!,
      previous = owner.model.tabs[tab],
      i = this.panes.findIndex(p => p.id === id),
      p = this.panes[i];
    // Draining emits changes synchronously; a viewer can capture a snapshot.
    if (p) {
      p.dropGhost();
      p.refreshCwd();
      p.terminal.read();
      p.terminal.reap();
    }
    owner.model.close(id);
    owner.model.revision = BigInt.asUintN(64, owner.model.revision + 1n);
    const tab_index = tab + Number(owner.model.tabIndex(previous.id) !== null);
    if (p) {
      if (!p.detection.claim) p.resume_hint.observe(p.agent());
      const running = (p.dormant || !p.terminal.exited) && p.attachment.actor !== null;
      this.stopShell(p.terminal);
      if (running && p.resume_hint.args() !== null) {
        if (this.closedCount(owner.id) === closed_per_workspace) {
          const n = this.closedIndex(owner.id, "oldest")!;
          this.closed.splice(n, 1)[0].destroy();
        }
        const saved = new ClosedAgent(p.terminal, p.cwd, previous, owner.id, p.resume_hint);
        saved.label = p.label;
        saved.launch = p.launch;
        saved.pane = id;
        saved.tab_index = tab_index;
        this.closed.push(saved);
      } else p.terminal.destroy();
      this.panes.splice(i, 1);
      log.event({ kind: "pane.closed", message: "closed", subject: { kind: "pane", id: p.id } });
    }
    // A pane's Corgi chat holds its session; the pane closing, or its chat
    // exiting, stops it.
    const held = this.sessions.filter(s => s.pane === id);
    for (const s of held) s.destroy();
    if (held.length) this.sessions = this.sessions.filter(s => !held.includes(s));
    this.changed();
  }
  closedCount(ws: number) {
    return this.closed.filter(p => p.workspace_id === ws).length;
  }
  closedIndex(ws: number, which: "oldest" | "newest") {
    const indexes = this.closed.map((p, i) => (p.workspace_id === ws ? i : -1)).filter(i => i >= 0);
    return (which === "oldest" ? indexes[0] : indexes.at(-1)) ?? null;
  }
  stopShell(t: Terminal) {
    // Bun owns waitpid for Bun.spawn children. Only native children enter this
    // reaper; stealing a Bun child's status rejects its exited promise.
    if (t.owner === "runtime" && !t.child && !t.imported && !t.exited && t.pid > 0) this.stopped.push(t.pid);
    t.stop();
  }
  reapStopped() {
    this.stopped = this.stopped.filter(pid => waitpid(pid) === 0);
  }
  /** Resolves the whole selection, then keeps whatever can restart each pane. */
  hibernate(ids: number[]) {
    const panes = [...new Set(ids)].map(id => {
      const p = this.pane(id);
      if (!p) throw Error("NoPane");
      return p;
    });
    for (const p of panes) {
      if (p.dormant) continue;
      p.refreshCwd();
      p.terminal.read();
      if (p.detection.claim) {
        p.resume_hint = new ResumeHint();
        if (p.launch?.agent || p.recovery_command !== null) p.launch = null;
        p.recovery_command = null;
        p.releaseDetection();
      } else {
        const a = p.agent();
        if (!a.session.len && !p.ghost) p.resume_hint = new ResumeHint();
        p.resume_hint.observe(a);
        if (a.provider) p.launch ??= Launch.observed(a.provider, p.detection.pid, p.cwd);
        else if (!p.ghost && !p.manual_resume && (p.idleShell() || p.launch?.agent?.observed)) p.launch = null;
      }
      this.stopShell(p.terminal);
      p.sleep();
      const actor = p.attachment.actor;
      if (!actor) p.attachment.provisional = p.agent().historical();
      else if (
        !this.panes.some(other => other.attachment.actor === actor && !other.dormant && !other.terminal.exited) &&
        !this.sessions.some(s => !s.exited && s.members.includes(actor))
      )
        actor.state = actor.state.historical();
      p.detection = new Tracker();
      p.command = "";
      p.brand = null;
    }
    this.changed();
  }
  archiveWorkspace(id: number) {
    const ws = this.getWorkspace(id);
    if (ws.archived) return;
    if (!this.workspaces.items.some(w => w.id !== id && !w.archived)) throw Error("LastWorkspace");
    const summary = archiveInventory.summary(this, id);
    // The Corgi prompt's sessions belong to no workspace's agents; they stay running.
    const sessions = this.sessions.filter(s => s.workspace_id === id && !s.exited && !s.corgi);
    const next = clone(ws.model);
    next.next_id = this.workspaces.next_pane_id;
    const recovered: Pane[] = [];
    try {
      for (const session of sessions) {
        const pane = next.newTab(session.agent().name.text() || session.provider);
        const terminal = Terminal.create(100, 30);
        terminal.exited = true;
        const p = new Pane(pane, terminal, session.cwd);
        recovered.push(p);
        p.resume_hint = session.resume_hint;
        p.resume_hint.observe(session.agent());
        p.launch = new Launch({ provider: session.provider });
        if (session.attachment.actor) p.attachment.select(session.attachment.actor);
        else p.attachment.provisional = session.agent().historical();
        for (const { event } of session.events)
          terminal.feed(json.stringify(event).replace(/[\x00-\x1f\x7f]/g, " ") + "\r\n");
        terminal.feed(p.resume_hint.banner(Math.trunc(Date.now() / 1000)));
      }
    } catch (error) {
      for (const p of recovered) p.terminal.destroy();
      throw error;
    }
    for (const session of sessions) {
      session.destroy();
      this.sessions.splice(this.sessions.indexOf(session), 1);
    }
    if (recovered.length) {
      next.revision = BigInt.asUintN(64, next.revision + 1n);
      ws.model = next;
      this.workspaces.next_pane_id = next.next_id;
      this.panes.push(...recovered);
    }
    const panes = this.panes.filter(p => this.workspaces.owner(p.id)?.id === id);
    for (const p of panes) {
      p.manual_resume = true;
      if (!p.dormant && !p.terminal.exited && !p.agent().provider && !p.idleShell()) {
        const pid = tcgetpgrp(p.terminal.fd);
        const info = pid > 0 ? os.processArgs(pid, process_buffer) : null;
        const argv = info?.complete ? info.argv : [],
          command = os.shellWords(argv);
        // A saved command holds what a launcher command may.
        if (argv.length && processName.program([argv[0]]).name && byteLength(command) <= max_length)
          p.manual_command = command;
      }
    }
    this.hibernate(panes.map(p => p.id));
    for (const session of sessions)
      for (const actor of session.members)
        if (
          !this.panes.some(p => !p.dormant && !p.terminal.exited && p.attachment.actor === actor) &&
          !this.sessions.some(s => !s.exited && s.members.includes(actor))
        )
          actor.state = actor.state.historical();
    ws.archived = true;
    ws.archive_summary = summary;
    this.changed();
  }
  unarchiveWorkspace(id: number) {
    const ws = this.getWorkspace(id);
    if (!ws.archived) return;
    ws.archived = false;
    this.changed();
  }
  reopen(opts: Create) {
    const i = this.closedIndex(opts.workspace, "newest");
    if (i === null) throw Error("NoClosedAgent");
    return this.reopenClosed(i, opts);
  }
  closedConversation(provider: Provider, session: string) {
    for (let i = this.closed.length - 1; i >= 0; i--) {
      const h = this.closed[i].resume_hint;
      if (h.provider === provider && h.session.text() === session) return i;
    }
    return null;
  }
  async reopenClosed(index: number, opts: Create) {
    const saved = this.closed[index],
      old = saved.terminal.fadedSnapshot(),
      launch = saved.launch ?? new Launch({ provider: saved.resume_hint.provider! });
    const id = await this.resumeAgent(
      {
        ...opts,
        cwd: saved.cwd,
        title: saved.tab.title,
        cols: saved.terminal.vt.cols,
        rows: saved.terminal.vt.rows,
      },
      launch,
      saved.resume_hint,
      old,
    );
    const ws = this.getWorkspace(opts.workspace);
    if (saved.workspace_id === opts.workspace) {
      if (saved.tab_index !== null) {
        ws.model.moveTab(ws.model.tabs[ws.model.count - 1].id, Math.min(saved.tab_index, ws.model.count - 1));
        ws.model.revision = BigInt.asUintN(64, ws.model.revision + 1n);
      }
      const reopened = (t: Target) => ("pane" in t && t.pane === saved.pane ? { pane: id } : t);
      ws.agent_order.items = ws.agent_order.items.map(reopened);
      ws.activity_order.items = ws.activity_order.items.map(reopened);
      ws.pinned_agents.items = ws.pinned_agents.items.map(reopened);
      ws.recent_order.items = ws.recent_order.items.map(reopened);
      if (ws.activity_order.has({ pane: id })) ws.restored.add(agentKey({ pane: id }));
      this.raiseRecent(ws, { pane: id });
    }
    this.pane(id)!.label = saved.label;
    this.closed.splice(index, 1);
    saved.destroy();
    return id;
  }
  async frozenScreen(opts: Pick<Create, "cols" | "rows" | "theme">, old: string | Uint8Array | null) {
    const t = await Terminal.create(opts.cols, opts.rows);
    t.applyTheme(opts.theme);
    if (old) t.feed(old);
    return t;
  }
  /** Shows `frozen` over `p` until its agent looks loaded. `p` keeps the old
   * scrollback but starts with a blank screen, so any draw shows, even one
   * that repaints the old screen. */
  haunt(p: Pane, frozen: Terminal, old: string | Uint8Array | null, fork: string | null) {
    if (old) {
      p.terminal.feed(old);
      p.terminal.feed("\x1b[H\x1b[J");
    }
    p.ghost = new Ghost(frozen, p.terminal.surface_revision, p.terminal.liveText());
    p.ghost.old_screen = old !== null;
    p.ghost.fork = fork;
    const provider = p.resumeLaunch()?.agent?.provider;
    if (provider && adapter(provider).caps.titles_once_loaded) p.ghost.untitled = p.terminal.title;
  }
  async resumeAgent(opts: Create, launch: Launch, hint: ResumeHint, old: string | Uint8Array | null) {
    if (!hint.provider || !hint.args(launch.account())) throw Error("InvalidSession");
    const attached = launch.agent ? hint.attach(launch.account()) : null;
    if (opts.asleep) {
      const id = await this.create(opts),
        p = this.pane(id)!;
      if (old) p.terminal.feed(old);
      this.resumed(p, opts.workspace, launch, hint, attached);
      return id;
    }
    const run = launch.run(opts.executable, hint.args(launch.account()), hint, attached),
      frozen = await this.frozenScreen(opts, old);
    let id: number;
    try {
      id = await this.create({ ...opts, ...run });
    } catch (e) {
      frozen.destroy();
      throw e;
    }
    const p = this.pane(id)!;
    this.resumed(p, opts.workspace, launch, hint, attached);
    this.haunt(p, frozen, old, null);
    this.raiseRecent(this.getWorkspace(opts.workspace), { pane: id });
    return id;
  }
  resumed(p: Pane, workspace: number, launch: Launch, hint: ResumeHint, attached: string | null) {
    p.resume_hint = hint;
    p.launch = launch;
    p.attached = attached;
    try {
      const actor = this.conversations.get(hint.provider!, hint.session.text());
      actor.state.reopened(Date.now() * 1000);
      if (!actor.state.name.len) actor.state.name = hint.name;
      if (!actor.workspace) actor.workspace = workspace;
      p.attachment.select(actor);
    } catch (error) {
      log.warn("could not attach resumed agent", { err: error });
    }
  }
  /** Starts a dormant pane's agent in place, its old screen held as a ghost
   * until the agent draws; or a shell with the command typed but not run. */
  async wake(id: number, opts: Pick<Create, "socket" | "executable" | "theme">, shell: boolean) {
    const p = this.pane(id);
    if (!p) throw Error("NoPane");
    if (!p.dormant) return;
    shell ||= p.manual_resume;
    const hint = p.resume_hint,
      launch = p.resumeLaunch(),
      args = hint.args(launch?.account()),
      staged = shell && !args ? p.manual_command : null;
    if (!launch || staged !== null) {
      const t = Terminal.create(p.terminal.cols, p.terminal.rows);
      try {
        t.applyTheme(opts.theme);
        t.feed(p.terminal.fadedSnapshot());
        if (staged !== null) t.feed(hint.banner(Math.trunc(Date.now() / 1000)));
        await t.spawn(await Store.directory(p.cwd), opts.socket, id, opts.executable, null, false);
      } catch (e) {
        t.destroy();
        throw e;
      }
      p.terminal.destroy();
      p.terminal = t;
      p.dormant = false;
      if (staged !== null) t.prefill(staged);
      else p.manual_resume = false;
      const ws = this.workspaces.owner(id)!;
      this.unarchiveWorkspace(ws.id);
      if (p.agent().provider !== null) this.raiseRecent(ws, { pane: id });
      this.changed();
      return;
    }
    const attached = launch.agent ? hint.attach(launch.account()) : null,
      typed = attached ?? (args ? launch.typed(args, hint) : launch.typed()),
      old = p.terminal.fadedSnapshot(),
      { cols, rows } = p.terminal,
      run = launch.run(opts.executable, args, args ? hint : null, attached),
      frozen = shell ? null : await this.frozenScreen({ cols, rows, theme: opts.theme }, old),
      t = await Terminal.create(cols, rows);
    try {
      t.applyTheme(opts.theme);
      if (shell) {
        t.feed(old);
        t.feed(hint.banner(Math.trunc(Date.now() / 1000)));
      }
      await t.spawn(
        await Store.directory(p.cwd),
        opts.socket,
        id,
        opts.executable,
        shell ? null : (run.command ?? null),
        run.interactive_command,
        run.env,
      );
    } catch (e) {
      t.destroy();
      frozen?.destroy();
      throw e;
    }
    p.terminal.destroy();
    p.terminal = t;
    p.dormant = false;
    this.unarchiveWorkspace(this.workspaces.owner(id)!.id);
    if (!shell && run.effort) this.wanted_efforts.push(new WantedEffort(id, t, run.effort));
    if (frozen) {
      if (args) this.resumed(p, this.workspaces.owner(id)!.id, launch, hint, attached);
      else {
        p.releaseDetection();
        p.resume_hint = new ResumeHint();
        p.launch = launch;
        p.attached = null;
        p.attachment.provisional.provider = launch.agent?.provider ?? null;
        p.attachment.provisional.state = "initializing";
      }
      this.haunt(p, frozen, old, null);
    } else t.prefill(typed);
    const ws = this.workspaces.owner(id);
    if (ws && p.agent().provider !== null) this.raiseRecent(ws, { pane: id });
    this.changed();
  }
  /** How long "Resume as…" waits for the agent it stops to end. */
  static resume_as_stop_ms = 2000;
  /** How many "Resume as…" switches wait for their agent to end. An ending
   * agent waits for the daemon to answer its SessionEnd hook, so hooks skip
   * the job queue meanwhile. */
  stopping = 0;
  /** Continues pane `id`'s conversation in place under launcher row `row`:
   * stops its idle agent as hibernating does, takes on the entry's settings
   * and wakes on the same conversation. A kept failed pane only wakes. */
  async resumeAs(id: number, row: string, opts: Pick<Create, "socket" | "executable" | "theme">) {
    const chosen = () => {
      const c = resumeAs.available(this.pane(id)),
        entry = resumeAs.entry(this, c, row);
      accountLock.check(c.provider, entry.account);
      return { c, entry };
    };
    const first = chosen();
    if (first.entry.account) await integration.prepare(first.c.provider, first.entry.account);
    const { c, entry } = chosen(),
      p = c.pane;
    if (p.failed()) {
      p.sleep();
      p.detection = new Tracker();
      p.command = "";
      p.brand = null;
    } else {
      const t = p.terminal,
        exited = t.child?.exited ?? null,
        pids = [...new Set([t.pid, p.detection.pid])].filter(pid => pid > 0);
      this.hibernate([id]);
      if (!(await this.ended(exited, pids, Runtime.resume_as_stop_ms))) throw Error("AgentDidNotStop");
      if (this.pane(id) !== p || !p.dormant) throw Error("AgentBusy");
    }
    const hint = p.resume_hint;
    p.launch = Launch.in(c.provider, entry.account, entry.yolo, entry.options);
    hint.account = entry.account;
    hint.model = new Text(entry.options.model ?? "");
    hint.permissions = null;
    const actor = this.conversations.find(c.provider, c.session);
    if (actor) {
      actor.state.model = new Text();
      actor.state.permissions = null;
    }
    p.recovery_command = p.manual_command = null;
    p.manual_resume = false;
    this.changed();
    await this.wake(id, opts, false);
  }
  /** Whether `exited` settles and `pids` end within `ms`; stopped native
   * children count once reaped. */
  private async ended(exited: Promise<unknown> | null, pids: number[], ms: number) {
    const until = Date.now() + ms;
    this.stopping++;
    try {
      if (exited && !(await Promise.race([exited.then(() => true), Bun.sleep(ms).then(() => false)]))) return false;
      for (;;) {
        this.reapStopped();
        if (!pids.some(pid => this.stopped.includes(pid) || os.running(pid))) return true;
        if (Date.now() >= until) return false;
        await Bun.sleep(10);
      }
    } finally {
      this.stopping--;
    }
  }
  /** The provider of the conversation `p` shows, and how to fork it. */
  static forkSource(p: Pane, name: string | null = null, cwd = p.cwd) {
    if (p.pending_fork) throw Error("NoConversation");
    const a = p.agent(),
      provider = a.provider;
    if (!provider) throw Error("NoConversation");
    const launch = adapter(provider).launch;
    const session = a.sessionId(),
      branch = validRef({ id: session }) ? launch.fork({ session, transcript: a.transcriptPath(), cwd }, name) : null;
    if (!branch) throw Error("NoConversation");
    return { provider, branch };
  }
  async forkAgent(opts: Create, id: number, wanted: string | null, defer?: (task: CommandWait) => void) {
    const name = wanted === null ? null : wanted.replace(/^ +| +$/g, "");
    if (name !== null && !validName(name)) throw Error("InvalidName");
    const p = this.pane(id);
    if (!p) throw Error("NoPane");
    const { provider, branch } = Runtime.forkSource(p, name, opts.cwd),
      original = p.launch ?? Launch.observed(provider, p.detection.pid, p.cwd),
      old = p.terminal.fadedSnapshot(),
      frozen = await this.frozenScreen({ ...opts, cols: p.terminal.cols, rows: p.terminal.rows }, old),
      ws = this.workspaces.owner(id)!,
      sourceTab = ws.model.tabs[ws.model.tabForPane(id)!].id;
    let operation: PreparedFork | undefined;
    let launch = original,
      created: number;
    try {
      operation = branch.prepare?.({
        args: original.agent?.args ?? [],
        shell: original.command ? commandLine(original.command, p.cwd) : undefined,
        cwd: p.cwd,
        account: p.account(),
        pid: p.detection.pid,
      });
      if (operation) launch = original.withArgs(operation.keep, p.cwd);
      const run = launch.run(opts.executable, [...branch.args, ...(operation?.args ?? [])], p.resume_hint),
        forked = {
          ...opts,
          ...run,
          env: [...(run.env ?? []), ...(operation?.env ?? [])],
          cols: p.terminal.vt.cols,
          rows: p.terminal.vt.rows,
        };
      created = await this.create(forked);
    } catch (e) {
      operation?.close();
      frozen.destroy();
      throw e;
    }
    const fork = this.pane(created)!;
    fork.launch = launch;
    this.haunt(fork, frozen, old, launch.typed(branch.args, p.resume_hint));
    const pickedName = name ?? p.agent().name.text();
    if (branch.session) {
      try {
        const actor = this.conversations.get(provider, branch.session);
        actor.state.reopened(clock.microTimestamp());
        if (!actor.state.name.len) actor.state.name = new Text(pickedName);
        actor.workspace = ws.id;
        fork.attachment.select(actor);
      } catch (error) {
        log.warn("could not show fork", { err: error });
      }
    } else {
      fork.attachment.provisional.provider = provider;
      if (!operation) fork.attachment.provisional.name = new Text(pickedName);
    }
    if (!operation && !branch.named && name)
      this.wanted_names.push(new WantedName(created, name, clock.milliTimestamp() + WantedName.wait_ms));
    ws.model.moveTab(ws.model.tabs[ws.model.count - 1].id, ws.model.tabIndex(sourceTab)! + 1);
    ws.model.revision = BigInt.asUintN(64, ws.model.revision + 1n);
    if (ws.pinned_agents.has({ pane: id })) {
      try {
        ws.pinned_agents.pinAfter(this.agentTargets(ws), { pane: created }, { pane: id });
      } catch (error) {
        log.warn("could not pin fork", { err: error });
      }
    }
    if (ws.agent_order.len) {
      try {
        ws.agent_order.moveAfter(this.agentTargets(ws), { pane: created }, { pane: id });
      } catch (error) {
        log.warn("could not place fork row", { err: error });
      }
    }
    this.raiseRecent(ws, { pane: created });
    if (operation) {
      const task = this.finishFork(fork, operation, provider, ws.id, name);
      if (defer) defer(task);
      else {
        const error = await task.done;
        if (error) throw Error(error);
      }
    }
    return created;
  }
  private finishFork(
    pane: Pane,
    operation: PreparedFork,
    provider: Provider,
    workspace: number,
    name: string | null,
  ): CommandWait {
    const terminal = pane.terminal,
      abort = new AbortController(),
      live = () => !abort.signal.aborted && this.pane(pane.id)?.terminal === terminal && terminal.owner === "runtime";
    pane.pending_fork = true;
    const finish = async () => {
      try {
        const session = await operation.finish(terminal, live);
        if (!live()) throw Error("ForkUnconfirmed");
        const actor = this.conversations.get(provider, session);
        actor.state.reopened(clock.microTimestamp());
        actor.workspace = workspace;
        pane.attachment.select(actor);
        if (name)
          this.wanted_names.push(new WantedName(pane.id, name, clock.milliTimestamp() + WantedName.wait_ms, session));
        this.changed();
        return null;
      } catch (error) {
        return error instanceof Error ? error.message : "ForkUnconfirmed";
      } finally {
        pane.pending_fork = false;
        operation.close();
      }
    };
    return { done: finish(), cancel: () => abort.abort() };
  }
  /** Changes the star on an agent and remembers its conversation for history. */
  starAgent(ws: Workspace, target: Target, starred: boolean, before: Target | null = null): void {
    const live = this.agentTargets(ws);
    if (index(live, target) === null) {
      if (starred) throw Error("NoAgent");
      ws.pinned_agents.unpin(live, target);
      return;
    }
    const unpinned: Target[] = [];
    if (starred) ws.pinned_agents.pin(live, target, before);
    else {
      if (ws.pinned_agents.has(target)) unpinned.push(target);
      ws.pinned_agents.unpin(live, target);
    }
    const agent = this.targetAgent(target);
    const key = agentKey(target);
    let conversation =
      agent?.provider && agent.session.len ? { provider: agent.provider, session: agent.sessionId() } : null;
    // Bound now, so a conversation that just changed doesn't move the star again.
    if (conversation) ws.star_bindings.set(key, conversation);
    else {
      // Between conversations, an unstar still clears the one it was bound to.
      if (!starred) conversation = ws.star_bindings.get(key) ?? null;
      ws.star_bindings.delete(key);
    }
    if (conversation) {
      ws.starred_sessions.set(conversation.provider, conversation.session, starred);
      for (const other of live) {
        const state = this.targetAgent(other);
        if (state?.provider !== conversation.provider || state.sessionId() !== conversation.session) continue;
        if (starred && !ws.pinned_agents.has(other)) ws.pinned_agents.pin(live, other, null);
        else if (!starred) {
          if (ws.pinned_agents.has(other)) unpinned.push(other);
          ws.pinned_agents.unpin(live, other);
        }
      }
    }
    for (const item of unpinned) this.placeUnstarred(ws, live, item);
  }
  /** Places a newly unstarred agent at the top of the unstarred non-running
   * conversations in `recent_order`, right after any leading running ones. */
  private placeUnstarred(ws: Workspace, live: Target[], target: Target): void {
    this.seedRecent(ws);
    const before =
      ws.recent_order.without(live, target).items.find(t => {
        if (ws.pinned_agents.has(t) || ws.starting.has(agentKey(t))) return false;
        const kind = this.agentSection(t);
        return kind !== null && kind !== "working";
      }) ?? null;
    ws.recent_order.move(live, target, before);
  }
  private targetAgent(target: Target): Agent | null {
    return "pane" in target
      ? (this.pane(target.pane)?.agent() ?? null)
      : (this.sessions.find(s => s.id === target.headless)?.attachment.agent() ?? null);
  }
  /** Remembers old stars and restores them when a conversation opens again. */
  private syncStar(ws: Workspace, live: Target[], target: Target, key: string): boolean {
    const agent = this.targetAgent(target);
    if (!agent?.provider || !agent.session.len) return false;
    const conversation = { provider: agent.provider, session: agent.sessionId() },
      previous = ws.star_bindings.get(key);
    ws.star_bindings.set(key, conversation);
    let changed = false;
    if (
      previous !== undefined &&
      (previous.provider !== conversation.provider || previous.session !== conversation.session) &&
      ws.pinned_agents.has(target)
    ) {
      ws.pinned_agents.unpin(live, target);
      changed = true;
    }
    if (ws.pinned_agents.has(target))
      changed = ws.starred_sessions.set(agent.provider, agent.sessionId(), true) || changed;
    else if (ws.starred_sessions.has(agent.provider, agent.sessionId())) {
      ws.pinned_agents.pin(live, target, null);
      changed = true;
    }
    return changed;
  }
  /** Places new agents in manual order and raises those entering an activity section. */
  raiseEntered(): boolean {
    let changed = false;
    for (const ws of this.workspaces.items) {
      const live = this.agentTargets(ws, []),
        placed = ws.agent_order.slice(),
        seen = new Set<string>();
      for (const target of live) {
        const key = agentKey(target),
          last = ws.sections.get(key),
          // Every move fills the order with all live agents, so being in it
          // doesn't mean an agent had a place there.
          restored = ws.restored.delete(key) && last === undefined,
          kind = this.startingSection(ws, target, key, last, restored);
        seen.add(key);
        changed = this.syncStar(ws, live, target, key) || changed;
        ws.sections.set(key, kind);
        if (kind === null) continue;
        const entered = last === null ? !ws.agent_slots.has(key) : last === undefined && index(placed, target) === null;
        ws.agent_slots.add(key);
        if (entered) {
          const ordered = ws.agent_order
              .without(live, target)
              .items.filter(t => index(placed, t) !== null && this.agentSection(t) !== null),
            checkout = this.agentWorktree(ws, target),
            before = checkout === null ? undefined : ordered.find(t => this.agentWorktree(ws, t) === checkout);
          ws.agent_order.move(live, target, before ?? ordered[0] ?? null);
          placed.push(target);
          if (!restored && !this.isDormant(target)) this.raiseRecent(ws, target);
          changed = true;
        }
        // A restored agent keeps its place until it moves on.
        if (last === kind || restored) continue;
        ws.activity_order.raise(live, target);
        changed = true;
      }
      for (const key of ws.sections.keys()) if (!seen.has(key)) ws.sections.delete(key);
      for (const key of ws.starting) if (!seen.has(key)) ws.starting.delete(key);
      for (const key of ws.star_bindings.keys()) if (!seen.has(key)) ws.star_bindings.delete(key);
      for (const key of ws.agent_slots) if (!seen.has(key)) ws.agent_slots.delete(key);
      for (const key of ws.restored) if (!seen.has(key)) ws.restored.delete(key);
    }
    return changed;
  }
  /** Seeds `recent_order` from `agent_order` before its first edit. */
  seedRecent(ws: Workspace): void {
    if (!ws.recent_order.len && ws.agent_order.len) ws.recent_order.items = ws.agent_order.slice();
  }
  /** Moves `target` to the top of `ws`'s recent order. */
  raiseRecent(ws: Workspace, target: Target): boolean {
    const live = this.agentTargets(ws);
    if (index(live, target) === null) return false;
    this.seedRecent(ws);
    const before = ws.recent_order.items;
    ws.recent_order.raise(live, target);
    return before.length !== ws.recent_order.items.length || before.some((t, i) => !equal(t, ws.recent_order.items[i]));
  }
  /** Moves every live agent showing `actor` to the top of its workspace's recent order. */
  raiseActorRecent(actor: Actor): boolean {
    if (actor.parent !== null) return false;
    let changed = false;
    for (const pane of this.panes) {
      if (pane.dormant || pane.terminal.exited || pane.attachment.actor !== actor) continue;
      const ws = this.workspaces.owner(pane.id);
      if (ws) changed = this.raiseRecent(ws, { pane: pane.id }) || changed;
    }
    for (const session of this.sessions) {
      if (session.exited || session.corgi || session.attachment.actor !== actor) continue;
      const ws = this.workspaces.get(session.workspace_id);
      if (ws) changed = this.raiseRecent(ws, { headless: session.id }) || changed;
    }
    return changed;
  }
  private isDormant(target: Target): boolean {
    return "pane" in target && this.pane(target.pane)?.dormant === true;
  }
  private agentWorktree(ws: Workspace, target: Target) {
    if ("pane" in target) {
      const p = this.pane(target.pane);
      return p ? worktreeAgents.listedWorktree(ws.worktrees, target, p.agent().cwd.text() || p.cwd) : null;
    }
    const s = this.sessions.find(s => s.id === target.headless);
    return s ? worktreeAgents.listedWorktree(ws.worktrees, target, s.cwd) : null;
  }
  /** An agent's section, except that a new one waits in working until its
   * first turn, through startup and idle. A resumed conversation has had
   * turns, so it's not new. */
  private startingSection(
    ws: Workspace,
    target: Target,
    key: string,
    last: Section | null | undefined,
    restored: boolean,
  ) {
    const kind = this.agentSection(target),
      start = this.agentStart(target),
      fresh = !restored || start?.state === "unknown" || start?.state === "initializing",
      waiting = last ? ws.starting.has(key) : kind !== null && fresh;
    if (waiting && kind === "idle" && start?.finished === false) {
      ws.starting.add(key);
      return "working";
    }
    ws.starting.delete(key);
    return kind;
  }
  private agentStart(target: Target) {
    if ("pane" in target) {
      const agent = this.pane(target.pane)?.agent();
      return agent ? { state: agent.state, finished: agent.hasFinished() } : null;
    }
    const s = this.sessions.find(s => s.id === target.headless);
    return s ? { state: s.status(), finished: s.hasFinished() } : null;
  }
  /** The agents waiting in working for their first turn. */
  startingAgents(ws: Workspace): Target[] {
    return this.agentTargets(ws).filter(t => ws.starting.has(agentKey(t)));
  }
  private agentSection(target: Target) {
    if ("pane" in target) {
      const agent = this.pane(target.pane)?.agent();
      return agent?.provider ? section(agent.state, agent.attention, agent.paused) : null;
    }
    const s = this.sessions.find(s => s.id === target.headless);
    return s ? section(s.status(), s.attention(), s.attachment.agent()?.paused === true) : null;
  }
  agentTargets(ws: Workspace, out: Target[] = []) {
    const headless = this.sessions.filter(s => s.workspace_id === ws.id && !s.corgi);
    return liveAgents(ws.model, this.panes, headless, out);
  }
  async renameAgent(id: number, wanted: string | null) {
    const p = this.pane(id);
    if (!p) throw Error("NoPane");
    const name = wanted?.trim() ?? null;
    if (name !== null && !validName(name)) throw Error("InvalidName");
    if (p.terminal.exited || !p.agent().provider) throw Error("NoConversation");
    const rename = await import("./agent_rename");
    await rename.renamePane(p, name, this);
  }
  async advanceRenames(now: number) {
    const rename = await import("./agent_rename");
    await rename.advance(this, now);
  }
  async createWorkspace(name: string, opts: Create) {
    const id = await this.workspaces.add(name, opts.cwd);
    this.workspaces.distinguish(id);
    try {
      await this.create({ ...opts, workspace: id });
    } catch (e) {
      this.workspaces.items.pop();
      throw e;
    }
    return id;
  }
  closeWorkspace(id: number, close_contents: boolean) {
    const index = this.workspaces.index(id);
    if (index === null) throw Error("NoWorkspace");
    const ws = this.workspaces.items[index];
    const held = this.sessions.filter(s => s.workspace_id === id && !s.corgi);
    if (!close_contents && (ws.model.count > 0 || held.length)) throw Error("WorkspaceNotEmpty");
    while (ws.model.count) this.close(ws.model.firstPane(ws.model.tabs[0].root));
    for (const c of this.closed.filter(c => c.workspace_id === id)) c.destroy();
    this.closed = this.closed.filter(c => c.workspace_id !== id);
    for (const s of held) s.destroy();
    this.sessions = this.sessions.filter(s => !held.includes(s));
    this.workspaces.items.splice(index, 1);
    // A Corgi prompt conversation goes on in another workspace.
    const home = this.workspaces.items[0]?.id;
    if (home !== undefined) for (const s of this.sessions) if (s.workspace_id === id) s.workspace_id = home;
    this.changed();
  }
}
export function validName(s: string) {
  return !!s && Buffer.byteLength(s) <= 80 && !/[\x00-\x1f\x7f]/.test(s);
}
