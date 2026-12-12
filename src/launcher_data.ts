//! Account metadata supplied by the daemon, never read from the viewer's disk.
import { Provider } from "./providers";
import { Row } from "./launch/row";
import * as options from "./agent_options";
import * as accountLabel from "./account_label";
import type { Profile } from "./agent_profiles";
import * as agentName from "./agent_name";

export type Account = {
  row: Row;
  folder: string;
  suggest: string;
  options: options.Options;
  model_name?: string;
  launches?: boolean;
  wrapped?: boolean;
  yolo?: boolean;
};
export type Removed = { provider: Provider; account: string; name: string };
export type Data = {
  accounts: Account[];
  removed: Removed[];
  labels?: Record<string, accountLabel.Label>;
  readonly?: string;
};
export type Wire = Omit<Data, "labels"> & { labels?: Record<string, string> };
export const empty = (): Data => ({ accounts: [], removed: [] });
export function withYolo(data: Data, row: Row, yolo: boolean): Data {
  if (!data.accounts.some(a => a.row === row && a.yolo !== undefined && a.yolo !== yolo)) return data;
  return { ...data, accounts: data.accounts.map(a => (a.row === row ? { ...a, yolo } : a)) };
}
export function read(value: unknown, profiles: readonly Profile[]): Data {
  if (!value || typeof value !== "object") return empty();
  const raw = value as Record<string, unknown>;
  const labels: Record<string, accountLabel.Label> = {};
  if (raw.labels && typeof raw.labels === "object") {
    for (const [row, source] of Object.entries(raw.labels)) {
      if (Row.parse(row) && agentName.validLabel(source)) labels[row] = accountLabel.parse(source);
    }
    for (const p of profiles) {
      const row = Row.ofProfile(p.id),
        account = labels[Row.of(p.provider, p.account)],
        launch = labels[row];
      if (account && launch) labels[row] = accountLabel.launchLabel(account, launch);
    }
  }
  const readonly =
    typeof raw.readonly === "string" && raw.readonly.trim() && !/[\x00-\x1f\x7f-\x9f]/.test(raw.readonly)
      ? raw.readonly.trim().slice(0, 120)
      : "";
  return {
    ...(Object.keys(labels).length ? { labels } : {}),
    ...(readonly ? { readonly } : {}),
    accounts: (Array.isArray(raw.accounts) ? raw.accounts : []).flatMap((a: Record<string, unknown>) => {
      const row = typeof a?.row === "string" ? Row.parse(a.row) : null,
        settings = options.read(a?.options),
        model_name = typeof a?.model_name === "string" ? a.model_name : "";
      return row && settings && typeof a.folder === "string" && typeof a.suggest === "string"
        ? [
            {
              row,
              folder: a.folder,
              suggest: a.suggest,
              options: settings,
              ...(model_name ? { model_name } : {}),
              ...(typeof a.yolo === "boolean" ? { yolo: a.yolo } : {}),
              ...(a.launches === true ? { launches: true } : {}),
              ...(a.wrapped === true ? { wrapped: true } : {}),
            },
          ]
        : [];
    }),
    removed: (Array.isArray(raw.removed) ? raw.removed : []).flatMap((a: Record<string, unknown>) => {
      const provider = Provider.parse(a?.provider);
      return provider && typeof a.account === "string" && typeof a.name === "string"
        ? [{ provider, account: a.account, name: a.name }]
        : [];
    }),
  };
}
