import { test, expect } from "bun:test";
import * as modelUpgrade from "./model_upgrade";

test("upgrades older versioned models to the highest newer version in the same series", () => {
  expect(
    modelUpgrade.upgraded("claude-opus-4-5", [
      { id: "claude-opus-4-6" },
      { id: "claude-opus-4-7" },
      { id: "claude-sonnet-4-6" },
    ]),
  ).toBe("claude-opus-4-7");
  expect(modelUpgrade.upgraded("claude-sonnet-4-5-20250929", [{ id: "claude-sonnet-4-6" }])).toBe("claude-sonnet-4-6");
  expect(modelUpgrade.upgraded("gpt-5.3-codex", [{ id: "gpt-5.4-codex" }, { id: "gpt-5.4-codex-mini" }])).toBe(
    "gpt-5.4-codex",
  );
  expect(modelUpgrade.upgraded("gpt-6-sol", [{ id: "gpt-6.1-sol" }, { id: "gpt-6.2-sol" }])).toBe("gpt-6.2-sol");
  expect(modelUpgrade.upgraded("gemini-3.8-flash", [{ id: "gemini-4-flash" }])).toBe("gemini-4-flash");
  expect(modelUpgrade.upgraded("anthropic/claude-opus-4-6", [{ id: "anthropic/claude-opus-4-7" }])).toBe(
    "anthropic/claude-opus-4-7",
  );
});

test("never downgrades, touches floating aliases, or crosses routes, families, or variants", () => {
  expect(modelUpgrade.upgraded("claude-opus-4-7", [{ id: "claude-opus-4-6" }])).toBeNull();
  expect(modelUpgrade.upgraded("opus", [{ id: "claude-opus-4-7" }])).toBeNull();
  expect(modelUpgrade.upgraded("sonnet", [{ id: "claude-sonnet-4-6" }])).toBeNull();
  expect(modelUpgrade.upgraded("claude-opus-4-6", [{ id: "claude-sonnet-5-0" }])).toBeNull();
  expect(modelUpgrade.upgraded("anthropic/claude-opus-4-6", [{ id: "openrouter/claude-opus-4-7" }])).toBeNull();
  expect(modelUpgrade.upgraded("claude-opus-4-6", [{ id: "claude-opus-4-7-fast" }])).toBeNull();
  expect(modelUpgrade.upgraded("claude-opus-4-6", [{ id: "claude-opus-4-7-preview" }])).toBeNull();
  expect(modelUpgrade.upgraded("claude-opus-4-6-fast", [{ id: "claude-opus-4-7-fast" }])).toBe("claude-opus-4-7-fast");
});

