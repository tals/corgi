import { expect, test, jest } from "bun:test";
import { Runner, cells, type Corgi, type Trick, type On, type Ui } from "./trick_runner";
import { displayWidth } from "./text";
import * as tricks from "./tricks";

const agent: tricks.Agent = {
  id: "pane:1",
  provider: "claude",
  account: {
    id: "claude-default",
    name: "Default",
    directory: "/profiles/default",
    loginId: null,
    email: null,
    type: null,
    plan: null,
    usage: null,
  },
  env: {},
  workspace: 1,
  session: "one",
  name: "Agent",
  state: "working",
  attention: "none",
  activity: "",
  completed: "0",
};
const flush = () => new Promise<void>(resolve => setImmediate(resolve));
function harness(register: Trick["register"]) {
  const sent: Record<string, unknown>[] = [],
    failures: string[] = [];
  const runner = new Runner(
    { register },
    value => sent.push(tricks.object(value)),
    error => failures.push(error.message),
  );
  const receive = (value: object) => runner.receive(JSON.stringify(value));
  receive({ event: "ready", version: tricks.version });
  return { sent, failures, runner, receive };
}

test("async registration and handlers serialize while storage replies bypass the queue", async () => {
  const seen: number[] = [];
  const h = harness(async (on, corgi) => {
    let count = await corgi.get("count", 0);
    on("agent.changed", async () => {
      await corgi.set("count", ++count);
      seen.push(count);
    });
  });
  await flush();
  expect(h.sent).toEqual([{ op: "kv.get", key: "count", id: "1" }]);
  h.receive({ id: "1", result: 7 });
  await flush();
  expect(h.sent.at(-1)).toMatchObject({ op: "subscribe", events: ["agent.changed", "agent.removed"] });
  // Two agents' changes, since one agent's later change joins its queued one.
  for (const id of ["pane:1", "pane:2"]) h.receive({ event: "agent.changed", agent: { ...agent, id }, previous: null });
  await flush();
  expect(h.sent.at(-1)).toMatchObject({ op: "kv.set", value: 8, id: "2" });
  expect(seen).toEqual([]);
  h.receive({ id: "2", result: null });
  await flush();
  expect(seen).toEqual([8]);
  expect(h.sent.at(-1)).toMatchObject({ op: "kv.set", value: 9, id: "3" });
  h.receive({ id: "3", result: null });
  await flush();
  expect(seen).toEqual([8, 9]);
  expect(h.failures).toEqual([]);
});

test("on defaults to metadata and dispatches only matching handlers in registration order", async () => {
  const seen: string[] = [];
  const h = harness(on => {
    on(event => {
      seen.push("metadata:" + event.event);
    });
    on(["hook", "transcript"], event => {
      seen.push("extra:" + event.event);
    });
    on("hook", event => {
      seen.push(event.kind);
    });
  });
  const once = harness(() => {});
  await flush();
  expect(h.sent.at(-1)).toEqual({ op: "subscribe", events: [...tricks.events] });
  expect(once.sent.at(-1)).toEqual({ op: "subscribe", events: [] });
  h.receive({ event: "hook", provider: "claude", agent, kind: "prompt", tool: "" });
  h.receive({ event: "transcript", agent, record: {}, truncated: false });
  await flush();
  expect(seen).toEqual(["metadata:hook", "extra:hook", "prompt", "extra:transcript"]);
  const metadata = harness(on => {
    on(() => {});
  });
  await flush();
  expect(metadata.sent.at(-1)).toEqual({ op: "subscribe", events: [...tricks.metadata_events] });
});

