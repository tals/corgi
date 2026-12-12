import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as palette from "../src/palette";
import * as video from "./ghostty_video";

describe("keep", () => {
  test("keeps every frame a script ran and cuts the time between to hold, leading into the next", () => {
    const kept = video.keep(
      0,
      99,
      [
        [0, 9],
        [90, 99],
      ],
      10,
      3,
    );
    expect(kept).toEqual([...Array(10).keys(), ...[10, 11, 12, 13, 14, 15, 16], 87, 88, 89, ...range(90, 100)]);
  });

  test("keeps a short pause between scripts whole", () => {
    expect(
      video.keep(
        0,
        19,
        [
          [0, 9],
          [15, 19],
        ],
        10,
        3,
      ),
    ).toEqual(range(0, 20));
  });

  test("ends on hold frames after the last script", () => {
    expect(video.keep(0, 49, [[0, 4]], 10, 3)).toEqual(range(0, 15));
  });
});

describe("timeline", () => {
  // 10 fps held 0.3 s at each end, over frames kept at 1000, 1100 … 1400 ms.
  const screen: video.Screen = {
    socket: "",
    width: 80,
    height: 40,
    cols: 8,
    rows: 2,
    cell: [10, 20],
    padding: [0, 0],
    wait: 5,
    idle: 0.3,
    fps: 10,
  };
  const times = [1000, 1000, 1000, 1000, 1100, 1200, 1300, 1400, 1400, 1400, 1400];

  test("puts a moment on the kept frame showing it, between the holds", () => {
    const take: video.Take = {
      from: 1000,
      to: 1400,
      scripts: [[1000, 1400]],
      pointer: [],
      shapes: [],
      steps: [],
      opens: [],
      paces: [],
      keys: [1000, 1250, 1400].map(t => ({ t, kind: "key", value: "esc" })),
    };
    const { events } = video.timeline(take, times, 10, screen, "demo.mp4");
    expect(events.map(e => e.t)).toEqual([0.3, 0.5, 0.7]);
  });

  test("starts with where the pointer rested as the take began", () => {
    const take: video.Take = {
      from: 1000,
      to: 1400,
      scripts: [[1000, 1400]],
      pointer: [
        { t: 900, x: 40, y: 20, action: "move" },
        { t: 1200, x: 50, y: 20, action: "move" },
      ],
      shapes: [],
      steps: [],
      opens: [],
      paces: [],
      keys: [],
    };
    const { events } = video.timeline(take, times, 10, screen, "demo.mp4");
    expect(events).toEqual([
      { t: 0.3, type: "move", x: 40, y: 20 },
      { t: 0.5, type: "move", x: 50, y: 20 },
    ]);
  });
});

const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);

test("a speed command takes a speed from 1 to 1000 and top or bottom, or reset", () => {
  expect([["4"], ["x2.5"], ["1"], ["016", "top"], ["8", "bottom"], ["reset"], ["1000"]].map(video.paceOf)).toEqual([
    { speed: 4, place: "bottom" },
    { speed: 2.5, place: "bottom" },
    { speed: 1, place: "bottom" },
    { speed: 16, place: "top" },
    { speed: 8, place: "bottom" },
    { speed: 1, place: "bottom" },
    { speed: 1000, place: "bottom" },
  ]);
  const wrong = [
    [],
    ["0.5"],
    ["0"],
    ["x"],
    ["4."],
    [".5"],
    ["1e3"],
    ["-2"],
    ["fast"],
    ["1001"],
    ["4", "left"],
    ["4", "top", "x"],
  ];
  expect([...wrong, ["reset", "top"]].map(video.paceOf)).toEqual(Array(wrong.length + 1).fill(null));
});

test("the pace at a time is the last speed command at or before it", () => {
  const paces: video.PaceEvent[] = [
    { t: 10, speed: 4, place: "top" },
    { t: 20, speed: 1, place: "bottom" },
  ];
  expect([5, 10, 15, 20, 30].map(t => video.paceAt(paces, t).speed)).toEqual([1, 4, 4, 1, 1]);
  expect(video.paceAt(paces, 12).place).toBe("top");
});

test("a take ends on the last frame at or before record stop, which the recorder wrote", () => {
  // Frames every 100 ms from 1000: a stop at 1590 is past frame 5, before frame 6.
  expect(video.takeFrames(1040, 1590, 1000, 10)).toEqual([0, 5]);
  expect(video.takeFrames(1060, 1600, 1000, 10)).toEqual([1, 6]);
  expect(video.takeFrames(1500, 1500, 1000, 10)).toEqual([5, 5]);
  // A stop right on a frame keeps it: 4100 ms at 30 fps is frame 123.
  expect(video.takeFrames(1000, 5100, 1000, 30)).toEqual([0, 123]);
  // At every whole millisecond, the last frame is the last tick ghostty_record.ts writes.
  for (const fps of [15, 30, 60]) {
    let tick = 0;
    for (const ms of range(0, 3000)) {
      while (((tick + 1) * 1000) / fps <= ms) tick++;
      expect(video.takeFrames(0, ms, 0, fps)[1]).toBe(tick);
    }
  }
});

