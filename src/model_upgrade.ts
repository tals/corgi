//! Match an observed newer version of a model against one pinned in the inventory.
import { Model } from "./providers/model";
import { series } from "./model_series";
import * as text from "./text";

export type Observed = { id: string; name?: string; ready?: boolean | null };

const max_id_bytes = 512;
const variant_words = new Set(["fast", "free", "preview", "exp", "experimental", "latest"]);

function effortSuffix(id: string): { base: string; suffix: string } {
  const hash = /^([^#]+)(#[^#]+)$/.exec(id);
  if (hash) return { base: hash[1], suffix: hash[2] };
  const effort = /^(.+)(-(?:low|medium|high|xhigh))$/.exec(id);
  if (effort) return { base: effort[1], suffix: effort[2] };
  return { base: id, suffix: "" };
}

function backendShape(base: string): { prefix: string; suffix: string; dateSep: string; date: string } {
  const leaf = base.slice(base.lastIndexOf("/") + 1);
  const prefixMatch = /^((?:[a-z-]+\.)?anthropic\.)(?=claude-)/.exec(leaf);
  const prefix = prefixMatch ? prefixMatch[1] : "";
  const rest = prefix ? leaf.slice(prefix.length) : leaf;
  const versionSuffixMatch = /(-v\d{1,3}(?::\d{1,3})?)$/.exec(rest);
  const suffix = versionSuffixMatch ? versionSuffixMatch[1] : "";
  const body = suffix ? rest.slice(0, -suffix.length) : rest;
  const vertexMatch = /(-v\d{1,3})?@(\d{8})(?:$|-)/.exec(body);
  if (vertexMatch) return { prefix, suffix, dateSep: `${vertexMatch[1] ?? ""}@`, date: vertexMatch[2] };
  const standardDate = /(?:^|-)(\d{8})(?:$|-)/.exec(body);
  return { prefix, suffix, dateSep: standardDate ? "-" : "", date: standardDate ? standardDate[1] : "" };
}

function variantTags(id: string): string {
  const stripped = id.slice(id.lastIndexOf("/") + 1);
  return stripped
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(token => variant_words.has(token))
    .sort()
    .join(",");
}

function compareVersions(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff) return diff;
  }
  return 0;
}

function parse(id: string) {
  const million = id.endsWith("[1m]");
  const no1m = million ? id.slice(0, -4) : id;
  const { base, suffix } = effortSuffix(no1m);
  const shape = backendShape(base);
  const resolved = Model.resolve(id);
  const info = series({ model: id, name: resolved.name.text() });
  const family = info.key.slice(info.key.indexOf(":") + 1);
  return {
    id,
    million,
    suffix,
    backendPrefix: shape.prefix,
    backendSuffix: shape.suffix,
    vertexSep: shape.dateSep.includes("@") ? shape.dateSep : "",
    variants: variantTags(base),
    date: shape.date,
    window: resolved.window,
    key: info.key,
    family,
    version: info.version,
    dated: info.dated,
  };
}

type Parsed = ReturnType<typeof parse>;

function isNewer(current: Parsed, candidate: Parsed): boolean {
  if (!current.version || !candidate.version) return false;
  if (!current.family || current.key !== candidate.key) return false;
  if (current.dated !== candidate.dated) return false;
  if (current.suffix !== candidate.suffix) return false;
  if (current.backendPrefix !== candidate.backendPrefix) return false;
  if (current.backendSuffix !== candidate.backendSuffix) return false;
  if (current.vertexSep !== candidate.vertexSep) return false;
  if (current.variants !== candidate.variants) return false;
  if (!current.million && candidate.million) return false;
  if (current.million && !candidate.million && candidate.window < 1_000_000n) return false;
  const cmp = compareVersions(candidate.version, current.version);
  if (cmp > 0) return true;
  if (cmp < 0) return false;
  return Boolean(current.date && candidate.date && candidate.date > current.date);
}

function better(a: Parsed, b: Parsed): number {
  const cmp = compareVersions(a.version!, b.version!);
  if (cmp !== 0) return cmp;
  if (a.date && b.date && a.date !== b.date) return a.date > b.date ? 1 : -1;
  const undated = Number(!a.date) - Number(!b.date);
  if (undated !== 0) return undated;
  // Prefer canonical native-1M ID over an explicit `[1m]` suffix for the same version.
  return Number(!a.million) - Number(!b.million);
}

function validId(id: string): boolean {
  return Boolean(
    id &&
    id !== "<synthetic>" &&
    id !== "default" &&
    id !== "auto" &&
    text.byteLength(id) <= max_id_bytes &&
    !/[\s\x00-\x1f\x7f]/.test(id),
  );
}

/** The highest-version observed model that upgrades `current`, or null when none applies. */
export function upgraded(current: string, observed: readonly Observed[]): string | null {
  if (!validId(current)) return null;
  const base = parse(current);
  if (!base.version || !base.family) return null;
  let best: Parsed | null = null;
  for (const entry of observed) {
    if (entry.ready === false || !validId(entry.id) || entry.id === current) continue;
    const candidate = parse(entry.id);
    if (!isNewer(base, candidate)) continue;
    if (!best || better(candidate, best) > 0) best = candidate;
  }
  return best?.id ?? null;
}

/** Merge newly observed usable versioned models into a frontier-only list; returns null if unchanged. */
export function mergeObserved(existing: readonly string[], observed: readonly Observed[], max = 128): string[] | null {
  const frontier: Parsed[] = [];
  const add = (id: string) => {
    if (!validId(id)) return;
    const candidate = parse(id);
    if (!candidate.version || !candidate.family) return;
    if (frontier.some(e => e.id === candidate.id || isNewer(candidate, e))) return;
    let replaced = false;
    for (let i = frontier.length - 1; i >= 0; i--) {
      if (isNewer(frontier[i], candidate)) {
        frontier.splice(i, 1);
        replaced = true;
      }
    }
    if (!replaced && frontier.length >= max) return;
    frontier.push(candidate);
  };
  for (const id of existing) add(id);
  for (const entry of observed) {
    if (entry.ready === false) continue;
    add(entry.id);
  }
  const next = frontier.map(e => e.id);
  if (next.length === existing.length && next.every((id, i) => id === existing[i])) return null;
  return next;
}
