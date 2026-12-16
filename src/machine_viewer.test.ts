import { expect, test } from "bun:test";
import { createServer, type AddressInfo } from "node:net";
import { PassThrough } from "node:stream";
import { restoreForwards, unreachable } from "./machine_viewer";
import * as portForwards from "./port_forwards";

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      server.close(() => resolve(port));
    });
  });
}

function occupy(port: number): Promise<() => Promise<void>> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(() => new Promise(done => server.close(() => done()))));
  });
}

const dummyLink: portForwards.Link = {
  prepare: async () => {},
  dial: () => ({
    input: new PassThrough(),
    output: new PassThrough(),
    done: Promise.resolve(null),
    close() {},
  }),
};

test("a machine is unreachable down or failing to come back, not while behind or reloading", () => {
  const at = (status: string, failing = false) => unreachable({ status, failing } as Parameters<typeof unreachable>[0]);
  for (const status of ["offline", "attention", "incompatible"]) expect(at(status)).toBe(true);
  for (const status of ["online", "stalled", "connecting"]) expect(at(status)).toBe(false);
  expect(at("connecting", true)).toBe(true);
});

test("restoreForwards binds pinned local ports before auto ones, skips busy pinned ports, and stays silent", async () => {
  const shared = await freePort(),
    busy = await freePort(),
    plain = await freePort();
  const release = await occupy(busy);
  const first = new portForwards.Forwards(dummyLink),
    second = new portForwards.Forwards(dummyLink);
  const realized: number[] = [];
  first.onRealized = f => realized.push(f.port);
  second.onRealized = f => realized.push(f.port);
  try {
    await restoreForwards([
      // Auto forward wants `shared`, and another auto forward wants `busy` (should fall back).
      { forwards: first, saved: [{ port: shared }, { port: busy }] },
      // Pinned forward on second machine explicitly claims `shared`, plus a pinned port on `busy` (skipped).
      {
        forwards: second,
        saved: [
          { port: plain, local: shared },
          { port: 9999, local: busy },
        ],
      },
    ]);
    // Pinned port won `shared`; busy pinned port was skipped without failing the rest.
    expect(second.list.map(f => ({ port: f.port, local: f.local }))).toEqual([{ port: plain, local: shared }]);
    // Auto forwards fell back away from both `shared` and `busy`.
    expect(first.list.map(f => f.port)).toEqual([shared, busy]);
    expect(first.list[0].local).not.toBe(shared);
    expect(first.list[1].local).not.toBe(busy);
    // Restoring saved forwards never flashes onRealized notices.
    expect(realized).toEqual([]);
  } finally {
    first.close();
    second.close();
    await release();
  }
});
