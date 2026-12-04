import { List, type Status } from "../../activity/checklist";
import { field, str } from "../common";

/** Antigravity's `update_steps` statuses, in Corgi's words. */
const statuses: Record<string, Status> = {
  pending: "pending",
  in_progress: "active",
  failed: "blocked",
  done: "done",
  skipped: "dropped",
};

/** Compact agy transcripts JSON-encode tool argument values as strings. */
function decodeSteps(value: unknown): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (typeof value !== "string") return null;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** The checklist an Antigravity `update_steps` tool call carries; `at` is when
 * it was true, in µs. Returns null when the payload is missing or unreadable. */
export function parse(args: unknown, at = 0): List | null {
  const steps = decodeSteps(field(args, "steps"));
  if (!steps) return null;
  const items: { text: string; status: Status }[] = [];
  let partial = false;
  for (const step of steps) {
    const text = str(step, "title"),
      status = str(step, "status");
    if (!text) continue;
    // An item Corgi can't read may still be open.
    if (!Object.hasOwn(statuses, status)) partial = true;
    else items.push({ text, status: statuses[status] });
  }
  return List.of(items, partial, at);
}
