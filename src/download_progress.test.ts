import { expect, test } from "bun:test";
import * as downloadProgress from "./download_progress";
import * as text from "./text";

test("formats compact byte sizes, aligned pairs, speeds, elapsed/ETA clocks and shortened filenames", () => {
  expect(downloadProgress.formatBytes(0)).toBe("0B");
  expect(downloadProgress.formatBytes(512)).toBe("512B");
  expect(downloadProgress.formatBytes(1536)).toBe("1.5K");
  expect(downloadProgress.formatBytes(128 * 1024)).toBe("128K");
  expect(downloadProgress.formatBytes(18.4 * 1024 * 1024)).toBe("18.4M");
  expect(downloadProgress.formatBytes(124 * 1024 * 1024)).toBe("124M");
  expect(downloadProgress.formatBytes(1.25 * 1024 * 1024 * 1024)).toBe("1.3G");

  // Received value is padded to total's width so the slash and total never shift.
  expect(downloadProgress.formatPair(40, 800)).toEqual({ current: " 40", rest: "/800B" });
  expect(downloadProgress.formatPair(3072, 8192)).toEqual({ current: "3.0", rest: "/8.0K" });
  expect(downloadProgress.formatPair(4.2 * 1024 * 1024, 8.5 * 1024 * 1024)).toEqual({
    current: "4.2",
    rest: "/8.5M",
  });
  expect(downloadProgress.formatPair(7 * 1024 * 1024, 48 * 1024 * 1024)).toEqual({
    current: " 7",
    rest: "/48M",
  });
  expect(downloadProgress.formatPair(39 * 1024 * 1024, 48 * 1024 * 1024)).toEqual({
    current: "39",
    rest: "/48M",
  });
  expect(downloadProgress.formatPair(60 * 1024 * 1024, 142 * 1024 * 1024)).toEqual({
    current: " 60",
    rest: "/142M",
  });

  expect(downloadProgress.formatSpeed(0)).toBe("0B/s");
  expect(downloadProgress.formatSpeed(12.4 * 1024 * 1024)).toBe("12.4M/s");

  expect(downloadProgress.formatElapsed(0)).toBe("00:00");
  expect(downloadProgress.formatElapsed(4.9)).toBe("00:04");
  expect(downloadProgress.formatElapsed(65)).toBe("01:05");

  expect(downloadProgress.formatEta(0)).toBe("00:00");
  expect(downloadProgress.formatEta(0.2)).toBe("00:01");
  expect(downloadProgress.formatEta(8)).toBe("00:08");
  expect(downloadProgress.formatEta(65)).toBe("01:05");
  expect(downloadProgress.formatEta(3661)).toBe("1h01m");
  expect(downloadProgress.formatEta(36000)).toBe("10h00");

  expect(downloadProgress.shortenName("Bullet-Ballet.mp4", 20)).toBe("Bullet-Ballet.mp4");
  expect(downloadProgress.shortenName("Very-Long-Movie-Filename.mp4", 16)).toBe("Very-Long-M….mp4");
  expect(downloadProgress.shortenName("noextensionname", 10)).toBe("noextensi…");
});

