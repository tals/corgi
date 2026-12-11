/**
 * Runs inside a capture's ghostty-host, in front of its command: gives the
 * command a PTY of its own, passes everything through both ways and keeps a
 * copy of the screen. On the session's socket it serves HTTP for driving it:
 * keys reach the command as terminal bytes, and the mouse goes into Ghostty
 * as its own input, a step at a time, as a hand would move it:
 *
 *   ghostty-host -- bun tools/ghostty_relay.ts SESSION -- corgi dev
 *
 *   POST /drive  {"script": "action help; shot help.png", "cwd": "/abs"}
 *                200 {"output": [...]}, or 422 {"output": [...], "error": "..."}
 *   GET /screen  {"lines": [...]}
 *
 * A script is ui_driver commands, plus action, corgi, shot, record and speed (see
 * ghostty_screenshot.ts). Scripts run one at a time, in the order they arrive.
 */
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import * as terminal from "../src/pane/terminal";
import * as terminal_info from "../src/terminal_info";
import * as text from "../src/text";
import * as ghostty_host from "./ghostty_host";
import * as video from "./ghostty_video";
import * as ui_driver from "./ui_driver";

const buttons: Record<1 | 2 | 3, ghostty_host.Button> = { 1: "left", 2: "middle", 3: "right" };

