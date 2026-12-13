import type { CellValue } from "@poe-code/spreadsheet-ast";
import { SsconvertError } from "../../contracts.js";
import { error, numericResult } from "../values.js";
import { asBoolean, admitMatrix } from "./common.js";
import { matchNumber } from "./text.js";
import type { FunctionHost, FunctionImplementation, SpecialForm, Value } from "./types.js";

/** Coerce and broadcast eager arguments while allowing special forms to defer branches. */
export function evaluateFunctionArguments(
  signature: string, nodes: Parameters<SpecialForm>[0], host: FunctionHost,
  implementation: FunctionImplementation, rest?: string, excel = false
): Value {
  const pipe = signature.indexOf("|");
  const minimum = pipe < 0 ? signature.length : pipe, types = signature.split("|").join("");
  if (nodes.length < minimum || !rest && nodes.length > types.length) return error("#N/A");
  const args: (Value | undefined)[] = [];
  let height = 0, width = 0;
  const iteration = new Set<number>();
  for (let index = 0; index < nodes.length; index++) {
    host.tick(); const type = types[index] ?? (rest ?? "?");
    if (index >= minimum && index < types.length && nodes[index]!.kind === "omitted") {
      args.push(undefined);
      continue;
    }
    let source = nodes[index]!;
    if (type === "n") while (source.kind === "parentheses") source = source.child;
    // Preserve cell references without changing expression evaluation (for example IF).
    const retainReference = type === "A" || type === "r" || type === "n" && (source.kind === "reference" || source.kind === "name");
    let value: Value | undefined = host.evaluate(nodes[index]!, retainReference, type === "A" || type === "r" || !!rest && type === "?");
    if (type === "A" || type === "r") {
      if (value.kind === "error") return value;
      if (type === "r" && value.kind !== "range" && value.kind !== "matrix") return error("#VALUE!");
    } else if (type !== "?") {
      if (host.array && (value.kind === "matrix" || value.kind === "range")) {
        const rows = value.kind === "range" ? value.sheets.length * (value.lastRow - value.firstRow + 1) : value.rows.length;
        const columns = value.kind === "range" ? value.lastColumn - value.firstColumn + 1 : value.rows[0]?.length ?? 0;
        // A single argument value does not need array iteration. In particular,
        // scalarizing INDIRECT's result would discard the reference ROW needs.
        if (rows === 1 && columns === 1) {
          const converted = coerce(value, type, host, true);
          if (converted.kind === "error" && type !== "E" && (!excel || !iteration.size)) return converted;
          args.push(converted);
          continue;
        }
        if (!excel && height && (height !== rows || width !== columns)) return error("#VALUE!");
        height = Math.max(height, rows); width = Math.max(width, columns); iteration.add(index);
      } else {
        const converted = coerce(value, type, host);
        if (converted.kind === "error" && type !== "E" && (!excel || !iteration.size)) return converted;
        value = converted;
      }
    }
    args.push(value);
  }
  if (!iteration.size) return implementation(args, host);
  if (height * width > host.context.limits.cells) throw new SsconvertError("resource-limit", "ssconvert calculation array limit exceeded");
  const matrices = new Map([...iteration].map(index => [index, host.matrix(args[index]!)]));
  const rows = Array.from({ length: height }, (_, row) => Array.from({ length: width }, (_, column) => {
    host.tick(); const current = [...args];
    for (let index = 0; index < current.length; index++) {
      const type = types[index] ?? (rest ?? "?");
      if (!iteration.has(index)) {
        // A later scalar error must not hide an earlier error at this position.
        const value = current[index];
        if (value?.kind === "error" && type !== "E" && type !== "?") return value;
        continue;
      }
      // Excel repeats singleton axes and pads shorter non-singleton axes.
      const matrix = matrices.get(index)!.rows;
      const value = matrix[excel && matrix.length === 1 ? 0 : row]?.[excel && matrix[0]?.length === 1 ? 0 : column] ?? error("#N/A");
      const type = types[index] ?? (rest ?? "?");
      const converted = coerce(value, type, host, true, args[index]!.kind === "range");
      if (converted.kind === "error" && type !== "E") return converted;
      current[index] = converted;
    }
    return host.scalar(implementation(current, host));
  }));
  return admitMatrix(rows, host);
}
function coerce(value: Value, type: string, host: FunctionHost, iteration = false, referenced = value.kind === "range"): CellValue {
  const scalar = host.scalar(value);
  if (iteration && type === "s") {
    if (scalar.kind === "blank") return { kind: "string", value: "" };
    return scalar.kind === "string" || scalar.kind === "byte-string" || scalar.kind === "error" ? scalar : error("#VALUE!");
  }
  if (!iteration && type === "b" && scalar.kind === "string") {
    const boolean = asBoolean(scalar); return boolean === undefined ? error("#VALUE!") : { kind: "boolean", value: boolean };
  }
  // `n` keeps numeric coercion for expressions but rejects text from date references.
  // `N` accepts numeric text without date/time parsing.
  // `D` also accepts date text, but only without surrounding whitespace.
  // `F` accepts numeric text and actual booleans, but rejects logical text.
  if (type === "b" || type === "f" || type === "F" || type === "N" || type === "D" || type === "n") {
    if (scalar.kind === "error") return scalar;
    if (scalar.kind === "byte-string") return error("#VALUE!");
    if (scalar.kind === "string") {
      if (type === "n" && referenced) return error("#VALUE!");
      const temporal = type === "D" ? scalar.value === scalar.value.trim() && "date" : type !== "N";
      const n = matchNumber(scalar.value, host, undefined, undefined, temporal);
      return n === undefined || type === "F" && typeof n !== "number" ? error("#VALUE!") : numericResult(Number(n));
    }
    if (scalar.kind === "blank") return numericResult(0);
  }
  return scalar;
}
