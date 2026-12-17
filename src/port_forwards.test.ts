import { afterEach, expect, test } from "bun:test";
import { connect, createServer, type AddressInfo, type Server } from "node:net";
import { PassThrough } from "node:stream";
import * as portForwards from "./port_forwards";

const servers: { stop(): void }[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
});

/** A link to "the machine", which is this one: `ports` maps the machine's
 * ports to where they're served here. */
function fakeLink(ports: Map<number, number>, refuse = new Set<number>()) {
  const dialed: string[] = [];
  let prepared = 0;
  const link: portForwards.Link = {
    async prepare() {
      prepared++;
    },
    dial(host, port) {
      dialed.push(`${host}:${port}`);
      const socket = connect({ host: "127.0.0.1", port: ports.get(port) ?? 1 });
      let settle: (failure: portForwards.Failure | null) => void = () => {};
      const done = new Promise<portForwards.Failure | null>(resolve => (settle = resolve));
      if (refuse.has(port)) {
        socket.destroy();
        settle("refused");
      }
      socket.once("close", () => settle(null));
      socket.once("error", () => settle("refused"));
      return { input: socket, output: socket, done, close: () => socket.destroy() };
    },
  };
  return { link, dialed, prepared: () => prepared };
}
function serve(body: string) {
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: request => new Response(`${body} ${new URL(request.url).pathname}`),
  });
  servers.push({ stop: () => server.stop(true) });
  return server.port!;
}
/** A request on a connection of its own, which closes after. */
const close = { keepalive: false, headers: { connection: "close" } };
/** Waits for `ready`, a few milliseconds at a time. */
async function until(ready: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !ready(); i++) await Bun.sleep(5);
  expect(ready()).toBe(true);
}
/** A port nothing on this computer listens on, as far as one can tell. */
async function freePort(): Promise<number> {
  const server: Server = createServer();
  await new Promise<void>(resolve => server.listen({ host: "127.0.0.1", port: 0 }, resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise(resolve => server.close(resolve));
  return port;
}

test("links to the machine's own loopback are forwarded; others aren't", () => {
  expect(portForwards.target("http://localhost:5173/app?x=1#top")).toEqual({ host: "localhost", port: 5173 });
  expect(portForwards.target("http://app.localhost:3000")).toEqual({ host: "localhost", port: 3000 });
  expect(portForwards.target("http://127.0.0.1:8000")).toEqual({ host: "localhost", port: 8000 });
  expect(portForwards.target("http://127.0.0.2:8000")).toEqual({ host: "127.0.0.2", port: 8000 });
  expect(portForwards.target("http://[::1]:9000")).toEqual({ host: "localhost", port: 9000 });
  expect(portForwards.target("http://0.0.0.0:8000/")).toEqual({ host: "localhost", port: 8000 });
  expect(portForwards.target("http://[::]:8000/")).toEqual({ host: "localhost", port: 8000 });
  expect(portForwards.target("https://localhost/")).toEqual({ host: "localhost", port: 443 });
  expect(portForwards.target("http://LOCALHOST")).toEqual({ host: "localhost", port: 80 });
  for (const url of [
    "https://example.com",
    "http://10.0.0.2:3000",
    "http://localhost.example.com:3000",
    "ftp://localhost",
    "nonsense",
  ])
    expect(portForwards.target(url)).toBeNull();
});

test("a forwarded link changes only its host and port, as the machine wrote it", () => {
  expect(portForwards.rewrite("http://localhost:5173/app?x=1#top", 5173, true)).toBe(
    "http://localhost:5173/app?x=1#top",
  );
  expect(portForwards.rewrite("http://localhost:3000", 49152, true)).toBe("http://localhost:49152");
  expect(portForwards.rewrite("http://0.0.0.0:8000/", 8000, true)).toBe("http://localhost:8000/");
  expect(portForwards.rewrite("http://[::1]:8000/", 8000, true)).toBe("http://[::1]:8000/");
  expect(portForwards.rewrite("http://[::1]:8000/", 8000, false)).toBe("http://127.0.0.1:8000/");
  expect(portForwards.rewrite("http://127.0.0.2:8000/", 8001, true)).toBe("http://127.0.0.1:8001/");
  expect(portForwards.rewrite("https://localhost/", 8443, true)).toBe("https://localhost:8443/");
  expect(portForwards.rewrite("http://user:pw@localhost:3000/a", 3001, true)).toBe("http://user:pw@localhost:3001/a");
  // Escapes stay as they were, where a parser might write them again.
  expect(portForwards.rewrite("http://localhost:3000/q?a=%26b%2B&c=d e", 3001, true)).toBe(
    "http://localhost:3001/q?a=%26b%2B&c=d e",
  );
});

test("a hovered link reserves a port here; its first request realizes it", async () => {
  const there = await freePort(),
    served = serve("hello");
  const { link, dialed, prepared } = fakeLink(new Map([[there, served]]));
  const forwards = new portForwards.Forwards(link),
    realized: number[] = [];
  forwards.onRealized = forward => realized.push(forward.port);
  const url = `http://localhost:${there}/app`;
  try {
    // A Cmd+click opens a link elsewhere as it is, and one here nowhere until it's reserved.
    expect(forwards.opens("https://example.com/")).toBe("https://example.com/");
    expect(forwards.opens(url)).toBeNull();
    forwards.reserve(url);
    await until(() => forwards.local(url) !== null);
    expect(forwards.opens(url)).toBe(url);
    // Free here, the port keeps its number, and the link its address.
    expect(forwards.local(url)).toBe(url);
    expect(forwards.local(`http://0.0.0.0:${there}/x`)).toBe(`http://localhost:${there}/x`);
    // Nothing is listed or reaches the machine until a request comes.
    expect(forwards.list).toEqual([]);
    expect(prepared()).toBe(0);
    expect(await (await fetch(`http://127.0.0.1:${there}/app`)).text()).toBe("hello /app");
    expect(realized).toEqual([there]);
    expect(forwards.list.map(f => [f.port, f.local, f.realized])).toEqual([[there, there, true]]);
    expect(dialed).toEqual([`localhost:${there}`]);
    await fetch(`http://127.0.0.1:${there}/again`);
    expect(prepared()).toBe(1);
    expect(realized).toEqual([there]);
  } finally {
    forwards.close();
  }
});

test("a port probe or a browser's preconnect realizes nothing", async () => {
  const there = await freePort();
  const { link, dialed } = fakeLink(new Map([[there, serve("x")]]));
  const forwards = new portForwards.Forwards(link),
    url = `http://localhost:${there}/`;
  try {
    forwards.reserve(url);
    await until(() => forwards.local(url) !== null);
    const socket = connect({ host: "127.0.0.1", port: there });
    await new Promise(resolve => socket.once("connect", resolve));
    socket.destroy();
    await Bun.sleep(20);
    expect(forwards.list).toEqual([]);
    expect(dialed).toEqual([]);
  } finally {
    forwards.close();
  }
});

test("opening an OAuth callback requires its exact port", async () => {
  const there = await freePort(),
    occupied = serve("local"),
    { link, dialed } = fakeLink(new Map([[there, serve("Claude Code")]])),
    auth = "https://claude.ai/oauth/authorize",
    callback = `http://127.0.0.1:${there}/callback`;
  const forwards = new portForwards.Forwards(link);
  try {
    expect(await forwards.open(auth, `http://localhost:${occupied}/callback`)).toBeNull();
    expect(forwards.list).toEqual([]);
    expect(await forwards.open(auth, callback)).toBeNull();
    expect(forwards.list.map(f => f.local)).toEqual([there]);
    expect(dialed).toEqual([]);
    expect(await (await fetch(callback + "?code=test", close)).text()).toBe("Claude Code /callback");
    expect(dialed).toEqual([`localhost:${there}`]);
  } finally {
    forwards.close();
  }
});

test("a busy callback port skips forwarding the sign-in page too", async () => {
  const occupied = serve("local"),
    signIn = await freePort(),
    callback = `http://localhost:${occupied}/callback`,
    url = `http://127.0.0.1:${signIn}/login?return_to=${encodeURIComponent(callback)}`;
  const { link, dialed } = fakeLink(new Map());
  const forwards = new portForwards.Forwards(link);
  try {
    expect(await forwards.open(url, callback)).toBeNull();
    expect(forwards.list).toEqual([]);
    expect(forwards.local(url)).toBeNull();
    expect(dialed).toEqual([]);
  } finally {
    forwards.close();
  }
});

test("a loopback sign-in page is forwarded after its exact callback", async () => {
  const signInPort = serve("sign-in"),
    callbackPort = await freePort(),
    { link } = fakeLink(
      new Map([
        [signInPort, signInPort],
        [callbackPort, serve("callback")],
      ]),
    ),
    callback = `http://127.0.0.1:${callbackPort}/complete`,
    path = `/login?return_to=${encodeURIComponent(callback)}`;
  const forwards = new portForwards.Forwards(link);
  try {
    const opened = await forwards.open(`http://127.0.0.1:${signInPort}${path}`, callback);
    expect(forwards.list.map(f => f.port)).toEqual([callbackPort, signInPort]);
    const [callbackForward, signInForward] = forwards.list;
    expect(callbackForward.local).toBe(callbackPort);
    expect(signInForward.local).not.toBe(signInPort);
    expect(opened).toBe(`http://127.0.0.1:${signInForward.local}${path}`);
    expect(await (await fetch(opened!, close)).text()).toBe("sign-in /login");
    expect(await (await fetch(callback, close)).text()).toBe("callback /complete");
  } finally {
    forwards.close();
  }
});

test("a callback forward with no traffic expires five minutes after sign-in was last opened", async () => {
  let now = 1000;
  const port = await freePort(),
    callback = `http://127.0.0.1:${port}/complete`,
    auth = "https://auth.example.com/sign-in",
    forwards = new portForwards.Forwards(fakeLink(new Map()).link, () => now);
  try {
    await forwards.open(auth, callback);
    const socket = connect({ host: "127.0.0.1", port });
    await new Promise<void>(resolve =>
      socket.once("connect", () => {
        socket.end();
        socket.once("close", () => resolve());
      }),
    );
    now += 4 * 60_000;
    forwards.expire();
    expect(forwards.list).toHaveLength(1);
    await forwards.open(auth, callback);
    now += 5 * 60_000 - 1;
    forwards.expire();
    expect(forwards.list.map(f => f.local)).toEqual([port]);
    now++;
    forwards.expire();
    expect(forwards.list).toEqual([]);
    await expect(fetch(callback, close)).rejects.toThrow();
  } finally {
    forwards.close();
  }
});

test("a used callback expires one minute after the last connection closes", async () => {
  let now = 1000,
    held = false;
  const finish = Promise.withResolvers<void>();
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      if (new URL(request.url).pathname === "/hold") {
        held = true;
        await finish.promise;
      }
      return new Response("ok");
    },
  });
  servers.push({ stop: () => server.stop(true) });
  const port = await freePort(),
    callback = `http://127.0.0.1:${port}`,
    auth = "https://auth.example.com/sign-in",
    forwards = new portForwards.Forwards(fakeLink(new Map([[port, server.port!]])).link, () => now);
  try {
    await forwards.open(auth, callback);
    const last = fetch(`${callback}/hold`, close);
    void last.catch(() => {});
    await until(() => held);
    expect(await (await fetch(`${callback}/complete`, close)).text()).toBe("ok");
    await until(() => forwards.list[0]?.open === 1);
    now += 60_000;
    forwards.expire();
    expect(forwards.list[0]?.open).toBe(1);

    finish.resolve();
    expect(await (await last).text()).toBe("ok");
    await until(() => forwards.list[0]?.open === 0);
    now += 60_000 - 1;
    forwards.expire();
    expect(forwards.list).toHaveLength(1);
    now++;
    forwards.expire();
    expect(forwards.list).toEqual([]);
    await expect(fetch(callback, close)).rejects.toThrow();
  } finally {
    finish.resolve();
    forwards.close();
  }
});

