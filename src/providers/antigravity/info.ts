import type { Info, ModelPrice, ParsedModel } from "../adapter";

function parseModel(reported: string): ParsedModel | null {
  let id = reported.endsWith("[1m]") ? reported.slice(0, -4) : reported;
  id = id.slice(id.lastIndexOf("/") + 1);
  if (!/^[a-z0-9.-]+$/.test(id)) return null;
  const words = id.split("-");
  if (words.shift() !== "gemini" || !words.every(Boolean)) return null;
  return { name: "Gemini" + words.map(w => " " + w[0].toUpperCase() + w.slice(1)).join("") };
}

const prices: readonly ModelPrice[] = [
  { id: "gemini-4-neon", price: { label: "neon", input: 3000n, output: 15000n } },
  { id: "gemini-4-carbon", price: { label: "carbon", input: 4000n, output: 20000n } },
  { id: "gemini-4-argon", price: { label: "argon", input: 4000n, output: 20000n } },
  { id: "gemini-helium", price: { label: "helium", input: 1500n, output: 7500n } },
  { id: "gemini-4-hydrogen", price: { label: "hydrogen", input: 1500n, output: 7500n } },
  { id: "gemini-3.8-flash", price: { label: "flash", input: 750n, output: 3750n } },
];

export const info: Info = {
  id: "antigravity",
  label: "Google Antigravity",
  name: "Antigravity",
  brand: "antigravity",
  glyph: "Λ",
  launcher_key: "g",
  command: "agy",
  programs: { names: ["agy"] },
  parseModel,
  prices,
};
