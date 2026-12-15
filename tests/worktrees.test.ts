import { mkdirSync, writeFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { Runtime, screen_text } from "./runtime";
import { Viewer } from "./viewer_client";
import { gitRepository, registerCase, run } from "./support";
import { Connection } from "../src/rpc";

class Worktrees extends Runtime {
  async git(cwd: string, ...args: string[]) {
    return (await run(["git", "-C", cwd, ...args], { env: this.env })).stdout;
  }
  async configure() {
    const root = this.temp.name;
    await gitRepository(root, this.env);
    mkdirSync(join(root, ".worktrees"));
    await this.git(root, "worktree", "add", "-b", "feat/search", join(root, ".worktrees/search"));
    await this.git(root, "worktree", "add", "-b", "fix/clipboard", join(root, ".worktrees/clipboard"));
    await this.git(join(root, ".worktrees/search"), "commit", "--allow-empty", "-m", "feature");
    const project = join(this.env.CLAUDE_CONFIG_DIR!, "projects", "worktrees");
    mkdirSync(project, { recursive: true });
    for (let i = 0; i < 5; i++)
      writeFileSync(
        join(project, `00000000-0000-4000-8000-00000000000${i}.jsonl`),
        JSON.stringify({
          type: "user",
          cwd: realpathSync(join(root, ".worktrees/clipboard")),
          message: { role: "user", content: `Checkout history ${i}` },
        }) + "\n",
      );
  }
  async test_count_hover_details_and_pinning_use_real_git_without_agents() {
    await this.command("workspace.edit", { target: (await this.session()).workspaces[0].id, cwd: this.temp.name });
    await this.advance(4);
    await this.until(async () => (await this.session()).workspaces[0].worktrees?.entries.length === 3);
    const a = await Viewer.create(this, 120, 38),
      b = await Viewer.create(this, 120, 38);
    await this.advance(4);
    await this.until(async () => (await this.session()).workspaces[0].worktrees?.entries.length === 3);
    this.assertIn("2 worktrees", (await a.poll()).data);
    await a.input("\x1b[<35;20;4M");
    await a.advance(0.6);
    this.assertIn("Compared with local main", (await a.poll()).data);
    this.assertNotIn("Compared with local main", (await b.poll()).data);
    // The overview sorts by last edit; the history belongs to this checkout.
    await a.action("worktree-select", realpathSync(join(this.temp.name, ".worktrees/clipboard")));
    await this.until(async () => (await a.poll()).data.includes("Checkout history"), 15);
    this.assertNotIn("… more", (await a.poll()).data);
    this.assertIn("╭┄┄┄", (await a.poll()).data);
    await this.until(
      async () =>
        (await this.session()).workspaces[0].worktrees.entries.find((e: any) => e.branch === "refs/heads/feat/search")
          ?.comparison?.ahead === 1,
    );
    await a.input("\x1b[B");
    this.assertIn("Compared with local main", (await a.poll()).data);
    writeFileSync(join(this.temp.name, ".worktrees/search/new-file"), "work\n");
    await this.advance(4);
    await this.until(
      async () =>
        (await this.session()).workspaces[0].worktrees.entries.find((e: any) => e.branch === "refs/heads/feat/search")
          ?.changes?.untracked === 1,
    );
    const frame = (await a.poll()).data,
      screen = screen_text(frame, 120, 38).join("\n");
    for (const header of ["AGENTS", "VS MAIN", "AGE", "EDITED", "UNCOMMITTED CHANGES"]) this.assertIn(header, screen);
    // The untracked file's one line.
    this.assertIn("1 file  +1 −0", screen);
    this.assertNotIn("Summary", frame);
    await a.input("\x1b[27u");
    this.assertNotIn("Compared with local main", (await a.poll()).data);
    this.assertIn("2 worktrees", a.state.data);
    await a.input("\x1b[<0;20;4M\x1b[<0;20;4m");
    await a.action("worktree-select", realpathSync(join(this.temp.name, ".worktrees/clipboard")));
    await a.input("\r");
    this.assertNotIn("Compared with local main", (await a.poll()).data);
    // Entering the checkout brings its three newest conversations back asleep.
    await this.until(async () => (await this.panes()).filter((p: any) => p.dormant).length === 3);
    for (const p of (await this.panes()).filter((p: any) => p.dormant)) {
      this.assertTrue(p.agent.name.startsWith("Checkout history"), p.agent.name);
      this.assertEqual([p.provider, p.state, p.pid > 0], ["claude", "idle", false]);
      this.assertIn("--resume", p.restoring);
    }
    const [first] = (await this.panes()).filter((p: any) => p.dormant);
    await this.command("pane.wake", { target: first.id });
    await this.until(async () => (await this.panes()).find((p: any) => p.id === first.id)?.pid > 0);
    await a.advance(0.5);
    this.assertIn("Checkout history", (await a.poll()).data);
    this.assertNotIn("╭┄┄┄", a.state.data);
  }
  async test_background_snapshot_requests_details_without_opening_a_viewer() {
    const before = await this.session(),
      workspace = before.workspaces[0].id;
    await this.command("workspace.edit", { target: workspace, cwd: this.temp.name });
    writeFileSync(join(this.temp.name, ".worktrees/search/background-file"), "work\n");
    const connection = new Connection(this.path, { timeout_ms: 10000 });
    try {
      await connection.call("session.snapshot", { worktree_detail: workspace });
      await this.until(async () => {
        const state = await this.session();
        return (
          state.workspaces[0].worktrees?.entries.find((entry: any) => entry.branch === "refs/heads/feat/search")
            ?.changes?.untracked === 1
        );
      });
      this.assertEqual((await this.rpc({ op: "viewer.list" })).viewers, []);
      this.assertEqual((await this.session()).panes.length, before.panes.length);
      await connection.call("session.snapshot", { worktree_detail: null });
    } finally {
      connection.close();
    }
  }
  async test_resumed_viewer_requests_background_worktree_details_without_a_stream() {
    const before = await this.session(),
      workspace = before.workspaces[0].id;
    await this.command("workspace.edit", { target: workspace, cwd: this.temp.name });
    const old = new Connection(this.path, { timeout_ms: 10000 }),
      next = new Connection(this.path, { timeout_ms: 10000 });
    try {
      const { link } = await old.call("link.open");
      await old.call("viewer.open", { cwd: this.temp.name });
      const panes = (await this.session()).panes.length;
      old.close();
      this.assertTrue((await next.call("link.resume", { link })).viewer);
      writeFileSync(join(this.temp.name, ".worktrees/search/after-reconnect"), "work\n");
      await next.call("session.snapshot", { worktree_detail: workspace });
      await this.until(async () => {
        const state = await this.session();
        return (
          state.workspaces[0].worktrees?.entries.find((entry: any) => entry.branch === "refs/heads/feat/search")
            ?.changes?.untracked === 1
        );
      });
      this.assertEqual((await this.session()).panes.length, panes);
      await next.call("session.snapshot", { worktree_detail: null });
    } finally {
      old.close();
      next.close();
    }
  }
}
registerCase("Worktrees", Worktrees, { concurrent: true });