test("callback traffic in either direction resets the timeout, and an idle connection expires", async () => {
  let now = 1000;
  const port = await freePort();
  const input = new PassThrough(),
    output = new PassThrough();
  let request = "",
    response = "";
  input.on("data", chunk => (request += chunk.toString()));
  const forwards = new portForwards.Forwards(
    {
      prepare: async () => {},
      dial: () => ({
        input,
        output,
        done: new Promise(() => {}),
        close() {
          input.destroy();
          output.destroy();
        },
      }),
    },
    () => now,
  );
  try {
    await forwards.open("https://auth.example.com/sign-in", `http://127.0.0.1:${port}/complete`);
    const socket = connect({ host: "127.0.0.1", port });
    const closed = new Promise(resolve => socket.once("close", resolve));
    socket.on("data", chunk => (response += chunk.toString()));
    socket.write("first");
    await until(() => request === "first");
    now += 4 * 60_000;
    socket.write(" second");
    await until(() => request === "first second");
    now += 4 * 60_000;
    forwards.expire();
    expect(forwards.list).toHaveLength(1);
    output.write("reply");
    await until(() => response === "reply");
    now += 5 * 60_000 - 1;
    forwards.expire();
    expect(forwards.list).toHaveLength(1);
    now++;
    forwards.expire();
    expect(forwards.list).toEqual([]);
    await closed;
  } finally {
    forwards.close();
  }
});

