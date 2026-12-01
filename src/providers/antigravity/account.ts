//! Subscription limits for Google Antigravity CLI, read via `agy -p /usage --output-format json`.
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as discovery from "../../discovery";
import * as errors from "../../errors";
import { Failure } from "../../failure";
import { getLogger } from "../../log";
import { Quit, run } from "../../subprocess";
import { Info, Text, Window, used, windows, type Limits } from "../../usage/account";
import { Locked, cooldown, restoreState } from "../../usage/account_cache";
import { field, str, timestampMs } from "../common";
import { Stdio } from "../stdio";
import { directory, identity, read, validSession } from "./config";
import * as modelNames from "./model_names";

const log = getLogger("antigravity.account");

function windowMinutes(value: string): number | null {
  const s = value.trim().toLowerCase();
  switch (s) {
    case "weekly":
    case "week":
      return 10080;
    case "daily":
    case "day":
      return 1440;
    case "hourly":
    case "hour":
      return 60;
    default: {
      const m = /^(\d+)(m|h|d|w)$/.exec(s);
      if (!m) return null;
      const n = Number(m[1]);
      if (!Number.isSafeInteger(n) || n <= 0) return null;
      const unit = { m: 1, h: 60, d: 1440, w: 10080 }[m[2] as "m" | "h" | "d" | "w"];
      return n * unit;
    }
  }
}

function resetAt(value: unknown): number | null {
  if (typeof value !== "string" || !value) return null;
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
  if (!m) return null;
  let offset = 0;
  if (m[3] !== "Z") {
    const hours = Number(m[5]),
      mins = Number(m[6]);
    if (hours > 23 || mins > 59) return null;
    offset = (hours * 60 + mins) * 60 * (m[4] === "-" ? -1 : 1);
  }
  const frac = m[2] ? "." + m[2].slice(0, 3).padEnd(3, "0") : "",
    stamp = timestampMs(m[1] + frac + "Z");
  if (stamp === null) return null;
  const seconds = Math.floor(stamp / 1000) - offset;
  return seconds > 0 ? seconds : null;
}

function bucketWindow(bucket: unknown): { id: string; minutes: number | null; window: Window } | null {
  if (field(bucket, "disabled") === true) return null;
  const remaining = field(bucket, "remaining_fraction");
  if (typeof remaining !== "number" || !Number.isFinite(remaining) || remaining < 0 || remaining > 1) return null;
  const percent = used((1 - remaining) * 100);
  if (percent === null) return null;
  const id = str(bucket, "id"),
    span = str(bucket, "window") || id.split("-").at(-1) || "",
    minutes = windowMinutes(span);
  return {
    id,
    minutes,
    window: new Window({
      minutes,
      used: percent,
      reset_at: resetAt(field(bucket, "reset_time")),
    }),
  };
}

