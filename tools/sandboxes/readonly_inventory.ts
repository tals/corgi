/**
 * The readonly inventory sandbox: an account inventory imported with
 * `corgi account refresh -i ... --readonly aprofile` so Manage agents opens
 * under the frosted readonly overlay.
 */
import { join } from "node:path";
import { table, type Sandbox, type World } from "../sandbox";

const workDir = (s: Sandbox) => join(s.home, ".claude-work");
const personalDir = (s: Sandbox) => join(s.home, ".codex-personal");

export const world: World = {
  seed(s) {
    const app = join(s.dir, "app");
    s.run(["mkdir", "-p", app, workDir(s), personalDir(s)]);
    s.git(app, "init", "-q");
    s.write(join(app, "README.md"), s.pristine("README.md"));
    s.commit(app, "corgi: snapshot for the readonly inventory sandbox");
    s.write(
      join(workDir(s), ".claude.json"),
      JSON.stringify({ oauthAccount: { emailAddress: "me@acme.example.com" }, hasCompletedOnboarding: true }),
    );
    s.write(
      join(s.home, ".claude/.claude.json"),
      JSON.stringify({ oauthAccount: { emailAddress: "me@example.com" }, hasCompletedOnboarding: true }),
    );
    s.write(
      join(s.dir, "inventory.json"),
      JSON.stringify(
        {
          accounts: {
            "claude/work": {
              label: "work",
              provider: "claude",
              dir: workDir(s),
              launches: {
                quick: { model: "claude-sonnet-4-6", label: "**fast**", effort: "low" },
                deep: { model: "claude-opus-4-6", label: "**deep**", effort: "high" },
              },
            },
            "codex/personal": {
              label: "_personal_",
              provider: "codex",
              dir: personalDir(s),
              model: "gpt-5.3-codex",
            },
          },
        },
        null,
        2,
      ),
    );
  },

  arrange(s) {
    const app = join(s.dir, "app");
    s.run([s.exe, "account", "refresh", "-i", join(s.dir, "inventory.json"), "--readonly", "aprofile"]);
    const before: { id: number; model?: { tabs?: unknown[] } }[] = s.corgi(["workspace", "list"])?.workspaces ?? [];
    const made: { workspace: number; tab: number } = s.corgi(["workspace", "new", "app", "--cwd", app]);
    s.corgi(["tab", "rename", String(made.tab), "shell"]);
    s.corgi([
      "tab",
      "new",
      "--workspace",
      String(made.workspace),
      "--name",
      "Work",
      "--cwd",
      app,
      "--command",
      "claude",
    ]);
    for (const w of before)
      if (w.id !== made.workspace && (w.model?.tabs?.length ?? 0) === 0)
        s.corgi(["workspace", "close", String(w.id)], false);
  },

  intro(s) {
    return [
      "Account inventory imported with `--readonly aprofile`.",
      ...table([
        [`${s.prefixName} c`, "open the launcher, then press m for Manage agents under the readonly overlay"],
        ["enter", "in Manage agents: override and unlock Corgi writes until the next --readonly import"],
      ]),
    ];
  },
};
