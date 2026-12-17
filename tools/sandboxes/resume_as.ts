/**
 * The "Resume as…" sandbox: Claude signed in twice, as the default account
 * and as a Work account whose conversations folder is the default's, and an
 * idle agent on the default account in the middle of a conversation. Its
 * menu offers Work, and from Work the default again.
 *
 * - Plan the release: the agent to switch.
 * - shell: for `corgi account list` and `corgi list --json`.
 */
import { join } from "node:path";
import { table, type Sandbox, type World } from "../sandbox";
import * as rpc from "../../src/rpc";

const session = "5e1f2a3b-4c5d-4e6f-8a7b-9c0d1e2f3a4b";
const work = (s: Sandbox) => join(s.dir, "accounts", "work");
const app = (s: Sandbox) => join(s.dir, "app");
/** Claude's folder for `app`'s conversations, as it names it after the path. */
const project = (s: Sandbox) => join(s.home, ".claude/projects", app(s).replace(/[^A-Za-z0-9]/g, "-"));

export const world: World = {
  seed(s) {
    s.run(["mkdir", "-p", app(s), work(s), project(s)]);
    s.git(app(s), "init", "-q");
    s.write(join(app(s), "README.md"), s.pristine("README.md"));
    s.commit(app(s), "corgi: snapshot for the resume-as sandbox");
    s.write(join(s.home, ".claude/.claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "me@example.com" } }));
    s.write(
      join(work(s), ".claude.json"),
      JSON.stringify({ oauthAccount: { emailAddress: "me@work.example.com" }, hasCompletedOnboarding: true }),
    );
    // Both accounts read the same conversations.
    s.run(["ln", "-s", join(s.home, ".claude/projects"), join(work(s), "projects")]);
    const at = new Date(Date.now() - 5 * 60_000).toISOString();
    s.write(
      join(project(s), `${session}.jsonl`),
      [
        {
          type: "user",
          sessionId: session,
          cwd: app(s),
          timestamp: at,
          message: { role: "user", content: "Plan the release" },
        },
        { type: "custom-title", sessionId: session, customTitle: "Plan the release" },
      ]
        .map(line => JSON.stringify(line))
        .join("\n") + "\n",
    );
  },

  async arrange(s) {
    const before: { id: number; model?: { tabs?: unknown[] } }[] = s.corgi(["workspace", "list"])?.workspaces ?? [];
    const made: { workspace: number; tab: number } = s.corgi(["workspace", "new", "app", "--cwd", app(s)]);
    s.corgi(["tab", "rename", String(made.tab), "shell"]);
    s.run([s.exe, "account", "add", "claude", "Work", "--dir", work(s)], s.dir);
    // Resumed from the default account's row, as the launcher's history does.
    const connection = new rpc.Connection(s.env.CORGI_SOCKET);
    try {
      await connection.call("session.command", {
        command: {
          "agent.resume": {
            workspace: made.workspace,
            cwd: app(s),
            provider: "claude",
            session,
            name: "Plan the release",
          },
        },
      });
    } finally {
      connection.close();
    }
    for (const w of before)
      if (w.id !== made.workspace && (w.model?.tabs?.length ?? 0) === 0)
        s.corgi(["workspace", "close", String(w.id)], false);
  },

  intro() {
    return [
      "Claude signed in twice, both accounts reading one conversations folder; an agent in the middle of a conversation.",
      ...table([
        ["right-click", "the agent in the sidebar: Resume as… sits under Fork"],
        ["a", "in the agent's menu: the entries that can continue it; Enter switches this pane to Work"],
        ["a again", "after the switch: Claude Code, the default account, is the way back"],
        ["shell", "corgi list --json: the same pane and session"],
      ]),
    ];
  },
};
