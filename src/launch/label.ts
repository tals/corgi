//! Account name formatting in a launcher or Manage agents row.
import type { Label } from "../account_label";
import * as palette from "../palette";
import { ellipsis, type Writer } from "../text";

const attributes = { strong: "\x1b[1m", em: "\x1b[3m", del: "\x1b[9m", link: "\x1b[4m" };
export function write(w: Writer, name: string, label: Label | undefined, room: number, base: string) {
  const shown = ellipsis(name, room);
  if (!label) return w.write(shown);
  // A disambiguating suffix and a clipping ellipsis belong to the UI.
  let end = 0;
  while (end < shown.length && shown[end] === label.text[end]) end++;
  let at = 0;
  for (const run of label.runs) {
    if (at >= end) break;
    for (const mark of run.marks) w.write(mark === "codespan" ? palette.fg("accent") : attributes[mark]);
    w.write(shown.slice(at, Math.min(end, at + run.text.length)));
    if (run.marks.length) w.write(base);
    at += run.text.length;
  }
  w.write(shown.slice(end));
}
