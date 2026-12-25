import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { Runtime, screen_text } from "./runtime";
import { EXE, ROOT, registerCase, quote } from "./support";
import { NATIVE_PROVIDER, write_executable, write_ordinary_agent } from "./provider_sim";
import * as trickUi from "../src/trick_ui";
import * as palette from "../src/palette";
import type { Color } from "../src/tricks";

class Tricks extends Runtime {
  root!: string;
  company!: string;
  seq = 0;
  async configure() {
    this.env.CORGI_ENV_BASE = this.extraEnv.CORGI_ENV_BASE ?? this.temp.name;
    this.root = join(this.env.XDG_CONFIG_HOME!, "corgi/tricks");
    this.company = join(this.temp.name, "company");
    write_ordinary_agent(join(this.temp.name, "bin", "claude"));
    write_ordinary_agent(join(this.temp.name, "bin", "codex"));
    mkdirSync(this.env.CLAUDE_CONFIG_DIR!, { recursive: true });
    mkdirSync(this.env.CODEX_HOME!, { recursive: true });
    mkdirSync(this.company, { recursive: true });
    this.company = realpathSync(this.company);
    cpSync(join(ROOT, "examples/tricks"), this.root, { recursive: true });
  }
  async hook(pane: number, event: string, provider = "claude", extra = {}) {
    this.seq = Math.max(this.seq + 1, Math.floor(Date.now() * 1000));
    const transcript = join(this.temp.name, `trick-${pane}.jsonl`);
    if (!existsSync(transcript)) writeFileSync(transcript, "");
    const reply = await this.rpc({
      op: "hook",
      pane,
      provider,
      seq: this.seq,
      event: {
        hook_event_name: event,
        session_id: `trick-${pane}`,
        transcript_path: transcript,
        ...extra,
      },
    });
    if (event === "Stop" && provider === "claude")
      appendFileSync(
        transcript,
        JSON.stringify({
          type: "system",
          subtype: "turn_duration",
          sessionId: `trick-${pane}`,
          timestamp: new Date(Math.ceil(this.seq / 1000) + 1).toISOString(),
        }) + "\n",
      );
    return reply;
  }
  async agent(name: string, company: boolean | string = false, provider = "claude") {
    const account = typeof company === "string" ? company : company ? this.company : "";
    if (account) mkdirSync(account, { recursive: true });
    const canonical = account ? realpathSync(account) : "";
    const { pane } = await this.open_pane({
      title: name,
      cwd: this.temp.name,
      command: (account ? `CLAUDE_CONFIG_DIR=${quote(account)} ` : "") + quote(join(this.temp.name, "bin", provider)),
    });
    await this.until(async () =>
      (await this.session()).panes.some(
        (p: any) => p.id === pane && p.agent.provider === provider && p.account === canonical,
      ),
    );
    await this.hook(pane, "SessionStart", provider);
    await this.command("pane.rename", { target: pane, name });
    return pane;
  }
  async shown(text: string) {
    try {
      return await this.until(async () => {
        const state = await this.client!.poll();
        return screen_text(state.data).join("\n").includes(text) ? state.data : null;
      });
    } catch {
      throw Error(
        `Missing ${text}:\n${screen_text((await this.client!.poll()).data).join("\n")}\n${JSON.stringify(await this.rpc({ op: "tricks.list" }))}\n${readFileSync(join(this.temp.name, "server.log"), "utf8")}`,
      );
    }
  }
  async test_default_account_colors_install_and_keep_user_edits_and_disablement() {
    rmSync(this.root, { recursive: true });
    delete this.env.CORGI_TRICKS_DIR;
    await this.restart_runtime();
    const info = await this.rpc({ op: "tricks.list" });
    this.assertEqual(
      info.tricks.map((t: any) => t.id),
      ["account-colors"],
    );
    const file = join(this.root, "account-colors/main.mjs");
    const source = readFileSync(file, "utf8") + "\n// Personal customization\n";
    writeFileSync(file, source);
    writeFileSync(
      join(this.env.CLAUDE_CONFIG_DIR!, ".claude.json"),
      JSON.stringify({ oauthAccount: { emailAddress: "personal@example.com", accountUuid: "personal" } }),
    );
    const pane = await this.agent("Default colors");
    await this.client!.focus(pane);
    await this.until(async () => (await this.client!.poll()).data.includes(trickUi.fg({ syntax: "string" })));
    const palette = JSON.parse(await this.run_cli("tricks", "palette", "show", "account-colors/accounts", "--json"));
    this.assertEqual(palette.assignments.length, 1);
    this.assertEqual(palette.assignments[0].label, "Claude · personal@example.com");
    await this.run_cli("tricks", "palette", "set", palette.ref, palette.assignments[0].key, "#cc8844");
    await this.until(async () => (await this.client!.poll()).data.includes(trickUi.fg("#cc8844")));
    await this.rpc({ op: "tricks.configure", id: "account-colors", enabled: false });
    await this.restart_runtime();
    const restored = await this.rpc({ op: "tricks.list" });
    this.assertEqual(restored.tricks[0].enabled, false);
    this.assertEqual(readFileSync(file, "utf8"), source);
  }
  async test_headless_accounts_reach_the_provider_and_trick_metadata() {
    const record = join(this.temp.name, "headless-account.json"),
      alias = join(this.temp.name, "company-alias");
    symlinkSync(this.company, alias);
    const registry = join(this.env.CORGI_ENV_BASE!, "corgi");
    mkdirSync(registry, { recursive: true });
    writeFileSync(
      join(registry, "accounts.json"),
      JSON.stringify({
        accounts: ["claude", "codex"].map(provider => ({ provider, dir: this.company, name: "company" })),
      }),
    );
    for (const provider of ["claude", "codex"] as const) {
      const variable = provider === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME";
      write_executable(
        this.env[provider === "claude" ? "CORGI_CLAUDE_BIN" : "CORGI_CODEX_BIN"]!,
        NATIVE_PROVIDER.replace(
          "const claude =",
          `await Bun.write(${JSON.stringify(record)} + "." + process.pid, JSON.stringify(process.env[${JSON.stringify(variable)}]));\nconst claude =`,
        ),
      );
      await this.rpc({ op: "headless.start", provider, prompt: "test/init", cwd: this.temp.name, account: alias });
      const session = (await this.rpc({ op: "headless.list" })).sessions.find((s: any) => s.provider === provider);
      await this.until(() => existsSync(record + "." + session.pid));
      this.assertEqual(JSON.parse(readFileSync(record + "." + session.pid, "utf8")), this.company);
      this.assertEqual(session.account, this.company);
    }
    const store = this.path + ".settings.json.palettes/account-colors/accounts.json";
    await this.until(() => {
      if (!existsSync(store)) return false;
      const keys = JSON.parse(readFileSync(store, "utf8")).keys;
      return ["claude", "codex"].every(provider =>
        keys.includes(JSON.stringify(JSON.stringify([provider, this.company]))),
      );
    });
  }
  async test_agent_environment_is_public_metadata_and_tricks_do_not_inherit_secrets() {
    this.env.CORGI_TEST_VALUE = "from-daemon";
    this.env.TRICK_TEST_SECRET = "daemon-secret";
    await this.restart_runtime();
    await this.sketch(`export async function register(on, corgi) {
      await corgi.set("process", { public: process.env.CORGI_TEST_VALUE, secret: process.env.TRICK_TEST_SECRET ?? null });
      on("ui:agent.sidebar", async ({ agent }) => { await corgi.set("agent", agent); });
    }`);
    const { pane } = await this.open_pane({
      cwd: this.temp.name,
      command:
        "CORGI_TEST_VALUE=from-agent ANTHROPIC_API_KEY=agent-secret " + quote(join(this.temp.name, "bin", "claude")),
    });
    const store = this.path + ".settings.json.tricks/probe.json";
    const values = await this.until(() => {
      if (!existsSync(store)) return null;
      const values = JSON.parse(readFileSync(store, "utf8")).values;
      return values.agent?.id === `pane:${pane}` && values.agent.env.CORGI_TEST_VALUE === "from-agent" ? values : null;
    });
    this.assertEqual(values.process, { public: "from-daemon", secret: null });
    this.assertEqual(values.agent.env.ANTHROPIC_API_KEY, undefined);
    this.assertEqual(values.agent.env.TRICK_TEST_SECRET, undefined);
    this.assertEqual(values.agent.account.directory, realpathSync(this.env.CLAUDE_CONFIG_DIR!));
    this.assertNotIn("daemon-secret", JSON.stringify(values));
    this.assertNotIn("agent-secret", JSON.stringify(values));
    await this.rpc({ op: "headless.start", provider: "codex", prompt: "test/init", cwd: this.temp.name });
    const headless = await this.until(() => {
      const agent = JSON.parse(readFileSync(store, "utf8")).values.agent;
      return agent?.id === "headless:1" && agent.env.CORGI_TEST_VALUE === "from-daemon" ? agent : null;
    });
    this.assertEqual(headless.account.directory, realpathSync(this.env.CODEX_HOME!));
    this.assertEqual(headless.env.TRICK_TEST_SECRET, undefined);
  }
  async test_tricks_send_to_and_message_agents() {
    const pane = await this.agent("Target");
    await this.sketch(`export async function register(on, corgi) {
  on("agent.changed", async ({ agent }) => {
    if (agent.name !== "Target" || (await corgi.get("delivery", null))) return;
    await corgi.send(agent, "wo");
    await corgi.set("delivery", await corgi.message(agent.id, "rk"));
    await corgi.set("headless", await corgi.send("headless:99", "x").catch(error => error.message));
  });
}`);
    const store = this.path + ".settings.json.tricks/probe.json";
    const values = await this.until(() =>
      existsSync(store) && JSON.parse(readFileSync(store, "utf8")).values.headless
        ? JSON.parse(readFileSync(store, "utf8")).values
        : null,
    );
    // The fake agent has no Claude session inbox, so the message is typed.
    this.assertEqual(values.delivery, { delivery: "typed", queued: false });
    this.assertEqual(values.headless, "NoAgent");
    await this.until(async () =>
      (await this.command("pane.read", { target: pane, view: "screen" })).text.includes("Working"),
    );
  }
  records() {
    const path = join(this.root, "probe/events.jsonl");
    return existsSync(path)
      ? readFileSync(path, "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map(line => JSON.parse(line))
      : [];
  }
  async probe(source: string, subscribe = 'events = ["metadata:*"]\nwhere = { provider = "claude" }') {
    const path = join(this.root, "probe");
    mkdirSync(path, { recursive: true });
    writeFileSync(
      join(path, "trick.toml"),
      `version = 1\nid = "probe"\ncommand = [${JSON.stringify(process.execPath)}, "main.mjs"]\n[subscribe]\n${subscribe}\n`,
    );
    writeFileSync(join(path, "main.mjs"), source);
    await this.run_cli("tricks", "reload");
  }
  async sketch(source: string) {
    const path = join(this.root, "probe");
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "trick.toml"), 'version = 1\nid = "probe"\nentry = "main.ts"\n');
    writeFileSync(join(path, "label.ts"), 'export const label: string = "Sketch alive";\n');
    writeFileSync(join(path, "main.ts"), source);
    await this.run_cli("tricks", "reload");
  }

  async test_autoreload_preserves_store_and_restarts_only_changed_tricks() {
    await this.agent("Autoreload");
    const code = `import { label } from "./label.ts";
export async function register(on, corgi) {
  const boots = await corgi.get("boots", 0) + 1;
  await corgi.set("boots", boots);
  corgi.draw("counter", { kind: "overlay", anchor: "top-left", text: label + ":" + boots });
}`;
    await this.sketch(code);
    await this.shown("Sketch alive:1");
    const stable = join(this.root, "stable");
    mkdirSync(stable);
    writeFileSync(join(stable, "trick.toml"), 'version = 1\nid = "stable"\nentry = "main.mjs"\n');
    writeFileSync(
      join(stable, "main.mjs"),
      `export async function register(on, corgi) {
      const boots = await corgi.get("boots", 0) + 1;
      await corgi.set("boots", boots);
      corgi.draw("stable", { kind: "overlay", anchor: "bottom-left", text: "Stable:" + boots });
    }`,
    );
    await this.shown("Stable:1");
    const helper = join(this.root, "probe", "label.ts");
    writeFileSync(helper + ".save", 'export const label = "Edited";');
    renameSync(helper + ".save", helper);
    await this.shown("Edited:2");
    await this.shown("Stable:1");
    const entry = join(this.root, "probe", "main.ts");
    writeFileSync(entry, "export function register( broken");
    await this.until(async () =>
      (await this.rpc({ op: "tricks.list" })).tricks.some((t: any) => t.id === "probe" && t.error),
    );
    await this.until(
      async () =>
        !screen_text((await this.client!.poll()).data)
          .join("\n")
          .includes("Edited:2"),
    );
    writeFileSync(entry, code);
    await this.shown("Edited:3");
    await this.shown("Stable:1");
    rmSync(stable, { recursive: true });
    await this.until(async () => !(await this.rpc({ op: "tricks.list" })).tricks.some((t: any) => t.id === "stable"));
    await this.until(
      async () =>
        !screen_text((await this.client!.poll()).data)
          .join("\n")
          .includes("Stable:1"),
    );
  }

  async test_settings_toggle_tricks_and_autoreload_persist_across_restart() {
    await this.agent("Settings");
    await this.shown("0 tasks finished");
    await this.client!.request({ op: "size", cols: 120, rows: 40 });
    await this.client!.action("setup");
    await this.click_text(screen_text(await this.shown("Manage agents")), "Tricks");
    await this.shown("Development");
    await this.click_text(screen_text(await this.shown("completion-jar")), "completion-jar");
    await this.until(async () =>
      (await this.rpc({ op: "tricks.list" })).tricks.some(
        (t: any) => t.id === "completion-jar" && !t.enabled && !t.running,
      ),
    );
    await this.rpc({ op: "tricks.configure", autoreload: false });
    await this.until(async () => (await this.rpc({ op: "tricks.list" })).autoreload === false);
    await this.client!.input("\x1b\x1b");
    await this.restart_runtime();
    [this.client] = await this.viewer();
    let info = await this.rpc({ op: "tricks.list" });
    this.assertEqual(info.autoreload, false);
    this.assertTrue(info.tricks.some((t: any) => t.id === "completion-jar" && !t.enabled));
    writeFileSync(
      join(this.root, "completion-jar", "main.mjs"),
      'export function register(on, corgi) { corgi.draw("x", { kind: "overlay", text: "Enabled again" }); }',
    );
    await this.rpc({ op: "tricks.configure", id: "completion-jar", enabled: true });
    await this.shown("Enabled again");
    await this.rpc({ op: "tricks.configure", autoreload: true });
    writeFileSync(
      join(this.root, "completion-jar", "main.mjs"),
      'export function register(on, corgi) { corgi.draw("x", { kind: "overlay", text: "Watching again" }); }',
    );
    await this.shown("Watching again");
    this.assertTrue((await this.raw_rpc({ op: "server.reload", executable: EXE })).ok);
    writeFileSync(
      join(this.root, "completion-jar", "main.mjs"),
      'export function register(on, corgi) { corgi.draw("x", { kind: "overlay", text: "Watching after handoff" }); }',
    );
    await this.shown("Watching after handoff");
  }
  async test_palette_editor_and_cli_share_live_global_choices_across_runtimes() {
    const ref = "globals.profile-colors",
      key = "shared-profile",
      code = [
        "export async function register(on, corgi) {",
        '  await corgi.set("pid", process.pid);',
        '  const color = corgi.palette.map("globals.profile-colors");',
        '  on("ui:agent.sidebar", async ({ ui }) => ui.marker(await color("shared-profile")));',
        "}",
      ].join("\n");
    await this.run_cli("tricks", "palette", "set", ref, key, "#cc8844");
    await this.sketch(code);
    const first = await this.agent("Global colors");
    await this.client!.focus(first);
    const hasColor = async (runtime: Tricks, color: Color) =>
      (await runtime.client!.poll()).data
        .split(trickUi.fg(color))
        .slice(1)
        .some((tail: string) => /^(?:\x1b\[[0-9;]*m)*▌/.test(tail));
    await this.until(() => hasColor(this, "#cc8844"));
    const pidFile = this.path + ".settings.json.tricks/probe.json";
    const pid = JSON.parse(readFileSync(pidFile, "utf8")).values.pid;
    const other = new Tricks();
    other.extraEnv.CORGI_ENV_BASE = this.temp.name;
    await other.setUp();
    try {
      await other.sketch(code);
      const second = await other.agent("Other runtime");
      await other.client!.focus(second);
      await other.until(() => hasColor(other, "#cc8844"));
      await Promise.all([
        this.run_cli("tricks", "palette", "set", ref, "one", "warm"),
        other.run_cli("tricks", "palette", "set", ref, "two", "accent"),
      ]);
      const listed = JSON.parse(await other.run_cli("tricks", "palette", "show", ref, "--json"));
      this.assertEqual(new Set(listed.assignments.map((a: any) => a.key)), new Set([key, "one", "two"]));
      await other.run_cli("tricks", "palette", "set", ref, key, "accent");
      await this.until(() => hasColor(this, "accent"));
      this.assertEqual(JSON.parse(readFileSync(pidFile, "utf8")).values.pid, pid);
      await this.client!.request({ op: "size", cols: 120, rows: 40 });
      await this.client!.action("setup");
      await this.click_text(screen_text(await this.shown("Manage agents")), "Tricks");
      await this.client!.input("\x1b[C");
      const rows = screen_text(await this.shown(ref)),
        y = rows.findIndex(row => row.includes(ref)),
        x = rows[y].indexOf(ref);
      await this.client!.input(`\x1b[<35;${x + 1};${y + 1}M\x1b[C`);
      await this.click_text(screen_text(await this.shown(key)), key);
      await this.click_text(screen_text(await this.shown("Color name or #hex")), "Red");
      await other.until(() => hasColor(other, { hue: "red" }));
      const changed = JSON.parse(await other.run_cli("tricks", "palette", "show", ref, "--json"));
      this.assertEqual(changed.assignments.find((a: any) => a.key === key).color, { hue: "red" });
      await other.run_cli("tricks", "palette", "colors", ref, "set2");
      await other.run_cli("tricks", "palette", "reset", ref, key);
      await other.until(() => hasColor(other, palette.schemes.set2[0]));
      await this.until(async () => {
        const state = await this.rpc({ op: "tricks.palette", palette: ref });
        return state.assignments.find((a: any) => a.key === key)?.override === false;
      });
      await this.restart_runtime();
      const saved = JSON.parse(await this.run_cli("tricks", "palette", "show", ref, "--json"));
      this.assertEqual(saved.assignments.map((a: any) => a.key).sort(), [key, "one", "two"].sort());
      this.assertEqual(saved.assignments.find((a: any) => a.key === key).override, false);
    } finally {
      await other.tearDown();
    }
  }

  async test_typescript_entries_transcripts_opt_in_and_handler_failure_cleanup() {
    await this.sketch(`import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { label } from "./label.ts";
export async function register(on, corgi) {
  const boots: number = (await corgi.get("boots", 0)) + 1;
  await corgi.set("boots", boots);
  corgi.draw("status", { kind: "overlay", text: label });
  on(existsSync("watch") ? ["metadata:*", "transcript"] : "metadata:*", event => {
    appendFileSync("events.jsonl", JSON.stringify({ ...event, boots }) + "\\n");
    if (event.event === "hook" && event.tool === "Watch") {
      writeFileSync("watch", "");
      appendFileSync("events.jsonl", '{"watching":true}\\n');
    }
    if (event.event === "hook" && event.tool === "Crash") {
      setInterval(() => {}, 1000);
      throw Error("TestFailure");
    }
  });
}`);
    const pane = await this.agent("Transcript");
    await this.shown("Sketch alive");
    const path = join(this.temp.name, `trick-${pane}.jsonl`);
    const append = (title: string) =>
      appendFileSync(
        path,
        JSON.stringify({ type: "custom-title", sessionId: `trick-${pane}`, customTitle: title }) + "\n",
      );
    append("Before subscription");
    await this.until(
      async () => (await this.session()).panes.find((p: any) => p.id === pane).agent.name === "Before subscription",
    );
    this.assertTrue(!this.records().some(e => e.event === "transcript"));
    await this.hook(pane, "PreToolUse", "claude", { tool_name: "Watch" });
    await this.until(() => this.records().some(e => e.watching));
    await this.run_cli("tricks", "reload");
    await this.until(() => this.records().some(e => e.event === "snapshot" && e.boots === 2));
    append("After subscription");
    await this.until(() =>
      this.records().some(e => e.event === "transcript" && e.record?.customTitle === "After subscription"),
    );
    this.assertTrue(
      this.records()
        .filter(e => e.event === "transcript")
        .every(e => e.agent.id === `pane:${pane}` && !e.truncated),
    );
    append("x".repeat(40000));
    await this.until(() => this.records().some(e => e.event === "transcript" && e.truncated && e.record === null));
    // A shell's terminal output never joins the event stream.
    await this.open_pane({ command: "printf 'private-pane-content'; sleep 30", cwd: this.temp.name });
    await this.hook(pane, "PreToolUse", "claude", { tool_name: "Crash" });
    await this.until(async () =>
      (await this.rpc({ op: "tricks.list" })).tricks.some((t: any) => t.id === "probe" && !t.running),
    );
    this.assertTrue(!JSON.stringify(this.records()).includes("private-pane-content"));
    this.assertTrue(
      !screen_text((await this.client!.poll()).data)
        .join("\n")
        .includes("Sketch alive"),
    );
    await this.shown("0 tasks finished");
  }

  async test_cpu_and_memory_budgets_stop_runaway_sketches() {
    [this.client] = await this.viewer();
    for (const [source, error] of [
      ["while (true) {} export function register() {}", "CpuLimit"],
      [
        "const held = Buffer.alloc(192 * 1024 * 1024, 1); export function register() { globalThis.held = held; }",
        "MemoryLimit",
      ],
    ]) {
      await this.sketch(source);
      await this.until(
        async () =>
          (await this.rpc({ op: "tricks.list" })).tricks.some((t: any) => t.id === "probe" && t.error === error),
        15,
      );
      await this.shown("0 tasks finished");
    }
  }

  async test_brand_icons_reach_a_graphics_viewer() {
    await this.agent("Brand");
    await this.client!.request({ op: "size", cols: 100, rows: 30, cell: { width: 9, height: 18 } });
    const rows = screen_text(await this.shown("Brand *"), 100, 30);
    const row = rows.findIndex(line => line.includes("Brand *"));
    const col = rows[row].indexOf("Brand *") + "Brand ".length;
    await this.client!.request({ op: "badge", visible: true });
    await this.until(async () => (await this.client!.poll()).data.includes(`\x1b[${row + 1};${col + 1}H\x1b_Ga=p,i=`));
  }

  async test_named_ui_hooks_draw_in_their_sites_and_clear_old_patches() {
    await this.sketch(`export function register(on, corgi) {
  on("ui:agent.sidebar", ({ agent, ui }) => {
    if (agent.name !== "Hooked") return;
    ui.append("**Row**");
  });
  on("ui:agent.popover", ({ agent, ui }) => {
    if (agent.name !== "Hooked") return;
    ui.marker(corgi.palette.warm);
    ui.append("**Popover note**");
  });
  on("ui:agent.pane", ({ agent, ui }) => {
    if (agent.name !== "Hooked") return;
    ui.color(corgi.palette.warm);
    ui.append("**Pane note**");
  });
}`);
    const pane = await this.agent("Hooked");
    await this.rpc({ op: "focus", pane });
    const data = await this.shown("Pane note");
    const lines = screen_text(data);
    const row = lines.findIndex((line, index) => index > 0 && line.includes("Hooked"));
    this.assertTrue(row >= 0);
    this.assertTrue(lines[row].includes("Row"));
    this.assertTrue(!lines.join("\n").includes("Popover note"));
    await this.client!.input(`\x1b[<35;6;${row + 1}M`);
    await this.shown("Popover note");
    await this.client!.input("\x1b[<35;99;29M");
    await this.command("pane.rename", { target: pane, name: "Plain" });
    await this.shown("Plain");
    await this.until(async () => {
      const text = screen_text((await this.client!.poll()).data).join("\n");
      return !text.includes("Pane note") && !text.includes("Popover note") && !text.includes("Row");
    });
    this.assertTrue((await this.rpc({ op: "tricks.list" })).tricks.every((t: any) => t.running));
  }

  async test_interactive_fragments_keep_native_ui_and_use_mouse_and_keyboard() {
    await this.sketch(`export function register(on, corgi) {
  let count = 0;
  const press = async name => { await corgi.set("pressed", name + ":" + ++count); };
  on("ui:agent.sidebar", ({ ui }) => ui.append(ui.button("!", () => press("sidebar"))));
  on("ui:agent.popover", ({ ui }) => ui.append(ui.column("**Custom footer**", ui.button("Card", () => press("popover")))));
  on("ui:agent.pane", ({ ui }) => ui.append(ui.row("Pane action", ui.button("Pane", () => press("pane")))));
}`);
    await this.agent("Controls");
    const store = this.path + ".settings.json.tricks/probe.json";
    const saved = () => (existsSync(store) ? JSON.parse(readFileSync(store, "utf8")).values.pressed : null);
    let lines = screen_text(await this.shown("[ ! ]"));
    await this.click_text(lines, "[ ! ]");
    await this.until(() => saved() === "sidebar:1");
    lines = screen_text(await this.shown("[ Pane ]"));
    await this.click_text(lines, "[ Pane ]");
    await this.until(() => saved() === "pane:2");
    lines = screen_text((await this.client!.poll()).data);
    const row = lines.findIndex((line, index) => index > 0 && line.includes("Controls"));
    await this.client!.input(`\x1b[<35;6;${row + 1}M`);
    lines = screen_text(await this.shown("[ Card ]"));
    const y = lines.findIndex(line => line.includes("[ Card ]")),
      x = lines[y].indexOf("[ Card ]");
    await this.client!.input(`\x1b[<35;${x + 2};${y + 1}M`);
    await this.shown("Custom footer");
    await this.click(x + 2, y + 1);
    await this.until(() => saved() === "popover:3");
    await this.client!.input("\x1b[<35;99;29M");
    await this.client!.input("\x02U\r");
    await this.until(() => saved() === "pane:4");
    await this.client!.input("\t\r");
    await this.until(() => saved() === "sidebar:5");
    await this.client!.input("\x1b[Z\x1b");
    const before = await this.client!.poll(),
      stale = before.trick_buttons[0].action;
    await this.run_cli("tricks", "reload");
    await this.shown("[ Pane ]");
    this.assertEqual((await this.rpc({ op: "tricks.press", action: stale, viewer: before.viewer })).accepted, false);
    await this.client!.action("setup");
    await this.client!.action("trick-press", "no-such-button");
    this.assertEqual(saved(), "sidebar:5");
    this.assertTrue((await this.rpc({ op: "tricks.list" })).tricks.every((t: any) => t.running));
  }

  async test_account_picker_reset_and_waiting_agent_buttons_survive_reload_and_target_their_viewer() {
    const personal = await this.agent("Personal"),
      company = await this.agent("Company", true);
    await this.client!.focus(personal);
    const [other] = await this.viewer();
    await other.focus(personal);
    await this.hook(company, "UserPromptSubmit");
    await this.hook(company, "PermissionRequest", "claude", { tool_name: "Bash" });
    const waiting = screen_text(await this.shown("[ Company ]"));
    await this.click_text(waiting, "[ Company ]");
    await this.until(async () => (await this.client!.poll()).pane === company);
    this.assertEqual((await other.poll()).pane, personal);
    await this.hook(company, "PostToolUse", "claude", { tool_name: "Bash" });
    await this.hook(company, "Stop");
    let lines = screen_text(await this.shown("1 tasks finished"));
    await this.click_text(lines, "[ Reset ]");
    await this.shown("0 tasks finished");
    lines = screen_text((await this.client!.poll()).data);
    const row = lines.findIndex((line, index) => index > 0 && line.includes("Company"));
    await this.client!.input(`\x1b[<35;6;${row + 1}M`);
    lines = screen_text(await this.shown("[ Pink ]"));
    await this.click_text(lines, "[ Pink ]");
    const store = this.path + ".settings.json.tricks/account-palette.json";
    const account = JSON.stringify(["claude", this.company]);
    await this.until(
      () => existsSync(store) && JSON.parse(readFileSync(store, "utf8")).values.colors[account]?.syntax === "number",
    );
    await this.client!.input("\x1b[<35;99;29M");
    await this.run_cli("tricks", "reload");
    await this.shown("0 tasks finished");
    this.assertEqual(JSON.parse(readFileSync(store, "utf8")).values.colors[account], { syntax: "number" });
    await this.until(async () => (await this.client!.poll()).data.includes(trickUi.fg({ syntax: "number" })));
    this.assertTrue((await this.rpc({ op: "tricks.list" })).tricks.every((t: any) => t.running));
  }

  async test_palette_mapping_distinguishes_custom_accounts_and_remembers_them() {
    const personal = await this.agent("Personal");
    await this.agent("Company", true);
    const folder = join(this.temp.name, "client"),
      alias = join(this.temp.name, "client-alias");
    mkdirSync(folder);
    symlinkSync(folder, alias, "dir");
    const client = await this.agent("Client", alias);
    await this.agent("Company again", true);
    await this.client!.focus(personal);
    const store = this.path + ".settings.json.palettes/account-colors/accounts.json";
    const expected = [realpathSync(this.env.CLAUDE_CONFIG_DIR!), this.company, realpathSync(folder)].map(account =>
      JSON.stringify(JSON.stringify(["claude", account])),
    );
    const assignments = () => JSON.parse(readFileSync(store, "utf8")).keys;
    const shown = async () => {
      const data = (await this.client!.poll()).data;
      return [
        trickUi.fg({ syntax: "string" }),
        ...[palette.syntax.keyword, palette.syntax.type].map(color =>
          palette.fgRgb(palette.mix(color, palette.colors.bg, 45)),
        ),
      ].every(color => data.includes(color));
    };
    await this.until(shown);
    this.assertEqual(assignments(), expected);
    await this.command("pane.rename", { target: client, name: "Renamed" });
    await this.shown("Renamed *");
    this.assertEqual(assignments(), expected);
    await this.restart_runtime();
    [this.client] = await this.viewer();
    await this.client.focus(personal);
    await this.until(shown);
    this.assertEqual(assignments(), expected);
  }

  async test_examples_draw_account_colors_flair_attention_and_durable_completions() {
    const personal = await this.agent("Personal"),
      company = await this.agent("Company", true);
    await this.rpc({ op: "focus", pane: personal });
    const list = JSON.parse(await this.run_cli("tricks", "list", "--json"));
    this.assertEqual(list.tricks.length, 5);
    this.assertTrue(
      list.tricks.every((t: any) => t.running),
      JSON.stringify(list),
    );
    await this.shown("Company *");
    const panes = (await this.session()).panes;
    this.assertEqual(panes.find((p: any) => p.id === company).account, this.company);
    const data = await this.shown("0 tasks finished");
    this.assertIn(palette.fgRgb(palette.mix(palette.syntax.keyword, palette.colors.bg, 45)), data);
    this.assertIn(trickUi.fg({ brand: "claude" }), data);
    await this.hook(company, "UserPromptSubmit");
    await this.hook(company, "PermissionRequest", "claude", { tool_name: "Bash" });
    await this.shown("1 waiting for you");
    await this.hook(company, "PostToolUse", "claude", { tool_name: "Bash" });
    await this.hook(company, "Stop");
    await this.shown("1 tasks finished");
    await this.until(
      async () =>
        !screen_text((await this.client!.poll()).data)
          .join("\n")
          .includes("waiting for you"),
    );
    await this.run_cli("tricks", "reload");
    await this.shown("1 tasks finished");
    this.assertEqual(
      (await this.raw_rpc({ op: "server.reload", executable: "/bin/false" })).err,
      "ReloadCandidateFailed",
    );
    await this.shown("1 tasks finished");
    // The new daemon restarts trick processes after committing the handoff.
    this.assertTrue((await this.raw_rpc({ op: "server.reload", executable: EXE })).ok);
    await this.shown("1 tasks finished");
    await this.shown("Company *");
    await this.restart_runtime();
    [this.client] = await this.viewer();
    await this.shown("1 tasks finished");
  }

  async test_filtered_firehose_rpc_errors_store_and_crash_cleanup() {
    await this.probe(`import { createInterface } from "node:readline";
import { appendFileSync } from "node:fs";
const send = v => console.log(JSON.stringify(v));
createInterface({ input: process.stdin }).on("line", line => {
  const e = JSON.parse(line);
  appendFileSync("events.jsonl", line + "\\n");
  if (e.event === "ready") {
    send({ id: "bad", op: "ui.set", key: "bad", view: { kind: "overlay", lines: [[{ text: "\\u001b[2J" }]] } });
    send({ id: "write", op: "kv.set", key: "boots", value: (e.kv.boots ?? 0) + 1 });
    send({ id: "read", op: "kv.get", key: "boots" });
    send({ op: "ui.set", key: "probe", view: { kind: "overlay", anchor: "top-left", lines: [[{ text: "Probe alive" }]] } });
  }
  if (e.event === "hook" && e.tool === "Filter") send({ id: "filter", op: "subscribe", events: ["snapshot", "agent.changed", "hook"], where: { provider: "claude", state: "blocked" } });
  if (e.event === "hook" && e.tool === "Exit") process.exit(0);
});`);
    const claude = await this.agent("Filtered"),
      codex = await this.agent("Other", false, "codex");
    await this.shown("Probe alive");
    await this.until(() => this.records().some(e => e.event === "agent.changed" && e.agent.id === `pane:${claude}`));
    await this.hook(codex, "UserPromptSubmit", "codex");
    await this.hook(claude, "UserPromptSubmit");
    await this.until(() => this.records().some(e => e.event === "hook" && e.kind === "prompt"));
    const records = this.records();
    this.assertTrue(records.some(e => e.id === "bad" && e.error === "ControlCharacter"));
    this.assertTrue(records.some(e => e.id === "read" && e.result === 1));
    this.assertTrue(records.filter(e => e.agent).every(e => e.agent.provider === "claude"));
    this.assertTrue(
      records.filter(e => e.event === "snapshot").every(e => e.agents.every((a: any) => a.provider === "claude")),
    );
    await this.hook(claude, "PermissionRequest", "claude", {
      tool_name: "Filter",
      tool_input: { command: "private-tool-input" },
      tool_response: "private-tool-output",
    });
    await this.until(() => this.records().some(e => e.id === "filter" && e.ok));
    this.assertTrue(!JSON.stringify(this.records()).includes("private-tool-"));
    await this.hook(claude, "PostToolUse", "claude", { tool_name: "Bash" });
    await this.until(() =>
      this.records().some(
        e => e.event === "agent.changed" && e.previous?.state === "blocked" && e.agent.state === "working",
      ),
    );
    await this.hook(claude, "PermissionRequest", "claude", { tool_name: "Exit" });
    await this.until(async () =>
      (await this.rpc({ op: "tricks.list" })).tricks.some((t: any) => t.id === "probe" && !t.running),
    );
    this.assertTrue(
      !screen_text((await this.client!.poll()).data)
        .join("\n")
        .includes("Probe alive"),
    );
    await this.run_cli("tricks", "reload");
    await this.until(() => this.records().some(e => e.id === "read" && e.result === 2));
    await this.shown("Probe alive");
  }

  async test_disabling_clears_drawings_and_corrupt_stores_are_not_overwritten() {
    await this.agent("Personal");
    await this.shown("0 tasks finished");
    const manifest = join(this.root, "completion-jar/trick.toml");
    const enabled = readFileSync(manifest, "utf8");
    writeFileSync(manifest, "enabled = false\n" + enabled);
    await this.run_cli("tricks", "reload");
    await this.until(
      async () =>
        !screen_text((await this.client!.poll()).data)
          .join("\n")
          .includes("tasks finished"),
    );
    const store = this.path + ".settings.json.tricks/completion-jar.json";
    mkdirSync(join(store, ".."), { recursive: true });
    writeFileSync(store, "{corrupt");
    writeFileSync(manifest, enabled);
    await this.run_cli("tricks", "reload");
    const status = (await this.rpc({ op: "tricks.list" })).tricks.find((t: any) => t.id === "completion-jar");
    this.assertTrue(!status.running && status.error);
    this.assertEqual(readFileSync(store, "utf8"), "{corrupt");
    await this.shown("Personal *");
  }

  async test_a_raw_title_item_sits_left_of_new_and_presses_only_its_trick() {
    await this.probe(
      `import { createInterface } from "node:readline";
import { appendFileSync } from "node:fs";
const send = v => console.log(JSON.stringify(v));
const dot = text => send({ op: "ui.set", key: "dot", view: { kind: "title", spans: [{ text }], color: "hot", action: "toggle-1" } });
createInterface({ input: process.stdin }).on("line", line => {
  const e = JSON.parse(line);
  if (e.id !== undefined) appendFileSync("events.jsonl", line + "\\n");
  if (e.event === "ready") {
    dot("●");
    send({ id: "wide", op: "ui.set", key: "wide", view: { kind: "title", spans: [{ text: "abcde" }] } });
    send({ id: "second", op: "ui.set", key: "second", view: { kind: "title", spans: [{ text: "○" }] } });
  }
  if (e.event === "ui.press") {
    appendFileSync("events.jsonl", line + "\\n");
    dot("○");
  }
});`,
      "events = []",
    );
    await this.agent("Title");
    const lines = screen_text(await this.shown("● [ + ]"));
    this.assertTrue(lines[0].includes("● [ + ]"));
    const before = await this.client!.poll();
    this.assertEqual(before.trick_buttons[0].rect.y, 0);
    const pressed = Date.now();
    await this.click(lines[0].indexOf("● [ + ]") + 1, 1);
    await this.shown("○ [ + ]");
    // SC-001: the trick's redraw reaches the viewer within a second of the press.
    this.assertTrue(Date.now() - pressed < 1000);
    // A raw program learns of a rejected title at once, its item left as it was.
    const replies = this.records();
    this.assertTrue(replies.some(e => e.id === "wide" && e.error === "TitleTooWide"));
    this.assertTrue(replies.some(e => e.id === "second" && e.error === "TitleExists"));
    await this.until(() => this.records().some(e => e.event === "ui.press"));
    await Bun.sleep(200);
    const records = this.records().filter(e => e.event === "ui.press");
    this.assertEqual(records.length, 1);
    this.assertEqual(records[0].action, "toggle-1");
    this.assertEqual(records[0].viewer, before.viewer);
  }

  async test_a_raw_title_card_opens_by_itself_and_answers_once() {
    await this.probe(
      `import { createInterface } from "node:readline";
import { appendFileSync } from "node:fs";
const send = v => console.log(JSON.stringify(v));
const button = (text, action) => ({ kind: "button", spans: [{ text }], action });
const draw = open => send({ op: "ui.set", key: "ask", view: { kind: "title", spans: [{ text: open ? "⇄1" : "⇄" }], card: {
  title: [{ text: open ? "First contact" : "Nothing waits" }], ...(open ? { open } : {}),
  content: { kind: "column", children: [
    { kind: "row", children: [{ kind: "text", spans: [{ text: "From" }] }, { kind: "gap" }, { kind: "text", spans: [{ text: "trurl" }] }] },
    { kind: "rule" },
    { kind: "row", children: open ? [button("Allow", "allow-1"), button("Refuse", "refuse-1")] : [] },
  ] },
} } });
createInterface({ input: process.stdin }).on("line", line => {
  const e = JSON.parse(line);
  if (e.event === "ready") draw("q1");
  if (e.event === "ui.press") {
    appendFileSync("events.jsonl", line + "\\n");
    draw();
  }
});`,
      "events = []",
    );
    await this.agent("Card");
    await this.shown("First contact");
    const before = await this.client!.poll(),
      card = before.title_card;
    this.assertEqual(card.held, false);
    // A second after it opened, its buttons count.
    await Bun.sleep(1100);
    await this.click(card.rect.x + 4, card.rect.y + 5);
    await this.until(async () => (await this.client!.poll()).title_card === null);
    await Bun.sleep(200);
    const presses = this.records().filter(e => e.event === "ui.press");
    this.assertEqual(presses.length, 1);
    this.assertEqual(presses[0].action, "allow-1");
    this.assertEqual(presses[0].viewer, before.viewer);
  }

  async test_a_noisy_trick_is_stopped_without_affecting_other_tricks() {
    await this.probe('process.stdout.write("x".repeat(65537)); setInterval(() => {}, 1000);', "events = []");
    await this.until(async () =>
      (await this.rpc({ op: "tricks.list" })).tricks.some((t: any) => t.id === "probe" && t.error === "OutputLimit"),
    );
    await this.agent("Still works");
    await this.shown("Still works *");
    await this.shown("0 tasks finished");
  }
}
registerCase("tricks", Tricks, { timeout: 60_000 });
