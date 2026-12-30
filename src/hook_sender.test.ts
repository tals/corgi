//! native/hook.zig: when `corgi-hook` stops waiting for Corgi, and what it
//! notes then. A hook that ran out of time always notes it.
import { expect, test } from "bun:test";
import * as fs from "node:fs";
import * as http from "node:http";
import * as net from "node:net";
import * as consumers from "node:stream/consumers";
import { flock } from "./native_bridge";
import { nativeRoot } from "./native_paths";
import * as start_lock from "./start_lock";

const sender = `${nativeRoot}/bin/corgi-hook`;

function directory() {
  const root = fs.mkdtempSync("/tmp/corgi-hook-");
  return {
    root,
    socket: root + "/s",
    log: () => (fs.existsSync(root + "/hooks.log") ? fs.readFileSync(root + "/hooks.log", "utf8") : ""),
    backoff: root + "/hooks.backoff",
    [Symbol.dispose]: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}
/** Runs the sender for one event, to its end. */
async function send(socket: string): Promise<void> {
  const child = Bun.spawn([sender, "hook", "claude"], {
    env: { PATH: process.env.PATH ?? "", CORGI_PANE: "1", CORGI_SOCKET: socket },
    stdin: new TextEncoder().encode(JSON.stringify({ hook_event_name: "PreToolUse", session_id: "s" })),
    stdout: "ignore",
    stderr: "ignore",
  });
  expect(await child.exited).toBe(0);
}
/** A daemon that takes connections and reads requests: answering them with
 * `status`, or not at all. */
async function daemon(socket: string, answer: boolean, status = () => 200) {
  const received: string[] = [];
  const server = http.createServer(async (request, response) => {
    received.push(await consumers.text(request));
    if (answer) response.writeHead(status()).end('{"ok":true}');
  });
  await new Promise<void>(resolve => server.listen(socket, resolve));
  return { received, close: () => new Promise<void>(resolve => server.close(() => resolve())) };
}

test("with no daemon, the hook ends without waiting for one", async () => {
  using dir = directory();
  await send(dir.socket);
  expect(dir.log()).toBe("");
});

test("a daemon that doesn't answer twice in a row is given up on twice, noted, and the next hooks skip it", async () => {
  using dir = directory();
  const wedged = await daemon(dir.socket, false);
  try {
    for (const then of ["hooks keep trying", "hooks skip Corgi for 30 s"]) {
      await send(dir.socket);
      expect(dir.log()).toMatch(new RegExp(`pid \\d+: claude PreToolUse: no reply after \\d+ ms; ${then}\n$`));
    }
    const count = wedged.received.length;
    await send(dir.socket);
    expect(wedged.received.length).toBe(count);
  } finally {
    await wedged.close();
  }
});

test("hooks that time out together each count", async () => {
  using dir = directory();
  const wedged = await daemon(dir.socket, false);
  try {
    await Promise.all([send(dir.socket), send(dir.socket)]);
    expect(fs.readFileSync(dir.backoff, "utf8")).toMatch(/^2 [1-9]\d*\n$/);
    expect(dir.log().match(/; hooks skip Corgi for 30 s\n/g)).toHaveLength(1);
  } finally {
    await wedged.close();
  }
});

test("a hook stuck counting holds up the next one's count, not its agent", async () => {
  using dir = directory();
  const wedged = await daemon(dir.socket, false),
    stuck = fs.openSync(dir.backoff, "a+", 0o600);
  expect(flock(stuck)).toBe(true);
  try {
    // The lock outlasts this: a hook that waited for it would never end.
    await send(dir.socket);
    expect(fs.readFileSync(dir.backoff, "utf8")).toBe("");
    expect(dir.log()).toMatch(/no reply after \d+ ms; hooks keep trying\n$/);
  } finally {
    fs.closeSync(stuck);
    await wedged.close();
  }
});

for (const status of ["200 OK", "503 Service Unavailable"])
  test(`a hook handles a split ${status} without waiting for the daemon to close`, async () => {
    using dir = directory();
    let requests = 0;
    const server = net.createServer(peer => {
      peer.on("error", () => {});
      peer.once("data", async () => {
        requests++;
        peer.write(`HTTP/1.1 ${status.slice(0, 2)}`);
        await Bun.sleep(20);
        peer.write(`${status.slice(2)}\r\nContent-Length: 0\r\n\r\n`);
      });
    });
    await new Promise<void>(resolve => server.listen(dir.socket, resolve));
    try {
      await send(dir.socket);
      expect(requests).toBe(status === "200 OK" ? 1 : 2);
      expect(dir.log()).toBe("");
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

test("a hook that gets through ends the back-off", async () => {
  using dir = directory();
  // A timeout before, whose back-off is over.
  fs.writeFileSync(dir.backoff, "2 0\n");
  const healthy = await daemon(dir.socket, true);
  try {
    await send(dir.socket);
    expect(healthy.received.join("")).toContain('"hook_event_name":"PreToolUse"');
    expect(fs.existsSync(dir.backoff)).toBe(false);
  } finally {
    await healthy.close();
  }
});

test("while a daemon starts, the hook waits for it", async () => {
  using dir = directory();
  const lock = (await start_lock.take(dir.socket))!;
  let started: Awaited<ReturnType<typeof daemon>> | null = null;
  const later = setTimeout(async () => {
    started = await daemon(dir.socket, true);
    start_lock.release(lock);
  }, 300);
  try {
    await send(dir.socket);
    expect(started!.received.join("")).toContain("PreToolUse");
    expect(dir.log()).toBe("");
  } finally {
    clearTimeout(later);
    await (started as Awaited<ReturnType<typeof daemon>> | null)?.close();
  }
});

test("a start that never finishes is given up on, and noted", async () => {
  using dir = directory();
  const lock = (await start_lock.take(dir.socket))!;
  try {
    await send(dir.socket);
    expect(dir.log()).toContain("the reload or start didn't finish");
  } finally {
    start_lock.release(lock);
  }
});

test("a full daemon's refusal is sent again while it reloads, and given up otherwise", async () => {
  using dir = directory();
  let refusals = 2;
  const full = await daemon(dir.socket, true, () => (refusals-- > 0 ? 503 : 200));
  try {
    await send(dir.socket);
    expect(full.received).toHaveLength(2);
    expect(dir.log()).toBe("");
    const lock = (await start_lock.take(dir.socket))!;
    try {
      refusals = 2;
      await send(dir.socket);
      expect(full.received).toHaveLength(5);
    } finally {
      start_lock.release(lock);
    }
    expect(dir.log()).toBe("");
  } finally {
    await full.close();
  }
});
