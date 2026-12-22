import type { Caps, Info, Login, ModelPrice, ParsedModel } from "../adapter";
import type { Keeping, Vocabulary } from "../command_line";
import { stat, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

function parseModel(reported: string): ParsedModel | null {
  let id = reported;
  const million = id.endsWith("[1m]");
  if (million) id = id.slice(0, -4);
  const aliases: Record<string, string> = {
    opus: "Opus",
    sonnet: "Sonnet",
    haiku: "Haiku",
    fable: "Fable",
    opusplan: "Opus Plan Mode",
  };
  if (aliases[id]) return { name: aliases[id] + (million ? " (1M)" : "") };
  id = id.slice(id.lastIndexOf("/") + 1);
  id = id.replace(/^(?:[a-z-]+\.)?anthropic\.(?=claude-)/, "");
  if (!id.startsWith("claude-")) return null;
  const tokens = id.slice(7).match(/^([a-z]+)-(\d{1,2})(?:-(\d{1,2})(?!\d))?|^(\d{1,2})(?:-(\d{1,2})(?!\d))?-([a-z]+)/);
  if (!tokens) return null;
  const legacy = !!tokens[4],
    family = tokens[1] ?? tokens[6],
    major = Number(tokens[2] ?? tokens[4]),
    minor = tokens[3] ?? tokens[5];
  let rest = id.slice(7 + tokens[0].length);
  rest = rest.replace(/^-(fast|latest)/, "");
  let date = "";
  const vertex = rest.match(/^-v\d{1,3}@(\d{8})/),
    normal = rest.match(/^[-@](\d{8})/);
  const dated = vertex ?? normal;
  if (dated) {
    date = dated[1];
    rest = rest.slice(dated[0].length);
  }
  rest = rest.replace(/^-v\d{1,3}(?::\d{1,3})?/, "");
  if (rest) return null;
  const native =
    (family === "opus" && (major > 4 || (major === 4 && Number(minor ?? 0) >= 7))) ||
    (family === "sonnet" && major >= 5) ||
    (family === "haiku" && major >= 5) ||
    ["fable", "mythos"].includes(family);
  const canonical =
    (legacy ? `claude-${major}` : `claude-${family}-${major}`) +
    (minor === undefined ? "" : `-${Number(minor)}`) +
    (legacy ? `-${family}` : "") +
    (date ? `-${date}` : "");
  return {
    id: canonical,
    name:
      family[0].toUpperCase() +
      family.slice(1) +
      ` ${major}` +
      (Number(minor ?? 0) ? `.${Number(minor)}` : "") +
      (million && !native ? " (1M)" : ""),
    window: million || native ? 1000000n : 200000n,
  };
}

const prices: readonly ModelPrice[] = [
  { id: "claude-fable-5-2", price: { label: "fable", input: 8000n, output: 40000n } },
  { id: "claude-fable-5-1", price: { label: "fable", input: 10000n, output: 50000n } },
  { id: "claude-fable-5", price: { label: "fable", input: 10000n, output: 50000n } },
  { id: "claude-mythos-5-2", price: { label: "mythos", input: 8000n, output: 40000n } },
  { id: "claude-mythos-5-1", price: { label: "mythos", input: 10000n, output: 50000n } },
  { id: "claude-mythos-5", price: { label: "mythos", input: 10000n, output: 50000n } },
  { id: "claude-opus-5-6", price: { label: "opus", input: 4000n, output: 20000n } },
  { id: "claude-opus-5-5", price: { label: "opus", input: 4000n, output: 20000n } },
  { id: "claude-opus-5", price: { label: "opus", input: 5000n, output: 25000n } },
  { id: "claude-opus-4-1", price: { label: "opus", input: 15000n, output: 75000n } },
  { id: "claude-opus-4-20250514", price: { label: "opus", input: 15000n, output: 75000n } },
  { id: "claude-opus-4", price: { label: "opus", input: 5000n, output: 25000n } },
  { id: "claude-sonnet-5-6", price: { label: "sonnet", input: 2000n, output: 10000n } },
  { id: "claude-sonnet-5", price: { label: "sonnet", input: 2000n, output: 10000n } },
  { id: "claude-sonnet-4", price: { label: "sonnet", input: 3000n, output: 15000n } },
  { id: "claude-haiku-5-5", price: { label: "haiku", input: 100n, output: 500n } },
  { id: "claude-haiku-4-5", price: { label: "haiku", input: 1000n, output: 5000n } },
  { id: "fable", price: { label: "fable", input: 8000n, output: 40000n } },
  { id: "opus", price: { label: "opus", input: 4000n, output: 20000n } },
  { id: "sonnet", price: { label: "sonnet", input: 2000n, output: 10000n } },
  { id: "haiku", price: { label: "haiku", input: 100n, output: 500n } },
];

export const info: Info = {
  id: "claude",
  label: "Claude Code",
  name: "Claude",
  brand: "claude",
  glyph: "*",
  launcher_key: "l",
  command: "claude",
  programs: {
    names: ["claude", "claude-code"],
    // Claude's daemon launches the versioned native binary directly.
    markers: ["/claude/versions/"],
    scripts: ["/@anthropic-ai/claude-code/cli.js"],
  },
  parseModel,
  prices,
};
export const caps: Caps = {
  prompt_turns: true,
  children_from_hooks: true,
  follows_cd: true,
  titles_once_loaded: false,
  transcript_tools: false,
};
/** How its command line chooses a model, an account and its permission checks. */
export const vocabulary: Vocabulary = {
  config_env: "CLAUDE_CONFIG_DIR",
  account_home: ".",
  model_env: "ANTHROPIC_MODEL",
  yolo: "--dangerously-skip-permissions",
  profile_flags: ["--profile"],
  settings_flags: ["--settings"],
  credential_env: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"],
  oauth_env: "CLAUDE_CODE_OAUTH_TOKEN",
  endpoint_env: ["ANTHROPIC_BASE_URL"],
  provider_env: [
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_USE_FOUNDRY",
    "CLAUDE_CODE_USE_ANTHROPIC_AWS",
    "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD",
    "CLAUDE_CODE_USE_MANTLE",
    "CLAUDE_CODE_USE_GATEWAY",
  ],
  async account(root) {
    const email = (await identity(root, false))?.email;
    return email ? `${email} (cached)` : null;
  },
};
/** What Corgi reads of a `.claude.json`: who signed in, and whether its first run is over. */
type State = { login: Login | null; onboarded: boolean };
/** Each `.claude.json` as last parsed, with the inode, size and mtime it had.
 * Claude Code rewrites it often and it grows large, so it's parsed again only
 * once it changes. */
const states = new Map<string, { stamp: string; state: State }>();
async function state(dir: string): Promise<State | null> {
  const file = join(dir, ".claude.json");
  try {
    const s = await stat(file, { bigint: true }),
      stamp = `${s.ino}:${s.size}:${s.mtimeNs}`,
      known = states.get(file);
    if (known?.stamp === stamp) return known.state;
    // A read that fails isn't kept: only the file itself says no one signed in.
    const text = await readFile(file, "utf8");
    let value: any = null;
    try {
      value = JSON.parse(text);
    } catch {}
    const account = value?.oauthAccount,
      email = account?.emailAddress,
      workspace = String(account?.organizationUuid || ""),
      state: State = {
        login:
          typeof email === "string" && email
            ? { email, id: `${account.accountUuid || email}/${workspace}`, service: "claude", workspace }
            : null,
        onboarded: value?.hasCompletedOnboarding === true,
      };
    // Read after the stat, it may be newer than its stamp: the next stat differs
    // and reads it again. A file written within the last second could change
    // again within its mtime's clock tick, unseen, so it isn't kept until it's older.
    if (BigInt(Date.now()) - s.mtimeNs / 1_000_000n >= 1000n) states.set(file, { stamp, state });
    else states.delete(file);
    return state;
  } catch {
    states.delete(file);
    return null;
  }
}
/** Who signed in to the settings at `root`. The default account's file
 * sits in HOME instead, `home` when `root` is that account's. */
export async function identity(root: string, home: boolean): Promise<Login | null> {
  const login = (await state(root))?.login ?? (home ? ((await state(dirname(root)))?.login ?? null) : null);
  return login && { ...login };
}
/** Its first run at `root` is over: until then it asks for a theme and a login. */
export const onboarded = async (root: string) => (await state(root))?.onboarded === true;
/** What a resume or fork keeps of a typed `claude` command. */
export const keeping: Keeping = {
  drop: [
    "--resume",
    "-r",
    "--continue",
    "-c",
    "--session-id",
    "--fork-session",
    "--name",
    "-n",
    "--model",
    "--permission-mode",
    "--dangerously-skip-permissions",
    "--print",
    "-p",
    "--output-format",
    "--input-format",
    "--version",
    "-v",
    "--help",
    "-h",
  ],
  flags: [
    "--continue",
    "-c",
    "--fork-session",
    "--dangerously-skip-permissions",
    "--allow-dangerously-skip-permissions",
    "--print",
    "-p",
    "--verbose",
    "--ide",
    "--strict-mcp-config",
    "--no-session-persistence",
    "--include-partial-messages",
    "--replay-user-messages",
    "--chrome",
    "--no-chrome",
    "--safe-mode",
    "--mcp-debug",
    "--disable-slash-commands",
    "--version",
    "-v",
    "--help",
    "-h",
  ],
  env: /^(HOME|CLAUDE_CONFIG_DIR|ANTHROPIC_(?!MODEL$)\w+|CLAUDE_CODE_(?!ENTRYPOINT$|SESSION_KIND$)\w+|AWS_\w+|CLOUD_ML_REGION|VERTEX_\w+|DISABLE_\w+|MCP_\w+|MAX_THINKING_TOKENS)$/,
};
