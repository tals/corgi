import type { Revision } from "../formats";

export const revision: Revision = {
  id: "4f699ef5ff52",
  parent: "6c574b63e0a3",
  description: "Persist compact sidebar recent agent order",
  // Older checkpoints seed recent_order from agent_order on restore; older builds ignore it.
  up: value => value,
  down: value => value,
};
