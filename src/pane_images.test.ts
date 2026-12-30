import { test, expect } from "bun:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Terminal } from "./pane/terminal";
import { Terminal as Mirror, type Transport } from "./mirror";
import { Images } from "./pane_images";
import * as hostImages from "./host_images";
import { Rect } from "./layout";
import { Differ } from "./frame_diff";
import type { ImagePlacement } from "./pane/surface";

const command = (control: string, data = "") => `\x1b_G${control}${data ? ";" + data : ""}\x1b\\`;
const red = command("a=T,f=24,s=1,v=1,i=71,c=2,r=2,C=1,q=2", "/wAA");
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACXBIWXMAAAsTAAALEwEAmpwYAAAACklEQVQIHWP4DwABAQEANl9ngAAAAABJRU5ErkJggg==";
const pictures = (t: Terminal, offset: number | null = null) => t.surface(1, offset).surface.images!;
const read =
  (t: Terminal) =>
  async (id: string, offset: number): Promise<string | null> =>
    t.native({ op: "image", text: id, skip: offset });
function using(body: (t: Terminal) => void) {
  const t = Terminal.create(20, 5);
  try {
    body(t);
  } finally {
    t.destroy();
  }
}

test("Kitty RGB and PNG images survive a surface, including file transport", () =>
  using(t => {
    t.feed(red);
    const [image] = pictures(t);
    expect(image).toMatchObject({
      x: 0,
      y: 0,
      width: 2,
      height: 2,
      image: { width: 1, height: 1, format: 24, bytes: 3 },
    });
    expect(t.native({ op: "image", text: image.image.id })).toBe("/wAA");
    expect(t.surface(1).surface.lines.join("")).not.toContain("\x1b_G");
    t.feed(command("a=T,f=100,i=72,c=1,r=1,C=1,q=2", png));
    expect(pictures(t)).toHaveLength(2);
    const inline = pictures(t).find(p => p.image.format === 100)!.image;
    expect(inline).toMatchObject({ width: 1, height: 1, bytes: Buffer.from(png, "base64").length });
    expect(t.native({ op: "image", text: inline.id })).toBe(png);
    const dir = mkdtempSync(join(tmpdir(), "corgi-graphics-"));
    try {
      const path = join(dir, "image.png");
      writeFileSync(path, Buffer.from(png, "base64"));
      t.feed(command("a=T,t=f,f=100,i=73,c=1,r=1,C=1,q=2", Buffer.from(path).toString("base64")));
      rmSync(path);
      expect(pictures(t)).toHaveLength(3);
      const file = pictures(t).find(p => p.image.format === 100 && p.image.id !== inline.id)!.image;
      expect(t.native({ op: "image", text: file.id })).toBe(png);
    } finally {
      rmSync(dir, { recursive: true });
    }
  }));

test("Unicode image placeholders retain their crops as cells are overwritten and scrolled", () =>
  using(t => {
    const pixels = Buffer.from([
      255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0,
    ]);
    t.feed(command("a=t,f=24,s=2,v=4,i=71,q=2", pixels.toString("base64")));
    t.feed(command("a=p,U=1,i=71,p=9,c=2,r=2,q=2"));
    expect(pictures(t)).toEqual([]);
    const marker = "\u{10eeee}";
    t.feed(
      `\x1b[2;4H\x1b[38;2;0;0;71;58:2::0:0:9m${marker}\u0305\u0305${marker}\u0305\u030d` +
        `\x1b[3;4H${marker}\u030d\u0305${marker}\u030d\u030d\x1b[0m`,
    );
    expect(pictures(t)).toMatchObject([
      { x: 3, y: 1, width: 2, height: 1, source_x: 0, source_y: 0, source_width: 2, source_height: 2 },
      { x: 3, y: 2, width: 2, height: 1, source_x: 0, source_y: 2, source_width: 2, source_height: 2 },
    ]);
    expect(t.surface(1).surface.lines.join("")).not.toContain(marker);
    t.feed("\x1b[2;4HX");
    expect(pictures(t)[0]).toMatchObject({ x: 4, y: 1, width: 1, source_x: 1, source_width: 1 });
    t.feed("\x1b[5;1H\n");
    expect(pictures(t).map(p => p.y)).toEqual([0, 1]);
    expect(pictures(t, 0).map(p => p.y)).toEqual([1, 2]);
    t.feed(command("a=d,d=I,i=71,q=2"));
    expect(pictures(t)).toEqual([]);
  }));

