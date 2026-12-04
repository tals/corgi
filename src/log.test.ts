import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import * as log from "./log";
import * as breadcrumbs from "./breadcrumbs";
import { capacity } from "./event_log";
import * as json from "./json";

function capture() {
  return spyOn(process.stderr, "write").mockImplementation(() => true);
}
let output: ReturnType<typeof capture>;
beforeEach(() => {
  output = capture();
});
afterEach(() => {
  log.configure("test");
  output.mockRestore();
});

test("logging stays quiet before startup and outside the daemon", () => {
  const logger = log.getLogger("codex.account");
  logger.error("Before startup");
  for (const command of ["attach", "account", "agent", "__viewer-test"])
    for (const level of ["debug", "info", "warn", "error"] as const) {
      log.configure(command, { CORGI_LOG_LEVEL: level });
      logger[level]("Not a daemon");
    }
  expect(output).not.toHaveBeenCalled();
});

test("existing loggers follow daemon configuration and filter below the selected level", () => {
  const logger = log.getLogger("codex.account");
  for (const command of ["serve", "__handoff"])
    for (const minimum of ["debug", "info", "warn", "error", "invalid", undefined]) {
      output.mockClear();
      log.configure(command, { CORGI_LOG_LEVEL: minimum });
      logger.debug("Debug");
      logger.info("Info");
      logger.warn("Warning");
      logger.error("Error");
      const expected =
        minimum === "debug"
          ? ["debug", "info", "warn", "error"]
          : minimum === "warn"
            ? ["warn", "error"]
            : minimum === "error"
              ? ["error"]
              : ["info", "warn", "error"];
      expect(output.mock.calls.map(([line]) => String(line).split("(")[0])).toEqual(expected);
    }
});

test("logs keep structured fields, error details and exact bigint values on one line", () => {
  log.configure("serve", {});
  const err = Object.assign(new Error("Auth failed", { cause: new Error("Timed out") }), { code: "AUTH" }),
    fields = { err, account: "default", request: 18446744073709551615n };
  log.getLogger("codex.account").warn("Account read failed\nagain", fields);
  const line = String(output.mock.calls[0][0]);
  expect(line.startsWith("warn(codex.account): ")).toBe(true);
  expect(line.split("\n")).toHaveLength(2);
  const record = json.parse(line.slice("warn(codex.account): ".length));
  expect(record).toMatchObject({
    message: "Account read failed\nagain",
    account: "default",
    request: 18446744073709551615n,
    at: expect.any(Number),
    err: { name: "Error", message: "Auth failed", code: "AUTH", stack: err.stack, cause: { message: "Timed out" } },
  });
  expect(fields.err).toBe(err);
});

test("cycles are bounded without dropping repeated fields", () => {
  log.configure("serve", {});
  const shared = { value: 1 },
    err = new Error("Recursive cause");
  err.cause = err;
  log.getLogger("test").info("Cycles", { left: shared, right: shared, err });
  const record = json.parse(String(output.mock.calls[0][0]).slice("info(test): ".length));
  expect(record.left).toEqual(shared);
  expect(record.right).toEqual(shared);
  expect(record.err.cause).toBe("[Circular]");
});

test("bad fields and output failures do not interrupt the caller", () => {
  log.configure("serve", {});
  const logger = log.getLogger("test");
  logger.warn("Still useful", {
    toJSON() {
      throw Error("Broken field");
    },
  });
  expect(String(output.mock.calls[0][0])).toContain('"logging_error":"Could not serialize fields"');
  expect(String(output.mock.calls[0][0])).toContain('"message":"Still useful"');
  output.mockImplementationOnce(() => {
    throw Error("Closed stream");
  });
  expect(() => logger.error("Output failed")).not.toThrow();
});

test("one activity supplies the same timestamp to the disk, the searchable log and recovery", () => {
  const prior = breadcrumbs.capture();
  breadcrumbs.clear();
  try {
    log.configure("serve", {});
    const logger = log.getLogger("runtime"),
      before = log.recent.page(null, 0).next;
    logger.event({ kind: "pane.opened", message: "opened", subject: { kind: "pane", id: 17, name: "private title" } });
    const row = log.recent.page(null, 1).entries[0];
    expect(log.recent.page(null, 0).next).toBe(before + 1);
    expect(row).toMatchObject({
      kind: "pane.opened",
      scope: "runtime",
      level: "info",
      subject: { id: 17, name: "private title" },
    });
    expect(output).toHaveBeenCalledTimes(1);
    const disk = String(output.mock.calls[0][0]);
    expect(json.parse(disk.slice("info(runtime): ".length))).toMatchObject({
      at: row.at,
      kind: row.kind,
      subject: { id: 17 },
    });
    expect(disk).not.toContain("private title");

    for (let i = 0; i < capacity; i++) logger.info("summary requested", { input: "private input" });
    expect(log.recent.page(null, capacity).entries.every(e => e.kind === "diagnostic")).toBe(true);
    expect(breadcrumbs.capture()).toEqual([{ at: row.at, kind: "opened", pane: 17, session: 0, actors: [] }]);
  } finally {
    breadcrumbs.clear();
    breadcrumbs.restore(prior);
  }
});

test("the daemon keeps activity above a quiet disk and exports only compact diagnostics", () => {
  log.configure("serve", { CORGI_LOG_LEVEL: "warn" });
  const logger = log.getLogger("summary"),
    before = log.recent.page(null, 0).next;
  logger.event({ kind: "turn.finished", message: "finished a turn", fields: { outcome: "completed" } });
  logger.info("skipped diagnostic");
  logger.warn("summary failed", { input: "private input", output: "private output", err: Error("private stack") });
  const page = log.recent.page(null, 2);
  expect(page.next - before).toBe(2);
  expect(page.entries.map(e => e.kind)).toEqual(["turn.finished", "diagnostic"]);
  expect(page.entries[1]).toMatchObject({ level: "warn", scope: "summary", message: "summary failed" });
  expect(JSON.stringify(page.entries)).not.toContain("private");
  expect(output).toHaveBeenCalledTimes(1);
  expect(String(output.mock.calls[0][0])).toContain("private output");
});
