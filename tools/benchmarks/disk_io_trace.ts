/** Merge strace's epoch timestamps with Corgi's Chrome Trace Event spans. */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Recorder } from "../../src/telemetry";

type Span = ReturnType<Recorder["snapshot"]>["traceEvents"][number];
type Role = "daemon" | "viewer";
export const calls = {
  read: "read",
  pread64: "read",
  readv: "read",
  getdents64: "read",
  write: "write",
  pwrite64: "write",
  writev: "write",
  fsync: "sync",
  fdatasync: "sync",
  rename: "rename",
  renameat: "rename",
  renameat2: "rename",
  ftruncate: "change",
  truncate: "change",
  unlink: "change",
  unlinkat: "change",
  mkdir: "change",
  mkdirat: "change",
  utimensat: "change",
  open: "open",
  openat: "open",
  openat2: "open",
  creat: "open",
  stat: "stat",
  lstat: "stat",
  newfstatat: "stat",
  fstat: "stat",
  statx: "stat",
  access: "stat",
  faccessat: "stat",
  faccessat2: "stat",
} as const;
type Kind = (typeof calls)[keyof typeof calls];
const descriptorCalls = new Set([
  "read",
  "pread64",
  "readv",
  "getdents64",
  "write",
  "pwrite64",
  "writev",
  "fsync",
  "fdatasync",
  "ftruncate",
  "fstat",
]);
const quoted = /"((?:\\.|[^"\\])*)"/g;

export function fileCall(line: string) {
  const match = /^(\d+\.\d+) (\w+)\((.*)\)\s+= (-?\d+).* <(\d+\.\d+)>$/.exec(line);
  if (!match || !Object.hasOwn(calls, match[2])) return null;
  const [, epoch, op, args, returned, elapsed] = match;
  let kind: Kind = calls[op as keyof typeof calls];
  const lookup = kind === "open" || kind === "stat";
  const fd = /^(?:\d+|AT_FDCWD)<([^>]+)>/.exec(args)?.[1];
  let path: string | undefined;
  if (descriptorCalls.has(op)) path = fd;
  else {
    const paths = [...args.matchAll(quoted)];
    const dest = kind === "rename" ? paths[1] : paths[0];
    if (!dest) return null;
    // *at calls may name a directory FD or stat its FD with an empty pathname.
    const dir = /(?:AT_FDCWD|\d+)<([^>]+)>,\s*$/.exec(args.slice(0, dest.index))?.[1];
    if (dest[1].startsWith("/")) path = dest[1];
    else if (dir?.startsWith("/")) path = resolve(dir, dest[1]);
    else if (!dir && dest[1]) path = dest[1];
    const flags = args.slice(dest.index + dest[0].length);
    if (
      kind === "open" &&
      (op === "creat" || /\bO_TRUNC\b/.test(flags) || (flags.includes("O_CREAT") && flags.includes("O_EXCL")))
    )
      kind = "change";
  }
  if (
    !path ||
    (descriptorCalls.has(op) && !path.startsWith("/")) ||
    /^\/(?:dev|sys|proc)\//.test(path) ||
    path.startsWith("/memfd:")
  )
    return null;
  return {
    ts: Math.round(Number(epoch) * 1e6),
    dur: Math.round(Number(elapsed) * 1e6),
    op,
    kind,
    path,
    result: Number(returned),
    lookup,
  };
}

