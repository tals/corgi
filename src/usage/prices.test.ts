import { test, expect } from "bun:test";
import { lookup, equivalent, parse, register } from "./prices";
test.each([
  ["claude-opus-5-6[1m]", "opus", 4000n, 20000n],
  ["anthropic/claude-sonnet-5-6#high", "sonnet", 2000n, 10000n],
  ["claude-fable-5-2", "fable", 8000n, 40000n],
  ["fable", "fable", 8000n, 40000n],
  ["claude-fable-5-1", "fable", 10000n, 50000n],
  ["claude-mythos-5-2", "mythos", 8000n, 40000n],
  ["claude-mythos-5-1", "mythos", 10000n, 50000n],
  ["claude-mythos-5", "mythos", 10000n, 50000n],
  ["openai/gpt-6.3-astra#xhigh", "astra", 8000n, 40000n],
  ["gpt-5.6-sol", "sol", 5000n, 30000n],
  ["gpt-5.6-terra", "terra", 2000n, 12000n],
  ["gpt-5.6-luna", "luna", 200n, 1200n],
  ["gemini-helium-xhigh", "helium", 1500n, 7500n],
] as const)("%s uses standard input and output rates", (model, label, input, output) => {
  expect(lookup(model)).toEqual({ label, input, output });
});
test("model ids match their base model and family aliases", () => {
  for (const [model, cost] of [
    ["claude-opus-5-5[1m]", 4000n],
    ["claude-opus-5", 5000n],
    ["claude-haiku-4-5-20251001", 1000n],
    ["claude-haiku-5-5", 100n],
    ["haiku", 100n],
    ["claude-opus-4-7", 5000n],
    ["claude-opus-4-20250514", 15000n],
    ["gpt-6.2-astra", 8000n],
    ["gpt-6.2-sol", 2000n],
    ["gpt-6.1-sol", 2000n],
    ["gpt-6.1-sol-20260601", 2000n],
    ["openai/gpt-6.1-sol#high", 2000n],
    ["gpt-6.1-terra", 1000n],
    ["gemini-4-neon-high", 3000n],
    ["gemini-4-carbon-medium", 4000n],
    ["gemini-4-argon-low", 4000n],
    ["gemini-4-hydrogen-xhigh", 1500n],
    ["gemini-3.8-flash-high", 750n],
  ] as const)
    expect(lookup(model)?.input).toBe(cost);
  expect(lookup("gpt-6-luna")?.label).toBe("luna");
  expect(lookup("opus")?.label).toBe("opus");
  for (const model of ["claude-opus-55", "gpt-6.1-sol2", "gpt-6.3-sol", "codex-auto-review", ""])
    expect(lookup(model)).toBeNull();
});
test("catalog rates normalize across JSON without treating missing prices as free", () => {
  expect(parse({ label: "custom", input: "2000", output: 10000 })).toEqual({
    label: "custom",
    input: 2000n,
    output: 10000n,
  });
  expect(parse({ label: "free", input: 0, output: 0 })).toEqual({ label: "free", input: 0n, output: 0n });
  for (const value of [null, {}, { label: "x", input: -1, output: 0 }, { label: "x", input: NaN, output: 0 }])
    expect(parse(value)).toBeNull();
});
test("free models and one-sided rates do not divide by zero", () => {
  const free = { label: "free", input: 0n, output: 0n },
    output = { label: "output", input: 0n, output: 1000n };
  expect(equivalent(free, free, 1000n, 1000n)).toBe(0n);
  expect(equivalent(output, output, 1000n, 1000n)).toBe(1000n);
});
test("Claude 5.6 usage converts to GPT-6.3 Astra-equivalent tokens", () => {
  const astra = lookup("gpt-6.3-astra")!;
  expect(equivalent(lookup("claude-opus-5-6")!, astra, 4000n, 800n)).toBe(2400n);
  expect(equivalent(lookup("claude-sonnet-5-6")!, astra, 4000n, 800n)).toBe(1200n);
});
test("GPT-6.2 Sol and GPT-6.1 Terra usage convert to GPT-6.2 Astra-equivalent tokens", () => {
  const astra = lookup("gpt-6.2-astra")!,
    sol = lookup("gpt-6.2-sol")!,
    terra = lookup("gpt-6.1-terra")!;
  expect(astra).toEqual({ label: "astra", input: 8000n, output: 40000n });
  expect(sol).toEqual({ label: "sol", input: 2000n, output: 10000n });
  expect(terra).toEqual({ label: "terra", input: 1000n, output: 5000n });
  expect(equivalent(sol, astra, 4000n, 800n)).toBe(1200n);
  expect(equivalent(terra, astra, 8000n, 1600n)).toBe(1200n);
});
test("GPT-6.1 Sol usage converts to Astra-equivalent tokens", () => {
  const sol = lookup("gpt-6.1-sol")!,
    astra = lookup("gpt-6-astra")!;
  expect(sol).toEqual({ label: "sol", input: 2000n, output: 10000n });
  expect(equivalent(sol, astra, 5000n, 1000n)).toBe(1200n);
});
test("equivalent tokens rescale input and output separately", () => {
  const opus = lookup("claude-opus-5")!,
    haiku = lookup("claude-haiku-4-5")!;
  expect(equivalent(haiku, opus, 5000n, 1000n)).toBe(1200n);
  expect(equivalent(opus, opus, 5000n, 1000n)).toBe(6000n);
});
test("dynamically registered provider prices apply until unregistered", () => {
  const unregister = register([{ id: "custom-model-2", price: { label: "custom", input: 1500n, output: 7500n } }]);
  try {
    expect(lookup("custom-model-2-high")).toEqual({ label: "custom", input: 1500n, output: 7500n });
  } finally {
    unregister();
  }
  expect(lookup("custom-model-2-high")).toBeNull();
});
