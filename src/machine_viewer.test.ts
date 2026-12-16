import { expect, test } from "bun:test";
import { createServer, type AddressInfo } from "node:net";
import { PassThrough } from "node:stream";
import { restoreForwards, serverInfo, unreachable } from "./machine_viewer";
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

test("serverInfo matches only TCP listeners reachable at host:port, requires a workspace owner, and reports scheme", () => {
  const runtime = {
    ports: {
      workspaces: [
        {
          id: 1,
          background: 0,
          endpoints: [
            // UDP and unrelated bind addresses on the same port must be ignored.
            { port: 5173, pane: 4, label: "udp-noise", name: "udp", transport: "udp", bind_address: "127.0.0.1" },
            { port: 5173, pane: 5, label: "lan-only", name: "node", transport: "tcp", bind_address: "10.0.0.5" },
            { port: 5173, pane: 6, label: "other-lo", name: "node", transport: "tcp", bind_address: "127.0.0.2" },
            // Dead or ownerless pane falls through to the real live-pane listener.
            { port: 5173, pane: 88, label: "orphan", name: "node", transport: "tcp", bind_address: "127.0.0.1" },
            {
              port: 5173,
              pane: 7,
              label: "vite",
              name: "node",
              transport: "tcp",
              bind_address: "127.0.0.1",
              scheme: "https",
            },
            // Background listener: blank-name entry doesn't shadow later named/schemed entry.
            { port: 4321, pane: 0, label: "", name: "", transport: "tcp", bind_address: "0.0.0.0", scheme: "unknown" },
            {
              port: 4321,
              pane: 0,
              label: "docs",
              name: "bun",
              transport: "tcp",
              bind_address: "::",
              scheme: "https",
            },
          ],
        },
      ],
    },
    pane: (id: number) => (id === 4 || id === 5 || id === 6 || id === 7 || id === 88 ? { id } : undefined),
    workspaces: {
      owner: (id: number) =>
        id === 4 || id === 5 || id === 6 || id === 7
          ? {
              name: "webapp",
              model: {
                tabs: [{ title: "dev server" }],
                tabForPane: (paneId: number) => (paneId === id ? 0 : null),
              },
            }
          : undefined,
    },
  } as unknown as Parameters<typeof serverInfo>[0];

  expect(serverInfo(runtime, 5173)).toEqual({
    name: "vite",
    pane: 7,
    place: "webapp › dev server",
    scheme: "https",
  });
  expect(serverInfo(runtime, 5173, "127.0.0.2")).toEqual({
    name: "other-lo",
    pane: 6,
    place: "webapp › dev server",
    scheme: undefined,
  });
  expect(serverInfo(runtime, 4321)).toEqual({ name: "docs", pane: null, place: null, scheme: "https" });
  expect(serverInfo(runtime, 9999)).toEqual({ name: "", pane: null, place: null, scheme: undefined });
});
