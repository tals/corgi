//! Setup's workspace page: how auto-order sorts, fades and archives the
//! workspaces of every connected machine, and how this computer tints the
//! workspace list. `corgi_setup.ts` draws its lines and carries out what
//! its options apply.
import * as i18n from "./i18n";
import * as workspaceActivity from "./workspace_activity";
import type { Preferences } from "./preferences";
import type { Line, Option, SliderId } from "./corgi_setup";

/** What the page shows: this machine's auto-order settings, null when its
 * Corgi is too old for them, and each other machine's, null likewise. */
export type PageInput = {
  auto_order: workspaceActivity.Settings | null;
  others: { name: string; order: workspaceActivity.Settings | null; rejected: boolean }[];
  prefs: Preferences;
  /** A slider's value as shown, a drag's while it lasts. */
  preview: (id: SliderId) => number;
};

/** The page's rows, top to bottom. */
export function lines(input: PageInput): Line[] {
  const { auto_order: order, prefs } = input,
    lead = (text: string): Line => ({ tag: "lead", text }),
    option = (o: Option): Line => ({ tag: "option", option: o, index: 0 }),
    title = (text: string): Line => ({ tag: "title", text }),
    blank: Line = { tag: "blank" },
    here = i18n.t`this computer`,
    slider = (label: string, id: SliderId, disabled = false): Line[] => [
      option({
        label,
        detail: here,
        mark: "none",
        apply: null,
        action: i18n.t`adjust`,
        slider: input.preview(id),
        slider_id: id,
        disabled,
      }),
      { tag: "intensity", slider: id },
      { tag: "intensity_ends", slider: id },
    ];
  // This computer's choices that need auto-order: dimmed while the switch
  // reads off or this machine has none, their values kept.
  const dimmed = sliderDimmed("workspace_active_tint", order),
    combine = option({
      label: i18n.t`Combine active workspaces`,
      mark: "none",
      detail: here,
      apply: { kind: "combine_active", on: !prefs.combine_active_workspaces },
      action: prefs.combine_active_workspaces ? i18n.t`turn off` : i18n.t`turn on`,
      toggle: prefs.combine_active_workspaces,
      flush: true,
      disabled: dimmed,
    }),
    // This computer's tints, the whole list's first; the active one needs auto-order.
    tints: Line[] = [
      blank,
      ...slider(i18n.t`Workspace tint`, "workspace_tint"),
      ...slider(i18n.t`Active workspaces tint`, "workspace_active_tint", dimmed),
      ...(dimmed ? [{ tag: "note", text: i18n.t`Applies while auto-order is on.` } as Line] : []),
    ];
  if (!order)
    return [
      title(i18n.t`Workspaces`),
      lead(i18n.t`This machine's Corgi is too old to order workspaces by activity.`),
      blank,
      combine,
      ...tints,
    ];
  // Other machines get every change too. Under each setting, one note
  // names those that differ, with their value.
  const others = input.others.flatMap(m => (m.order ? [{ name: m.name, order: m.order }] : [])),
    list = (parts: string[]) => new Intl.ListFormat(i18n.language()).format(parts),
    note = (parts: string[], text: (list: string) => string): Line[] =>
      parts.length === 0 ? [] : [{ tag: "note", text: text(list(parts)) }],
    apart = (field: keyof workspaceActivity.Settings) => others.filter(m => m.order[field] !== order[field]);
  const threshold = (field: Threshold, heading: string): Line[] => [
    blank,
    { tag: "caption", text: heading },
    ...thresholdChoices(field, order[field]).map(minutes =>
      option({
        label: minutesLabel(minutes),
        detail: "",
        mark: minutes === order[field] ? "on" : "off",
        // The one in use sends the values shown again, to every machine.
        apply: { kind: "auto_order_threshold", field, minutes },
        action: i18n.t`use`,
        // Stale stays longer than the pause and shorter than archive.
        disabled: !workspaceActivity.valid({ ...order, [field]: minutes }),
      }),
    ),
    ...note(
      apart(field).map(({ name, order: theirs }) => {
        const value = minutesLabel(theirs[field]);
        return i18n.t`${value} on ${name}`;
      }),
      values => values,
    ),
  ];
  const pause = minutesLabel(order.pause_after);
  return [
    title(i18n.t`Workspaces`),
    lead(i18n.t`Busy workspaces stay on top and idle ones sink, fade and are archived, on every connected machine.`),
    blank,
    option({
      label: i18n.t`Auto-order workspaces`,
      detail: "",
      mark: "none",
      apply: { kind: "auto_order", on: !order.enabled },
      action: order.enabled ? i18n.t`turn off` : i18n.t`turn on`,
      toggle: order.enabled,
      flush: true,
    }),
    ...note(
      apart("enabled").map(m => m.name),
      names => (order.enabled ? i18n.t`off on ${names}` : i18n.t`on on ${names}`),
    ),
    // Among the options, so a short frame scrolls to them.
    ...note(
      input.others.flatMap(m => (m.order ? [] : [m.name])),
      names => i18n.t`Too old to order workspaces by activity: ${names}`,
    ),
    ...note(
      input.others.flatMap(m => (m.rejected ? [m.name] : [])),
      names => i18n.t`${names} did not accept the change`,
    ),
    combine,
    ...threshold("stale_after", i18n.t`Stale after idle for`),
    ...threshold("archive_after", i18n.t`Archive after idle for`),
    blank,
    {
      tag: "note",
      text: i18n.t`Idle time stops after ${pause} with no activity anywhere. Workspaces running a program, waiting on you or on screen are never archived.`,
    },
    ...tints,
  ];
}

/** Whether slider `id` is dimmed for this machine's auto-order settings: the
 * active tint needs auto-order on. */
export function sliderDimmed(id: SliderId, order: workspaceActivity.Settings | null): boolean {
  return id === "workspace_active_tint" && !order?.enabled;
}

/** A workspace auto-order threshold setup offers; the pause stays at its
 * default unless settings.json sets it. */
export type Threshold = "stale_after" | "archive_after";
/** The preset minutes each threshold offers; null is Off. */
const threshold_presets: Record<Threshold, (number | null)[]> = {
  stale_after: [10, 15, 30, 60],
  archive_after: [60, 120, 240, 480, 720, 1440, null],
};
/** A threshold's presets, with `current` among them in order when the
 * settings file holds another value. */
export function thresholdChoices(field: Threshold, current: number | null): (number | null)[] {
  const presets = threshold_presets[field];
  if (presets.includes(current)) return presets;
  const at = presets.findIndex(m => m === null || (current !== null && m > current));
  return at < 0 ? [...presets, current] : [...presets.slice(0, at), current, ...presets.slice(at)];
}
/** Minutes as setup shows them: whole hours in hours, null as Off. */
export function minutesLabel(minutes: number | null): string {
  if (minutes === null) return i18n.t`Off`;
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return i18n.t`${hours} h`;
  }
  return i18n.t`${minutes} min`;
}
