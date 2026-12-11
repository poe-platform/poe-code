import { SsconvertError } from "../../contracts.js";
import { error, numeric, rendered } from "../values.js";
import { boundedText } from "./common.js";
import type { SpecialForm } from "./types.js";

export const arrayToText: SpecialForm = (args, host) => {
  if (args.length < 1 || args.length > 2) return error("#N/A");
  const mode = args[1] === undefined ? { kind: "blank" as const } : host.scalar(host.evaluate(args[1]));
  if (mode.kind === "error") return mode;
  const format = Math.floor(numeric(mode) ?? NaN);
  if (format !== 0 && format !== 1) return error("#VALUE!");
  // Retain both the shape and the error/blank values: errors are content here.
  const source = host.evaluate(args[0]!, true, true, true);
  if (source.kind === "set" || source.kind === "range" && source.sheets.length !== 1) return error("#VALUE!");
  const rows = host.matrix(source).rows;
  let output = format === 1 ? "{" : "", bytes = output.length;
  for (const [r, row] of rows.entries()) for (const [c, cell] of row.entries()) {
    host.tick();
    const separator = r === 0 && c === 0 ? "" : format === 0 ? ", " : c === 0 ? ";" : ",";
    let text = rendered(cell);
    if (text.length > 32767) return error("#CALC!");
    if (format === 1 && cell.kind === "string") {
      let quoted = '"';
      for (const character of text) {
        host.tick();
        quoted += character === '"' ? '""' : character;
        if (quoted.length >= 32767) return error("#CALC!");
      }
      text = quoted + '"';
    }
    if (output.length + separator.length + text.length + format > 32767) return error("#CALC!");
    bytes += separator.length + new TextEncoder().encode(text).length;
    if (bytes + format > host.context.limits.outputBytes)
      throw new SsconvertError("resource-limit", "ssconvert calculation text limit exceeded");
    output += separator + text;
  }
  return boundedText(output + (format === 1 ? "}" : ""), host);
};
