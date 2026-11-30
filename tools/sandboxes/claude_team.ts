//! A real Claude Code team against a local scripted model.
import { join } from "node:path";
import { realpathSync } from "node:fs";
import type { World } from "../sandbox";
import { quote } from "../../src/os";
export const world: World = {
  seed(s) {
    const project = realpathSync(s.dir);
    s.write(
      join(s.home, ".claude", ".claude.json"),
      JSON.stringify({
        hasCompletedOnboarding: true,
        hasTrustDialogAccepted: true,
        projects: { [project]: { hasTrustDialogAccepted: true } },
        customApiKeyResponses: { approved: ["sk-ant-fixture"], rejected: [] },
      }),
    );
    s.write(
      join(s.home, ".claude", "settings.json"),
      JSON.stringify({ teammateMode: "in-process", autoUpdates: false }),
    );
  },
  arrange(s) {
    const claude = Bun.which("claude");
    if (!claude) throw Error("This sandbox needs Claude Code with in-process teams and mods");
    const initial = s.corgi(["workspace", "list"]).workspaces;
    const w = s.corgi(["workspace", "new", "Team completion", "--cwd", s.dir]);
    const tab = (name: string, command: string) =>
      s.corgi(["tab", "new", "--workspace", String(w.workspace), "--name", name, "--cwd", s.dir, "--command", command]);
    const model = join(s.root, "tools/sandboxes/claude_team/model.ts");
    tab("Run log", ["exec", quote(process.execPath), quote(model), quote(s.dir), quote(s.exe)].join(" "));
    const args = [
      "--permission-mode",
      "default",
      "--model",
      "haiku",
      "--tools",
      "Agent,SendMessage",
      "--allowedTools",
      "Agent,SendMessage",
      "--strict-mcp-config",
      "--system-prompt",
      "Follow the local test fixture.",
      "--",
      "Ask a teammate to review the change.",
    ];
    tab(
      "Team lead",
      [
        "while [ ! -s team-model-url ] || [ ! -e team-start ]; do sleep 0.1; done",
        "unset CLAUDE_CODE_OAUTH_TOKEN ANTHROPIC_AUTH_TOKEN CLAUDE_CODE_USE_BEDROCK CLAUDE_CODE_USE_VERTEX CLAUDE_CODE_USE_FOUNDRY",
        'export ANTHROPIC_BASE_URL="$(cat team-model-url)" ANTHROPIC_API_KEY=sk-ant-fixture CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1 ENABLE_TOOL_SEARCH=false CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_AUTOUPDATER=1',
        ["exec", quote(realpathSync(claude)), ...args.map(quote)].join(" "),
      ].join("; "),
    );
    s.corgi(["tab", "close", String(w.tab)]);
    for (const old of initial)
      if (!old.model?.tabs?.length && old.id !== w.workspace) s.corgi(["workspace", "close", String(old.id)], false);
  },
  intro: () => [
    "Open Run log and press Enter to start the review. The local model holds the teammate for five seconds.",
  ],
};
