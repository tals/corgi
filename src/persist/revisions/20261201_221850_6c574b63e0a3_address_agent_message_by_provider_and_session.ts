import type { Revision } from "../formats";

export const revision: Revision = {
  id: "6c574b63e0a3",
  parent: "72fe276c9682",
  description: "Address agent.message by provider and session",
  up: value => value,
  down: value => value,
};