function normalizeModel(name: string): string {
  return name
    .trim()
    .replace(/\s*\((?:low|medium|high|xhigh|max)\)\s*$/i, "")
    .replace(/-(?:low|medium|high|xhigh|max)$/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function listedModels(description: string): string[] {
  const colon = description.indexOf(":");
  if (colon < 0) return [];
  return description
    .slice(colon + 1)
    .split(",")
    .map(normalizeModel)
    .filter(Boolean);
}

type Group = {
  name: string;
  models: string[];
  ids: string[];
  quota: Limits;
};

function parseGroup(value: unknown): Group | null {
  const raw = field(value, "buckets"),
    found = (Array.isArray(raw) ? raw : [])
      .map(bucketWindow)
      .filter((v): v is NonNullable<typeof v> => v !== null)
      .sort((a, b) => (a.minutes ?? Infinity) - (b.minutes ?? Infinity));
  if (!found.length) return null;
  const last = found.findLast(b => b.minutes !== null) ?? found[found.length - 1],
    quota = windows([found[0].window, last === found[0] ? null : last.window]);
  if (quota === "none") return null;
  return {
    name: str(value, "name").toLowerCase(),
    models: listedModels(str(value, "description")),
    ids: found.map(b => b.id.toLowerCase()),
    quota,
  };
}

function isGeminiGroup(group: Group): boolean {
  return group.name.includes("gemini") || group.ids.some(id => id.startsWith("gemini-"));
}

function isPartnerGroup(group: Group): boolean {
  return group.name.includes("claude") || group.name.includes("gpt") || group.ids.some(id => id.startsWith("3p-"));
}

function selectGroup(groups: Group[], model: string): Group {
  const target = normalizeModel(model);
  if (target) {
    const exact = groups.find(group => group.models.includes(target));
    if (exact) return exact;
    if (/\b(?:claude|gpt)\b/.test(target)) {
      const partner = groups.find(isPartnerGroup);
      if (partner) return partner;
    }
    if (/\b(?:gemini|orchestrator)\b/.test(target)) {
      const gemini = groups.find(isGeminiGroup);
      if (gemini) return gemini;
    }
  }
  return groups.find(isGeminiGroup) ?? groups[0];
}

const knownPlans: Record<string, string> = {
  "g1-ultra-tier": "AI Ultra",
  "g1-pro-tier": "AI Pro",
  "free-tier": "Free",
  "standard-tier": "Standard",
  "legacy-tier": "Legacy",
  "enterprise-tier": "Enterprise",
};

/** Shortens Antigravity plan names/IDs so they fit the launcher's plan column. */
export function formatPlan(name: string, id = ""): Text {
  const mapped = knownPlans[id.trim().toLowerCase()];
  if (mapped) return new Text(mapped);
  const raw = name.trim() || id.trim();
  if (!raw) return new Text();
  const text = raw.replace(/^google[\s_-]+/i, "").trim() || raw;
  const formatted = /[_-]/.test(text)
    ? text
        .split(/[_-]+/)
        .filter(Boolean)
        .map(w => (/^ai$/i.test(w) ? "AI" : w[0].toUpperCase() + w.slice(1).toLowerCase()))
        .join(" ")
    : text;
  return new Text(formatted.slice(0, 160));
}

/** Extracts the authenticated account email from an `agy --log-file` trace. */
export function logEmail(logText: string): string {
  const match =
    /applyAuthResult:\s*email=([^\s,]+)/.exec(logText) ??
    /OAuth:\s*authenticated successfully as\s+([^\s,]+)/.exec(logText);
  const email = match?.[1]?.trim() ?? "";
  return email.includes("@") && !/[\x00-\x1f\x7f]/.test(email) ? email : "";
}

function logDefaultModel(logText: string): string {
  let label = "";
  for (const match of logText.matchAll(
    /Propagating selected model override to backend:\s*label="([^"\x00-\x1f\x7f]+)"/g,
  ))
    label = match[1].trim();
  return label;
}

type UsageReply = {
  payload: unknown;
  email: string;
  defaultModel: string;
};

type DefaultModel = {
  model: string;
  model_name: string;
};

function cachedAccount(value: unknown = {}) {
  const stored = field(value, "default_model"),
    model = str(stored, "model"),
    default_model = model ? { model, model_name: str(stored, "model_name") || model } : null;
  return Object.assign(restoreState(value), { default_model });
}
const Cache = Locked(cachedAccount, "account-previews", cachedAccount);

type ProfileReply = {
  plan: Text;
  email: string;
  defaultModel: DefaultModel | null;
};

async function waitResponse(io: Stdio, id: string, deadline: number, stopping: Quit): Promise<unknown | null> {
  while (!stopping.aborted && Date.now() < deadline) {
    for (const msg of io.read()) if (field(msg, "id") === id) return msg;
    if (io.exited) return null;
    await io.wait(deadline);
  }
  return null;
}

