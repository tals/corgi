/** How soon a typed key shows, in a pane on another machine and in plain ssh,
 * over the same simulated 120 ms round trip:
 *
 *   bun build.ts --test && bun test ./tools/benchmarks/ssh_typing.ts
 *
 * The two medians should be within about 15 ms on a quiet computer. */
import { Remote, remoteSkip } from "../../tests/remote_fixture";
import { quote, registerCase } from "../../tests/support";

class Typing extends Remote {
  async test_typing_echo_beside_plain_ssh() {
    const program =
      "import os,tty; tty.setraw(0); os.write(1,b'READY\\r\\n'); exec('while True:\\n b=os.read(0,1)\\n os.write(1,b.upper())')";
    const command = "python3 -u -c " + quote(program);
    await this.remote!.command("pane.create", { workspace: 1, command });
    this.network!.latency_ms = 60;
    const ssh = Bun.spawn([Bun.which("ssh")!, "-F", this.sshconfig, "-tt", "corgi-test-host", command], {
      env: this.env,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "ignore",
    });
    let output = "";
    const reader = (async () => {
      for await (const bytes of ssh.stdout) output += Buffer.from(bytes).toString();
    })();
    try {
      await this.until(() => output.includes("READY"), 10);
      await this.startViewer();
      await this.online(undefined, 20);
      await this.until(() => this.text().includes("READY"));
      const plain: number[] = [],
        corgi: number[] = [];
      let expected = "";
      for (const key of "vabcdefghijklmnopqrstuwxyz") {
        expected += key.toUpperCase();
        let started = performance.now();
        ssh.stdin.write(key);
        ssh.stdin.flush();
        while (!output.includes(expected)) {
          this.assertLess(performance.now() - started, 3000);
          await Bun.sleep(2);
        }
        plain.push(performance.now() - started);
        started = performance.now();
        this.terminal!.write(key);
        // Pane output, not the Corgi sidebar or echoed local input.
        while (
          !this.text()
            .split("\n")
            .some(row => row.slice(28).includes(expected))
        ) {
          this.assertLess(performance.now() - started, 3000);
          await Bun.sleep(2);
        }
        corgi.push(performance.now() - started);
        await Bun.sleep(31 + plain.length * 3);
      }
      const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
      console.log(JSON.stringify({ ssh: plain.map(Math.round), corgi: corgi.map(Math.round) }));
      console.log(
        `Median echo at 120 ms RTT: ssh ${median(plain).toFixed(1)} ms, corgi ${median(corgi).toFixed(1)} ms`,
      );
    } finally {
      ssh.kill();
      await ssh.exited;
      await reader;
    }
  }
}
registerCase("SSH typing", Typing, { timeout: 60_000, skip: remoteSkip });
