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
      files.config ??= {};
      const render = viewer.agents === "all" ? "dual_all" : "dual_workspace";
      const sort = viewer.agents === "all" ? "manual" : viewer.agent_sort === "activity" ? "activity" : "manual";
      // Config is written first; an interrupted save may already have the new choice.
      if (!("sidebar_render" in files.config)) files.config.sidebar_render = render;
      if (!("sidebar_sort" in files.config)) files.config.sidebar_sort = sort;
      delete viewer.agents;
      delete viewer.agent_sort;
    }
    return value;
  },
  down(value) {
    const { viewer, config } = value as ViewerFiles;
    if (config && ("sidebar_render" in config || "sidebar_sort" in config)) {
      const render = config.sidebar_render ?? "dual_workspace";
      if (render === "dual_all" || render === "dual_workspace") {
        viewer.agents = render === "dual_all" ? "all" : "workspace";
        viewer.agent_sort = config.sidebar_sort === "activity" ? "activity" : "manual";
      }
      delete config.sidebar_render;
      delete config.sidebar_sort;
    }
    return value;
  },
};
