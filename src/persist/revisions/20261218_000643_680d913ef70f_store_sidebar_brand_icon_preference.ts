import type { Revision } from "../formats";

export const revision: Revision = {
  id: "680d913ef70f",
  parent: "aa8e37f85995",
  description: "Store sidebar brand icon preference",
  // The value is { viewer, config }: viewer.json and config.json, or null without one.
  up: value => value,
  down: value => value,
};
