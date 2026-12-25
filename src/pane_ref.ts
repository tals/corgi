//! A pane or conversation a pane's text names, which the native layer found
//! in plain text (`Link.path`). The viewer checks that it exists before it
//! underlines it or opens it.
import { Provider } from "./providers";

/** `on` names the pane's machine where the text does, as in "pane 12 on server". */
export type Ref = { pane: number; on?: string } | { provider: Provider; session: string };
const pane_text = /^(?:[Pp]anes?|[Ss]essions?) ([1-9]\d{0,8})(?: on ([\w.-]+))?$/;
const conversation_text = /^([a-z0-9]+):([\w-]{20,})$/;
/** Whether `uri` is written as a reference, which is never a file's name. */
export function matches(uri: string): boolean {
  return pane_text.test(uri) || conversation_text.test(uri);
}
/** What `uri` names, or null, as for a provider Corgi doesn't know. */
export function parse(uri: string): Ref | null {
  const pane = pane_text.exec(uri);
  if (pane) return { pane: Number(pane[1]), ...(pane[2] ? { on: pane[2] } : {}) };
  const conversation = conversation_text.exec(uri),
    provider = Provider.parse(conversation?.[1]);
  return conversation && provider ? { provider, session: conversation[2] } : null;
}
