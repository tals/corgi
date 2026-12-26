import type { Revision } from "../formats";
import type { ViewerFiles } from "../revision_values";

type Config = NonNullable<ViewerFiles["config"]>;
const renders = ["unified_workspace", "unified_all", "dual_workspace", "dual_all"] as const;
const flat = ["sidebar_render", "sidebar_sorts", "sidebar_brand_icons", "sidebar_position"] as const;
const isRecord = (value: unknown): value is Config =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** A config restored from dotfiles can predate viewer.json's stamped revision. */
export function groupSidebar(config: Config): Config {
  if (!flat.some(key => Object.hasOwn(config, key))) return config;
  const next = { ...config };
  const sidebar: Config = {};
  const render = renders.find(value => value === config.sidebar_render);
  if (render) [sidebar.mode, sidebar.scope] = render.split("_");
  if ("sidebar_position" in config) sidebar.position = config.sidebar_position;
  if ("sidebar_brand_icons" in config) sidebar.brand_icons = config.sidebar_brand_icons;
  const sorts = config.sidebar_sorts;
  if (isRecord(sorts)) {
    // The only sort carried forward is the one the viewer was actually using.
    const sort = sorts[render ?? "dual_workspace"];
    if (sort === "activity" || sort === "manual") sidebar.sort = sort;
  }
  for (const key of flat) delete next[key];
  if (render) {
    delete next.compact_sidebar;
    delete next.compact_grouping;
    delete next.dual_view;
  }
  if (isRecord(config.sidebar)) next.sidebar = { ...sidebar, ...config.sidebar };
  else if (!Object.hasOwn(config, "sidebar") && Object.keys(sidebar).length) next.sidebar = sidebar;
  return next;
}

export const revision: Revision = {
  id: "75411f41d848",
  parent: "680d913ef70f",
  description: "Group sidebar preferences and save one sort",
  up(value) {
    const files = value as ViewerFiles;
    if (files.config) files.config = groupSidebar(files.config);
    return value;
  },
  down(value) {
    const { config } = value as ViewerFiles;
    if (!config || !isRecord(config.sidebar)) return value;
    const sidebar = { ...config.sidebar };
    if ("mode" in sidebar || "scope" in sidebar)
      config.sidebar_render = `${sidebar.mode === "unified" ? "unified" : "dual"}_${sidebar.scope === "all" ? "all" : "workspace"}`;
    if (sidebar.sort === "activity" || sidebar.sort === "manual")
      config.sidebar_sorts = Object.fromEntries(renders.map(render => [render, sidebar.sort]));
    if ("position" in sidebar) config.sidebar_position = sidebar.position;
    if ("brand_icons" in sidebar) config.sidebar_brand_icons = sidebar.brand_icons;
    for (const key of ["mode", "scope", "sort", "position", "brand_icons"]) delete sidebar[key];
    if (Object.keys(sidebar).length) config.sidebar = sidebar;
    else delete config.sidebar;
    return value;
  },
};