test("a manual forward used for a callback stays open, including when saved after sign-in starts", async () => {
  let now = 1000;
  const first = await freePort(),
    second = await freePort(),
    auth = "https://auth.example.com/sign-in",
    callback = (port: number) => `http://localhost:${port}/complete`,
    forwards = new portForwards.Forwards(fakeLink(new Map()).link, () => now);
  try {
    await forwards.add(first);
    await forwards.open(auth, callback(first));
    await forwards.open(auth, callback(second));
    await forwards.add(second);
    now += 6 * 60_000;
    forwards.expire();
    expect(forwards.list.map(f => f.local)).toEqual([first, second]);
  } finally {
    forwards.close();
  }
});

test("a connection closed without a word is let go, and keeps no reservation", async () => {
  const there = await freePort();
  const { link, dialed } = fakeLink(new Map([[there, serve("x")]]));
  let now = 1_000;
  const forwards = new portForwards.Forwards(link, () => now),
    url = `http://localhost:${there}/`;
  try {
    forwards.reserve(url);
    await until(() => forwards.local(url) !== null);
    const socket = connect({ host: "127.0.0.1", port: there });
    await new Promise(resolve => socket.once("connect", resolve));
    const closed = new Promise(resolve => socket.once("close", resolve));
    socket.end();
    await Promise.race([closed, Bun.sleep(1000)]);
    expect(socket.closed).toBe(true);
    now += portForwards.reserved_ms;
    forwards.expire();
    expect(forwards.local(url)).toBeNull();
    expect(dialed).toEqual([]);
  } finally {
    forwards.close();
  }
});

