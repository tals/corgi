//! One daemon as the viewer sees it: what it reported, what's selected
//! there, the connection its requests take, and what this viewer keeps
//! about its workspaces and panes. A controller lists every machine's
//! workspaces and shows one machine's panes at a time.
import { Runtime, type Transport } from "./mirror";
import { State as Navigation } from "./navigation";
import type * as launcherResume from "./launcher_resume";
import type { Target as OrderTarget } from "./agent_order";
import type { Provider } from "./providers";
import type { Profile } from "./agent_profiles";
import * as launcherData from "./launcher_data";
import { Tasks } from "./tasks";
import type * as protocol from "./protocol";
import type { WorkspaceEntry } from "./sidebar";
import * as worktreeAgents from "./worktree_agents";
import type { Forwards } from "./port_forwards";

/** A conversation a pane stopped running, and when, in seconds. */
export interface Stopped {
  provider: Provider;
  session: string;
  at: number;
}
/** Whether what waiting control `seq` names is there, as the daemon said
 * when asked at `at`, in `performance.now()` time. */
export interface ControlCheck {
  seq: bigint;
  state: "asking" | "there" | "gone";
  at: number;
}
/** Where to go on a machine once it's shown: a workspace, or an agent. */
export type Focus = { workspace: number } | OrderTarget;
/** How a machine's connection stands, as its sidebar rows say. */
export interface Presence {
  online: boolean;
  link_quality: WorkspaceEntry["link_quality"];
  connecting: boolean;
  /** Retries have stopped: it failed or is incompatible, and waits for you. */
  stopped: boolean;
  connection_status: WorkspaceEntry["connection_status"];
  /** Why it isn't online. */
  description: string;
  /** Its rows from the last time it answered, until it does this session. */
  cached: WorkspaceEntry<number>[];
  /** It has answered at some point, so rows name their machine. */
  seen: boolean;
  /** Its cached rows came from a daemon since replaced; their ids name
   * nothing on the new one. */
  stale: boolean;
}
/** A remote machine's saved agents, as its daemon last listed them. Its
 * launcher lists these; a local viewer reads its own. */
export class Profiles {
  inventory_revision = 0;
  list: Profile[] = [];
  data = launcherData.empty();
  loaded = false;
  read = false;
  reading = false;
  generation = 0;
  /** When to ask again after a read failed. */
  retry_at = 0;
  invalidate(): void {
    this.generation++;
    this.loaded = false;
    this.read = false;
    this.retry_at = 0;
  }
  /** Whether to ask now: once at first, then `again`, as each launcher opens. */
  due(again: boolean, now: number): boolean {
    return !this.reading && now >= this.retry_at && (again || !this.read);
  }
}
let next_machine_id = 1;
/** Resets machine IDs between pooled test viewer sessions. */
export function resetIds(): void {
  next_machine_id = 1;
}
export class Machine {
  /** Identity within this viewer process, kept across reconnects and never reused. */
  readonly id = next_machine_id++;
  order_scope = "";
  collapsed = false;
  runtime = new Runtime();
  navigation = new Navigation();
  /** Work handed to this daemon; see tasks.ts. */
  readonly tasks: Tasks;
  /** Told when a task fails or settles: the controller showing the machine. */
  failed: (error: unknown) => void = () => {};
  settled: () => void = () => {};
  /** This viewer's id on the daemon, and the last control taken from it. */
  viewer_id = 0;
  last_control = 0n;
  /** Controls that came before the session showing what they name, from the
   * first; and what the daemon said, asked after the first came, of whether
   * what it names is there. */
  waiting_controls: protocol.Wire<protocol.Control[]> = [];
  control_check: ControlCheck | null = null;
  /** Links point at the daemon's machine: its sidebar's port links are shown,
   * not opened here. A pane's link opens here, forwarded if it's to localhost. */
  remote_links = false;
  /** Its loopback ports forwarded here; none for this computer. */
  forwards: Forwards | null = null;
  /** Whether hovering/opening localhost links reserves and rewrites them for a
   * local desktop browser (false on headless Linux or SSH viewers). */
  link_forwards = true;
  /** The Corgi the daemon runs, as its hello said: what its panes run Corgi as. */
  executable = "";
  /** Workspace ids whose group is folded in the grouped "All" list. */
  folded_groups: number[] = [];
  /** Its worktree groups' folds, and the worktree being browsed. */
  worktree_agents = new worktreeAgents.State();
  /** Panes marked unread from the agent menu, each with whether it had
   * focus when last shown. Showing one doesn't read it until focus moves
   * onto it, it takes input, or it leaves view. */
  marked_unread = new Map<number, boolean>();
  remembered_names = new Map<number, string>();
  /** The folder the last workspace made from the New workspace dialog went
   * in, where that dialog next browses this machine; null until one is. */
  new_workspace_folder: string | null = null;
  /** Conversations panes run, and recent ones that stopped, with when. */
  running: launcherResume.Open[] = [];
  stopped: Stopped[] = [];
  profiles = new Profiles();
  /** A remote machine's home folder, as its daemon last said; "" until then. */
  home = "";
  /** Current round-trip latency baseline in ms; 0 on this machine or until measured. */
  latency: () => number = () => 0;
  /** `ms` measured past this machine's current round-trip latency. */
  timeout(ms: number): number {
    return ms + Math.max(0, this.latency());
  }
  /** Whether `runtime.tricks` came over the connection as it is now: false
   * from a drop until the next sync brings the daemon's drawings again. */
  tricks_current = true;
  presence: () => Presence = () => ({
    online: true,
    link_quality: null,
    connecting: false,
    stopped: false,
    connection_status: null,
    description: "",
    cached: [],
    seen: false,
    stale: false,
  });
  constructor(
    public connection: Transport,
    readonly name = "local",
    /** Another computer's daemon, over SSH. */
    readonly remote = false,
  ) {
    this.tasks = new Tasks(
      () => this.connection,
      error => this.failed(error),
      () => this.settled(),
    );
  }
  /** Drops what a daemon reported, once another has replaced it: its ids
   * mean nothing to the new one. */
  forget(): void {
    this.runtime.destroy();
    this.runtime = new Runtime();
    this.navigation = new Navigation();
    this.viewer_id = 0;
    this.last_control = 0n;
    this.waiting_controls = [];
    this.control_check = null;
    this.folded_groups = [];
    this.worktree_agents = new worktreeAgents.State();
    this.marked_unread.clear();
    this.remembered_names.clear();
    this.running = [];
    this.stopped = [];
    this.profiles = new Profiles();
  }
}
