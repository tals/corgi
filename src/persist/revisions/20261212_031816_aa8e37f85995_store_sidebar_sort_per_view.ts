import type { Revision } from "../formats";
import type { ViewerFiles } from "../revision_values";

const renders = new Set(["unified_workspace", "unified_all", "dual_workspace", "dual_all"]);
const isSort = (value: unknown): value is "activity" | "manual" => value === "activity" || value === "manual";
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export const revision: Revision = {
  id: "aa8e37f85995",
  parent: "8f9e6461d4c9",
  description: "Store sidebar sort per view",
  up(value) {
    const { config } = value as ViewerFiles;
    if (config && "sidebar_sort" in config) {
      const sort = config.sidebar_sort;
      if (isSort(sort)) {
        const render =
          typeof config.sidebar_render === "string" && renders.has(config.sidebar_render)
            ? config.sidebar_render
            : "dual_workspace";
        const existing = isRecord(config.sidebar_sorts) ? config.sidebar_sorts : {};
        if (!(render in existing)) config.sidebar_sorts = { ...existing, [render]: sort };
      }
      delete config.sidebar_sort;
    }
    return value;
  },
  down(value) {
    const { config } = value as ViewerFiles;
    if (config && "sidebar_sorts" in config) {
      const sorts = config.sidebar_sorts;
      if (isRecord(sorts)) {
        const render =
          typeof config.sidebar_render === "string" && renders.has(config.sidebar_render)
            ? config.sidebar_render
            : "dual_workspace";
        const sort = sorts[render];
        config.sidebar_sort = isSort(sort) ? sort : "activity";
      }
      delete config.sidebar_sorts;
    }
    return value;
  },
};
