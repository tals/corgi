import * as i18n from "./i18n";
import * as viewerRef from "./viewer_ref";
export type Direction = "left" | "right" | "up" | "down";
interface Values {
  "void": undefined;
  "usize": number;
  "[]const u8": string;
  "layout.Direction": Direction;
  "Side": "left" | "right";
  "Split": "right" | "down";
  "Signal": "term" | "kill";
  "Workspace": viewerRef.Workspace;
}
export type Action = {
  [Name in keyof typeof specs]: { name: Name } & ((typeof specs)[Name] extends "Workspace"
    ? { value: Values[(typeof specs)[Name]] }
    : { value?: Values[(typeof specs)[Name]] });
}[keyof typeof specs];
/** Saved bindings and command text precede selection of a concrete target. */
export type Template = {
  [Name in keyof typeof specs]: {
    name: Name;
    value?: (typeof specs)[Name] extends "Workspace" ? number : Values[(typeof specs)[Name]];
  };
}[keyof typeof specs];
export function bind(template: Template, selected: viewerRef.Workspace): Action {
  if (specs[template.name] !== "Workspace") return template as Action;
  const value = template.value as number | undefined;
  return {
    name: template.name,
    value: value ? viewerRef.workspace(viewerRef.parts(selected).machine, value) : selected,
  } as Action;
}
export const specs = {
  dock: "void",
  "cancel-dock": "void",
  "undo-layout": "void",
  "redo-layout": "void",
  machines: "void",
  connectivity: "void",
  new: "void",
  next: "void",
  prev: "void",
  "last-tab": "void",
  tab: "usize",
  "rename-tab": "void",
  rename: "[]const u8",
  "close-tab": "void",
  "move-tab": "Side",
  "new-workspace": "void",
  "edit-workspace": "void",
  "workspace-next": "void",
  "workspace-prev": "void",
  "last-workspace": "void",
  "choose-workspace": "void",
  worktrees: "Workspace",
  "worktree-next": "void",
  "worktree-prev": "void",
  "worktree-scroll": "layout.Direction",
  "worktree-close": "void",
  "worktree-select": "[]const u8",
  "worktree-agent": "usize",
  "worktree-enter": "void",
  "worktree-remove": "void",
  "worktree-confirm": "void",
  "worktree-stop": "void",
  "cancel-retry": "void",
  "worktree-refresh": "void",
  "worktree-review": "void",
  "startup-waits": "void",
  "startup-next": "void",
  "startup-prev": "void",
  "startup-select": "[]const u8",
  "startup-go": "[]const u8",
  "startup-kill": "[]const u8",
  "startup-close": "void",
  resources: "Workspace",
  "resource-next": "void",
  "resource-prev": "void",
  "resource-sort": "Side",
  "resource-tag": "void",
  "resource-tag-tree": "void",
  "resource-untag": "void",
  "resource-go": "void",
  "resource-signal": "Signal",
  "resource-close": "void",
  "git-next": "void",
  "git-prev": "void",
  "git-go": "void",
  "git-close": "void",
  "goto-workspace": "usize",
  "close-workspace": "void",
  "archive-workspace": "void",
  "archive-confirm": "void",
  "archive-cancel": "void",
  "archive-toggle": "void",
  "archive-scroll": "Side",
  "archive-next": "void",
  "archive-prev": "void",
  "archive-jump": "usize",
  "unarchive-workspace": "void",
  "toggle-archived-workspaces": "void",
  open: "[]const u8",
  "open-url": "[]const u8",
  "find-agent": "void",
  "focus-agent": "[]const u8",
  tricks: "void",
  "trick-next": "void",
  "trick-prev": "void",
  "trick-press": "[]const u8",
  "trick-close": "void",
  "choose-agent": "void",
  "agent-select-toggle": "void",
  "agent-select-range": "void",
  "agent-select-all": "void",
  "agent-select-clear": "void",
  "agent-select-up": "void",
  "agent-select-down": "void",
  "agent-select-menu": "void",
  "next-agent": "void",
  "prev-agent": "void",
  "last-agent": "void",
  attention: "void",
  "new-agent": "void",
  "star-agent": "usize",
  "star-session": "usize",
  mute: "void",
  focus: "layout.Direction",
  swap: "layout.Direction",
  "next-pane": "void",
  "prev-pane": "void",
  split: "Split",
  "resize-mode": "void",
  resize: "layout.Direction",
  zoom: "void",
  break: "void",
  join: "usize",
  close: "void",
  "undo-close": "void",
  hibernate: "void",
  wake: "void",
  "copy-mode": "void",
  paste: "void",
  copy: "[]const u8",
  "copy-link": "void",
  "open-image": "void",
  "open-file": "void",
  "download-file": "void",
  "link-next": "void",
  "link-prev": "void",
  "link-go": "void",
  "link-close": "void",
  detach: "void",
  sidebar: "void",
  "compact-sidebar": "void",
  review: "void",
  prompt: "void",
  setup: "void",
  moonlander: "void",
  help: "void",
  keybindings: "void",
  onboard: "void",
  relaunch: "[]const u8",
} as const satisfies Record<string, keyof Values>;
export function parse(name: string, value = ""): Template {
  if (!Object.hasOwn(specs, name)) throw new Error("UnknownAction");
  const parsed = parseValue(specs[name as keyof typeof specs], value);
  return (parsed === undefined ? { name } : { name, value: parsed }) as Template;
}
function parseValue(type: keyof Values, value: string): string | number | undefined {
  if (type === "void") return undefined;
  if (type === "usize" || type === "Workspace") {
    if (type === "Workspace" && !value) return 0;
    if (!/^\+?\d+$/.test(value)) throw new Error("BadValue");
    const number = Number(value);
    if (!Number.isSafeInteger(number)) throw new Error("BadValue");
    return number;
  }
  if (type === "[]const u8") return value;
  const values =
    type === "layout.Direction"
      ? ["left", "down", "up", "right"]
      : type === "Signal"
        ? ["term", "kill"]
        : ["left", "right"];
  if (type === "Split") values.splice(0, 2, "right", "down");
  if (!value && (type === "Side" || type === "Split")) value = "right";
  if (!values.includes(value)) throw new Error("BadValue");
  return value;
}
export function same(a: Action | Template, b: Action | Template): boolean {
  return a.name === b.name && a.value === b.value;
}
export function needsPane(action: Action | Template): boolean {
  return [
    "split",
    "zoom",
    "close",
    "hibernate",
    "wake",
    "close-tab",
    "rename-tab",
    "rename",
    "move-tab",
    "break",
    "resize",
    "resize-mode",
    "focus",
    "swap",
    "next-pane",
    "prev-pane",
    "next",
    "prev",
    "tab",
    "join",
    "copy-mode",
    "paste",
  ].includes(action.name);
}
/** Selection shortcuts belong to the focused agents list, never a child terminal. */
export function scope(action: Action | Template): "agents" | null {
  switch (action.name) {
    case "agent-select-toggle":
    case "agent-select-range":
    case "agent-select-all":
    case "agent-select-clear":
    case "agent-select-up":
    case "agent-select-down":
    case "agent-select-menu":
      return "agents";
    default:
      return null;
  }
}
export function title(action: Action | Template): string {
  if (action.name === "connectivity") return "Developer connectivity";
  const titles: Record<string, string> = {
    "undo-layout": i18n.t`Undo layout change`,
    "redo-layout": i18n.t`Redo layout change`,
    machines: "Filter workspace machines",
    onboard: i18n.t`Onboarding`,
    keybindings: i18n.t`Customize shortcuts`,
    new: i18n.t`New tab (agent picker)`,
    zoom: i18n.t`Zoom / unzoom pane`,
    close: i18n.t`Close pane`,
    hibernate: i18n.t`Hibernate pane`,
    wake: i18n.t`Resume pane`,
    "close-tab": i18n.t`Close tab`,
    "rename-tab": i18n.t`Rename tab`,
    sidebar: i18n.t`Toggle sidebar`,
    "compact-sidebar": i18n.t`Toggle compact sidebar`,
    review: i18n.t`Review changes`,
    prompt: i18n.t`Corgi prompt`,
    mute: i18n.t`Mute / unmute sounds`,
    "undo-close": i18n.t`Reopen last closed agent`,
    attention: i18n.t`Jump to attention`,
    "workspace-next": i18n.t`Next workspace`,
    "workspace-prev": i18n.t`Previous workspace`,
    "last-workspace": i18n.t`Last visited workspace`,
    "new-workspace": i18n.t`New workspace`,
    "edit-workspace": i18n.t`Edit workspace`,
    "close-workspace": i18n.t`Close workspace`,
    "archive-workspace": i18n.t`Archive workspace`,
    "unarchive-workspace": i18n.t`Unarchive workspace`,
    "choose-workspace": i18n.t`Choose workspace`,
    worktrees: i18n.t`Show worktrees`,
    "startup-waits": i18n.t`Show startup waits`,
    resources: i18n.t`Show resources`,
    "goto-workspace": i18n.t`Select workspace`,
    open: i18n.t`Open folder as workspace`,
    "open-url": i18n.t`Open link in browser`,
    "new-agent": i18n.t`New agent`,
    "star-agent": i18n.t`Star / unstar agent`,
    "star-session": i18n.t`Star / unstar headless agent`,
    "find-agent": i18n.t`Find agent`,
    tricks: i18n.t`Focus trick buttons`,
    "focus-agent": i18n.t`Jump to agent`,
    "choose-agent": i18n.t`Choose agent`,
    "agent-select-toggle": i18n.t`Agents: toggle selection`,
    "agent-select-range": i18n.t`Agents: select consecutive agents`,
    "agent-select-all": i18n.t`Agents: select all shown`,
    "agent-select-clear": i18n.t`Agents: clear selection`,
    "agent-select-up": i18n.t`Agents: extend selection up`,
    "agent-select-down": i18n.t`Agents: extend selection down`,
    "agent-select-menu": i18n.t`Agents: selection actions`,
    "next-agent": i18n.t`Next agent`,
    "prev-agent": i18n.t`Previous agent`,
    "last-agent": i18n.t`Last visited agent`,
    rename: i18n.t`Name tab`,
    "resize-mode": i18n.t`Resize mode`,
    "next-pane": i18n.t`Next pane`,
    "prev-pane": i18n.t`Previous pane`,
    break: i18n.t`Move pane to a new tab`,
    next: i18n.t`Next tab`,
    prev: i18n.t`Previous tab`,
    "last-tab": i18n.t`Last visited tab`,
    tab: i18n.t`Select tab`,
    join: i18n.t`Move pane into tab`,
    "copy-mode": i18n.t`Scroll / copy mode`,
    paste: i18n.t`Paste copied text`,
    copy: i18n.t`Copy text`,
    "copy-link": i18n.t`Copy hovered link`,
    "open-image": i18n.t`Open image`,
    "open-file": i18n.t`Open file`,
    "download-file": i18n.t`Download file`,
    setup: i18n.t`Setup`,
    moonlander: i18n.t`Play Moonlander`,
    help: i18n.t`All shortcuts`,
    detach: i18n.t`Detach`,
    relaunch: i18n.t`Relaunch viewer`,
  };
  const directions: Record<string, Record<string, string>> = {
    "split": { right: i18n.t`Split right`, down: i18n.t`Split down` },
    "resize": {
      left: i18n.t`Resize left`,
      right: i18n.t`Resize right`,
      up: i18n.t`Resize up`,
      down: i18n.t`Resize down`,
    },
    "focus": { left: i18n.t`Focus left`, right: i18n.t`Focus right`, up: i18n.t`Focus up`, down: i18n.t`Focus down` },
    "swap": { left: i18n.t`Swap left`, right: i18n.t`Swap right`, up: i18n.t`Swap up`, down: i18n.t`Swap down` },
    "move-tab": { left: i18n.t`Move tab left`, right: i18n.t`Move tab right` },
  };
  const direction = directions[action.name]?.[String(action.value)];
  if (direction) return direction;
  return titles[action.name] ?? action.name.replaceAll("-", " ");
}
export const Action = { parse, same, needsPane, title };
