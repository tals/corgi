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
/** A repeatable source of integers from 0 up to `below`. */
const seeded = (seed: number) => (below: number) => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return Math.floor((seed / 2 ** 32) * below);
};
test("generated documents parse to the values they were spelled from", () => {
  const random = seeded(0x5eed);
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

/** What `stringify` is specified to write: each bigint as its digits, and the rest as JSON.stringify has it. */
const specified = (value: unknown, space?: number): string =>
  JSON.stringify(value, (_key, item) => (typeof item === "bigint" ? JSON.rawJSON(String(item)) : item), space);
class Plain {
  constructor(public inner: unknown) {}
  get shown() {
    return "not an own field";
  }
}
class Shown {
  constructor(public inner: unknown) {}
  toJSON() {
    return this.inner;
  }
}
const nothing = () => {};
/** An object with an own field called `__proto__`, as parsing one makes. */
const proto = (value: unknown, rest: object = {}) =>
  Object.defineProperty({ ...rest }, "__proto__", { value, enumerable: true, writable: true, configurable: true });
const wide = 9007199254740993n;
const texts: [name: string, make: () => unknown, text: string | undefined][] = [
  ["a bigint", () => -42n, "-42"],
  ["the largest safe integers", () => [2n ** 53n - 1n, 1n - 2n ** 53n], "[9007199254740991,-9007199254740991]"],
  ["2^53 on both sides", () => [2n ** 53n, -(2n ** 53n)], "[9007199254740992,-9007199254740992]"],
  ["the integers after 2^53", () => [wide, -wide], "[9007199254740993,-9007199254740993]"],
  ["a wide bigint", () => 18446744073709551615n, "18446744073709551615"],
  [
    "a wide bigint after small ones",
    () => ({ a: 1n, b: [2n, { c: 3n }], d: { e: [wide] }, f: 4n }),
    '{"a":1,"b":[2,{"c":3}],"d":{"e":[9007199254740993]},"f":4}',
  ],
  ["fields in their order", () => ({ b: 1, a: 2n, 7: 3n, c: "x" }), '{"7":3,"b":1,"a":2,"c":"x"}'],
  ["undefined", () => undefined, undefined],
  ["a function", () => nothing, undefined],
  [
    "undefined and functions beside a bigint",
    () => ({ u: undefined, f: nothing, l: [undefined, nothing, 1n], n: null }),
    '{"l":[null,null,1],"n":null}',
  ],
  [
    "a sparse array",
    () => {
      const items: unknown[] = [1n];
      items[3] = 2n;
      items.length = 5;
      return items;
    },
    "[1,null,null,2,null]",
  ],
  ["dates", () => ({ at: new Date(0), n: 1n }), '{"at":"1970-01-01T00:00:00.000Z","n":1}'],
  ["a class instance", () => new Plain([1n, new Plain(2n)]), '{"inner":[1,{"inner":2}]}'],
  ["toJSON at the top", () => new Shown(5n), "5"],
  ["toJSON inside, giving containers", () => [new Shown({ a: 1n, b: new Shown([2n]) })], '[{"a":1,"b":[2]}]'],
  ["toJSON giving a wide bigint", () => ({ a: 1n, b: new Shown([wide]) }), '{"a":1,"b":[9007199254740993]}'],
  ["toJSON giving undefined", () => ({ a: new Shown(undefined), b: [new Shown(undefined), 1n] }), '{"b":[null,1]}'],
  // JSON.stringify asks a value for its JSON once, not what that gave.
  ["toJSON giving another with one", () => ({ a: new Shown(new Shown(5n)) }), '{"a":{"inner":5}}'],
  ["a toJSON that is no function", () => ({ toJSON: 5n }), '{"toJSON":5}'],
  ["a field called __proto__", () => proto(3n, { a: 1n }), '{"a":1,"__proto__":3}'],
  ["a container called __proto__", () => [proto({ b: 2n }, { a: 1 })], '[{"a":1,"__proto__":{"b":2}}]'],
];
test.each(texts)("stringify writes %s as JSON, and leaves it as it was", (_name, make, text) => {
  const value = make();
  expect<string | undefined>(json.stringify(value)).toBe(text);
  for (const space of [0, 2]) expect(json.stringify(value, space)).toBe(specified(value, space));
  expect(value).toStrictEqual(make());
});
test("stringify indents by the space given", () => {
  for (const n of [1n, wide]) expect(json.stringify({ a: [n] }, 2)).toBe(`{\n  "a": [\n    ${n}\n  ]\n}`);
});
test("stringify gives toJSON the key it stands under", () => {
  const keyed = { toJSON: (key: string) => `at ${key}` };
  expect(json.stringify({ a: keyed, b: [keyed], n: 1n })).toBe('{"a":"at a","b":["at 0"],"n":1}');
});
test("stringify writes the bigints a function's toJSON gives", () => {
  expect(json.stringify({ f: Object.assign(() => {}, { toJSON: () => ({ n: 1n }) }) })).toBe('{"f":{"n":1}}');
});
test("generated values stringify as specified, and stay as they were", () => {
  /** The value a seed stands for, made anew each time. */
  const generate = (seed: number) => {
    const random = seeded(seed),
      sign = () => (random(2) ? 1n : -1n);
    const build = (depth: number): unknown => {
      const items = () => Array.from({ length: random(5) }, () => build(depth - 1));
      switch (random(depth ? 14 : 9)) {
        case 0:
        case 1:
        case 2:
          return sign() * BigInt(random(1e9));
        case 3:
          return random(4) ? 7n : sign() * (2n ** 53n + BigInt(random(5) - 2));
        case 4:
          return [0.5, NaN, -3, 1e21][random(4)];
        case 5:
          return ['"9007199254740993"', "", null, true][random(4)];
        case 6:
          return random(2) ? undefined : nothing;
        case 7:
          return new Date(random(1e9));
        case 8:
          return {};
        case 9: {
          const list = items();
          if (list.length) delete list[random(list.length)];
          return list;
        }
        case 10:
          return new Shown(build(depth - 1));
        case 11:
          return new Plain(build(depth - 1));
        case 12:
          return proto(build(depth - 1), { a: build(depth - 1) });
        default:
          return Object.fromEntries(items().map((item, i) => [["b", "a", "2", "1", "toJSON_"][i], item]));
      }
    };
    return [build(3), build(3), build(3)];
  };
  for (let seed = 1; seed <= 1000; seed++) {
    const value = generate(seed);
    for (const space of [undefined, 2])
      expect(json.stringify(value, space), `seed ${seed}`).toBe(specified(value, space));
    expect(value, `seed ${seed}`).toStrictEqual(generate(seed));
  }
});
test("a clone holds the same integers in containers of its own", () => {
  const value = { small: 5, wide, list: [{ wide: -wide }], when: new Shown("text") },
    copy = json.clone<unknown>(value);
  expect(copy).toStrictEqual({ small: 5, wide, list: [{ wide: -wide }], when: "text" });
  expect((copy as typeof value).list[0]).not.toBe(value.list[0]);
});