test("drawing hooks subscribe to metadata and clean up on removal", async () => {
  let calls = 0;
  const h = harness((on, corgi) => {
    on("ui:agent.sidebar", ({ agent, ui }) => {
      calls++;
      const brand = corgi.brand.of(agent.provider);
      ui.marker(corgi.palette.accent);
      ui.append(`!(${brand.icon})`);
    });
  });
  await flush();
  expect(h.sent).toEqual([{ op: "subscribe", events: ["agent.changed", "agent.removed"] }]);
  h.receive({ event: "agent.changed", agent, previous: null });
  await flush();
  expect(h.sent.at(-1)).toMatchObject({ op: "ui.set", view: { suffix: [{ icon: "claude", text: "*" }] } });
  h.receive({ event: "agent.removed", agent });
  await flush();
  expect(h.sent.at(-1)).toEqual({ op: "ui.remove", key: "ui-sidebar-pane-1" });
  expect(calls).toBe(1);
  expect(h.failures).toEqual([]);
});

test("UI hooks compose per surface, cache identical patches and clear conditions that stop matching", async () => {
  let calls = 0;
  let later: Ui | undefined;
  const h = harness(on => {
    on("ui:agent.sidebar", ({ agent, ui }) => {
      calls++;
      later = ui;
      if (agent.state !== "working") return;
      ui.color("warm");
      ui.append("**Work**");
    });
    on("ui:agent.sidebar", ({ agent, ui }) => {
      if (agent.state !== "working") return;
      ui.marker("accent");
      ui.append("!(brand:claude)");
    });
    on("ui:agent.popover", ({ ui }) => ui.append("Popover"));
    on("ui:agent.pane", ({ ui }) => ui.append("Pane"));
  });
  await flush();
  expect(h.sent).toHaveLength(1);
  h.receive({ event: "agent.changed", agent, previous: null });
  await flush();
  expect(h.sent).toHaveLength(4);
  expect(h.sent[1]).toMatchObject({
    key: "ui-sidebar-pane-1",
    view: {
      surface: "sidebar",
      color: "warm",
      marker: "accent",
      suffix: [{ text: "Work", bold: true }, { text: " " }, { icon: "claude" }],
    },
  });
  expect(h.sent[2]).toMatchObject({ view: { surface: "popover", suffix: [{ text: "Popover" }] } });
  expect(h.sent[3]).toMatchObject({ view: { surface: "pane", suffix: [{ text: "Pane" }] } });
  expect(() => later!.append("late")).toThrow("DrawingClosed");
  h.receive({ event: "agent.changed", agent: { ...agent, name: "Renamed" }, previous: agent });
  await flush();
  expect(calls).toBe(2);
  expect(h.sent).toHaveLength(4);
  h.receive({ event: "snapshot", agents: [agent], workspaces: [] });
  await flush();
  expect(calls).toBe(2);
  h.receive({ event: "agent.changed", agent: { ...agent, state: "idle" }, previous: agent });
  await flush();
  expect(h.sent.at(-1)).toEqual({ op: "ui.remove", key: "ui-sidebar-pane-1" });
  h.receive({ event: "agent.removed", agent });
  await flush();
  expect(h.sent.slice(-2)).toEqual([
    { op: "ui.remove", key: "ui-popover-pane-1" },
    { op: "ui.remove", key: "ui-pane-pane-1" },
  ]);
  expect(calls).toBe(3);
  expect(h.failures).toEqual([]);
});

test("metadata handlers finish before drawing and failing drawing hooks commit no partial patch", async () => {
  let name = "";
  const h = harness(on => {
    on("ui:agent.sidebar", async ({ agent, ui }) => {
      ui.append(name);
      await flush();
      if (agent.state === "blocked") throw Error("BadDrawing");
    });
    on("agent.changed", ({ agent }) => {
      name = agent.name;
    });
  });
  await flush();
  h.receive({ event: "agent.changed", agent, previous: null });
  await flush();
  await flush();
  expect(h.sent.at(-1)).toMatchObject({ view: { suffix: [{ text: "Agent" }] } });
  h.receive({ event: "agent.changed", agent: { ...agent, name: "Uncommitted", state: "blocked" }, previous: agent });
  await flush();
  await flush();
  expect(h.sent).toHaveLength(2);
  expect(h.failures).toEqual(["BadDrawing"]);
});

