//! Messages an agent through its provider's own channel when one reaches it,
//! or else types the message into its pane and submits it.
import * as viewerNative from "./viewer_native";
import * as errors from "./errors";
import { adapter } from "./providers";
import { microTimestamp } from "./clock";
import type { Runtime, Pane } from "./runtime";
import type { Terminal } from "./pane/terminal";
import type { State } from "./agents";
import type { Delivery, MessageTarget } from "./protocol";
import type { Target } from "./agent_order";
/** How a message reached its agent, which target took it, and whether the agent
 * was mid-turn, so the message waits for, or steers, the turn under way. */
export type Sent = { target: Target; delivery: Delivery; queued: boolean };
const paste_end = "\x1b[201~";
/** The bytes that type `text` into `t`, as a paste when its program asked
 * for bracketed paste. A paste can't end early: `text` loses any
 * end-of-paste sequence. */
export function paste(t: Terminal, text: string) {
  if (!t.bracketed_paste) return text;
  while (text.includes(paste_end)) text = text.replaceAll(paste_end, "");
  return "\x1b[200~" + text + paste_end;
}
/** The bytes that press Enter in `t`, in its program's keyboard protocol. */
export function enter(t: Terminal) {
  return viewerNative.encodeKey(t.handle, { codepoint: 13, mods: {} });
}
/** The pane `target` names, while it shows a live agent. */
function live(r: Runtime, target: { pane: number }): Pane {
  const pane = r.pane(target.pane);
  if (!pane) throw Error("NoAgent");
  if (pane.pending_fork) throw Error("AgentBusy");
  if (!pane.agent().provider) throw Error("NoAgent");
  if (pane.dormant || pane.terminal.exited) throw Error("AgentNotRunning");
  // A shell back at its prompt would run the message as a command.
  if (pane.idleShell()) throw Error("NoAgent");
  return pane;
}
/** Resolves a conversation address to the single live pane or headless session
 * running it. */
function resolve(r: Runtime, target: MessageTarget): Target {
  if (!("conversation" in target)) return target;
  const { provider, session } = target.conversation;
  if (!session) throw Error("AgentNotRunning");
  const matches: Target[] = [];
  for (const p of r.panes) {
    const agent = p.agent();
    if (
      agent.provider === provider &&
      agent.sessionId() === session &&
      !p.pending_fork &&
      !p.dormant &&
      !p.terminal.exited &&
      !p.idleShell()
    )
      matches.push({ pane: p.id });
  }
  for (const s of r.sessions)
    if (!s.corgi && !s.exited && s.provider === provider && s.session === session) matches.push({ headless: s.id });
  if (matches.length === 0) throw Error("AgentNotRunning");
  if (matches.length > 1) throw Error("AmbiguousAgent");
  return matches[0];
}
/** Re-validates `resolved` after an async channel attempt; a conversation
 * target must still be running the same conversation on that pane. */
function recheck(r: Runtime, target: MessageTarget, resolved: { pane: number }): Pane {
  if (!("conversation" in target)) return live(r, resolved);
  const pane = r.pane(resolved.pane);
  if (pane?.pending_fork) throw Error("AgentBusy");
  if (
    !pane ||
    pane.dormant ||
    pane.terminal.exited ||
    pane.idleShell() ||
    pane.agent().provider !== target.conversation.provider ||
    pane.agent().sessionId() !== target.conversation.session
  )
    throw Error("AgentNotRunning");
  return pane;
}
/** Sends `text` to the agent `target` names as a prompt. Typing refuses an
 * agent that is answering a prompt, or whose composer holds a draft. This
 * may run beside other daemon work: it waits on provider channels. */
export async function send(r: Runtime, target: MessageTarget, text: string): Promise<Sent> {
  if (!text.trim()) throw Error("InvalidMessage");
  const resolved = resolve(r, target);
  if ("headless" in resolved) {
    // The Corgi prompt's own sessions are the user's chats, not agents to prompt.
    const session = r.sessions.find(s => s.id === resolved.headless && !s.corgi);
    if (!session) throw Error("NoAgent");
    if (session.exited) throw Error("AgentNotRunning");
    // Before its conversation exists, a prompt would start a second one.
    if (!session.session) throw Error("AgentBusy");
    const queued = busy(session.status());
    session.send({ kind: "prompt", text, session: session.session });
    return { target: resolved, delivery: "message", queued };
  }
  let pane = live(r, resolved);
  const agent = pane.agent(),
    queued = busy(agent.state),
    message = adapter(agent.provider!).message,
    channel =
      message && agent.session.len
        ? await message.channel(agent.sessionId(), microTimestamp() - agent.protocol_at < 5e6, pane.account())
        : null;
  if (channel)
    try {
      await channel(text);
      return { target: resolved, delivery: "message", queued };
    } catch (error) {
      if (!errors.is(error, "MessageUnavailable")) throw error;
    }
  // The pane may have closed, slept or lost its agent meanwhile.
  pane = recheck(r, target, resolved);
  if (pane.agent().state === "blocked") throw Error("AgentBlocked");
  const t = pane.terminal,
    id = pane.id;
  if (r.renames.some(rename => rename.pane === id) || (message?.empty && !message.empty(t))) throw Error("AgentBusy");
  // A trailing newline would submit an empty prompt after it; without a
  // paste, every newline would submit part of the message.
  text = text.replace(/[\r\n]+$/, "");
  if (!t.bracketed_paste && /[\r\n]/.test(text)) throw Error("PasteUnsupported");
  await t.send(paste(t, text) + enter(t));
  return { target: resolved, delivery: "typed", queued };
}
function busy(state: State) {
  return state === "working" || state === "blocked";
}
