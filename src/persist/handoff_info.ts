import * as formats from "./formats";
import * as state_formats from "./state_formats";

export const protocol = 1;
export type Info = { handoff: number; formats: string[]; account_formats?: string[]; viewer_formats?: string[] };
export function info(): Info {
  return {
    handoff: protocol,
    formats: formats.supported(state_formats.history),
    account_formats: state_formats.accounts.ancestors,
    viewer_formats: state_formats.viewer.ancestors,
  };
}