test("a request that half-closes after it's sent still gets its reply", async () => {
  const there = await freePort();
  const { link } = fakeLink(new Map([[there, serve("x")]]));
  const forwards = new portForwards.Forwards(link),
    url = `http://localhost:${there}/`;
  try {
    forwards.reserve(url);
    await until(() => forwards.local(url) !== null);
    const socket = connect({ host: "127.0.0.1", port: there, allowHalfOpen: true });
    await new Promise(resolve => socket.once("connect", resolve));
    let reply = "";
    socket.on("data", chunk => (reply += chunk));
    const closed = new Promise(resolve => socket.once("close", resolve));
    socket.end("GET /a HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n");
    await Promise.race([closed, Bun.sleep(2000)]);
    expect(reply).toContain("x /a");
  } finally {
    forwards.close();
  }
});

test("a click realizes the link's forward and opens it here, on another port when its own is in use", async () => {
  // The machine's port is served on this computer too, so it's taken here.
  const served = serve("there");
  const { link } = fakeLink(new Map([[served, served]]));
  const forwards = new portForwards.Forwards(link);
  try {
    const opened = (await forwards.open(`http://localhost:${served}/`))!;
    const [forward] = forwards.list;
    expect(forward.local).not.toBe(served);
    // The next port up, when it's free.
    const next = createServer();
    const free = await new Promise<boolean>(resolve =>
      next.once("error", () => resolve(false)).listen({ host: "127.0.0.1", port: served + 1 }, () => resolve(true)),
    );
    if (free) next.close();
    expect(forward.local === served + 1).toBe(!free);
    expect(opened).toBe(`http://localhost:${forward.local}/`);
    expect(await (await fetch(`http://127.0.0.1:${forward.local}/`)).text()).toBe("there /");
    forwards.stop(forward);
    expect(forwards.list).toEqual([]);
    await expect(fetch(`http://127.0.0.1:${forward.local}/`)).rejects.toThrow();
    expect(await forwards.open("https://example.com/")).toBeNull();
    // Nor is a sign-in link's localhost callback: it opens as it is.
    const callback = encodeURIComponent(`http://localhost:${served}/cb`);
    expect(await forwards.open(`https://auth.example.com/?redirect_uri=${callback}`)).toBeNull();
  } finally {
    forwards.close();
  }
});

test("an unrealized reservation expires, and gives its port up to a forward that wants it", async () => {
  let now = 1000;
  const there = await freePort(),
    url = `http://localhost:${there}/`;
  const atlas = new portForwards.Forwards(fakeLink(new Map([[there, serve("atlas")]])).link, () => now),
    borealis = new portForwards.Forwards(fakeLink(new Map([[there, serve("borealis")]])).link, () => now);
  try {
    atlas.reserve(url);
    await until(() => atlas.local(url) !== null);
    // Resting on it again keeps it longer.
    now += portForwards.reserved_ms - 1;
    atlas.reserve(url);
    await Bun.sleep(5);
    now += portForwards.reserved_ms - 1;
    atlas.expire();
    expect(atlas.local(url)).toBe(url);
    now += 2;
    atlas.expire();
    expect(atlas.local(url)).toBeNull();
    await expect(fetch(`http://127.0.0.1:${there}/`)).rejects.toThrow();
    // Another machine's link takes an unrealized reservation's port.
    atlas.reserve(url);
    await until(() => atlas.local(url) === url);
    borealis.reserve(url);
    await until(() => borealis.local(url) === url);
    expect(atlas.local(url)).toBeNull();
    // Realized, it's kept: the other machine's link gets another port.
    await borealis.open(url);
    atlas.reserve(url);
    await until(() => atlas.local(url) !== null);
    expect(atlas.local(url)).not.toBe(url);
    expect(await (await fetch(`http://127.0.0.1:${there}/`)).text()).toBe("borealis /");
    now += portForwards.reserved_ms * 2;
    borealis.expire();
    expect(borealis.list.length).toBe(1);
  } finally {
    atlas.close();
    borealis.close();
  }
});

