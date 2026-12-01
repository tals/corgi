import type { Actor, Registry } from "../../conversations";
import { identify } from "../../detection";
import { processArgs } from "../../os";
import { owns, type Hook } from "../common";
import { info } from "./info";

export function applied(_registry: Registry, actor: Actor, event: Hook, seq: bigint) {
  if (event?.kind === "stop" && event.awaiting_async_work && event.outcome === "completed") actor.pause(seq, true);
}

export function holds(pid: number) {
  if (pid <= 1) return false;
  const process = processArgs(pid, 1024 * 1024, { env: false });
  return !!process?.complete && (owns(info.programs, process.exe) || identify(process.argv) === "antigravity");
}
