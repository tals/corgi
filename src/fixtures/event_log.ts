import { spyOn } from "bun:test";
import { Log, type Entry, type Event, type Subject } from "../event_log";
import * as log from "../log";

export function captureDaemonLog(level: log.Level = "info") {
  const output = spyOn(process.stderr, "write").mockImplementation(() => true);
  log.configure("serve", { CORGI_LOG_LEVEL: level });
  return {
    output,
    [Symbol.dispose]() {
      output.mockRestore();
      log.configure("test");
    },
  };
}

export class SampleLog extends Log {
  add(event: Event, source: Entry["source"], subject: Subject) {
    this.append({ ...event, at: Date.now(), level: "info", scope: "agent", source, subject });
  }
  pane(id: number, action: "opened" | "closed") {
    this.add({ kind: `pane.${action}`, message: action }, "daemon", { kind: "pane", id, provider: null, name: "" });
  }
}