test("a port nothing listens on there says so, until one answers", async () => {
  const there = await freePort(),
    refuse = new Set([there]);
  const { link } = fakeLink(new Map([[there, serve("late")]]), refuse);
  const forwards = new portForwards.Forwards(link);
  try {
    const url = (await forwards.open(`http://localhost:${there}`))!;
    const [forward] = forwards.list;
    await fetch(url.replace("localhost", "127.0.0.1")).catch(() => {});
    await until(() => forward.failure !== null);
    expect(forward.failure).toBe("refused");
    refuse.clear();
    expect(await (await fetch(url.replace("localhost", "127.0.0.1"))).text()).toBe("late /");
    expect(forward.failure).toBeNull();
  } finally {
    forwards.close();
  }
});

test("a machine that can't be reached fails the request, and is tried again for the next", async () => {
  let attempts = 0;
  const there = await freePort();
  const forwards = new portForwards.Forwards({
    prepare: () => (attempts++ ? Promise.resolve() : Promise.reject(Error("MachineUnreachable"))),
    dial: fakeLink(new Map([[there, serve("back")]])).link.dial,
  });
  try {
    const url = (await forwards.open(`http://localhost:${there}/`))!;
    await expect(fetch(url.replace("localhost", "127.0.0.1"))).rejects.toThrow();
    expect(forwards.list[0].failure).toBe("unreachable");
    expect(await (await fetch(url.replace("localhost", "127.0.0.1"))).text()).toBe("back /");
    expect(attempts).toBe(2);
  } finally {
    forwards.close();
  }
});

test("a reservation lasts while the pointer rests on its link, and a minute after it leaves", async () => {
  let now = 1000;
  const there = await freePort(),
    url = `http://localhost:${there}/`;
  const forwards = new portForwards.Forwards(fakeLink(new Map()).link, () => now);
  try {
    forwards.hover(url);
    await until(() => forwards.local(url) !== null);
    now += portForwards.hover_ms - 1;
    // Checked again where the pointer rests, it isn't a move.
    forwards.hover(url, false);
    forwards.expire();
    expect(forwards.local(url)).toBe(url);
    forwards.hover(url);
    forwards.hover(null);
    now += portForwards.reserved_ms - 1;
    forwards.expire();
    expect(forwards.local(url)).toBe(url);
    now += 1;
    forwards.expire();
    expect(forwards.local(url)).toBeNull();
    // A pointer that left the window from the link stops holding it after a while.
    forwards.hover(url);
    await until(() => forwards.local(url) !== null);
    now += portForwards.hover_ms;
    forwards.hover(url, false);
    forwards.expire();
    expect(forwards.local(url)).toBeNull();
    // Checked again at rest it stays gone; moving within the link brings it back.
    forwards.hover(url, false);
    await Bun.sleep(20);
    expect(forwards.local(url)).toBeNull();
    forwards.hover(url);
    await until(() => forwards.local(url) === url);
  } finally {
    forwards.close();
  }
});

test("the way to the machine is readied again for connections after a while", async () => {
  let now = 1000,
    prepared = 0;
  const there = await freePort(),
    { link } = fakeLink(new Map([[there, serve("x")]]));
  const forwards = new portForwards.Forwards(
    {
      prepare: async () => {
        prepared++;
      },
      dial: link.dial,
    },
    () => now,
  );
  try {
    const url = (await forwards.open(`http://localhost:${there}/`))!;
    const local = url.replace("localhost", "127.0.0.1");
    await Promise.all([fetch(local, close), fetch(local, close), fetch(local, close)]);
    expect(prepared).toBe(1);
    now += 120_000;
    await fetch(local, close);
    expect(prepared).toBe(2);
  } finally {
    forwards.close();
  }
});

test("a pointer at rest gets its link reserved again after another machine's forward took the port", async () => {
  const there = await freePort(),
    url = `http://localhost:${there}/`;
  const atlas = new portForwards.Forwards(fakeLink(new Map()).link),
    borealis = new portForwards.Forwards(fakeLink(new Map()).link);
  try {
    atlas.hover(url);
    await until(() => atlas.local(url) === url);
    await borealis.open(url);
    expect(atlas.local(url)).toBeNull();
    atlas.hover(url, false);
    await until(() => atlas.local(url) !== null);
    expect(atlas.local(url)).not.toBe(url);
  } finally {
    atlas.close();
    borealis.close();
  }
});

