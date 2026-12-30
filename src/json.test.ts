import { test, expect } from "bun:test";
import * as json from "./json";
test("json accessors read a missing or mistyped key as the default", () => {
  const v = json.parse('{"s":"x","n":-3,"o":{"s":"y"}}');
  expect(json.str(v, "s")).toBe("x");
  for (const key of ["missing", "n"]) expect(json.str(v, key)).toBe("");
  expect(json.str(null, "s")).toBe("");
  expect(json.str(json.field(v, "o"), "s")).toBe("y");
  expect(json.field(v, "missing")).toBeNull();
});
test("JSON preserves small and wide integer tokens", () => {
  for (const [value, expected] of [
    [0n, 0],
    [42n, 42],
    [-42n, -42],
    [9007199254740993n, 9007199254740993n],
    [18446744073709551615n, 18446744073709551615n],
    [-9223372036854775808n, -9223372036854775808n],
  ] as const) {
    const bytes = json.stringify({ value }),
      raw = json.parse(bytes);
    expect(raw.value).toBe(expected);
    expect(json.stringify(raw)).toBe(bytes);
  }
});
/** The spelling of a number and what it must parse to. */
const numbers: [source: string, value: number | bigint][] = [
  ["9007199254740991", 9007199254740991],
  ["9007199254740992", 9007199254740992n],
  ["9007199254740993", 9007199254740993n],
  ["-9007199254740991", -9007199254740991],
  ["-9007199254740992", -9007199254740992n],
  ["-9007199254740993", -9007199254740993n],
  ["9999999999999999", 9999999999999999n],
  ["10000000000000000", 10000000000000000n],
  ["1000000000000000", 1000000000000000],
  ["8999999999999999", 8999999999999999],
  ["18446744073709551615", 18446744073709551615n],
  ["123456789012345678901234567890", 123456789012345678901234567890n],
  ["-0", -0],
  ["0.12345678901234567890", 0.12345678901234568],
  ["1.9007199254740993", 1.9007199254740993],
  ["9007199254740993.5", 9007199254740994],
  ["9007199254740993e0", 9007199254740992],
  ["12345678901234567890E-2", 123456789012345680],
  ["1e9", 1e9],
  ["1e400", Infinity],
];
test("an integer past 2^53 is exact wherever it stands, and any other number is JSON.parse's", () => {
  for (const [source, value] of numbers) {
    expect(json.parse(source)).toBe(value);
    expect(json.parse(` [${source},[ ${source}\n]] `)).toStrictEqual([value, [value]]);
    expect(json.parse(`{"a":{"b":\t${source}},"c":[{"d":${source}}]}`)).toStrictEqual({
      a: { b: value },
      c: [{ d: value }],
    });
    // Digits in a string, or a key, are text, also beside a wide integer.
    expect(json.parse(`{"${source}":"${source}","s":"\\"${source}"}`)).toStrictEqual({
      [source]: source,
      s: `"${source}`,
    });
    expect(json.parse(`["${source}",9007199254740993]`)).toStrictEqual([source, 9007199254740993n]);
  }
});
test("generated documents parse to the values they were spelled from", () => {
  let seed = 0x5eed;
  const random = (below: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * below);
  };
  const digits = (count: number) =>
    String(1 + random(9)) + Array.from({ length: count - 1 }, () => random(10)).join("");
  /** A document's text beside its value, so nothing parses to find the expectation. */
  const build = (depth: number): [string, unknown] => {
    switch (random(depth ? 6 : 4)) {
      case 0: {
        const wide = BigInt((random(2) ? "-" : "") + digits(1 + random(22))),
          safe = wide <= 9007199254740991n && wide >= -9007199254740991n;
        return [String(wide), safe ? Number(wide) : wide];
      }
      case 1: {
        // Near the edge, where a range or a digit count goes wrong.
        const near = (random(2) ? 1n : -1n) * (2n ** 53n + BigInt(random(9) - 4)),
          safe = near <= 9007199254740991n && near >= -9007199254740991n;
        return [String(near), safe ? Number(near) : near];
      }
      case 2: {
        const source = `${digits(1 + random(18))}.${digits(1 + random(20))}${random(2) ? `e-${random(9)}` : ""}`;
        return [source, Number(source)];
      }
      case 3: {
        const text = `${random(2) ? "id " : ""}${digits(1 + random(22))}`;
        return [`"${text}"`, text];
      }
      case 4: {
        const items = Array.from({ length: random(4) }, () => build(depth - 1));
        return [`[${items.map(([source]) => source).join(", ")}]`, items.map(([, value]) => value)];
      }
      default: {
        const items = Array.from({ length: random(4) }, (_, i) => [`k${i}`, ...build(depth - 1)] as const);
        return [
          `{${items.map(([key, source]) => `"${key}":${source}`).join(",")}}`,
          Object.fromEntries(items.map(([key, , value]) => [key, value])),
        ];
      }
    }
  };
  for (let i = 0; i < 500; i++) {
    const [source, value] = build(3);
    expect(json.parse(source), source).toStrictEqual(value);
  }
});
