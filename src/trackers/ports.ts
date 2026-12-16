import * as telemetry from "../telemetry";
import { milliTimestamp } from "../clock";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { networkInterfaces, endianness } from "node:os";
import { open, readFile, readdir, readlink, stat } from "node:fs/promises";
import { constants, readFileSync } from "node:fs";
import { basename } from "node:path";
import { identify } from "../detection";
import { browserCallbackProvider, Provider } from "../providers";
import { processArgs, processPath, processTree } from "../os";
import type { Request } from "../protocol";
import { callbackRedirect } from "../web_links";
import type { Runtime } from "../runtime";
import type { Terminal } from "../pane/terminal";
export type Kind = "loopback" | "tailscale" | "vpn" | "network";
export type Interface = {
  name: string;
  address: string;
  kind: Kind;
  ipv6: boolean;
};
export type Scheme = "unknown" | "http" | "https";
export type Endpoint = {
  label: string;
  label_pending: boolean;
  needs_attention?: boolean;
  pid: number;
  pane: number;
  name: string;
  transport: "tcp" | "udp";
  bind_address: string;
  port: number;
  ipv6: boolean;
  interfaces: Interface[];
  scheme: Scheme;
  http_status: number | null;
  probed_at: number;
};
export type Work = { id: number; background: number; endpoints: Endpoint[] };
export class Snapshot {
  processes_available = false;
  ports_available = false;
  workspaces: Work[] = [];
  workspace(id: number): Work {
    return (
      this.workspaces.find(w => w.id === id) ?? {
        id,
        background: 0,
        endpoints: [],
      }
    );
  }
  same(other: Snapshot) {
    return (
      JSON.stringify(this, (_k, v) => (_k === "probed_at" ? undefined : v)) ===
      JSON.stringify(other, (_k, v) => (_k === "probed_at" ? undefined : v))
    );
  }
}
export function loopback(address: string) {
  return address.startsWith("127.") || address === "::1";
}
export function wildcard(address: string) {
  return ["*", "0.0.0.0", "::"].includes(address);
}
export function kind(name: string, address: string): Kind {
  if (loopback(address)) return "loopback";
  const tunnel = ["utun", "tun", "wg", "ppp", "tap"].some(p => name.startsWith(p)),
    parts = address.split("."),
    second = Number(parts[1]);
  if (
    name.startsWith("tailscale") ||
    (tunnel && ((parts[0] === "100" && second >= 64 && second <= 127) || address.startsWith("fd7a:115c:a1e0:")))
  )
    return "tailscale";
  return tunnel ? "vpn" : "network";
}
/** The host a browser here reaches `e` at. A remote machine's loopback is
 * reachable only `forwarded`, through a forward of its port. */
export function host(e: Endpoint, remote: boolean, forwarded = false) {
  const localhost = ["127.0.0.1", "::1"].includes(e.bind_address);
  if (!remote && (localhost || wildcard(e.bind_address))) return "localhost";
  const rank = { loopback: 0, tailscale: 1, vpn: 2, network: 3 };
  const found = e.interfaces
    .filter(
      i => !(remote && i.kind === "loopback") && !i.address.startsWith("fe80:") && !i.address.startsWith("169.254."),
    )
    .sort((a, b) => rank[a.kind] - rank[b.kind] || Number(a.ipv6) - Number(b.ipv6))[0];
  if (found) return found.address;
  if (!remote) return wildcard(e.bind_address) ? null : e.bind_address;
  if (!forwarded || !loopback(e.bind_address)) return null;
  return localhost ? "localhost" : e.bind_address;
}
export function browserResponse(status: number | null) {
  return status !== null && status >= 200 && status < 400;
}
export function url(e: Endpoint, remote: boolean, forwarded = false): string | null {
  const failing = e.needs_attention && e.http_status !== null && e.http_status >= 500;
  if (e.scheme === "unknown" || (!browserResponse(e.http_status) && !failing)) return null;
  const address = host(e, remote, forwarded);
  return address ? `${e.scheme}://${address.includes(":") ? "[" + address + "]" : address}:${e.port}` : null;
}
export type Root = {
  pid: number;
  pane: number;
  workspace: number;
  agent_pid: number;
};
export type Process = {
  pid: number;
  parent: number;
  group: number;
  name: string;
};
export function processes(text: string): Process[] {
  return text.split("\n").flatMap(l => {
    const m = l.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/);
    return m
      ? [
          {
            pid: Number(m[1]),
            parent: Number(m[2]),
            group: Number(m[3]),
            name: m[4].trim(),
          },
        ]
      : [];
  });
}
/** The panes' processes, as `ps -o pid=,ppid=,pgid=,comm=` lists them, read
 * from the panes' own trees. Null where the kernel can't list children. */
