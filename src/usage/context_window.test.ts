import { test, expect } from "bun:test";
import { Reading, Points, View } from "./context_window";
import * as claudeUsage from "../providers/claude/usage";
import * as codexUsage from "../providers/codex/usage";
import { Model } from "../providers/model";
test("claude counts the latest main-chain call's input side against its model window", () => {
  const reading = new Reading();
  const value = {
    type: "assistant",
    timestamp: "2026-09-27T17:29:27.178Z",
    message: {
      model: "claude-opus-5-5",
      usage: {
        input_tokens: 2,
        cache_creation_input_tokens: 1160,
        cache_read_input_tokens: 251596,
        output_tokens: 795,
      },
    },
  };
  claudeUsage.context(reading, value);
  expect(reading.used).toBe(252758n);
  expect(reading.window).toBe(1000000n);
  expect(reading.model.id.text()).toBe("claude-opus-5-5");
  claudeUsage.context(reading, {
    ...value,
    isSidechain: true,
    message: { model: "claude-opus-5-5", usage: { input_tokens: 9 } },
  });
  claudeUsage.context(reading, {
    type: "system",
    isSidechain: true,
    subtype: "compact_boundary",
    timestamp: value.timestamp,
    compactMetadata: { trigger: "auto", preTokens: 150000, postTokens: 9000 },
  });
  claudeUsage.context(reading, {
    ...value,
    message: { model: "<synthetic>", usage: { input_tokens: 0 } },
  });
  expect(reading.used).toBe(252758n);
  expect(reading.auto_compaction).toBe(0n);
  claudeUsage.context(reading, {
    ...value,
    message: {
      model: "claude-haiku-4-5-20251001",
      usage: { input_tokens: 40000 },
    },
  });
  expect(reading.window).toBe(200000n);
});
test("claude compactions reset the level and only automatic ones teach the compaction point", () => {
  const reading = new Reading();
  claudeUsage.context(reading, {
    type: "system",
    subtype: "compact_boundary",
    timestamp: "2026-09-27T17:31:25.260Z",
    compactMetadata: { trigger: "manual", preTokens: 253553, postTokens: 6070 },
  });
  expect(reading.used).toBe(6070n);
  expect(reading.auto_compaction).toBe(0n);
  claudeUsage.context(reading, {
    type: "user",
    timestamp: "2026-09-27T19:00:40.000Z",
    message: { role: "user", content: [{ type: "tool_result", content: "ok" }] },
  });
  claudeUsage.context(reading, {
    type: "system",
    subtype: "compact_boundary",
    timestamp: "2026-09-27T19:02:00.000Z",
    compactMetadata: { trigger: "auto", preTokens: 412000, postTokens: 9100 },
  });
  expect(reading.used).toBe(9100n);
  expect(reading.auto_compaction).toBe(412000n);
  claudeUsage.context(reading, {
    type: "assistant",
    timestamp: "2026-09-27T19:03:00.000Z",
    message: { model: "claude-opus-5-5", usage: { input_tokens: 11000 } },
  });
  expect(reading.at).toBe(Date.parse("2026-09-27T19:03:00.000Z"));
  expect(reading.auto_compaction_at).toBe(Date.parse("2026-09-27T19:02:00.000Z"));
});
test("claude compactions of an idle session don't teach the compaction point", () => {
  const reading = new Reading(),
    prompt = (content: any) =>
      claudeUsage.context(reading, { type: "user", timestamp: "2026-10-13T02:22:56.300Z", message: { content } });
  const compact = (preTokens: number) =>
    claudeUsage.context(reading, {
      type: "system",
      subtype: "compact_boundary",
      timestamp: "2026-10-13T03:20:02.405Z",
      compactMetadata: { trigger: "auto", preTokens, postTokens: 9720 },
    });
  prompt("what about controller.ts being mega");
  claudeUsage.context(reading, { type: "system", subtype: "turn_duration", timestamp: "2026-10-13T02:25:38.500Z" });
  compact(218561);
  expect(reading.used).toBe(9720n);
  expect(reading.auto_compaction).toBe(0n);
  claudeUsage.context(reading, {
    type: "user",
    isCompactSummary: true,
    timestamp: "2026-10-13T03:20:02.401Z",
    message: { content: "This session is being continued from a previous conversation" },
  });
  compact(9800);
  expect(reading.auto_compaction).toBe(0n);
  prompt("go on");
  prompt([{ type: "text", text: "[Request interrupted by user]" }]);
  compact(341002);
  expect(reading.auto_compaction).toBe(0n);
  prompt("<command-name>/model</command-name>");
  prompt("<local-command-stdout>Set model to Opus</local-command-stdout>");
  compact(396151);
  expect(reading.auto_compaction).toBe(0n);
  prompt("go on");
  compact(967717);
  expect(reading.auto_compaction).toBe(967717n);
});
test("codex reads the last call and the reported window, ignoring null info", () => {
  const reading = new Reading(),
    value = {
      timestamp: "2026-09-06T02:08:31.286Z",
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: {
            input_tokens: 5730919,
            output_tokens: 26352,
            total_tokens: 5757271,
          },
          last_token_usage: {
            input_tokens: 93139,
            cached_input_tokens: 92032,
            output_tokens: 529,
            total_tokens: 93668,
          },
          model_context_window: 258400,
        },
      },
    };
  codexUsage.context(reading, value);
  expect(reading.used).toBe(93668n);
  expect(reading.window).toBe(258400n);
  codexUsage.context(reading, {
    ...value,
    payload: { type: "token_count", info: null } as any,
  });
  expect(reading.used).toBe(93668n);
  expect(reading.view(new Points()).percent()).toBe(36n);
});
test("pressure follows the reading's compaction point, else one learned for its model, and bands at 70% and 85%", () => {
  const points = new Points(),
    reading = new Reading();
  Object.assign(reading, {
    used: 300000n,
    window: 1000000n,
    at: 1,
    model: Model.resolve("claude-opus-5-5"),
  });
  expect(reading.view(points).pressure()).toBe(0.3);
  points.learn("claude-opus-5-5", 400000n, 1);
  expect(reading.view(points).pressure()).toBe(0.75);
  expect(reading.view(points).percent()).toBe(30n);
  reading.auto_compaction = 350000n;
  expect(reading.view(points).compacts_at).toBe(350000n);
  expect(new View().pressure()).toBeNull();
  expect(new View({ used: 70n, window: 100n, at: 1 }).band()).toBe("near");
  expect(new View({ used: 85n, window: 100n, at: 1 }).band()).toBe("high");
});

test("replayed compactions do not change another session's context band", () => {
  const points = new Points(),
    model = Model.resolve("claude-opus-5-5"),
    reading = new Reading();
  Object.assign(reading, { used: 735436n, window: model.window, at: 3, model });
  const id = model.id.text();
  points.learn(id, 371590n, 0);
  expect(reading.view(points).compacts_at).toBe(0n);
  points.learn(id, 871147n, 2);
  expect(reading.view(points).band()).toBe("near");
  points.learn(id, 371590n, 1);
  points.learn(id, 371590n, 0);
  expect(reading.view(points).band()).toBe("near");
  expect(reading.view(points).percent()).toBe(74n);
  points.learn(id, 371590n, 3);
  points.learn(id, 871147n, 2);
  expect(reading.view(points).band()).toBe("high");
  expect(reading.view(points).percent()).toBe(74n);
});
