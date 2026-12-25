//! Deterministic stdio harness for the actual viewer controller and
//! transport. Only the test build exposes this entry point. Mirrors
//! viewer_test.zig.
import { tmpdir } from "node:os";
import { parse, stringify } from "./json";
import * as viewer from "./viewer";
import { Controller } from "./controller";
import { attach } from "./host";
import * as preferences from "./preferences";
import * as palette from "./palette";
import * as localeHost from "./locale_host";
import * as discovery from "./discovery";
import * as accounts from "./accounts";
import * as hostImages from "./host_images";
import * as dockingGrip from "./docking_grip";
import * as rowGlide from "./row_glide";
import * as tabIcons from "./tab_icons";
import * as signalBars from "./signal_bars";
import * as antigravityModels from "./providers/antigravity/model_names";
import * as hostBackground from "./host_background";
import * as breadcrumbs from "./breadcrumbs";
import * as importCatalog from "./import/catalog";
import * as corgiSetup from "./corgi_setup";
import * as corgiAnimation from "./corgi_animation";
import * as machine from "./machine";
import { parse as parseAction } from "./action";
import { advance, milliTimestamp, reset as resetClock } from "./clock";
import { Parser } from "./terminal_input";
import { Connection } from "./viewer_connection";
import type { Transport } from "./mirror";

export async function runTest(connection: Transport, cwd = process.cwd()): Promise<void> {
  const lines = new Lines();
  try {
    await runTestSession(connection, cwd, lines);
  } finally {
    lines.close();
  }
}

export async function runTestPool(): Promise<void> {
  const lines = new Lines();
  const baseCwd = tmpdir();
  try {
    for (let line = await lines.next(); line !== null; line = await lines.next()) {
      const value = parse(line);
      const op = typeof value.op === "string" ? value.op : "";
      if (op === "close") {
        process.stdout.write('{"closed":true}\n');
        continue;
      }
      if (op !== "open") throw Error(`UnexpectedPoolOp:${op}`);
      const env = (value.env ?? {}) as Record<string, string | undefined>;
      const ownScope = process.env.CORGI_PROCESS_SCOPE;
      for (const key of Object.keys(process.env))
        if (key !== "CORGI_PROCESS_SCOPE" && !(key in env)) delete process.env[key];
      for (const [key, entry] of Object.entries(env)) {
        if (key === "CORGI_PROCESS_SCOPE") continue;
        if (entry === undefined) delete process.env[key];
        else process.env[key] = entry;
      }
      if (ownScope !== undefined) process.env.CORGI_PROCESS_SCOPE = ownScope;
      const cwd = typeof value.cwd === "string" ? value.cwd : baseCwd;
      process.chdir(cwd);
      resetClock();
      palette.use(undefined, null);
      discovery.clearCache();
      accounts.reset();
      hostImages.resetIds();
      dockingGrip.clearCache();
      rowGlide.clearCache();
      tabIcons.clearCache();
      signalBars.clearCache();
      antigravityModels.clearCache();
      preferences.clearCache();
      hostBackground.reset();
      breadcrumbs.clear();
      corgiAnimation.clearCache();
      machine.resetIds();
      importCatalog.refreshAvailableSources();
      corgiSetup.refreshItems();
      localeHost.clearCache();
      localeHost.initialize(undefined);
      localeHost.initialize(preferences.load().language);
      const conn = new Connection(String(value.socket));
      try {
        const closedByRequest = await runTestSession(conn, cwd, lines);
        if (closedByRequest) process.stdout.write('{"closed":true}\n');
      } finally {
        conn.close();
        try {
          process.chdir(baseCwd);
        } catch {}
      }
    }
  } finally {
    lines.close();
  }
}

