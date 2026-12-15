import { afterAll } from "bun:test";
import * as fs from "node:fs";
import { createConnection } from "node:net";
import { userInfo } from "node:os";
import { join } from "node:path";
import * as cli from "../src/cli";
import { Terminal } from "../src/pane/terminal";
import * as runtime from "./runtime";
import { deadline, quote, run, tempDir, waitUntil, writeExecutable } from "./support";
import { TcpFault } from "./tcp_fault";

export const remoteSkip = !Bun.which("sshd") || !Bun.which("ssh-keygen") ? "OpenSSH server tools are required" : false;

let sharedKeyDir: ReturnType<typeof tempDir> | null = null;
let sharedKeysPromise: Promise<string> | null = null;
function sharedSshKeys(): Promise<string> {
  return (sharedKeysPromise ??= (async () => {
    const dir = tempDir("corgi-ssh-keys-");
    sharedKeyDir = dir;
    try {
      await Promise.all(
        ["host", "client"].map(name =>
          run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", join(dir.name, name)]),
        ),
      );
      return dir.name;
    } catch (error) {
      if (sharedKeyDir === dir) sharedKeyDir = null;
      dir.cleanup();
      sharedKeysPromise = null;
      throw error;
    }
  })());
}

afterAll(async () => {
  await sharedKeysPromise?.catch(() => {});
  sharedKeyDir?.cleanup();
  sharedKeyDir = null;
  sharedKeysPromise = null;
});

