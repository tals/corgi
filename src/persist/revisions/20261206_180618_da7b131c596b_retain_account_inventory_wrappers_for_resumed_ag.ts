import * as values from "../revision_values";
import type { Revision } from "../formats";

export const revision: Revision = {
  id: "da7b131c596b",
  parent: "6c574b63e0a3",
  description: "Retain account inventory wrappers for resumed agents",
  up: value => value,
  down(value) {
    if (!value) return value;
    const runtime = values.object(values.object(value).runtime);
    for (const pane of [...values.items(runtime, "panes"), ...values.items(runtime, "closed")]) {
      const agent = values.object(pane).launch?.agent;
      if (agent) delete values.object(agent).wrapper;
    }
    return value;
  },
};