export function paneProcesses(roots: Root[]): Process[] | null {
  const tree = processTree(roots.map(r => r.pid));
  if (!tree) return null;
  return tree.flatMap(pid => {
    try {
      const text = readFileSync(`/proc/${pid}/stat`, "utf8"),
        end = text.lastIndexOf(")"),
        fields = text.slice(end + 2).split(" ");
      return [
        { pid, parent: Number(fields[1]), group: Number(fields[2]), name: text.slice(text.indexOf("(") + 1, end) },
      ];
    } catch {
      return [];
    }
  });
}
export function workload(p: Process, root: Root) {
  if (p.pid === root.agent_pid) return false;
  const name = basename(p.name).replace(/^-+/, "");
  return !["sh", "bash", "zsh", "fish", "dash", "ksh", "tcsh", "csh", "nu"].includes(name) && identify([name]) === null;
}
export function owner(pid: number, list: Process[], roots: Root[]): Root | null {
  let current = pid;
  for (let i = 0; i <= list.length; i++) {
    const root = roots.find(r => r.pid === current);
    if (root) return root;
    const parent = list.find(p => p.pid === current)?.parent;
    if (parent === undefined || parent <= 1 || parent === current) return null;
    current = parent;
  }
  return null;
}
export function socketCommand(list: Process[], roots: Root[]): string[] {
  const owned = list.filter(process => owner(process.pid, list, roots) !== null);
  // lsof's default OR selection would include every network socket despite -p.
  // With no owned processes, a harmless self query still checks availability.
  const pids = owned.map(process => process.pid).join(",") || String(process.pid);
  if (pids.length > 60000) return ["lsof", "-nP", "-iTCP", "-iUDP", "-FpcftPnT"];
  return ["lsof", "-nP", "-a", "-p", pids, "-iTCP", "-iUDP", "-FpcftPnT"];
}
export function interfaces(): Interface[] {
  const out: Interface[] = [];
  for (const [name, addresses] of Object.entries(networkInterfaces()))
    for (const a of addresses ?? []) {
      let address = a.address;
      const ipv6 = a.family === "IPv6";
      if (ipv6 && address.startsWith("fe80:")) address += "%" + name;
      out.push({ name, address, kind: kind(name, a.address), ipv6 });
    }
  return out;
}
export function matching(address: string, ipv6: boolean, all: Interface[]) {
  return all.filter(i => i.ipv6 === ipv6 && (wildcard(address) || address === i.address));
}
export function sockets(
  text: string,
  list: Process[],
  roots: Root[],
  all?: Interface[],
  include = workload,
): Endpoint[] {
  const out: Endpoint[] = [];
  let pid = 0,
    name = "",
    ipv6 = false,
    transport: "tcp" | "udp" | null = null,
    address = "",
    listening = false;
  const flush = () => {
    if (!address || !(transport === "udp" || (transport === "tcp" && listening))) return;
    const root = owner(pid, list, roots),
      p = list.find(p => p.pid === pid);
    if (!root || !p || !include(p, root)) return;
    const local = address.split("->")[0],
      colon = local.lastIndexOf(":");
    if (colon < 0) return;
    const port = Number(local.slice(colon + 1)),
      bind = local.slice(0, colon).replace(/^\[|\]$/g, "");
    if (!Number.isInteger(port) || port <= 0 || port > 65535) return;
    if (
      out.some(
        e =>
          e.pid === pid && e.port === port && e.ipv6 === ipv6 && e.bind_address === bind && e.transport === transport,
      )
    )
      return;
    out.push({
      label: "",
      label_pending: false,
      needs_attention: false,
      pid,
      pane: root.pane,
      name,
      transport: transport!,
      bind_address: bind,
      port,
      ipv6,
      interfaces: matching(bind, ipv6, (all ??= interfaces())),
      scheme: "unknown",
      http_status: null,
      probed_at: 0,
    });
  };
  for (const line of [...text.split("\n"), null]) {
    if (line === null || line.startsWith("p") || line.startsWith("f")) {
      flush();
      address = "";
      listening = false;
      transport = null;
      ipv6 = false;
    }
    if (!line) continue;
    const value = line.slice(1);
    switch (line[0]) {
      case "p":
        pid = Number(value) || 0;
        break;
      case "c":
        name = value;
        break;
      case "t":
        ipv6 = value === "IPv6";
        break;
      case "P":
        transport = value === "TCP" ? "tcp" : value === "UDP" ? "udp" : null;
        break;
      case "n":
        address = value;
        break;
      case "T":
        if (value === "ST=LISTEN") listening = true;
        break;
    }
  }
  return out;
}
/** What `lsof -FpcftPnT` reports for the processes under `roots`, read from
 * /proc. lsof walks every descriptor on the host, which takes seconds on a
 * busy Linux machine. */
