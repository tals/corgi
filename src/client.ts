//! Attaching a terminal to the daemon. Mirrors client.zig.
import { Connection } from "./viewer_connection";
import { writeAll, Stdin } from "./viewer";
import { run, type Options } from "./machine_viewer";
import { runTest, runTestPool } from "./viewer_test";
import * as terminal_info from "./terminal_info";
import { Parser, type Input } from "./terminal_input";
import * as keyboard from "./keyboard";
import * as hostBackground from "./host_background";
import * as crash from "./crash";
import * as errors from "./errors";
import * as i18n from "./i18n";

let keyboard_enabled = false;
let restore = false;
export function cleanup(): void {
  if (!restore) return;
  try {
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
  } catch {}
  try {
    if (keyboard_enabled) {
      writeAll(keyboard.disable);
      keyboard_enabled = false;
    }
    writeAll(
      hostBackground.release() +
        "\x1b[?2026l\x1b[0m\x1b[?25h\x1b[?1003l\x1b[?1002l\x1b[?1006l\x1b[?1004l\x1b[?2031l\x1b[?5522l\x1b[?2004l\x1b[?1049l\x1b[0 q\x1b]22;default\x1b\\",
    );
  } catch {}
  restore = false;
}
/** A crash gives the terminal back before its error prints, which the
 * viewer's own screen would otherwise swallow. Bun prints a thrown error
 * after the monitor but a rejection before any handler, and loses its stack
 * when one is thrown again, so a rejection prints here. */
function rejected(reason: unknown): void {
  cleanup();
  crash.notePanic(reason);
  console.error(reason);
  process.exit(1);
}
/** Opens on the workspace for `folder` when one is given. The local daemon
 * is running; `start_local` starts it again if it goes. */
export async function attach(
  path: string,
  folder: string | null = null,
  start_local?: () => Promise<void>,
): Promise<void> {
  return attachMode(path, "local", { folder, start_local, local_running: true });
}
/** Opens on `selected`, another machine's daemon or the local one. */
export async function attachMachines(
  path: string,
  selected = "local",
  folder: string | null = null,
  start_local?: () => Promise<void>,
): Promise<void> {
  return attachMode(path, selected, { folder, start_local });
}
/** The local viewer alone, without the saved machines. */
export async function attachLocal(path: string, start_local?: () => Promise<void>): Promise<void> {
  return attachMode(path, "local", { machines: false, start_local, local_running: true });
}
export async function onboard(path: string, start_local?: () => Promise<void>): Promise<void> {
  return attachMode(path, "local", { onboarding: true, start_local, local_running: true });
}
async function attachMode(path: string, selected: string, options: Options): Promise<void> {
  let executable: string | null;
  try {
    executable = await attachOnce(path, selected, options);
  } catch (error) {
    if (!errors.is(error, "Uninstalled")) throw error;
    console.log(i18n.t`Corgi was uninstalled.`);
    return;
  }
  if (executable) {
    process.execve!(executable, [executable, "attach"], process.env as Record<string, string>);
    throw Error("ExecFailed");
  }
}
async function attachOnce(path: string, selected: string, options: Options): Promise<string | null> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error("TerminalRequired");
  restore = true;
  process.on("uncaughtExceptionMonitor", cleanup);
  process.on("unhandledRejection", rejected);
  const stdin = new Stdin();
  // The loop closes its connections on the way out.
  const stop = () => stdin.end();
  process.on("SIGTERM", stop);
  process.on("SIGHUP", stop);
  try {
    process.stdin.setRawMode(true);
    const input: Input[] = [];
    const parser = new Parser();
    const probe = new terminal_info.Probe();
    // The host's colors, read before the first frame so panes match it.
    writeAll(probe.query());
    await stdin.collect(
      150,
      () => probe.theme.complete(),
      bytes => {
        for (const event of parser.feed(bytes)) if (!probe.accept(event)) input.push(event);
      },
    );
    // Keep parsing late replies in the normal client loop.
    probe.changed = false;
    // Mode 2031: the terminal says when it switches themes, and the viewer asks for its colors again.
    writeAll("\x1b[?1049h\x1b[?1002h\x1b[?1006h\x1b[?1004h\x1b[?2004h\x1b[?2031h" + keyboard.enable);
    keyboard_enabled = true;
    return await run(path, selected, probe, parser, input, stdin, options);
  } finally {
    stdin.close();
    cleanup();
    process.off("uncaughtExceptionMonitor", cleanup);
    process.off("unhandledRejection", rejected);
    process.off("SIGTERM", stop);
    process.off("SIGHUP", stop);
  }
}
export async function test(path: string, pool = false): Promise<void> {
  if (pool) {
    try {
      await runTestPool();
    } catch (error) {
      if (error instanceof Error && error.cause !== undefined) process.stderr.write(`cause: ${String(error.cause)}\n`);
      throw error;
    }
    return;
  }
  const conn = new Connection(path);
  try {
    // The test viewer reconnects through reloads, as a machine's endpoint does.
    await runTest(conn, process.cwd());
  } catch (error) {
    // Tests read why a viewer gave up, where the name alone says too little.
    if (error instanceof Error && error.cause !== undefined) process.stderr.write(`cause: ${String(error.cause)}\n`);
    throw error;
  } finally {
    conn.close();
  }
}
