/** Drives Antigravity's reporting hooks and session index without signing in. */
import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { quote } from "../../src/os";
import { directory } from "../../src/providers/antigravity/config";
import { database } from "../../src/providers/antigravity/summaries";
import type { World } from "../sandbox";

const lead = "11111111-1111-4111-8111-111111111111";
const scout = "22222222-2222-4222-8222-222222222222";
const reviewer = "33333333-3333-4333-8333-333333333333";

export const world: World = {
  seed(s) {
    const root = directory(s.home),
      lock = join(root, "presence", lead + ".lock");
    mkdirSync(join(root, "presence"), { recursive: true });
    const db = new Database(database(root));
    try {
      db.exec(
        "CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, parent_conversation_id TEXT, title TEXT, agent_name TEXT, workspace_uris TEXT, status TEXT, killed INTEGER, last_modified_time TEXT)",
      );
      const insert = db.query(
        "INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, '[]', 'CASCADE_RUN_STATUS_IDLE', 0, datetime('now'))",
      );
      insert.run(lead, "", "Release review", "");
      insert.run(scout, lead, "Inspect changes", "Scout");
      insert.run(reviewer, scout, "Verify patch", "Reviewer");
    } finally {
      db.close();
    }
    const sender = quote(join(s.root, "native/zig-out/bin/corgi-hook"));
    const hook = (conversationId: string, hookEventName: string, fields = {}) =>
      `printf '%s' ${quote(JSON.stringify({ conversationId, hookEventName, ...fields }))} | ${sender} hook antigravity`;
    const file = join(s.home, "bin", "agy");
    s.write(
      file,
      [
        "#!/bin/sh",
        `exec 3>${quote(lock)}`,
        "echo 'Release review'",
        "echo 'Press Enter to start the scout and reviewer.'",
        "read -r _",
        hook(lead, "PreInvocation", { initialNumSteps: 0 }),
        hook(scout, "PreInvocation", { initialNumSteps: 0 }),
        hook(reviewer, "PreInvocation", { initialNumSteps: 0 }),
        "echo 'Scout is inspecting the changes. Reviewer is verifying the patch.'",
        "echo 'Press Enter to request approval.'",
        "read -r _",
        hook(reviewer, "PreToolUse", { toolCall: { id: "ask", name: "ask_permission", args: {} } }),
        "echo 'Reviewer needs approval to apply the patch.'",
        "echo 'Press Enter to approve.'",
        "read -r _",
        hook(reviewer, "PostToolUse", { toolCall: { id: "ask", name: "ask_permission", args: {} } }),
        ...[reviewer, scout, lead].map(id => hook(id, "Stop", { terminationReason: "NO_TOOL_CALL", fullyIdle: true })),
        "echo 'Review complete.'",
        "read -r _",
      ].join("\n") + "\n",
    );
    chmodSync(file, 0o755);
  },
  arrange(s) {
    const existing = s.corgi(["workspace", "list"]).workspaces;
    const w = s.corgi(["workspace", "new", "Antigravity", "--cwd", s.dir]);
    const tab = s.corgi([
      "tab",
      "new",
      "--workspace",
      String(w.workspace),
      "--name",
      "Review",
      "--command",
      "exec " + quote(join(s.home, "bin", "agy")),
    ]);
    s.corgi(["tab", "close", String(w.tab)]);
    for (const old of existing) if (!old.model?.tabs?.length) s.corgi(["workspace", "close", String(old.id)], false);
    s.corgi(["focus", String(tab.pane)], false);
  },
  intro: () => [
    "Press Enter in the Review pane to advance. Hover the subagent count to see the reviewer request approval.",
  ],
};
