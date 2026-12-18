import { parseFilterExpression } from "./filter-expression.js";
import { validateWeaveGenericOption } from "./weave-generic-option.js";

export const tempoHelp = [
  "Filter atempo",
  "  Adjust audio tempo.",
  "    Inputs:",
  "       #0: default (audio)",
  "    Outputs:",
  "       #0: default (audio)",
  "atempo AVOptions:",
  "   tempo             <double>     set tempo scale factor (from 0.5 to 100) (default 1)",
  ""
].join("\n");

export function parseTempo(argument: string): number {
  let tempo = 1;
  const options = argument ? argument.split(":") : [];
  if (options.at(-1) === "") options.pop();
  for (const [index, option] of options.entries()) {
    const separator = option.indexOf("=");
    const key = separator < 0 ? (index === 0 ? "tempo" : "") : option.slice(0, separator).trim();
    if (key === "enable") throw new Error("atempo: timeline is unsupported");
    if (key === "threads" || key === "thread_type") {
      validateWeaveGenericOption(key, option.slice(separator + 1), "atempo");
      continue;
    }
    if (key !== "tempo") throw new Error("atempo: unknown option");
    tempo = parseFilterExpression(separator < 0 ? option : option.slice(separator + 1), "atempo", { min: 0.5, max: 100, default: 1 });
    if (tempo < 0.5 || tempo > 100) {
      throw new RangeError("atempo: must be in the range [0.5, 100]");
    }
  }
  return tempo;
}
