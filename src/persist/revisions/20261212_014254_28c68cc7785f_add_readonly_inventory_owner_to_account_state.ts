import type { Revision } from "../formats";
import * as values from "../revision_values";

export const revision: Revision = {
  id: "28c68cc7785f",
  parent: "738680b45c00",
  description: "Add readonly inventory owner and model upgrade tracking to account state",
  up: value => value,
  down(value) {
    const { inventory, state } = values.object(value),
      { readonly: _readonly, seen_models: _seen, pinned_models: _pinned, ...rest } = values.object(state);
    return { inventory, state: rest };
  },
};
