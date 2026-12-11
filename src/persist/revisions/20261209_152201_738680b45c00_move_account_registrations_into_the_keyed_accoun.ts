import type { Revision } from "../formats";
import * as values from "../revision_values";

export const revision: Revision = {
  id: "738680b45c00",
  parent: null,
  description: "Move account registrations into the keyed accounts.json inventory",
  up(value) {
    const { inventory: legacy, state } = values.object(value);
    const { accounts: registrations = [], ...settings } = values.object(legacy);
    if (!Array.isArray(registrations)) throw Error("InvalidAccountRegistrations");
    const entries = new Map<string, { provider: string; dir: string; label?: string }>(),
      owners = [];
    const counts = new Map<string, number>();
    for (const a of registrations) counts.set(a.name, (counts.get(a.name) ?? 0) + 1);
    const reserved = new Set(registrations.filter(a => counts.get(a.name) === 1).map(a => a.name));
    for (const { provider, dir, name, managed, created } of registrations) {
      if (typeof name !== "string" || typeof provider !== "string" || typeof dir !== "string")
        throw Error("InvalidAccountRegistration");
      let key = name;
      if (counts.get(name)! > 1) {
        key = provider + "/" + name;
        for (let i = 2; entries.has(key) || reserved.has(key); i++) key = provider + "/" + name + "-" + i;
      }
      entries.set(key, { provider, dir, ...(key === name ? {} : { label: name }) });
      if (managed === true && typeof created === "string") owners.push({ provider, dir, created });
    }
    return { inventory: { accounts: Object.fromEntries(entries) }, state: { ...state, ...settings, owners } };
  },
  down(value) {
    const { inventory, state } = values.object(value),
      {
        owners = [],
        seen: _seen,
        format: _format,
        preset_ids: _presetIds,
        presets_imported: _imported,
        ...settings
      } = values.object(state);
    const accounts = Object.entries(values.object(inventory.accounts)).map(([key, definition]) => {
      const { provider, dir, label } = values.object(definition),
        owner = owners.find((a: { provider: string; dir: string }) => a.provider === provider && a.dir === dir);
      return { provider, dir, name: label ?? key, managed: !!owner, ...(owner ? { created: owner.created } : {}) };
    });
    return { inventory: { ...settings, accounts }, state: null };
  },
};