test("a forward keeps the link it was made for, whatever the browser asks it for", async () => {
  const there = await freePort(),
    home = `http://localhost:${there}/`,
    admin = `http://localhost:${there}/admin?x=1`;
  const forwards = new portForwards.Forwards(fakeLink(new Map([[there, serve("app")]])).link);
  try {
    forwards.hover(home);
    await until(() => forwards.local(home) !== null);
    forwards.hover(admin);
    expect(await (await fetch(`http://127.0.0.1:${there}/admin?x=1`, close)).text()).toBe("app /admin");
    expect(forwards.list[0].url).toBe(home);
    // A click in Corgi is seen.
    await forwards.open(admin);
    expect(forwards.list[0].url).toBe(admin);
  } finally {
    forwards.close();
  }
});

test("closing gives up on a way to the machine still being readied", async () => {
  const there = await freePort();
  let signal: AbortSignal | null = null;
  const forwards = new portForwards.Forwards({
    prepare: given =>
      new Promise((_, reject) => {
        signal = given;
        given.addEventListener("abort", () => reject(Error("ForwardsClosed")));
      }),
    dial: () => {
      throw Error("unreachable");
    },
  });
  const url = (await forwards.open(`http://localhost:${there}/`))!;
  const request = fetch(url.replace("localhost", "127.0.0.1"), close).catch(error => error);
  await until(() => signal !== null);
  forwards.close();
  expect(signal!.aborted).toBe(true);
  expect(await request).toBeInstanceOf(Error);
});

test("manual port forwarding binds the same local port by default, or falls back and honors custom ports", async () => {
  const there = await freePort(),
    custom = await freePort(),
    served = serve("manual");
  const { link } = fakeLink(new Map([[there, served]]));
  const forwards = new portForwards.Forwards(link);
  const realized: number[] = [];
  forwards.onRealized = f => realized.push(f.port);
  try {
    expect(portForwards.validPort(0)).toBe(false);
    expect(portForwards.validPort(1)).toBe(true);
    expect(portForwards.validPort(65535)).toBe(true);
    expect(portForwards.validPort(65536)).toBe(false);
    expect(portForwards.validPort(1.5)).toBe(false);

    // Free locally: suggests the same port and binds it on add.
    expect(await forwards.suggest(there)).toEqual({
      port: there,
      local: there,
      state: "same",
      exists: false,
      existing_local: null,
    });
    const added = await forwards.add(there);
    expect(added.existed).toBe(false);
    expect(added.moved_from).toBeNull();
    expect(added.forward.port).toBe(there);
    expect(added.forward.local).toBe(there);
    expect(added.forward.realized).toBe(true);
    expect(realized).toEqual([there]);
    expect(await (await fetch(`http://127.0.0.1:${there}/hi`, close)).text()).toBe("manual /hi");

    // Adding the same remote port again without a custom local port reuses the existing forward.
    expect(await forwards.suggest(there)).toEqual({
      port: there,
      local: there,
      state: "existing",
      exists: true,
      existing_local: there,
    });
    const again = await forwards.add(there);
    expect(again.existed).toBe(true);
    expect(again.forward).toBe(added.forward);

    // Moving an existing forward to a free custom local port rebinds cleanly and frees the old port.
    expect(await forwards.suggest(there, custom)).toEqual({
      port: there,
      local: custom,
      state: "same",
      exists: true,
      existing_local: there,
    });
    const moved = await forwards.add(there, { local: custom });
    expect(moved.existed).toBe(false);
    expect(moved.moved_from).toBe(there);
    expect(moved.forward.local).toBe(custom);
    expect(moved.forward.url).toBe(`http://localhost:${custom}/`);
    expect(await (await fetch(`http://127.0.0.1:${custom}/moved`, close)).text()).toBe("manual /moved");
    await expect(fetch(`http://127.0.0.1:${there}/`, close)).rejects.toThrow();

    // Moving to a busy explicit local port fails without disturbing the existing forward.
    const busy = serve("busy");
    expect(await forwards.suggest(there, busy)).toEqual({
      port: there,
      local: null,
      state: "conflict",
      exists: true,
      existing_local: custom,
    });
    await expect(forwards.add(there, { local: busy })).rejects.toThrow("PortUnavailable");
    expect(await (await fetch(`http://127.0.0.1:${custom}/still-alive`, close)).text()).toBe("manual /still-alive");

    // Invalid ports are rejected cleanly.
    await expect(forwards.add(0)).rejects.toThrow("InvalidPort");
    await expect(forwards.add(70000)).rejects.toThrow("InvalidPort");
    await expect(forwards.add(there, { local: 0 })).rejects.toThrow("InvalidPort");
  } finally {
    forwards.close();
  }
});

