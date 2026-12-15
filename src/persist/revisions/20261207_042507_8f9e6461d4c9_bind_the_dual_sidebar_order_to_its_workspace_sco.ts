import type { Revision } from "../formats";
import type { ViewerFiles } from "../revision_values";

export const revision: Revision = {
  id: "8f9e6461d4c9",
  parent: "7f791e9ff70d",
  description: "Bind the dual sidebar order to its workspace scope",
  up(value) {
    const files = value as ViewerFiles;
    const { viewer } = files;
    if ("agents" in viewer || "agent_sort" in viewer) {
      // Config is written first; an interrupted save or existing config choice wins.
      const hasConfig =
        files.config != null &&
        ("sidebar_render" in files.config || "sidebar_sort" in files.config || "sidebar_sorts" in files.config);
      if (!hasConfig) {
        const render = viewer.agents === "all" ? "dual_all" : "dual_workspace";
        const sort = viewer.agent_sort;
        if (render === "dual_all" || sort === "activity" || sort === "manual") {
          files.config ??= {};
          files.config.sidebar_render = render;
          files.config.sidebar_sort = sort === "activity" ? "activity" : "manual";
        }
      }
      delete viewer.agents;
      delete viewer.agent_sort;
    }
    return value;
  },
  down(value) {
    const { viewer, config } = value as ViewerFiles;
    if (config && ("sidebar_render" in config || "sidebar_sort" in config)) {
      const render = config.sidebar_render ?? "dual_workspace";
      // Older viewers have two lists, but can still show the active scope and order.
      viewer.agents = render === "dual_all" || render === "unified_all" ? "all" : "workspace";
      viewer.agent_sort = config.sidebar_sort === "manual" ? "manual" : "activity";
      delete config.sidebar_render;
      delete config.sidebar_sort;
    }
    return value;
  },
};
