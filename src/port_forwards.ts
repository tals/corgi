//! Forwards another machine's loopback ports to this computer, so a link to
//! localhost there opens here. The pointer resting on such a link reserves a
//! port here, and Corgi draws the link pointing at it, so the host terminal's
//! own Cmd+click opens it forwarded.
//!
//! A reservation holds nothing on the machine until a request or a click
//! realizes it. Until then it isn't listed, gives its port up to any forward
//! that wants it, and expires a while after the pointer leaves its link.
//! Connections go over the machine's `Link`, which its transport provides.
//! Realized forwards last as long as the viewer, with an idle timeout for
//! automatic browser callbacks.
import { createServer, connect, type AddressInfo, type Server, type Socket } from "node:net";
import type { Readable, Writable } from "node:stream";
import * as errors from "./errors";

/** Why a connection couldn't reach the port: nothing took it there, the
 * machine's SSH server doesn't forward, or the machine couldn't be reached. */
export type Failure = "refused" | "prohibited" | "unreachable";
/** One connection's way to the machine's port. `done` settles once it's
 * over, with what stopped it reaching the port, if anything did. */
export interface Channel {
  input: Writable;
  output: Readable;
  done: Promise<Failure | null>;
  close(): void;
}
/** A transport's way to ports on one machine. */
export interface Link {
  /** Readies the way before the first connection, such as one that must
   * log in, so a browser's first handful don't each start it. Throws
   * "MachineUnreachable" when it can't, and gives up once `signal` aborts. */
  prepare(signal: AbortSignal): Promise<void>;
  /** A connection to `host`:`port` as the machine resolves them. */
  dial(host: string, port: number): Channel;
}
/** A port on the machine, as its link dials it there. */
export interface Target {
  host: string;
  port: number;
}
export interface Forward extends Target {
  /** The port on this computer's loopback. */
  local: number;
  /** The link it was made for, or the last one opened through Corgi (a
   * click, or a pane program's BROWSER), pointing here: what the card opens
   * again. A Cmd+click the terminal handles itself isn't seen. */
  url: string;
  /** Connections open now. */
  open: number;
  /** Set when the last connection couldn't reach the port. */
  failure: Failure | null;
  /** A request or a click made it real: it's listed, and kept. */
  realized: boolean;
}
export interface AddOptions {
  /** Host on the remote machine; defaults to "localhost". */
  host?: string;
  /** Explicit local port requested by the user: fails with "PortUnavailable" if it can't be bound. */
  local?: number | null;
  /** Suggested local port to try first when `local` isn't explicit; falls back to auto if taken meanwhile. */
  preferred?: number | null;
  /** Scheme for a newly created forward's URL; defaults to "https" for 443, else "http". */
  scheme?: "http" | "https";
  /** Suppresses `onRealized` notifications (used when restoring saved forwards at startup). */
  silent?: boolean;
}
export interface Added {
  forward: Forward;
  /** True when the remote port was already forwarded to the same local port. */
  existed: boolean;
  /** Previous local port when an existing forward was moved to a new local port. */
  moved_from: number | null;
}
export interface Suggestion {
  /** The remote port this suggestion is for. */
  port: number;
  /** The local port we will use, or null when an explicit custom local port isn't free. */
  local: number | null;
  /** Why this local port was chosen:
   * - "same": matches the requested port (or custom local port) and is free
   * - "busy": the default local port is taken, so `local` is the fallback we'll use
   * - "existing": `port` is already forwarded on this machine to `local`
   * - "conflict": the user's explicit custom local port is unavailable */
  state: "same" | "busy" | "existing" | "conflict";
  /** Whether `port` is already forwarded on this machine. */
  exists: boolean;
  /** Existing local port when `exists` is true. */
  existing_local: number | null;
}
/** Whether `port` is a valid TCP port number (1–65535). */
export function validPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}
/** A browser opens a handful at a time; past this, something is looping. */
const channel_limit = 64;
/** A port on this computer that takes connections is in use, whoever bound it. */
const probe_ms = 300;
/** An unrealized reservation lasts this long after the pointer leaves its link. */
export const reserved_ms = 60_000;
/** An automatic callback forward expires after this long without traffic. */
const callback_idle_ms = 5 * 60_000;
/** A used callback forward gives its port back sooner after its last connection closes. */
const callback_grace_ms = 60_000;
/** The way to the machine is checked again before connections this long
 * after it was last readied: an idle SSH master goes after ten minutes. */