test("Unicode image placeholders split adjacent runs and reach the last column", () =>
  using(t => {
    t.feed(command("a=t,f=24,s=2,v=1,i=71,q=2", "/wAAAP8A"));
    t.feed(command("a=t,f=24,s=1,v=1,i=72,q=2", "/wAA"));
    t.feed(command("a=p,U=1,i=71,p=9,c=2,r=1,q=2"));
    t.feed(command("a=p,U=1,i=71,p=10,c=1,r=1,q=2"));
    t.feed(command("a=p,U=1,i=72,p=8,c=1,r=1,q=2"));
    const cell = (image: number, placement: number, col: string) =>
      `\x1b[38;2;0;0;${image};58:2::0:0:${placement}m\u{10eeee}̅${col}`;
    t.feed(
      `\x1b[2;1H${cell(71, 9, "̅")}${cell(71, 9, "̍")}${cell(72, 8, "̅")}${cell(71, 10, "̅")}` +
        `\x1b[3;19H${cell(71, 9, "̅")}${cell(71, 9, "̍")}` +
        `\x1b[4;1H${cell(72, 8, "̅")}\x1b[0m`,
    );
    const runs = pictures(t).map(p => ({ x: p.x, y: Math.floor(p.y), width: p.width, image: p.image.width }));
    expect(runs).toEqual([
      { x: 0, y: 1, width: 2, image: 2 },
      { x: 2, y: 1, width: 1, image: 1 },
      { x: 3, y: 1, width: 1, image: 2 },
      { x: 18, y: 2, width: 2, image: 2 },
      { x: 0, y: 3, width: 1, image: 1 },
    ]);
  }));

test("images retain the completed synchronized frame and replacements get a new identity", () =>
  using(t => {
    t.feed(red);
    const before = pictures(t);
    t.feed("\x1b[?2026h" + command("a=d,d=A,q=2"));
    expect(pictures(t)).toEqual(before);
    expect(t.native({ op: "image", text: before[0].image.id })).toBe("/wAA");
    t.feed("\x1b[?2026l");
    expect(pictures(t)).toEqual([]);
    t.feed(red);
    const replacement = pictures(t)[0].image;
    expect(replacement.id).not.toBe(before[0].image.id);
    expect(replacement.slot).toBe(before[0].image.slot);
    t.feed("\x1b[?1049h");
    expect(pictures(t)).toEqual([]);
    t.feed(red);
    expect(pictures(t)[0].image.slot).not.toBe(replacement.slot);
    t.feed("\x1b[?1049l");
    expect(pictures(t)[0].image).toEqual(replacement);
    using(other => {
      other.feed(red);
      expect(pictures(other)[0].image.slot).not.toBe(replacement.slot);
    });
  }));

test("placements follow scrollback, source crops, pixel offsets and cell sizes", () =>
  using(t => {
    t.native({ op: "pixels", start_x: 10, start_y: 20 });
    t.feed(command("a=T,f=24,s=2,v=1,i=71,c=2,r=2,X=5,Y=10,C=1,q=2", "/wAAAP8A"));
    expect(pictures(t)[0]).toMatchObject({ x: 0.5, y: 0.5, width: 1.5, height: 1.5 });
    t.feed("\r\n".repeat(5));
    expect(pictures(t)[0].y).toBe(-0.5);
    expect(pictures(t, 0)[0].y).toBe(0.5);
    expect(pictures(t)[0].y).toBe(-0.5);
    t.resize(24, 5);
    expect(pictures(t)[0].x).toBe(0.5);
  }));

test("image chunks are bounded and ordinary redraws carry only metadata", () =>
  using(t => {
    const pixels = Buffer.alloc(300_000, 42).toString("base64");
    for (let i = 0; i < pixels.length; i += 4096)
      t.feed(
        command(
          i === 0 ? "a=T,f=24,s=1000,v=100,i=71,c=2,r=2,C=1,q=2,m=1" : `m=${Number(i + 4096 < pixels.length)}`,
          pixels.slice(i, i + 4096),
        ),
      );
    const [p] = pictures(t);
    expect(p.image.bytes).toBe(300_000);
    const first = t.native({ op: "image", text: p.image.id }) as string;
    expect(first.length).toBe(256 * 1024);
    expect(Buffer.from(first, "base64")).toEqual(Buffer.alloc(192 * 1024, 42));
    t.feed("text");
    expect(pictures(t)[0].image.id).toBe(p.image.id);
    expect(JSON.stringify(t.surface(1).surface).length).toBeLessThan(5000);
  }));