export async function procInventory(list: Process[], roots: Root[], include = workload): Promise<string> {
  const held: { process: Process; fds: [string, string][] }[] = [];
  for (const p of list) {
    const root = owner(p.pid, list, roots);
    if (!root || !include(p, root)) continue;
    const dir = `/proc/${p.pid}/fd`;
    let entries: string[];
    try {
      entries = await readdir(dir);
    } catch {
      continue;
    }
    const fds: [string, string][] = [];
    for (const entry of entries) {
      let link: string;
      try {
        link = await readlink(`${dir}/${entry}`);
      } catch {
        continue;
      }
      if (link.startsWith("socket:[") && link.endsWith("]")) fds.push([entry, link.slice("socket:[".length, -1)]);
    }
    if (fds.length) held.push({ process: p, fds });
  }
  // The host's socket tables are read only when a pane's process has a socket.
  if (!held.length) return "";
  const table = new Map<string, Socket>();
  for (const [name, socket] of [
    ["/proc/net/tcp", { transport: "TCP", ipv6: false }],
    ["/proc/net/tcp6", { transport: "TCP", ipv6: true }],
    ["/proc/net/udp", { transport: "UDP", ipv6: false }],
    ["/proc/net/udp6", { transport: "UDP", ipv6: true }],
  ] as const) {
    let text: string;
    try {
      text = await readFile(name, "latin1");
    } catch {
      continue;
    }
    procSockets(text, { ...socket, address: "", listening: false }, table);
  }
  let out = "";
  for (const { process: p, fds } of held) {
    let named = false;
    for (const [entry, inode] of fds) {
      const socket = table.get(inode);
      if (!socket) continue;
      if (!named) out += `p${p.pid}\nc${basename(p.name)}\n`;
      named = true;
      out += `f${entry}\nt${socket.ipv6 ? "IPv6" : "IPv4"}\nP${socket.transport}\nn${socket.address}\n`;
      if (socket.listening) out += "TST=LISTEN\n";
    }
  }
  return out;
}
export interface Socket {
  transport: "TCP" | "UDP";
  ipv6: boolean;
  address: string;
  listening: boolean;
}
/** Adds a /proc/net table's sockets by inode, with local addresses as lsof
 * writes them: `*:port` for a wildcard bind, `[address]:port` for IPv6. */
export function procSockets(text: string, kind_of: Socket, table: Map<string, Socket>): void {
  const lines = text.split("\n").slice(1);
  rows: for (const line of lines) {
    const columns = line.split(" ").filter(field => field.length > 0);
    if (columns.length < 10) continue;
    const local = columns[1];
    const colon = local.indexOf(":");
    if (colon < 0) continue;
    const port = parseInt(local.slice(colon + 1), 16);
    if (!/^[0-9A-Fa-f]{1,4}$/.test(local.slice(colon + 1))) continue;
    if (!/^\d+$/.test(columns[9])) continue;
    const inode = columns[9];
    if (BigInt(inode) === 0n) continue;
    // Each 32-bit word is printed in host byte order.
    const hex = local.slice(0, colon);
    const size = kind_of.ipv6 ? 16 : 4;
    if (hex.length !== size * 2) continue;
    const bytes = Buffer.alloc(size);
    for (let i = 0; i < size / 4; i++) {
      const word = hex.slice(i * 8, i * 8 + 8);
      if (!/^[0-9A-Fa-f]{8}$/.test(word)) continue rows;
      if (endianness() === "LE") bytes.writeUInt32LE(parseInt(word, 16), i * 4);
      else bytes.writeUInt32BE(parseInt(word, 16), i * 4);
    }
    const shown = bytes.every(b => b === 0) ? "*" : kind_of.ipv6 ? ntop6(bytes) : Array.from(bytes).join(".");
    table.set(inode, {
      ...kind_of,
      address: kind_of.ipv6 && shown !== "*" ? `[${shown}]:${port}` : `${shown}:${port}`,
      // TCP_LISTEN
      listening: columns[3] === "0A",
    });
  }
}
/** inet_ntop for IPv6, as glibc writes it. */
function ntop6(bytes: Buffer): string {
  const words = Array.from({ length: 8 }, (_, i) => bytes.readUInt16BE(i * 2));
  // The longest run of two or more zero words becomes "::".
  let best = { base: -1, len: 0 };
  for (let i = 0; i < 8;) {
    if (words[i] !== 0) {
      i++;
      continue;
    }
    let j = i;
    while (j < 8 && words[j] === 0) j++;
    if (j - i > best.len) best = { base: i, len: j - i };
    i = j;
  }
  if (best.len < 2) best = { base: -1, len: 0 };
  let out = "";
  for (let i = 0; i < 8; i++) {
    if (best.base >= 0 && i >= best.base && i < best.base + best.len) {
      if (i === best.base) out += ":";
      continue;
    }
    if (i !== 0) out += ":";
    // An embedded IPv4 address: ::a.b.c.d or ::ffff:a.b.c.d.
    if (i === 6 && best.base === 0 && (best.len === 6 || (best.len === 5 && words[5] === 0xffff))) {
      out += Array.from(bytes.subarray(12)).join(".");
      break;
    }
    out += words[i].toString(16);
  }
  if (best.base >= 0 && best.base + best.len === 8) out += ":";
  return out;
}
async function command(argv: string[], allowPartial = false, signal?: AbortSignal) {
  try {
    const { stdout } = await promisify(execFile)(argv[0], argv.slice(1), {
      timeout: 2000,
      maxBuffer: 4 * 1024 * 1024,
      signal,
    });
    return stdout;
  } catch (e) {
    // A selected PID may exit before lsof reaches it; other records remain valid.
    return allowPartial && (e as any).code === 1 && typeof (e as any).stdout === "string" ? (e as any).stdout : null;
  }
}
async function psProcesses(signal: AbortSignal): Promise<Process[] | null> {
  const ps = await command(["ps", "-axo", "pid=,ppid=,pgid=,comm="], false, signal);
  return ps === null ? null : processes(ps);
}
/** What a server's output or command line says about one of its ports. A URL
 * names the scheme; an address, "port N" or a --port flag does not. */
