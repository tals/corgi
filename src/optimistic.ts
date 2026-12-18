import * as docking from "./docking";
import * as protocol from "./protocol";
import { Order, Pins, equal, live, section, type Target } from "./agent_order";
import { moveBefore } from "./workspace";
import * as workspaceActivity from "./workspace_activity";
import type { Runtime, Workspace } from "./mirror";

/** A change to the mirror showing a command's result before its daemon
 * answers. It's made again after every snapshot until the reply, so it must
 * come out the same whether or not the daemon has made it already. */
export type Edit = (runtime: Runtime) => void;

/** The edit showing `command`, made with the daemon's own steps; null when
 * only the daemon's answer can show it. */
export function edit(command: protocol.CommandInput): Edit | null {
  const request = protocol.command(command as protocol.Command);
  switch (request.op) {
    case "agent.move":
    case "agent.place":
    case "agent.recent": {
      const { workspace, target, before } = request.payload,
        list =
          request.op === "agent.move"
            ? "agent_order"
            : request.op === "agent.place"
              ? "activity_order"
              : "recent_order";
      return runtime => {
        const ws = find(runtime, workspace),
          seed =
            list === "recent_order" && !ws.recent_order.length && ws.agent_order.length ? ws.agent_order : ws[list],
          order = Order.restore(seed);
        order.move(agents(runtime, ws), target, before ?? null);
        ws[list] = order.items;
      };
    }
    case "agent.pin": {
      const { workspace, target, before, pinned } = request.payload;
      return runtime => {
        const ws = find(runtime, workspace),
          targets = agents(runtime, ws),
          pins = Pins.restore(ws.pinned_agents),
          starred = pinned !== false,
          unpinned: Target[] = [];
        if (starred) pins.pin(targets, target, before ?? null);
        else {
          if (pins.has(target)) unpinned.push(target);
          pins.unpin(targets, target);
        }
        // The star is the conversation's, wherever else it's open.
        const mine = conversation(runtime, target);
        if (mine)
          for (const other of targets) {
            if (conversation(runtime, other) !== mine) continue;
            if (starred && !pins.has(other)) pins.pin(targets, other, null);
            else if (!starred) {
              if (pins.has(other)) unpinned.push(other);
              pins.unpin(targets, other);
            }
          }
        ws.pinned_agents = pins.items;
        if (unpinned.length) {
          const seed = !ws.recent_order.length && ws.agent_order.length ? ws.agent_order : ws.recent_order,
            recent = Order.restore(seed);
          for (const item of unpinned) {
            const next =
              recent.without(targets, item).items.find(t => {
                if (pins.has(t) || ws.starting_agents.some(s => equal(s, t))) return false;
                const kind = targetSection(runtime, t);
                return kind !== null && kind !== "working";
              }) ?? null;
            recent.move(targets, item, next);
          }
          ws.recent_order = recent.items;
        }
      };
    }
    case "workspace.move": {
      const { target, before } = request.payload;
      return runtime => {
        // The daemon drops a move that breaks the auto-order groups.
        const items = runtime.workspaces.items.map(workspaceActivity.shown),
          enabled = runtime.workspace_auto_order?.enabled ?? false;
        if (workspaceActivity.moveAllowed(items, target, before, enabled))
          moveBefore(runtime.workspaces.items, target, before);
      };
    }
    case "layout.dock": {
      const q = request.payload;
      return runtime => {
        const ws = find(runtime, q.workspace);
        // Docked, or changed by something else: the daemon's layout stands.
        if (ws.model.revision !== q.expected) return;
        // A new tab or shell gets its id from the daemon, which may differ.
        const next = unused(runtime),
          plan = docking.arrange(ws.model, q.source, q.drop, q.focus, next);
        // Without one it's the daemon's next layout. With one it keeps the
        // revision it was planned on, so nothing planned on its guessed ids
        // passes for the daemon's, and the daemon's layout cancels a drag
        // begun on it.
        if (plan.model.next_id === next) plan.model.revision = BigInt.asUintN(64, q.expected + 1n);
        ws.model = plan.model;
      };
    }
    default:
      return null;
  }
}
/** An id past every pane and tab shown. The daemon numbers them across
 * workspaces, so one only this workspace lacks may be another's pane. */
function unused(runtime: Runtime): number {
  return Math.max(...runtime.workspaces.items.map(ws => docking.nextId(ws.model)), ...runtime.panes.map(p => p.id + 1));
}
/** The conversation `target` shows, as the daemon stars it; null between ones. */
function conversation(runtime: Runtime, target: Target): string | null {
  const agent =
    "pane" in target ? runtime.pane(target.pane)?.agent : runtime.sessions.find(s => s.id === target.headless)?.agent;
  return agent?.provider && agent.session ? `${agent.provider} ${agent.session}` : null;
}
function targetSection(runtime: Runtime, target: Target) {
  if ("pane" in target) {
    const agent = runtime.pane(target.pane)?.agent;
    return agent?.provider ? section(agent.state, agent.attention, agent.paused) : null;
  }
  const s = runtime.sessions.find(s => s.id === target.headless);
  return s ? section(s.state, s.attention, s.agent?.paused === true) : null;
}
function find(runtime: Runtime, id: number): Workspace {
  const ws = runtime.workspaces.items.find(ws => ws.id === id);
  if (!ws) throw Error("NoWorkspace");
  return ws;
}
function agents(runtime: Runtime, ws: Workspace): Target[] {
  return live(
    ws.model,
    runtime.panes,
    runtime.sessions.filter(s => s.workspace === ws.id),
  );
}
