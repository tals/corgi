import * as fs from "node:fs";
import { join } from "node:path";
import { Terminal } from "../src/pane/terminal";
import { Remote, remoteSkip } from "./remote_fixture";
import * as runtime from "./runtime";
import { deadline, registerCase, run } from "./support";

class RemoteFaults extends Remote {
  async test_cold_remote_listing_allows_ssh_authentication_on_a_slow_link() {
    // A new state directory gives this CLI its own SSH master namespace.
    const state = join(this.temp.name, "cold-state"),
      connections = this.network!.accepted;
    fs.cpSync(this.env.XDG_STATE_HOME!, state, { recursive: true });
    this.network!.latency_ms = 800;
    const result = await run([runtime.EXE, "list", "--all-machines"], {
      env: { ...this.env, XDG_STATE_HOME: state },
      timeout: 40000,
    });
    this.assertEqual(this.network!.accepted, connections + 1);
    const remote = JSON.parse(result.stdout).machines.find(
      (machine: { machine: string }) => machine.machine === "work",
    );
    this.assertTrue(remote.ok);
    this.assertTrue(
      remote.result.workspaces.some((workspace: { name: string }) => workspace.name === "REMOTE_WORKSPACE"),
    );
  }
  async test_one_second_one_way_latency_stays_online_and_delivers_typing() {
    await this.command("pane.create", { workspace: 1, command: "cat" });
    await this.remote!.command("pane.create", { workspace: 1, command: "cat" });
    this.network!.cut();
    this.network!.latency_ms = 1000;
    await this.startViewer();
    await this.online(undefined, 60);
    const accepted = this.network!.accepted;
    for (const marker of ["SLOW_ONE", "SLOW_TWO", "SLOW_THREE"]) {
      this.terminal!.write(marker + "\r");
      await this.until(() => {
        this.assertNotIn("Ctrl+R retry", this.text());
        return this.text().includes(marker);
      }, 15);
      await this.remote!.until(
        async () => (await this.remote!.command("pane.read", { target: 1 })).text.includes(marker),
        15,
      );
    }
    this.assertEqual(this.network!.accepted, accepted);
    await this.until(
      () =>
        this.text()
          .split("\n")
          .some(row => row.includes("▾  work") && row.includes("▂▄▆█")),
      10,
    );
  }
  async test_raising_latency_then_reconnecting_keeps_local_navigation_responsive() {
    await this.command("pane.create", { workspace: 1, command: "cat" });
    await this.remote!.command("pane.create", { workspace: 1, command: "cat" });
    await this.startViewer();
    await this.online();
    await this.sendRemote("FAST_BEFORE_LATENCY");
    const accepted = this.network!.accepted;
    this.network!.latency_ms = 1000;
    for (const marker of ["SLOW_TRANSITION_ONE", "SLOW_TRANSITION_TWO", "SLOW_TRANSITION_THREE"]) {
      this.terminal!.write(marker + "\r");
      await this.until(() => {
        this.assertNotIn("Ctrl+R retry", this.text());
        return this.text().includes(marker);
      }, 15);
    }
    this.assertEqual(this.network!.accepted, accepted);
    this.network!.cut();
    this.clickWorkspace("LOCAL");
    await this.online("local", 1);
    this.clickWorkspace("REMOTE");
    await this.until(() => this.network!.accepted > accepted, 3);
    await this.online(undefined, 60);
    await this.sendRemote("SLOW_AFTER_RECONNECT");
  }
  async test_workspaces_reorder_across_machines_while_remote_is_stalled() {
    await this.command("workspace.create", { name: "SECOND_LOCAL", cwd: this.temp.name });
    await this.remote!.command("pane.create", { workspace: 1, command: "cat" });
    await this.startViewer("work", 100, 50);
    await this.online();
    await this.until(() => this.text().includes("SECOND_LOCAL"));
    this.network!.set("blackhole");
    await this.until(() => this.text().includes("Connection stalled"), 6);
    const rows = () => this.text().split("\n");
    const from = rows().findIndex(row => row.includes("REMOTE_WORKSPACE")) + 1;
    const to = rows().findIndex(row => row.includes("SECOND_LOCAL")) + 1;
    this.terminal!.write(`\x1b[<0;5;${from}M\x1b[<32;5;${to}M\x1b`);
    await this.until(() => rows().findIndex(row => row.includes("REMOTE_WORKSPACE")) === from - 1, 1);
    this.terminal!.write(`\x1b[<0;5;${to}m`);
    this.terminal!.write(`\x1b[<0;5;${from}M\x1b[<32;5;${to}M\x1b[<0;5;${to}m`);
    const ordered = () => {
      const text = this.text();
      return (
        text.indexOf("LOCAL_WORKSPACE") < text.indexOf("REMOTE_WORKSPACE") &&
        text.indexOf("REMOTE_WORKSPACE") < text.indexOf("SECOND_LOCAL")
      );
    };
    await this.until(ordered, 1);
    this.assertEqual(rows().filter(row => row.includes("▾  local")).length, 2);
    this.assertEqual(rows().filter(row => row.includes("▾  work")).length, 1);
    this.clickWorkspace("LOCAL");
    await this.online("local", 1);
    this.network!.set("healthy");
    this.clickWorkspace("REMOTE");
    await this.online();
    this.assertTrue(ordered());
    await this.sendRemote("REORDERED_REMOTE");
    const instance = (await this.remote!.rpc({ op: "hello", protocol: 1 })).instance;
    await this.remote!.run_cli("shutdown");
    await this.remote!.until(() => !fs.existsSync(this.remote!.path));
    await this.remote!.run_cli("start");
    this.assertNotEqual((await this.remote!.rpc({ op: "hello", protocol: 1 })).instance, instance);
    await this.remote!.command("workspace.edit", { target: 1, name: "REMOTE_RESTARTED" });
    await this.until(() => this.text().includes("REMOTE_RESTARTED") && !this.text().includes("Ctrl+R retry"), 12);
    this.assertTrue(this.text().indexOf("LOCAL_WORKSPACE") < this.text().indexOf("REMOTE_RESTARTED"));
    this.assertTrue(this.text().indexOf("REMOTE_RESTARTED") < this.text().indexOf("SECOND_LOCAL"));
  }
  async test_workspace_filters_keep_local_interaction_live_while_a_host_is_down() {
    await this.command("pane.create", { workspace: 1, command: "cat" });
    await this.remote!.command("pane.create", { workspace: 1, command: "cat" });
    this.emulator = new Terminal(100, 30);
    this.terminal = new Bun.Terminal({ cols: 100, rows: 30, data: (_tty, data) => this.emulator!.feed(data) });
    this.ui = Bun.spawn([runtime.EXE, "--no-update"], { env: this.env, cwd: this.temp.name, terminal: this.terminal });
    const screen = () => this.emulator!.text();
    await this.until(() => screen().includes("▌LOCAL_WORKSPACE"), 8);
    await this.until(() => screen().includes("all ▾"), 8);
    this.terminal.write("\x1d");
    await this.until(() => screen().includes("All workspaces"), 5);
    await this.until(() => /local\s+online ●/.test(screen()) && /work\s+online (?:●|▂▄▆█)/.test(screen()), 5);
    this.terminal.write("w\r");
    await this.until(() => screen().includes("work ▾") && !screen().includes("All workspaces"));
    this.clickWorkspace("REMOTE");
    await this.until(() => screen().includes("▌REMOTE_WORKSPACE") && !screen().includes("Ctrl+R retry"), 8);
    this.terminal.write("FROM_REMOTE_VIEW\r");
    await this.remote!.until(
      async () => (await this.remote!.command("pane.read", { target: 1 })).text.includes("FROM_REMOTE_VIEW"),
      8,
    );
    this.assertFalse((await this.command("pane.read", { target: 1 })).text.includes("FROM_REMOTE_VIEW"));
    // Stall one daemon with a request in flight; switching must not wait for its response.
    const pid = (await this.remote!.rpc({ op: "hello", protocol: 1 })).server_pid;
    process.kill(pid, "SIGSTOP");
    try {
      this.terminal.write("\x1d");
      await this.until(() => screen().includes("All workspaces"), 2);
      this.terminal.write("l\r");
      await this.until(() => screen().includes("local ▾") && !screen().includes("All workspaces"));
      this.clickWorkspace("LOCAL");
      await this.until(() => screen().includes("▌LOCAL_WORKSPACE") && !screen().includes("Ctrl+R retry"), 5);
      this.terminal.write("FROM_LOCAL_VIEW\r");
      await this.until(
        async () => (await this.command("pane.read", { target: 1 })).text.includes("FROM_LOCAL_VIEW"),
        5,
      );
      this.terminal.write("\x1d");
      await this.until(() => screen().includes("All workspaces"), 2);
      this.terminal.write("w\r");
      await this.until(() => screen().includes("work ▾") && !screen().includes("All workspaces"));
      this.clickWorkspace("REMOTE");
      // While the notice says it can't be reached, the pane drops typing.
      await this.until(() => screen().includes("Ctrl+R retry"), 12);
      this.terminal.write("TYPED_WHILE_OFFLINE\r\x1d");
      await this.until(() => screen().includes("All workspaces"), 2);
      this.terminal.write("\x1d");
    } finally {
      process.kill(pid, "SIGCONT");
    }
    this.assertFalse((await this.remote!.command("pane.read", { target: 1 })).text.includes("FROM_LOCAL_VIEW"));
    // A fresh pane frame confirms the viewer has caught up after SIGCONT.
    await this.remote!.command("pane.input", { target: 1, data: "REMOTE_RESUMED\r" });
    await this.until(() => screen().includes("REMOTE_RESUMED") && !screen().includes(" ⟳ "), 12);
    await this.sendRemote("AFTER_RECONNECT");
    // Held, it would have gone ahead of the line typed after the outage.
    this.assertNotIn("TYPED_WHILE_OFFLINE", (await this.remote!.command("pane.read", { target: 1 })).text);
  }
  async test_shared_master_and_failed_recovery_handshake_keep_navigation_responsive() {
    await this.command("pane.create", { workspace: 1, command: "stty -echo; cat" });
    await this.remote!.command("pane.create", { workspace: 1, command: "stty -echo; cat" });
    await this.startViewer();
    await this.online();
    await this.sendRemote("BEFORE_MASTER_STALL");
    const shared = this.network!.accepted;
    await this.cli(["--machine", "work", "ping"]);
    await this.cli(["--machine", "work", "ping"]);
    this.assertEqual(this.network!.accepted, shared, "ordinary commands should reuse the viewer's Corgi master");
    this.network!.strandNext(1);
    this.network!.strand();
    await this.until(() => this.text().includes("Connection stalled"), 6);
    this.terminal!.write("DROPPED_DURING_MASTER_STALL\r");
    await this.until(() => this.network!.accepted > shared, 8);
    // The first fresh TCP connection cannot finish SSH either. Local work still responds.
    for (let round = 0; round < 3; round++) {
      const started = performance.now();
      this.terminal!.write("\x1d");
      await this.until(() => this.text().includes("All workspaces"), 1);
      this.terminal!.write("\x1d");
      await this.until(() => !this.text().includes("All workspaces"), 1);
      this.clickWorkspace("LOCAL");
      await this.until(() => this.text().includes("▌LOCAL_WORKSPACE"), 1);
      const marker = `LOCAL_WHILE_RECOVERY_HANGS_${round}`;
      this.terminal!.write(marker + "\r");
      await this.until(() => this.text().includes(marker), 1);
      this.assertLess(performance.now() - started, 2000);
      this.clickWorkspace("REMOTE");
      await this.until(() => this.text().includes("▌REMOTE_WORKSPACE"), 1);
    }
    await this.until(() => this.network!.accepted > shared + 1, 20);
    await this.online(undefined, 20);
    await this.sendRemote("AFTER_FAILED_RECOVERY");
    // Strand the replacement as well: recovery cannot rely on the original master returning.
    const replacement = this.network!.accepted;
    this.network!.strand();
    await this.until(() => this.text().includes("Connection stalled"), 6);
    await this.until(() => this.network!.accepted > replacement, 8);
    await this.online(undefined, 8);
    await this.sendRemote("AFTER_SECOND_MASTER_STALL");
    const output = (await this.remote!.command("pane.read", { target: 1 })).text;
    for (const marker of ["BEFORE_MASTER_STALL", "AFTER_FAILED_RECOVERY", "AFTER_SECOND_MASTER_STALL"])
      this.assertEqual(output.split(marker).length - 1, 1);
    this.assertNotIn("DROPPED_DURING_MASTER_STALL", output);
  }
  async test_a_pane_exit_with_a_live_stream_keeps_the_machine_usable() {
    await this.remote!.command("pane.create", {
      workspace: 1,
      command: "stty -echo; read -r line; printf 'FINAL_OUTPUT\\n'",
    });
    await this.startViewer();
    await this.online();
    this.terminal!.write("EXIT_NOW\r");
    await this.remote!.until(async () => (await this.remote!.session()).panes.length === 0);
    const { pane } = await this.remote!.command("pane.create", {
      workspace: 1,
      command: "printf 'AFTER_EXIT_READY\\n'; cat",
    });
    await this.until(() => this.text().includes("AFTER_EXIT_READY"));
    this.terminal!.write("AFTER_EXIT_INPUT\r");
    await this.remote!.until(async () =>
      (await this.remote!.command("pane.read", { target: pane })).text.includes("AFTER_EXIT_INPUT"),
    );
    await this.until(() => this.text().includes("AFTER_EXIT_INPUT"));
  }
  async test_remote_reload_rebuilds_the_stream_without_replacing_its_panes() {
    // On a slow link, typing after the reload waits for the same viewer.
    this.network!.latency_ms = 120;
    await this.remote!.command("pane.create", { workspace: 1, command: "stty -echo; cat" });
    await this.startViewer();
    await this.online();
    await this.sendRemote("BEFORE_RELOAD");
    await this.until(() => this.text().includes("BEFORE_RELOAD"));
    const before = (await this.remote!.session()).panes.map((pane: { pid: number }) => pane.pid);
    await this.remote!.rpc({ op: "server.reload", executable: runtime.EXE });
    await this.sendRemote("AFTER_RELOAD");
    await this.until(() => this.text().includes("AFTER_RELOAD"));
    this.assertEqual(
      (await this.remote!.session()).panes.map((pane: { pid: number }) => pane.pid),
      before,
    );
    this.assertEqual((await this.remote!.command("pane.read", { target: 1 })).text.split("AFTER_RELOAD").length - 1, 1);
  }
  async test_typing_while_a_reload_shows_its_notice_is_dropped_not_replayed() {
    await this.remote!.command("pane.create", { workspace: 1, command: "stty -echo; cat" });
    await this.startViewer();
    await this.online();
    await this.sendRemote("BEFORE_RELOAD");
    // Over a slow link, the same viewer comes back a while after the notice shows.
    this.network!.latency_ms = 1000;
    await this.remote!.rpc({ op: "server.reload", executable: runtime.EXE });
    await this.until(() => this.text().includes("Reconnecting"), 10);
    this.terminal!.write("DROPPED_DURING_RELOAD\r");
    await this.online(undefined, 60);
    await this.sendRemote("AFTER_RELOAD");
    this.assertNotIn("DROPPED_DURING_RELOAD", (await this.remote!.command("pane.read", { target: 1 })).text);
  }
  async test_short_network_hiccup_shows_stall_drops_input_and_recovers_on_the_same_connection() {
    await this.remote!.command("pane.create", { workspace: 1, command: "stty -echo; printf '\\n\\n\\n'; cat" });
    await this.startViewer();
    await this.online();
    await this.sendRemote("BEFORE_HICCUP");
    await this.until(() => this.text().includes("BEFORE_HICCUP"));
    const connections = this.network!.accepted;
    await this.withholdReply();
    this.terminal!.write("SENT_WITH_REPLY_BLOCKED\r");
    // Input no longer waits for the outstanding screen/command response.
    await this.remote!.until(async () =>
      (await this.remote!.command("pane.read", { target: 1 })).text.includes("SENT_WITH_REPLY_BLOCKED"),
    );
    const started = performance.now();
    await this.until(() => this.text().includes("Connection stalled"), 6);
    this.assertTrue(performance.now() - started < 6000);
    // A stall offers no retry: the link may yet recover.
    this.assertNotIn("Ctrl+R retry", this.text());
    this.assertIn("BEFORE_HICCUP", this.text());
    this.terminal!.write("DROPPED_DURING_HICCUP\r\x1d");
    await this.until(() => this.text().includes("All workspaces"), 1);
    this.network!.set("healthy");
    this.terminal!.write("\x1d");
    await this.online();
    await this.sendRemote("AFTER_HICCUP");
    this.assertEqual(this.network!.accepted, connections);
    const text = (await this.remote!.command("pane.read", { target: 1 })).text;
    this.assertEqual(text.split("SENT_WITH_REPLY_BLOCKED").length - 1, 1);
    this.assertNotIn("DROPPED_DURING_HICCUP", text);
  }
  async test_spotty_connection_repeatedly_recovers_without_freezing_navigation_or_duplicating_input() {
    await this.command("pane.create", { workspace: 1, command: "stty -echo; cat" });
    await this.remote!.command("pane.create", { workspace: 1, command: "stty -echo; cat" });
    // Apply the rate limit to the viewer's new transport, not setup's shared master.
    this.network!.cut();
    this.network!.latency_ms = 80;
    this.network!.bytes_per_second = 128 * 1024;
    await this.startViewer();
    await this.online(undefined, 12);
    const timings: { fault: string; navigation_ms: number; recovery_ms: number }[] = [];
    const markers: string[] = [],
      dropped: string[] = [];
    for (const [index, fault] of ["replies", "blackhole", "strand", "cut", "blackhole"].entries()) {
      const before = `BEFORE_FAULT_${index}`;
      markers.push(before);
      await this.sendRemote(before);
      const started = performance.now();
      switch (fault) {
        case "replies":
          this.network!.set("replies");
          break;
        case "blackhole":
          this.network!.set("blackhole");
          break;
        case "strand":
          this.network!.strand();
          break;
        case "cut":
          this.network!.cut();
          break;
      }
      if (fault !== "cut") {
        await this.until(() => this.text().includes("Connection stalled"), 6);
        this.assertNotIn("Ctrl+R retry", this.text());
        const typed = `DROPPED_WHILE_STALLED_${index}`;
        dropped.push(typed);
        this.terminal!.write(typed + "\r");
      }
      const navigation = performance.now();
      this.terminal!.write("\x1d");
      await this.until(() => this.text().includes("All workspaces"), 1);
      const navigation_ms = performance.now() - navigation;
      this.terminal!.write("\x1d");
      await this.until(() => !this.text().includes("All workspaces"), 1);
      // Explicitly exercise local work while the selected remote cannot answer.
      this.clickWorkspace("LOCAL");
      await this.online("local", 1);
      const local = `LOCAL_DURING_FAULT_${index}`;
      this.terminal!.write(local + "\r");
      await this.until(async () => (await this.command("pane.read", { target: 1 })).text.includes(local), 1);
      if (fault === "replies" || fault === "blackhole") this.network!.set("healthy");
      this.clickWorkspace("REMOTE");
      await this.online(undefined, 12);
      timings.push({
        fault,
        navigation_ms: Math.round(navigation_ms),
        recovery_ms: Math.round(performance.now() - started),
      });
      const after = `AFTER_FAULT_${index}`;
      markers.push(after);
      await this.sendRemote(after);
    }
    const text = (await this.remote!.command("pane.read", { target: 1 })).text;
    for (const marker of markers) this.assertEqual(text.split(marker).length - 1, 1);
    for (const marker of dropped) this.assertNotIn(marker, text);
    console.error("Spotty SSH at 160ms RTT / 128KiB/s:", JSON.stringify(timings));
  }
  async test_typing_whose_reply_a_cut_connection_lost_lands_once_after_the_link_resumes() {
    await this.remote!.command("pane.create", { workspace: 1, command: "stty -echo; cat" });
    await this.startViewer();
    await this.online();
    await this.sendRemote("BEFORE_CUT");
    const connections = this.network!.accepted;
    await this.withholdReply();
    this.terminal!.write("ONCE_ACROSS_THE_CUT\r");
    // The daemon has the input and ran it; only its reply is held back.
    await this.remote!.until(async () =>
      (await this.remote!.command("pane.read", { target: 1 })).text.includes("ONCE_ACROSS_THE_CUT"),
    );
    this.network!.cut();
    this.network!.set("healthy");
    await this.until(() => this.network!.accepted > connections, 5);
    await this.online(undefined, 12);
    await this.sendRemote("AFTER_RESUME");
    const text = (await this.remote!.command("pane.read", { target: 1 })).text;
    this.assertEqual(text.split("ONCE_ACROSS_THE_CUT").length - 1, 1);
    this.assertNotIn("Connection lost", this.text());
  }
  async test_typing_a_cut_connection_never_delivered_lands_after_the_link_resumes() {
    await this.remote!.command("pane.create", { workspace: 1, command: "stty -echo; cat" });
    await this.startViewer();
    await this.online();
    await this.sendRemote("BEFORE_BLACKHOLE");
    const connections = this.network!.accepted;
    this.network!.set("blackhole");
    // Typed before the stall shows, so the viewer sends it into the void.
    this.terminal!.write("LANDS_AFTER_RESUME\r");
    // The learned stall budget can reach 30 s; the notice waits another second.
    await this.until(() => this.text().includes("Connection stalled"), 35).catch(error => {
      throw new Error(`Expected the remote to stall:\n${this.text()}`, { cause: error });
    });
    this.assertNotIn("LANDS_AFTER_RESUME", (await this.remote!.command("pane.read", { target: 1 })).text);
    this.network!.cut();
    this.network!.set("healthy");
    await this.until(() => this.network!.accepted > connections, 5);
    await this.online(undefined, 12);
    await this.remote!.until(async () =>
      (await this.remote!.command("pane.read", { target: 1 })).text.includes("LANDS_AFTER_RESUME"),
    );
    await this.sendRemote("AFTER_RESUME");
    const text = (await this.remote!.command("pane.read", { target: 1 })).text;
    this.assertEqual(text.split("LANDS_AFTER_RESUME").length - 1, 1);
  }
  async test_a_hung_reconnect_is_raced_without_waiting_for_the_ssh_timeout() {
    await this.remote!.command("pane.create", { workspace: 1, command: "stty -echo; cat" });
    await this.startViewer();
    await this.online();
    await this.sendRemote("BEFORE_HUNG_RECONNECT");
    const pid = (await this.remote!.session()).panes[0].pid;
    const connections = this.network!.accepted;
    this.network!.strandNext(1);
    this.network!.cut();
    await this.until(() => this.network!.accepted > connections, 5);
    const started = performance.now();
    // Both reconnect lanes open immediately; the next connection is the spare.
    await this.until(() => this.network!.accepted > connections + 2, 12);
    await this.online(undefined, 5);
    this.assertLess(performance.now() - started, 14000);
    await this.sendRemote("AFTER_HUNG_RECONNECT");
    this.assertEqual((await this.remote!.session()).panes[0].pid, pid);
    const output = (await this.remote!.command("pane.read", { target: 1 })).text;
    this.assertEqual(output.split("AFTER_HUNG_RECONNECT").length - 1, 1);
  }
  async test_a_network_change_is_raced_without_waiting_for_the_timeout_and_typing_lands_once() {
    await this.remote!.command("pane.create", { workspace: 1, command: "stty -echo; cat" });
    await this.startViewer();
    await this.online();
    await this.sendRemote("BEFORE_CHANGE");
    const connections = this.network!.accepted;
    const started = performance.now();
    this.network!.strand();
    // Typed before the stall shows: it goes into the dead connection.
    this.terminal!.write("RACED_THROUGH\r");
    await this.until(() => this.network!.accepted > connections, 10);
    await this.online(undefined, 8);
    // Quicker than the old connection's twelve-second minimum request timeout.
    this.assertLess(performance.now() - started, 11500);
    await this.remote!.until(async () =>
      (await this.remote!.command("pane.read", { target: 1 })).text.includes("RACED_THROUGH"),
    );
    await this.sendRemote("AFTER_CHANGE");
    const text = (await this.remote!.command("pane.read", { target: 1 })).text;
    this.assertEqual(text.split("RACED_THROUGH").length - 1, 1);
  }
  async test_blackhole_times_out_and_reconnects_automatically_dropping_input_typed_while_stalled() {
    await this.remote!.command("pane.create", { workspace: 1, command: "stty -echo; cat" });
    const pid = (await this.remote!.rpc({ op: "hello", protocol: 1 })).server_pid;
    await this.startViewer();
    await this.online();
    const connections = this.network!.accepted;
    this.network!.set("blackhole");
    await this.until(() => this.text().includes("Connection stalled"), 6);
    this.terminal!.write("DROPPED_DURING_BLACKHOLE\r");
    // A second connection is tried beside the silent one, and again once it times out.
    await this.until(() => this.network!.accepted > connections, 12);
    this.network!.set("healthy");
    await this.online(undefined, 12);
    await this.sendRemote("AUTOMATICALLY_RECOVERED");
    const text = (await this.remote!.command("pane.read", { target: 1 })).text;
    this.assertNotIn("DROPPED_DURING_BLACKHOLE", text);
    this.assertEqual((await this.remote!.rpc({ op: "hello", protocol: 1 })).server_pid, pid);
  }
  async test_retry_aborts_an_inflight_request_and_a_hung_ssh_handshake_immediately() {
    await this.remote!.command("pane.create", { workspace: 1, command: "cat" });
    await this.startViewer();
    await this.online();
    this.network!.set("blackhole");
    await this.until(() => this.text().includes("Connection stalled"), 6);
    // Stalled, the machine still has its keys; the dropdown retries.
    const retry = async () => {
      this.terminal!.write("\x1d");
      await this.until(() => this.text().includes("All workspaces"), 1);
      // Ctrl+] closes it, whatever the search.
      this.terminal!.write("w\x12\x1d");
      await this.until(() => !this.text().includes("All workspaces"), 1);
    };
    const stalled = this.network!.accepted;
    await retry();
    await this.until(() => this.network!.accepted > stalled, 2);
    // The new SSH handshake hangs in the blackhole: another retry doesn't wait for it.
    await this.until(() => this.text().includes("Reconnecting"), 1);
    const attempt = this.network!.accepted;
    await retry();
    await this.until(() => this.network!.accepted > attempt, 2);
    this.network!.set("healthy");
    await this.online();
    await this.sendRemote("AFTER_MANUAL_RETRY");
  }
  async test_dropdown_retry_bypasses_backoff_and_repeated_disconnects_do_not_mix_generations() {
    await this.remote!.command("pane.create", { workspace: 1, command: "cat" });
    await this.startViewer();
    await this.online();
    for (let i = 0; i < 3; i++) {
      const connections = this.network!.accepted;
      this.network!.cut();
      // The first retry goes at once.
      await this.until(() => this.network!.accepted > connections, 3);
      this.terminal!.write("\x1d");
      await this.until(() => this.text().includes("All workspaces"), 1);
      this.terminal!.write("w\x12\x1d");
      await this.online();
      await this.sendRemote(`RECOVERY_${i}`);
    }
    this.network!.set("blackhole");
    await this.until(() => this.text().includes("Connection stalled"), 6);
    // The prefix still detaches while stalled.
    this.terminal!.write("\x02d");
    await deadline(this.ui!.exited, 1500);
    this.assertEqual(this.ui!.exitCode, 0);
    this.assertEqual((await this.remote!.session()).panes.length, 1);
  }
  async test_restarted_daemon_uses_fresh_surfaces_and_does_not_replay_into_reused_pane_ids() {
    await this.remote!.command("pane.create", { workspace: 1, command: "cat" });
    await this.startViewer();
    await this.online();
    await this.sendRemote("OLD_DAEMON_FRAME");
    await this.until(() => this.text().includes("OLD_DAEMON_FRAME"));
    const instance = (await this.remote!.rpc({ op: "hello", protocol: 1 })).instance;
    this.network!.set("blackhole");
    // Restart isolation also holds when startup has raised the adaptive stall budget to 30 s.
    await this.until(() => this.text().includes("Connection stalled"), 35);
    this.terminal!.write("OLD_DAEMON_INPUT\r");
    await this.remote!.run_cli("shutdown");
    await this.remote!.until(() => !fs.existsSync(this.remote!.path));
    // A fresh daemon with no checkpoint can reuse IDs; only erase this disposable runtime's recovery.
    fs.rmSync(join(this.remote!.env.XDG_STATE_HOME!, "corgi/recovery"), { recursive: true, force: true });
    await this.remote!.run_cli("start");
    const pane = await this.remote!.command("pane.create", { workspace: 1, command: "cat" });
    this.assertEqual(pane.pane, 1);
    await this.remote!.command("workspace.edit", { target: 1, name: "REMOTE_WORKSPACE" });
    this.assertNotEqual((await this.remote!.rpc({ op: "hello", protocol: 1 })).instance, instance);
    this.network!.cut();
    this.network!.set("healthy");
    await this.online(undefined, 12);
    await this.sendRemote("NEW_DAEMON_FRAME");
    this.assertNotIn("OLD_DAEMON_FRAME", this.text());
    this.assertNotIn("OLD_DAEMON_INPUT", (await this.remote!.command("pane.read", { target: 1 })).text);
  }
  async test_paste_started_before_an_outage_finishes_after_it() {
    await this.remote!.command("pane.create", { workspace: 1, command: "stty raw -echo; cat" });
    await this.startViewer();
    await this.online();
    this.terminal!.write("\x1b[200~PASTE_START");
    await this.remote!.until(async () =>
      (await this.remote!.command("pane.read", { target: 1 })).text.includes("PASTE_START"),
    );
    const connections = this.network!.accepted;
    this.network!.cut();
    await this.until(() => this.network!.accepted > connections, 3);
    await this.online(undefined, 12);
    // Even shortcut bytes in the paste remain data until its end marker.
    this.terminal!.write("PASTE_TAIL_LANDS\x1d\x03\x12\x1b[201~");
    await this.sendRemote("AFTER_PASTE");
    const text = (await this.remote!.command("pane.read", { target: 1 })).text;
    this.assertEqual(text.split("PASTE_TAIL_LANDS").length - 1, 1);
    this.assertFalse(this.text().includes("All workspaces"));
  }
}

registerCase("SSH machine faults", RemoteFaults, {
  timeout: 90_000,
  concurrent: true,
  maxConcurrency: process.platform === "darwin" ? 2 : undefined,
  skip: remoteSkip,
  first: [
    "test_raising_latency_then_reconnecting_keeps_local_navigation_responsive",
    "test_spotty_connection_repeatedly_recovers_without_freezing_navigation_or_duplicating_input",
    "test_one_second_one_way_latency_stays_online_and_delivers_typing",
    "test_shared_master_and_failed_recovery_handshake_keep_navigation_responsive",
    "test_typing_while_a_reload_shows_its_notice_is_dropped_not_replayed",
    "test_cold_remote_listing_allows_ssh_authentication_on_a_slow_link",
  ],
});