test("tracker computes elapsed time, sliding-window speed, ETA, stalls, and concurrent downloads", () => {
  const tracker = new downloadProgress.Tracker();
  expect(tracker.active).toBe(false);
  expect(tracker.snapshot(0)).toBeNull();

  const mb = 1024 * 1024;
  const id = tracker.start("Bullet-Ballet.mp4", 1000);
  expect(tracker.active).toBe(true);
  expect(tracker.snapshot(1000)).toEqual({
    name: "Bullet-Ballet.mp4",
    received: 0,
    total: null,
    extra: 0,
    elapsed: 0,
    speed: null,
    eta: null,
  });

  // First size report always requests a redraw, and hides speed during initial warm-up.
  expect(tracker.update(id, 0, 100 * mb, 1050)).toBe(true);
  expect(tracker.update(id, 1 * mb, 100 * mb, 1100)).toBe(false);
  expect(tracker.snapshot(1100)?.speed).toBeNull();
  expect(tracker.snapshot(1100)?.eta).toBeNull();

  // Steady 10 MB/s for 1 second -> 10 MB received, 90 MB left -> ETA 9s.
  expect(tracker.update(id, 10 * mb, 100 * mb, 2050)).toBe(true);
  const steady = tracker.snapshot(2050)!;
  expect(steady.received).toBe(10 * mb);
  expect(steady.elapsed).toBeCloseTo(1.05, 2);
  expect(steady.speed).toBeCloseTo(10 * mb, -3);
  expect(steady.eta).toBeCloseTo(9, 1);

  // Speed drops to 2 MB/s over the next 3s window -> sliding window adapts to 2 MB/s.
  for (let s = 1; s <= 4; s++) {
    tracker.update(id, (10 + s * 2) * mb, 100 * mb, 2050 + s * 1000);
  }
  const slower = tracker.snapshot(6050)!;
  expect(slower.speed).toBeCloseTo(2 * mb, -3);
  expect(slower.eta).toBeCloseTo((100 - 18) / 2, 1);

  // Stall past stall_ms -> 0B/s and no ETA.
  const stalled = tracker.snapshot(6050 + downloadProgress.stall_ms)!;
  expect(stalled.speed).toBe(0);
  expect(stalled.eta).toBeNull();

  // Completion keeps the sliding-window rate without jumping when earlier samples were pruned.
  const finishTracker = new downloadProgress.Tracker();
  const fid = finishTracker.start("movie.mp4", 0);
  finishTracker.update(fid, 0, 100 * mb, 0);
  for (let s = 1; s <= 10; s++) finishTracker.update(fid, s * 10 * mb, 100 * mb, s * 1000);
  // Even after a brief final-stat pause, speed stays ~10 MB/s (not ~33 MB/s).
  const finished = finishTracker.snapshot(10500)!;
  expect(finished.eta).toBe(0);
  expect(finished.speed).toBeCloseTo(10 * mb, -3);

  // Completion reports eta = 0 (renders as 00:00).
  tracker.update(id, 100 * mb, 100 * mb, 12000);
  expect(tracker.snapshot(12000)?.eta).toBe(0);

  // A second concurrent download shows on top with extra=1; finishing it returns to the first.
  const second = tracker.start("clip.mov", 12500);
  expect(tracker.snapshot(12500)?.name).toBe("clip.mov");
  expect(tracker.snapshot(12500)?.extra).toBe(1);
  expect(tracker.finish(second)).toBe(true);
  expect(tracker.snapshot(12500)?.name).toBe("Bullet-Ballet.mp4");
  expect(tracker.snapshot(12500)?.extra).toBe(0);
  expect(tracker.finish(id)).toBe(true);
  expect(tracker.active).toBe(false);
});

test("tqdm-style status bar pins every bracketed field so changing speeds and sizes never shift", () => {
  const mb = 1024 * 1024;
  const states: downloadProgress.Snapshot[] = [
    { name: "Bullet-Ballet.mp4", received: 1.2 * mb, total: 142 * mb, extra: 0, elapsed: 0, speed: null, eta: null },
    { name: "Bullet-Ballet.mp4", received: 7.9 * mb, total: 142 * mb, extra: 0, elapsed: 2, speed: 5.2 * mb, eta: 26 },
    { name: "Bullet-Ballet.mp4", received: 60.2 * mb, total: 142 * mb, extra: 0, elapsed: 4, speed: 15.1 * mb, eta: 6 },
    {
      name: "Bullet-Ballet.mp4",
      received: 112.5 * mb,
      total: 142 * mb,
      extra: 0,
      elapsed: 7,
      speed: 124.5 * mb,
      eta: 1,
    },
    {
      name: "Bullet-Ballet.mp4",
      received: 112.6 * mb,
      total: 142 * mb,
      extra: 0,
      elapsed: 8,
      speed: 850 * 1024,
      eta: 95,
    },
    {
      name: "Bullet-Ballet.mp4",
      received: 112.6 * mb,
      total: 142 * mb,
      extra: 0,
      elapsed: 4200,
      speed: 500,
      eta: 58800,
    },
    { name: "Bullet-Ballet.mp4", received: 112.6 * mb, total: 142 * mb, extra: 0, elapsed: 12, speed: 0, eta: null },
  ];
  const lines = states.map(s => {
    const out = downloadProgress.formatLine(s, 110)!;
    const plain = Bun.stripANSI(out.styled);
    expect(out.width).toBe(text.displayWidth(plain));
    return plain;
  });

  // Total width and every structural landmark stay at the exact same column across all states.
  const widths = lines.map(l => text.displayWidth(l));
  const slashCols = lines.map(l => l.indexOf("/142M"));
  const openCols = lines.map(l => l.indexOf("["));
  const ltCols = lines.map(l => l.indexOf("<"));
  const commaCols = lines.map(l => l.indexOf(", "));
  const closeCols = lines.map(l => l.indexOf("]"));
  expect(new Set(widths).size).toBe(1);
  expect(new Set(slashCols).size).toBe(1);
  expect(new Set(openCols).size).toBe(1);
  expect(new Set(ltCols).size).toBe(1);
  expect(new Set(commaCols).size).toBe(1);
  expect(new Set(closeCols).size).toBe(1);
  expect(lines[2]).toBe("↓  42% ▰▰▱▱▱▱  60/142M [00:04<00:06, 15.1M/s] Bullet-Ballet.mp4");

  // Narrower terminals drop size, then elapsed, then bar while keeping stats left-pinned.
  const medium = Bun.stripANSI(downloadProgress.formatLine(states[2], 56)!.styled);
  expect(medium).toBe("↓  42% ▰▰▱▱▱▱ [00:04<00:06, 15.1M/s] Bullet-Ballet.mp4");

  const tighter = Bun.stripANSI(downloadProgress.formatLine(states[2], 49)!.styled);
  expect(tighter).toBe("↓  42% ▰▰▱▱▱▱ [00:06, 15.1M/s] Bullet-Ballet.mp4");

  const compact = Bun.stripANSI(downloadProgress.formatLine(states[2], 42)!.styled);
  expect(compact).toBe("↓  42% [00:06, 15.1M/s] Bullet-Ballet.mp4");
});