const fresh = () => ({
  read: 0,
  readBytes: 0,
  write: 0,
  writeBytes: 0,
  sync: 0,
  rename: 0,
  change: 0,
  lookups: 0,
  failed: 0,
});
type Counts = ReturnType<typeof fresh>;
function add(n: Counts, call: NonNullable<ReturnType<typeof fileCall>>) {
  const { kind, result } = call;
  if (call.lookup) n.lookups++;
  if (result < 0) n.failed++;
  else if (kind !== "open" && kind !== "stat") {
    n[kind]++;
    if (kind === "read") n.readBytes += result;
    if (kind === "write") n.writeBytes += result;
  }
}
export type Budget = {
  mutations: number;
  syncs: number;
  lookups: number;
  readBytes?: number;
  writeAllowances?: Map<string, number>;
};
export function report(
  dir: string,
  home: string,
  output: string,
  steps: Span[],
  spans: Span[],
  pids: Record<Role, number>,
  budgets: Map<string, Budget>,
  traced: boolean,
) {
  const phases = steps.map(step => ({
    step,
    label: String(step.args!.action),
    counts: fresh(),
    paths: new Map<string, Counts>(),
    overlap: new Map<string, number>(),
  }));
  const persistence = spans.filter(s => s.name === "workspace.save" || s.name === "recovery.save");
  const events: object[] = [...steps.map(s => ({ ...s, name: s.args!.action, cat: s.name })), ...spans];
  events.push({ name: "process_name", ph: "M", pid: process.pid, tid: 0, args: { name: "Playbook" } });
  const roles: Role[] = ["daemon", "viewer"];
  const violations: string[] = [];
  for (const role of roles) {
    const pid = pids[role];
    events.push({ name: "process_name", ph: "M", pid, tid: 0, args: { name: role } });
    const files = readdirSync(dir).filter(f => f.startsWith(role + "."));
    if (traced && !files.length) throw Error("Missing strace output for " + role);
    let observed = 0;
    for (const thread of new Set(spans.filter(s => s.pid === pid).map(s => s.tid)))
      events.push({
        name: "thread_name",
        ph: "M",
        pid,
        tid: thread,
        args: { name: thread ? `Corgi worker ${thread}` : "Corgi main" },
      });
    for (const file of files) {
      const tid = Number(file.slice(role.length + 1));
      const before = observed;
      for (const line of readFileSync(join(dir, file), "utf8").split("\n")) {
        const call = fileCall(line);
        if (!call) continue;
        const phase = phases.find(p => call.ts >= p.step.ts && call.ts < p.step.ts + p.step.dur);
        if (!phase) continue;
        observed++;
        const path = call.path.replace(home + "/", "~/");
        const key = role + " " + path.replace(/\.\d+\.[0-9a-f-]{36}\.tmp$/, ".tmp");
        let counts = phase.paths.get(key);
        if (!counts) phase.paths.set(key, (counts = fresh()));
        add(counts, call);
        add(phase.counts, call);
        if (call.result > 0 && (call.kind === "read" || call.kind === "write")) {
          for (const span of persistence) {
            if (span.pid !== pid || call.ts < span.ts || call.ts >= span.ts + span.dur) continue;
            const label = span.name + " / " + call.kind;
            phase.overlap.set(label, (phase.overlap.get(label) ?? 0) + call.result);
          }
        }
        events.push({
          name: call.op,
          cat: "filesystem",
          ph: "X",
          pid,
          tid,
          ts: call.ts,
          dur: call.dur,
          args: { path, result: call.result },
        });
      }
      if (observed > before)
        events.push({ name: "thread_name", ph: "M", pid, tid, args: { name: `strace TID ${tid}` } });
    }
    if (traced && !observed) throw Error("No measured filesystem events for " + role);
  }
  const lines = [
    "| Playbook step | ms | Reads | Read bytes | Writes | Written bytes | Syncs | Renames | Other mutations¹ | Path lookups² | Failed calls |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
  ];
  for (const { step, label, counts: n, paths } of phases) {
    lines.push(
      `| ${label} | ${Math.round(step.dur / 1000)} | ${n.read} | ${n.readBytes} | ${n.write} | ${n.writeBytes} | ${n.sync} | ${n.rename} | ${n.change} | ${n.lookups} | ${n.failed} |`,
    );
    const budget = budgets.get(label);
    if (!traced || !budget) continue;
    // Count truncation, replacement and removal as well as writes to open files.
    const mutations = n.write + n.change + n.rename;
    if (mutations > budget.mutations)
      violations.push(`${label} had ${mutations} mutations (budget ${budget.mutations})`);
    let allowedWriteBytes = 512 * 1024;
    for (const [path, bytes] of budget.writeAllowances ?? [])
      allowedWriteBytes += Math.min(bytes, paths.get(path)?.writeBytes ?? 0);
    if (n.writeBytes > allowedWriteBytes || n.readBytes > (budget.readBytes ?? 4 * 1024 * 1024))
      violations.push(
        `${label} transferred ${n.readBytes} bytes read and ${n.writeBytes} bytes written (budgets ${budget.readBytes ?? 4 * 1024 * 1024} / ${allowedWriteBytes} bytes)`,
      );
    if (n.sync > budget.syncs) violations.push(`${label} had ${n.sync} syncs (budget ${budget.syncs})`);
    if (n.lookups > budget.lookups)
      violations.push(`${label} had ${n.lookups} filesystem lookups (budget ${budget.lookups})`);
  }
  lines.push(
    "",
    "¹ Includes truncating opens, timestamp updates and directory changes. ² Open/stat/access attempts include failed lookups. Bytes are syscall results, including directory entries. Counts cover both traced process trees. The timeline shows each syscall alongside the application spans.",
    "",
  );
  for (const { label, paths, overlap } of phases) {
    const byWrites = [...paths]
      .filter(([, v]) => v.write + v.sync + v.rename + v.change > 0)
      .sort((a, b) => b[1].write - a[1].write);
    const busiest = [...paths].sort((a, b) => b[1].lookups - a[1].lookups)[0];
    const largestRead = [...paths].sort((a, b) => b[1].readBytes - a[1].readBytes)[0];
    lines.push(
      `**${label}**`,
      "",
      ...byWrites.map(
        ([path, v]) =>
          `- \`${path}\` · ${v.write} writes (${v.writeBytes} bytes), ${v.sync} syncs, ${v.rename} renames, ${v.change} other mutations`,
      ),
    );
    for (const [span, bytes] of overlap)
      lines.push(`- \`${span}\` overlapped ${bytes.toLocaleString("en-US")} bytes in the same process tree`);
    if (largestRead?.[1].readBytes)
      lines.push(`- Most bytes read from \`${largestRead[0]}\` · ${largestRead[1].readBytes} bytes`);
    if (busiest?.[1].lookups) lines.push(`- Most lookups at \`${busiest[0]}\` · ${busiest[1].lookups}`);
    lines.push("");
  }
  const edit = phases.find(p => p.label === "Rename workspace");
  if (traced && ![...edit!.paths].some(([path, n]) => path.endsWith(".workspaces.json") && n.rename))
    violations.push("Workspace edit produced no observed catalog replacement");
  if (!traced) {
    lines.length = 0;
    lines.push(
      "Filesystem tracing disabled.",
      "",
      "| Playbook step | ms |",
      "|---|---:|",
      ...phases.map(({ label, step }) => `| ${label} | ${Math.round(step.dur / 1000)} |`),
    );
  }
  if (violations.length) lines.push(...violations.map(v => "- " + v));
  writeFileSync(join(output, "timeline.json"), JSON.stringify({ traceEvents: events }));
  writeFileSync(join(output, "summary.md"), lines.join("\n") + "\n");
  console.log(lines.slice(0, phases.length + (traced ? 2 : 4)).join("\n"));
  if (violations.length) throw Error(violations.join("\n"));
}