/** Applies the structured `agy -p /usage --output-format json` payload for `model`'s quota group. */
export function applyUsage(info: Info, value: unknown, model = "") {
  if (str(value, "status") !== "SUCCESS") throw Error("UsageUnavailable");
  const command = field(value, "command"),
    name = str(command, "name");
  if (name !== "usage" && name !== "quota") throw Error("UsageUnavailable");
  const data = field(command, "data"),
    raw = field(data, "groups");
  if (!Array.isArray(raw)) throw Error("UsageUnavailable");
  const groups = raw.map(parseGroup).filter((g): g is Group => g !== null);
  if (!groups.length) throw Error("UsageUnavailable");
  const chosen = selectGroup(groups, model);
  info.limits = chosen.quota;
  info.signed_in = true;
  info.usage_error = new Text();
  const tier = str(data, "plan_tier") || str(data, "plan");
  if (tier) info.plan = formatPlan(tier);
}

function failureMessage(error: unknown): string {
  switch (errors.name(error)) {
    case "TimedOut":
    case "Timeout":
      return "request timed out";
    default:
      return "usage request failed";
  }
}

export class Client {
  private quit = new Quit();
  private failure = new Failure();
  /** When this folder may try again after its usage read failed. */
  private retry_at = 0;
  /** When an uncached sign-in probe may run again. */
  private next_auth = 0;
  /** Whether this client already probed for email/plan beyond an incomplete cached entry. */
  private probed_profile = false;
  /** Default model reported by `agy` when settings.json leaves `model` unset. */
  private default_model: DefaultModel | null = null;
  constructor(readonly account = "") {}
  close() {
    this.quit.signal();
  }
  defaultModel(): DefaultModel | null {
    return this.default_model;
  }
  private env(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...(this.account ? { HOME: this.account } : {}),
      AGY_CLI_DISABLE_AUTO_UPDATE: "true",
    };
    delete env.CORGI_PANE;
    delete env.CORGI_SOCKET;
    return env;
  }
  /** Checks whether `agy` has a usable login without triggering an interactive OAuth flow. */
  private async checkAuth(executable: string, stopping: Quit): Promise<boolean | null> {
    const reply = await run([executable, "models"], {
      cwd: "/tmp",
      env: this.env(),
      timeout_ms: 8000,
      max_output: 128 * 1024,
      stderr: true,
      quit: stopping,
    });
    if (reply.ok()) {
      const hasModel = reply.stdout
        .toString()
        .split(/\r?\n/)
        .some(line => /^[\w.-]+\t\S/.test(line));
      return hasModel ? true : null;
    }
    if (/please sign in|not authenticated|unauthenticated|authentication required/i.test(reply.stderr.toString()))
      return false;
    throw Error("UsageUnavailable");
  }
  private async fetchUsage(executable: string, stopping: Quit): Promise<UsageReply> {
    let auth_required = false,
      stderr_tail = "";
    const inner = new Quit(),
      relay = () => inner.signal(),
      logFile = join(tmpdir(), `corgi-agy-usage-${randomUUID()}.log`);
    stopping.abortSignal.addEventListener("abort", relay, { once: true });
    if (stopping.aborted) inner.signal();
    try {
      const output = await run(
        [
          executable,
          "-p",
          "/usage",
          "--output-format",
          "json",
          "--log-file",
          logFile,
          "--settings",
          '{"disableSlashCommands":false}',
        ],
        {
          cwd: "/tmp",
          env: this.env(),
          timeout_ms: 20000,
          max_output: 256 * 1024,
          stderr: true,
          quit: inner,
          on_output(bytes, stream) {
            if (stream !== "stderr" || auth_required) return;
            stderr_tail = (stderr_tail + bytes.toString()).slice(-4096);
            if (/authentication required|waiting for authentication/i.test(stderr_tail)) {
              auth_required = true;
              inner.signal();
            }
          },
        },
      );
      if (auth_required) throw Error("AuthRequired");
      if (!output.ok()) throw Error("UsageUnavailable");
      const payload = JSON.parse(output.stdout.toString());
      const logText = await readFile(logFile, "utf8").catch(() => "");
      return { payload, email: logEmail(logText), defaultModel: logDefaultModel(logText) };
    } catch (error) {
      if (auth_required) throw Error("AuthRequired");
      throw error;
    } finally {
      stopping.abortSignal.removeEventListener("abort", relay);
      try {
        rmSync(logFile, { force: true });
      } catch {}
    }
  }
  /** Reads plan tier and default model via `agy acp` and immediately deletes the empty probe session. */
  private async fetchProfile(executable: string, stopping: Quit): Promise<ProfileReply | null> {
    if (stopping.aborted) return null;
    const logFile = join(tmpdir(), `corgi-agy-acp-${randomUUID()}.log`);
    let io: Stdio | null = null,
      sessionId = "";
    try {
      io = Stdio.spawn([executable, "acp", "--log-file", logFile], { cwd: "/tmp", env: this.env() });
      const deadline = Date.now() + 10000;
      io.write({
        jsonrpc: "2.0",
        id: "init",
        method: "initialize",
        params: { protocolVersion: 1, clientCapabilities: {} },
      });
      const init = await waitResponse(io, "init", deadline, stopping);
      if (!init || field(init, "error")) return null;
      const caps = field(field(field(field(init, "result"), "agentCapabilities"), "_meta"), "antigravity");
      if (field(caps, "tier") !== true) return null;
      io.write({ jsonrpc: "2.0", id: "new", method: "session/new", params: { cwd: "/tmp", mcpServers: [] } });
      const created = await waitResponse(io, "new", deadline, stopping);
      if (!created || field(created, "error")) return null;
      const result = field(created, "result");
      sessionId = str(result, "sessionId");
      const tier = field(field(field(result, "_meta"), "antigravity"), "tier"),
        plan = formatPlan(str(tier, "name"), str(tier, "id")),
        names = modelNames.extract(result),
        models = field(result, "models"),
        modelId = str(models, "currentModelId"),
        modelName = names[modelId] || modelId;
      if (Object.keys(names).length) modelNames.remember(names);
      if (validSession(sessionId)) {
        io.write({ jsonrpc: "2.0", id: "close", method: "session/close", params: { sessionId } });
        await waitResponse(io, "close", Math.min(deadline, Date.now() + 1000), stopping);
      }
      const logText = await readFile(logFile, "utf8").catch(() => "");
      return {
        plan,
        email: logEmail(logText),
        defaultModel: modelId ? { model: modelId, model_name: modelName } : null,
      };
    } catch {
      return null;
    } finally {
      io?.close();
      try {
        rmSync(logFile, { force: true });
      } catch {}
      if (validSession(sessionId))
        await run([executable, "conversations", "clean", "-y", sessionId], {
          cwd: "/tmp",
          env: this.env(),
          timeout_ms: 5000,
        }).catch(() => {});
    }
  }
  async preview(quit: Quit, max_age = 0, cwd = "/tmp"): Promise<Info> {
    const root = directory(this.account),
      [settings, login] = await Promise.all([read(join(root, "settings.json")), identity(this.account)]),
      provider = str(settings, "modelProvider"),
      model = str(settings, "model"),
      info = new Info();
    if (provider === "gemini") {
      this.default_model = null;
      if (process.env.GEMINI_API_KEY) {
        info.signed_in = true;
        info.account = new Text("API key");
        info.plan = new Text("API");
        info.limits = "metered";
      } else {
        info.signed_in = false;
        info.account = new Text("Not signed in");
      }
      return info;
    }
    if (login) {
      info.signed_in = true;
      info.account = new Text(login.email);
    }
    if (this.quit.aborted || quit.aborted) return info;
    const stopping = new Quit(),
      abort = () => stopping.signal();
    quit.abortSignal.addEventListener("abort", abort, { once: true });
    this.quit.abortSignal.addEventListener("abort", abort, { once: true });
    try {
      const cache = await Cache.open("antigravity", JSON.stringify([login?.id ?? root, model]), stopping);
      try {
        const now = Math.floor(Date.now() / 1000),
          previousEmail = cache.state.info.account.text(),
          cachedPlan = cache.state.info.plan;
        this.default_model = cache.state.default_model;
        if (login) {
          cache.state.info.signed_in = true;
          cache.state.info.account = info.account;
        } else if (max_age > 0 && now < this.next_auth && cache.state.info.signed_in !== true) {
          return cache.state.display(now);
        }
        const incomplete =
          cache.state.info.signed_in === true &&
          !this.probed_profile &&
          (!cachedPlan.len ||
            !modelNames.hasAny() ||
            (!model && !this.default_model) ||
            (!login && previousEmail === "Signed in"));
        if (
          max_age > 0 &&
          (now < this.retry_at ||
            (!incomplete && cache.state.info.signed_in === true && now - cache.state.info.usage_fetched_at < max_age))
        )
          return cache.state.display(now);
        try {
          const executable = await discovery.resolve("antigravity", cwd);
          const authed = await this.checkAuth(executable, stopping);
          this.next_auth = Math.floor(Date.now() / 1000) + 60;
          if (authed === false) {
            info.signed_in = false;
            info.account = new Text("Not signed in");
            info.limits = "none";
            this.default_model = cache.state.default_model = null;
            cache.state.update(info, Math.floor(Date.now() / 1000));
            cache.save();
            return cache.state.display(Math.floor(Date.now() / 1000));
          }
          if (authed !== true) {
            if (!login) return info;
            throw Error("UsageUnavailable");
          }
          const needProfile = !cachedPlan.len || !modelNames.hasAny() || max_age === 0 || !this.default_model;
          const profileQuit = new Quit(),
            relayProfile = () => profileQuit.signal();
          stopping.abortSignal.addEventListener("abort", relayProfile, { once: true });
          if (stopping.aborted) profileQuit.signal();
          let usage: UsageReply, initialProfile: ProfileReply | null;
          try {
            [usage, initialProfile] = await Promise.all([
              this.fetchUsage(executable, stopping).catch(err => {
                profileQuit.signal();
                throw err;
              }),
              needProfile ? this.fetchProfile(executable, profileQuit) : Promise.resolve(null),
            ]);
          } finally {
            stopping.abortSignal.removeEventListener("abort", relayProfile);
          }
          const email = login?.email || usage.email || initialProfile?.email || "";
          const switchedAccount =
            !!email && !!previousEmail && previousEmail !== "Signed in" && email !== previousEmail;
          const profile = initialProfile ?? (switchedAccount ? await this.fetchProfile(executable, stopping) : null);
          this.probed_profile = true;
          if (!login) {
            info.signed_in = true;
            info.account = new Text(email || "Signed in");
          }
          const defaultModel =
            profile?.defaultModel ??
            (usage.defaultModel ? { model: usage.defaultModel, model_name: usage.defaultModel } : null) ??
            (switchedAccount ? null : cache.state.default_model);
          this.default_model = cache.state.default_model = defaultModel;
          const activeModel = model || defaultModel?.model_name || "";
          applyUsage(info, usage.payload, activeModel);
          if (!info.plan.len) {
            if (profile?.plan.len) info.plan = profile.plan;
            else if (!switchedAccount && cachedPlan.len) info.plan = cachedPlan;
          }
          cache.state.update(info, Math.floor(Date.now() / 1000));
          if (this.failure.clear()) log.info("Usage read recovered", { account: this.account });
        } catch (error) {
          if (stopping.aborted) return cache.state.display(Math.floor(Date.now() / 1000));
          if (errors.is(error, "AuthRequired")) {
            info.signed_in = false;
            info.account = new Text("Not signed in");
            info.limits = "none";
            this.default_model = cache.state.default_model = null;
            cache.state.update(info, Math.floor(Date.now() / 1000));
            cache.save();
            return cache.state.display(Math.floor(Date.now() / 1000));
          }
          if (!login && cache.state.info.signed_in !== true) {
            this.next_auth = Math.floor(Date.now() / 1000) + 60;
            return info;
          }
          cache.state.failed(failureMessage(error));
          this.retry_at = now + cooldown;
          if (this.failure.changed(error)) log.warn("Usage read failed", { account: this.account, err: error });
        }
        cache.save();
        return cache.state.display(Math.floor(Date.now() / 1000));
      } finally {
        cache.close();
      }
    } finally {
      quit.abortSignal.removeEventListener("abort", abort);
      this.quit.abortSignal.removeEventListener("abort", abort);
    }
  }
}