/** Real OpenSSH, a temporary host key and known_hosts, and two isolated daemons. */
export class Remote extends runtime.Runtime {
  remote: runtime.Runtime | null = null;
  sshd: ReturnType<typeof Bun.spawn> | null = null;
  sshlog: Promise<string> = Promise.resolve("");
  sshconfig = "";
  hostkey = "";
  emulator: Terminal | null = null;
  terminal: Bun.Terminal | null = null;
  ui: ReturnType<typeof Bun.spawn> | null = null;
  network: TcpFault | null = null;
  async setUp() {
    this.remote = new runtime.Runtime();
    this.remote.usePooledScope = this.usePooledScope;
    const settled = await Promise.allSettled([super.setUp(), this.remote.setUp(), sharedSshKeys()]);
    const failed = settled.find((r): r is PromiseRejectedResult => r.status === "rejected");
    if (failed) throw failed.reason;
    const keyDir = (settled[2] as PromiseFulfilledResult<string>).value;
    const dir = this.temp.name;
    for (const name of ["host", "host.pub", "client", "client.pub"]) {
      fs.copyFileSync(join(keyDir, name), join(dir, name));
      if (!name.endsWith(".pub")) fs.chmodSync(join(dir, name), 0o600);
    }
    let port = 0;
    for (let attempt = 1; attempt <= 3; attempt++) {
      const reserve = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
      port = reserve.port;
      reserve.stop(true);
      const sshd_config = join(dir, "sshd_config");
      fs.writeFileSync(
        sshd_config,
        `Port ${port}\nListenAddress 127.0.0.1\nHostKey ${dir}/host\nPidFile ${dir}/sshd.pid\nAuthorizedKeysFile ${dir}/client.pub\nPasswordAuthentication no\nKbdInteractiveAuthentication no\nUsePAM no\nStrictModes no\nAllowUsers ${userInfo().username}\nLogLevel ERROR\n`,
      );
      const sshd = Bun.spawn([Bun.which("sshd")!, "-D", "-e", "-f", sshd_config], {
        env: this.env,
        stdin: "ignore",
        stdout: "ignore",
        stderr: "pipe",
      });
      this.sshd = sshd;
      this.sshlog = new Response(sshd.stderr).text();
      let ready: "ready" | "exited" | null = null;
      try {
        ready = await waitUntil(
          async () => {
            if (sshd.exitCode !== null) return "exited" as const;
            const ok = await new Promise<boolean>(resolve => {
              const socket = createConnection({ host: "127.0.0.1", port });
              socket.once("error", () => resolve(false));
              socket.once("connect", () => {
                socket.destroy();
                resolve(true);
              });
            });
            return ok && sshd.exitCode === null ? ("ready" as const) : null;
          },
          4,
          `sshd did not listen on port ${port}`,
          10,
        );
      } catch {}
      if (ready === "ready") break;
      if (ready === "exited") {
        const log = await this.sshlog;
        if (attempt < 3 && /address already in use|cannot bind/i.test(log)) continue;
        throw Error(log);
      }
      sshd.kill();
      try {
        await deadline(sshd.exited, 2000);
      } catch {
        sshd.kill("SIGKILL");
        await sshd.exited;
      }
      const log = await deadline(this.sshlog, 1000).catch(() => "");
      throw Error(`sshd did not listen on port ${port}: ${log}`);
    }
    this.network = new TcpFault(port!);
    await this.network.start();
    this.hostkey = `[127.0.0.1]:${this.network.port} ${fs.readFileSync(join(dir, "host.pub"), "utf8")}`;
    fs.writeFileSync(join(dir, "known_hosts"), this.hostkey);
    this.sshconfig = join(dir, "ssh_config");
    fs.writeFileSync(
      this.sshconfig,
      `Host corgi-test-host\n HostName 127.0.0.1\n Port ${this.network.port}\n User ${userInfo().username}\n IdentityFile ${dir}/client\n IdentitiesOnly yes\n UserKnownHostsFile ${dir}/known_hosts\n`,
    );
    const ssh = Bun.which("ssh")!;
    writeExecutable(join(dir, "bin/ssh"), `#!/bin/sh\nexec ${quote(ssh)} -F ${quote(this.sshconfig)} "$@"\n`);
    this.env.PATH = join(dir, "bin") + ":" + this.env.PATH;
    const remote_exe = writeExecutable(
      join(dir, "remote-corgi"),
      `#!/bin/sh\nexport CORGI_SOCKET=${quote(this.remote.path)}\nexport HOME=${quote(this.remote.temp.name)}\nexport CORGI_APP_EXE=${quote(runtime.EXE)}\nexec ${quote(runtime.EXE)} "$@"\n`,
    );
    await this.command("workspace.edit", { target: 1, name: "LOCAL_WORKSPACE" });
    await this.remote.command("workspace.edit", { target: 1, name: "REMOTE_WORKSPACE" });
    await this.cli(["machine", "add", "work", "corgi-test-host", "--executable", remote_exe]);
  }
  async tearDown() {
    try {
      if (this.ui?.exitCode === null) {
        this.ui.kill();
        try {
          await deadline(this.ui.exited, 5000);
        } catch {
          this.ui.kill("SIGKILL");
          await this.ui.exited;
        }
      }
    } finally {
      this.terminal?.close();
      this.emulator?.destroy();
      try {
        await this.network?.close();
      } finally {
        try {
          if (this.sshd && this.sshd.exitCode === null) {
            this.sshd.kill();
            try {
              await deadline(this.sshd.exited, 3000);
            } catch {
              this.sshd.kill("SIGKILL");
              await this.sshd.exited;
            }
          }
        } finally {
          const settled = await Promise.allSettled([
            this.remote ? this.remote.tearDown() : Promise.resolve(),
            super.tearDown(),
          ]);
          const rejected = settled
            .filter((r): r is PromiseRejectedResult => r.status === "rejected")
            .map(r => r.reason);
          if (rejected.length === 1) throw rejected[0];
          if (rejected.length > 1) throw new AggregateError(rejected, "Remote cleanup failed");
        }
      }
    }
  }
  async cli(args: string[], input?: string) {
    const command = args[0] === "--machine" ? args.slice(2) : args;
    if (cli.handles(command) && !command.includes("--all-machines")) args = [...args, "--json"];
    const result = await run([runtime.EXE, ...args], { env: this.env, input, timeout: 20_000 });
    return JSON.parse(result.stdout);
  }
  text() {
    return this.emulator!.text();
  }
  async startViewer(
    selected = "work",
    cols = 100,
    rows = 30,
    onData: (data: Uint8Array) => void = () => {},
    executable: string | string[] = runtime.EXE,
  ) {
    this.emulator = new Terminal(cols, rows);
    this.terminal = new Bun.Terminal({
      cols,
      rows,
      data: (_tty, data) => {
        this.emulator!.feed(data);
        onData(data);
      },
    });
    const command = typeof executable === "string" ? [executable] : executable;
    this.ui = Bun.spawn([...command, ...(selected === "local" ? ["--no-update"] : ["--machine", selected])], {
      env: this.env,
      cwd: this.temp.name,
      terminal: this.terminal,
    });
  }
  async online(name = "work", timeout = 8) {
    // A machine says it's behind only after a second; until then it looks
    // caught up. While it says so, its panes drop typing.
    const settled = performance.now() + 1300;
    const shown = () => {
      const text = this.text();
      return (
        text.includes(`▌${name === "local" ? "LOCAL" : "REMOTE"}_WORKSPACE`) &&
        !text.includes(" ⟳ ") &&
        !text.includes("Loading pane…") &&
        !text.includes("Loading tabs…")
      );
    };
    try {
      await this.until(shown, timeout);
      if (performance.now() < settled) {
        await Bun.sleep(settled - performance.now());
        await this.until(shown, timeout);
      }
    } catch (error) {
      throw Error(`Expected ${name} online:\n${this.text()}`, { cause: error });
    }
  }
  async sendRemote(marker: string) {
    this.terminal!.write(marker + "\r");
    try {
      await this.remote!.until(
        async () => (await this.remote!.command("pane.read", { target: 1 })).text.includes(marker),
        5,
      );
    } catch (error) {
      throw Error(`Expected ${marker} on remote pane:\n${this.text()}`, { cause: error });
    }
  }
  async withholdReply() {
    this.network!.set("replies");
    // Produce a frame instead of waiting for an idle heartbeat to arrive.
    await this.remote!.command("pane.input", { target: 1, data: "\r" });
    await this.until(() => this.network!.withheld > 0);
  }
  click(x: number, y: number) {
    this.terminal!.write(`\x1b[<0;${x + 1};${y + 1}M\x1b[<0;${x + 1};${y + 1}m`);
  }
  clickWorkspace(name: "LOCAL" | "REMOTE" | "SLOW") {
    const y = this.text()
      .split("\n")
      .findIndex(line => line.includes(`${name}_WORKSPACE`));
    this.assertTrue(y >= 0, this.text());
    this.click(3, y);
  }
}
