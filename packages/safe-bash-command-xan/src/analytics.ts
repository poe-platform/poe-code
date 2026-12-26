import type { ByteSource } from "safe-bash-contracts/io";
import { unsigned, type Arguments } from "./argv.js";
import { Budget, XanError } from "./budget.js";
import { cellText, decimalNumber, emitted, textRow } from "./cells.js";
import type { RecordRow } from "./csv.js";
import { readStringLiteral } from "./expression.js";
import type { InputScope } from "./io.js";
import { parseSelection, resolveSelection } from "./selector.js";
import type { Writer } from "./writer.js";

export async function* analyticRows(args: Arguments, scope: InputScope, budget: Budget, writer: Writer): ByteSource {
  const scanner = scope.open(args.inputs[0]!, args);
  const header = await scanner.next();
  if (!header) return;
  scope.own(header.free);
  const retained: RecordRow[] = [];
  scope.own(() => { for (const row of retained) row.free(); });
  const options = args.options!;
  const select = async (selection: string): Promise<number[]> => resolveSelection(await parseSelection(selection, budget), header.cells.map(cell => cell.decoded.view()), args.noHeaders, budget);
  const number = (text: string): number => {
    const value = decimalNumber(text, budget);
    if (value === undefined) throw new XanError("expected a finite numeric value");
    return value;
  };
  const sampleSize = args.command === "sample" ? Number(await unsigned(args.operand!, "sample size", budget)) : Infinity;
  if (sampleSize !== Infinity && (!Number.isSafeInteger(sampleSize) || sampleSize < 1)) throw new XanError("sample size must be a positive safe integer");
  const selected = args.command === "bisect" ? await select(args.selection) : [];
  if (args.command === "bisect" && selected.length !== 1) throw new XanError("bisect requires one column");
  const target = options.has("numeric") ? number(args.operand!) : args.operand!;
  if (args.command !== "window" && !args.noHeaders) yield* emitted(await writer.row(header.cells), budget);
  let row = args.noHeaders ? header : await scanner.next(), count = 0;
  try {
    while (row) {
      if (row.width !== header.width) throw new XanError("inconsistent field count");
      budget.work(); count++;
      if (args.command === "bisect") {
        const text = cellText(row.cells[selected[0]!]!.decoded.view(), budget);
        const value = options.has("numeric") ? number(text) : text;
        let order = value < target ? -1 : value > target ? 1 : 0;
        if (options.has("reverse")) order = -order;
        if (options.has("search") ? order === 0 : options.has("exclude") ? order > 0 : order >= 0) yield* emitted(await writer.row(row.cells), budget);
        if (options.has("search") && order > 0) break;
        row.free();
      } else {
        const index = retained.length < sampleSize ? retained.length : Math.floor(Math.random() * count);
        if (index < sampleSize) {
          if (index === retained.length) { budget.hold(32); retained.push(row); }
          else { retained[index]!.free(); retained[index] = row; }
        } else row.free();
      }
      row = await scanner.next();
      const checkpoint = budget.checkpoint(); if (checkpoint) await checkpoint;
    }
    if (args.command === "shuffle") for (let index = retained.length - 1; index > 0; index--) {
      budget.work();
      const other = Math.floor(Math.random() * (index + 1));
      [retained[index], retained[other]] = [retained[other]!, retained[index]!];
      const checkpoint = budget.checkpoint(); if (checkpoint) await checkpoint;
    }
    if (args.command !== "window") {
      for (const record of retained) yield* emitted(await writer.row(record.cells), budget);
      return;
    }
    const source = args.operand!;
    budget.bound("maxSelectorBytes", await budget.textSize(source)); budget.hold(source.length * 8);
    const parts: { text: string; operands: string[] }[] = [];
    let start = 0, operandStart = 0, depth = 0, quote = "";
    let operands: string[] = [];
    for (let offset = 0; offset <= source.length; offset++) {
      budget.work(); const char = source[offset];
      if (quote) {
        if (char === "\\" && offset + 1 < source.length) { budget.work(); offset++; }
        else if (char === quote) quote = "";
      }
      else if (char === "'" || char === '"' || char === "`") quote = char;
      else if (char === "(") {
        depth++; budget.bound("maxSelectorDepth", depth);
        if (depth > 1) throw new XanError("nested window expressions are unsupported");
        operandStart = offset + 1;
      }
      else if (char === "," && depth === 1 || char === ")") {
        if (char === ")" && --depth < 0) throw new XanError("unbalanced window expression");
        budget.hold(32); operands.push(source.slice(operandStart, offset).trim()); operandStart = offset + 1;
      }
      if (offset === source.length || char === "," && !quote && depth === 0) {
        budget.add("maxSelectorNodes", 1); budget.hold(64);
        parts.push({ text: source.slice(start, offset).trim(), operands }); start = offset + 1; operands = [];
      }
    }
    if (quote || depth) throw new XanError("unterminated window expression");
    const specs: { name: string; label: string; column?: number; offset: number; fallback: string }[] = [];
    for (const { text: part, operands } of parts) {
      const open = part.indexOf("("), close = part.lastIndexOf(")");
      if (open < 1 || close < open) throw new XanError("expected a window function call");
      const name = part.slice(0, open).trim();
      if (!["row_number", "lag", "lead", "cumsum", "cummin", "cummax", "rolling_sum"].includes(name)) throw new XanError(`unsupported window function: ${name}`);
      let label = part.slice(0, close + 1), alias = part.slice(close + 1).trim();
      if (alias) {
        if (!alias.startsWith("as ")) throw new XanError("expected AS alias");
        alias = alias.slice(3).trim();
        if (alias[0] === "'" || alias[0] === '"') {
          if (alias.at(-1) !== alias[0]) throw new XanError("unterminated window alias");
          alias = alias.slice(1, -1);
        }
        if (!alias) throw new XanError("empty window alias"); label = alias;
      }
      const arity = operands.length === 1 && operands[0] === "" ? 0 : operands.length;
      if (name === "row_number" ? arity !== 0 : name === "rolling_sum" ? arity !== 2 : name === "lag" || name === "lead" ? arity < 1 || arity > 3 : arity !== 1) throw new XanError(`invalid arguments for ${name}`);
      let column: number | undefined;
      if (name !== "row_number") {
        const fields = await select(operands[name === "rolling_sum" ? 1 : 0]!);
        if (fields.length !== 1) throw new XanError("window function requires one column"); column = fields[0]!;
      }
      const offset = Number(await unsigned(name === "rolling_sum" ? operands[0]! : operands[1] ?? "1", "window offset", budget));
      if (!Number.isSafeInteger(offset) || name === "rolling_sum" && offset < 1) throw new XanError("invalid window offset");
      let fallback = operands[2] ?? "";
      if (fallback[0] === "'" || fallback[0] === '"' || fallback[0] === "`") {
        const literal = readStringLiteral(fallback, 0, budget);
        if (literal.offset !== fallback.length) throw new XanError("expected a window fallback literal");
        fallback = literal.value;
      }
      specs.push({ name, label, ...(column === undefined ? {} : { column }), offset, fallback });
    }
    const grouping = options.has("groupby") ? await select(options.get("groupby")!) : [];
    budget.hold(retained.length * 64 + header.width * 64 + specs.length * 64);
    const groups = new Map<string, number[]>(), positions: { group: number[]; index: number }[] = [];
    let previousKey = "", sortedGroup: number[] | undefined;
    for (let index = 0; index < retained.length; index++) {
      const record = retained[index]!;
      const size = grouping.reduce((sum, column) => sum + record.cells[column]!.decoded.length * 12 + 32, 0);
      budget.hold(size);
      const key = JSON.stringify(grouping.map(column => cellText(record.cells[column]!.decoded.view(), budget)));
      let group = options.has("sorted") ? key === previousKey ? sortedGroup : undefined : groups.get(key);
      if (!group) { budget.hold(64); group = []; if (!options.has("sorted")) groups.set(key, group); }
      else budget.release(size);
      previousKey = key; sortedGroup = group;
      positions.push({ group, index: group.length }); group.push(index);
    }
    const names = header.cells.map(cell => cellText(cell.decoded.view(), budget));
    const targets = specs.map(spec => options.has("overwrite") ? names.indexOf(spec.label) : -1);
    const outputNames = [...names];
    for (let index = 0; index < specs.length; index++) if (targets[index] === -1) { targets[index] = outputNames.length; outputNames.push(specs[index]!.label); }
    budget.bound("maxColumns", outputNames.length);
    if (!args.noHeaders) yield* textRow(outputNames, writer, budget);
    const states = new Map<number[], number[]>();
    for (let index = 0; index < retained.length; index++) {
      const record = retained[index]!, position = positions[index]!;
      let state = states.get(position.group);
      if (!state) { budget.hold(specs.length * 8 + 64); state = specs.map(() => 0); states.set(position.group, state); }
      budget.hold(outputNames.length * 64);
      try {
        const values: (string | Uint8Array)[] = record.cells.map(cell => cell.decoded.view());
        for (let specIndex = 0; specIndex < specs.length; specIndex++) {
          budget.work(); const spec = specs[specIndex]!;
          let value: string;
          if (spec.name === "row_number") value = String(position.index + 1);
          else if (spec.name === "lag" || spec.name === "lead") {
            const at = position.index + (spec.name === "lead" ? spec.offset : -spec.offset);
            const rowIndex = position.group[at];
            value = rowIndex === undefined ? spec.fallback : cellText(retained[rowIndex]!.cells[spec.column!]!.decoded.view(), budget);
          } else if (spec.name === "rolling_sum") {
            const current = number(cellText(record.cells[spec.column!]!.decoded.view(), budget));
            state[specIndex]! += current;
            if (position.index >= spec.offset) state[specIndex]! -= number(cellText(retained[position.group[position.index - spec.offset]!]!.cells[spec.column!]!.decoded.view(), budget));
            value = position.index + 1 < spec.offset ? "" : String(state[specIndex]);
          } else {
            const current = number(cellText(record.cells[spec.column!]!.decoded.view(), budget));
            state[specIndex] = spec.name === "cumsum" ? state[specIndex]! + current : position.index === 0 ? current : spec.name === "cummin" ? Math.min(state[specIndex]!, current) : Math.max(state[specIndex]!, current);
            if (!Number.isFinite(state[specIndex])) throw new XanError("non-finite window result");
            value = String(state[specIndex]);
          }
          values[targets[specIndex]!] = value;
        }
        yield* textRow(values, writer, budget);
      } finally { budget.release(outputNames.length * 64); }
    }
  } finally { row?.free(); await scanner.close(); }
}