test("suggest predicts fallback when the default local port is taken and honors preferred on add", async () => {
  const taken = serve("local-docs"),
    remoteServed = serve("remote-docs");
  const { link } = fakeLink(new Map([[taken, remoteServed]]));
  const forwards = new portForwards.Forwards(link);
  try {
    const suggestion = await forwards.suggest(taken);
    expect(suggestion.state).toBe("busy");
    expect(suggestion.local).not.toBeNull();
    expect(suggestion.local).not.toBe(taken);
    const added = await forwards.add(taken, { preferred: suggestion.local });
    expect(added.forward.local).toBe(suggestion.local!);
    expect(await (await fetch(`http://127.0.0.1:${added.forward.local}/doc`, close)).text()).toBe("remote-docs /doc");
  } finally {
    forwards.close();
  }
});

test("suggest treats an unrealized hover reservation as free, and manual add replaces it cleanly", async () => {
  const there = await freePort(),
    custom = await freePort(),
    served = serve("app");
  const { link } = fakeLink(new Map([[there, served]]));
  const forwards = new portForwards.Forwards(link);
  try {
    const url = `http://localhost:${there}/preview`;
    forwards.reserve(url);
    await until(() => forwards.local(url) === url);
    expect(forwards.list).toEqual([]);
    // Unrealized reservation does not appear busy to manual forwarding.
    expect(await forwards.suggest(there)).toEqual({
      port: there,
      local: there,
      state: "same",
      exists: false,
      existing_local: null,
    });
    // Adding with an explicit different local port replaces the reservation and frees its old port.
    const added = await forwards.add(there, { local: custom });
    expect(added.forward.local).toBe(custom);
    expect(forwards.list.length).toBe(1);
    expect(await (await fetch(`http://127.0.0.1:${custom}/ok`, close)).text()).toBe("app /ok");
    await expect(fetch(`http://127.0.0.1:${there}/`, close)).rejects.toThrow();
  } finally {
    forwards.close();
  }
});

test("manual add with silent omits onRealized while still realizing and notifying onChange", async () => {
  const there = await freePort(),
    served = serve("silent");
  const { link } = fakeLink(new Map([[there, served]]));
  const forwards = new portForwards.Forwards(link);
  let realized = 0,
    changes = 0;
  forwards.onRealized = () => realized++;
  forwards.onChange = () => changes++;
  try {
    const added = await forwards.add(there, { silent: true });
    expect(added.forward.realized).toBe(true);
    expect(forwards.list.length).toBe(1);
    expect(realized).toBe(0);
    expect(changes).toBeGreaterThan(0);
  } finally {
    forwards.close();
  }
});

test("concurrent manual adds and moves serialize cleanly, and setScheme updates only synthesized URLs", async () => {
  const there = await freePort(),
    customA = await freePort(),
    customB = await freePort(),
    clickedPort = await freePort(),
    served = serve("race");
  const { link } = fakeLink(
    new Map([
      [there, served],
      [clickedPort, served],
    ]),
  );
  const forwards = new portForwards.Forwards(link);
  try {
    // Concurrent adds for the same remote port produce one forward, not duplicates.
    const [a, b] = await Promise.all([forwards.add(there), forwards.add(there)]);
    expect(forwards.list.length).toBe(1);
    expect(a.forward).toBe(b.forward);
    expect(a.existed !== b.existed).toBe(true);

    // Concurrent moves serialize without leaking listeners or corrupting local port.
    await Promise.all([forwards.add(there, { local: customA }), forwards.add(there, { local: customB })]);
    expect(forwards.list.length).toBe(1);
    expect([customA, customB]).toContain(forwards.list[0].local);

    // setScheme upgrades a synthesized manual URL (e.g. restored HTTPS server on non-443)
    // without touching a URL explicitly opened via link click.
    expect(forwards.list[0].url).toBe(`http://localhost:${forwards.list[0].local}/`);
    forwards.setScheme(forwards.list[0], "https");
    expect(forwards.list[0].url).toBe(`https://localhost:${forwards.list[0].local}/`);

    const opened = await forwards.open(`http://localhost:${clickedPort}/app?tab=1`);
    expect(opened).not.toBeNull();
    const clicked = forwards.list.find(f => f.port === clickedPort)!;
    forwards.setScheme(clicked, "https");
    expect(clicked.url).toBe(opened!);
  } finally {
    forwards.close();
  }
});