test("draw places a tqdm-style status bar at bottom-left, respects left offset, and dodges the pointer", () => {
  const tracker = new downloadProgress.Tracker();
  const id = tracker.start("Bullet-Ballet.mp4", 0);
  tracker.update(id, 0, 1000, 0);
  tracker.update(id, 500, 1000, 1000);

  const leftWriter = new text.Writer();
  const leftRect = downloadProgress.draw(leftWriter, tracker, 100, 24, null, 0, 1000)!;
  expect(leftRect.x).toBe(0);
  expect(leftRect.y).toBe(23);
  expect(leftRect.h).toBe(1);
  const plain = Bun.stripANSI(leftWriter.buffered());
  expect(plain).toContain("↓  50%");
  expect(plain).toContain("[00:01<00:01,  500B/s] Bullet-Ballet.mp4");

  // Pointer covering bottom-left moves the chip to the bottom-right corner.
  const dodgeWriter = new text.Writer();
  const dodgeRect = downloadProgress.draw(dodgeWriter, tracker, 100, 24, { x: 4, y: 23 }, 0, 1000)!;
  expect(dodgeRect.x).toBe(100 - dodgeRect.w);
  expect(dodgeRect.y).toBe(23);
  expect(dodgeRect.h).toBe(1);

  // Sidebar focus shifts the chip right to `left`.
  const offsetWriter = new text.Writer();
  const offsetRect = downloadProgress.draw(offsetWriter, tracker, 100, 24, null, 28, 1000)!;
  expect(offsetRect.x).toBe(28);
});

test("unknown-size and overlapping downloads never overflow narrow terminals", () => {
  const cases: downloadProgress.Snapshot[] = [
    { name: "Bullet-Ballet.mp4", received: 0, total: null, extra: 0, elapsed: 0, speed: null, eta: null },
    { name: "Bullet-Ballet.mp4", received: 0, total: null, extra: 1, elapsed: 0, speed: null, eta: null },
    { name: "Bullet-Ballet.mp4", received: 0, total: null, extra: 12, elapsed: 0, speed: null, eta: null },
    { name: "Bullet-Ballet.mp4", received: 500, total: 1000, extra: 2, elapsed: 3700, speed: 20, eta: 40000 },
  ];
  for (const snap of cases) {
    for (let room = 4; room <= 80; room++) {
      const out = downloadProgress.formatLine(snap, room)!;
      const plain = Bun.stripANSI(out.styled);
      expect(out.width).toBe(text.displayWidth(plain));
      expect(out.width).toBeLessThanOrEqual(room);
    }
  }
});
