import { expect, test } from "bun:test";
import * as order from "./order";

test("append puts a newly added row after existing custom order and remaining rows", () => {
  const listed = ["codex", "claude", "profile:a", "custom0"] as const;
  // An un-reordered workspace preserves its prior order and appends the new row last.
  expect(order.append([], listed, "omp")).toEqual(["codex", "claude", "profile:a", "custom0", "omp"]);
  // A custom-ordered workspace preserves its custom order and appends the new row last.
  expect(order.append(["profile:a", "codex", "claude", "custom0"], listed, "omp")).toEqual([
    "profile:a",
    "codex",
    "claude",
    "custom0",
    "omp",
  ]);
  // A stale or polluted entry for the added row moves from its old spot to the end.
  expect(order.append(["omp", "profile:a", "codex"], listed, "omp")).toEqual([
    "profile:a",
    "codex",
    "claude",
    "custom0",
    "omp",
  ]);
  // Workspace-specific rows already in the workspace order stay ahead of remaining rows.
  expect(order.append(["pi", "codex"], listed, "omp")).toEqual([
    "pi",
    "codex",
    "claude",
    "profile:a",
    "custom0",
    "omp",
  ]);
  // Adding a second row appends after the first.
  const first = order.append([], listed, "omp");
  expect(order.append(first, [...listed, "omp"], "pi")).toEqual([
    "codex",
    "claude",
    "profile:a",
    "custom0",
    "omp",
    "pi",
  ]);
});
