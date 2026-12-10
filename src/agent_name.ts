//! Display names are text, independent of account folders and agent IDs.
import * as i18n from "./i18n";
import { byteLength, byteSlice } from "./text";

export const limit = 160;
/** A literal account name may need a Markdown escape before every character. */
export const validLabel = (value: unknown): value is string =>
  typeof value === "string" && value.length <= limit * 2 && !/[\x00-\x1f\x7f-\x9f]/.test(value);
export const message = () => i18n.t`Use a nonblank name up to 160 bytes, without control characters.`;
export const accountMessage = () =>
  i18n.t`Use a nonblank name up to 160 bytes, without control characters. The account name default is reserved.`;
export function valid(value: unknown): value is string {
  return (
    typeof value === "string" && !!value.trim() && byteLength(value) <= limit && !/[\x00-\x1f\x7f-\x9f]/.test(value)
  );
}
export function check(value: string, empty = false): void {
  if (!(empty && value === "") && !valid(value)) throw Error("InvalidAgentName");
}
/** Append a number on collision, keeping the result within the name's byte limit. */
export function available(name: string, taken: ReadonlySet<string>): string {
  let candidate = name;
  for (let i = 2; taken.has(candidate); i++) {
    const suffix = `-${i}`;
    candidate = byteSlice(name, limit - suffix.length).trimEnd() + suffix;
  }
  return candidate;
}