test("viewer remaps ids, clips pixels to its pane, caches uploads and frees hidden images", async () => {
  const t = Terminal.create(20, 5),
    host = Terminal.create(40, 15);
  const images = new Images(() => {}),
    rect = new Rect(5, 3, 1, 1),
    cell = { width: 8, height: 16 };
  try {
    t.feed(red);
    let calls = 0;
    const load = async (id: string, offset: number) => {
      calls++;
      return read(t)(id, offset);
    };
    const store = new hostImages.Store();
    const frame = (ps: ImagePlacement[]) => {
      images.begin();
      const shown = store.frame(cell);
      images.draw(shown, ps, rect, cell, load);
      images.end();
      const p = store.present();
      host.feed(p.send + p.draw + p.free);
      return { draw: shown.commands(), writes: p.send };
    };
    frame(pictures(t));
    await images.settled();
    const sent = frame(pictures(t)).writes;
    expect(sent).toMatch(/a=t,t=d,f=32,s=8,v=16,i=\d+/);
    const id = /i=(\d+)/.exec(sent)![1];
    const next = frame(pictures(t));
    expect(next.writes).toBe("");
    expect(next.draw).toContain("\x1b[4;6H");
    expect(calls).toBe(1);
    const placed = pictures(host);
    expect(placed).toHaveLength(1);
    expect(placed[0]).toMatchObject({ x: 5, y: 3, width: 1, height: 1 });
    const data = Buffer.from((await read(host)(placed[0].image.id, 0)) ?? "", "base64");
    expect(data).toEqual(Buffer.from(Array(128).fill([255, 0, 0, 255]).flat()));
    images.begin();
    images.end();
    store.frame(cell);
    const gone = store.present();
    expect(gone.free).toContain(`a=d,d=I,i=${id}`);
    host.feed(gone.draw + gone.free);
    expect(pictures(host)).toEqual([]);
  } finally {
    t.destroy();
    host.destroy();
  }
});

test("pane images survive frame diffs and moving panes without retransmission", async () => {
  const child = Terminal.create(20, 5),
    host = Terminal.create(40, 15),
    differ = Differ.create(40, 15);
  const images = new Images(() => {}),
    cell = { width: 8, height: 16 };
  try {
    child.feed(red);
    const store = new hostImages.Store();
    // As the viewer does: what the store owes goes ahead of the frame.
    const draw = (x: number, y: number) => {
      images.begin();
      images.draw(store.frame(cell), pictures(child), new Rect(x, y, 5, 5), cell, read(child));
      images.end();
      const p = store.present();
      host.feed(p.send);
      host.feed(differ.diff("\x1b[?2026h\x1b[H\x1b[Junchanged\x1b[?2026l", p));
      host.feed(p.free);
      return p.send;
    };
    draw(3, 4);
    await images.settled();
    draw(3, 4);
    draw(3, 4);
    expect(pictures(host)[0]).toMatchObject({ x: 3, y: 4, width: 2, height: 2 });
    expect(draw(8, 2)).toBe("");
    expect(pictures(host)).toHaveLength(1);
    expect(pictures(host)[0]).toMatchObject({ x: 8, y: 2 });
    expect(draw(8, 2)).toBe("");
    expect(pictures(host)).toHaveLength(1);
  } finally {
    differ.destroy();
    child.destroy();
    host.destroy();
  }
});

test("a discarded transfer cannot resurrect an image and mirror selection holds image state", async () => {
  const t = Terminal.create(20, 5),
    images = new Images(() => {});
  const mirror = new Mirror(
    {
      request: async () => {
        throw Error("unused");
      },
    } as Transport,
    1,
    20,
    5,
  );
  try {
    t.feed(red);
    mirror.receive(t.surface(1));
    const before = mirror.images;
    mirror.holding_selection = true;
    t.feed(command("a=d,d=A,q=2"));
    mirror.receive(t.surface(1));
    expect(mirror.images).toEqual(before);
    mirror.holding_selection = false;
    mirror.receive(t.surface(1));
    expect(mirror.images).toEqual([]);
    const deferred = Promise.withResolvers<string>();
    const store = new hostImages.Store();
    images.begin();
    const cell = { width: 8, height: 16 };
    images.draw(store.frame(cell), before, new Rect(0, 0, 10, 5), cell, () => deferred.promise);
    images.end();
    const loading = images.settled();
    images.clear();
    deferred.resolve("/wAA");
    await loading;
    images.end();
    expect(store.present().send).toBe("");
  } finally {
    mirror.destroy();
    t.destroy();
  }
});

