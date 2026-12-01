import type { Revision } from "../formats";
import * as values from "../revision_values";

export const revision: Revision = {
  id: "e0e231d3321a",
  parent: "72fe276c9682",
  description: "Share launcher order and visibility across workspaces with per-workspace split-off",
  up: value => value,
  down(value) {
    if (value === null) return null;
    const runtime = values.object(values.object(value).runtime),
      order = Array.isArray(runtime.launcher_order) ? runtime.launcher_order : [],
      hidden = Array.isArray(runtime.launcher_hidden) ? runtime.launcher_hidden : [];
    for (const workspace of values.items(runtime, "workspaces")) {
      const fields = values.object(workspace);
      if (fields.launcher_custom !== true) {
        fields.launcher_order = structuredClone(order);
        fields.launcher_hidden = structuredClone(hidden);
      }
      delete fields.launcher_custom;
    }
    delete runtime.launcher_order;
    delete runtime.launcher_hidden;
    return value;
  },
};
