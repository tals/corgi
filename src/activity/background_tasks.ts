import path from "node:path";
import { Text } from "../providers/common";
export const capacity = 32;
export type Group = "tests" | "builds" | "servers" | "commands";
export const Group = {
  label: (g: Group) =>
    ({
      tests: "Tests",
      builds: "Builds",
      servers: "Servers",
      commands: "Commands",
    })[g],
};
export type Task = { id: Text; label: Text; group: Group };
const managers = ["npm", "pnpm", "yarn", "bun"];
/** Programs that run a script by path, whose own flags may come before it. */
const launchers = /^(node|nodejs|bun|deno|tsx|go|ruby|python[\d.]*)$/;
/** Programs that serve until they are stopped. */
const servers = new Set([
  ...["vite", "nodemon", "uvicorn", "gunicorn", "hypercorn", "http-server", "live-server", "json-server"],
  ...["webpack-dev-server", "serve", "server", "redis-server"],
]);
/** What a background command does, by the programs it runs: a server in any
 * of its steps keeps it going; otherwise the first step with a kind names it. */
export function classify(command: string): Group {
  // Quoted text is an argument, whatever it says.
  const steps = command.replace(/"(\\.|[^"\\])*"|'[^']*'/g, "_").split(/&&|\|\||[;|\n]|(?<![>&])&(?![>&\d])/),
    groups = steps.map(classifyStep);
  return groups.includes("servers") ? "servers" : (groups.find(group => group !== "commands") ?? "commands");
}
function classifyStep(step: string): Group {
  let words = step.trim().split(/\s+/);
  // What may stand before the command, as in `JOBS=4 bun test` or `nohup`.
  while (/^([A-Za-z_][A-Za-z0-9_]*=.*|nohup|exec|env|time)$/.test(words[0] ?? "")) words.shift();
  // Past `npx`, `pnpm exec`, `uv run` and the like to what they run.
  for (;;) {
    const [exe, next] = [path.basename(words[0] ?? ""), words[1] ?? ""],
      skip = ["npx", "bunx", "pnpx", "uvx"].includes(exe)
        ? 1
        : (managers.includes(exe) && ["exec", "dlx", "x"].includes(next)) ||
            (["uv", "poetry", "pipenv"].includes(exe) && next === "run")
          ? 2
          : 0;
    if (!skip) break;
    words = words.slice(skip);
    while (words[0]?.startsWith("-")) words.shift();
  }
  const exe = path.basename(words.shift() ?? ""),
    launches = launchers.test(exe);
  if (["pytest", "jest", "vitest"].includes(exe)) return "tests";
  if (exe === "php" && words[0] === "-S") return "servers";
  if (managers.includes(exe)) {
    // Where a package manager runs its script, as in `pnpm --filter web dev`.
    const at = words.findIndex(
      (w, i) => !w.startsWith("-") && !/^(-C|-F|--(filter|prefix|dir|cwd))$/.test(words[i - 1] ?? ""),
    );
    words = words.slice(Math.max(0, at));
    if (words[0] === "workspace") words = words.slice(2);
  }
  if (launches) words = words.filter(w => !w.startsWith("-") || w === "-m");
  // Detached, or waiting only until its services are up, compose itself ends.
  if (exe === "docker" && words[0] === "compose" && words.includes("up"))
    return words.some(w => ["-d", "--detach", "--wait"].includes(w)) ? "commands" : "servers";
  for (let i = 0; i < 2; i++) {
    // A package script's variant, as in `bun run test:unit`, keeps its kind.
    const w = words.shift()?.split(":")[0];
    if (!w) break;
    if (w === "test" || (w === "pytest" && exe.startsWith("python"))) return "tests";
    if (w === "build") return words.shift() === "test" ? "tests" : "builds";
    if (["dev", "serve", "http.server"].includes(w)) return "servers";
    if (i > 0 && launches && servers.has(w)) return "servers";
    if (w === "start" && (managers.includes(exe) || exe === "next")) return "servers";
    if (w === "server" && ["rails", "hugo"].includes(exe)) return "servers";
    if (w === "run" && exe === "flask") return "servers";
    if (launches && (/^server(\.\w+)?$/.test(path.basename(w)) || (w === "manage.py" && words[0] === "runserver")))
      return "servers";
    if (!["run", "-m", "watch"].includes(w)) break;
  }
  return servers.has(exe) ? "servers" : "commands";
}
export function summarize(description: string, command: string, group: Group) {
  const prose = description.trim();
  if (prose && prose !== command.trim()) {
    let label = "";
    const words = prose.split(/\s+/);
    for (let i = 0; i < words.length; i++) {
      const word = words[i].replace(/[\x00-\x1f\x7f-\x9f]/g, "");
      if (i === 6 || Buffer.byteLength(label) + Buffer.byteLength(word) + Number(!!label) > 45) {
        if (label) return label + "…";
        break;
      }
      label += (label ? " " : "") + word;
    }
    if (label) return label;
  }
  if (group === "tests") return "Running tests";
  if (group === "builds") return "Building project";
  if (group === "servers") return "Running development server";
  const exe = path.basename(command.trim().split(/\s+/)[0] ?? "");
  return (
    (
      {
        rg: "Searching files",
        grep: "Searching files",
        find: "Searching files",
        curl: "Fetching data",
        wget: "Fetching data",
        sleep: "Waiting",
        wait: "Waiting",
        tail: "Watching output",
        git: "Running Git task",
        bun: "Running Bun task",
        node: "Running JavaScript task",
      } as Record<string, string>
    )[exe] ?? (exe.startsWith("python") ? "Running Python task" : "Running shell task")
  );
}
export class Inventory {
  items: Task[] = [];
  observed_at = 0;
  live = false;
  truncated = false;
  get len() {
    return this.items.length;
  }
  append(id: string, description: string, command: string) {
    if (!id || Buffer.byteLength(id) > 96 || (!description && !command) || this.items.some(t => t.id.text() === id))
      return;
    if (this.len === capacity) {
      this.truncated = true;
      return;
    }
    const group = classify(command);
    this.items.push({
      id: new Text(id),
      label: new Text(summarize(description, command, group).slice(0, 256)),
      group,
    });
  }
  view() {
    return {
      items: this.items.map(t => ({
        id: t.id.text(),
        label: t.label.text(),
        group: t.group,
      })),
      observed_at: this.observed_at,
      live: this.live,
      truncated: this.truncated,
    };
  }
}
export class Children {
  items: Array<{ id: Text; description: Text; agent_type: Text }> = [];
  running = 0;
  get len() {
    return this.items.length;
  }
  slice() {
    return this.items;
  }
  listed(id: string) {
    return this.items.some(c => c.id.text() === id);
  }
  complete() {
    return this.running === this.len;
  }
  without(id: string) {
    const kept = this.items.filter(c => c.id.text() !== id);
    this.running -= this.len - kept.length;
    this.items = kept;
    return this;
  }
}
export class Ended {
  static limit = 16;
  items: Text[] = [];
  get len() {
    return this.items.length;
  }
  add(id: string) {
    if (!id || Buffer.byteLength(id) > 32 || this.listed(id)) return;
    if (this.len === Ended.limit) this.items.shift();
    this.items.push(new Text(id));
  }
  listed(id: string) {
    return this.items.some(t => t.text() === id);
  }
}
/** Background shells a conversation runs. */
export class Shells {
  items: Text[] = [];
  get len() {
    return this.items.length;
  }
  /** Drops the shells the transcript reports ended. */
  drop(ended: Ended) {
    this.items = this.items.filter(t => !ended.listed(t.text()));
  }
  slice() {
    return this.items;
  }
  listed(id: string) {
    return this.items.some(t => t.text() === id);
  }
}