test("drawing patches and overlays enforce their bounds before sending", async () => {
  const h = harness(on =>
    on("ui:agent.sidebar", ({ ui }) => {
      for (let i = 0; i < 20; i++) ui.append("x");
    }),
  );
  await flush();
  h.receive({ event: "agent.changed", agent, previous: null });
  await flush();
  expect(h.failures).toEqual(["InvalidSpans"]);
  expect(h.sent).toHaveLength(1);
  const overlay = harness((_on, corgi) => {
    corgi.draw("hello", { kind: "overlay", text: "**Hello**\n!(brand:claude)", color: "warm" });
    expect(() => corgi.clear("ui-sidebar-pane-1")).toThrow("ReservedKey");
    expect(() => corgi.draw("bad", { kind: "overlay", text: "x\n".repeat(13) })).toThrow("InvalidLines");
  });
  await flush();
  expect(overlay.sent[0]).toMatchObject({
    view: { lines: [[{ text: "Hello", bold: true, color: "warm" }], [{ icon: "claude" }]] },
  });
  expect(overlay.failures).toEqual([]);
});

test("failed saves stop remaining handlers and a stalled consumer has a bounded queue", async () => {
  let calls = 0;
  const h = harness((on, corgi) => {
    on(async () => {
      calls++;
      await corgi.set("count", calls);
    });
    on(() => {
      calls++;
    });
  });
  await flush();
  h.receive({ event: "snapshot", agents: [], workspaces: [] });
  h.receive({ event: "snapshot", agents: [], workspaces: [] });
  await flush();
  h.receive({ id: "1", error: "StoreTooLarge" });
  await flush();
  expect(h.failures).toEqual(["StoreTooLarge"]);
  expect(calls).toBe(1);
  const stalled = harness(async (_on, corgi) => {
    await corgi.get("waiting", null);
  });
  await flush();
  for (let i = 0; i < 300; i++) stalled.receive({ event: "hook", agent, provider: "claude", kind: "tool", tool: "x" });
  await flush();
  expect(stalled.failures).toEqual(["SlowConsumer"]);
});

test("while a callback waits, newer snapshots and agent changes join queued ones", async () => {
  let gate = Promise.resolve(),
    release = () => {};
  const hold = () => {
    gate = new Promise<void>(resolve => {
      release = resolve;
    });
  };
  const seen: string[] = [];
  const h = harness(on =>
    on(["snapshot", "agent.changed", "agent.removed"], async event => {
      seen.push(
        event.event === "snapshot"
          ? `snapshot ${event.agents[0].name}`
          : event.event === "agent.removed"
            ? `${event.agent.id} removed`
            : `${event.agent.id} ${event.previous?.name ?? "new"} -> ${event.agent.name}`,
      );
      await gate;
    }),
  );
  await flush();
  const named = (id: string, name: number) => ({ ...agent, id, name: String(name) });
  hold();
  h.receive({ event: "agent.changed", agent: named("pane:1", 0), previous: null });
  await flush();
  // Several times the queue's limit, from two busy agents.
  for (let i = 1; i <= 400; i++) {
    h.receive({ event: "snapshot", agents: [named("pane:1", i)], workspaces: [] });
    h.receive({ event: "agent.changed", agent: named("pane:1", i), previous: named("pane:1", i - 1) });
    h.receive({ event: "agent.changed", agent: named("pane:2", i), previous: i > 1 ? named("pane:2", i - 1) : null });
  }
  expect(h.failures).toEqual([]);
  release();
  for (let i = 0; i < 4; i++) await flush();
  expect(seen).toEqual(["pane:1 new -> 0", "snapshot 400", "pane:1 0 -> 400", "pane:2 new -> 400"]);
  // A change after an agent's removal stays behind it.
  seen.length = 0;
  hold();
  h.receive({ event: "agent.changed", agent: named("pane:1", 1), previous: null });
  await flush();
  h.receive({ event: "agent.changed", agent: named("pane:2", 1), previous: null });
  h.receive({ event: "agent.removed", agent: named("pane:2", 1) });
  h.receive({ event: "agent.changed", agent: named("pane:2", 2), previous: null });
  release();
  for (let i = 0; i < 4; i++) await flush();
  expect(seen).toEqual(["pane:1 new -> 1", "pane:2 new -> 1", "pane:2 removed", "pane:2 new -> 2"]);
  expect(h.failures).toEqual([]);
});

