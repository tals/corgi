import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Caps, Info, Login, ModelPrice, ParsedModel } from "../adapter";
import type { Keeping, Vocabulary } from "../command_line";
import { str } from "../common";

function parseModel(reported: string): ParsedModel | null {
  let id = reported.endsWith("[1m]") ? reported.slice(0, -4) : reported;
  id = id.slice(id.lastIndexOf("/") + 1);
  if (!/^[a-z0-9.-]+$/.test(id)) return null;
  const words = id.split("-"),
    first = words.shift();
  let name = "";
  if (first === "gpt" && words[0] && /^\d/.test(words[0])) name = "GPT-" + words.shift();
  else if (first === "codex") name = "Codex";
  if (!name || !words.every(Boolean)) return null;
  return { name: name + words.map(w => " " + w[0].toUpperCase() + w.slice(1)).join("") };
}

const prices: readonly ModelPrice[] = [
  { id: "gpt-6.3-astra", price: { label: "astra", input: 8000n, output: 40000n } },
  { id: "gpt-6.2-astra", price: { label: "astra", input: 8000n, output: 40000n } },
  { id: "gpt-6-astra", price: { label: "astra", input: 10000n, output: 50000n } },
  { id: "gpt-6.2-sol", price: { label: "sol", input: 2000n, output: 10000n } },
  { id: "gpt-6.1-sol", price: { label: "sol", input: 2000n, output: 10000n } },
  { id: "gpt-6-sol", price: { label: "sol", input: 2000n, output: 10000n } },
  { id: "gpt-6.1-terra", price: { label: "terra", input: 1000n, output: 5000n } },
  { id: "gpt-6-luna", price: { label: "luna", input: 100n, output: 500n } },
  { id: "gpt-5.6-sol", price: { label: "sol", input: 5000n, output: 30000n } },
  { id: "gpt-5.6-terra", price: { label: "terra", input: 2000n, output: 12000n } },
  { id: "gpt-5.6-luna", price: { label: "luna", input: 200n, output: 1200n } },
  { id: "gpt-5.3-codex", price: { label: "codex", input: 1750n, output: 14000n } },
];

export const info: Info = {
  id: "codex",
  label: "Codex",
  name: "Codex",
  brand: "openai",
  glyph: "†",
  launcher_key: "c",
  command: "codex",
  programs: { names: ["codex"], scripts: ["/@openai/codex/bin/codex.js"] },
  parseModel,
  prices,
};
export const caps: Caps = {
  prompt_turns: false,
  children_from_hooks: false,
  follows_cd: false,
  titles_once_loaded: true,
  transcript_tools: true,
};
/** How its command line chooses a model, an account and its permission checks. */
export const vocabulary: Vocabulary = {
  config_env: "CODEX_HOME",
  account_home: ".codex",
  yolo: "--dangerously-bypass-approvals-and-sandbox",
  profile_flags: ["--profile", "-p"],
  settings_flags: ["--settings", "-c", "--config"],
  credential_env: ["OPENAI_API_KEY"],
  endpoint_env: ["OPENAI_BASE_URL"],
  provider_env: [],
  async account(root) {
    const signed = (await identity(root))?.email;
    return signed === "API key" ? "Profile API key - identity unavailable" : signed ? `${signed} (cached)` : null;
  },
};
/** Who signed in at `root`, "API key" for a key; null when no one has. A
 * ChatGPT login is a user in a workspace, personal or a team's. */
export async function identity(root: string): Promise<Login | null> {
  let auth: any = null;
  try {
    auth = JSON.parse(await readFile(join(root, "auth.json"), "utf8"));
  } catch {}
  if (!auth) return null;
  if (typeof auth.OPENAI_API_KEY === "string" && auth.OPENAI_API_KEY)
    return {
      email: "API key",
      id: "key:" + createHash("sha256").update(auth.OPENAI_API_KEY).digest("hex").slice(0, 16),
    };
  try {
    const claims = JSON.parse(Buffer.from(auth.tokens?.id_token?.split(".")[1] ?? "", "base64url").toString()),
      email = claims.email,
      workspace = auth.tokens?.account_id || claims["https://api.openai.com/auth"]?.chatgpt_account_id || "";
    return typeof email === "string" && email
      ? { email, id: `${claims.sub || email}/${workspace}`, service: "chatgpt", workspace }
      : null;
  } catch {
    return null;
  }
}
/** A user-selected model also covers local and custom endpoints without a login. */
export async function configured(root: string): Promise<boolean> {
  try {
    return !!str(Bun.TOML.parse(await readFile(join(root, "config.toml"), "utf8")), "model");
  } catch {
    return false;
  }
}
/** What a resume or fork keeps of a typed `codex` command. Approval and
 * sandbox options stay, since its hooks can't tell them apart. */
export const keeping: Keeping = {
  drop: [
    "--model",
    "-m",
    "--dangerously-bypass-approvals-and-sandbox",
    "--yolo",
    "--image",
    "-i",
    "--last",
    "--all",
    "--version",
    "-V",
    "--help",
    "-h",
  ],
  flags: [
    "--dangerously-bypass-approvals-and-sandbox",
    "--yolo",
    "--full-auto",
    "--oss",
    "--search",
    "--no-alt-screen",
    "--last",
    "--all",
    "--version",
    "-V",
    "--help",
    "-h",
  ],
  env: /^(HOME|CODEX_HOME|CODEX_SQLITE_HOME|OPENAI_\w+|AZURE_OPENAI_\w+)$/,
};
