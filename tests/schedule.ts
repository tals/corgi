import { basename } from "node:path";

/** Bun applies one concurrency limit to every worker in a run. */
export function batches(files: string[], cores: number, jobs: number, override?: string, platform = process.platform) {
  const requested = Math.floor(Number(override));
  const concurrency =
    Number.isFinite(requested) && requested > 0 ? requested : Math.max(2, Math.min(4, Math.floor(cores / jobs)));
  // SSH cases run several daemons. Upgrades can use the full budget when run alone.
  const limited = new Set(["remote.test.ts", "remote_faults.test.ts"]);
  if (jobs > 1) limited.add("updates.test.ts");
  return Map.groupBy(files, file => {
    return platform === "darwin" && limited.has(basename(file)) ? Math.min(2, concurrency) : concurrency;
  });
}