test("images are cut around covered cells and stay uploaded while covered", async () => {
  const t = Terminal.create(20, 5),
    host = Terminal.create(40, 15);
  const images = new Images(() => {}),
    rect = new Rect(2, 1, 10, 5),
    cell = { width: 8, height: 16 };
  try {
    t.feed(command("a=T,f=24,s=1,v=1,i=72,c=6,r=4,C=1,q=2", "/wAA"));
    let calls = 0;
    const load = async (id: string, offset: number) => {
      calls++;
      return read(t)(id, offset);
    };
    const store = new hostImages.Store();
    const frame = (covered: Rect[]) => {
      images.begin();
      const shown = store.frame(cell);
      images.draw(shown, pictures(t), rect, cell, load);
      for (const box of covered) shown.cover(box);
      images.end();
      const p = store.present();
      host.feed(p.send + p.draw + p.free);
      return p.send;
    };
    const placed = () =>
      pictures(host)
        .map(p => [p.x, p.y, p.width, p.height, p.source_width, p.source_height])
        .sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    frame([]);
    await images.settled();
    frame([]);
    // A card in the middle leaves the strips above and below it and the cells beside it.
    expect(frame([new Rect(4, 2, 2, 1), new Rect(30, 10, 5, 5)])).toBe("");
    expect(placed()).toEqual([
      [2, 1, 6, 1, 1, 1],
      [2, 2, 2, 1, 1, 1],
      [6, 2, 2, 1, 1, 1],
      [2, 3, 6, 2, 1, 1],
    ]);
    // Covering all of it places nothing but keeps the upload.
    expect(frame([rect])).toBe("");
    expect(pictures(host)).toEqual([]);
    expect(frame([])).toBe("");
    expect(placed()).toEqual([[2, 1, 6, 4, 1, 1]]);
    expect(calls).toBe(1);
  } finally {
    t.destroy();
    host.destroy();
  }
});

function replacementView(width = 20, cell = { width: 2, height: 2 }) {
  const child = Terminal.create(20, 5),
    images = new Images(() => {}),
    store = new hostImages.Store();
  const draw = (cols = width, load = read(child)) => {
    images.begin();
    images.draw(store.frame(cell), pictures(child), new Rect(0, 0, cols, 5), cell, load);
    images.end();
    return store.present();
  };
  return { child, images, draw };
}

test("replacing a Kitty image keeps the previous frame until the host can swap it", async () => {
  const { child, images, draw } = replacementView();
  const put = (pixel: string) => child.feed(command("a=T,f=32,s=1,v=1,i=71,c=16,r=4,z=-1,C=1,q=2", pixel));

  try {
    put("/wAA/w==");
    draw();
    await images.settled();
    const first = draw();
    expect(first.send).toContain("f=32,s=1,v=1,");
    expect(first.send).toContain(";/wAA/w==");
    expect(first.draw).toContain(",c=16,r=4,z=-1,");
    const id = /i=(\d+)/.exec(first.send)![1];
    // A frame overtaken during transfer is no longer available from the daemon.
    put("AP8A/w==");
    expect(draw(20, async () => null)).toMatchObject({ send: "", draw: "", free: "" });
    await images.settled();
    expect(draw()).toMatchObject({ send: "", draw: "", free: "" });
    // A transfer can also finish, but be overtaken before its wake draws.
    put("AP8A/w==");
    expect(draw()).toMatchObject({ send: "", draw: "", free: "" });
    await images.settled();
    put("AAD//w==");
    expect(draw()).toMatchObject({ send: "", draw: "", free: "" });
    await images.settled();
    const next = draw();
    expect(next.send).toContain(";AAD//w==");
    expect(next.draw).toContain(`a=d,d=i,i=${id},`);
    expect(next.draw).toContain("a=p,");
    expect(next.free).toContain(`a=d,d=I,i=${id},`);
    put("/wAA/w==");
    expect(draw()).toMatchObject({ send: "", draw: "", free: "" });
    child.feed(command("a=d,d=I,i=71,q=2"));
    expect(draw().free).toContain("a=d,d=I,");
    await images.settled();
    expect(draw()).toMatchObject({ send: "", draw: "", free: "" });
  } finally {
    child.destroy();
  }
});