test("registration rejects wildcards, bad callbacks, and late or unbounded handlers", async () => {
  // Simulate untyped JavaScript at the module boundary.
  const bad = harness(on => {
    (on as Function)("*", () => {});
  });
  const missing = harness(on => {
    (on as Function)("hook", null);
  });
  const excess = harness(on => {
    for (let i = 0; i < 257; i++) on(() => {});
  });
  let later: On | undefined;
  const late = harness(on => {
    later = on;
  });
  await flush();
  expect(bad.failures).toEqual(["InvalidEvents"]);
  expect(missing.failures).toEqual(["ExpectedHandler"]);
  expect(excess.failures).toEqual(["TooManyHandlers"]);
  expect(() => later!("transcript", () => {})).toThrow("RegistrationClosed");
  expect(late.failures).toEqual([]);
});

test("buttons retain current closures, refresh agent drawings and discard stale callbacks", async () => {
  const pressed: string[] = [];
  let count = 0,
    draws = 0;
  const h = harness(on => {
    on("ui:agent.sidebar", ({ agent, ui }) => {
      draws++;
      ui.append(
        ui.row(
          ui.icon("brand:claude"),
          ui.button(`Count ${count}`, () => {
            pressed.push(agent.name);
            count++;
          }),
        ),
      );
    });
  });
  await flush();
  h.receive({ event: "agent.changed", agent, previous: null });
  await flush();
  const old = tricks.view(h.sent.at(-1)!.view),
    action = tricks.viewActions(old)[0];
  expect(action).toBeDefined();
  const writes = h.sent.length;
  h.receive({ event: "agent.changed", agent: { ...agent, name: "Latest" }, previous: agent });
  await flush();
  expect(h.sent.length).toBe(writes);
  h.receive({ event: "ui.press", action, viewer: 2 });
  await flush();
  expect(pressed).toEqual(["Latest"]);
  expect(draws).toBe(3);
  const next = tricks.viewActions(tricks.view(h.sent.at(-1)!.view))[0];
  expect(next).not.toBe(action);
  h.receive({ event: "ui.press", action, viewer: 2 });
  h.receive({ event: "agent.removed", agent });
  h.receive({ event: "ui.press", action: next, viewer: 2 });
  await flush();
  expect(pressed).toEqual(["Latest"]);
  expect(h.failures).toEqual([]);
});

test("a button can await storage and focus only the viewer that pressed it", async () => {
  const h = harness((_on, corgi) => {
    corgi.draw("panel", {
      kind: "overlay",
      content: corgi.ui.button("Open", async () => {
        await corgi.set("choice", agent.id);
        await corgi.focus(agent);
        corgi.clear("panel");
      }),
    });
  });
  await flush();
  await expect(h.runner.corgi.focus(agent)).rejects.toThrow("NoInteraction");
  const action = tricks.viewActions(tricks.view(h.sent[0].view))[0];
  h.receive({ event: "ui.press", action, viewer: 7 });
  await flush();
  expect(h.sent.at(-1)).toMatchObject({ op: "kv.set", value: agent.id });
  h.receive({ id: h.sent.at(-1)!.id, result: null });
  await flush();
  expect(h.sent.at(-1)).toMatchObject({ op: "ui.focus", viewer: 7, agent: "pane:1" });
  h.receive({ id: h.sent.at(-1)!.id, result: null });
  await flush();
  expect(h.sent.at(-1)).toEqual({ op: "ui.remove", key: "panel" });
  const before = h.sent.length;
  h.receive({ event: "ui.press", action, viewer: 7 });
  await flush();
  expect(h.sent).toHaveLength(before);
  expect(h.failures).toEqual([]);
});

