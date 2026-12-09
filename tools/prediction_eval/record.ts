import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Terminal } from "../../src/pane/terminal";
import * as native from "../../src/viewer_native";
import * as trace from "./trace";

export async function record(
  harness: trace.Harness,
  seed: number,
  count: number,
  sequence = trace.actions(seed, count, harness),
): Promise<trace.Recording> {
  const binary = Bun.which(harness === "shell" ? "bash" : harness);
  if (!binary) throw Error(`Missing harness: ${harness}`);
  const home = mkdtempSync(join(tmpdir(), "corgi-prediction-eval-"));
  const screen = new Terminal(60, 32);
  const env = { ...process.env };
  for (const key of Object.keys(env))
    if (/^(CORGI_|ANTHROPIC_|OPENAI_|CLAUDE_|CODEX_|PI_|OPENCODE_|BASH_ENV$|ENV$)/.test(key)) delete env[key];
  Object.assign(env, {
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_STATE_HOME: join(home, ".state"),
    XDG_CACHE_HOME: join(home, ".cache"),
    TERM: "xterm-256color",
    INPUTRC: "/dev/null",
    [`CORGI_LAB_${harness.toUpperCase()}`]: binary,
  });
  let frames: trace.Frame[] | null = null;
  let start = performance.now();
  let changed = start;
  let signature = "";
  const capture = () => {
    const view = screen.surface(1);
    const next = trace.observe(view.surface, harness).signature;
    if (next !== signature) changed = performance.now();
    signature = next;
    frames?.push({ after_ms: performance.now() - start, view });
  };
  const command =
    harness === "shell"
      ? [binary, "--noprofile", "--norc", "-c", "while IFS= read -er -p 'eval> ' value; do printf '\\n'; done"]
      : [process.execPath, join(import.meta.dir, "../remote_agent.ts"), harness];
  const child = Bun.spawn(command, {
    cwd: home,
    env,
    terminal: {
      cols: 60,
      rows: 32,
      data(tty, data) {
        screen.feed(data);
        const reply = screen.native({ op: "takePending" }) as string;
        if (reply) tty.write(reply);
        capture();
      },
    },
  });
  const alive = () => {
    if (child.exitCode !== null) throw Error(`${harness} exited (${child.exitCode}): ${screen.text()}`);
  };
  try {
    const deadline = performance.now() + 30000;
    for (;;) {
      alive();
      const observation = trace.observe(screen.surface(1).surface, harness);
      const ready =
        harness === "shell"
          ? screen.text().includes("eval> ")
          : harness === "pi"
            ? observation.region !== null && screen.text().includes("(sandbox)")
            : harness === "opencode"
              ? observation.region !== null && screen.text().includes("Ask anything")
              : observation.region !== null;
      if (ready && performance.now() - changed > 350) break;
      if (performance.now() >= deadline) throw Error(`${harness} did not present an input field: ${screen.text()}`);
      await Bun.sleep(25);
    }
    const initial = screen.surface(1);
    const steps: trace.Step[] = [];
    for (const [index, original] of sequence.entries()) {
      let action = original;
      // Send Ctrl+J using the actual terminal's negotiated keyboard protocol.
      if ("input" in action && action.input === "\n" && harness !== "shell")
        action = { ...action, input: native.encodeKey(screen.handle, { codepoint: 106, mods: { ctrl: true } }) };
      start = changed = performance.now();
      frames = [];
      if ("input" in action) child.terminal!.write(action.input);
      else {
        screen.resize(action.cols, action.rows);
        child.terminal!.resize(action.cols, action.rows);
      }
      const submitted = action.name === "submit" && harness !== "shell";
      const minimum = submitted ? 1000 : "input" in action ? 250 : 550;
      let replied = !submitted;
      while (performance.now() - start < (submitted ? 15000 : 1800)) {
        alive();
        const label =
          harness === "claude" ? "Claude" : harness === "codex" ? "Codex" : harness === "pi" ? "Pi" : "OpenCode";
        replied ||= screen.text().includes(`Sandbox reply from ${label}`);
        if (replied && performance.now() - start >= minimum && performance.now() - changed >= 180) break;
        await Bun.sleep(10);
      }
      // Quiet waiting is a capture guard, not application latency or a remote frame.
      if (!replied) throw Error(`${harness} did not finish the local response: ${screen.text()}`);
      steps.push({
        action,
        frames,
        final: screen.surface(1),
        settled_ms: performance.now() - start,
        quiet: performance.now() - changed >= 180,
      });
      frames = null;
      if (index % 20 === 0 || index === sequence.length - 1)
        process.stderr.write(`${harness}: recorded ${index + 1}/${sequence.length} actions\n`);
    }
    const version = Bun.spawnSync([binary, "--version"], { timeout: 5000, env, stdout: "pipe", stderr: "pipe" });
    const commit = Bun.spawnSync(["git", "rev-parse", "HEAD"], { stdout: "pipe" }).stdout.toString().trim();
    return { format: 1, harness, version: version.stdout.toString().trim(), commit, seed, initial, steps };
  } finally {
    if (child.exitCode === null) child.kill();
    await child.exited;
    child.terminal?.close();
    screen.destroy();
    rmSync(home, { recursive: true, force: true });
  }
}