test("a clipped replacement can change source size without blanking or spilling out of its pane", async () => {
  const { child, images, draw } = replacementView(2, { width: 8, height: 16 });
  const put = (w: number, h: number, color: number) =>
    child.feed(
      command(
        `a=T,f=24,s=${w},v=${h},o=z,i=71,c=4,r=2,C=1,q=2`,
        deflateSync(Buffer.alloc(w * h * 3, color)).toString("base64"),
      ),
    );

  const expectColumn = (send: string, color: number) => {
    const rgba = Buffer.alloc(8 * 32 * 4, Buffer.from([color, color, color, 255]));
    expect(send).toContain("f=32,s=8,v=32,");
    expect(send).toContain(`;${rgba.toString("base64")}\x1b`);
  };
  try {
    put(320, 144, 42);
    draw();
    await images.settled();
    expect(draw().send).toContain("f=32,s=16,v=32,");
    put(960, 576, 255);
    expect(draw()).toMatchObject({ send: "", draw: "", free: "" });
    // The viewer can resize before the replacement arrives.
    expectColumn(draw(1).send, 42);
    await images.settled();
    const replaced = draw(1);
    expectColumn(replaced.send, 255);
    expect(replaced.draw).toContain("a=p,");
    expect(replaced.free).toContain("a=d,d=I,");
  } finally {
    child.destroy();
  }
});

test("an incoming source crop never exposes pixels outside the previous placement", async () => {
  const { child, images, draw } = replacementView(2);
  const put = (payload: string, crop: string) =>
    child.feed(command(`a=T,i=71,c=2,r=1,C=1,f=24,s=2,v=1,q=2${crop}`, payload));

  try {
    for (const next of [",x=1,w=1", ""]) {
      // Only the red half of this red and green picture was ever placed.
      put("/wAAAP8A", ",x=0,w=1");
      draw();
      await images.settled();
      expect(draw().send).toContain(";" + Buffer.alloc(32, Buffer.from([255, 0, 0, 255])).toString("base64"));
      put("AAD/AAD/", next);
      expect(draw()).toMatchObject({ send: "", draw: "", free: "" });
      await images.settled();
      expect(draw().send).toContain(";AAD/");
    }
  } finally {
    child.destroy();
  }
});

test("scrolling a replacement keeps each displayed source region with its picture", async () => {
  const { child, images, draw } = replacementView();
  const put = (data: string, named: boolean, first: number) =>
    child.feed(
      command("a=t,i=71,f=24,s=2,v=1,q=2", data) +
        "\x1b[2;1H" +
        command(`a=p,i=71,p=${named ? 5 : 0},c=2,r=1,C=1,x=${first},w=1,q=2`) +
        "\x1b[3;1H" +
        command(`a=p,i=71,p=${named ? 6 : 0},c=2,r=1,C=1,x=${1 - first},w=1,q=2`),
    );

  try {
    for (const named of [false, true]) {
      put("/wAAAP8A", named, 0);
      draw();
      await images.settled();
      const first = draw();
      const idAt = (commands: string, row: number) =>
        new RegExp(`\\x1b\\[${row};1H\\x1b_Ga=p,i=(\\d+)`).exec(commands)?.[1];
      const red = idAt(first.draw, 2),
        green = idAt(first.draw, 3);
      expect(red).toBeDefined();
      expect(green).toBeDefined();
      expect(red).not.toBe(green);
      // A named placement can also change its source crop while scrolling.
      put("AAD/AAD/", named, named ? 1 : 0);
      child.feed("\x1b[5;1H\n");
      const scrolled = draw();
      expect(scrolled.free).toBe("");
      expect(scrolled.send).toBe("");
      expect(idAt(scrolled.draw, 1)).toBe(red);
      expect(idAt(scrolled.draw, 2)).toBe(green);
      await images.settled();
      expect(draw().send).toContain(";AAD/");
    }
  } finally {
    child.destroy();
  }
});

