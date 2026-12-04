import { join } from "node:path";
import type { InferenceModel, Launcher } from "../adapter";
import { str } from "../common";
import { apiKeyMode, directory, read } from "./config";
import { Client } from "./account";
import * as modelNames from "./model_names";
import * as discovery from "../../discovery";
import { run, type Quit } from "../../subprocess";
import * as prices from "../../usage/prices";

export function catalog(output: string, subscription: boolean): InferenceModel[] {
  return output.split(/\r?\n/).flatMap(line => {
    const [id, name] = line.split("\t");
    if (!/^[\w.-]+$/.test(id) || !name?.trim() || /[\x00-\x1f\x7f]/.test(name)) return [];
    const price = prices.lookup(id);
    return [
      {
        id,
        name: name.trim(),
        subscription,
        input_cost: price ? Number(price.input) / 1000 : null,
        output_cost: price ? Number(price.output) / 1000 : null,
      },
    ];
  });
}
export async function models(account: string, quit: Quit, cwd = "/tmp") {
  const bin = await discovery.resolve("antigravity", cwd),
    reply = await run([bin, "models"], {
      cwd,
      env: account ? { ...process.env, HOME: account } : process.env,
      quit,
      timeout_ms: 8000,
      max_output: 128 * 1024,
    });
  if (!reply.ok()) throw Error("ModelsUnavailable");
  const settings = await read(join(directory(account), "settings.json"));
  return catalog(reply.stdout.toString(), !apiKeyMode(settings));
}
export function open(account: string): Launcher {
  const file = join(directory(account), "settings.json"),
    client = new Client(account);
  return {
    account: (quit, max_age, cwd) => client.preview(quit, max_age, cwd),
    async model() {
      const model = str(await read(file), "model");
      if (model) {
        const model_name = modelNames.lookup(model);
        return { model, ...(model_name ? { model_name } : {}), source: "User settings" };
      }
      const fallback = client.defaultModel();
      if (fallback) return { model: fallback.model, model_name: fallback.model_name, source: "Antigravity default" };
      return { model: "", source: "Account default / provider selection" };
    },
    watches: () => [file, join(directory(account), "antigravity-oauth-token")],
    close: () => client.close(),
  };
}
