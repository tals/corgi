import { basename } from "node:path";

/** Bun applies one concurrency limit to every worker in a run. */
export function batches(files: string[], cores: number, jobs: number, override?: string, platform = process.platform) {
  const requested = Math.floor(Number(override));
  const concurrency =
    Number.isFinite(requested) && requested > 0 ? requested : Math.max(2, Math.min(4, Math.floor(cores / jobs)));
  return Map.groupBy(files, file => {
    // These suites run several daemons per case.
    if (platform === "darwin" && ["remote.test.ts", "remote_faults.test.ts"].includes(basename(file)))
      return Math.min(2, concurrency);
    return concurrency;
  });
}