export type Announcement = "http" | "https" | "address" | "flag";
const strength: Record<Announcement, number> = { flag: 1, address: 2, http: 3, https: 3 };
const stronger = (a: Announcement, than: Announcement | null) => strength[a] > (than ? strength[than] : 0);
const serving = /\b(listen|serv|running|started|starting|ready|available|bound|open)/i;
// A distributed job logs its own sockets; those are not for browsers.
const internal = /\b(c10d|nccl|gloo|rdzv|rendezvous|tcpstore)\b/i;
/** A trace in the last few lines of server output. A lone source location
 * is common in ordinary logs, so require a header or a second frame. */
export function recentStackTrace(output: string): boolean {
  const lines = Bun.stripANSI(output.slice(-8192)).trimEnd().split(/\r?\n/).slice(-24);
  const frame = /^\s*at\s+.*(?::\d+(?::\d+)?\)?|\(native\)|\(Native Method\))\s*$/;
  const python = /^\s*File ".+", line \d+/;
  let last_python = -Infinity;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i],
      prev = lines[i - 1] ?? "";
    if (frame.test(line) && (frame.test(prev) || /^\s*(?:[\w.]*Error|[\w.]*Exception)\s*:/i.test(prev))) return true;
    if (python.test(line)) {
      if (/^\s*Traceback \(most recent call last\):\s*$/.test(prev) || i - last_python <= 3) return true;
      last_python = i;
    }
    if (/^goroutine \d+ \[.+\]:/.test(prev) && /\(.*\)$/.test(line) && /^\s+.*\.go:\d+/.test(lines[i + 1] ?? ""))
      return true;
    if (/^\s*stack backtrace:\s*$/.test(prev) && /^\s*0:\s+\S/.test(line)) return true;
  }
  return false;
}
/** Whether `text` says a server listens on `port`: a URL with the port, the
 * latest one if it printed several, or an address or "port N" on a line about
 * serving. Ports nobody printed, like the ones NCCL or ZMQ bind with port 0,
 * stay unannounced. */
export function announcement(text: string, port: number): Announcement | null {
  const digits = String(port);
  if (!text.includes(digits)) return null;
  // ":8080", "0.0.0.0:8080", "[::]:8080", "localhost:8080" or "port 8080", but
  // not "server.js:8080:12".
  const address = new RegExp(
    `(?:^|[\\s(=@"'])(?:localhost|\\d{1,3}(?:\\.\\d{1,3}){3}|\\[[0-9A-Fa-f:.]*\\]|::|\\*)?:${digits}(?![\\d:])|\\bport\\b\\W{0,3}${digits}(?!\\d)`,
    "i",
  );
  let found: Announcement | null = null;
  for (const line of text.split("\n").reverse()) {
    if (!line.includes(digits) || internal.test(line)) continue;
    for (const m of line.matchAll(/\b(https?):\/\/(?:\[[0-9A-Fa-f:.]*\]|[\w.-]+):(\d{1,5})(?!\d)/gi))
      if (Number(m[2]) === port) return m[1].toLowerCase() === "https" ? "https" : "http";
    if (serving.test(line) && address.test(line)) found = "address";
  }
  return found;
}
const portFlags = new Set(["--port", "-p", "--http-port", "--listen", "--bind", "-b", "--address", "--addr"]);
/** Whether a command line chose `port` with a flag such as `--port 8000` or
 * `--bind 0.0.0.0:8000`. */
