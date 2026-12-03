import * as breadcrumbs from "./breadcrumbs";
import * as eventLog from "./event_log";
import { spacedControls } from "./text_controls";
import * as clock from "./clock";

export type Level = "debug" | "info" | "warn" | "error";
type Fields = Record<string, unknown>;
type Subject = Pick<eventLog.Subject, "kind" | "id"> & Partial<Pick<eventLog.Subject, "provider" | "name">>;
interface Activity extends eventLog.Event {
  subject?: Subject | null;
  source?: eventLog.Entry["source"];
  actors?: number[];
}
export const recent = new eventLog.Log();
const levels: Record<Level, number> = { debug: 0, info: 1, warn: 2, error: 3 };
let minimum: Level | null = null;

/** Only the daemon's stderr goes to server.log. */
export function configure(command: string, env: NodeJS.ProcessEnv = process.env) {
  minimum = null;
  if (command !== "serve" && command !== "__handoff") return;
  switch (env.CORGI_LOG_LEVEL) {
    case "debug":
    case "info":
    case "warn":
    case "error":
      minimum = env.CORGI_LOG_LEVEL;
      break;
    default:
      minimum = "info";
  }
}

function stringify(value: unknown): string {
  const ancestors: object[] = [],
    errors = new WeakMap<Error, object>();
  return JSON.stringify(value, function (_key, value: unknown) {
    if (typeof value === "bigint") return JSON.rawJSON(String(value));
    if (value instanceof Error) {
      let fields = errors.get(value);
      if (!fields) {
        fields = { ...value, name: value.name, message: value.message, stack: value.stack, cause: value.cause };
        errors.set(value, fields);
      }
      value = fields;
    }
    if (value !== null && typeof value === "object") {
      while (ancestors.length && ancestors.at(-1) !== this) ancestors.pop();
      if (ancestors.includes(value)) return "[Circular]";
      ancestors.push(value);
    }
    return value;
  });
}

export function getLogger(scope: string) {
  const write = (level: Level, message: string, details?: Fields, event?: Activity) => {
    const enabled = minimum !== null && levels[level] >= levels[minimum];
    if (!event && !enabled) return;
    const at = clock.milliTimestamp();
    if (event) breadcrumbs.observe(at, event.kind, event.subject, event.actors);
    if (minimum === null) return;

    const subject = event?.subject;
    recent.append({
      at,
      level,
      scope,
      message: spacedControls(message.slice(0, 512)),
      kind: event?.kind ?? "diagnostic",
      source: event?.source ?? "daemon",
      subject: subject
        ? {
            kind: subject.kind,
            id: subject.id,
            provider: subject.provider ?? null,
            name: spacedControls((subject.name ?? "").slice(0, 256)).trim(),
          }
        : null,
      ...(event?.actors && { actors: event.actors.slice() }),
      ...(event?.fields && { fields: { ...event.fields } }),
    });
    if (!enabled) return;
    let line: string;
    try {
      // Diagnostic payloads stay on disk. Conversation titles stay in the interactive log.
      line = stringify({
        ...(event
          ? {
              kind: event.kind,
              source: event.source ?? "daemon",
              fields: event.fields,
              actors: event.actors,
              subject: subject && { kind: subject.kind, id: subject.id, provider: subject.provider },
            }
          : details),
        at,
        message,
      });
    } catch {
      line = stringify({ at, message, logging_error: "Could not serialize fields" });
    }
    try {
      process.stderr.write(`${level}(${scope}): ${line}\n`);
    } catch {
      // Logging must not interrupt the operation it describes.
    }
  };
  return {
    event: (event: Activity) => write("info", event.message, undefined, event),
    debug: (message: string, fields?: Fields) => write("debug", message, fields),
    info: (message: string, fields?: Fields) => write("info", message, fields),
    warn: (message: string, fields?: Fields) => write("warn", message, fields),
    error: (message: string, fields?: Fields) => write("error", message, fields),
  };
}
