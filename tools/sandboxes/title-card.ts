/** A trick whose title item has a card: a list of machines, and questions that open it. */
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { table, type World } from "../sandbox";

export const world: World = {
  seed(s) {
    s.run(["mkdir", "-p", join(s.dir, "app")]);
    s.write(
      join(s.home, ".claude/.claude.json"),
      JSON.stringify({ oauthAccount: { emailAddress: "me@example.com" }, hasCompletedOnboarding: true }),
    );
    const trick = join(s.home, ".config/corgi/tricks/messages");
    s.write(
      join(trick, "trick.toml"),
      'version = 1\nid = "messages"\nentry = "main.mjs"\ndescription = "Asks before machines message each other."\n',
    );
    s.write(join(trick, "main.mjs"), readFileSync(join(s.root, "tools/sandboxes/title-card/main.mjs"), "utf8"));
  },
  arrange(s) {
    const app = realpathSync(join(s.dir, "app"));
    const before: { id: number }[] = s.corgi(["workspace", "list"])?.workspaces ?? [];
    const made: { workspace: number; tab: number } = s.corgi(["workspace", "new", "App", "--cwd", app]);
    s.corgi(["tab", "rename", String(made.tab), "shell"]);
    const tab = ["tab", "new", "--workspace", String(made.workspace), "--name", "Debaser run", "--cwd", app];
    s.corgi([...tab, "--command", "claude"]);
    for (const w of before) if (w.id !== made.workspace) s.corgi(["workspace", "close", String(w.id)], false);
  },

  intro() {
    return [
      "A trick keeps ⇄ in the sidebar's title row, with a card that lists machines and asks questions.",
      ...table([
        ["work, stop", "type each in turn in the fake agent: its question opens the card, and typing goes on"],
        ["hover ⇄", "for a second: the card shows while the pointer is on either"],
        ["click ⇄", "hold the card: arrows, Tab and Enter, Esc or a click outside to close"],
        ["prefix U", "give the card that shows the keys"],
        ["×", "dismiss a question; ⇄1 stays, and a click brings it back"],
      ]),
    ];
  },
};
