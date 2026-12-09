import { expect, test } from "bun:test";
import * as preferences from "../preferences";
import * as state_formats from "./state_formats";
import type { ViewerFiles } from "./revision_values";

const history = state_formats.viewer,
  copied = "3bc5f3ca7f53";

test.each([
  ["ctrl_a", "ctrl+a", "ctrl_a"],
  ["ctrl_b", "ctrl+b", "ctrl_b"],
  ["f9", "f9", "ctrl_b"],
  ["ctrl+space", "ctrl+space", "ctrl_b"],
  ["ctrl+\\", "ctrl+\\", "ctrl_b"],
  ["not-a-key", "not-a-key", "ctrl_b"],
])("prefix migration preserves %s on upgrade and uses the old choices on downgrade", (before, after, down) => {
  const original = { viewer: { onboarding_complete: true }, config: { prefix: before, future: true } },
    up = history.up(original, "50cd70f93bfd") as ViewerFiles;
  expect(up).toEqual({
    viewer: { onboarding_complete: true, sidebar_layout_notice: true },
    config: { prefix: after, future: true },
  });
  expect(history.up(up, "50cd70f93bfd")).toEqual(up);
  expect(history.down(up, "50cd70f93bfd")).toEqual({ ...original, config: { prefix: down, future: true } });
  expect(original.config.prefix).toBe(before);
});

test.each([copied, "d495e64414cb", "67a3f5d4cd43"])(
  "viewer migration restores settings only when downgrading to %s",
  target => {
    const state = { onboarding_complete: true, sidebar_width: 40, future_state: 1 },
      settings = {
        preset: "tmux",
        prefix: "ctrl_a",
        language: "ja",
        theme: "animal_style",
        corgi_intensity: 75,
        resources: { enabled: false },
        keys: { worktrees: "ctrl+alt+g", new: [] },
        worktree_folder: "$PROJECT_ROOT/.worktrees/$NAME",
      },
      config = { ...settings, future_config: 1 },
      original = { viewer: { ...state, ...settings, theme: "corgi" }, config };
    const up = history.up(original, copied) as ViewerFiles;
    expect(up).toEqual({
      viewer: { ...state, sidebar_layout_notice: true },
      config: { ...config, prefix: "ctrl+a" },
    });
    expect(original.viewer.theme).toBe("corgi");
    const down = history.down(up, target) as ViewerFiles;
    expect(down.config).toEqual(config);
    expect(down.viewer).toEqual({
      ...state,
      ...settings,
      keys: { "worktrees:0": "ctrl+alt+g", new: [] },
    });
    expect(history.up(down, target)).toEqual(up);
  },
);

test("an absent config does not revive copied settings", () => {
  const state = { onboarding_complete: true },
    up = history.up({ viewer: { ...state, theme: "animal_style" }, config: null }, copied);
  expect(up).toEqual({ viewer: { ...state, sidebar_layout_notice: true }, config: null });
  expect(history.down(up, copied)).toEqual({ viewer: state, config: null });
});

test.each([copied, "d495e64414cb", "67a3f5d4cd43"])(
  "export to %s keeps skipped settings out of the legacy viewer",
  target => {
    const state = { format: history.current, onboarding_complete: true, sidebar_width: 45 },
      config = {
        prefix: "hyper_q",
        resources: { enabled: "maybe" },
        keys: { new: "alt+x", bogus: "ctrl+y", close: "alt+x", worktrees: "alt+w", "worktrees:0": "ctrl+a" },
        future_setting: true,
      },
      files = { viewer: state, config },
      down = preferences.downgrade(files, target);
    const expected = {
      onboarding_complete: true,
      sidebar_width: 45,
      prefix: "ctrl_b",
      keys: { new: "alt+x", "worktrees:0": "alt+w" },
    };
    expect(down.viewer).toEqual(target === "67a3f5d4cd43" ? expected : { ...expected, format: target });
    expect(down.config).toEqual({ ...config, prefix: "ctrl_b" });
    expect((history.up(down, target) as ViewerFiles).config).toEqual({ ...config, prefix: "ctrl+b" });
    expect(files.viewer.format).toBe(history.current);
  },
);
