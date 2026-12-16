import * as machine_path from "./machine_path";
import { test, expect } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import * as ssh from "./ssh";
import * as machines from "./machines";
import * as protocol from "./protocol";

test("machine catalogs stay private and reject ambiguous names and damaged data", async () => {
  const dir = mkdtempSync("/tmp/corgi-machines-");
  const file = dir + "/state/machines.json";
  const p: machines.Profile = {
    name: "work",
    target: "user@work",
    executable: "/opt/corgi",
    socket: "/tmp/corgi-1/control.sock",
    home: "/home/user",
  };
  try {
    expect(machines.read(file)).toEqual([]);
    await machines.edit(() => [p], file);
    expect(machines.read(file)).toEqual([p]);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(dir + "/state").mode & 0o777).toBe(0o700);
    await Promise.all([
      machines.edit(profiles => [...profiles, { ...p, name: "two" }], file),
      machines.edit(profiles => [...profiles, { ...p, name: "three" }], file),
    ]);
    expect(
      machines
        .read(file)
        .map(p => p.name)
        .sort(),
    ).toEqual(["three", "two", "work"]);
    for (const value of ["local", "", "../work", "work\n", "a b"]) expect(() => machines.name(value)).toThrow();
    for (const value of ["-oProxyCommand=touch /tmp/bad", "", "host\ncmd", "host name"])
      expect(() => machines.target(value)).toThrow();
    writeFileSync(file, '{"version":2,"machines":[]}');
    expect(() => machines.read(file)).toThrow("InvalidMachineCatalog");
    writeFileSync(file, JSON.stringify({ version: 1, machines: [p, p] }));
    expect(() => machines.read(file)).toThrow("InvalidMachineCatalog");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("removing a machine forgets it alone, and says whether it was saved", async () => {
  const dir = mkdtempSync("/tmp/corgi-machines-");
  const file = dir + "/machines.json";
  const p: machines.Profile = { name: "work", target: "work", executable: "/corgi", socket: "/s", home: "/home" };
  try {
    await machines.edit(() => [p, { ...p, name: "two" }], file);
    expect(await machines.remove("work", null, file)).toBe(true);
    expect(machines.read(file).map(p => p.name)).toEqual(["two"]);
    expect(await machines.remove("work", null, file)).toBe(false);
    expect(machines.read(file).map(p => p.name)).toEqual(["two"]);
    // A viewer removing the machine it connected to leaves one saved since under its name.
    const replaced = { ...p, target: "tal@other", executable: "/new/corgi" };
    await machines.edit(profiles => [...profiles, replaced], file);
    expect(await machines.remove("work", p, file)).toBe(false);
    expect(machines.read(file).map(p => p.target)).toEqual(["work", "tal@other"]);
    expect(await machines.remove("work", { ...replaced, executable: "/upgraded/corgi" }, file)).toBe(true);
    expect(machines.read(file).map(p => p.name)).toEqual(["two"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a machine updates once at a time from this computer", async () => {
  const dir = mkdtempSync("/tmp/corgi-machines-");
  const saved = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = dir;
  const p: machines.Profile = {
    name: "work",
    target: "work",
    executable: "/opt/corgi",
    socket: "/tmp/corgi-1/control.sock",
    home: "/home/user",
  };
  try {
    const release = await machines.updating(p);
    let waited = false;
    const next = machines.updating(p).then(unlock => {
      waited = true;
      return unlock;
    });
    (await machines.updating({ ...p, name: "other" }))();
    const cancel = new AbortController();
    const cancelled = machines.updating(p, cancel.signal);
    cancel.abort(Error("Cancelled"));
    await expect(cancelled).rejects.toThrow("Cancelled");
    expect(waited).toBe(false);
    release();
    (await next)();
    expect(waited).toBe(true);
  } finally {
    if (saved === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = saved;
    rmSync(dir, { recursive: true, force: true });
  }
});
test("remote commands keep shell metacharacters literal and remove inherited pane targeting", async () => {
  const value = "' ; $(printf INJECTED) `printf WRONG` $HOME \" \\ /tmp/a b\nnext";
  const child = Bun.spawn(["/bin/sh", "-c", ssh.command("/usr/bin/printf", ["%s", value])], {
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(await new Response(child.stdout).text()).toBe(value);
  expect(await child.exited).toBe(0);
  const env = Bun.spawn(["/bin/sh", "-c", ssh.command("/usr/bin/env", [])], {
    env: { ...process.env, CORGI_PANE: "1", CORGI_MACHINE: "other" },
    stdout: "pipe",
  });
  const output = await new Response(env.stdout).text();
  expect(output).not.toContain("CORGI_PANE=");
  expect(output).not.toContain("CORGI_MACHINE=");
  expect(await env.exited).toBe(0);
});

test("a bridge an update or a reboot took away, someone else's, or one finding no daemon, is asked of the Corgi there", async () => {
  const dir = mkdtempSync("/tmp/corgi-bridge-");
  try {
    const bridge = dir + "/native/hash/bin/corgi-remote-bridge",
      corgi = dir + "/corgi";
    mkdirSync(dirname(bridge), { recursive: true });
    writeFileSync(bridge, '#!/bin/sh\necho "bridge $*"\n', { mode: 0o700 });
    writeFileSync(corgi, '#!/bin/sh\necho "corgi $*"\n', { mode: 0o700 });
    let start = true;
    const run = async (saved: string) => {
      const child = Bun.spawn(["/bin/sh", "-c", ssh.bridge(corgi, saved, "/run/corgi.sock", start)], {
        stdout: "pipe",
      });
      return (await new Response(child.stdout).text()).trim();
    };
    expect(await run(bridge)).toBe("bridge /run/corgi.sock");
    expect(await run(dir + "/gone")).toBe("corgi __remote-bridge /run/corgi.sock");
    // No daemon listening: the Corgi there starts it.
    const idle = dir + "/native/hash/bin/idle";
    writeFileSync(idle, "#!/bin/sh\nexit 3\n", { mode: 0o700 });
    expect(await run(idle)).toBe("corgi __remote-bridge /run/corgi.sock");
    // Another user's folder in /tmp, as one made after a reboot cleared it.
    expect(await run("/usr/bin/env")).toBe("corgi __remote-bridge /run/corgi.sock");
    symlinkSync(dir + "/native", dir + "/link");
    expect(await run(dir + "/link/hash/bin/corgi-remote-bridge")).toBe("corgi __remote-bridge /run/corgi.sock");
    // Asked not to start one, as after a deliberate shutdown: nothing listening stays so.
    start = false;
    expect(await run(idle)).toBe("");
    expect(await run(bridge)).toBe("bridge /run/corgi.sock");
    expect(await run(dir + "/gone")).toBe("corgi __remote-bridge --running /run/corgi.sock");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("remote discovery refuses a mismatched viewer and missing incarnation", () => {
  const info = {
    remote_protocol: 1,
    protocol: protocol.version,
    viewer_protocol: protocol.viewer_version,
    executable: "/bin/corgi",
    home: "/home/t",
    socket: "/tmp/corgi/s",
  };
  expect(machines.info(info)).toEqual(info);
  expect(() => machines.info({ ...info, viewer_protocol: 99 })).toThrow("IncompatibleRemoteCorgi");
  expect(() => machines.info({ ...info, socket: "../s" })).toThrow();
  expect(() => machines.info({ ...info, socket: "/tmp/a:b" })).toThrow();
  expect(() =>
    machine_path.compatible({
      type: "hello",
      protocol: 1,
      capabilities: [],
      server_pid: 1,
      build_id: "",
      executable: "",
      release_version: "",
      update_abi: "",
    }),
  ).toThrow("IncompatibleRemoteCorgi");
});

test("manual port forwards persist on each machine profile and validate strictly", async () => {
  const dir = mkdtempSync("/tmp/corgi-machines-");
  const file = dir + "/machines.json";
  const work: machines.Profile = {
    name: "work",
    target: "t@work",
    executable: "/opt/corgi",
    socket: "/tmp/corgi/control.sock",
    home: "/home/t",
  };
  const other: machines.Profile = { ...work, name: "other", target: "t@other" };
  try {
    await machines.edit(() => [work, other], file);
    expect(JSON.parse(readFileSync(file, "utf8")).machines[0]).not.toHaveProperty("forwards");

    // Save an auto forward and a pinned forward.
    expect(await machines.saveForward("work", { port: 3000 }, work, false, file)).toBe(true);
    expect(await machines.saveForward("work", { port: 5432, local: 15432 }, work, false, file)).toBe(true);
    expect(machines.read(file)[0].forwards).toEqual([{ port: 3000 }, { port: 5432, local: 15432 }]);
    expect(JSON.parse(readFileSync(file, "utf8")).machines[0].forwards).toEqual([
      { port: 3000 },
      { port: 5432, local: 15432 },
    ]);

    // keepExisting preserves an existing pinned port, while still adding a new auto port.
    expect(await machines.saveForward("work", { port: 5432 }, work, true, file)).toBe(true);
    expect(machines.read(file)[0].forwards).toEqual([{ port: 3000 }, { port: 5432, local: 15432 }]);
    expect(await machines.saveForward("work", { port: 4321 }, work, true, file)).toBe(true);
    expect(machines.read(file)[0].forwards).toEqual([{ port: 3000 }, { port: 5432, local: 15432 }, { port: 4321 }]);

    // Replacing a port updates it in place (including after an executable upgrade).
    const upgraded = { ...work, executable: "/opt/corgi-new" };
    expect(await machines.saveForward("work", { port: 5432, local: 25432 }, upgraded, false, file)).toBe(true);
    expect(machines.read(file)[0].forwards).toEqual([{ port: 3000 }, { port: 5432, local: 25432 }, { port: 4321 }]);

    // replaceForward swaps an edited remote port in place, preserves order, and deduplicates.
    expect(await machines.replaceForward("work", 5432, { port: 6432, local: 16432 }, upgraded, file)).toBe(true);
    expect(machines.read(file)[0].forwards).toEqual([{ port: 3000 }, { port: 6432, local: 16432 }, { port: 4321 }]);
    expect(await machines.replaceForward("work", 9999, { port: 7000 }, work, file)).toBe(true);
    expect(machines.read(file)[0].forwards).toEqual([
      { port: 3000 },
      { port: 6432, local: 16432 },
      { port: 4321 },
      { port: 7000 },
    ]);
    expect(await machines.replaceForward("work", 7000, { port: 3000, local: 13000 }, work, file)).toBe(true);
    expect(machines.read(file)[0].forwards).toEqual([
      { port: 6432, local: 16432 },
      { port: 4321 },
      { port: 3000, local: 13000 },
    ]);
    expect(await machines.replaceForward("work", 6432, { port: 5432, local: 25432 }, work, file)).toBe(true);
    expect(await machines.replaceForward("work", 3000, { port: 3000 }, work, file)).toBe(true);
    expect(machines.read(file)[0].forwards).toEqual([{ port: 5432, local: 25432 }, { port: 4321 }, { port: 3000 }]);

    // A replaced profile pointing at another host refuses stale forward mutations.
    const wrongHost = { ...work, target: "t@different" };
    expect(await machines.saveForward("work", { port: 9000 }, wrongHost, false, file)).toBe(false);
    expect(await machines.replaceForward("work", 3000, { port: 9000 }, wrongHost, file)).toBe(false);
    expect(await machines.removeForward("work", 3000, wrongHost, file)).toBe(false);
    expect(machines.read(file)[0].forwards).toEqual([{ port: 5432, local: 25432 }, { port: 4321 }, { port: 3000 }]);

    // Removing forwards cleans up and omits the forwards key once empty.
    expect(await machines.removeForward("work", 9999, work, file)).toBe(false);
    expect(await machines.removeForward("work", 5432, work, file)).toBe(true);
    expect(await machines.removeForward("work", 3000, work, file)).toBe(true);
    expect(await machines.removeForward("work", 4321, work, file)).toBe(true);
    expect(machines.read(file)[0].forwards).toBeUndefined();
    expect(JSON.parse(readFileSync(file, "utf8")).machines[0]).not.toHaveProperty("forwards");

    // Malformed forward entries are rejected; empty arrays normalize away.
    writeFileSync(file, JSON.stringify({ version: 1, machines: [{ ...work, forwards: [] }] }));
    expect(machines.read(file)[0].forwards).toBeUndefined();
    for (const bad of [
      "3000",
      [{ port: 0 }],
      [{ port: 70000 }],
      [{ port: 3000, local: 0 }],
      [{ port: 3000 }, { port: 3000, local: 4000 }],
    ]) {
      writeFileSync(file, JSON.stringify({ version: 1, machines: [{ ...work, forwards: bad }] }));
      expect(() => machines.read(file)).toThrow("InvalidMachineCatalog");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
