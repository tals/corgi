import type { Revision } from "../formats";

export const revision: Revision = {
  id: "d4aaf18a9b3d",
  parent: "4f699ef5ff52",
  description: "Keep workspace activity order",
  // Workspace activity fields and auto_order are optional: restore defaults
  // them when missing and older daemons ignore them, so metadata passes as is.
  up: value => value,
  down: value => value,
};
