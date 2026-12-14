import type { Revision } from "../formats";
import * as values from "../revision_values";

export const revision: Revision = {
  id: "e45372a7e88f",
  parent: "28c68cc7785f",
  description: "Keep account configuration and local metadata in accounts.json",
  up(value) {
    const { inventory, state } = values.object(value);
    const { format: _format, ...local } = values.object(state);
    return { ...values.object(inventory), local };
  },
  down(value) {
    const { local, format: _format, ...inventory } = values.object(value);
    return { inventory, state: values.object(local) };
  },
};