class Relay extends ui_driver.Driver {
  screen: terminal.Terminal;
  pty: Bun.Terminal;
  pointer: video.PointerEvent[] = [];
  /** The pointer's shapes, keys and steps over time; kept while recording. */
  shapes: video.ShapeEvent[] = [];
  keys: video.KeyEvent[] = [];
  opens: video.OpenEvent[] = [];
  steps: video.Step[] = [];
  /** The recording's speed commands and visual element highlights. */
  private paces: video.PaceEvent[] = [];
  private highlights: video.HighlightEvent[] = [];
  recording: video.Recording | null = null;
  /** When the recording began, once record start returned. */
  private recordingFrom = 0;
  /** When scripts ran, and when the running one began; a video keeps their time. */
  private scripts: video.Span[] = [];
  private running = 0;
  /** Where the pointer is in the frame, once a script has moved it. */
  private at: [number, number] | null = null;
  /** Whether any real mouse input has ever occurred (distinct from synthetic center rest). */
  private hasRealPointer = false;
  /** Whether the current recording has received any real mouse input. */
  private hadMouse = false;
  /** Active motion curve profile for pointer glides. */
  private motion: video.Motion = { ...video.DEFAULT_MOTION };
  /** Monotonic counter seeding subtle deterministic aim and pause variation. */
  private moveSeq = 0;
  /** Where and when a button last went down. */
  private pressed: { t: number; at: [number, number] } | null = null;
  /** Ends watching the pointer's shape, while recording. */
  private unwatch: (() => Promise<void>) | null = null;
  /** The cell the running text command found. */
  private found: [number, number] | undefined;
  private screenFile: video.Screen | null = null;
  private hostClient: ghostty_host.Host | null = null;
  /** What the running script wrote, and where its paths start from. */
  output: string[] = [];
  cwd = "/";
  constructor(
    readonly dir: string,
    cols: number,
    rows: number,
  ) {
    super();
    this.screen = new terminal.Terminal(cols, rows);
    this.pty = new Bun.Terminal({
      cols,
      rows,
      data: (_terminal, data) => {
        this.lastData = Date.now();
        process.stdout.write(data);
        this.screen.feed(data);
      },
    });
  }
  protected send(data: string) {
    this.pty.write(data);
  }
  resize(cols: number, rows: number) {
    this.pty.resize(cols, rows);
    this.screen.resize(cols, rows);
  }
  /** The terminal's geometry and socket, which the capture writes once the host is up. */
  private where(): video.Screen {
    return (this.screenFile ??= JSON.parse(readFileSync(join(this.dir, "session.json"), "utf8")) as video.Screen);
  }
  private host(): ghostty_host.Host {
    return (this.hostClient ??= new ghostty_host.Host(this.where().socket));
  }
  private log(t: number, event: Omit<video.PointerEvent, "t" | "x" | "y">) {
    this.pointer.push({ t, x: this.at![0], y: this.at![1], ...event });
  }
  /** Subtle deterministic human pause around base ms, respecting active preset tempo. */
  private pauseMs(base: number, spread: number): number {
    const scale =
      (this.motion.preset === "snappy" ? 0.8 : this.motion.preset === "gentle" ? 1.2 : 1) * (this.motion.tempo ?? 1);
    if (this.motion.preset === "direct" || spread <= 0) return Math.max(20, Math.round(base * scale));
    const n = ++this.moveSeq;
    const u = (Math.imul(n ^ 0x9e3779b1, 0x85ebca77) >>> 0) / 4294967296;
    return Math.max(20, Math.round((base + (u * 2 - 1) * spread) * scale));
  }
  /** Pixel target inside a cell: exact center for direct preset, subtle natural aim otherwise. */
  private cellPoint(col: number, row: number): [number, number] {
    return video.cellTarget(this.where(), col, row, ++this.moveSeq, this.motion.preset === "direct");
  }
  /** Moves the pointer to a cell (optionally curving through via waypoints) along the active motion curve. */
  private async glide(
    col: number,
    row: number,
    drag = false,
    via: [number, number][] = [],
    msOverride?: number,
  ): Promise<boolean> {
    const screen = this.where();
    const center = video.cellCenter(screen, col, row);
    if (
      !via.length &&
      this.hasRealPointer &&
      this.at &&
      Math.abs(this.at[0] - center[0]) < screen.cell[0] * 0.45 &&
      Math.abs(this.at[1] - center[1]) < screen.cell[1] * 0.45
    )
      return false;
    const to = this.cellPoint(col, row);
    if (!this.at && !via.length) {
      await this.place(to[0], to[1], false);
      return true;
    }
    const waypoints: [number, number][] = [
      ...(this.at ? [this.at] : []),
      ...via.map(([c, r]) => video.cellCenter(screen, c, r)),
      to,
    ];
    return this.followPath(waypoints, drag, msOverride);
  }
  /** Glides continuously along pixel waypoints with zero stops at intermediate points. */
  private async followPath(waypoints: [number, number][], drag = false, msOverride?: number): Promise<boolean> {
    if (waypoints.length < 2) {
      if (waypoints.length === 1) {
        await this.place(waypoints[0][0], waypoints[0][1], false);
        return true;
      }
      return false;
    }
    const motion = msOverride !== undefined ? { ...this.motion, ms: msOverride } : this.motion;
    const sampler = video.pathSampler(waypoints, drag, motion);
    if (!sampler) {
      if (!this.hasRealPointer && waypoints.length) {
        const last = waypoints.at(-1)!;
        await this.place(last[0], last[1], false);
        return true;
      }
      return false;
    }
    const begin = Date.now();
    this.at = [waypoints[0][0], waypoints[0][1]];
    this.log(begin, { action: "move", moving: true });
    const stepMs = 12;
    let nextTick = begin + stepMs;
    for (;;) {
      const wait = nextTick - Date.now();
      if (wait > 0) await Bun.sleep(wait);
      // Sample k and timestamp together before awaiting the host, so a slow
      // redraw never stamps an old position with a late timestamp (freeze → jump).
      const atTime = Date.now();
      const k = Math.min(1, (atTime - begin) / sampler.ms);
      const [x, y] = sampler.at(k);
      await this.place(x, y, k < 1, atTime);
      if (k >= 1) break;
      nextTick = Math.max(nextTick + stepMs, Date.now() + 4);
    }
    return true;
  }
  /** Parses pairs of numeric cell coordinates (COL ROW ...), with optional trailing `ms N`. */
  private parseWaypoints(args: string[], cmd: string): { cells: [number, number][]; ms?: number } {
    let tokens = args;
    let ms: number | undefined;
    if (tokens.length >= 2 && tokens[tokens.length - 2] === "ms") {
      const n = Number(tokens[tokens.length - 1]);
      if (!Number.isFinite(n) || n < 40 || n > 5000) throw Error(`${cmd} ms expects a duration between 40 and 5000`);
      ms = n;
      tokens = tokens.slice(0, -2);
    }
    if (tokens.length < 2 || tokens.length % 2 !== 0)
      throw Error(`${cmd} expects COL ROW pairs${cmd === "path" ? " (at least two)" : ""}`);
    const cells: [number, number][] = [];
    for (let i = 0; i < tokens.length; i += 2) {
      const [c, r] = [Number(tokens[i]), Number(tokens[i + 1])];
      if (!Number.isFinite(c) || !Number.isFinite(r) || c < 1 || r < 1)
        throw Error(`${cmd} expects positive cell coordinates, got ${tokens[i]} ${tokens[i + 1]}`);
      cells.push([c, r]);
    }
    return { cells, ms };
  }
  /** Puts the pointer at (x, y) in the frame in one step. */
  private async place(x: number, y: number, moving = false, t?: number) {
    const stamp = t ?? Date.now();
    await this.host().mouse({ action: "move", x, y });
    this.lastInput = Date.now();
    this.at = [x, y];
    this.hasRealPointer = true;
    this.hadMouse = true;
    this.log(stamp, { action: "move", moving });
  }
  private async press(button: 1 | 2 | 3, down: boolean) {
    const action = down ? "press" : "release";
    await this.host().mouse({ action, button: buttons[button] });
    this.lastInput = Date.now();
    this.hasRealPointer = true;
    this.hadMouse = true;
    if (down) this.pressed = { t: this.lastInput, at: this.at! };
    this.log(this.lastInput, { action, button: buttons[button], moving: false });
  }
  private async tap(button: 1 | 3) {
    await this.press(button, true);
    await Bun.sleep(this.pauseMs(72, 14));
    await this.press(button, false);
  }
  private async wheel(up: boolean) {
    const dy = up ? 1 : -1;
    await this.host().mouse({ action: "scroll", dy });
    this.lastInput = Date.now();
    this.hasRealPointer = true;
    this.hadMouse = true;
    this.log(this.lastInput, { action: "scroll", dy, moving: false });
  }
  /** Aims near the middle of matched text (measured in terminal display cells) rather than its leftmost cell. */
  private aim(target: string, nth = 1): [number, number] {
    const [col, row] = this.find(target, nth);
    const width = Math.max(1, text.displayWidth(target));
    const offset = Math.floor((width - 1) / 2);
    return [Math.min(this.where().cols, col + offset), row];
  }
  /** Finds text on screen, noting its cell for the step's timeline entry. */
  private target(text: string, nth = 1): [number, number] {
    return (this.found = this.aim(text, nth));
  }
  /** ui_driver's mouse commands, played with the real pointer. */
  private async play(op: string, args: string[]) {
    const nth = args[1] ? +args[1] : 1;
    switch (op) {
      case "move":
      case "glide": {
        let targetArgs = args;
        let via: [number, number][] = [];
        let ms: number | undefined;
        const viaIdx = args.indexOf("via");
        if (viaIdx >= 0) {
          targetArgs = args.slice(0, viaIdx);
          const parsed = this.parseWaypoints(args.slice(viaIdx + 1), `${op} via`);
          via = parsed.cells;
          ms = parsed.ms;
        } else if (args.length >= 4 && args[args.length - 2] === "ms") {
          const n = Number(args[args.length - 1]);
          if (!Number.isFinite(n) || n < 40 || n > 5000) throw Error(`${op} ms expects a duration between 40 and 5000`);
          ms = n;
          targetArgs = args.slice(0, -2);
        }
        const [col, row] = [Number(targetArgs[0]), Number(targetArgs[1])];
        if (targetArgs.length !== 2 || !Number.isFinite(col) || !Number.isFinite(row) || col < 1 || row < 1)
          throw Error(`${op} expects COL ROW [via COL ROW ...] [ms N]`);
        await this.glide(col, row, false, via, ms);
        return;
      }
      case "path": {
        const { cells, ms } = this.parseWaypoints(args, "path");
        if (cells.length < 2) throw Error("path expects at least two COL ROW pairs");
        const screen = this.where();
        const points: [number, number][] = [
          ...(this.at ? [this.at] : []),
          ...cells.slice(0, -1).map(([c, r]) => video.cellCenter(screen, c, r)),
          this.cellPoint(cells.at(-1)![0], cells.at(-1)![1]),
        ];
        await this.followPath(points, false, ms);
        return;
      }
      case "click":
        if (await this.glide(+args[0], +args[1])) await Bun.sleep(this.pauseMs(55, 15));
        return this.tap(args[2] === "right" ? 3 : 1);
      case "scroll": {
        const count = Math.max(1, Number(args[3] ?? 1) || 1);
        const explicitPace = args[4] !== undefined ? Math.max(30, Number(args[4]) || 185) : null;
        const basePace = explicitPace ?? 185;
        if (await this.glide(+args[0], +args[1])) await Bun.sleep(this.pauseMs(65, 15));
        const up = args[2] === "up";
        for (let i = 0; i < count; i++) {
          await this.wheel(up);
          if (i + 1 < count) {
            // Natural flick rhythm: brisker mid-burst, slight ease into the final notch.
            let mult = 1;
            if (count >= 3) {
              if (i === count - 2) mult = 1.22;
              else if (i > 0) mult = 0.88;
            }
            const gap = explicitPace !== null ? Math.round(basePace * mult) : this.pauseMs(basePace * mult, 20);
            await Bun.sleep(gap);
          }
        }
        return;
      }
      case "hovertext":
        await this.glide(...this.target(args[0], nth));
        return;
      case "clicktext":
      case "rclicktext":
        if (await this.glide(...this.target(args[0], nth))) await Bun.sleep(this.pauseMs(55, 15));
        return this.tap(op === "rclicktext" ? 3 : 1);
      case "holdclicktext": {
        const ms = Number(args[1]);
        if (!Number.isFinite(ms) || ms <= 0)
          throw new Error("holdclicktext expects text and a positive duration in ms");
        if (await this.glide(...this.target(args[0]))) await Bun.sleep(this.pauseMs(55, 15));
        await this.press(1, true);
        await Bun.sleep(ms);
        return this.press(1, false);
      }
      case "drag":
      case "dragtext": {
        const [x1, y1, x2, y2] =
          op === "dragtext" ? [...this.target(args[0]), ...this.aim(args[1])] : args.slice(0, 4).map(Number);
        if (await this.glide(x1, y1)) await Bun.sleep(this.pauseMs(65, 15));
        await this.press(1, true);
        await Bun.sleep(this.pauseMs(110, 20));
        await this.glide(x2, y2, true);
        await Bun.sleep(this.pauseMs(95, 18));
        return this.press(1, false);
      }
    }
  }
  /** Notes each pointer shape Ghostty asks for, with when it asked, until stopped. */
  private watch() {
    const host = this.host();
    let on = true;
    const done = (async () => {
      // As of when it was asked: a change after that comes with a later time.
      const asked = Date.now();
      const now = await host.shapes(0, 0);
      this.shapes.push({ t: asked, name: now.shape });
      let seq = now.seq;
      while (on) {
        const reply = await host.shapes(seq, 200);
        for (const change of reply.changes) if (change.seq > seq) this.shapes.push({ t: change.t, name: change.shape });
        seq = Math.max(seq, reply.seq);
      }
      // A host gone mid-recording ends the watch; the recording reports it.
    })().catch(() => {});
    return async () => {
      on = false;
      await done;
    };
  }
  /** Runs the sandbox's corgi; its output goes into the script's unless quiet. */
  private async corgi(args: string[], quiet = false) {
    const binary = process.env.CORGI_CAPTURE_CORGI;
    if (!binary) throw Error("action and corgi need a sandbox");
    const wait = this.where().wait;
    const p = Bun.spawn([binary, ...args], { stdout: "pipe", stderr: "pipe", timeout: wait * 1000 });
    const [out, error, code] = await Promise.all([
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
      p.exited,
    ]);
    if (p.signalCode === "SIGTERM") throw Error(`corgi ${args.join(" ")} took more than ${wait}s`);
    if (code !== 0) throw Error(`corgi ${args.join(" ")}: ${error.trim() || `exit ${code}`}`);
    if (!quiet && out.trim()) this.output.push(out.trim());
  }
  async exec(cmd: string[]): Promise<void> {
    const [op, ...args] = cmd;
    switch (op) {
      case "action":
        return this.corgi(["action", ...args], true);
      case "corgi":
        return this.corgi(args);
      case "shot": {
        const path = resolve(this.cwd, args[0] ?? "ghostty-screenshot.png");
        const pixels = await video.settled(this.where());
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, pixels);
        this.output.push(path);
        return;
      }
      case "key":
        for (let i = 0; i < args.length; i++) {
          const key = args[i];
          if (this.recording) this.keys.push({ t: Date.now(), kind: "key", value: key });
          await super.exec(["key", key]);
          // super.exec sleeps 40 ms after a key; add human cadence between keys when recording.
          if (this.recording && i + 1 < args.length) {
            const extra = key.toLowerCase().startsWith("ctrl+") ? 15 : 45;
            await Bun.sleep(extra);
          }
        }
        return;
      case "type": {
        const text = args.join(" ");
        if (this.recording) {
          this.keys.push({ t: Date.now(), kind: "type", value: text });
          for (const char of text) {
            this.send(char);
            this.lastInput = Date.now();
            await Bun.sleep(48);
          }
          return;
        }
        return super.exec(cmd);
      }
      case "paste":
        if (this.recording) this.keys.push({ t: Date.now(), kind: op, value: args.join(" ") });
        return super.exec(cmd);
      case "move":
      case "glide":
      case "path":
      case "click":
      case "scroll":
      case "hovertext":
      case "clicktext":
      case "rclicktext":
      case "holdclicktext":
      case "drag":
      case "dragtext":
        return this.play(op, args);
      case "curve": {
        const next = video.curveOf(args, this.motion);
        if (!next)
          throw Error(
            "curve takes natural|gentle|snappy|direct, four cubic-bezier numbers (x1 y1 x2 y2), arc/tempo/ms, or reset",
          );
        this.motion = next;
        return;
      }
      case "note":
      case "callout":
        return this.annotate(op === "callout", args);
      case "highlight":
        return this.highlight(args);
      case "spot":
        return this.spot(args);
      case "record":
        return this.record(args);
      case "speed": {
        if (!this.recording) throw Error("speed needs a recording; record start first");
        const pace = video.paceOf(args);
        if (!pace)
          throw Error(
            `speed takes a speed from 1 to ${video.MAX_SPEED} and top or bottom, such as speed 4 top, or reset`,
          );
        this.paces.push({ t: Date.now(), ...pace });
        return;
      }
      default:
        return super.exec(cmd);
    }
  }
  /** record start PATH [FPS], or record stop. */
  private async record(args: string[]) {
    if (args[0] === "start") {
      if (this.recording) throw Error("already recording; record stop first");
      const out = resolve(this.cwd, args[1] ?? "ghostty-recording.mp4");
      if (!video.video(out)) throw Error("record start needs an .mp4 or .gif path");
      const fps = args[2] === undefined ? this.where().fps : Number(args[2]);
      if (!Number.isInteger(fps) || fps < 1 || fps > 120)
        throw Error(`record start takes frames a second, not ${args[2]}`);
      // A pointer that hasn't moved is drawn resting in the middle, as a
      // desktop's does, so a mouse video shows its first glide from frame 0.
      // Keyboard-only takes drop this synthetic anchor on stop, even across
      // repeated keyboard-only takes in the same session.
      if (!this.at) {
        this.at = [Math.round(this.where().width / 2), Math.round(this.where().height / 2)];
        this.log(Date.now(), { action: "move", moving: false });
      }
      this.hadMouse = this.hasRealPointer;
      // Where the pointer rests as the recording begins is all it needs from before.
      [this.pointer, this.shapes, this.keys, this.opens, this.steps, this.paces, this.highlights] = [
        this.pointer.slice(-1),
        [],
        [],
        [],
        [],
        [],
        [],
      ];
      this.unwatch = this.watch();
      try {
        this.recording = await video.Recording.start(this.dir, this.where(), out, fps);
        this.recordingFrom = Date.now();
      } catch (error) {
        await this.unwatch();
        throw error;
      }
    } else if (args[0] === "stop") {
      if (!this.recording) throw Error("not recording; record start first");
      const [recording, from, to] = [this.recording, this.recordingFrom, Date.now()];
      this.recording = null;
      await this.unwatch?.();
      const scripts = [...this.scripts.filter(([, end]) => end >= from), [this.running, to] as video.Span];
      const take = {
        from,
        to,
        scripts,
        pointer: this.hadMouse ? this.pointer : [],
        shapes: this.shapes,
        keys: this.keys,
        opens: this.opens,
        steps: this.steps,
        paces: this.paces,
        highlights: this.highlights,
        // Compensate for PTY -> viewer -> Ghostty render pipeline (~16 ms + half a frame)
        // so hover highlights, cursor shapes and click rings lock to the painted frame.
        pointerLag: 16 + Math.round(500 / recording.fps),
      };
      this.output.push(...(await recording.stop(take)));
    } else throw Error("record needs start or stop");
  }
  /**
   * Shows an annotation pill via ghostty-host's native toast renderer:
   *   note TEXT [STRONG] [MS]
   *   callout TARGET TEXT [STRONG] [MS]
   *   callout COL ROW TEXT [STRONG] [MS]
   */
  private async annotate(anchored: boolean, args: string[]) {
    let at: [number, number] | null = null;
    let rest = args;
    if (anchored) {
      if (/^\d+$/.test(args[0] ?? "") && /^\d+$/.test(args[1] ?? "")) {
        at = video.cellCenter(this.where(), Number(args[0]), Number(args[1]));
        rest = args.slice(2);
      } else {
        at = video.cellCenter(this.where(), ...this.target(args[0] ?? ""));
        rest = args.slice(1);
      }
    }
    const text = rest[0] ?? "";
    if (!text) throw Error(`${anchored ? "callout" : "note"} needs text`);
    let strong: string | undefined;
    let ms = 3200;
    if (rest.length === 2) {
      if (/^\d+$/.test(rest[1])) ms = Number(rest[1]);
      else strong = rest[1];
    } else if (rest.length >= 3) {
      strong = rest[1];
      if (/^\d+$/.test(rest[2])) ms = Number(rest[2]);
    }
    await this.host().toast({ text, ...(strong && { strong }), ...(at && { at }), ms });
  }
  /**
   * Highlights a visual element region while recording:
   *   highlight COL1 ROW1 COL2 ROW2 [MS]
   *   highlight text TARGET [NTH] [MS]
   *   highlight clear
   */
  private highlight(args: string[]) {
    const now = Date.now();
    const prev = this.highlights.at(-1);
    if (args[0] === "clear") {
      if (prev && prev.end > now) prev.end = now;
      return;
    }
    let box: [number, number, number, number];
    let ms = 2800;
    if (args[0] === "text") {
      const target = args[1] ?? "";
      if (!target) throw Error("highlight text needs a target");
      const parsePositiveInt = (raw: string, name: string) => {
        if (!/^\d+$/.test(raw) || Number(raw) < 1) throw Error(`highlight text ${name} must be a positive integer`);
        return Number(raw);
      };
      let nth = 1;
      if (args.length > 4) throw Error("highlight text expects TARGET [NTH] [MS]");
      if (args.length === 4) {
        nth = parsePositiveInt(args[2], "NTH");
        ms = parsePositiveInt(args[3], "MS");
      } else if (args.length === 3) {
        const n = parsePositiveInt(args[2], "NTH/MS");
        if (n <= 20) nth = n;
        else ms = n;
      }
      const [col, row] = this.find(target, nth);
      const width = Math.max(1, text.displayWidth(target));
      box = video.cellBox(this.where(), col, row, Math.min(this.where().cols, col + width - 1), row);
    } else {
      if (args.length < 4 || args.length > 5)
        throw Error("highlight expects COL1 ROW1 COL2 ROW2 [MS], text TARGET [NTH] [MS], or clear");
      const [c1, r1, c2, r2] = args.slice(0, 4).map(Number);
      if (![c1, r1, c2, r2].every(n => Number.isFinite(n) && n >= 1))
        throw Error("highlight expects COL1 ROW1 COL2 ROW2 [MS], text TARGET [NTH] [MS], or clear");
      if (args[4] !== undefined) {
        if (!/^\d+$/.test(args[4]) || Number(args[4]) < 1) throw Error("highlight MS must be a positive integer");
        ms = Number(args[4]);
      }
      box = video.cellBox(this.where(), c1, r1, c2, r2);
    }
    if (prev && prev.end > now) prev.end = now;
    if (this.recording) this.highlights.push({ t: now, end: now + ms, boxes: [box], dim: false });
  }
  /**
   * Spotlights one or more cell boxes with Corgi's mint rings, optional dim
   * veil, orthogonal connector rail and dark label card:
   *   spot clear
   *   spot [dim|nodim] COL1,ROW1,COL2,ROW2 [...] -- TITLE [SUBTITLE] [MS]
   *   spot [dim|nodim] COL1,ROW1,COL2,ROW2 [...] [MS]
   */
  private spot(args: string[]) {
    const spec = video.spotOf(args);
    if (!spec) throw Error("spot expects clear, or [dim|nodim] COL1,ROW1,COL2,ROW2 [...] [-- TITLE [SUBTITLE]] [MS]");
    const now = Date.now();
    const prev = this.highlights.at(-1);
    if (spec.clear) {
      if (prev && prev.end > now) prev.end = now;
      return;
    }
    const screen = this.where();
    const boxes = spec.cells.map(([c1, r1, c2, r2]) => video.cellBox(screen, c1, r1, c2, r2));
    if (prev && prev.end > now) prev.end = now;
    if (this.recording) {
      this.highlights.push({
        t: now,
        end: now + spec.ms,
        boxes,
        dim: spec.dim,
        ...(spec.title && { title: spec.title }),
        ...(spec.subtitle && { subtitle: spec.subtitle }),
      });
    }
  }
  /** Shows that the capture opened a link or file, which it didn't, and notes it while recording. */
  async opened(target: string) {
    if (!target) return;
    const now = Date.now();
    if (this.recording) this.opens.push({ t: now, target });
    // Pointing at the click that opened it, if one just did; a program's own open goes to the corner.
    const at = this.pressed && now - this.pressed.t < 2000 ? this.pressed.at : null;
    const web = /^https?:\/\//i.test(target);
    const strong = target.replace(/^(https?|file):\/\//i, "").replace(/(.)\/$/, "$1");
    const toast: ghostty_host.Toast = web
      ? { icon: "chrome", text: "Opened in Chrome:", strong, at }
      : { text: `${OPEN_ICON} Opened`, strong, at };
    await this.host()
      .toast(toast)
      .catch(error => log(`toast: ${(error as Error).message}`));
  }
  async drive(script: string, cwd: string): Promise<{ output: string[]; error?: string }> {
    [this.output, this.cwd, this.running] = [[], cwd, Date.now()];
    try {
      for (const command of ui_driver.parseScript(script)) {
        const t = Date.now();
        this.found = undefined;
        await this.exec(command);
        if (this.recording && command[0] !== "record")
          this.steps.push({ t, end: Date.now(), command, cell: this.found });
      }
      return { output: this.output };
    } catch (error) {
      return { output: this.output, error: (error as Error).message };
    } finally {
      this.scripts.push([this.running, Date.now()]);
    }
  }
}