test("preserves [1m], dated snapshot order, and effort suffixes", () => {
  // Non-1M does not upgrade to explicit [1m].
  expect(modelUpgrade.upgraded("claude-opus-4-5", [{ id: "claude-opus-4-6[1m]" }])).toBeNull();
  // [1m] upgrades to [1m] or to a natively 1M newer model (Opus 4.7+), but not a 200k newer model.
  expect(modelUpgrade.upgraded("claude-opus-4-5[1m]", [{ id: "claude-opus-4-6" }])).toBeNull();
  expect(modelUpgrade.upgraded("claude-opus-4-5[1m]", [{ id: "claude-opus-4-6[1m]" }])).toBe("claude-opus-4-6[1m]");
  expect(modelUpgrade.upgraded("claude-opus-4-6[1m]", [{ id: "claude-opus-4-7" }])).toBe("claude-opus-4-7");
  // Dated snapshots upgrade to newer dates of the same version, while undated canonical IDs stay undated.
  expect(modelUpgrade.upgraded("claude-opus-4-5-20251101", [{ id: "claude-opus-4-5-20251201" }])).toBe(
    "claude-opus-4-5-20251201",
  );
  expect(modelUpgrade.upgraded("claude-opus-4-5", [{ id: "claude-opus-4-5-20251201" }])).toBeNull();
  // Effort suffixes only match the same effort suffix.
  expect(modelUpgrade.upgraded("gemini-4-neon-xhigh", [{ id: "gemini-5-neon" }])).toBeNull();
  expect(modelUpgrade.upgraded("gemini-4-neon-xhigh", [{ id: "gemini-5-neon-xhigh" }])).toBe("gemini-5-neon-xhigh");
  expect(modelUpgrade.upgraded("gemini-4-neon", [{ id: "gemini-5-neon-xhigh" }])).toBeNull();
  // Prefer canonical native-1M ID over explicit [1m] for the same version regardless of order.
  expect(modelUpgrade.upgraded("claude-opus-4-6[1m]", [{ id: "claude-opus-4-7[1m]" }, { id: "claude-opus-4-7" }])).toBe(
    "claude-opus-4-7",
  );
  // Ignore oversized IDs beyond the 512-byte option limit.
  expect(modelUpgrade.upgraded("claude-opus-4-6", [{ id: "claude-opus-4-7-" + "a".repeat(520) }])).toBeNull();
  // Exclude models whose access check failed (`ready: false`).
  expect(modelUpgrade.upgraded("claude-opus-4-6", [{ id: "claude-opus-4-7", ready: false }])).toBeNull();
  expect(
    modelUpgrade.upgraded("claude-opus-4-5", [
      { id: "claude-opus-4-7", ready: false },
      { id: "claude-opus-4-6", ready: true },
    ]),
  ).toBe("claude-opus-4-6");
});

test("never crosses Bedrock regional prefixes, Bedrock version suffixes, or Vertex @ formats", () => {
  const bedrockUs45 = "us.anthropic.claude-sonnet-4-5-20250929-v1:0";
  const bedrockUs46 = "us.anthropic.claude-sonnet-4-6-20260101-v1:0";
  const bedrockEu46 = "eu.anthropic.claude-sonnet-4-6-20260101-v1:0";
  const vertex45 = "claude-sonnet-4-5@20250929";
  const vertex46 = "claude-sonnet-4-6@20260101";

  // Same backend upgrades cleanly.
  expect(modelUpgrade.upgraded(bedrockUs45, [{ id: bedrockUs46 }])).toBe(bedrockUs46);
  expect(modelUpgrade.upgraded(vertex45, [{ id: vertex46 }])).toBe(vertex46);

  // Cross-backend or cross-region upgrades are refused.
  expect(modelUpgrade.upgraded(bedrockUs45, [{ id: "claude-sonnet-4-6" }])).toBeNull();
  expect(modelUpgrade.upgraded(bedrockUs45, [{ id: bedrockEu46 }])).toBeNull();
  expect(modelUpgrade.upgraded("claude-sonnet-4-5", [{ id: bedrockUs46 }])).toBeNull();
  expect(modelUpgrade.upgraded("claude-sonnet-4-5", [{ id: vertex46 }])).toBeNull();
  expect(modelUpgrade.upgraded(vertex45, [{ id: "claude-sonnet-4-6" }])).toBeNull();
});

test("mergeObserved keeps only the newest usable versioned model per series", () => {
  expect(
    modelUpgrade.mergeObserved([], [{ id: "opus" }, { id: "gpt-6.2-sol" }, { id: "gpt-6.3-sol", ready: false }]),
  ).toEqual(["gpt-6.2-sol"]);
  // Observing the same or an older version returns null (unchanged).
  expect(modelUpgrade.mergeObserved(["gpt-6.2-sol"], [{ id: "gpt-6.2-sol" }, { id: "gpt-6.1-sol" }])).toBeNull();
  // Observing a newer version replaces the older frontier in place.
  expect(modelUpgrade.mergeObserved(["gpt-6.2-sol"], [{ id: "gpt-6.3-sol" }])).toEqual(["gpt-6.3-sol"]);
  // Distinct series coexist.
  expect(modelUpgrade.mergeObserved(["gpt-6.3-sol"], [{ id: "claude-opus-4-7" }])).toEqual([
    "gpt-6.3-sol",
    "claude-opus-4-7",
  ]);
});
