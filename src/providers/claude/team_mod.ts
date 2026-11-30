//! Claude Code auto-loads plugins from an account's skills directory.
import { existsSync, lstatSync, readFileSync, rmdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { atomicWrite } from "../../os";
import type { IntegrationStepResult } from "../adapter";
import { failed } from "../hooks_file";
import source from "./team_completion.txt" with { type: "text" };

const files = [
  ["hooks/register.js", source],
  ["hooks/hooks.json", '{"modules":["./register.js"]}\n'],
  [
    ".claude-plugin/plugin.json",
    '{"name":"corgi-team-completion","description":"Report Claude team completion to Corgi"}\n',
  ],
];

export function teamMod(root: string, op: "install" | "status" | "uninstall"): IntegrationStepResult {
  const path = join(root, "skills", "corgi-team-completion"),
    item = "team completion mod";
  try {
    if (!existsSync(root)) return { item, path: root, outcome: "no_config" };
    for (const dir of [path, join(path, "hooks"), join(path, ".claude-plugin")]) {
      const stat = lstatSync(dir, { throwIfNoEntry: false });
      if (stat && !stat.isDirectory()) throw Error("PluginDirectoryAlreadyExists");
    }
    const contents = files.map(([name, content]) => {
      const file = join(path, name),
        stat = lstatSync(file, { throwIfNoEntry: false });
      if (!stat) return null;
      if (!stat.isFile()) throw Error("PluginFileAlreadyExists");
      const old = readFileSync(file, "utf8");
      if (
        old !== content &&
        !(name === "hooks/register.js" && old.startsWith("// Corgi's Claude team completion mod.\n"))
      )
        throw Error("PluginFileAlreadyExists");
      return old;
    });
    const present = contents.every((old, i) => old === files[i][1]);
    const absent = contents.every(old => old === null);
    if (op === "status") return { item, path, outcome: present ? "present" : absent ? "absent" : "partial" };
    if (op === "install") {
      for (const [i, [name, content]] of files.entries())
        if (contents[i] !== content) atomicWrite(join(path, name), content, 0o600, false);
      return { item, path, outcome: present ? "present" : "added" };
    }
    for (const [i, [name]] of files.entries()) if (contents[i] !== null) unlinkSync(join(path, name));
    // Claude can generate type declarations here. Leave anything it or the user added.
    for (const dir of [join(path, "hooks"), join(path, ".claude-plugin"), path]) {
      try {
        rmdirSync(dir);
      } catch (e) {
        if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes((e as NodeJS.ErrnoException).code ?? "")) throw e;
      }
    }
    return { item, path, outcome: absent ? "absent" : "removed" };
  } catch (error) {
    return failed(item, path, error);
  }
}
