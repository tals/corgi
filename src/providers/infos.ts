//! Built-in providers' browser-safe registration records, in UI order.
//! Shared by `site/browser/providers.ts` and `Model.resolve`.
import { info as codex } from "./codex/info";
import { info as claude } from "./claude/info";
import { info as pi } from "./pi/info";
import { info as opencode2 } from "./opencode2/info";
import { info as omp } from "./omp/info";
import { info as antigravity } from "./antigravity/info";
import type { Info } from "./adapter";

export const infos = { codex, claude, pi, opencode2, omp, antigravity } satisfies Record<string, Info>;
