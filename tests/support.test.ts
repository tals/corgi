import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { join } from "node:path";
import { Lines, Pty, TestCase, deadline, registerCase, run, slotLimit, tempDir } from "./support";
import { TcpFault } from "./tcp_fault";

test("line reader keeps fragmented, coalesced and queued replies in order", async () => {
  const lines = new Lines();
  const first = lines.next();
  lines.feed('{"n":');
  lines.feed('1}\n{"n":2}\n{"n":');
  expect(await first).toBe('{"n":1}');
  expect(await lines.next()).toBe('{"n":2}');
  const third = lines.next();
  lines.feed("3}\n");
  lines.end();
  expect(await third).toBe('{"n":3}');
  await expect(lines.next()).rejects.toThrow("Stream ended");
});
test("a timed out line read does not consume the next reply", async () => {
  const lines = new Lines();
  await expect(lines.next(10)).rejects.toThrow("Timed out");
  lines.feed("reply\n");
  expect(await lines.next()).toBe("reply");
});
test("process output drains both pipes while passing input and preserving exit code", async () => {
  const result = await run(
    [
      process.execPath,
      "-e",
      "const input=await Bun.stdin.text();process.stdout.write(input+'x'.repeat(262144));process.stderr.write('y'.repeat(262144));process.exitCode=7",
    ],
    { input: "sentinel", check: false },
  );
  expect(result.code).toBe(7);
  expect(result.stdout).toBe("sentinel" + "x".repeat(262144));
  expect(result.stderr).toBe("y".repeat(262144));
});
test("process deadline terminates and reaps a hanging child", async () => {
  const start = performance.now();
  await expect(run([process.execPath, "-e", "await Bun.sleep(60000)"], { timeout: 50 })).rejects.toThrow("timed out");
  expect(performance.now() - start).toBeLessThan(3000);
});
test("assertion adapter catches empty collections and missing await", () => {
  const assertions = new TestCase();
  expect(() => assertions.assertTrue([])).toThrow();
  expect(() => assertions.assertTrue({})).toThrow();
  expect(() => assertions.assertFalse([1])).toThrow();
  expect(() => assertions.assertTrue(Promise.resolve(false))).toThrow("await");
  assertions.assertFalse([]);
  assertions.assertIn({ id: 1 }, [{ id: 1 }]);
});
let overlapping = 0,
  mostOverlapping = 0;
class Overlap extends TestCase {}
for (let i = 0; i < 8; i++)
  Object.assign(Overlap.prototype, {
    async [`test_${i}`]() {
      mostOverlapping = Math.max(mostOverlapping, ++overlapping);
      // Real time: keep the slot so the other cases have to overlap this one.
      await Bun.sleep(50);
      overlapping--;
    },
  });
registerCase("overlap", Overlap, { concurrent: true });
let capped = 0,
  mostCapped = 0;
class CappedOverlap extends TestCase {}
for (let i = 0; i < 4; i++)
  Object.assign(CappedOverlap.prototype, {
    async [`test_${i}`]() {
      mostCapped = Math.max(mostCapped, ++capped);
      for (let j = 0; j < 10; j++) await Promise.resolve();
      capped--;
    },
  });
registerCase("capped overlap", CappedOverlap, { concurrent: true, maxConcurrency: 1 });
test("concurrent cases respect the slot limit and default to two without the runner", () => {
  expect(slotLimit({})).toBe(2);
  expect(mostOverlapping).toBe(Math.min(8, slotLimit()));
  expect(mostCapped).toBe(1);
});
test("PTY settings capture control characters beyond Bun flag words", async () => {
  const pty = new Pty();
  try {
    const before = await pty.settings();
    const flags = () => [
      pty.terminal.inputFlags,
      pty.terminal.outputFlags,
      pty.terminal.controlFlags,
      pty.terminal.localFlags,
    ];
    const beforeFlags = flags();
    expect(await deadline(pty.start(["/bin/stty", "erase", "^A"]).exited, 3000)).toBe(0);
    expect(await pty.settings()).not.toBe(before);
    expect(flags()).toEqual(beforeFlags);
    expect(await deadline(pty.start(["/bin/stty", before]).exited, 3000)).toBe(0);
    expect(await pty.settings()).toBe(before);
  } finally {
    await pty.close();
  }
});

for (const reply of ["", "\x1b]10;rgb:11/22/33\x1b\\", "\x1b]10;a\x1b\\\x1b]11;b\x1b\\\x1b]4;2;c\x1b\\"]) {
  test(`color probe records ${reply ? (reply.includes("]4;") ? "complete" : "partial") : "missing"} replies within its deadline`, async () => {
    const temp = tempDir("corgi-color-probe-");
    const result = join(temp.name, "colors.json");
    const pty = await Pty.spawn([process.execPath, join(import.meta.dir, "fixtures/color_probe.ts"), result]);
    try {
      await pty.waitFor("\x1b]4;2;?\x1b\\", 3000);
      if (reply) {
        pty.write(reply.slice(0, 5));
        pty.write(reply.slice(5));
      }
      await pty.waitFor(" COMPOSER ", 5000);
      expect(JSON.parse(readFileSync(result, "utf8"))).toBe(reply);
    } finally {
      await pty.close();
      temp.cleanup();
    }
  }, 10_000);
}
test("TcpFault preserves strict byte order under rate limiting and latency", async () => {
  const payload = Buffer.alloc(64 * 1024);
  for (let i = 0; i < payload.length; i += 4) payload.writeUInt32BE(i, i);
  const received: Buffer[] = [];
  let got = 0;
  const done = Promise.withResolvers<Buffer>();
  const upstream = createServer(socket => {
    socket.on("data", chunk => {
      received.push(chunk);
      got += chunk.length;
      if (got >= payload.length) done.resolve(Buffer.concat(received));
    });
  });
  await new Promise<void>(resolve => upstream.listen(0, "127.0.0.1", resolve));
  const address = upstream.address();
  if (!address || typeof address === "string") throw Error("NoUpstreamAddress");
  const fault = new TcpFault(address.port);
  fault.bytes_per_second = 512 * 1024;
  fault.latency_ms = 5;
  await fault.start();
  const client = createConnection({ host: "127.0.0.1", port: fault.port });
  try {
    await new Promise<void>((resolve, reject) => client.once("connect", resolve).once("error", reject));
    for (let offset = 0; offset < payload.length; offset += 257) client.write(payload.subarray(offset, offset + 257));
    expect((await deadline(done.promise, 5000)).equals(payload)).toBe(true);
  } finally {
    client.destroy();
    await fault.close();
    await new Promise<void>(resolve => upstream.close(() => resolve()));
  }
});
