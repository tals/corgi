/** Finds what can spell an integer past 2^53, but not a fraction's digits. A
 * match inside a string only costs the slower parse. */
const wide = /(?<![.\d])(?:[1-9]\d{16}|9\d{15})/;
// Preserve the integer tokens used by Zig's u64 IDs, hashes and counters.
export function parse(text: string): any {
  if (!wide.test(text)) return JSON.parse(text);
  return JSON.parse(text, (_key: string, value: unknown, context?: { source?: string }) => {
    if (typeof value === "number" && !Number.isSafeInteger(value) && context?.source && /^-?\d+$/.test(context.source))
      return BigInt(context.source);
    return value;
  });
}
const unsafe = Symbol("unsafe");
const converts = (v: unknown): v is { toJSON(key: string): unknown } =>
  v !== null && (typeof v === "object" || typeof v === "function") && "toJSON" in v && typeof v.toJSON === "function";
/** `value` with each bigint as the number that spells the same, copying only what
 * holds one. Throws `unsafe` for a value only the replacer encodes exactly, such
 * as an integer past 2^53. */
function narrow(value: unknown, key: string): unknown {
  if (typeof value === "bigint") {
    const n = Number(value);
    if (!Number.isSafeInteger(n)) throw unsafe;
    return n;
  }
  if (converts(value)) {
    const json = value.toJSON(key);
    // Encoding calls toJSON once, and would call this one's again.
    if (converts(json)) throw unsafe;
    return narrow(json, key);
  }
  if (value === null || typeof value !== "object") return value;
  let copy: Record<string, unknown> | null = null;
  const items = value as Record<string, unknown>;
  for (const key of Object.keys(value)) {
    const item = items[key];
    if (typeof item === "string" || typeof item === "number" || typeof item === "boolean") continue;
    const next = narrow(item, key);
    if (next === item) continue;
    copy ??= (Array.isArray(value) ? value.slice() : { ...value }) as Record<string, unknown>;
    copy[key] = next;
  }
  return copy ?? value;
}
export function stringify(value: unknown, space?: number): string {
  // A replacer is called for every value, several times what encoding them takes.
  try {
    return JSON.stringify(narrow(value, ""), null, space);
  } catch (error) {
    if (error !== unsafe) throw error;
  }
  return JSON.stringify(
    value,
    (_key, value) => (typeof value === "bigint" ? JSON.rawJSON(String(value)) : value),
    space,
  );
}
export function clone<T>(value: T): T {
  return parse(stringify(value));
}
export function object(value: unknown): Record<string, any> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("UnexpectedToken");
  return value as Record<string, any>;
}

// Vendor records tolerate missing or mistyped fields. Own wire formats use
// the strict protocol/checkpoint decoders instead.
export function field(value: unknown, key: string): any {
  return value !== null && typeof value === "object" && !Array.isArray(value) && Object.hasOwn(value, key)
    ? ((value as Record<string, unknown>)[key] ?? null)
    : null;
}
export function str(value: unknown, key: string): string {
  const item = field(value, key);
  return typeof item === "string" ? item : "";
}