test("Kitty probes validate the entire PNG without touching a stored or in-flight image", () =>
  using(t => {
    const pending = () => t.native({ op: "takePending" });
    const invalid = Buffer.from(png, "base64").subarray(0, 33).toString("base64");
    t.feed(red + command("a=T,f=100,i=72,p=8,c=4,r=1,m=1,C=1", png.slice(0, 32)));
    expect(pending()).toBe("");
    t.feed(command("a=q,i=71,f=100", png));
    expect(pending()).toBe(command("i=71", "OK"));
    t.feed(command("a=q,i=71,f=100", invalid));
    expect(pending()).toContain("i=71;EINVAL");
    expect(pictures(t).map(p => p.image.format)).toEqual([24]);
    t.feed(command("m=0", png.slice(32)));
    expect(pending()).toBe(command("i=72,p=8", "OK"));
    const image = pictures(t).find(p => p.image.format === 100)!.image;
    expect(t.native({ op: "image", text: image.id })).toBe(png);
    t.feed(command("a=t,i=73,f=100", invalid));
    expect(pending()).toContain("i=73;EINVAL");
    t.feed(command("a=T,I=9,f=100,c=1,r=1,C=1", png));
    expect(pending()).toMatch(/i=\d+,I=9;OK/);
    expect(pictures(t)).toHaveLength(3);
  }));

test("a zlib payload the size of its raw pixels cannot look like raw RGB to an older viewer", () =>
  using(t => {
    const data = "eJz7/58BDgAW9QH/";
    t.feed(command("a=T,f=24,s=4,v=1,o=z,i=71,c=4,r=1,C=1", data));
    const { image } = pictures(t)[0];
    expect(image.bytes).toBe(image.width * image.height * 3);
    expect(image.format).toBe(24 | 0x80);
    expect(t.native({ op: "image", text: image.id })).toBe(data);
  }));

test("the host receives the original payload on whole cells and exact pixels on partial cells", async () => {
  const child = Terminal.create(20, 5),
    host = Terminal.create(20, 5),
    images = new Images(() => {}),
    store = new hostImages.Store(),
    cell = { width: 8, height: 16 };
  const draw = (width: number) => {
    images.begin();
    images.draw(store.frame(cell), pictures(child), new Rect(0, 0, width, 5), cell, read(child));
    images.end();
    const writes = store.present();
    host.feed(writes.send + writes.draw + writes.free);
    return writes;
  };
  try {
    for (const [format, bytes] of [
      [100, Buffer.from(png, "base64")],
      [24, Buffer.from([255, 255, 255])],
      [32, Buffer.from([255, 255, 255, 255])],
    ] as const) {
      for (const zlib of [false, true]) {
        const data = (zlib ? deflateSync(bytes) : bytes).toString("base64");
        const keys = `a=T,i=71,f=${format},s=1,v=1,c=4,r=2,z=-1,C=1,q=2${zlib ? ",o=z" : ""}`;
        child.feed(command(keys, data));
        const image = pictures(child)[0].image;
        expect(image).toMatchObject({ width: 1, height: 1, format: zlib ? format | 0x80 : format });
        expect(child.native({ op: "image", text: image.id })).toBe(data);
        draw(20);
        await images.settled();
        const full = draw(20);
        expect(full.send).toContain(`a=t,t=d,f=${format},`);
        expect(full.send).toContain(`;${data}\x1b`);
        expect(full.send.includes("o=z")).toBe(zlib);
        expect(full.send).not.toContain("i=71,");
        expect(full.draw).toContain(",c=4,r=2,z=-1,");
        expect(pictures(host)).toMatchObject([{ width: 4, height: 2, z: -1 }]);
        child.feed(command(keys + ",X=3,Y=2", data));
        draw(2);
        await images.settled();
        const crop = draw(2);
        expect(crop.send).toContain("f=32,s=13,v=30,");
        const cropped = pictures(host)[0];
        expect(cropped).toMatchObject({ x: 3 / 8, y: 2 / 16, width: 13 / 8, height: 30 / 16 });
        expect(host.native({ op: "image", text: cropped.image.id })).toBe(
          Buffer.alloc(13 * 30 * 4, 255).toString("base64"),
        );
      }
    }
  } finally {
    child.destroy();
    host.destroy();
  }
});
