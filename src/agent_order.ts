import type { Model } from "./layout";
export type Target = { pane: number } | { headless: number };
/** A workspace's agents as its orders place them: its panes tab by tab, then
 * its headless agents. `panes` may hold other workspaces' panes. */
export function live(
  model: Model,
  panes: readonly { id: number }[],
  headless: readonly { id: number }[],
  out: Target[] = [],
): Target[] {
  out.length = 0;
  const tabs: Target[][] = Array.from({ length: model.count }, () => []);
  for (const p of panes) {
    const tab = model.tabForPane(p.id);
    if (tab !== null) tabs[tab].push({ pane: p.id });
  }
  for (const targets of tabs) out.push(...targets);
  for (const s of headless) out.push({ headless: s.id });
  return out;
}
/** An agent's key in per-agent maps: `pane:N` or `headless:N`. */
export function key(target: Target): string {
  return "pane" in target ? `pane:${target.pane}` : `headless:${target.headless}`;
}
/** The target a `key` spells, or null. */
export function parse(value: string): Target | null {
  const match = /^(pane|headless):([1-9][0-9]*)$/.exec(value),
    id = Number(match?.[2]);
  if (!match || id > 0xffffffff) return null;
  return match[1] === "pane" ? { pane: id } : { headless: id };
}
/** The agent list's activity sections, in the order it shows them. */
export type Section = "starred" | "working" | "ready" | "idle" | "done";
/** The section an agent's state puts it in. One waiting on the user, or
 * paused until its background work wakes it, is still at work; its row says so. */
export function section(state: string, attention: string, paused = false): Exclude<Section, "starred"> {
  if (state === "done") return "done";
  // Startup has no work yet; the daemon holds new agents in working until their first prompt.
  if (state === "working" || state === "blocked" || attention === "needs_input" || paused) return "working";
  if (attention === "finished") return "ready";
  return "idle";
}
export const equal = (a: Target, b: Target) =>
  "pane" in a && "pane" in b ? a.pane === b.pane : "headless" in a && "headless" in b && a.headless === b.headless;
export function index(targets: Target[], target: Target) {
  const i = targets.findIndex(t => equal(t, target));
  return i < 0 ? null : i;
}
export function rank(t: Target[], x: Target) {
  return index(t, x) ?? t.length;
}
export class Order {
  items: Target[] = [];
  get len() {
    return this.items.length;
  }
  slice() {
    return this.items.slice();
  }
  static restore(t: Target[]) {
    if (t.some((x, i) => !("pane" in x ? x.pane : x.headless) || index(t.slice(0, i), x) !== null))
      throw Error("InvalidAgentOrder");
    const o = new Order();
    o.items = structuredClone(t);
    return o;
  }
  without(live: Target[], target: Target) {
    const o = new Order();
    for (const x of [...this.items, ...live])
      if (index(live, x) !== null && !equal(x, target) && index(o.items, x) === null) o.items.push(x);
    return o;
  }
  move(live: Target[], target: Target, before: Target | null) {
    if (index(live, target) === null) throw Error("NoAgent");
    if (before) {
      if (index(live, before) === null) throw Error("InvalidDestination");
      if (equal(target, before)) return;
    }
    const next = this.without(live, target);
    next.items.splice(before ? index(next.items, before)! : next.len, 0, target);
    this.items = next.items;
  }
  /** Puts `target` first. */
  raise(live: Target[], target: Target) {
    if (index(live, target) === null) throw Error("NoAgent");
    this.items = [target, ...this.without(live, target).items];
  }
  has(target: Target) {
    return index(this.items, target) !== null;
  }
  moveAfter(live: Target[], target: Target, other: Target) {
    const n = this.without(live, target),
      i = index(n.items, other);
    if (i === null) throw Error("InvalidDestination");
    this.move(live, target, n.items[i + 1] ?? null);
  }
}
/** The agents a workspace pins above its activity sections, in the order
 * they were put there. Pins of agents that are gone drop out on the next change. */
export class Pins {
  items: Target[] = [];
  slice() {
    return this.items.slice();
  }
  has(target: Target) {
    return index(this.items, target) !== null;
  }
  static restore(t: Target[]) {
    const p = new Pins();
    p.items = Order.restore(t).items;
    return p;
  }
  /** The live pins other than `target`. */
  private without(live: Target[], target: Target) {
    return this.items.filter(x => index(live, x) !== null && !equal(x, target));
  }
  /** Pins `target` first among the workspace's stars. */
  raise(live: Target[], target: Target) {
    if (index(live, target) === null) throw Error("NoAgent");
    this.items = [target, ...this.without(live, target)];
  }
  /** Pins `target` just above the pinned `before`; with `before` null, a new
   * pin goes first and an existing pin moves last. */
  pin(live: Target[], target: Target, before: Target | null) {
    if (index(live, target) === null) throw Error("NoAgent");
    const pinned = this.has(target);
    // Above itself: a pinned agent stays put; one not pinned yet goes first.
    if (before && equal(target, before)) {
      if (pinned) return;
      before = null;
    }
    const next = this.without(live, target);
    const at = before ? index(next, before) : pinned ? next.length : 0;
    if (at === null) throw Error("InvalidDestination");
    next.splice(at, 0, target);
    this.items = next;
  }
  unpin(live: Target[], target: Target) {
    this.items = this.without(live, target);
  }
  /** Pins `target` right below `other`, when `other` is pinned. */
  pinAfter(live: Target[], target: Target, other: Target) {
    if (index(live, target) === null) throw Error("NoAgent");
    const next = this.without(live, target),
      i = index(next, other);
    if (i === null) return;
    next.splice(i + 1, 0, target);
    this.items = next;
  }
}