test("a trick can message an agent or send to its pane without a button press", async () => {
  const h = harness(() => {});
  await flush();
  const delivered = h.runner.corgi.message(agent, "keep going");
  expect(h.sent.at(-1)).toMatchObject({ op: "agent.message", agent: "pane:1", text: "keep going" });
  h.receive({ id: h.sent.at(-1)!.id, result: { delivery: "typed", queued: true } });
  expect(await delivered).toEqual({ delivery: "typed", queued: true });
  const typed = h.runner.corgi.send("pane:1", "y", { enter: true });
  expect(h.sent.at(-1)).toMatchObject({ op: "agent.send", agent: "pane:1", text: "y", enter: true });
  h.receive({ id: h.sent.at(-1)!.id, result: null });
  await typed;
  const partial = h.runner.corgi.send("pane:1", "partial");
  expect(h.sent.at(-1)).toMatchObject({ op: "agent.send", enter: false });
  h.receive({ id: h.sent.at(-1)!.id, error: "NoPane" });
  await expect(partial).rejects.toThrow("NoPane");
  await expect(h.runner.corgi.message("agent:1", "x")).rejects.toThrow("InvalidAgent");
  // Text must fit in one protocol line once escaped.
  void h.runner.corgi.message(agent, "x".repeat(60000));
  expect(h.sent.at(-1)).toMatchObject({ op: "agent.message" });
  await expect(h.runner.corgi.message(agent, "\x01".repeat(12000))).rejects.toThrow("TextTooLong");
  await expect(h.runner.corgi.message(agent, "x".repeat(70000))).rejects.toThrow("TextTooLong");
  await expect(h.runner.corgi.message("pane:4294967296", "x")).rejects.toThrow("InvalidAgent");
  expect(h.failures).toEqual([]);
});
test("a callback's clock stops while it waits on its own message, for a while", async () => {
  jest.useFakeTimers();
  try {
    const h = harness(on =>
      on("agent.changed", async ({ agent }) => {
        await h.runner.corgi.message("pane:1", agent.name);
        await h.runner.corgi.get("after", null);
      }),
    );
    await flush();
    h.receive({ event: "agent.changed", agent, previous: null });
    await flush();
    expect(h.sent.at(-1)).toMatchObject({ op: "agent.message" });
    jest.advanceTimersByTime(29000);
    expect(h.failures).toEqual([]);
    h.receive({ id: h.sent.at(-1)!.id, result: { delivery: "message", queued: false } });
    await flush();
    // Its own time runs again once the message is answered.
    expect(h.sent.at(-1)).toMatchObject({ op: "kv.get" });
    jest.advanceTimersByTime(5001);
    expect(h.failures).toEqual(["HandlerTimeout"]);
    // Waiting has a limit too.
    const slow = harness(on => on("agent.changed", () => slow.runner.corgi.message("pane:1", "go").then(() => {})));
    await flush();
    slow.receive({ event: "agent.changed", agent, previous: null });
    await flush();
    jest.advanceTimersByTime(30001);
    expect(slow.failures).toEqual(["HandlerTimeout"]);
  } finally {
    jest.useRealTimers();
  }
});
test("a message sent outside a callback leaves the running callback's clock alone", async () => {
  jest.useFakeTimers();
  try {
    const h = harness(on => on("agent.changed", () => h.runner.corgi.get("never", null).then(() => {})));
    await flush();
    h.receive({ event: "agent.changed", agent, previous: null });
    await flush();
    const pending = h.runner.corgi.message("pane:1", "from a timer").catch(error => error.message);
    jest.advanceTimersByTime(5001);
    expect(h.failures).toEqual(["HandlerTimeout"]);
    expect(await pending).toBe("HandlerTimeout");
  } finally {
    jest.useRealTimers();
  }
});