export function flagged(args: string[], port: number): boolean {
  const digits = String(port);
  return args.some((arg, i) => {
    const equals = arg.indexOf("="),
      value = equals < 0 ? args[i + 1] : arg.slice(equals + 1);
    return (
      portFlags.has(equals < 0 ? arg : arg.slice(0, equals)) &&
      value !== undefined &&
      (value === digits || value.endsWith(":" + digits))
    );
  });
}
/** A listening process's command line, and the files its stdout and stderr
 * write to. An agent's background command writes to a file, not the pane. */
export type Origin = { args: string[]; outputs: string[]; incomplete?: boolean };
export async function origins(pids: number[], signal?: AbortSignal): Promise<Map<number, Origin>> {
  const out = new Map(pids.map(pid => [pid, { args: [], outputs: [] } as Origin]));
  const words = (text: string) => text.split(/[\0\s]+/).filter(Boolean);
  if (process.platform === "linux") {
    for (const [pid, origin] of out) {
      try {
        origin.args = words(await readFile(`/proc/${pid}/cmdline`, "utf8"));
      } catch {}
      for (const fd of [1, 2])
        try {
          const target = await readlink(`/proc/${pid}/fd/${fd}`);
          if (!origin.outputs.includes(target)) origin.outputs.push(target);
        } catch {}
    }
    return out;
  }
  const list = pids.join(","),
    ps = await command(["ps", "-o", "pid=,args=", "-p", list], true, signal),
    lsof = await command(["lsof", "-nP", "-a", "-p", list, "-d", "1,2", "-Fpn"], true, signal);
  for (const line of ps?.split("\n") ?? []) {
    const m = line.match(/^\s*(\d+)\s+(.*)$/);
    if (!m) continue;
    const origin = out.get(Number(m[1]));
    if (origin) origin.args = words(m[2]);
  }
  if (lsof === null) for (const origin of out.values()) origin.incomplete = true;
  let origin: Origin | undefined;
  for (const line of lsof?.split("\n") ?? []) {
    if (line.startsWith("p")) origin = out.get(Number(line.slice(1)));
    else if (line.startsWith("n") && origin && !origin.outputs.includes(line.slice(1)))
      origin.outputs.push(line.slice(1));
  }
  return out;
}
/** The start and end of an output file, where servers print their address.
 * Anything but a regular file reads as empty: reading a pipe would take the
 * output from its reader. */
