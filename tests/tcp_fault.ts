import { createConnection, createServer, type Socket } from "node:net";

type Mode = "healthy" | "blackhole" | "replies";
/** A userspace cable pull. Keep TCP open while withholding traffic, or sever it. No root/firewall required. */
export class TcpFault {
  private mode: Mode = "healthy";
  private strand_next = 0;
  private pairs = new Set<{ client: Socket; upstream: Socket; upload: number; download: number; stranded: boolean }>();
  private server = createServer(client => {
    const upstream = createConnection({ host: "127.0.0.1", port: this.upstream });
    const pair = { client, upstream, upload: 0, download: 0, stranded: this.strand_next > 0 };
    if (this.strand_next > 0) this.strand_next--;
    const scheduled = { upload: 0, download: 0 };
    const queues: Record<"upload" | "download", { due: number; bytes: Buffer }[]> = { upload: [], download: [] };
    const timers: Record<"upload" | "download", ReturnType<typeof setTimeout> | null> = {
      upload: null,
      download: null,
    };
    this.accepted++;
    if ([...this.pairs].some(pair => pair.stranded && !pair.client.destroyed)) this.raced++;
    this.pairs.add(pair);
    client.setNoDelay(true);
    upstream.setNoDelay(true);
    const close = () => {
      for (const direction of ["upload", "download"] as const) {
        if (timers[direction]) clearTimeout(timers[direction]!);
        timers[direction] = null;
        queues[direction].length = 0;
      }
      client.destroy();
      upstream.destroy();
      this.pairs.delete(pair);
    };
    // The far end never hears that a stranded client left.
    const left = () => {
      if (!pair.stranded) close();
    };
    client.on("error", left).on("close", left);
    upstream.on("error", close).on("close", close);
    const drain = (direction: "upload" | "download", target: Socket) => {
      timers[direction] = null;
      const queue = queues[direction];
      const now = performance.now();
      while (queue.length && queue[0].due <= now) {
        const chunk = queue.shift()!;
        pair[direction] -= chunk.bytes.length;
        if (!target.destroyed) target.write(chunk.bytes);
      }
      this.flow(pair);
      if (queue.length && !target.destroyed) {
        timers[direction] = setTimeout(
          () => drain(direction, target),
          Math.max(1, Math.ceil(queue[0].due - performance.now())),
        );
      }
    };
    const forward = (source: Socket, target: Socket, bytes: Buffer) => {
      const direction = source === client ? "upload" : "download";
      const rate = this.bytes_per_second;
      const queue = queues[direction];
      if (!this.latency_ms && !rate && !queue.length) {
        if (!target.write(bytes)) source.pause();
        return;
      }
      const now = performance.now();
      const due = rate
        ? Math.max(now + this.latency_ms, scheduled[direction]) + (bytes.length * 1000) / rate
        : Math.max(now + this.latency_ms, scheduled[direction]);
      scheduled[direction] = due;
      pair[direction] += bytes.length;
      if (pair[direction] >= 1024 * 1024) source.pause();
      queue.push({ due, bytes });
      if (!timers[direction]) {
        timers[direction] = setTimeout(() => drain(direction, target), Math.max(1, Math.ceil(due - now)));
      }
    };
    client.on("data", bytes => {
      if (pair.stranded) return;
      this.uploaded += bytes.length;
      forward(client, upstream, bytes);
    });
    upstream.on("data", bytes => {
      this.downloaded += bytes.length;
      forward(upstream, client, bytes);
    });
    client.on("drain", () => this.flow(pair));
    upstream.on("drain", () => this.flow(pair));
    this.flow(pair);
  });
  accepted = 0;
  /** Those accepted while a client still held a stranded one open. */
  raced = 0;
  uploaded = 0;
  downloaded = 0;
  port = 0;
  latency_ms = 0;
  /** The link's speed: a change reaches open connections too. */
  bytes_per_second = 0;
  constructor(private readonly upstream: number) {}
  get withheld(): number {
    return [...this.pairs].reduce((bytes, pair) => bytes + pair.upstream.readableLength, 0);
  }
  async start(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(0, "127.0.0.1", resolve);
    });
    const address = this.server.address();
    if (!address || typeof address === "string") throw Error("NoProxyAddress");
    this.port = address.port;
  }
  set(mode: Mode): void {
    this.mode = mode;
    for (const pair of this.pairs) this.flow(pair);
  }
  private flow({
    client,
    upstream,
    upload,
    download,
    stranded,
  }: {
    client: Socket;
    upstream: Socket;
    upload: number;
    download: number;
    stranded: boolean;
  }): void {
    // A stranded client's bytes are lost; reading them shows when it leaves.
    if (stranded) client.resume();
    else if (this.mode === "blackhole" || upload >= 1024 * 1024) client.pause();
    else if (!upstream.writableNeedDrain) client.resume();
    if (stranded || this.mode !== "healthy" || download >= 1024 * 1024) upstream.pause();
    else if (!client.writableNeedDrain) upstream.resume();
  }
  /** The network changed: connections open now go silent for good, while
   * new ones get through. */
  /** Lose the next handshakes too, so recovery itself can fail deterministically. */
  strandNext(count: number): void {
    this.strand_next = count;
  }
  strand(): void {
    for (const pair of this.pairs) {
      pair.stranded = true;
      this.flow(pair);
    }
  }
  cut(): void {
    for (const { client, upstream } of this.pairs) {
      client.destroy();
      upstream.destroy();
    }
    this.pairs.clear();
  }
  async close(): Promise<void> {
    this.cut();
    await new Promise<void>(resolve => this.server.close(() => resolve()));
  }
}
