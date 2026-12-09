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
      // Config is written first; an interrupted save may already have the new choice.
      if (!("dual_view" in files.config)) files.config.dual_view = viewer.agents === "all" ? "manual" : "sorted";
      delete viewer.agents;
      delete viewer.agent_sort;
    }
    if (
      viewer.onboarding_complete === true &&
      !("sidebar_layout_notice" in viewer) &&
      !(files.config && "compact_sidebar" in files.config)
    )
      viewer.sidebar_layout_notice = true;
    return value;
  },
  down(value) {
    const { viewer, config } = value as ViewerFiles;
    if (config?.dual_view === "manual" || config?.dual_view === "sorted") {
      viewer.agents = config.dual_view === "manual" ? "all" : "workspace";
      viewer.agent_sort = config.dual_view === "manual" ? "manual" : "activity";
      delete config.dual_view;
    }
    delete viewer.sidebar_layout_notice;
    return value;
  },
};
