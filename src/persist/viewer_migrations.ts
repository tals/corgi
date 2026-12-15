import * as state_formats from "./state_formats";
import type { ViewerFiles as Files } from "./revision_values";

const history = state_formats.viewer;
export const current = history.current;
const unstamped = history.ancestors.at(-1)!;
// The last release before viewers advertised readable revisions.
const previousViewer = "7f791e9ff70d";

function stamp({ viewer }: Files) {
  return typeof viewer.format === "string" ? viewer.format : unstamped;
}
export function older(files: Files): boolean {
  return history.ancestors.indexOf(stamp(files)) > 0;
}
export function upgrade(files: Files): Files {
  if (!older(files)) return files;
  const result = history.up(files, stamp(files)) as Files;
  result.viewer.format = current;
  return result;
}
export function downgrade(input: Files, target: string): Files {
  const output = history.down(input, target) as Files;
  // A restored config can be newer than its viewer. Never advance the viewer on rollback.
  if (history.ancestors.indexOf(stamp(input)) > history.ancestors.indexOf(target)) return output;
  if (target === unstamped) delete output.viewer.format;
  else output.viewer.format = target;
  return output;
}
/** Select the migration before taking any file locks. */
export function rollback(readable: readonly string[] = [previousViewer]) {
  const target = history.ancestors.find(id => readable.includes(id));
  if (!target || target === current) return null;
  return (disk: { viewer: Files["viewer"] | null; config: Files["config"] }): Files | null => {
    // A restored config may be the only file present.
    const files = { viewer: disk.viewer ?? { format: current }, config: disk.config };
    return history.ancestors.includes(stamp(files)) ? downgrade(files, target) : null;
  };
}
