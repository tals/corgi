import type { Revision } from "../formats";

export const revision: Revision = {
  id: "824b2a5fd0b2",
  parent: "428273850636",
  description: "Preserve the wake conditions of paused conversations on live reload",
  up: value => value,
  down: value => value,
};