test("editing a forward updates remote and/or local ports in place, rejects conflicts, and preserves listeners on failure", async () => {
  const remoteA = await freePort(),
    remoteB = await freePort(),
    remoteC = await freePort(),
    localCustom = await freePort(),
    servedA = serve("svc-a"),
    servedB = serve("svc-b"),
    servedC = serve("svc-c");
  const { link } = fakeLink(
    new Map([
      [remoteA, servedA],
      [remoteB, servedB],
      [remoteC, servedC],
    ]),
  );
  const forwards = new portForwards.Forwards(link);
  try {
    const first = (await forwards.add(remoteA)).forward;
    const second = (await forwards.add(remoteC)).forward;
    expect(first.local).toBe(remoteA);
    expect(second.local).toBe(remoteC);

    // Suggest while editing treats the edited forward's own local port as free,
    // and flags another existing forward's remote port as a conflict.
    expect(await forwards.suggest(remoteA, remoteA, first)).toEqual({
      port: remoteA,
      local: remoteA,
      state: "same",
      exists: false,
      existing_local: null,
    });
    expect(await forwards.suggest(remoteB, remoteA, first)).toEqual({
      port: remoteB,
      local: remoteA,
      state: "same",
      exists: false,
      existing_local: null,
    });
    expect(await forwards.suggest(remoteC, null, first)).toEqual({
      port: remoteC,
      local: null,
      state: "conflict",
      exists: true,
      existing_local: remoteC,
    });

    // Editing only the remote port while keeping the same local port reuses the listener cleanly.
    const retargeted = await forwards.edit(first, remoteB, { local: remoteA });
    expect(retargeted.forward).toBe(first);
    expect(retargeted.existed).toBe(false);
    expect(retargeted.moved_from).toBeNull();
    expect(first.port).toBe(remoteB);
    expect(first.local).toBe(remoteA);
    expect(await (await fetch(`http://127.0.0.1:${remoteA}/check`, close)).text()).toBe("svc-b /check");

    // Editing to a new custom local port rebinds cleanly and frees the old port.
    const moved = await forwards.edit(first, remoteB, { local: localCustom });
    expect(moved.forward).toBe(first);
    expect(moved.moved_from).toBe(remoteA);
    expect(first.local).toBe(localCustom);
    expect(await (await fetch(`http://127.0.0.1:${localCustom}/moved`, close)).text()).toBe("svc-b /moved");
    await expect(fetch(`http://127.0.0.1:${remoteA}/`, close)).rejects.toThrow();

    // Reverting to auto (local: null) binds the remote port itself when free.
    const auto = await forwards.edit(first, remoteB, { local: null });
    expect(auto.moved_from).toBe(localCustom);
    expect(first.local).toBe(remoteB);
    expect(await (await fetch(`http://127.0.0.1:${remoteB}/auto`, close)).text()).toBe("svc-b /auto");

    // Colliding with another existing forward fails with PortAlreadyForwarded without changing either.
    await expect(forwards.edit(first, remoteC, { local: localCustom })).rejects.toThrow("PortAlreadyForwarded");
    expect(first.port).toBe(remoteB);
    expect(first.local).toBe(remoteB);
    expect(second.port).toBe(remoteC);
    expect(second.local).toBe(remoteC);

    // Binding an unavailable local port fails with PortUnavailable without dropping the existing forward.
    const busy = serve("busy-local");
    await expect(forwards.edit(first, remoteA, { local: busy })).rejects.toThrow("PortUnavailable");
    expect(first.port).toBe(remoteB);
    expect(first.local).toBe(remoteB);
    expect(await (await fetch(`http://127.0.0.1:${remoteB}/still-up`, close)).text()).toBe("svc-b /still-up");
  } finally {
    forwards.close();
  }
});

test("retargeting a forward ignores late failures from pre-edit channels", async () => {
  const remoteOld = await freePort(),
    remoteNew = await freePort(),
    servedNew = serve("new-svc");
  const { link: base } = fakeLink(new Map([[remoteNew, servedNew]]));
  let resolveOldDone!: (failure: portForwards.Failure | null) => void;
  let dialedOld = false;
  const forwards = new portForwards.Forwards({
    prepare: base.prepare,
    dial(host, port) {
      if (port === remoteOld) {
        dialedOld = true;
        const done = new Promise<portForwards.Failure | null>(resolve => {
          resolveOldDone = resolve;
        });
        const input = new PassThrough(),
          output = new PassThrough();
        return {
          input,
          output,
          done,
          close() {
            input.destroy();
            output.destroy();
          },
        };
      }
      return base.dial(host, port);
    },
  });
  try {
    const fwd = (await forwards.add(remoteOld)).forward;
    const inflight = fetch(`http://127.0.0.1:${remoteOld}/old`, close).catch(() => {});
    await until(() => dialedOld);
    await forwards.edit(fwd, remoteNew, { local: remoteOld });
    expect(fwd.port).toBe(remoteNew);
    expect(fwd.failure).toBeNull();
    // Old channel settling with an error after retarget must not taint the retargeted forward.
    resolveOldDone("refused");
    await inflight;
    await Bun.sleep(10);
    expect(fwd.failure).toBeNull();
    expect(await (await fetch(`http://127.0.0.1:${remoteOld}/fresh`, close)).text()).toBe("new-svc /fresh");
  } finally {
    forwards.close();
  }
});