test.skipIf(!Bun.which("ffmpeg"))("a cut video's frames each get the overlay frame of their own number", () => {
  const dir = mkdtempSync(join(tmpdir(), "cut-filter-"));
  try {
    const fps = 30;
    // Matroska keeps milliseconds, as the recorder's file does.
    const raw = join(dir, "raw.mkv");
    const run = (args: string[]) => {
      const p = Bun.spawnSync(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", ...args]);
      if (p.exitCode) throw Error(p.stderr.toString());
      return p.stdout;
    };
    run(["-f", "lavfi", "-i", `testsrc=size=16x16:rate=${fps}`, "-t", "11", "-c:v", "libx264rgb", "-qp", "0", raw]);
    const [first, last, hold] = [7, 300, 30];
    const cut = video.cutFilter(first, last, ["not(between(n,100,180))", ""], hold, fps);
    const count = hold + (last - first + 1 - 81) + hold;
    // Each overlay frame's pixel says its number, in steps a color conversion can't blur.
    const tiles = new Uint8Array(count * 4);
    for (let k = 0; k < count; k++)
      tiles.set([(k % 16) * 16 + 8, ((k >> 4) % 16) * 16 + 8, (k >> 8) * 16 + 8, 255], k * 4);
    writeFileSync(join(dir, "tiles.rgba"), tiles);
    const out = run([
      ...["-i", raw, "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "1x1", "-framerate", String(fps)],
      ...[
        "-i",
        join(dir, "tiles.rgba"),
        "-filter_complex",
        `[0:v]${cut}[screen];[screen][1:v]overlay=format=gbrp:eof_action=pass,crop=1:1:0:0`,
      ],
      ...["-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
    ]);
    const shown = range(0, out.length / 3).map(
      i => (out[i * 3] >> 4) + ((out[i * 3 + 1] >> 4) << 4) + ((out[i * 3 + 2] >> 4) << 8),
    );
    expect(shown).toEqual(range(0, count));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("picks", () => {
  test("shows every kept frame at speed 1", () => {
    expect(video.picks(Array(5).fill(1))).toEqual(range(0, 5));
  });

  test("shows every speed-th kept frame, and the last", () => {
    expect(video.picks(Array(10).fill(4))).toEqual([0, 4, 8, 9]);
    expect(video.picks(Array(9).fill(4))).toEqual([0, 4, 8]);
    expect(video.picks([4])).toEqual([0]);
  });

  test("steps 2 and 3 frames apart at speed 2.5", () => {
    expect(video.picks(Array(11).fill(2.5))).toEqual([0, 3, 5, 8, 10]);
    expect(video.picks(Array(1000).fill(2.5))).toHaveLength(400 + 1);
  });

  test("counts each run of a speed from its own first frame", () => {
    const speeds = [1, 1, 4, 4, 4, 4, 4, 1, 1, 2, 2, 2, 1];
    expect(video.picks(speeds)).toEqual([0, 1, 2, 6, 7, 8, 9, 11, 12]);
  });
});

describe("motion and curves", () => {
  test("curveOf parses presets, custom cubic-bezier, modifiers, updates and reset", () => {
    expect(video.curveOf(["natural"])).toEqual({ preset: "natural" });
    expect(video.curveOf(["gentle", "arc", "-28", "tempo", "1.2"])).toEqual({
      preset: "gentle",
      arc: -28,
      tempo: 1.2,
    });
    expect(video.curveOf(["snappy", "ms", "400"])).toEqual({ preset: "snappy", ms: 400 });
    expect(video.curveOf(["direct", "arc", "0"])).toEqual({ preset: "direct", arc: 0 });
    expect(video.curveOf(["0.22", "1", "0.36", "1"])).toEqual({
      preset: "natural",
      bezier: [0.22, 1, 0.36, 1],
    });
    expect(video.curveOf(["0.22", "1.08", "0.36", "1", "arc", "25", "ms", "500"])).toEqual({
      preset: "natural",
      bezier: [0.22, 1.08, 0.36, 1],
      arc: 25,
      ms: 500,
    });
    const base: video.Motion = { preset: "snappy", bezier: [0.2, 0.8, 0.3, 1], arc: 20, ms: 350 };
    expect(video.curveOf(["arc", "auto", "ms", "auto"], base)).toEqual({
      preset: "snappy",
      bezier: [0.2, 0.8, 0.3, 1],
    });
    expect(video.curveOf(["tempo", "0.75"], base)).toEqual({ ...base, tempo: 0.75 });
    expect(video.curveOf(["reset"], base)).toEqual({ preset: "natural" });
    const invalid = [
      [],
      ["reset", "arc", "10"],
      ["unknown"],
      ["-0.1", "0", "0.5", "1"],
      ["0.2", "0", "1.2", "1"],
      ["0.2", "0", "0.5"],
      ["natural", "arc", "300"],
      ["natural", "tempo", "0.1"],
      ["natural", "ms", "10"],
      ["natural", "bogus", "1"],
    ];
    expect(invalid.map(args => video.curveOf(args))).toEqual(Array(invalid.length).fill(null));
  });

  test("cubicBezier matches endpoints, linear diagonal, ease-out front-loading and overshoot", () => {
    const linear = video.cubicBezier(0.25, 0.25, 0.75, 0.75);
    expect(linear(0)).toBe(0);
    expect(linear(0.5)).toBeCloseTo(0.5, 5);
    expect(linear(1)).toBe(1);
    const easeOut = video.cubicBezier(0.22, 1, 0.36, 1);
    expect(easeOut(0.25)).toBeGreaterThan(0.5);
    expect(easeOut(0.5)).toBeGreaterThan(0.8);
    const over = video.cubicBezier(0.2, 1.25, 0.3, 1.15);
    expect(over(0.5)).toBeGreaterThan(1);
    expect(over(1)).toBe(1);
  });

  test("a glide skips zero distance, follows Fitts's Law pacing and arcs naturally with variation", () => {
    expect(video.glide([10, 20], [10, 20])).toEqual([]);
    expect(video.glide([10, 20], [11, 20])).toEqual([]);
    const near = video.glide([0, 0], [50, 0]),
      far = video.glide([0, 0], [700, 0]),
      drag = video.glide([0, 0], [120, 0], true);
    expect(near.at(-1)).toEqual([video.glideDuration([0, 0], [50, 0]), 50, 0]);
    expect(near.at(-1)![0]).toBeLessThan(260);
    expect(far.at(-1)).toEqual([video.glideDuration([0, 0], [700, 0]), 700, 0]);
    expect(far.at(-1)![0]).toBeGreaterThan(500);
    expect(far.at(-1)![0]).toBeLessThan(720);
    // Drags are steadier and never overshoot the target.
    expect(drag.at(-1)![0]).toBeGreaterThanOrEqual(400);
    expect(Math.max(...drag.map(([, x]) => x))).toBeLessThanOrEqual(120.001);
    // Asymmetric cubic arc peaks before the midpoint and lands back on y=0.
    const earlyLat = Math.abs(far[Math.floor(far.length * 0.32)][2]);
    const lateLat = Math.abs(far[Math.floor(far.length * 0.85)][2]);
    expect(earlyLat).toBeGreaterThan(5);
    expect(earlyLat).toBeGreaterThan(lateLat);
    // Distinct endpoints vary arc side or magnitude rather than cloning one symmetric curve.
    const signs = new Set(
      range(0, 12).map(i =>
        Math.sign(video.glidePoint([10 + i * 37, 20 + i * 19], [420 + i * 13, 20 + i * 19], 0.35)[1] - (20 + i * 19)),
      ),
    );
    expect(signs.has(1) && signs.has(-1)).toBe(true);
  });

  test("presets, custom bezier, explicit signed arc and ms override work cleanly", () => {
    const snappyMs = video.glideDuration([0, 0], [400, 0], false, { preset: "snappy" });
    const naturalMs = video.glideDuration([0, 0], [400, 0], false, { preset: "natural" });
    const gentleMs = video.glideDuration([0, 0], [400, 0], false, { preset: "gentle" });
    expect(snappyMs).toBeLessThan(naturalMs);
    expect(naturalMs).toBeLessThan(gentleMs);
    // Direct preset moves in a straight line with zero lateral deviation.
    const directMid = video.glidePoint([0, 0], [400, 0], 0.4, false, { preset: "direct" });
    expect(directMid[1]).toBe(0);
    // Explicit signed arc bows in opposite directions for + and -, and 0 is straight.
    const pos = video.glidePoint([0, 0], [400, 0], 0.38, false, { preset: "natural", arc: 30 });
    const neg = video.glidePoint([0, 0], [400, 0], 0.38, false, { preset: "natural", arc: -30 });
    const flat = video.glidePoint([0, 0], [400, 0], 0.38, false, { preset: "natural", arc: 0 });
    expect(pos[1]).toBeGreaterThan(22);
    expect(neg[1]).toBeLessThan(-22);
    expect(pos[1]).toBeCloseTo(-neg[1], 5);
    expect(flat[1]).toBe(0);
    // Custom bezier and explicit ms duration are honored verbatim.
    const custom: video.Motion = { preset: "natural", bezier: [0.22, 1, 0.36, 1], arc: 0, ms: 480 };
    expect(video.glideDuration([0, 0], [400, 0], false, custom)).toBe(480);
    expect(video.glidePoint([0, 0], [400, 0], 0.25, false, custom)[0]).toBeGreaterThan(220);
  });

  test("cellTarget varies subtly inside the cell and stays exact when requested", () => {
    const screen: video.Screen = {
      socket: "",
      width: 200,
      height: 100,
      cols: 20,
      rows: 5,
      cell: [10, 20],
      padding: [0, 0],
      wait: 5,
      idle: 0.6,
      fps: 60,
    };
    const [cx, cy] = video.cellCenter(screen, 5, 3);
    expect(video.cellTarget(screen, 5, 3, 1, true)).toEqual([cx, cy]);
    const targets = range(1, 10).map(seed => video.cellTarget(screen, 5, 3, seed, false));
    for (const [x, y] of targets) {
      expect(Math.abs(x - cx)).toBeLessThan(screen.cell[0] * 0.3);
      expect(Math.abs(y - cy)).toBeLessThan(screen.cell[1] * 0.25);
    }
    expect(new Set(targets.map(([x]) => Math.round(x * 10))).size).toBeGreaterThan(3);
  });

  test("glidePath sweeps continuously through intermediate waypoints without stopping", () => {
    const waypoints: [number, number][] = [
      [0, 0],
      [200, 120],
      [400, 0],
    ];
    const sampler = video.pathSampler(waypoints, false, { preset: "natural", bezier: [0, 0, 1, 1], ms: 480 })!;
    expect(sampler.ms).toBe(480);
    // The arc-length-parameterized Catmull-Rom spline passes directly through the symmetric middle waypoint at k=0.5.
    const [mx, my] = sampler.at(0.5);
    expect(Math.hypot(mx - 200, my - 120)).toBeLessThan(0.5);
    const pts = video.glidePath(waypoints, false, { preset: "natural", ms: 480 });
    expect(pts.at(-1)).toEqual([480, 400, 0]);
    // Maintains healthy speed through the bend (no stop at intermediate waypoint).
    const closest = pts.reduce((best, p) =>
      Math.hypot(p[1] - 200, p[2] - 120) < Math.hypot(best[1] - 200, best[2] - 120) ? p : best,
    );
    const midIdx = pts.indexOf(closest);
    const speedAtBend = Math.hypot(pts[midIdx][1] - pts[midIdx - 1][1], pts[midIdx][2] - pts[midIdx - 1][2]);
    expect(speedAtBend).toBeGreaterThan(5);
  });
});

test("cursor names map to the shapes drawn", () => {
  expect(
    ["default", "pointer", "grab", "grabbing", "text", "ew-resize", "row-resize", "move", "wait", null].map(
      video.shapeOf,
    ),
  ).toEqual(["arrow", "hand", "hand", "grab", "text", "ew", "ns", "move", "arrow", "arrow"]);
});

describe("the pointer over time", () => {
  const moves: video.PointerEvent[] = [
    { t: 1000, x: 0, y: 0, action: "move" },
    { t: 1016, x: 16, y: 0, action: "move" },
    { t: 2000, x: 16, y: 0, action: "press" },
  ];

  test("is partway between two steps of a glide, and still between moves", () => {
    expect(video.positionAt(moves, 999)).toBeNull();
    expect(video.positionAt(moves, 1008)).toEqual([8, 0]);
    expect(video.positionAt(moves, 1500)).toEqual([16, 0]);
  });

  test("keeps interpolating across a host hiccup during an active glide, and stays still at rest", () => {
    const active: video.PointerEvent[] = [
      { t: 1000, x: 0, y: 0, action: "move", moving: true },
      { t: 1120, x: 120, y: 0, action: "move", moving: false },
      { t: 1140, x: 200, y: 0, action: "move", moving: false },
    ];
    expect(video.positionAt(active, 1060)).toEqual([60, 0]);
    expect(video.positionAt(active, 1130)).toEqual([120, 0]);
  });

  test("takes the shape X last reported", () => {
    const shapes = [
      { t: 1000, name: "default" },
      { t: 1500, name: "pointer" },
    ];
    expect([999, 1200, 1600].map(t => video.shapeAt(shapes, t))).toEqual(["arrow", "arrow", "hand"]);
  });
});

test("the arrow is black in a white outline", () => {
  const size = 64,
    rgba = new Uint8Array(size * size * 4);
  video.drawPointer(rgba, size, "arrow", 10, 10, 36);
  const pixel = (x: number, y: number) => [...rgba.subarray((y * size + x) * 4, (y * size + x) * 4 + 4)];
  // Inside the arrow, below and right of its tip: black.
  expect(pixel(13, 22)).toEqual([0, 0, 0, 255]);
  // Just left of its left edge: the white outline.
  const edge = pixel(9, 22);
  expect(edge[0]).toBeGreaterThan(200);
  expect(edge[3]).toBeGreaterThan(200);
  expect(pixel(60, 2)[3]).toBe(0);
});

test("the hand is white in a black outline", () => {
  const size = 64,
    rgba = new Uint8Array(size * size * 4);
  video.drawPointer(rgba, size, "hand", 20, 10, 36);
  const pixel = (x: number, y: number) => [...rgba.subarray((y * size + x) * 4, (y * size + x) * 4 + 4)];
  // Down the pointing finger: white.
  expect(pixel(20, 20)).toEqual([255, 255, 255, 255]);
  // Just left of the finger: the black outline.
  const edge = pixel(15, 20);
  expect(edge[0]).toBeLessThan(60);
  expect(edge[3]).toBeGreaterThan(200);
});

test("the grab cursor is white in a black outline", () => {
  const size = 64,
    rgba = new Uint8Array(size * size * 4);
  video.drawPointer(rgba, size, "grab", 32, 32, 36);
  const pixel = (x: number, y: number) => [...rgba.subarray((y * size + x) * 4, (y * size + x) * 4 + 4)];
  // Inside the gripped palm: white.
  expect(pixel(32, 36)).toEqual([255, 255, 255, 255]);
  // Transparent well outside the cursor.
  expect(pixel(2, 2)[3]).toBe(0);
});

test("a video's frames keep the times they were grabbed at, sped up or not", () => {
  const paces: video.PaceEvent[] = [
    { t: 20, speed: 2, place: "top" },
    { t: 60, speed: 1, place: "bottom" },
  ];
  const times = range(0, 8).map(i => i * 10);
  const frames = video.shownFrames(times, paces, 2);
  expect(frames.map(frame => frame.t)).toEqual([0, 0, 0, 10, 20, 40, 60, 70, 70, 70]);
  expect(frames.map(frame => frame.speed)).toEqual([1, 1, 1, 1, 2, 2, 1, 1, 1, 1]);
  expect(frames[4].place).toBe("top");
});

describe("pointerTiles", () => {
  const frame = 1000 / video.FPS;
  const glideRight: video.PointerEvent[] = Array.from({ length: 30 }, (_, i) => ({
    t: 1000 + i * 16,
    x: 20 + i * 10,
    y: 20,
    action: "move",
  }));
  const take = (pointer: video.PointerEvent[]): video.Take => ({
    from: 0,
    to: 5000,
    scripts: [],
    pointer,
    shapes: [],
    keys: [],
    opens: [],
    steps: [],
    paces: [],
  });
  const times = (from: number, count: number) => Array.from({ length: count }, (_, i) => from + i * frame);
  const opaque = (tile: Uint8Array) => tile.reduce((n, v, i) => n + (i % 4 === 3 && v > 128 ? 1 : 0), 0);

  test("shows nothing before the pointer first moves", () => {
    const pointer = video.pointerTiles(take(glideRight), times(900, 3), 1, 20);
    expect([0, 1, 2].every(i => opaque(pointer.frame(i)) === 0)).toBe(true);
  });

  test("keeps a steady natural size while moving by default, and supports opt-in growth", () => {
    const steady = video.pointerTiles(take(glideRight), times(1000, 90), 1, 20);
    // Moving vs resting stays at 1.0x (within sub-pixel antialiasing tolerance), never ballooning.
    expect(Math.abs(opaque(steady.frame(25)) - opaque(steady.frame(89))) / opaque(steady.frame(89))).toBeLessThan(0.05);
    const grown = video.pointerTiles(take(glideRight), times(1000, 90), 1, 20, video.FPS, [], { grow: 1.1 });
    const [moving, resting] = [opaque(grown.frame(25)), opaque(grown.frame(89))];
    expect(moving).toBeGreaterThan(resting * 1.1);
    expect(opaque(grown.frame(0))).toBeLessThan(moving);
  });

  test("aligns in-take pointer and shape events by pointerLag without hiding the resting cursor", () => {
    const lagged: video.Take = {
      ...take([
        { t: 900, x: 20, y: 20, action: "move", moving: false },
        { t: 1000, x: 20, y: 20, action: "move", moving: true },
        { t: 1100, x: 120, y: 20, action: "move", moving: false },
      ]),
      from: 1000,
      to: 1200,
      pointerLag: 30,
    };
    const tiles = video.pointerTiles(lagged, [1000, 1020, 1030, 1080, 1130], 1, 20);
    // At t=1000 and t=1020 (before 1000 + 30ms lag), pointer still rests at x=20.
    expect(tiles.x[0]).toBe(20 - tiles.size / 2);
    expect(tiles.x[1]).toBe(20 - tiles.size / 2);
    // At t=1080 (50ms into the 100ms glide after lag), pointer is halfway at x=70.
    expect(tiles.x[3]).toBe(70 - tiles.size / 2);
    // At t=1130, pointer arrives at x=120.
    expect(tiles.x[4]).toBe(120 - tiles.size / 2);
  });

  test("leaves a ring where a button went down, and places each tile over the pointer", () => {
    const pressed: video.PointerEvent[] = [{ t: 1000, x: 40, y: 40, action: "press" }];
    const { frame, x, y, size } = video.pointerTiles(take(pressed), times(1000, 40), 1, 20);
    expect(opaque(frame(10))).toBeGreaterThan(opaque(frame(39)));
    expect([x[0], y[0]]).toEqual([40 - size / 2, 40 - size / 2]);
  });

  test("finishes an active press ring during the closing hold instead of freezing it", () => {
    const pressed: video.PointerEvent[] = [
      { t: 1000, x: 40, y: 40, action: "move" },
      { t: 1100, x: 40, y: 40, action: "press" },
    ];
    // Video plays 1000..1100 then holds 1100 for 35 frames (~583 ms at 60 fps).
    const at = [...times(1000, 7), ...Array(35).fill(1100)];
    const tiles = video.pointerTiles(take(pressed), at, 1, 20);
    expect(opaque(tiles.frame(12))).toBeGreaterThan(opaque(tiles.frame(41)));
  });

  test("finishes a pointerLag-delayed final glide during the closing hold", () => {
    const glide: video.PointerEvent[] = [
      { t: 1000, x: 20, y: 20, action: "move", moving: true },
      { t: 1100, x: 120, y: 20, action: "move", moving: false },
    ];
    // Last kept frame is 1100 ms; 40 ms lag shifts arrival to 1140 ms (3 frames into hold).
    const at = [...times(1000, 7), ...Array(10).fill(1100)];
    const tiles = video.pointerTiles({ ...take(glide), from: 1000, to: 1100, pointerLag: 40 }, at, 1, 20);
    expect(tiles.x[6]).toBeLessThan(tiles.x.at(-1)!);
    expect(tiles.x.at(-1)).toBe(120 - tiles.size / 2);
  });

  test("renders a pointerLag-delayed final press ring during the closing hold", () => {
    const pressed: video.PointerEvent[] = [
      { t: 1000, x: 50, y: 50, action: "move", moving: false },
      { t: 1090, x: 50, y: 50, action: "press", button: "left", moving: false },
      { t: 1100, x: 50, y: 50, action: "release", button: "left", moving: false },
    ];
    // Press at 1090 + 30ms lag = 1120ms (> last source time 1100ms), during the closing hold.
    const at = [...times(1000, 7), ...Array(35).fill(1100)];
    const tiles = video.pointerTiles({ ...take(pressed), from: 1000, to: 1100, pointerLag: 30 }, at, 1, 20);
    // Ring appears shortly into the closing hold (frame 12 is ~1200ms) and fades by the end (frame 41).
    expect(opaque(tiles.frame(12))).toBeGreaterThan(opaque(tiles.frame(41)));
  });

  // Frames four apart: a speed-up of 4, or cuts at real time.
  const strided = (from: number, count: number) => Array.from({ length: count }, (_, i) => from + i * 4 * frame);

  test("supports opt-in growth in a speed-up, whose frames are a stride apart", () => {
    const fast = video.pointerTiles(take(glideRight), strided(1000, 30), 1, 20, video.FPS, Array(30).fill(4), {
      grow: 1.1,
    });
    expect(opaque(fast.frame(6))).toBeGreaterThan(opaque(fast.frame(29)) * 1.1);
    const cut = video.pointerTiles(take(glideRight), strided(1000, 30), 1, 20, video.FPS, [], { grow: 1.1 });
    expect(opaque(cut.frame(6))).toBe(opaque(cut.frame(29)));
  });

  test("keeps a press's ring moving on when the speed changes", () => {
    const pressed: video.PointerEvent[] = [{ t: 1000, x: 40, y: 40, action: "press" }];
    // 40 frames at real time, by when the ring is gone, then 40 at 8x.
    const at = [...times(1000, 40), ...range(1, 41).map(i => 1000 + (39 + 8 * i) * frame)];
    const speeds = [...Array(40).fill(1), ...Array(40).fill(8)];
    const tiles = video.pointerTiles(take(pressed), at, 1, 20, video.FPS, speeds);
    expect(opaque(tiles.frame(41))).toBe(opaque(tiles.frame(79)));
  });

  test("ages a press's ring at the video's pace on leaving a speed-up", () => {
    const pressed: video.PointerEvent[] = [{ t: 1000, x: 40, y: 40, action: "press" }];
    // 5 frames at 40x, the first a press, then real time 41 frames of wall time on: the ring is still spreading.
    const at = [...range(0, 5).map(i => 1000 + 40 * i * frame), ...range(1, 31).map(i => 1000 + (200 + i) * frame)];
    const speeds = [...Array(5).fill(40), ...Array(30).fill(1)];
    const tiles = video.pointerTiles(take(pressed), at, 1, 20, video.FPS, speeds);
    expect(opaque(tiles.frame(5))).toBeGreaterThan(opaque(tiles.frame(34)));
  });

  test("plays a press's ring at the video's pace", () => {
    const pressed: video.PointerEvent[] = [{ t: 1000, x: 40, y: 40, action: "press" }];
    const [fast, real] = [4, 1].map(speed =>
      video.pointerTiles(take(pressed), strided(1000, 40), 1, 20, video.FPS, Array(40).fill(speed)),
    );
    const rest = opaque(real.frame(39));
    expect(opaque(fast.frame(10))).toBeGreaterThan(rest);
    expect(opaque(real.frame(10))).toBe(rest);
  });
});

test("elapsed says wall-clock time as +m:ss, or +h:mm:ss from an hour", () => {
  expect([0, 999, 1000, 61_500, 600_000, 3_600_000, 3_723_000].map(video.elapsed)).toEqual([
    "+0:00",
    "+0:00",
    "+0:01",
    "+1:01",
    "+10:00",
    "+1:00:00",
    "+1:02:03",
  ]);
});

test("typeset gives every digit one width", () => {
  const width = (text: string) => video.typeset(text, 0, 0, 20, 3).width;
  expect(width("+1:11")).toBe(width("+0:00"));
  expect(width("×1")).toBe(width("×4"));
  expect(width("×4")).toBeLessThan(width("×2.5"));
});

describe("badgeTiles", () => {
  const frame = 1000 / video.FPS;
  const size: [number, number] = [1200, 800];
  /** Frames at real time but for those from..to, at speed. */
  const take = (count: number, from: number, to: number, speed: number, place: video.Place = "bottom") => {
    const speeds = range(0, count).map(i => (i >= from && i <= to ? speed : 1));
    let t = 0;
    const times = speeds.map(s => (t += s * frame));
    return video.badgeTiles(times, speeds, Array(count).fill(place), 28, size);
  };
  /** Frames at real time but for the runs [from, to] at speed 8, at the bottom. */
  const take2 = (count: number, ...runs: [number, number][]) => {
    const speeds = range(0, count).map(i => (runs.some(([a, b]) => i >= a && i <= b) ? 8 : 1));
    let t = 0;
    const times = speeds.map(s => (t += s * frame));
    return video.badgeTiles(times, speeds, Array(count).fill("bottom"), 28, size);
  };
  const alpha = (tile: Uint8Array) => tile.reduce((n, v, i) => n + (i % 4 === 3 ? v : 0), 0);
  /** The middle row of the pill's opaque body. */
  const middle = (tile: Uint8Array, width: number) => {
    const rows = range(0, tile.length / 4 / width).filter(y => tile[(y * width + Math.floor(width / 2)) * 4 + 3] > 200);
    return rows[Math.floor(rows.length / 2)];
  };

  test("shows nothing at real time", () => {
    const badge = take(200, 60, 140, 4);
    expect([0, 59, 140 + 30, 199].map(i => alpha(badge.frame(i)))).toEqual([0, 0, 0, 0]);
  });

  test("rises in from below over its intro and sinks away after a reset", () => {
    const badge = take(200, 60, 140, 4);
    const settled = alpha(badge.frame(120));
    expect(alpha(badge.frame(60))).toBeLessThan(settled / 4);
    expect(middle(badge.frame(64), badge.width)).toBeGreaterThan(middle(badge.frame(120), badge.width));
    expect(middle(badge.frame(100), badge.width)).toBe(middle(badge.frame(120), badge.width));
    expect(alpha(badge.frame(100)) / settled).toBeCloseTo(1, 2);
    expect(alpha(badge.frame(145))).toBeLessThan(settled);
    expect(middle(badge.frame(150), badge.width)).toBeGreaterThan(middle(badge.frame(120), badge.width));
  });

  test("comes down from above at the top", () => {
    const [low, high] = (["bottom", "top"] as const).map(place => take(200, 60, 140, 4, place));
    expect(middle(high.frame(64), high.width)).toBeLessThan(middle(high.frame(120), high.width));
    expect(high.y[100]).toBeLessThan(size[1] / 2);
    expect(low.y[100]).toBeGreaterThan(size[1] / 2);
    expect(low.x).toBe(Math.round((size[0] - low.width) / 2));
  });

  test("moves to the other edge when a speed command asks, after sinking away", () => {
    const speeds = range(0, 300).map(i => (i >= 10 && i <= 290 ? 8 : 1));
    const places = range(0, 300).map((i): video.Place => (i > 150 ? "top" : "bottom"));
    let t = 0;
    const badge = video.badgeTiles(
      speeds.map(s => (t += s * frame)),
      speeds,
      places,
      28,
      size,
    );
    expect(badge.y[100]).toBeGreaterThan(size[1] / 2);
    // The bottom one sinks away before the top one comes down.
    expect(badge.y[155]).toBeGreaterThan(size[1] / 2);
    expect(badge.y[250]).toBeLessThan(size[1] / 2);
    expect(alpha(badge.frame(250))).toBeGreaterThan(0);
  });

  /** The badge's left side, where its label sits, as one number. */
  const leftSide = (badge: video.Badge, i: number) => {
    const tile = badge.frame(i);
    let n = 0;
    for (let p = 0; p < tile.length; p += 4) if ((p / 4) % badge.width < badge.width * 0.42) n += tile[p] * tile[p + 3];
    return n;
  };

  test("swaps in the next speed-up's texts when it starts while the badge sinks", () => {
    // Two runs two real-time frames apart: the badge stays up rather than sinking and rising again.
    const badge = take2(300, [10, 140], [143, 290]);
    const settled = alpha(badge.frame(120));
    for (const i of range(141, 165)) expect(alpha(badge.frame(i)) / settled).toBeGreaterThan(0.9);
    expect(new Set(badge.y.slice(100, 200)).size).toBe(1);
    // Mid-swap its texts are on their way; then it reads ×8 again, from +0:00.
    expect(leftSide(badge, 150)).not.toBe(leftSide(badge, 120));
    expect(leftSide(badge, 170)).toBe(leftSide(badge, 120));
  });

  test("rolls on from what shows when the speed changes again mid-roll", () => {
    // ×8, ×4 for six frames, then ×2: the label rolls through ×4 without snapping back to it.
    const speeds = range(0, 300).map(i => (i < 10 ? 1 : i <= 100 ? 8 : i <= 106 ? 4 : i <= 290 ? 2 : 1));
    let t = 0;
    const badge = video.badgeTiles(
      speeds.map(s => (t += s * frame)),
      speeds,
      Array(300).fill("bottom"),
      28,
      size,
    );
    const label = (i: number) => {
      const tile = badge.frame(i);
      return range(0, tile.length / 4)
        .filter(p => p % badge.width < badge.width * 0.42)
        .map(p => (tile[p * 4] * tile[p * 4 + 3]) / 255);
    };
    const moved = range(101, 127).map(i => {
      const [a, b] = [label(i - 1), label(i)];
      return a.reduce((sum, v, p) => sum + Math.abs(v - b[p]), 0);
    });
    // Each frame moves about as much as the one before: no snap, and no stop and start.
    const floor = Math.max(...moved) * 0.15;
    for (const i of range(1, moved.length))
      expect(Math.abs(moved[i] - moved[i - 1])).toBeLessThan(Math.max(moved[i], moved[i - 1]) / 2 + floor);
  });

  test("finishes rolling a new label while it sinks away", () => {
    // ×4 three frames before the reset, against a ×4 settled long before it.
    const make = (four: number) => {
      const speeds = range(0, 200).map(i => (i < 10 ? 1 : i < four ? 8 : i <= 103 ? 4 : 1));
      let t = 0;
      return video.badgeTiles(
        speeds.map(s => (t += s * frame)),
        speeds,
        Array(200).fill("bottom"),
        28,
        size,
      );
    };
    const [late, early] = [make(101), make(60)];
    // Its roll ends 18 frames after it began, while the badge is still sinking: then they read the same.
    expect(leftSide(late, 119)).toBe(leftSide(early, 119));
    expect(leftSide(late, 104)).not.toBe(leftSide(early, 104));
  });

  test("keeps rising, without a jump, when a short speed-up is followed by another", () => {
    // A three-frame run ends early in the rise; the next starts two frames later.
    const badge = take2(200, [10, 12], [15, 180]);
    /** How far down the badge sits, by its opacity. */
    const depth = (i: number) => {
      const tile = badge.frame(i);
      let [sum, weight] = [0, 0];
      for (let p = 3; p < tile.length; p += 4)
        [sum, weight] = [sum + Math.floor(p / 4 / badge.width) * tile[p], weight + tile[p]];
      return sum / weight;
    };
    for (const i of range(13, 45)) {
      expect(Math.abs(depth(i) - depth(i - 1))).toBeLessThan(12);
      expect(alpha(badge.frame(i)) / alpha(badge.frame(i - 1))).toBeLessThan(1.6);
    }
  });

  test("sinks away from wherever it had risen to", () => {
    // A run too short to finish rising, then nothing: no jump up before it sinks.
    const badge = take2(100, [10, 14]);
    for (const i of range(15, 30)) expect(alpha(badge.frame(i))).toBeLessThanOrEqual(alpha(badge.frame(i - 1)));
  });

  test("swaps its label when the speed changes", () => {
    const speeds = range(0, 300).map(i => (i < 10 ? 1 : i <= 100 ? 8 : i <= 290 ? 4 : 1));
    let t = 0;
    const badge = video.badgeTiles(
      speeds.map(s => (t += s * frame)),
      speeds,
      Array(300).fill("bottom"),
      28,
      size,
    );
    const [eight, four] = [leftSide(badge, 90), leftSide(badge, 200)];
    expect(eight).not.toBe(four);
    expect([eight, four]).not.toContain(leftSide(badge, 109));
    expect(leftSide(badge, 125)).toBe(four);
  });

  test("keeps its edge through a switch too short to show", () => {
    const speeds = range(0, 300).map(i => (i >= 10 && i <= 290 ? 8 : 1));
    const places = range(0, 300).map((i): video.Place => (i > 150 && i <= 158 ? "top" : "bottom"));
    let t = 0;
    const badge = video.badgeTiles(
      speeds.map(s => (t += s * frame)),
      speeds,
      places,
      28,
      size,
    );
    expect(range(100, 280).every(i => badge.y[i] > size[1] / 2)).toBe(true);
    const settled = alpha(badge.frame(120));
    expect(range(140, 280).every(i => alpha(badge.frame(i)) / settled > 0.95)).toBe(true);
  });

  test("redraws only when its clock or motion changes", () => {
    const badge = take(400, 10, 390, 2);
    // At 2x, the clock ticks every 30 frames once the intro is over.
    expect(badge.frame(101)).toBe(badge.frame(100));
    expect(badge.frame(200)).not.toBe(badge.frame(100));
  });
});

test("stack pipes layers as one, each under the last", () => {
  const solid = (width: number, height: number, value: number): video.Layer => {
    const rgba = new Uint8Array(width * height * 4).fill(value);
    return { width, height, count: 2, frame: () => rgba };
  };
  const both = video.stack([solid(2, 2, 1), solid(3, 1, 2)]);
  expect([both.width, both.height, both.tops]).toEqual([3, 3, [0, 2]]);
  const rows = [...both.frame(0)].filter((_, i) => i % 4 === 0);
  expect(rows).toEqual([1, 1, 0, 1, 1, 0, 2, 2, 2]);
  expect(both.frame(1)).toBe(both.frame(0));
});

test("perFrame says each frame's value by its time, in a balanced tree", () => {
  const edge = (frame: number) => ((frame - 0.5) / video.FPS).toFixed(5);
  expect(video.perFrame([-5, -5, 7, 0, 0, 9])).toBe(
    `if(lt(t,${edge(3)}),if(lt(t,${edge(2)}),-5,7),if(lt(t,${edge(5)}),0,9))`,
  );
  expect(video.perFrame([0, 0])).toBe("0");
  expect(video.perFrame([])).toBe("0");
  // Each if() adds two levels; 1000 runs nest about 20 deep, where a flat sum would nest 1000.
  let [depth, deepest] = [0, 0];
  for (const c of video.perFrame(Array.from({ length: 1000 }, (_, i) => i))) {
    depth += c === "(" ? 1 : c === ")" ? -1 : 0;
    deepest = Math.max(deepest, depth);
  }
  expect(deepest).toBeLessThan(25);
});

describe("highlightTiles", () => {
  const frame = 1000 / video.FPS;
  const times = (from: number, count: number) => Array.from({ length: count }, (_, i) => from + i * frame);
  const alpha = (tile: Uint8Array) => tile.reduce((n, v, i) => n + (i % 4 === 3 ? v : 0), 0);

  test("cellBox maps inclusive 1-based cell coordinates to pixel bounds", () => {
    const screen: video.Screen = {
      socket: "",
      width: 200,
      height: 100,
      cols: 20,
      rows: 5,
      cell: [10, 20],
      padding: [4, 2],
      wait: 5,
      idle: 0.6,
      fps: 60,
    };
    expect(video.cellBox(screen, 2, 3, 5, 4)).toEqual([14, 42, 54, 82]);
  });

  test("spotOf parses clear, multi-box dim/nodim spotlights, titles, subtitles and ms", () => {
    expect(video.spotOf(["clear"])).toEqual({ clear: true });
    expect(
      video.spotOf(["1,4,29,5", "1,10,29,11", "--", "Workspace bars", "Click to fold, or drag to reorder", "3600"]),
    ).toEqual({
      clear: false,
      dim: true,
      cells: [
        [1, 4, 29, 5],
        [1, 10, 29, 11],
      ],
      title: "Workspace bars",
      subtitle: "Click to fold, or drag to reorder",
      ms: 3600,
    });
    expect(video.spotOf(["nodim", "1,2,29,3", "--", "Layout menu"])).toEqual({
      clear: false,
      dim: false,
      cells: [[1, 2, 29, 3]],
      title: "Layout menu",
      ms: 3200,
    });
    expect(video.spotOf(["1,4,29,5", "2400"])).toEqual({
      clear: false,
      dim: true,
      cells: [[1, 4, 29, 5]],
      ms: 2400,
    });
    const invalid = [
      [],
      ["clear", "extra"],
      ["dim"],
      ["1,2,3"],
      ["0,1,2,3"],
      ["1,2,3,4", "--"],
      ["1,2,3,4", "--", "a", "b", "c"],
      ["1,2,3,4", "--", "Title", "0"],
    ];
    expect(invalid.map(video.spotOf)).toEqual(Array(invalid.length).fill(null));
  });

  test("fades a rounded accent frame in, holds it steady, and fades it out", () => {
    const layer = video.highlightTiles(
      [{ t: 1000, end: 1500, box: [10, 10, 70, 40] }],
      times(900, 60),
      1,
      [200, 100],
      video.FPS,
    )!;
    expect(layer).not.toBeNull();
    // Before start: empty.
    expect(alpha(layer.frame(0))).toBe(0);
    // Mid-fade-in (t=1050, frame 9) is softer than fully faded-in (t=1250, frame 21).
    expect(alpha(layer.frame(9))).toBeGreaterThan(0);
    expect(alpha(layer.frame(21))).toBeGreaterThan(alpha(layer.frame(9)));
    // Steady frames reuse the cached tile.
    expect(layer.frame(25)).toBe(layer.frame(21));
    // After end + fadeOut (t=1800, frame 54): empty again.
    expect(alpha(layer.frame(54))).toBe(0);
  });

  test("renders multi-box dim spotlight with rounded cutouts, orthogonal bus rail and side card", () => {
    const [w, h] = [640, 360];
    const layer = video.highlightTiles(
      [
        {
          t: 1000,
          end: 2000,
          boxes: [
            [10, 40, 150, 80],
            [10, 160, 150, 200],
          ],
          dim: true,
          title: "Workspace bars",
          subtitle: "Fold or drag to reorder",
        },
      ],
      times(900, 40),
      1,
      [w, h],
      video.FPS,
    )!;
    expect(layer.width).toBe(w);
    expect(layer.height).toBe(h);
    const tile = layer.frame(25); // t = 1317 ms (fully faded in)
    expect([layer.x[25], layer.y[25]]).toEqual([0, 0]);
    const pixel = (px: number, py: number) => [...tile.subarray((py * w + px) * 4, (py * w + px) * 4 + 4)];
    // Outside boxes and card: faded bg veil at 55% alpha.
    const dimmed = pixel(580, 330);
    expect(dimmed.slice(0, 3)).toEqual(palette.fade(palette.fade(palette.colors.bg)));
    expect(dimmed[3]).toBeGreaterThan(130);
    expect(dimmed[3]).toBeLessThan(150);
    // Inside both highlighted boxes: dimmed veil is cut out (only faint ~0.04 mint tint remains).
    expect(pixel(80, 60)[3]).toBeLessThan(20);
    expect(pixel(80, 180)[3]).toBeLessThan(20);
    // Shared vertical bus rail at x = maxRight(152) + stubGap(18) = 170 between midYs 60 and 180 is mint #7bf1a8.
    const bus = pixel(170, 120);
    expect(bus[0]).toBeGreaterThan(100);
    expect(bus[1]).toBeGreaterThan(220);
    expect(bus[2]).toBeGreaterThan(145);
    expect(bus[3]).toBeGreaterThan(220);
    // Horizontal branch into the card at y = 120, x = 180 is also mint #7bf1a8.
    const branch = pixel(180, 120);
    expect(branch[1]).toBeGreaterThan(220);
    // Dark Corgi surface card to the right of the branch (x = 192 + pad).
    const cardInside = pixel(200, 120);
    expect(cardInside[3]).toBeGreaterThan(230);
  });

  test("places card below a wide box with a vertical mint rail when there is no room on the right", () => {
    const [w, h] = [640, 360];
    const layer = video.highlightTiles(
      [
        {
          t: 1000,
          end: 2000,
          boxes: [[80, 30, 610, 150]],
          dim: true,
          title: "Worktree manager",
          subtitle: "Inspect branches",
        },
      ],
      times(900, 40),
      1,
      [w, h],
      video.FPS,
    )!;
    const tile = layer.frame(25);
    const pixel = (px: number, py: number) => [...tile.subarray((py * w + px) * 4, (py * w + px) * 4 + 4)];
    // Vertical rail from box bottom (152) to card top (178) at midX = 345 is crisp mint #7bf1a8.
    const rail = pixel(345, 165);
    expect(rail[1]).toBeGreaterThan(220);
    expect(rail[3]).toBeGreaterThan(220);
    // Card sits cleanly below the rail around y = 195.
    const card = pixel(345, 195);
    expect(card[3]).toBeGreaterThan(230);
  });

  test("rasterizeFallbackText renders visible colored text and wraps when maxWidth is narrow", () => {
    const one = video.rasterizeFallbackText("Workspace bars", "#7bf1a8", 18, true, 0);
    const wrapped = video.rasterizeFallbackText("Workspace bars", "#7bf1a8", 18, false, 100);
    let mint = 0;
    for (let i = 0; i < one.rgba.length; i += 4) if (one.rgba[i + 3] > 0 && one.rgba[i + 1] > 200) mint++;
    expect(mint).toBeGreaterThan(50);
    expect(wrapped.height).toBeGreaterThan(one.height);
    // Oversized single word (e.g. a branch name or URL) breaks to stay within maxWidth.
    const longWord = video.rasterizeFallbackText(
      "tools/ghostty-natural-motion-very-long-label",
      "#7bf1a8",
      18,
      false,
      120,
    );
    expect(longWord.width).toBeLessThanOrEqual(120);
    expect(longWord.height).toBeGreaterThan(one.height);
    // Astral code points count as one glyph each rather than splitting surrogate pairs.
    const emoji = video.rasterizeFallbackText("🎉", "#7bf1a8", 18, false, 0);
    const single = video.rasterizeFallbackText("?", "#7bf1a8", 18, false, 0);
    expect(emoji.width).toBe(single.width);
  });

  test("fades out a spotlight ending during the closing hold and clamps out-of-bounds boxes", () => {
    const [w, h] = [400, 240];
    // Source runs 1000..1100, then holds 1100 for 30 frames (500ms at 60fps -> clock ends at 1600ms).
    const at = [...times(1000, 7), ...Array(30).fill(1100)];
    const layer = video.highlightTiles(
      [{ t: 1000, end: 1150, boxes: [[500, 300, 540, 340]], dim: true }],
      at,
      1,
      [w, h],
      video.FPS,
    )!;
    // Active during early hold (frame 9, clock ~1150ms), faded out by end (frame 36, clock ~1600ms).
    const earlyDim = layer.frame(9)[(10 * w + 10) * 4 + 3];
    const lateDim = layer.frame(36)[(10 * w + 10) * 4 + 3];
    expect(earlyDim).toBeGreaterThan(100);
    expect(lateDim).toBe(0);
  });

  test("crossfades smoothly when one spotlight immediately replaces another", () => {
    const [w, h] = [400, 240];
    const layer = video.highlightTiles(
      [
        { t: 1000, end: 1400, boxes: [[10, 20, 100, 60]], dim: true, title: "First" },
        { t: 1400, end: 1800, boxes: [[10, 120, 100, 160]], dim: true, title: "Second" },
      ],
      times(950, 50),
      1,
      [w, h],
      video.FPS,
    )!;
    // Right during the crossfade (t = 1483 ms, frame 32): dim veil stays present (no flash to 0).
    const tile = layer.frame(32);
    const dimmed = tile[(220 * w + 380) * 4 + 3];
    expect(dimmed).toBeGreaterThan(100);
  });
});

describe("keystrokeTiles", () => {
  const frame = 1000 / video.FPS;
  const times = (from: number, count: number) => Array.from({ length: count }, (_, i) => from + i * frame);
  const alpha = (tile: Uint8Array) => tile.reduce((n, v, i) => n + (i % 4 === 3 ? v : 0), 0);

  test("formatKeycap maps arrows, enter, esc, and modifiers to readable keycap labels", () => {
    expect(video.formatKeycap("right")).toBe("→");
    expect(video.formatKeycap("left")).toBe("←");
    expect(video.formatKeycap("up")).toBe("↑");
    expect(video.formatKeycap("down")).toBe("↓");
    expect(video.formatKeycap("enter")).toBe("Enter");
    expect(video.formatKeycap("esc")).toBe("Esc");
    expect(video.formatKeycap("backspace")).toBe("Bksp");
    expect(video.formatKeycap("ctrl+b")).toBe("Ctrl+B");
    expect(video.formatKeycap("shift+tab")).toBe("⇧Tab");
    expect(video.formatKeycap("cmd+k")).toBe("⌘K");
    expect(video.formatKeycap("i")).toBe("i");
  });

  test("returns null when there are no key events", () => {
    expect(video.keystrokeTiles({ keys: [] }, times(1000, 30), 1, [600, 400], video.FPS)).toBeNull();
    expect(
      video.keystrokeTiles(
        { keys: [{ t: 1050, kind: "type", value: "hello" }] },
        times(1000, 30),
        1,
        [600, 400],
        video.FPS,
      ),
    ).toBeNull();
  });

  test("renders bottom-right keycap pills that fade in, collapse rapid repeats, and fade out", () => {
    const [w, h] = [600, 400];
    const at = times(1000, 140);
    const layer = video.keystrokeTiles(
      {
        keys: [
          { t: 1100, kind: "key", value: "right" },
          { t: 1300, kind: "key", value: "down" },
          { t: 1450, kind: "key", value: "down" },
        ],
      },
      at,
      1,
      [w, h],
      video.FPS,
    )!;
    expect(layer).not.toBeNull();
    expect(layer.x + layer.width).toBeLessThanOrEqual(w);
    expect(layer.y + layer.height).toBeLessThanOrEqual(h);
    // Before first press (t = 1000ms): blank.
    expect(alpha(layer.frame(0))).toBe(0);
    // After → press (t = 1200ms, frame 12): visible.
    const onePill = alpha(layer.frame(12));
    expect(onePill).toBeGreaterThan(0);
    // After two rapid ↓ presses (t = 1550ms, frame 33): wider with both pills (→ and ↓ ×2).
    const twoPills = alpha(layer.frame(33));
    expect(twoPills).toBeGreaterThan(onePill);
    // Long after hold + fadeOut (t = 3100ms, frame 126): completely faded out.
    expect(alpha(layer.frame(126))).toBe(0);
  });

  test("renders a pointerLag-delayed final key during the closing hold", () => {
    // Source runs 1000..1100, then holds 1100 for 30 frames (500ms closing hold).
    const at = [...times(1000, 7), ...Array(30).fill(1100)];
    const layer = video.keystrokeTiles(
      { keys: [{ t: 1080, kind: "key", value: "right" }], pointerLag: 60 },
      at,
      1,
      [600, 400],
      video.FPS,
    )!;
    // t=1080 + 60ms lag lands 40ms into the closing hold (around frame 9), so frame 15 shows it clearly.
    expect(alpha(layer.frame(15))).toBeGreaterThan(0);
  });

  test("fallback font renders distinct glyphs for arrows, multipliers, and modifiers", () => {
    const glyphs = ["←", "→", "↑", "↓", "×", "⇧", "⌘", "⌥", "?"];
    const bitmaps = glyphs.map(g =>
      Buffer.from(video.rasterizeFallbackText(g, "#ffffff", 14, false, 100).rgba).toString("hex"),
    );
    expect(new Set(bitmaps).size).toBe(glyphs.length);
  });
});
