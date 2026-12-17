import type { ByteSource } from "safe-bash-contracts/io";
import type { Arguments } from "./argv.js";
import { Budget, XanError } from "./budget.js";
import { cellText, decimalNumber, textRow } from "./cells.js";
import type { RecordRow } from "./csv.js";
import { aggregates } from "./extended.js";
import { expressions, type Expression } from "./expression.js";
import type { InputScope } from "./io.js";
import { parseSelection, resolveSelection } from "./selector.js";
import { boundedSort } from "./sort.js";
import type { Writer } from "./writer.js";

export async function* reshapeRows(args: Arguments, scope: InputScope, budget: Budget, writer: Writer): ByteSource {
  const options = args.options!;
  const scanner = scope.open(args.inputs[0]!, args);
  const header = await scanner.next();
  if (!header) return;
  scope.own(header.free);
  let held = 0;
  const hold = (size: number): void => { budget.hold(size); held += size; };
  const release = (size: number): void => { budget.release(size); held -= size; };
  scope.own(() => { budget.release(held); held = 0; });
  hold(header.cells.reduce((size, cell) => size + cell.decoded.length * 2 + 64, 0));
  const names = header.cells.map((cell, index) => args.noHeaders ? String(index) : cellText(cell.decoded.view(), budget));
  const select = async (text: string): Promise<number[]> => resolveSelection(await parseSelection(text, budget), header.cells.map(cell => cell.decoded.view()), args.noHeaders, budget);
  const selection = args.command === "pivot" && !args.operand ? String(Math.max(0, header.width - 2)) : args.selection;
  const selected = await select(selection);
  hold(header.width * 64);
  const selectedSet = new Set(selected);
  const rest = names.map((_, index) => index).filter(index => !selectedSet.has(index));
  const separator = options.get("sep") ?? "|";
  if ((args.command === "explode" || args.command === "implode") && !separator) throw new XanError("separator must not be empty");
  const rename = options.get("rename");
  if (rename !== undefined && selected.length !== 1) throw new XanError("rename requires one selected column");
  const outputNames = [...names];
  if (rename !== undefined) outputNames[selected[0]!] = rename;
  const projections: Expression[] = [];
  if (args.command === "transform") {
    const source = args.evaluateFile ? await scope.expression(args.operand!) : args.operand!;
    for (const column of selected) {
      const compiled = await expressions(source, header, args.noHeaders, budget, column);
      if (compiled.length !== 1) throw new XanError("transform requires one expression");
      projections.push(compiled[0]!);
    }
  }
  async function* rows(): AsyncGenerator<{ raw: RecordRow; cells: string[] }> {
    let row = args.noHeaders ? header : await scanner.next();
    try {
      while (row) {
        if (row.width !== header!.width) throw new XanError("inconsistent field count");
        const size = row.cells.reduce((total, cell) => total + cell.decoded.length * 8 + 64, 0);
        hold(size);
        try { yield { raw: row, cells: row.cells.map(cell => cellText(cell.decoded.view(), budget)) }; }
        finally { release(size); row.free(); }
        row = await scanner.next();
      }
    } finally { row?.free(); await scanner.close(); }
  }
  if (args.command === "tokenize" && (selected.length !== 1 || !["words", "sentences", "paragraphs"].includes(args.operand!))) throw new XanError("tokenize requires words, sentences or paragraphs and one column");
  if (args.command === "pivot") {
    if (!args.operand && header.width < 2) throw new XanError("pivot requires at least two columns");
    const specs = await aggregates(args.operand ?? `first(${header.width - 1})`, header, args, budget);
    const fields = new Set(specs.flatMap(spec => spec.field === undefined ? [] : [spec.field]));
    const grouping = options.has("groupby") ? await select(options.get("groupby")!) : rest.filter(index => !fields.has(index));
    interface State { count: number; sum: number; min: number; max: number; first?: string; last?: string; values: number[] }
    const columns = new Map<string, string>();
    const groups = new Map<string, { keys: string[]; values: Map<string, State[]> }>();
    for await (const { cells } of rows()) {
      budget.work(header.width);
      const column = JSON.stringify(selected.map(index => cells[index]));
      const identity = JSON.stringify(grouping.map(index => cells[index]));
      if (!columns.has(column)) {
        const label = selected.map(index => cells[index]).join(options.get("column-sep") ?? "_");
        hold(column.length * 2 + label.length * 2 + 64);
        budget.bound("maxColumns", grouping.length + (columns.size + 1) * specs.length);
        columns.set(column, label);
      }
      let group = groups.get(identity);
      if (!group) {
        const keys = grouping.map(index => cells[index]!);
        hold(identity.length * 2 + keys.reduce((size, key) => size + key.length * 2 + 32, 128));
        group = { keys, values: new Map() }; groups.set(identity, group);
      }
      let states = group.values.get(column);
      if (!states) {
        hold(64 + column.length * 2 + specs.length * 128);
        states = specs.map(() => ({ count: 0, sum: 0, min: Infinity, max: -Infinity, values: [] }));
        group.values.set(column, states);
      }
      for (let index = 0; index < specs.length; index++) {
        budget.work();
        const spec = specs[index]!, state = states[index]!;
        const value = spec.field === undefined ? undefined : cells[spec.field]!;
        if (spec.name === "count") { if (value === undefined || value !== "") state.count++; continue; }
        if (!value) continue;
        state.count++;
        if (spec.name === "first") {
          if (state.first === undefined) { hold(value.length * 2); state.first = value; }
        } else if (spec.name === "last") {
          hold(value.length * 2); release((state.last?.length ?? 0) * 2); state.last = value;
        } else {
          const number = decimalNumber(value, budget);
          if (number === undefined) throw new XanError(`${spec.name} requires numeric values`);
          state.sum += number; state.min = Math.min(state.min, number); state.max = Math.max(state.max, number);
          if (!Number.isFinite(state.sum)) throw new XanError("non-finite aggregate result");
          if (spec.name === "median") { hold(8); state.values.push(number); }
        }
      }
    }
    yield* textRow([...grouping.map(index => names[index]!), ...[...columns.values()].flatMap(label => specs.map(spec => specs.length === 1 ? label : `${label}_${spec.label}`))], writer, budget);
    for (const group of groups.values()) {
      const values = [...group.keys];
      hold((grouping.length + columns.size * specs.length) * 64);
      try {
        for (const column of columns.keys()) for (let index = 0; index < specs.length; index++) {
          budget.work();
          const state = group.values.get(column)?.[index], spec = specs[index]!;
          if (!state) { values.push(""); continue; }
          if (spec.name === "first" || spec.name === "last") values.push(state[spec.name] ?? "");
          else if (spec.name === "count") values.push(String(state.count));
          else if (spec.name === "sum") values.push(String(state.sum));
          else if (!state.count) values.push("");
          else if (spec.name === "median") {
            // Median follows the same numeric aggregate profile as agg/groupby.
            await boundedSort(state.values, 8, budget, (a, b) => { budget.work(); return a - b; });
            const mid = Math.floor(state.values.length / 2);
            values.push(String(state.values.length % 2 ? state.values[mid] : (state.values[mid - 1]! + state.values[mid]!) / 2));
          } else values.push(String(spec.name === "min" ? state.min : spec.name === "max" ? state.max : state.sum / state.count));
        }
        yield* textRow(values, writer, budget);
      } finally { release((grouping.length + columns.size * specs.length) * 64); }
    }
    return;
  }
  if (!args.noHeaders) {
    if (args.command === "tokenize") yield* textRow([...names.filter((_, index) => options.has("keep-text") || index !== selected[0]), options.get("column") ?? (args.operand === "words" ? "tokens" : args.operand!.slice(0, -1))], writer, budget);
    else if (args.command === "unpivot") yield* textRow([...rest.map(index => names[index]!), options.get("name-column") ?? "name", options.get("value-column") ?? "value"], writer, budget);
    else if (args.command === "explode" && options.has("keep")) yield* textRow(names.flatMap((name, index) => selectedSet.has(index) ? [name, outputNames[index]!] : [name]), writer, budget);
    else yield* textRow(outputNames, writer, budget);
  }
  const previous = new Map<number, string>();
  let merged: string[] | undefined;
  let mergedSize = 0;
  const compared = args.command === "implode" && options.has("cmp") ? await select(options.get("cmp")!) : rest;
  for await (const { raw, cells } of rows()) {
    if (args.command === "tokenize") {
      const text = cells[selected[0]!]!;
      const size = text.length * 128 + 64;
      hold(size);
      try {
        let tokens: string[];
        if (args.operand === "paragraphs") tokens = text.split(options.has("aerated") ? "\n\n" : "\n").map(part => part.trim()).filter(Boolean);
        else {
          const segmenter = new Intl.Segmenter("en", { granularity: args.operand === "words" ? "word" : "sentence" });
          tokens = [];
          for (const segment of segmenter.segment(text)) {
            budget.work(segment.segment.length);
            if (segment.segment.trim()) tokens.push(segment.segment.trim());
            const checkpoint = budget.checkpoint(); if (checkpoint) await checkpoint;
          }
          if (options.has("simple")) tokens = tokens.flatMap(token => token.split("'"));
        }
        if (options.has("lower")) tokens = tokens.map(token => token.toLowerCase());
        if (options.has("uniq")) { tokens = [...new Set(tokens)]; await boundedSort(tokens, 32, budget, (a, b) => { budget.work(a.length + b.length); return a < b ? -1 : a > b ? 1 : 0; }); }
        const prefix = cells.filter((_, index) => options.has("keep-text") || index !== selected[0]);
        if (args.operand === "words") yield* textRow([...prefix, tokens.join(options.get("sep") ?? " ")], writer, budget);
        else for (const token of tokens) yield* textRow([...prefix, token], writer, budget);
      } finally { release(size); }
    } else if (args.command === "fill") {
      for (const index of selected) {
        budget.work();
        if (cells[index] === "") cells[index] = options.get("value") ?? previous.get(index) ?? "";
        else if (!options.has("value")) {
          hold(cells[index]!.length * 2); release((previous.get(index)?.length ?? 0) * 2);
          previous.set(index, cells[index]!);
        }
      }
      yield* textRow(cells, writer, budget);
    } else if (args.command === "transform") {
      for (let index = 0; index < selected.length; index++) cells[selected[index]!] = String(projections[index]!.evaluate(raw));
      yield* textRow(cells, writer, budget);
    } else if (args.command === "unpivot") {
      for (const index of selected) { budget.work(); yield* textRow([...rest.map(i => cells[i]!), names[index]!, cells[index]!], writer, budget); }
    } else if (args.command === "explode") {
      const size = selected.reduce((total, index) => total + cells[index]!.length * 48 + 32, 0);
      hold(size);
      try {
        const splits = new Map(selected.map(index => [index, cells[index]!.split(separator)]));
        let count = 0;
        for (const parts of splits.values()) count = Math.max(count, parts.length);
        if (!options.has("pad") && [...splits.values()].some(parts => parts.length !== count)) throw new XanError("selected cells have different split counts (use --pad)");
        if (options.has("drop-empty") && selected.every(index => cells[index] === "")) continue;
        for (let part = 0; part < count; part++) {
          budget.work(header.width);
          yield* textRow(cells.flatMap((cell, index) => {
            const split = splits.get(index);
            return split ? options.has("keep") ? [cell, split[part] ?? ""] : [split[part] ?? ""] : [cell];
          }), writer, budget);
        }
      } finally { release(size); }
    } else if (args.command === "implode") {
      budget.work(header.width);
      if (merged && compared.every(index => merged![index] === cells[index])) {
        for (const index of selected) {
          const size = (separator.length + cells[index]!.length) * 2;
          hold(merged[index]!.length * 2 + size);
          const value = merged[index] + separator + cells[index];
          release(merged[index]!.length * 2);
          merged[index] = value; mergedSize += size;
        }
      } else {
        if (merged) yield* textRow(merged, writer, budget);
        const size = cells.reduce((total, cell) => total + cell.length * 2 + 32, 0);
        hold(size); release(mergedSize); mergedSize = size; merged = [...cells];
      }
    } else throw new XanError("unsupported reshape command");
    const checkpoint = budget.checkpoint(); if (checkpoint) await checkpoint;
  }
  if (merged) yield* textRow(merged, writer, budget);
}
