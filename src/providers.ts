import * as codex from "./providers/codex";
import * as claude from "./providers/claude";
import * as pi from "./providers/pi";
import * as opencode2 from "./providers/opencode2";
import * as antigravity from "./providers/antigravity";
import * as omp from "./providers/omp";
import type { Adapter } from "./providers/adapter";
import { owns } from "./providers/common";
import { infos } from "./providers/infos";
import { Model } from "./providers/model";
import * as prices from "./usage/prices";
export * from "./providers/common";
/** Every provider Corgi integrates with, by id. `Provider` derives from it,
 * so a provider missing from any `ByProvider` record fails to compile. Key
 * order is the order the UI lists them in. */
// Keep module namespaces here: a provider can reach this registry through core
// while its own adapter is still initializing. Resolve the adapter only on use.
const registry = {
  codex,
  claude,
  pi,
  opencode2,
  omp,
  antigravity,
} satisfies Record<keyof typeof infos, { readonly adapter: Adapter }>;
const _infos_match: Record<keyof typeof registry, unknown> = infos;
void _infos_match;
export type Provider = keyof typeof registry;
export type ByProvider<T> = Record<Provider, T>;
// What `corgi-hook` forwards; native/hook.zig checks the same shape.
const id_shape = /^[a-z0-9]{1,32}$/;
const adapters = new Map<string, { readonly adapter: Adapter }>(Object.entries(registry));
const all = [...adapters.keys()] as Provider[];
export const Provider = {
  all,
  /** The provider Corgi offers before the user picks one: the first it lists. */
  first: all[0],
  /** Whether `id` can name a provider: lowercase letters and digits, at most 32. */
  wellFormed(id: string): boolean {
    return id_shape.test(id);
  },
  /** The provider with this id, as protocol and CLI spell it. */
  parse(name: unknown): Provider | null {
    return all.find(p => p === name) ?? null;
  },
  /** The provider an executable or script at `path` belongs to. */
  owning(path: string): Provider | null {
    return all.find(p => owns(adapter(p).programs, path)) ?? null;
  },
  /** Adds `provider` until the returned function runs. Tests register a
   * simulated provider to find code that assumes the built-in ones. */
  register(provider: Adapter): () => void {
    if (adapters.has(provider.id)) throw Error("ProviderExists");
    if (!id_shape.test(provider.id)) throw Error("InvalidProvider");
    adapters.set(provider.id, { adapter: provider });
    all.push(provider.id as Provider);
    const unregisterParser = provider.parseModel ? Model.registerParser(provider.parseModel) : null;
    const unregisterPrices = provider.prices ? prices.register(provider.prices) : null;
    return () => {
      unregisterPrices?.();
      unregisterParser?.();
      adapters.delete(provider.id);
      all.splice(all.indexOf(provider.id as Provider), 1);
    };
  },
};
/** Everything a provider is and does, for the id data carries. */
export function adapter(p: Provider): Adapter {
  const found = adapters.get(p);
  if (!found) throw Error("UnknownProvider");
  return found.adapter;
}
export function browserCallbackProvider(url: URL): Provider | null {
  return all.find(provider => adapter(provider).browserCallback?.(url)) ?? null;
}
/** A record with a value for every provider. */
export function byProvider<T>(value: (p: Provider) => T): ByProvider<T> {
  return Object.fromEntries(all.map(p => [p, value(p)])) as ByProvider<T>;
}
/** Display name for `id`: prefers the provider’s learned name. */
export function modelName(provider: Provider | null | undefined, id: string): string {
  if (!id) return "";
  return (provider && adapter(provider).modelName?.(id)) || Model.resolve(id).name.text();
}