export async function outputText(path: string, tailOnly = false): Promise<string> {
  const window = 64 * 1024;
  try {
    if (!(await stat(path)).isFile()) return "";
    const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const info = await handle.stat();
      if (!info.isFile()) return "";
      const { size } = info,
        read = async (position: number, length: number) => {
          const buffer = Buffer.alloc(length),
            { bytesRead } = await handle.read(buffer, 0, length, position);
          return buffer.subarray(0, bytesRead).toString();
        };
      if (tailOnly) return await read(Math.max(0, size - 8192), Math.min(size, 8192));
      if (size <= 2 * window) return await read(0, size);
      return (await read(0, window)) + "\n" + (await read(size - window, window));
    } finally {
      await handle.close();
    }
  } catch {
    return "";
  }
}
/** The wait after a probe that got no answer: 15 s, doubling up to 5 min. */
export function retryDelay(failures: number) {
  return Math.min(15000 * 2 ** Math.max(0, failures - 1), 300000);
}
export async function probe(e: Endpoint, announced: Announcement, signal?: AbortSignal) {
  const address = wildcard(e.bind_address) ? (e.ipv6 ? "::1" : "127.0.0.1") : e.bind_address;
  for (const scheme of announced === "http" || announced === "https" ? [announced] : (["http", "https"] as const)) {
    const target = `${scheme}://${e.ipv6 ? "[" + address + "]" : address}:${e.port}/`,
      result = await command(
        [
          "curl",
          "-q",
          "--noproxy",
          "*",
          "--silent",
          "--insecure",
          "--range",
          "0-4095",
          "--connect-timeout",
          "0.3",
          "--max-time",
          "0.6",
          "--output",
          "/dev/null",
          "--write-out",
          "%{http_code}",
          "--",
          target,
        ],
        false,
        signal,
      ),
      status = Number(result);
    if (result !== null && Number.isInteger(status) && status >= 100 && status <= 599) return { scheme, status };
  }
  return { scheme: "unknown" as const, status: null };
}
/** What the tracker has learned about one listener across scans. */
export type Lead = {
  seen_at: number;
  checked_at: number;
  failures: number;
};
const leadKey = (e: Endpoint) => `${e.pid} ${e.pane} ${e.port} ${e.ipv6} ${e.transport} ${e.bind_address}`;
/** A port a pane's server announced, on the address it binds. */
export type Announced = { pane: number; port: number; bind_address: string; announced: Announcement };
const announcedKey = (e: Omit<Announced, "announced">) => `${e.pane} ${e.port} ${e.bind_address}`;
export class Tracker {
  current = new Snapshot();
  pending = new Snapshot();
  roots: Root[] = [];
  thread: Promise<void> | null = null;
  done = false;
  stopping = false;
  next_refresh = 0;
  abort = new AbortController();
  leads = new Map<string, Lead>();
  /** What each pane's servers announced, kept as long as the pane: the
   * server may restart, and its output may be cleared, as `bun --hot` does on
   * every reload. */
  announcements = new Map<string, Announced>();
  origins = new Map<number, Origin>();
  private pane_traces = new WeakMap<Terminal, { revision: bigint; found: boolean }>();
  private paneTrace(terminal: Terminal | undefined): boolean {
    if (!terminal) return false;
    const revision = terminal.surface_revision,
      cached = this.pane_traces.get(terminal);
    if (cached?.revision === revision) return cached.found;
    const found = recentStackTrace(terminal.history(8192));
    this.pane_traces.set(terminal, { revision, found });
    return found;
  }
  /** Off, no port is probed and no link is offered. */
  enabled = true;
  configure(enabled: boolean) {
    this.enabled = enabled;
    this.next_refresh = 0;
  }
  close() {
    this.stopping = true;
    this.abort.abort();
  }
  busy() {
    return this.thread !== null;
  }
  /** What panes announced, for a live handoff. */
  announced(): Announced[] {
    return [...this.announcements.values()];
  }
  restore(saved: Announced[]) {
    for (const a of saved)
      this.announcements.set(announcedKey(a), {
        pane: a.pane,
        port: a.port,
        bind_address: a.bind_address,
        announced: a.announced,
      });
  }
  /** Resolves the listener on demand from its socket and owning process. */
  async browserCallback(
    runtime: Runtime,
    { pane, url, source }: Request<"pane.browser_callback">,
    signal: AbortSignal = this.abort.signal,
  ): Promise<string | null> {
    if (!this.enabled || signal.aborted) return null;
    const link = URL.parse(url);
    if (!link) return null;
    const provider = browserCallbackProvider(link),
      redirect = callbackRedirect(link);
    if (redirect === "ambiguous") return null;
    if (!redirect && (!provider || source !== "click" || link.searchParams.has("redirect_uri"))) return null;
    const port = redirect ? Number(redirect.port || "80") : null;
    const host = redirect?.hostname.replace(/^\[|\]$/g, "");
    // A recognized provider's automatic open can come from a detached worker.
    const scoped = source === "click" || !provider;
    const p = scoped ? runtime.pane(pane) : null;
    if (scoped && (!p || p.terminal.exited)) return null;
    const roots: Root[] = [];
    if (p) {
      roots.push({ pid: p.terminal.pid, pane, workspace: 0, agent_pid: 0 });
      const actor = p.attachment.actor;
      if (actor?.provider() === provider && actor.pid > 1)
        roots.push({ pid: actor.pid, pane, workspace: 0, agent_pid: 0 });
    }
    const targeted =
      process.platform !== "linux" && port !== null
        ? await command(["lsof", "-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-FpcftPnT"], true, signal)
        : null;
    const owners = targeted === null ? null : new Set([...targeted.matchAll(/^p(\d+)$/gm)].map(m => Number(m[1])));
    const list = (scoped && process.platform === "linux" ? paneProcesses(roots) : null) ?? (await psProcesses(signal));
    if (!list || signal.aborted) return null;
    const candidates = list.filter(
      ({ pid, name }) =>
        (!owners || owners.has(pid)) &&
        (!scoped || owner(pid, list, roots)) &&
        (!provider ||
          (identify([name]) ?? Provider.owning(processPath(pid) ?? "") ?? identify(processArgs(pid)?.argv ?? [])) ===
            provider),
    );
    if (!candidates.length) return null;
    if (!scoped) for (const { pid } of candidates) roots.push({ pid, pane, workspace: 0, agent_pid: 0 });
    const pids = new Set(candidates.map(p => p.pid));
    const include = (process: Process) => pids.has(process.pid);
    const files =
      targeted ??
      (process.platform === "linux"
        ? await procInventory(list, roots, include).catch(() => null)
        : await command(socketCommand(list, roots), true, signal));
    if (signal.aborted || !files || !this.enabled || (p && (p.terminal.exited || runtime.pane(pane) !== p)))
      return null;
    const listeners = sockets(files, list, roots, [], include).filter(
      e =>
        e.transport === "tcp" &&
        loopback(e.bind_address) &&
        (port === null || e.port === port) &&
        (!host || (host === "localhost" ? ["127.0.0.1", "::1"].includes(e.bind_address) : e.bind_address === host)),
    );
    // Shortened authorization links don't encode a callback address.
    const [listener] = listeners;
    if (!listener || listeners.some(e => e.pid !== listener.pid || e.port !== listener.port)) return null;
    const address = listener.ipv6 ? `[${listener.bind_address}]` : listener.bind_address;
    return `http://${address}:${listener.port}${redirect?.pathname ?? "/callback"}`;
  }
  tick(runtime: Runtime) {
    let changed = false;
    if (this.thread) {
      if (!this.done) return false;
      this.thread = null;
      const valid = this.roots.every(
        root =>
          runtime.pane(root.pane)?.terminal.pid === root.pid &&
          runtime.workspaces.owner(root.pane)?.id === root.workspace,
      );
      if (valid) {
        changed = !this.current.same(this.pending);
        this.current = this.pending;
      }
    }
    const now = milliTimestamp();
    if (now < this.next_refresh) return changed;
    this.next_refresh = now + 3000;
    this.roots = runtime.panes
      .filter(p => !p.terminal.exited)
      .flatMap(p => {
        const w = runtime.workspaces.owner(p.id);
        return w
          ? [
              {
                pid: p.terminal.pid,
                pane: p.id,
                workspace: w.id,
                agent_pid: p.detection.pid,
              },
            ]
          : [];
      });
    this.pending = new Snapshot();
    this.done = false;
    this.thread = this.scan(
      pane => runtime.pane(pane)?.terminal.history(64 * 1024) ?? "",
      pane => this.paneTrace(runtime.pane(pane)?.terminal),
    )
      .catch(() => {
        this.pending = new Snapshot();
      })
      .finally(() => {
        this.done = true;
      });
    return changed;
  }
  /** Reads what each listener's pane, output files and command line say about
   * its port: on every scan for its first 30 s, then every 15 s, until it
   * answers HTTP. */
  async judge(listeners: Endpoint[], now: number, paneText: (pane: number) => string) {
    const keys = new Set(listeners.map(leadKey)),
      pids = new Set(listeners.map(e => e.pid));
    for (const key of this.leads.keys()) if (!keys.has(key)) this.leads.delete(key);
    for (const pid of this.origins.keys()) if (!pids.has(pid)) this.origins.delete(pid);
    const pending = listeners.filter(e => {
      const lead = this.leads.get(leadKey(e));
      return e.http_status === null && (!lead || now - lead.checked_at >= (now - lead.seen_at < 30000 ? 0 : 15000));
    });
    if (!pending.length) return;
    const unknown = [...new Set(pending.map(e => e.pid))].filter(pid => !this.origins.has(pid));
    const scanned = unknown.length ? await origins(unknown, this.abort.signal) : new Map<number, Origin>();
    for (const [pid, origin] of scanned) if (!origin.incomplete) this.origins.set(pid, origin);
    const texts = new Map<string, string>(),
      read = async (source: string, load: () => string | Promise<string>) => {
        if (!texts.has(source)) texts.set(source, await load());
        return texts.get(source)!;
      };
    for (const e of pending) {
      const key = leadKey(e),
        lead = this.leads.get(key) ?? { seen_at: now, checked_at: 0, failures: 0 },
        origin = this.origins.get(e.pid) ?? scanned.get(e.pid),
        sources = [await read(`pane ${e.pane}`, () => paneText(e.pane))];
      for (const path of origin?.outputs ?? []) sources.push(await read(path, () => outputText(path)));
      let found: Announcement | null = origin && flagged(origin.args, e.port) ? "flag" : null;
      for (const text of sources) {
        const said = announcement(text, e.port);
        if (said && stronger(said, found)) found = said;
      }
      // A stronger announcement, like the URL a server prints once it is
      // ready, ends the wait left by probes that got no answer. A URL with
      // the other scheme replaces the old, as when a server restarts with TLS.
      const known = this.announcements.get(announcedKey(e))?.announced ?? null;
      if (found && found !== known && (!known || strength[found] >= strength[known])) {
        this.announcements.set(announcedKey(e), {
          pane: e.pane,
          port: e.port,
          bind_address: e.bind_address,
          announced: found,
        });
        lead.failures = 0;
        e.probed_at = 0;
      }
      lead.checked_at = now;
      this.leads.set(key, lead);
    }
  }
  /** Only announced listeners are probed. */
  due(e: Endpoint, now: number) {
    if (e.transport !== "tcp" || !this.announcements.has(announcedKey(e))) return false;
    if (e.probed_at === 0) return true;
    const failures = this.leads.get(leadKey(e))?.failures ?? 0,
      wait = e.http_status === null ? retryDelay(failures) : browserResponse(e.http_status) ? 60000 : 15000;
    return now - e.probed_at > wait;
  }
  /** Check each output once per scan. Background servers often redirect both
   * streams to a log while their owning pane displays an agent conversation. */
  async markAttention(listeners: Endpoint[], paneTrace: (pane: number) => boolean) {
    const files = new Map<string, boolean>();
    for (const e of listeners) {
      e.needs_attention = false;
      if (!browserResponse(e.http_status) && (e.http_status ?? 0) < 500) continue;
      const outputs = this.origins.get(e.pid)?.outputs ?? [];
      const logs = outputs.filter(path => path.startsWith("/") && !path.startsWith("/dev/"));
      if (!outputs.length || outputs.some(path => /^\/dev\/(?:tty|pts\/)/.test(path) || !path.startsWith("/"))) {
        e.needs_attention = paneTrace(e.pane);
      }
      for (const path of logs) {
        if (!files.has(path)) files.set(path, recentStackTrace(await outputText(path, true)));
        if (files.get(path)) e.needs_attention = true;
      }
    }
  }
  async scan(paneText: (pane: number) => string, paneTrace = (pane: number) => recentStackTrace(paneText(pane))) {
    const telemetry_started = telemetry.begin();
    try {
      const panes = new Set(this.roots.map(r => r.pane));
      for (const [key, a] of this.announcements) if (!panes.has(a.pane)) this.announcements.delete(key);
      if (!this.roots.length) return;
      const list =
        (process.platform === "linux" ? paneProcesses(this.roots) : null) ?? (await psProcesses(this.abort.signal));
      if (!list) return;
      const files =
          process.platform === "linux"
            ? await procInventory(list, this.roots).catch(() => null)
            : await command(socketCommand(list, this.roots), true, this.abort.signal),
        endpoints = files === null ? [] : sockets(files, list, this.roots),
        works: Work[] = [],
        now = milliTimestamp();
      for (const root of this.roots) {
        if (works.some(w => w.id === root.workspace)) continue;
        const work: Work = { id: root.workspace, background: 0, endpoints: [] };
        for (const p of list) {
          const o = owner(p.pid, list, this.roots);
          if (o?.workspace === root.workspace && workload(p, o)) work.background++;
        }
        for (const endpoint of endpoints) {
          if (owner(endpoint.pid, list, this.roots)?.workspace !== root.workspace) continue;
          const e = { ...endpoint },
            old = this.current
              .workspace(work.id)
              .endpoints.find(
                x =>
                  x.pid === e.pid &&
                  x.pane === e.pane &&
                  x.port === e.port &&
                  x.ipv6 === e.ipv6 &&
                  x.transport === e.transport &&
                  x.bind_address === e.bind_address,
              );
          if (old && this.enabled) {
            e.scheme = old.scheme;
            e.http_status = old.http_status;
            e.probed_at = old.probed_at;
          }
          work.endpoints.push(e);
        }
        works.push(work);
      }
      const listeners = this.enabled ? works.flatMap(w => w.endpoints).filter(e => e.transport === "tcp") : [];
      await this.judge(listeners, now, paneText);
      for (let i = 0; i < 4 && this.enabled && !this.stopping; i++) {
        const oldest = listeners.filter(e => this.due(e, now)).sort((a, b) => a.probed_at - b.probed_at)[0],
          announced = oldest && this.announcements.get(announcedKey(oldest))?.announced;
        if (!announced) break;
        const result = await probe(oldest, announced, this.abort.signal),
          lead = this.leads.get(leadKey(oldest));
        oldest.scheme = result.scheme;
        oldest.http_status = result.status;
        oldest.probed_at = now;
        if (lead) lead.failures = result.status === null ? lead.failures + 1 : 0;
      }
      const missing = [
        ...new Set(
          listeners
            .filter(e => (browserResponse(e.http_status) || (e.http_status ?? 0) >= 500) && !this.origins.has(e.pid))
            .map(e => e.pid),
        ),
      ];
      if (missing.length) {
        for (const [pid, origin] of await origins(missing, this.abort.signal))
          if (!origin.incomplete) this.origins.set(pid, origin);
      }
      await this.markAttention(listeners, paneTrace);
      this.pending = Object.assign(new Snapshot(), {
        processes_available: true,
        ports_available: files !== null,
        workspaces: works,
      });
    } finally {
      telemetry.end("workspace.ports", telemetry_started);
    }
  }
}
