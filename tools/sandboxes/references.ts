/**
 * The references sandbox: a coordinating agent's report naming other agents'
 * panes, in prose and in a table, and a closed conversation.
 *
 * - report: rest the pointer on a pane to see its agent's card, and click to
 *   go there. The closed conversation asks before it resumes.
 * - parser, website: the workspaces of the agents the report names.
 */
import { join } from "node:path";
import { shellQuote } from "../../src/os";
import { table, type World } from "../sandbox";

/** Whole session IDs: only those are references. */
const parser = "5b0c7d52-6f0e-4c1b-9a55-1f7c2f0d8e11",
  website = "7d1e94a3-20cb-4f6e-8b17-c5a90e63d2f4",
  changelog = "0f315d2b-dd8d-4ce2-93db-6831458ca975";

export const world: World = {
  configure(s) {
    s.settings({ sidebar_render: "unified_workspace" });
  },
  seed(s) {
    s.write(
      join(s.home, ".claude/.claude.json"),
      JSON.stringify({
        oauthAccount: { emailAddress: "sandbox@example.com", accountUuid: "sandbox" },
        hasCompletedOnboarding: true,
      }),
    );
    for (const name of ["parser", "website"]) s.write(join(s.dir, name, "README.md"), `# ${name}\n`);
    const said = [
      { type: "user", message: { role: "user", content: "Write the changelog" } },
      { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Done." }] } },
      { type: "ai-title", aiTitle: "Write the changelog" },
    ].map(line =>
      JSON.stringify({ ...line, sessionId: changelog, cwd: s.dir, timestamp: new Date(Date.now() - 3_600_000) }),
    );
    s.write(
      join(s.home, ".claude/projects", s.dir.replace(/[/.]/g, "-"), `${changelog}.jsonl`),
      said.join("\n") + "\n",
    );
    // The transcript the fake agent reports once it resumes.
    const title = { type: "custom-title", sessionId: changelog, customTitle: "Write the changelog" };
    s.write(join(s.home, `${changelog}.jsonl`), JSON.stringify(title) + "\n");
  },
  arrange(s) {
    const first = s.corgi(["workspace", "list"]).workspaces[0].id;
    s.corgi(["workspace", "edit", String(first), "--name", "coordinator", "--cwd", s.dir]);
    const agent = (name: string, session: string, task: string, state: string, context: number): number => {
      const cwd = join(s.dir, name),
        made = s.corgi(["workspace", "new", name, "--cwd", cwd]),
        command = `claude --resume ${session} --sandbox-name ${shellQuote(task)} --sandbox-state ${state} --sandbox-context ${context}`,
        opened = s.corgi(["tab", "new", "--workspace", String(made.workspace), "--cwd", cwd, "--command", command]);
      s.corgi(["tab", "close", String(made.tab)]);
      return opened.pane;
    };
    const fix = agent("parser", parser, "Fix the parser", "idle", 62),
      check = agent("website", website, "Check the form", "working", 18),
      row = (task: string, where: string, next: string) =>
        `  │ ${task.padEnd(11)} │ ${where.padEnd(8)} │ ${next.padEnd(19)} │`,
      rule = (left: string, cross: string, right: string) =>
        "  " + left + [13, 10, 21].map(n => "─".repeat(n)).join(cross) + right;
    s.write(
      join(s.dir, "report.txt"),
      [
        "> which agents need me?",
        "",
        `⏺ Two agents are open, in panes ${fix}/${check}.`,
        `  Start in pane ${fix}: the parser fix is done and waits for you.`,
        "",
        rule("┌", "┬", "┐"),
        row("Task", "Where", "Next step"),
        rule("├", "┼", "┤"),
        row("Parser", `pane ${fix}`, "Try the error cases"),
        row("Signup form", `pane ${check}`, "Compare the layouts"),
        rule("└", "┴", "┘"),
        "",
        "  pane 99999 is long gone, so it stays plain text.",
        "",
        "  The changelog is finished, and its agent is closed:",
        `  claude:${changelog}`,
        "",
        "",
      ].join("\n"),
    );
    const show = `cat ${shellQuote(join(s.dir, "report.txt"))}; exec cat`;
    s.corgi(["tab", "new", "--workspace", String(first), "--name", "report", "--cwd", s.dir, "--command", show]);
  },
  intro() {
    return [
      "The coordinator's report tab names two agents' panes and a closed conversation.",
      ...table([
        ["rest", "the pointer on a pane: its agent's card opens"],
        ["click", "a pane to go there, or the conversation, which asks before it resumes"],
      ]),
    ];
  },
};
