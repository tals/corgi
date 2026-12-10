import type { Revision } from "../formats";

export const revision: Revision = {
  id: "5f31cbdbd879",
  parent: "6c574b63e0a3",
  description: "Add pane status for companion programs",
  // Older checkpoints have no pane status; downgrades strip it from panes.
  up: value => value,
  down: value => {
    if (!value || typeof value !== "object") return value;
    const strip = (panes: unknown) => {
      if (!Array.isArray(panes)) return;
      for (const pane of panes) if (pane && typeof pane === "object") delete (pane as Record<string, unknown>).status;
    };
    const record = value as Record<string, unknown>;
    strip(record.panes);
    if (record.runtime && typeof record.runtime === "object") strip((record.runtime as Record<string, unknown>).panes);
    return value;
  },
};
