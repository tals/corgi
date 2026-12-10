import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { Runtime, EXE, layout_tree, Viewer } from "./runtime";
import { Lines, registerCase, run, shellJoin } from "./support";
import { write_ordinary_agent } from "./provider_sim";
import { Provider } from "../src/providers";

class AgentCli extends Runtime {
  async configure() {
    // Start in the isolated directory so repository tracker updates cannot race CLI snapshots.
    await run([EXE, "start"], { env: this.env, cwd: this.temp.name });
  }
  async cli(args: any[], { caller, error, stdin }: { caller?: number; error?: string; stdin?: string } = {}) {
    const env = { ...this.env };
    delete env.CORGI_PANE;
    if (caller !== undefined) env.CORGI_PANE = String(caller);
    const words = args.map(String),
      end = words.includes("--") ? words.indexOf("--") : words.length;
    words.splice(end, 0, "--json");
    const p = await run([EXE, ...words], {
      env,
      input: stdin,
      check: false,
    });
    if (error !== undefined) {
      this.assertNotEqual(p.code, 0, p.stdout);
      this.assertEqual(JSON.parse(p.stderr).err, error);
      this.assertEqual(p.stdout, "");
      return p.code;
    }
    this.assertEqual(p.code, 0, [args, p.stderr, p.stdout]);
    return JSON.parse(p.stdout);
  }
  async new(name = "tab", workspace = 1) {
    return (await this.cli(["tab", "new", "--name", name, "--workspace", workspace])).result;
  }
  async snapshot() {
    return (await this.cli(["list"])).result;
  }
  async topology() {
    return (await this.snapshot()).workspaces.map((w: any) => [w.id, w.model.tabs]);
  }
  async test_memory_lines_reach_the_prompt_session_they_ran_for() {
    const ident = (
      await this.rpc({ op: "headless.start", prompt: "test/init", provider: "codex", cwd: this.temp.name, corgi: true })
    ).session;
    const session = (await this.snapshot()).headless_sessions.find((s: any) => s.session === ident);
    const memory = (args: string[], env: Record<string, string | undefined>) =>
      run([EXE, "memory", ...args], { env: { ...this.env, CORGI_PANE: undefined, ...env } });
    // The model's: run with the session's id, as the daemon starts it.
    await memory(["add", "Ships Fridays"], { CORGI_HEADLESS_ID: String(session.id) });
    // The user's, in their own shell: no session to tell.
    await memory(["add", "Deploys from main"], {});
    const events = (await this.rpc({ op: "headless.events", provider: "codex", session: ident })).events,
      lines = events.filter((e: any) => e.event.kind === "memory").map((e: any) => e.event.line);
    this.assertEqual(lines, ["- Ships Fridays"]);
  }
  async test_layout_moves_keep_processes_and_tree() {
    const one = await this.new("one"),
      two = await this.new("two");
    const split = (await this.cli(["pane", "split", one.pane, "--down"])).result;
    const before = await this.snapshot(),
      sourceTree = layout_tree(before.workspaces[0]);
    const pids = Object.fromEntries(before.panes.map((p: any) => [p.id, p.pid]));
    await this.cli(["tab", "rename", one.tab, "Backend"]);
    await this.cli(["tab", "move", one.tab, "--after", two.tab]);
    this.assertEqual(
      (await this.snapshot()).workspaces[0].model.tabs.map((t: any) => t.id),
      [two.tab, one.tab],
    );
    await this.cli(["tab", "merge", one.tab, "--right-of", two.pane]);
    this.assertEqual((await this.snapshot()).workspaces[0].model.tabs.length, 1);
    this.assertEqual(layout_tree((await this.snapshot()).workspaces[0]).split.second, sourceTree);
    const detached = (await this.cli(["pane", "move", split.pane, "--new-tab", "--name", "Logs"])).result;
    this.assertNotEqual(detached.tab, one.tab);
    await this.cli(["pane", "move", split.pane, "--above", one.pane]);
    await this.cli(["pane", "swap", split.pane, two.pane]);
    this.assertEqual(Object.fromEntries((await this.snapshot()).panes.map((p: any) => [p.id, p.pid])), pids);
    for (const pid of Object.values(pids)) process.kill(pid as number, 0);
  }
  async test_cross_workspace_current_and_atomic_failures() {
    const one = await this.new(),
      split = (await this.cli(["pane", "split", one.pane, "--left"])).result;
    const ws = (
      await this.command("workspace.create", {
        name: "other",
        cwd: this.temp.name,
      })
    ).workspace;
    await this.cli(["tab", "move", one.tab, "--workspace", ws]);
    const here = (await this.cli(["current"], { caller: split.pane })).result;
    this.assertEqual(here.workspace, ws);
    this.assertEqual(here.tab, one.tab);
    await this.cli(["tab", "rename", "current", "Moved"], {
      caller: split.pane,
    });
    const two = await this.new("destination");
    await this.cli(["pane", "move", "current", "--below", two.pane], {
      caller: split.pane,
    });
    this.assertEqual((await this.cli(["current"], { caller: split.pane })).result.workspace, 1);
    const before = await this.topology();
    await this.cli(["tab", "merge", two.tab, "--right-of", split.pane], {
      error: "InvalidDestination",
    });
    await this.cli(["pane", "move", one.pane, "--right-of", 999999], {
      error: "NoPane",
    });
    await this.cli(["pane", "resize", one.pane, "--width", "60%"], {
      error: "NoSplit",
    });
    this.assertEqual(await this.topology(), before);
    await this.cli(["pane", "swap", one.pane, two.pane]);
    this.assertEqual((await this.cli(["current"], { caller: one.pane })).result.workspace, 1);
    this.assertEqual((await this.cli(["current"], { caller: two.pane })).result.workspace, ws);
  }
  async test_split_resize_and_close() {
    const one = await this.new(),
      split = (await this.cli(["pane", "split", one.pane, "--left"])).result;
    this.assertEqual(layout_tree((await this.snapshot()).workspaces[0]).split.first.pane, split.pane);
    await this.cli(["pane", "resize", one.pane, "--width", "60%"]);
    this.assertEqual(layout_tree((await this.snapshot()).workspaces[0]).split.ratio, 400);
    await this.cli(["pane", "close", split.pane]);
    this.assertEqual((await this.snapshot()).panes.length, 1);
    await this.cli(["tab", "close", one.tab]);
    this.assertEqual((await this.snapshot()).panes, []);
  }
  async test_log_reads_events_across_workspaces() {
    const ws = (await this.command("workspace.create", { name: "other", cwd: this.temp.name })).workspace,
      one = await this.new(),
      two = await this.new("tab", ws);
    const page = await this.cli(["log", "pane.opened", "--limit", "2"], { caller: one.pane });
    this.assertEqual(
      page.entries.map((e: any) => [e.kind, e.message, e.source, e.subject.id]),
      [
        ["pane.opened", "opened", "daemon", one.pane],
        ["pane.opened", "opened", "daemon", two.pane],
      ],
    );
    this.assertEqual(page.path, join(this.temp.name, "server.log"));
    this.assertEqual(page.entries, (await this.rpc({ op: "log.list", query: "pane.opened", limit: 2 })).entries);
    const disk = readFileSync(join(this.temp.name, "server.log"), "utf8")
      .split("\n")
      .filter(line => line.startsWith("info(runtime): "))
      .map(line => JSON.parse(line.slice("info(runtime): ".length)))
      .filter(e => e.kind === "pane.opened" && [one.pane, two.pane].includes(e.subject.id));
    this.assertEqual(
      disk.map(e => [e.subject.id, e.at]),
      page.entries.map((e: any) => [e.subject.id, e.at]),
    );
    this.assertIn(`opened  daemon  pane ${two.pane}`, await this.run_cli("log", "pane.opened", "--limit", "1"));
  }
  async test_docs_show_the_current_shortcuts() {
    const table = (await run([EXE, "keys"])).stdout;
    this.assertIn("| New tab (agent picker) |", table);
    const reference = readFileSync(join(import.meta.dir, "../docs/reference.md"), "utf8");
    this.assertIn(table, reference, "docs/reference.md is stale: paste in the table `corgi keys` prints");
  }
  async test_discovery_errors_and_terminal_io() {
    for (const args of [
      ["--help"],
      ["--skill"],
      ["--skill", "--help"],
      ["tab"],
      ["pane"],
      ["pane", "move", "--help"],
      ["claim", "--help"],
      ["shutdown", "--help"],
      ["shutdown", "--name", "--help"],
      ["help", "pane", "read"],
      ["account", "remove", "--help"],
    ])
      await run([EXE, ...args], {
        env: { ...this.env, CORGI_SOCKET: this.temp.name + "/absent.sock" },
      });
    this.assertIn("Otherwise run: corgi --skill", await this.run_cli("help", "--all"));
    this.assertEqual(
      await this.cli(["pane", "split", "current", "--right"], {
        error: "NoCallerPane",
      }),
      2,
    );
    const one = await this.new();
    await this.cli(["pane", "send", one.pane, "--stdin", "--enter"], {
      stdin: "printf 'cli_marker_123\\n'",
    });
    await this.until(async () => (await this.cli(["pane", "read", one.pane])).result.text.includes("cli_marker_123"));
    this.assertIn("cli_marker_123", await this.run_cli("pane", "read", String(one.pane)));
    this.assertIn(`    pane ${one.pane}`, await this.run_cli("list"));
    // A shell would run a message as a command.
    await this.cli(["message", `pane:${one.pane}`, "printf 'message_marker_456\\n'"], { error: "NoAgent" });
    await this.cli(["message", "headless:999", "hello"], { error: "NoAgent" });
    await this.cli(["message", "claude:not-running", "hello"], { error: "AgentNotRunning" });
    const ident = (
      await this.rpc({ op: "headless.start", prompt: "test/init", provider: "codex", cwd: this.temp.name })
    ).session;
    const headless = (await this.snapshot()).headless_sessions.find((s: any) => s.session === ident);
    this.assertIn(`messaged headless:${headless.id}`, await this.run_cli("message", `codex:${ident}`, "follow up"));
    await this.rpc({ op: "headless.stop", provider: "codex", session: ident });
    await this.until(
      async () => !(await this.snapshot()).headless_sessions.some((s: any) => s.session === ident && !s.exited),
    );
    await this.cli(["message", `codex:${ident}`, "after stop"], { error: "AgentNotRunning" });
    await this.cli(["pane", "keys", one.pane, "ctrl+c"]);
    await this.cli(["focus", one.pane, "--viewer", 999], { error: "NoViewer" });
  }
  async test_bridge_claims_scrape_screens_survive_reload_and_expire_with_the_owner() {
    const owner = Bun.spawn(["/bin/sleep", "60"], { env: this.env, stdout: "ignore", stderr: "ignore" });
    try {
      const one = (
        await this.cli([
          "tab",
          "new",
          "--workspace",
          1,
          "--command",
          "printf '\\033]0;⠋ Remote task\\007BRIDGE_WORKING\\nWorking (esc to interrupt)\\n'; read stage; printf '\\033[2J\\033[H\\033]0;✳ Ready\\007'; read stage; printf '\\033[2J\\033[H\\033]0;⠋ Next task\\007Working (esc to interrupt)\\n'; read stage",
        ])
      ).result;
      const state = async () => (await this.snapshot()).panes.find((p: any) => p.id === one.pane).agent;
      await this.until(async () => (await this.cli(["pane", "read", one.pane])).result.text.includes("BRIDGE_WORKING"));
      const other = await this.new("viewer"),
        viewer = await Viewer.create(this);
      await viewer.focus(other.pane);
      await this.cli(["claim", "claude"], { caller: one.pane });
      await this.until(async () => (await state()).state === "working");
      await this.cli(["claim", "--clear"], { caller: one.pane });
      this.assertEqual((await state()).provider, null);
      this.assertEqual((await state()).observation.completed, 0);
      await this.cli(["claim", "claude", "--pane", one.pane, "--owner", owner.pid]);
      await this.until(async () => (await state()).state === "working");
      await this.cli(["claim", "--clear", "--pane", one.pane], { error: "AgentClaimed" });
      this.assertEqual((await state()).provider, "claude");
      const before = (await this.session()).server_pid;
      await this.rpc({ op: "server.reload", executable: EXE });
      this.assertNotEqual((await this.session()).server_pid, before);
      this.assertEqual([(await state()).provider, (await state()).state], ["claude", "working"]);
      this.assertEqual((await state()).session, "");
      await this.cli(["pane", "keys", one.pane, "enter"]);
      await this.until(async () => (await state()).observation.completed === 1);
      this.assertEqual([(await state()).state, (await state()).attention], ["idle", "finished"]);
      this.assertEqual((await state()).observation.source, "screen");
      await this.settle();
      this.assertEqual((await state()).observation.completed, 1);
      await this.advance(2);
      await this.until(async () => {
        await viewer.poll();
        return viewer.events.some(event => event.type === "bell" && event.kind === "finished");
      });
      await viewer.focus(one.pane);
      await this.until(async () => (await state()).observation.read === 1);
      this.assertEqual((await state()).attention, "none");
      await this.cli(["pane", "keys", one.pane, "enter"]);
      await this.until(async () => (await state()).state === "working");
      owner.kill();
      await owner.exited;
      await this.until(async () => (await state()).provider === null);
      this.assertEqual((await state()).observation.completed, 1);
    } finally {
      owner.kill();
      await owner.exited;
    }
  }
  async test_autodetected_agents_share_screen_completion_without_claims_or_hooks() {
    const other = await this.new("viewer"),
      viewer = await Viewer.create(this);
    await viewer.focus(other.pane);
    for (const provider of ["codex", "claude"]) {
      const executable = write_ordinary_agent(join(this.temp.name, provider)),
        one = await this.new(provider),
        state = async () => (await this.snapshot()).panes.find((p: any) => p.id === one.pane).agent;
      await this.cli(["pane", "send", one.pane, shellJoin([executable, "--working"]), "--enter"]);
      await this.until(async () => (await state()).state === "working");
      this.assertEqual([(await state()).provider, (await state()).session], [provider, ""]);
      this.assertEqual((await state()).observation.completed, 0);
      await viewer.poll();
      const bell = viewer.state.bell_seq;
      await this.cli(["pane", "send", one.pane, "stop", "--enter"]);
      await this.until(async () => (await state()).observation.completed === 1);
      this.assertEqual([(await state()).state, (await state()).attention], ["idle", "finished"]);
      this.assertEqual((await state()).observation.source, "screen");
      await this.advance(2);
      await this.until(async () => {
        await viewer.poll();
        return viewer.state.bell_seq > bell && viewer.state.bell_kind === "finished";
      });
      await viewer.focus(one.pane);
      await this.until(async () => (await state()).observation.read === 1);
      await viewer.focus(other.pane);
      // Without a conversation to reach, a message is typed and submitted, but
      // only where Corgi can't tell or can see an empty composer: this stand-in
      // draws none of Codex's.
      if (provider === "claude")
        this.assertIn(`typed into pane ${one.pane}`, await this.run_cli("message", String(one.pane), "work"));
      else {
        await this.cli(["message", one.pane, "work"], { error: "AgentBusy" });
        await this.cli(["pane", "send", one.pane, "work", "--enter"]);
      }
      await this.until(async () => (await state()).state === "working");
      await this.cli(["pane", "send", one.pane, "exit", "--enter"]);
      await this.until(async () => (await state()).provider === null);
      await this.cli(["message", one.pane, "work"], { error: "NoAgent" });
      this.assertEqual((await state()).observation.completed, 1);
      this.assertEqual((await state()).observation.read, 1);
    }
  }
  async test_viewers_keep_selection_and_explicit_focus() {
    const one = await this.new("one"),
      two = await this.new("two");
    const left = await Viewer.create(this),
      right = await Viewer.create(this);
    await left.focus(one.pane);
    await right.focus(two.pane);
    const before = (await this.cli(["list"])).viewers;
    await this.cli(["tab", "rename", one.tab, "renamed"]);
    await this.cli(["tab", "move", one.tab, "--after", two.tab]);
    await this.cli(["pane", "split", one.pane, "--down"]);
    await left.poll();
    await right.poll();
    this.assertEqual((await this.cli(["list"])).viewers, before);
    const viewerId = before.find((v: any) => v.pane === one.pane).id;
    await this.cli(["focus", two.pane, "--viewer", viewerId]);
    await left.poll();
    await right.poll();
    this.assertTrue((await this.cli(["list"])).viewers.every((v: any) => v.pane === two.pane));
  }
  async test_cwd_and_scrollback() {
    const path = join(this.temp.name, "project");
    mkdirSync(path);
    const folder = realpathSync(path);
    const one = (await this.cli(["tab", "new", "--workspace", 1, "--cwd", folder])).result;
    const split = (await this.cli(["pane", "split", "current", "--up"], { caller: one.pane })).result;
    this.assertEqual((await this.snapshot()).panes.find((p: any) => p.id === split.pane).cwd, folder);
    const pane = (await this.cli(["tab", "new"], { caller: split.pane })).result;
    this.assertEqual((await this.snapshot()).panes.find((p: any) => p.id === pane.pane).cwd, folder);
    await this.cli([
      "pane",
      "send",
      one.pane,
      "i=0; while [ $i -lt 150 ]; do printf 'row_%03d\\n' $i; i=$((i+1)); done",
      "--enter",
    ]);
    await this.until(async () =>
      (await this.cli(["pane", "read", one.pane, "--lines", 10])).result.text.includes("row_149"),
    );
    const recent = (await this.cli(["pane", "read", one.pane, "--lines", 100])).result.text;
    this.assertIn("row_080", recent);
    this.assertNotIn("row_000", recent);
    this.assertLessEqual(recent.trimEnd().split("\n").length, 100);
    this.assertEqual(
      (
        await this.raw_rpc({
          op: "session.command",
          command: { "pane.move": { target: one.pane } },
        })
      ).err,
      "MissingField",
    );
  }
  async test_idle_shells_wait_at_their_prompt() {
    const path = join(this.temp.name, "idle"),
      empty = join(this.temp.name, "empty");
    mkdirSync(path);
    mkdirSync(empty);
    const folder = realpathSync(path),
      idle = async (...args: any[]) =>
        (await this.cli(["pane", "idle", ...args])).panes.map((p: any) => p.pane) as number[];
    const one = (await this.cli(["tab", "new", "--workspace", 1, "--cwd", folder])).result,
      two = (await this.cli(["tab", "new", "--workspace", 1, "--cwd", folder])).result;
    // A pane that runs a command isn't a shell to reuse, even one that became a shell.
    await this.cli(["tab", "new", "--workspace", 1, "--cwd", folder, "--command", "exec /bin/sh"]);
    await this.until(async () => (await idle("--cwd", folder)).length === 2);
    this.assertEqual(await idle("--cwd", folder), [one.pane, two.pane]);
    this.assertEqual(await idle("--cwd", folder, "--workspace", 1, "--first"), [one.pane]);
    await this.cli(["pane", "send", one.pane, "sleep 30", "--enter"]);
    await this.until(async () => (await idle("--cwd", folder, "--first"))[0] === two.pane);
    this.assertEqual(await idle("--cwd", folder), [two.pane]);
    await this.cli(["pane", "keys", one.pane, "ctrl+c"]);
    await this.until(async () => (await idle("--cwd", folder)).length === 2);
    await this.cli(["pane", "send", two.pane, "cd ..", "--enter"]);
    await this.until(async () => (await idle("--cwd", folder)).length === 1);
    this.assertEqual(await idle("--cwd", realpathSync(empty)), []);
    await this.cli(["pane", "idle", "--workspace", 99], { error: "NoWorkspace" });
  }
  async test_launcher_models_works_without_a_pane_or_workspace_argument() {
    const result = await this.cli(["launcher", "models", "codex"]);
    this.assertTrue(Array.isArray(result.models));
  }
  async test_launcher_lists_each_workspace_without_a_filter() {
    const other = (await this.command("workspace.create", { name: "other", cwd: this.temp.name })).workspace;
    await this.cli(["launcher", "hide", "codex", "--workspace", 1]);
    const listed = (await this.cli(["launcher", "list"])).workspaces;
    this.assertEqual(
      listed.map((w: any) => w.id),
      [1, other],
    );
    this.assertTrue(listed[0].agents.find((a: any) => a.agent === "codex").hidden);
    this.assertFalse(listed[1].agents.find((a: any) => a.agent === "codex").hidden);
    const text = await this.run_cli("launcher", "list");
    this.assertIn("workspace 1", text);
    this.assertIn(`workspace ${other}`, text);
  }
  async test_launcher_hides_agents_in_one_workspace() {
    const one = await this.new(),
      other = (await this.command("workspace.create", { name: "other", cwd: this.temp.name })).workspace,
      shown = async (workspace: number) =>
        (await this.cli(["launcher", "list", "--workspace", workspace])).workspaces[0].agents
          .filter((a: any) => a.launcher && !a.hidden)
          .map((a: any) => a.agent);
    await this.cli(["launcher", "hide", "codex", "--workspace", 1]);
    // Inside a pane, its own workspace.
    await this.cli(["launcher", "hide", ...Provider.all.filter(p => p !== "codex")], { caller: one.pane });
    this.assertEqual(await shown(1), []);
    this.assertEqual(await shown(other), ["codex", "claude"]);
    this.assertEqual((await this.snapshot()).workspaces[0].launcher_hidden, Provider.all);
    this.assertEqual((await this.cli(["launcher", "show", "codex", "--workspace", 1])).workspaces[0].agents, [
      { agent: "codex", label: "Codex", launcher: true, hidden: false, options: { flags: "", env: [] }, yolo: false },
    ]);
    // Explicitly adding Codex ends the unconfigured-agent fallback.
    this.assertRegex(
      await this.run_cli("launcher", "list", "--workspace", "1"),
      /claude +Claude Code +not in the launcher/,
    );
    await this.cli(["launcher", "hide", "codex", "nobody", "--workspace", 1], { error: "UnknownAgent" });
    await this.cli(["launcher", "hide", "codex", "--workspace", 99], { error: "NoWorkspace" });
    await this.cli(["launcher", "hide", "codex"], { error: "MissingWorkspace" });
    this.assertEqual(await shown(1), ["codex"]);
    await this.cli(["launcher", "show", "pi", "--workspace", 1]);
    this.assertEqual(await shown(1), ["codex"]);
    this.assertTrue((await this.snapshot()).launcher_added.includes("pi"));
    await this.cli(["launcher", "show", "claude", "--workspace", 1]);
    this.assertEqual(await shown(1), ["codex", "claude"]);
  }
  async test_launcher_configures_clones_and_copies_layout() {
    const other = (await this.command("workspace.create", { name: "other", cwd: this.temp.name })).workspace;
    const run = (...args: (string | number)[]) => this.cli(["launcher", ...args, "--workspace", 1]);
    const rows = (reply: any) => reply.workspaces[0].agents;
    let result = rows(
      await run(
        "clone",
        "codex",
        "--name",
        "Review bot",
        "--model",
        "gpt-test",
        "--effort",
        "high",
        "--env",
        '{"TEST_MODE":"1"}',
      ),
    );
    const clone = result.find((a: any) => a.label === "Review bot");
    this.assertTrue(clone.agent.startsWith("profile/"));
    this.assertEqual(clone.options.model, "gpt-test");
    this.assertEqual(clone.options.effort, "high");
    this.assertEqual(clone.options.env, [["TEST_MODE", "1"]]);
    this.assertEqual(result.find((a: any) => a.agent === "codex").options, { flags: "", env: [] });
    await run("edit", "codex", "--name", "Codex / Astra 🤖");
    this.assertEqual(rows(await run("list")).find((a: any) => a.agent === "codex").label, "Codex / Astra 🤖");
    await this.cli(["launcher", "edit", "codex", "--name", "bad\nname", "--workspace", 1], {
      error: "InvalidAccountName",
    });
    await run("move", "Review bot", "--first");
    await run("hide", "claude");
    await this.cli(["launcher", "copy", "--from", 1, "--workspace", other]);
    const snap = await this.snapshot(),
      one = snap.workspaces.find((w: any) => w.id === 1),
      two = snap.workspaces.find((w: any) => w.id === other);
    this.assertEqual(one.launcher_order, two.launcher_order);
    this.assertEqual(one.launcher_hidden, two.launcher_hidden);
    this.assertEqual(rows(await run("list"))[0].agent, clone.agent);
    await run("edit", "Review bot", "--model", "auto", "--effort", "default", "--env", "{}");
    this.assertEqual(rows(await run("list"))[0].options, { flags: "", env: [] });
    await this.cli(["launcher", "copy", "--from", 999, "--workspace", other], { error: "NoWorkspace" });
    this.assertEqual(
      (await this.snapshot()).workspaces.find((w: any) => w.id === other).launcher_order,
      two.launcher_order,
    );
    await run("remove", clone.agent);
    this.assertTrue(!rows(await run("list")).some((a: any) => a.agent === clone.agent));
    await run("add", "--command", "/bin/echo hello", "--name", "Echo");
    await this.cli(["launcher", "edit", "Echo", "--name", "bad\nname", "--workspace", 1], {
      error: "InvalidAgentName",
    });
    const command = (await this.snapshot()).agent_commands.find((c: any) => c.name === "Echo");
    await this.command("agent.command", {
      index: 0,
      command: command.command,
      name: "Echo",
      original: "echo hello",
      semantics: {
        ...command.semantics,
        provider: "claude",
        account: "/saved/workspace/account",
        model_name: "Saved model",
      },
    });
    const saved = (await this.snapshot()).agent_commands[0];
    await run("clone", "Echo", "--name", "Echo copy");
    const copied = (await this.snapshot()).agent_commands.find((c: any) => c.name === "Echo copy");
    this.assertEqual(copied.original, saved.original);
    this.assertEqual(copied.semantics, saved.semantics);
    this.assertTrue(rows(await run("list")).some((a: any) => a.label === "Echo copy"));
    await run("edit", "Echo copy", "--command", "/bin/echo replaced");
    const edited = (await this.snapshot()).agent_commands.find((c: any) => c.name === "Echo copy");
    this.assertEqual(edited.original, "/bin/echo replaced");
    this.assertEqual(edited.semantics.provider, null);
    this.assertEqual(edited.semantics, command.semantics);
    await run("remove", "Echo copy");
  }
  async test_command_options_launch_processes() {
    const one = (
      await this.cli(["tab", "new", "--workspace", 1, "--command", "printf 'TAB_COMMAND_OK\\n'; exec /bin/sh"])
    ).result;
    const two = (
      await this.cli(["pane", "split", one.pane, "--down", "--command", "printf 'SPLIT_COMMAND_OK\\n'; exec /bin/sh"])
    ).result;
    await this.until(async () => (await this.cli(["pane", "read", one.pane])).result.text.includes("TAB_COMMAND_OK"));
    await this.until(async () => (await this.cli(["pane", "read", two.pane])).result.text.includes("SPLIT_COMMAND_OK"));
  }
  async test_workspace_commands_share_validation_and_error_output() {
    const created = (await this.cli(["workspace", "new", "Project", "--cwd", this.temp.name])).result,
      workspace = created.workspace;
    await this.cli(["workspace", "edit", workspace, "--name", "Renamed"]);
    this.assertEqual(
      (await this.cli(["workspace", "list"])).result.workspaces.find((w: any) => w.id === workspace).name,
      "Renamed",
    );
    await this.cli(["workspace", "close", workspace], {
      error: "WorkspaceNotEmpty",
    });
    await this.cli(["workspace", "switch", workspace], { error: "NoViewer" });
    await this.cli(["pane", "close", created.pane]);
    await this.cli(["workspace", "close", workspace]);
    this.assertNotIn(
      workspace,
      (await this.snapshot()).workspaces.map((w: any) => w.id),
    );
  }
  async test_daemon_has_no_implicit_focus_or_geometry() {
    const one = await this.new(),
      two = await this.new(),
      before = await this.snapshot();
    for (const request of [
      { op: "focus", pane: one.pane },
      { op: "action", name: "next" },
      { op: "workspace.switch", workspace: 1 },
    ])
      this.assertEqual((await this.raw_rpc(request)).err, "NoViewer");
    this.assertEqual((await this.snapshot()).workspaces, before.workspaces);
    this.assertEqual(
      (
        await this.raw_rpc({
          op: "session.command",
          command: { "workspace.create": { cwd: this.temp.name } },
          protocol: 999,
        })
      ).err,
      "UnsupportedProtocol",
    );
    const split = (await this.cli(["pane", "split", one.pane, "--right"])).result;
    this.assertEqual(
      new Set((await this.snapshot()).panes.map((p: any) => JSON.stringify([p.cols, p.rows]))),
      new Set(["[80,24]"]),
    );
    this.assertEqual((await this.cli(["current"], { caller: two.pane })).result.pane, two.pane);
    const other = (
      await this.command("workspace.create", {
        name: "Other",
        cwd: this.temp.name,
      })
    ).workspace;
    this.assertEqual(
      (
        await this.raw_rpc({
          op: "session.command",
          command: { "pane.create": {} },
        })
      ).err,
      "MissingField",
    );
    await this.cli(["tab", "new", "--workspace", other], { caller: one.pane });
    this.assertIn(
      split.pane,
      (await this.snapshot()).panes.map((p: any) => p.id),
    );
  }
  async test_workspace_preference_is_for_attachment_only() {
    const one = await this.new(),
      ws = (
        await this.command("workspace.create", {
          name: "Other",
          cwd: this.temp.name,
        })
      ).workspace;
    const viewer = await Viewer.create(this);
    await viewer.request({ op: "workspace", workspace: ws });
    await viewer.close();
    this.assertEqual(
      (
        await this.raw_rpc({
          op: "session.command",
          command: { "pane.create": {} },
        })
      ).err,
      "MissingField",
    );
    await this.restart_runtime();
    const reopened = await Viewer.create(this);
    this.assertEqual(reopened.state.workspace, ws);
    this.assertNotEqual(reopened.state.pane, one.pane);
  }
  async test_watch_prints_agent_changes_and_follows_the_daemon() {
    const env = { ...this.env };
    delete env.CORGI_PANE;
    const watch = Bun.spawn([EXE, "watch", "--json"], { env, stdout: "pipe", stderr: "inherit" }),
      lines = new Lines(),
      printed: string[] = [];
    void (async () => {
      for await (const chunk of watch.stdout.pipeThrough(new TextDecoderStream())) lines.feed(chunk);
      lines.end();
    })();
    /** The first summary from here on that `match` accepts. */
    const seen = async (match: (summary: any) => boolean) => {
      for (;;) {
        const line = await lines.next(15000);
        printed.push(line);
        if (match(JSON.parse(line))) return JSON.parse(line);
      }
    };
    try {
      const first = await seen(() => true);
      this.assertEqual([first.running, first.counts.agents, first.workspaces[0].id], [true, 0, 1]);
      const executable = write_ordinary_agent(join(this.temp.name, "codex")),
        one = await this.new("agent"),
        agent = (summary: any) => summary.workspaces?.[0]?.agents.find((a: any) => a.pane === one.pane);
      await this.cli(["pane", "send", one.pane, executable, "--enter"]);
      const { status, detail, glyph, corgi, compacting_since, retry_at, ...appeared } = agent(
        await seen(s => agent(s) !== undefined),
      );
      this.assertEqual(appeared, {
        pane: one.pane,
        headless: null,
        title: "Codex",
        provider: "codex",
        starred: false,
        section: "working",
        needs_input: false,
        unread: false,
      });
      // The sidebar's glyph and second line come with it.
      this.assertIn(status, ["starting", "working"]);
      this.assertEqual(
        [typeof detail, typeof glyph, typeof corgi, compacting_since, retry_at],
        ["string", "string", "string", 0, 0],
      );
      await this.cli(["pane", "send", one.pane, "block", "--enter"]);
      const blocked = await seen(s => agent(s)?.needs_input === true);
      this.assertEqual(
        [agent(blocked).section, agent(blocked).status, blocked.counts.needs_input],
        ["working", "needs_input", 1],
      );
      await this.cli(["pane", "send", one.pane, "stop", "--enter"]);
      await seen(s => agent(s)?.needs_input === false);
      // It keeps going through a restart, and says so while there's no daemon.
      await this.run_cli("shutdown");
      await seen(s => s.running === false);
      await this.until(() => !existsSync(this.path));
      await this.run_cli("start");
      await seen(s => s.running === true);
      // Only changes print.
      this.assertTrue(
        printed.every((line, i) => line !== printed[i - 1]),
        printed,
      );
      this.assertEqual(watch.exitCode, null);
    } finally {
      watch.kill();
      await watch.exited;
    }
  }
  async test_pane_status_updates_rings_acknowledges_and_clears_when_owner_exits() {
    const other = await this.new("viewer"),
      whistle = await this.new("Whistle"),
      viewer = await Viewer.create(this);
    await viewer.focus(other.pane);
    await viewer.poll();
    const bell = viewer.state.bell_seq;
    const status = async () => (await this.snapshot()).panes.find((p: any) => p.id === whistle.pane).status;
    // A companion process running in its own pane sets status and exits when signalled.
    const companion = Bun.spawn(
      [
        "/bin/sh",
        "-c",
        `"${EXE}" pane status current --attention needs_input --text "3 questions" --owner "$$" && exec sleep 30`,
      ],
      { env: { ...this.env, CORGI_PANE: String(whistle.pane) }, stdout: "ignore", stderr: "pipe" },
    );
    try {
      await this.until(async () => (await status())?.text === "3 questions");
      this.assertEqual(await status(), {
        state: "blocked",
        attention: "needs_input",
        text: "3 questions",
        name: "",
        changed_at: (await status()).changed_at,
        unread: false,
      });
      this.assertIn("status blocked, needs input (3 questions)", await this.run_cli("list"));
      await this.advance(2);
      await this.until(async () => {
        await viewer.poll();
        return viewer.state.bell_seq > bell && viewer.state.bell_kind === "needs_input";
      });
      // Another live process cannot overwrite or clear it.
      await this.cli(["pane", "status", whistle.pane, "--clear"], { error: "StatusClaimed" });
      // Focusing the pane acknowledges attention while preserving its blocked status.
      await viewer.focus(whistle.pane);
      await this.until(async () => (await status())?.attention === "none");
      this.assertEqual((await status()).state, "blocked");
    } finally {
      companion.kill();
      await companion.exited;
    }
    // Exiting the owning companion process clears the status automatically.
    await this.until(async () => (await status()) === null);
  }
}
registerCase("AgentCli", AgentCli, { inherited: false });