const ready_ms = 60_000;
/** A pointer at rest keeps its link's reservation this long after it last moved. */
export const hover_ms = 5 * 60_000;

function loopback(parsed: URL): Target | null {
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  const name = parsed.hostname.toLowerCase();
  const local =
    name === "localhost" ||
    name.endsWith(".localhost") ||
    /^127\.\d+\.\d+\.\d+$/.test(name) ||
    ["[::1]", "0.0.0.0", "[::]"].includes(name);
  if (!local) return null;
  const port = parsed.port ? Number(parsed.port) : parsed.protocol === "https:" ? 443 : 80;
  // localhost reaches a server on either loopback, whichever the link named.
  return { host: /^127\./.test(name) && name !== "127.0.0.1" ? name : "localhost", port };
}
function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}
/** The machine's port a link points at, when it's on the machine's own
 * loopback: localhost and its subdomains, 127.0.0.0/8, ::1, or a wildcard
 * address servers print, such as 0.0.0.0. */
export function target(url: string): Target | null {
  const parsed = parse(url);
  return parsed && loopback(parsed);
}
/** `url` pointing at `port` on this computer's loopback. Only its host and
 * port change, spliced into the text: the rest stays as the machine wrote it,
 * not as a URL parser would write it again. */
export function rewrite(url: string, port: number, ipv6: boolean): string {
  const authority = /^(https?:\/\/(?:[^/?#@]*@)?)(\[[^\]]*\]|[^:/?#]*)(?::\d*)?/i.exec(url);
  if (!authority) return url;
  const name = authority[2].toLowerCase(),
    host =
      name === "0.0.0.0" || name === "[::]"
        ? "localhost"
        : /^127\./.test(name) || (name === "[::1]" && !ipv6)
          ? "127.0.0.1"
          : authority[2];
  return `${authority[1]}${host}:${port}${url.slice(authority[0].length)}`;
}
/** Ports browsers refuse to connect to, as Chromium lists them. */
const restricted = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110,
  111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532,
  540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061,
  6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
]);
function answers(host: string, port: number): Promise<boolean> {
  return new Promise(resolve => {
    const socket = connect({ host, port });
    const done = (taken: boolean) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(taken);
    };
    const timer = setTimeout(() => done(false), probe_ms);
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}
/** Takes a listener's connections, from the moment it listens. */
type Accept = (socket: Socket) => void;
function listen(host: string, port: number, accept: Accept): Promise<Server> {
  return new Promise((resolve, reject) => {
    // Each side ends on its own: a request sent, its reply still on the way.
    const server = createServer({ allowHalfOpen: true }, accept);
    server.once("error", reject);
    server.listen({ host, port, exclusive: true }, () => {
      server.off("error", reject);
      resolve(server);
    });
  });
}
async function optional(host: string, port: number, accept: Accept): Promise<Server[]> {
  try {
    return [await listen(host, port, accept)];
  } catch {
    return [];
  }
}
function closeServer(server: Server): Promise<void> {
  return new Promise(resolve => server.close(() => resolve()));
}
/** Whether `port` on this computer's loopback can be claimed without disturbing
 * any realized forward (other than `ignore`) or another process. */
async function portFree(port: number, ignore: Entry | null = null): Promise<boolean> {
  if (!validPort(port)) return false;
  const holder = held.get(port);
  if (holder) return !holder.entry.forward.realized || holder.entry === ignore;
  for (const address of ["127.0.0.1", "::1"]) if (await answers(address, port)) return false;
  try {
    const server = await listen("127.0.0.1", port, socket => socket.destroy());
    await closeServer(server);
    return true;
  } catch {
    return false;
  }
}
/** Picks a free ephemeral port on this computer's loopback without keeping it bound. */
async function ephemeralPort(): Promise<number | null> {
  try {
    const server = await listen("127.0.0.1", 0, socket => socket.destroy());
    const port = (server.address() as AddressInfo).port;
    await closeServer(server);
    return port;
  } catch {
    return null;
  }
}
/** Listeners on both loopbacks on `port`, unless something here answers
 * there or a realized forward holds it. A port an unrealized reservation
 * holds is up for grabs. IPv6 is best effort. */
async function claim(port: number, accept: Accept): Promise<Server[] | null> {
  const holder = held.get(port);
  if (holder?.entry.forward.realized) return null;
  if (holder) holder.forwards.drop(holder.entry);
  for (const address of ["127.0.0.1", "::1"]) if (await answers(address, port)) return null;
  try {
    return [await listen("127.0.0.1", port, accept), ...(await optional("::1", port, accept))];
  } catch {
    return null;
  }
}
/** Listeners for `preferred` (when given), else the machine's port here when
 * it's free, else the next one up, else one the system picks. */
async function bind(wanted: number, accept: Accept, preferred: number | null = null): Promise<Server[]> {
  const candidates: number[] = [];
  if (preferred !== null && validPort(preferred)) candidates.push(preferred);
  for (const port of [wanted, wanted + 1]) {
    if (port > 65535 || (port !== wanted && restricted.has(port))) continue;
    if (!candidates.includes(port)) candidates.push(port);
  }
  for (const port of candidates) {
    const servers = await claim(port, accept);
    if (servers) return servers;
  }
  const v4 = await listen("127.0.0.1", 0, accept);
  return [v4, ...(await optional("::1", (v4.address() as AddressInfo).port, accept))];
}

interface Entry {
  forward: Forward;
  servers: Server[];
  ipv6: boolean;
  /** True once an explicit link click supplied a concrete URL for this forward. */
  custom_url: boolean;
  /** When it expires, unrealized. */
  until: number;
  /** Callback expiry, including whether the current connections have carried traffic. */
  callback: { until: number; used: boolean } | null;
  sockets: Set<Socket>;
  channels: Set<Channel>;
  /** Incremented whenever this entry is retargeted to a new remote port. */
  epoch: number;
}
const key = (entry: Entry) => `${entry.forward.host}:${entry.forward.port}`;
/** The local ports this viewer's forwards hold, whichever machine's. */
const held = new Map<number, { forwards: Forwards; entry: Entry }>();

/** One machine's forwards and reservations. */
export class Forwards {
  private entries: Entry[] = [];
  private pending = new Map<string, Promise<Entry>>();
  private prepared: { done: Promise<void>; at: number } | null = null;
  private stopping = new AbortController();
  /** The link under the pointer, and its port's reservation, which doesn't
   * expire while the pointer moved lately: one that left the window from the
   * link stops holding it. */
  private hovered: string | null = null;
  private hovering: string | null = null;
  private moved_at = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  /** Told when a forward or reservation comes, goes, or its connections change. */
  onChange: () => void = () => {};
  /** Told when a forward is realized, by a click or a request. */
  onRealized: (forward: Forward) => void = () => {};
  constructor(
    private readonly link: Link,
    private readonly clock: () => number = Date.now,
  ) {}
  /** Realized forwards, in the order they were made. */
  get list(): Forward[] {
    return this.entries.filter(entry => entry.forward.realized).map(entry => entry.forward);
  }
  /** `url` pointing at its port's reservation here, once there is one. */
  local(url: string): string | null {
    const wanted = target(url),
      entry = wanted && this.find(wanted);
    return entry ? rewrite(url, entry.forward.local, entry.ipv6) : null;
  }
  /** Where the host terminal's Cmd+click on `url` goes: itself, or for a
   * link to the machine's loopback, its reservation here once there is one. */
  opens(url: string): string | null {
    return target(url) ? this.local(url) : url;
  }
  /** The pointer is on `url`, or on no link: a reservation lasts while it
   * stays, and for a while after. */
  hover(url: string | null, moved = true): void {
    if (url === this.hovered) {
      if (!moved) {
        // Another forward may have taken its port: reserved again while the pointer's hold lasts.
        if (url !== null && this.clock() - this.moved_at < hover_ms && target(url) && !this.local(url))
          this.reserve(url);
        return;
      }
      this.moved_at = this.clock();
      // A move within the link brings back a reservation that ran out while the pointer rested.
      if (url !== null) this.reserve(url);
      return;
    }
    this.moved_at = this.clock();
    const left = this.hovering,
      now = this.clock(),
      at = url === null ? null : target(url);
    this.hovered = url;
    this.hovering = at && `${at.host}:${at.port}`;
    for (const entry of this.entries)
      if (key(entry) === left && left !== this.hovering) entry.until = Math.max(entry.until, now + reserved_ms);
    if (url !== null) this.reserve(url);
    this.arm();
  }
  /** Reserves the port of a link the pointer rests on. */
  reserve(url: string): void {
    const wanted = target(url);
    if (wanted) void this.ensure(wanted, url, false).catch(() => {});
  }
  /** Prepares a browser link. If its callback port is busy, open as written
   * without forwarding. Null means the outer link opens as written. */
  async open(url: string, callback?: string): Promise<string | null> {
    if (callback !== undefined) {
      try {
        await this.openPort(callback, true);
      } catch (error) {
        if (errors.is(error, "PortTaken")) return null;
        throw error;
      }
    }
    return this.openPort(url, false);
  }
  private async openPort(url: string, exact: boolean): Promise<string | null> {
    const wanted = target(url);
    if (!wanted) return null;
    const entry = await this.ensure(wanted, url, exact);
    const callback = exact && (!entry.forward.realized || entry.callback !== null);
    if (callback) entry.callback = { until: this.clock() + callback_idle_ms, used: false };
    entry.forward.url = rewrite(url, entry.forward.local, entry.ipv6);
    entry.custom_url = true;
    this.realize(entry);
    if (callback) this.arm();
    this.onChange();
    return entry.forward.url;
  }
  /** Updates a manual forward's synthesized root URL scheme once the remote
   * port tracker identifies HTTP vs HTTPS; explicit clicked URLs stay untouched. */
  setScheme(forward: Forward, scheme: "http" | "https"): void {
    const entry = this.entries.find(e => e.forward === forward);
    if (!entry || entry.custom_url) return;
    const prefix = `${scheme}://`;
    if (entry.forward.url.startsWith(prefix)) return;
    entry.forward.url = prefix + entry.forward.url.replace(/^https?:\/\//i, "");
    this.onChange();
  }
  /** Predicts which local port forwarding `port` (or explicit `custom`) will use,
   * without binding or disturbing any existing forward. When `editing` is given,
   * its own local port is treated as available and colliding with a *different*
   * existing forward on `port` reports a conflict. */
  async suggest(port: number, custom: number | null = null, editing: Forward | null = null): Promise<Suggestion> {
    if (this.closed || !validPort(port) || (custom !== null && !validPort(custom)))
      return { port, local: null, state: "conflict", exists: false, existing_local: null };
    const editingEntry = editing ? (this.entries.find(e => e.forward === editing) ?? null) : null;
    const host = editingEntry?.forward.host ?? "localhost";
    const existing = this.find({ host, port });
    const realized = existing?.forward.realized ? existing : null;
    const other = realized && realized !== editingEntry ? realized : null;
    if (editingEntry && other)
      return { port, local: null, state: "conflict", exists: true, existing_local: other.forward.local };
    const exists = realized !== null && realized !== editingEntry;
    const existing_local = exists ? realized!.forward.local : null;
    const ignore = editingEntry ?? realized;
    if (custom !== null) {
      if (!editingEntry && realized && realized.forward.local === custom)
        return { port, local: custom, state: "existing", exists, existing_local };
      if (await portFree(custom, ignore)) return { port, local: custom, state: "same", exists, existing_local };
      return { port, local: null, state: "conflict", exists, existing_local };
    }
    if (!editingEntry && realized)
      return { port, local: realized.forward.local, state: "existing", exists, existing_local };
    if (await portFree(port, editingEntry)) return { port, local: port, state: "same", exists, existing_local };
    const next = port + 1;
    if (next <= 65535 && !restricted.has(next) && (await portFree(next, editingEntry)))
      return { port, local: next, state: "busy", exists, existing_local };
    const fallback = await ephemeralPort();
    return { port, local: fallback, state: fallback !== null ? "busy" : "conflict", exists, existing_local };
  }
  /** Manually forwards `port` on the remote machine, using `options.local`
   * when given or picking the default/next free local port. Moving an existing
   * forward to a new explicit local port keeps the old one if the new port is busy. */
  async add(port: number, options: AddOptions = {}): Promise<Added> {
    if (!validPort(port)) throw Error("InvalidPort");
    const explicit = options.local ?? null;
    if (explicit !== null && !validPort(explicit)) throw Error("InvalidPort");
    if (this.closed) throw Error("ForwardsClosed");
    const host = options.host ?? "localhost",
      wanted: Target = { host, port },
      scheme = options.scheme ?? (port === 443 ? "https" : "http"),
      entryKey = `${host}:${port}`;
    // Serialize against any in-flight reservation, creation, or move for the same remote port.
    while (this.pending.has(entryKey)) {
      await this.pending.get(entryKey)!.catch(() => {});
      if (this.closed) throw Error("ForwardsClosed");
    }
    const existing = this.find(wanted);
    if (existing?.forward.realized) {
      if (explicit === null || explicit === existing.forward.local) {
        existing.callback = null;
        return { forward: existing.forward, existed: true, moved_from: null };
      }
      const moving = this.moveRealized(existing, explicit);
      const pending = moving.then(() => existing);
      this.pending.set(entryKey, pending);
      void pending
        .catch(() => {})
        .finally(() => {
          if (this.pending.get(entryKey) === pending) this.pending.delete(entryKey);
        });
      return moving;
    }
    if (
      existing &&
      ((explicit === null && (options.preferred == null || options.preferred === existing.forward.local)) ||
        explicit === existing.forward.local)
    ) {
      existing.forward.url = `${scheme}://localhost:${existing.forward.local}/`;
      existing.custom_url = false;
      this.realize(existing, options.silent);
      return { forward: existing.forward, existed: false, moved_from: null };
    }
    const baseUrl = `${scheme}://localhost:${port}/`;
    const creating = this.createManual(wanted, baseUrl, explicit, options.preferred ?? null, existing, options.silent);
    const pending = creating.then(r => r.entry);
    this.pending.set(entryKey, pending);
    void pending
      .catch(() => {})
      .finally(() => {
        if (this.pending.get(entryKey) === pending) this.pending.delete(entryKey);
      });
    const { entry, existed, moved_from } = await creating;
    return { forward: entry.forward, existed, moved_from };
  }
  /** Edits an existing forward's remote port and/or local port in place,
   * preserving its listener when the local port doesn't change and keeping the
   * old forward untouched if the new port cannot be bound. */
  async edit(forward: Forward, port: number, options: AddOptions = {}): Promise<Added> {
    if (!validPort(port)) throw Error("InvalidPort");
    const explicit = options.local ?? null;
    if (explicit !== null && !validPort(explicit)) throw Error("InvalidPort");
    if (this.closed) throw Error("ForwardsClosed");
    const host = forward.host,
      newKey = `${host}:${port}`,
      scheme = options.scheme ?? (port === 443 ? "https" : "http");
    while (this.pending.has(`${host}:${forward.port}`) || this.pending.has(newKey)) {
      const wait = this.pending.get(`${host}:${forward.port}`) ?? this.pending.get(newKey)!;
      await wait.catch(() => {});
      if (this.closed) throw Error("ForwardsClosed");
    }
    const oldKey = `${host}:${forward.port}`;
    const entry = this.entries.find(e => e.forward === forward);
    if (!entry || !entry.forward.realized) return this.add(port, { ...options, host });
    const other = this.find({ host, port });
    if (other && other !== entry && other.forward.realized) throw Error("PortAlreadyForwarded");
    const task = this.editEntry(
      entry,
      port,
      explicit,
      options.preferred ?? null,
      scheme,
      other !== entry ? other : null,
    );
    const pending = task.then(() => entry);
    this.pending.set(oldKey, pending);
    this.pending.set(newKey, pending);
    void pending
      .catch(() => {})
      .finally(() => {
        if (this.pending.get(oldKey) === pending) this.pending.delete(oldKey);
        if (this.pending.get(newKey) === pending) this.pending.delete(newKey);
      });
    return task;
  }
  private async editEntry(
    entry: Entry,
    port: number,
    explicit: number | null,
    preferred: number | null,
    scheme: "http" | "https",
    replace: Entry | null,
  ): Promise<Added> {
    const sameRemote = port === entry.forward.port;
    let sameLocal: boolean;
    if (explicit !== null) sameLocal = explicit === entry.forward.local;
    else if (preferred !== null) sameLocal = preferred === entry.forward.local;
    else
      sameLocal =
        port === entry.forward.local ||
        (port + 1 <= 65535 &&
          !restricted.has(port + 1) &&
          !(await portFree(port, entry)) &&
          port + 1 === entry.forward.local);
    if (this.closed || !this.entries.includes(entry)) throw Error("ForwardsClosed");
    if (replace && this.entries.includes(replace) && replace.forward.realized) throw Error("PortAlreadyForwarded");
    if (sameLocal) {
      entry.callback = null;
      if (sameRemote) return { forward: entry.forward, existed: true, moved_from: null };
      // Keeping the same local listener while changing only the remote port: zero EADDRINUSE risk.
      if (replace && this.entries.includes(replace) && !replace.forward.realized) this.drop(replace);
      const oldPort = entry.forward.port;
      this.retarget(entry, port, scheme);
      entry.forward.url = rewrite(entry.forward.url, entry.forward.local, entry.ipv6);
      this.onChange();
      return { forward: entry.forward, existed: oldPort === port, moved_from: null };
    }
    let ready = false;
    const accept: Accept = socket => (ready ? this.carry(entry, socket) : socket.destroy());
    const servers = explicit !== null ? await claim(explicit, accept) : await bind(port, accept, preferred);
    if (!servers) throw Error("PortUnavailable");
    if (this.closed || !this.entries.includes(entry)) {
      for (const server of servers) server.close();
      throw Error("ForwardsClosed");
    }
    if (replace && this.entries.includes(replace)) {
      if (replace.forward.realized) {
        for (const server of servers) server.close();
        throw Error("PortAlreadyForwarded");
      }
      this.drop(replace);
    }
    const local = (servers[0].address() as AddressInfo).port;
    if (!sameRemote) this.retarget(entry, port, scheme);
    ready = true;
    const moved_from = this.rebind(entry, servers, local);
    return { forward: entry.forward, existed: false, moved_from };
  }
  private retarget(entry: Entry, port: number, scheme: "http" | "https"): void {
    entry.epoch++;
    for (const socket of entry.sockets) socket.destroy();
    for (const channel of entry.channels) channel.close();
    entry.sockets.clear();
    entry.channels.clear();
    entry.forward.open = 0;
    entry.forward.port = port;
    entry.forward.failure = null;
    entry.custom_url = false;
    entry.forward.url = `${scheme}://localhost:${port}/`;
  }
  private async moveRealized(existing: Entry, explicit: number): Promise<Added> {
    let ready = false;
    const servers = await claim(explicit, socket => (ready ? this.carry(existing, socket) : socket.destroy()));
    if (!servers) throw Error("PortUnavailable");
    if (this.closed || !this.entries.includes(existing)) {
      for (const server of servers) server.close();
      throw Error("ForwardsClosed");
    }
    ready = true;
    const moved_from = this.rebind(existing, servers, explicit);
    return { forward: existing.forward, existed: false, moved_from };
  }
  private rebind(existing: Entry, servers: Server[], local: number): number {
    const moved_from = existing.forward.local;
    existing.callback = null;
    if (held.get(moved_from)?.entry === existing) held.delete(moved_from);
    for (const server of existing.servers) server.close();
    existing.servers = servers;
    existing.ipv6 = servers.length > 1;
    existing.forward.local = local;
    existing.forward.url = rewrite(existing.forward.url, local, existing.ipv6);
    existing.forward.failure = null;
    held.set(local, { forwards: this, entry: existing });
    this.onChange();
    return moved_from;
  }
  private async createManual(
    wanted: Target,
    url: string,
    explicit: number | null,
    preferred: number | null,
    replace: Entry | null,
    silent = false,
  ): Promise<{ entry: Entry; existed: boolean; moved_from: number | null }> {
    let made: Entry | null = null;
    const accept: Accept = socket => (made ? this.carry(made, socket) : socket.destroy());
    const servers = explicit !== null ? await claim(explicit, accept) : await bind(wanted.port, accept, preferred);
    if (!servers) throw Error("PortUnavailable");
    const local = (servers[0].address() as AddressInfo).port,
      ipv6 = servers.length > 1;
    if (this.closed) {
      for (const server of servers) server.close();
      throw Error("ForwardsClosed");
    }
    // If an unrealized reservation realized mid-flight, preserve its active connections.
    const current = this.find(wanted);
    if (current?.forward.realized) {
      if (explicit === null || explicit === current.forward.local) {
        for (const server of servers) server.close();
        current.callback = null;
        return { entry: current, existed: true, moved_from: null };
      }
      made = current;
      const moved_from = this.rebind(current, servers, local);
      return { entry: current, existed: false, moved_from };
    }
    if (replace && this.entries.includes(replace)) this.drop(replace);
    if (current && current !== replace && this.entries.includes(current)) this.drop(current);
    const entry: Entry = {
      forward: { ...wanted, local, url: rewrite(url, local, ipv6), open: 0, failure: null, realized: false },
      servers,
      ipv6,
      custom_url: false,
      until: 0,
      callback: null,
      sockets: new Set(),
      channels: new Set(),
      epoch: 0,
    };
    made = entry;
    this.entries.push(entry);
    held.set(local, { forwards: this, entry });
    this.realize(entry, silent);
    return { entry, existed: false, moved_from: null };
  }
  private find(wanted: Target): Entry | null {
    return this.entries.find(e => e.forward.host === wanted.host && e.forward.port === wanted.port) ?? null;
  }
  private async ensure(wanted: Target, url: string, exact: boolean): Promise<Entry> {
    const key = `${wanted.host}:${wanted.port}`;
    // Another forward can take the port while this one waits for it: once.
    for (let attempt = 0; ; attempt++) {
      if (this.closed) throw Error("ForwardsClosed");
      let entry = this.find(wanted);
      if (!entry) {
        let pending = this.pending.get(key);
        if (!pending) {
          pending = this.create(wanted, url, exact);
          this.pending.set(key, pending);
          void pending
            .catch(() => {})
            .finally(() => {
              if (this.pending.get(key) === pending) this.pending.delete(key);
            });
        }
        entry = await pending;
      }
      if (!this.entries.includes(entry)) {
        if (attempt) throw Error("PortTaken");
        continue;
      }
      if (exact && entry.forward.local !== wanted.port) throw Error("PortTaken");
      entry.until = Math.max(entry.until, this.clock() + reserved_ms);
      this.arm();
      return entry;
    }
  }
  private async create(wanted: Target, url: string, exact: boolean): Promise<Entry> {
    // A connection before the entry is made, such as another forward's probe, has nowhere to go.
    let made: Entry | null = null;
    const accept: Accept = socket => (made ? this.carry(made, socket) : socket.destroy());
    const servers = await (exact ? claim(wanted.port, accept) : bind(wanted.port, accept));
    if (!servers) throw Error("PortTaken");
    const local = (servers[0].address() as AddressInfo).port,
      ipv6 = servers.length > 1;
    if (this.closed) {
      for (const server of servers) server.close();
      throw Error("ForwardsClosed");
    }
    const entry: Entry = {
      forward: { ...wanted, local, url: rewrite(url, local, ipv6), open: 0, failure: null, realized: false },
      servers,
      ipv6,
      custom_url: true,
      until: 0,
      callback: null,
      sockets: new Set(),
      channels: new Set(),
      epoch: 0,
    };
    made = entry;
    this.entries.push(entry);
    held.set(local, { forwards: this, entry });
    this.onChange();
    return entry;
  }
  private realize(entry: Entry, silent = false): void {
    if (entry.forward.realized) return;
    entry.forward.realized = true;
    if (!silent) this.onRealized(entry.forward);
    this.onChange();
  }
  /** The way to the machine, readied before a burst of connections; one
   * readied a while ago is checked again, since it may have gone since. */
  private ready(): Promise<void> {
    const now = this.clock();
    if (this.prepared && now - this.prepared.at < ready_ms) return this.prepared.done;
    const prepared = {
      at: now,
      done: this.link.prepare(this.stopping.signal).catch(error => {
        if (this.prepared === prepared) this.prepared = null;
        throw error;
      }),
    };
    this.prepared = prepared;
    return prepared.done;
  }
  private carry(entry: Entry, socket: Socket): void {
    if (!this.entries.includes(entry) || entry.sockets.size >= channel_limit) {
      socket.destroy();
      return;
    }
    const epoch = entry.epoch;
    entry.sockets.add(socket);
    let channel: Channel | null = null,
      spoke = false,
      ended = false;
    // The timer rechecks the deadline when it wakes. Traffic only extends it.
    const activity = () => {
      if (!entry.callback || entry.epoch !== epoch) return;
      entry.callback.until = this.clock() + callback_idle_ms;
      entry.callback.used = true;
    };
    const end = () => {
      if (ended) return;
      ended = true;
      socket.destroy();
      channel?.close();
      if (entry.epoch !== epoch) return;
      entry.sockets.delete(socket);
      if (entry.callback?.used && !entry.sockets.size) {
        entry.callback.until = this.clock() + callback_grace_ms;
        entry.callback.used = false;
      }
      if (channel) entry.channels.delete(channel);
      entry.forward.open = entry.channels.size;
      this.arm();
      this.onChange();
    };
    socket.on("error", end).once("close", end);
    // A client that closes without a word, such as a preconnect given up, is
    // let go; a request's half-close goes on to the machine.
    socket.once("end", () => {
      if (!spoke) end();
    });
    // Nothing reaches the machine before the client speaks: a port probe or
    // a browser's preconnect realizes nothing.
    socket.once("data", (first: Buffer) => {
      if (entry.epoch !== epoch) return end();
      activity();
      spoke = true;
      socket.pause();
      this.realize(entry);
      this.ready().then(
        () => {
          if (ended || entry.epoch !== epoch) return end();
          try {
            channel = this.link.dial(entry.forward.host, entry.forward.port);
          } catch {
            entry.forward.failure = "unreachable";
            return end();
          }
          const ch = channel;
          entry.channels.add(ch);
          entry.forward.open = entry.channels.size;
          this.onChange();
          ch.input.on("error", end);
          ch.output.on("error", end);
          if (entry.callback) {
            socket.on("data", activity);
            ch.output.on("data", activity);
          }
          // A reply means the port answered.
          ch.output.once("data", () => {
            if (entry.epoch !== epoch || entry.forward.failure === null) return;
            entry.forward.failure = null;
            this.onChange();
          });
          // pipe propagates backpressure independently in each direction, and
          // the reply's end ends the socket once it's written.
          ch.input.write(first);
          socket.pipe(ch.input);
          ch.output.pipe(socket);
          void ch.done.then(failure => {
            if (entry.epoch !== epoch) return end();
            if (failure) {
              entry.forward.failure = failure;
              socket.destroy();
              this.onChange();
            }
            // A client that never closes its side is let go.
            setTimeout(end, 5000).unref();
          });
        },
        () => {
          if (entry.epoch === epoch) entry.forward.failure = "unreachable";
          end();
        },
      );
    });
  }
  /** When a callback goes idle or a reservation expires. */
  private deadline(entry: Entry): number {
    if (entry.callback) return entry.callback.until;
    if (entry.forward.realized || entry.sockets.size) return Infinity;
    return key(entry) === this.hovering ? Math.max(entry.until, this.moved_at + hover_ms) : entry.until;
  }
  /** Drops expired reservations and idle callback forwards. */
  expire(now = this.clock()): void {
    for (const entry of [...this.entries]) if (this.deadline(entry) <= now) this.drop(entry);
    this.arm();
  }
  private arm(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const next = Math.min(...this.entries.map(e => this.deadline(e)));
    if (!Number.isFinite(next) || this.closed) return;
    this.timer = setTimeout(() => this.expire(), Math.max(0, next - this.clock()) + 10);
    this.timer.unref?.();
  }
  /** Stops listening on the port and closes its connections, realized or not. */
  drop(entry: Entry): void {
    if (!this.entries.includes(entry)) return;
    this.entries = this.entries.filter(e => e !== entry);
    if (held.get(entry.forward.local)?.entry === entry) held.delete(entry.forward.local);
    for (const server of entry.servers) server.close();
    for (const socket of entry.sockets) socket.destroy();
    for (const channel of entry.channels) channel.close();
    this.onChange();
  }
  /** Stops a forward the card lists. */
  stop(forward: Forward): void {
    const entry = this.entries.find(e => e.forward === forward);
    if (entry) this.drop(entry);
  }
  close(): void {
    this.closed = true;
    // A way to the machine still being readied gives up, so the viewer can exit.
    this.stopping.abort();
    for (const entry of [...this.entries]) this.drop(entry);
    if (this.timer) clearTimeout(this.timer);
  }
}