test("explicit refresh coalesces and never subscribes to transcripts or runs on a terminal frame", async () => {
  let label = "Before",
    draws = 0;
  const h = harness(on =>
    on("ui:agent.popover", ({ ui }) => {
      draws++;
      ui.append(label);
    }),
  );
  await flush();
  h.receive({ event: "agent.changed", agent, previous: null });
  await flush();
  label = "After";
  h.runner.corgi.refresh();
  h.runner.corgi.refresh();
  await flush();
  expect(draws).toBe(2);
  expect(h.sent.at(-1)).toMatchObject({ view: { suffix: [{ text: "After" }] } });
  expect(h.sent[0]).toEqual({ op: "subscribe", events: ["agent.changed", "agent.removed"] });
});

test("unawaited button work cannot borrow the next viewer's interaction", async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  const rejected: string[] = [];
  let presses = 0;
  const h = harness((_on, corgi) => {
    corgi.draw("button", {
      kind: "overlay",
      content: corgi.ui.button("Open", async () => {
        if (++presses === 1) {
          void (async () => {
            await gate;
            try {
              await corgi.focus(agent);
            } catch (error) {
              rejected.push((error as Error).message);
            }
          })();
        } else await corgi.get("hold", null);
      }),
    });
  });
  await flush();
  const action = tricks.viewActions(tricks.view(h.sent[0].view))[0];
  h.receive({ event: "ui.press", action, viewer: 1 });
  await flush();
  h.receive({ event: "ui.press", action, viewer: 2 });
  await flush();
  release();
  await flush();
  expect(rejected).toEqual(["NoInteraction"]);
  expect(h.sent.at(-1)).toMatchObject({ op: "kv.get" });
  h.receive({ id: h.sent.at(-1)!.id, result: null });
  await flush();
  expect(h.failures).toEqual([]);
});

test("a title item draws once, keeps its press across redraws and checks its shape before sending", async () => {
  const pressed: string[] = [];
  let corgi!: Corgi;
  const h = harness((_on, api) => {
    corgi = api;
  });
  await flush();
  const draw = (label: string) =>
    corgi.draw("dot", { kind: "title", text: "**●**", color: "hot", press: () => void pressed.push(label) });
  draw("first");
  const set = h.sent.at(-1)!;
  expect(set).toMatchObject({ op: "ui.set", key: "dot" });
  const view = tricks.view(set.view);
  expect(view).toMatchObject({ kind: "title", spans: [{ text: "●", bold: true }], color: "hot", slot: "dot.0" });
  const [action] = tricks.viewActions(view);
  expect(action).toBeDefined();
  const writes = h.sent.length;
  draw("latest");
  expect(h.sent.length).toBe(writes);
  h.receive({ event: "ui.press", action, viewer: 2 });
  await flush();
  expect(pressed).toEqual(["latest"]);
  const title = (drawing: object) => () => corgi.draw("dot", { kind: "title", ...drawing } as never);
  expect(title({ text: "abcde" })).toThrow("TitleTooWide");
  expect(title({ text: "!(brand:claude)abc" })).toThrow("TitleTooWide");
  expect(title({ text: "a", spans: [{ text: "a" }] })).toThrow("AmbiguousDrawing");
  expect(title({})).toThrow("InvalidTitle");
  expect(title({ text: "" })).toThrow("InvalidTitle");
  expect(title({ text: "a\nb" })).toThrow("InvalidTitle");
  expect(title({ text: 1 })).toThrow("InvalidString");
  expect(title({ text: "●", content: { kind: "row", children: [] } })).toThrow("InvalidTitle");
  expect(title({ text: "●", anchor: "top-left" })).toThrow("InvalidTitle");
  expect(() => corgi.draw("other", { kind: "title", text: "○" })).toThrow("TitleExists");
  expect(h.sent.length).toBe(writes);
  corgi.draw("dot", { kind: "title", spans: [{ text: "○", color: "faint" }] });
  expect(tricks.view(h.sent.at(-1)!.view)).toEqual({ kind: "title", spans: [{ text: "○", color: "faint" }] });
  corgi.clear("dot");
  expect(h.sent.at(-1)).toEqual({ op: "ui.remove", key: "dot" });
  corgi.draw("other", { kind: "title", text: "○", press: () => void pressed.push("other") });
  h.receive({ event: "ui.press", action, viewer: 2 });
  await flush();
  expect(pressed).toEqual(["latest"]);
  expect(h.failures).toEqual([]);
});