async function runTestSession(connection: Transport, cwd: string, lines: Lines): Promise<boolean> {
  const view = new Controller(connection, attach(preferences.load(), null));
  const parser = new Parser();
  try {
    view.loadPreferences();
    const bell = { seq: await viewer.open(view, cwd, {}) };
    for (let line = await lines.next(); line !== null; line = await lines.next()) {
      const value = parse(line);
      const op = typeof value.op === "string" ? value.op : "";
      if (op === "close") return true;
      if (op === "input")
        await view.input(parser.feed(Buffer.from(typeof value.data === "string" ? value.data : ""), milliTimestamp()));
      // Viewer-local delays (hover cards, command preview debounce).
      if (op === "advance") advance(Number(value.ms));
      if (op === "action") {
        const act = parseAction(
          typeof value.name === "string" ? value.name : "",
          typeof value.value === "string" ? value.value : "",
        );
        // viewer.sync execs the new binary before perform; the driver cannot.
        if (act.name === "relaunch") throw Error("UnknownAction");
        await view.invoke(act);
      }
      if (op === "focus") view.focusPane(typedId(value, "pane"));
      if (op === "workspace") view.switchWorkspace(typedId(value, "workspace"));
      // The stdio driver has no host terminal to negotiate image support.
      if (op === "badge") {
        view.host.corgi_badge = !value.visible
          ? "none"
          : value.emoji !== undefined
            ? value.emoji
              ? "emoji"
              : "image"
            : "image";
        view.host.supports_kitty_graphics = view.host.corgi_badge === "image";
      }
      if (op === "size") {
        view.width = Number(value.cols);
        view.height = Number(value.rows);
        if (value.cell) view.cell_pixels = { width: Number(value.cell.width), height: Number(value.cell.height) };
        view.input_state.active = true;
      }
      await view.input(parser.expire(milliTimestamp()));
      await view.expireInput();
      // Each reply shows what the request led to, daemon work included.
      await view.settle();
      const previous_bell = bell.seq;
      let active = await viewer.sync(view, bell, false);
      // Controls the sync delivered may have started daemon work too.
      await view.settle();
      // A layout change from another viewer can change the visible set. A
      // second exchange captures the newly reconciled selection immediately.
      if (active) active = await viewer.sync(view, bell, false);
      const frame = view.frame();
      // As on a screen drawn from nothing: the images sent, every picture placed.
      const pictures = view.host.images.present();
      await viewer.presented(view);
      const model = view.current().model;
      process.stdout.write(
        stringify({
          bell_seq: bell.seq,
          bell_kind: view.last_bell_kind,
          rang: BigInt(bell.seq) !== BigInt(previous_bell),
          data: frame + pictures.redraw,
          viewer: view.machine.viewer_id,
          trick_buttons: view.trick_controls.hits,
          title_card: view.title_cards.card,
          trick_focus: view.trick_controls.focus,
          workspace: view.current().id,
          tab: model.count > 0 ? model.tabs[view.layoutView().selection.active].id : 0,
          pane: view.focused()?.id ?? 0,
          prefix: view.prefix,
          dialog: view.name_dialog !== null,
          renaming: view.inline_rename !== null,
          drawer: view.sidebar_focus?.drawer ?? null,
          detached: !active,
          effects: [
            ...view.effects,
            ...[pictures.send, pictures.free].filter(Boolean).map(write_terminal => ({ write_terminal })),
          ],
        }) + "\n",
      );
      view.clearEffects();
      if (!active) return false;
    }
    return false;
  } finally {
    viewer.close(view);
  }
}
function typedId(value: any, field: string): number {
  const id = value[field];
  if (id === undefined) throw Error("MissingTarget");
  if (!Number.isInteger(id) || id <= 0 || id > 0xffffffff) throw Error("InvalidTarget");
  return id;
}
/** Requests from stdin, one per line. Lines that arrive while a request is
 * being handled wait in order. */
class Lines {
  private buffer = "";
  private ready: string[] = [];
  private ended = false;
  private waiter: (() => void) | null = null;
  private decoder = new TextDecoder();
  private onData = (chunk: Buffer) => {
    this.buffer += this.decoder.decode(chunk, { stream: true });
    let end: number;
    while ((end = this.buffer.indexOf("\n")) >= 0) {
      this.ready.push(this.buffer.slice(0, end).replace(/\r$/, ""));
      this.buffer = this.buffer.slice(end + 1);
    }
    this.wake();
  };
  private onEnd = () => {
    this.ended = true;
    this.wake();
  };
  constructor() {
    process.stdin.on("data", this.onData);
    process.stdin.on("end", this.onEnd);
    process.stdin.on("error", this.onEnd);
    process.stdin.resume();
  }
  private wake() {
    const waiter = this.waiter;
    this.waiter = null;
    waiter?.();
  }
  async next(): Promise<string | null> {
    while (this.ready.length === 0 && !this.ended) await new Promise<void>(resolve => (this.waiter = resolve));
    return this.ready.shift() ?? null;
  }
  close() {
    process.stdin.off("data", this.onData);
    process.stdin.off("end", this.onEnd);
    process.stdin.off("error", this.onEnd);
    process.stdin.pause();
  }
}
