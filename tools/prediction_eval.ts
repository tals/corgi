import { mkdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve, join } from "node:path";
import { record } from "./prediction_eval/record";
import { replay } from "./prediction_eval/replay";
import type { Harness, Recording } from "./prediction_eval/trace";
import * as inputs from "../scripts/build_inputs";

const args = process.argv.slice(2);
function option(name: string, fallback: string) {
  const at = args.indexOf(`--${name}`);
  if (at < 0) return fallback;
  if (!args[at + 1] || args[at + 1].startsWith("--")) throw Error(`Missing --${name} value`);
  return args[at + 1];
}
function number(name: string, fallback: string, minimum = 0) {
  const value = Number(option(name, fallback));
  if (!Number.isFinite(value) || value < minimum) throw Error(`Invalid --${name}`);
  return value;
}
if (args.includes("--help")) {
  console.log(
    "bun tools/prediction_eval.ts [--harness codex,claude,pi,opencode,shell] [--seed 1] [--count 80] [--rtt 0,100,200,500,1000] [--interval 75] [--jitter 0] [--out DIR] [--replay recording.json]",
  );
  process.exit(0);
}
const out = resolve(option("out", "/tmp/corgi-prediction-eval"));
mkdirSync(out, { recursive: true });
const seed = number("seed", "1"),
  count = number("count", "80"),
  interval = number("interval", "75", 1);
const jitter = number("jitter", "0");
const rtts = option("rtt", "0,100,200,500,1000").split(",").map(Number);
if (rtts.some(value => !Number.isFinite(value) || value < 0)) throw Error("Invalid --rtt");
const harnesses = option("harness", "codex,claude,shell").split(",");
if (harnesses.some(value => !["codex", "claude", "pi", "opencode", "shell"].includes(value)))
  throw Error("Unknown harness");
const encode = (value: unknown) =>
  JSON.stringify(value, (_, item) => (typeof item === "bigint" ? { $bigint: String(item) } : item), 2);
const results = [];
const files = ["prediction_eval.ts", ...new Bun.Glob("prediction_eval/*.ts").scanSync({ cwd: import.meta.dir })].sort();
const hash = createHash("sha256");
for (const file of files) hash.update(file).update(readFileSync(join(import.meta.dir, file)));
const run = {
  at: new Date().toISOString(),
  args,
  bun: Bun.version,
  commit: Bun.spawnSync(["git", "rev-parse", "HEAD"], { stdout: "pipe" }).stdout.toString().trim(),
  dirty: Bun.spawnSync(["git", "status", "--porcelain"], { stdout: "pipe" }).stdout.length > 0,
  source_sha256: inputs.source(join(import.meta.dir, "..")),
  evaluation_sha256: hash.digest("hex"),
};
for (const harness of harnesses as Harness[]) {
  try {
    const input = option("replay", "");
    const recording: Recording = input
      ? JSON.parse(await Bun.file(input).text(), (_, value) =>
          value && typeof value === "object" && "$bigint" in value ? BigInt(value.$bigint) : value,
        )
      : await record(harness, seed, count);
    if (recording.format !== 1) throw Error("Unsupported recording format");
    if (!input) await Bun.write(join(out, `${harness}-${seed}.recording.json`), encode({ ...recording, capture: run }));
    for (const rtt of rtts) {
      const report = {
        ...replay(recording, { rtt_ms: rtt, interval_ms: interval, jitter_ms: jitter }),
        evaluated: run,
      };
      results.push(report);
      await Bun.write(join(out, `${recording.harness}-${recording.seed}-${rtt}.report.json`), encode(report));
      const { samples, failures, ...summary } = report;
      console.log(JSON.stringify(summary));
    }
    if (input) break;
  } catch (error) {
    const failure = { harness, error: String(error) };
    results.push(failure);
    console.error(JSON.stringify(failure));
    process.exitCode = 1;
  }
}
await Bun.write(
  join(out, "summary.json"),
  encode(
    results.map(result => {
      if (!("samples" in result)) return result;
      const { samples, failures, ...summary } = result;
      return summary;
    }),
  ),
);