test("the runner counts title cells as the daemon does", () => {
  for (const glyph of ["●", "♫", "界", "🇩🇪", "👨‍👩‍👧", "⚠️", "❤️", "🎙️", "e\u0301", "ア", "1️⃣", "\u093e", "क\u093f"])
    expect(cells(glyph)).toBe(displayWidth(glyph));
});

test("a title item's card sends its layout and runs its buttons, new ones for each question", async () => {
  const pressed: string[] = [];
  let corgi!: Corgi;
  const h = harness((_on, api) => {
    corgi = api;
  });
  await flush();
  const draw = (label: string, open?: string) =>
    corgi.draw("x", {
      kind: "title",
      text: "⇄",
      card: {
        title: "First *contact*",
        note: "1 of 3",
        open,
        content: corgi.ui.column(
          corgi.ui.row("From", corgi.ui.gap(), "x"),
          corgi.ui.rule(),
          corgi.ui.row(
            corgi.ui.button("Refuse", () => void pressed.push(label), { slot: "refuse" }),
            corgi.ui.button("More", () => {}),
          ),
        ),
      },
    });
  const press = async (action: string) => {
    h.receive({ event: "ui.press", action, viewer: 2 });
    await flush();
  };
  draw("a", "q1");
  const view = tricks.view(h.sent.at(-1)!.view, true) as tricks.Title;
  expect(view.action).toBeUndefined();
  expect(view.card).toMatchObject({
    title: [{ text: "First " }, { text: "contact", italic: true }],
    note: [{ text: "1 of 3" }],
    open: "q1",
  });
  expect(JSON.stringify(view)).toContain('"slot":"x.refuse"');
  expect(JSON.stringify(view)).toContain('"slot":"x.1"');
  const [first] = tricks.viewActions(view),
    writes = h.sent.length;
  draw("b", "q1");
  expect(h.sent.length).toBe(writes);
  await press(first);
  expect(pressed).toEqual(["b"]);
  draw("c", "q2");
  const next = tricks.viewActions(tricks.view(h.sent.at(-1)!.view, true));
  expect(next).not.toContain(first);
  await press(first);
  expect(pressed).toEqual(["b"]);
  await press(next[0]);
  expect(pressed).toEqual(["b", "c"]);
  // Without a question, `open` stays off the wire.
  draw("d");
  expect(JSON.stringify(h.sent.at(-1))).not.toContain('"open"');
  expect(h.failures).toEqual([]);
});

test("a card's mistakes throw and leave the item as it was", async () => {
  let corgi!: Corgi;
  const h = harness((_on, api) => {
    corgi = api;
  });
  await flush();
  corgi.draw("x", { kind: "title", text: "⇄" });
  const writes = h.sent.length;
  const card =
    (card: object, extra = {}) =>
    () =>
      corgi.draw("x", { kind: "title", text: "⇄", card: { title: "T", content: "c", ...card }, ...extra } as never);
  expect(card({}, { press: () => {} })).toThrow("AmbiguousDrawing");
  for (const title of ["", undefined, "a\nb", 1]) expect(card({ title })).toThrow("InvalidCard");
  for (const content of [undefined, 1]) expect(card({ content })).toThrow("InvalidCard");
  expect(card({ note: "a\nb" })).toThrow("InvalidCard");
  expect(card({ open: "" })).toThrow("InvalidCard");
  expect(card({ width: 3 })).toThrow("UnknownField");
  expect(() => corgi.draw("o", { kind: "overlay", content: corgi.ui.row(corgi.ui.gap()) })).toThrow("InvalidElement");
  expect(h.sent.length).toBe(writes);
  expect(card({})).not.toThrow();
  expect(h.sent.length).toBe(writes + 1);
});
