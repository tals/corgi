import { max } from "./tokens";
import type { ModelPrice } from "../providers/adapter";
import { infos } from "../providers/infos";
export type Price = { label: string; input: bigint; output: bigint };
const extra: (readonly ModelPrice[])[] = [];
/** Registers catalog rates for a dynamically registered provider until the returned function runs. */
export function register(entries: readonly ModelPrice[]): () => void {
  extra.push(entries);
  return () => {
    const i = extra.indexOf(entries);
    if (i >= 0) extra.splice(i, 1);
  };
}
/** Normalize optional catalog rates received in a viewer snapshot. */
export function parse(value: unknown): Price | null {
  if (!value || typeof value !== "object") return null;
  const entry = value as Record<string, unknown>;
  if (typeof entry.label !== "string") return null;
  const rate = (v: unknown) => {
    if (typeof v === "bigint") return v >= 0n ? v : null;
    if (typeof v === "number" && Number.isSafeInteger(v) && v >= 0) return BigInt(v);
    if (typeof v === "string" && /^\d{1,20}$/.test(v)) return BigInt(v);
    return null;
  };
  const input = rate(entry.input),
    output = rate(entry.output);
  return input !== null && output !== null ? { label: entry.label, input, output } : null;
}
export function lookup(model: string): Price | null {
  model = model.slice(model.indexOf("/") + 1).split("#")[0];
  let best: ModelPrice | null = null;
  for (const entries of [...Object.values(infos).map(i => i.prices), ...extra]) {
    if (!entries) continue;
    for (const entry of entries) {
      if (!model.startsWith(entry.id) || (model.length > entry.id.length && /[0-9]/.test(model[entry.id.length])))
        continue;
      if (!best || entry.id.length > best.id.length) best = entry;
    }
  }
  return best?.price ?? null;
}
export function equivalent(price: Price, reference: Price, uncached_input: bigint, output: bigint) {
  const n =
    (reference.input > 0n ? (uncached_input * price.input) / reference.input : 0n) +
    (reference.output > 0n ? (output * price.output) / reference.output : 0n);
  return n > max ? max : n;
}
