//! Inline Markdown in an inventory label. Account names and launch keys use its visible text.
import { Lexer, type Token } from "marked";

export type Mark = "strong" | "em" | "del" | "link" | "codespan";
export type Run = { text: string; marks: Mark[] };
export type Label = { text: string; runs: Run[] };

function collect(tokens: Token[], marks: Mark[], runs: Run[]) {
  for (const token of tokens) {
    switch (token.type) {
      case "strong":
      case "em":
      case "del":
      case "link":
        collect(token.tokens ?? [], [...marks, token.type], runs);
        break;
      case "codespan":
        runs.push({ text: token.text, marks: [...marks, "codespan"] });
        break;
      case "escape":
        runs.push({ text: token.text, marks });
        break;
      default:
        runs.push({ text: token.raw, marks });
    }
  }
}

export function parse(source: string): Label {
  const runs: Run[] = [];
  collect(Lexer.lexInline(source), [], runs);
  return { text: runs.map(r => r.text).join(""), runs };
}
export const name = (key: string, label?: string) => (label === undefined ? key : parse(label).text);
const separator = " · ";
export function launchName(account: string | undefined, launch: string): string {
  return account !== undefined && account !== launch ? account + separator + launch : launch;
}
export function launchLabel(account: Label, launch: Label): Label {
  const text = launchName(account.text, launch.text);
  return text === launch.text
    ? launch
    : { text, runs: [...account.runs, { text: separator, marks: [] }, ...launch.runs] };
}
/** Store a literal CLI or older-release name in a Markdown field. */
export function literal(text: string): string {
  const label = parse(text);
  if (label.text === text && label.runs.every(run => !run.marks.length)) return text;
  return text.replace(/[!-/:-@\[-`{-~]/g, "\\$&");
}