/** Material Design's open-in-new, from the Nerd Font symbols Ghostty carries. */
const OPEN_ICON = "\u{f03cc}";

/** Ghostty's grid, read afresh: Bun's process.stdout.columns stays at its first value. */
function size(): [number, number] {
  const pty = terminal_info.pty();
  return [pty?.cols || 80, pty?.rows || 24];
}

const [dir, separator, ...command] = process.argv.slice(2);
if (!dir || separator !== "--" || !command.length) {
  console.error("usage: ghostty_relay.ts SESSION -- COMMAND ...");
  process.exit(2);
}
// stdout and stderr are the window, so problems go to a log.
const log = (message: string) => appendFileSync(join(dir, "relay.log"), `${new Date().toISOString()} ${message}\n`);
const relay = new Relay(dir, ...size());
const child = Bun.spawn(command, { terminal: relay.pty });
process.stdin.setRawMode(true);
process.stdin.on("data", (data: Buffer) => relay.pty.write(data));
process.on("SIGWINCH", () => {
  relay.resize(...size());
  // Bun's PTY isn't the command's controlling terminal, so the kernel won't tell it.
  child.kill("SIGWINCH");
});

let queue: Promise<unknown> = Promise.resolve();
const socket = join(dir, "session.sock");
rmSync(socket, { force: true });
const server = Bun.serve({
  unix: socket,
  async fetch(request, server) {
    // A script can wait, record and encode for longer than any idle limit.
    server.timeout(request, 0);
    const path = new URL(request.url).pathname;
    if (request.method === "GET" && path === "/screen") return Response.json({ lines: relay.text() });
    // From the capture's stand-in open and xdg-open, at once, even while a script runs.
    if (request.method === "POST" && path === "/opened") {
      await relay.opened((await request.text()).trim());
      return Response.json({});
    }
    if (request.method !== "POST" || path !== "/drive") return Response.json({ error: "not found" }, { status: 404 });
    const body = (await request.json().catch(() => null)) as { script?: unknown; cwd?: unknown } | null;
    if (typeof body?.script !== "string") return Response.json({ error: "drive needs a script" }, { status: 400 });
    const cwd = typeof body.cwd === "string" ? body.cwd : "/";
    const run = queue.then(() => relay.drive(body.script as string, cwd));
    queue = run.catch(() => {});
    const result = await run;
    if (result.error) log(`drive ${JSON.stringify(body.script)}: ${result.error}`);
    return Response.json(result, { status: result.error ? 422 : 200 });
  },
});

function quit(code: number): never {
  relay.recording?.abandon();
  server.stop(true);
  rmSync(socket, { force: true });
  try {
    child.kill("SIGHUP");
  } catch {}
  process.exit(code);
}
for (const signal of ["SIGHUP", "SIGTERM", "SIGINT"] as const) process.on(signal, () => quit(1));
child.exited.then(code => quit(code ?? 1));
