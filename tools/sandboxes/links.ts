/** Two browser links in one workspace. Only the API prints a stack trace. */
import { join } from "node:path";
import { shellQuote } from "../../src/os";
import type { World } from "../sandbox";

export const world: World = {
  configure(s) {
    s.settings({ sidebar_render: "unified_workspace", sidebar_sorts: { unified_workspace: "activity" } });
  },
  seed(s) {
    s.write(
      join(s.dir, "server.ts"),
      `
const api = process.argv[2] === "api";
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(api ? "Example API" : "Preview") });
console.log((api ? "API" : "Preview") + " listening at " + server.url);
if (api) {
  function loadProfile() { throw new Error("Profile store unavailable"); }
  try { loadProfile(); } catch (error) { console.error(error.stack); }
}
`,
    );
  },
  arrange(s) {
    const workspace = String(s.corgi(["workspace", "list"]).workspaces[0].id);
    s.corgi(["workspace", "edit", workspace, "--name", "storefront", "--cwd", s.dir]);
    for (const name of ["preview", "api"]) {
      const command = [process.execPath, join(s.dir, "server.ts"), name].map(shellQuote).join(" ");
      s.corgi(["tab", "new", "--workspace", workspace, "--name", name, "--cwd", s.dir, "--command", command]);
    }
  },
  intro() {
    return ["The storefront workspace serves a preview and an API. The API prints a stack trace and its link shows !."];
  },
};
