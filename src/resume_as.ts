//! "Resume as…": the launcher entries that can continue a pane's
//! conversation, and whether its agent can switch to one now.
import * as launcherConfig from "./launcher_config";
import * as agentOptions from "./agent_options";
import { Row } from "./launch/row";
import { Launch, type Pane, type Runtime } from "./runtime";
import { adapter, validRef, type Provider } from "./providers";
import type { ResumeEntry } from "./protocol";

/** The conversation a pane would continue under another entry. */
export type Conversation = { pane: Pane; provider: Provider; session: string };
type Started = NonNullable<Launch["agent"]>;

/** `p`'s conversation while its agent can switch entries: running and idle,
 * or kept after it failed. Throws why not, by name. */
export function available(p: Pane | null | undefined): Conversation {
  if (!p) throw Error("NoPane");
  if (p.dormant) throw Error("PaneAsleep");
  // A bridge's claim is no agent of the pane's own to restart.
  if (p.detection.claim) throw Error("NoConversation");
  const kept = p.failed(),
    provider = kept ? p.resume_hint.provider : p.agent().provider;
  if (!provider) throw Error("NoConversation");
  if (!adapter(provider).locate) throw Error("ResumeAsUnsupported");
  const session = kept ? p.resume_hint.session.text() : p.agent().sessionId();
  if (!validRef({ id: session })) throw Error("NoConversation");
  // Attached to a job of the agent's background service, or held by one.
  if (p.attached !== null || adapter(provider).launch.attach?.(session, p.account())) throw Error("HeldInBackground");
  if (kept) return { pane: p, provider, session };
  if (p.terminal.exited || p.idleShell()) throw Error("NoConversation");
  if (!idle(p)) throw Error("AgentBusy");
  return { pane: p, provider, session };
}
/** Waiting for the user's next prompt, with nothing open, running or just started. */
function idle(p: Pane): boolean {
  const a = p.agent();
  return (
    a.state === "idle" &&
    a.permission_review === null &&
    a.subagents.running + a.subagents.blocked === 0 &&
    !a.subagents.waiting &&
    !a.paused &&
    !a.compacting &&
    p.ghost === null &&
    !p.pending_fork
  );
}
/** The entries `p`'s agent started as: its account and settings; none
 * when nothing matches, as for an agent started by hand. */
export function currentEntries(r: Runtime, p: Pane, all = launcherConfig.catalog(r)): launcherConfig.Agent[] {
  const started = p.launch?.agent;
  if (!started) return [];
  const account = p.account();
  return all.filter(
    a =>
      a.provider === started.provider &&
      a.account === account &&
      same(Launch.in(a.provider, a.account, a.yolo, a.options).agent!, started),
  );
}
const list = (v: readonly unknown[] | undefined) => JSON.stringify(v ?? []);
function same(a: Started, b: Started): boolean {
  return (
    (a.model ?? "") === (b.model ?? "") &&
    (a.effort ?? null) === (b.effort ?? null) &&
    !!a.yolo === !!b.yolo &&
    list(a.args) === list(b.args) &&
    list(a.env) === list(b.env)
  );
}
/** The catalog, and its entries of `c`'s agent shown in its pane's
 * workspace launcher, other than the current ones and those that would
 * fork it, in launcher order. */
function candidates(r: Runtime, c: Conversation) {
  const ws = r.workspaces.owner(c.pane.id);
  if (!ws) throw Error("NoPane");
  if (elsewhere(r, c)) throw Error("ConversationElsewhere");
  const all = launcherConfig.catalog(r),
    current = new Set(currentEntries(r, c.pane, all).map(a => a.row)),
    rows = new Map(all.map(a => [a.row, a]));
  const shown = launcherConfig
    .arrange(r, ws.id)
    .flatMap(row => rows.get(row) ?? [])
    .filter(
      a =>
        a.provider === c.provider &&
        a.launcher &&
        !Row.hiddenIn(ws.launcher_hidden, a.row, a) &&
        !current.has(a.row) &&
        !forks(c.provider, a),
    );
  return { all, shown };
}
/** Whether `a`'s flags resume `provider`'s conversation into a copy instead
 * of continuing it. Flags that don't parse fail the switch as they fail a start. */
function forks(provider: Provider, a: launcherConfig.Agent): boolean {
  try {
    return !!adapter(provider).launch.forks?.(agentOptions.args(a.options.flags));
  } catch {
    return false;
  }
}
/** Whether another pane or a session runs `c`'s conversation, as one resumed
 * from history while a pane kept after its agent failed still shows it. */
function elsewhere(r: Runtime, c: Conversation): boolean {
  const actor = r.conversations.find(c.provider, c.session);
  return (
    !!actor &&
    (r.panes.some(o => o !== c.pane && o.attachment.actor === actor && !o.dormant && !o.terminal.exited) ||
      r.sessions.some(s => !s.exited && s.members.includes(actor)))
  );
}
const finds = (c: Conversation, account: string) => !!adapter(c.provider).locate?.(c.session, account);
/** The entries that can continue `c`, as the list shows them. */
export function entries(r: Runtime, c: Conversation): ResumeEntry[] {
  const { all, shown } = candidates(r, c),
    found = new Map<string, boolean>();
  // Clones share their account's folders: look in each account once.
  const holds = (account: string) => {
    if (!found.has(account)) found.set(account, finds(c, account));
    return found.get(account)!;
  };
  return shown
    .filter(a => holds(a.account))
    .map(a => ({
      row: a.row,
      name: a.name || a.label,
      account: all.find(n => n.row === Row.of(c.provider, a.account))?.label ?? a.account,
      model: a.model_name ?? a.options.model ?? "",
      yolo: a.yolo,
    }));
}
/** The entry `row` names, while it can still continue `c`. */
export function entry(r: Runtime, c: Conversation, row: string): launcherConfig.Agent {
  const found = candidates(r, c).shown.find(a => a.row === row);
  if (!found) throw Error("EntryGone");
  if (!finds(c, found.account)) throw Error("ConversationNotFound");
  return found;
}
