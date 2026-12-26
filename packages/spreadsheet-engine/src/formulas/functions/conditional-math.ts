import type { CellValue } from "@poe-code/spreadsheet-ast";
import { blank, error, numericResult, sum } from "../values.js";
import { criterion } from "./database.js";
import { functionDescriptors } from "../function-descriptors.js";
import { evaluateFunctionArguments } from "./arguments.js";
import type { FunctionImplementation, Matrix, Reference, ResumableFunctionHost, SpecialForm, Value } from "./types.js";

function* aggregate(name: string, values: Value, ranges: readonly Value[], conditions: readonly CellValue[], host: ResumableFunctionHost): Generator<() => Value, Value, Value> {
  if (name === "COUNTIF" && values.kind === "range") {
    let missing = values.sheets.length * (values.lastRow - values.firstRow + 1) * (values.lastColumn - values.firstColumn + 1), count = 0;
    for (const { sheet, row, column } of host.storedRangePositions(values)) {
      const cell = (yield () => host.read(sheet, row, column)) as CellValue;
      host.tick(); missing--;
      if (criterion(cell, conditions[0]!, host, true)) count++;
    }
    // Missing coordinates remain part of the logical range, including blank matches.
    if (missing && criterion(blank, conditions[0]!, host, true)) count += missing;
    return numericResult(count);
  }
  const numbers: number[] = []; let count = 0;
  let failure: CellValue | undefined;
  const collect = (cell: CellValue) => {
    if (name.startsWith("COUNT")) count++;
    else if (cell.kind === "error") failure = cell;
    else if (cell.kind === "number") numbers.push(cell.value);
  };
  if (values.kind === "range" && ranges.every(value => value.kind === "range")) {
    const height = values.sheets.length * (values.lastRow - values.firstRow + 1), width = values.lastColumn - values.firstColumn + 1;
    if (ranges.some(range => range.sheets.length * (range.lastRow - range.firstRow + 1) !== height || range.lastColumn - range.firstColumn + 1 !== width)) return error("#VALUE!");
    // Preserve eager range evaluation and row-major order without allocating missing cells.
    function* indexedValues(range: Reference): Generator<() => Value, Map<number, CellValue>, Value> {
      const cells = new Map<number, CellValue>();
      for (const { sheet, row, column, offset } of host.storedRangePositions(range)) {
        cells.set(offset, (yield () => host.read(sheet, row, column)) as CellValue);
      }
      return cells;
    }
    const actual = yield* indexedValues(values), criteria: Map<number, CellValue>[] = [];
    for (const range of ranges) criteria.push(yield* indexedValues(range));
    const matches = (offset: number) => criteria.every((range, i) => criterion(range.get(offset) ?? blank, conditions[i]!, host, true));
    if (name.startsWith("COUNT")) {
      const offsets = new Set<number>();
      for (const range of criteria) for (const offset of range.keys()) { host.tick(); offsets.add(offset); }
      for (const offset of offsets) { host.tick(); if (matches(offset)) count++; }
      const missing = height * width - offsets.size;
      if (missing && conditions.every(condition => criterion(blank, condition, host, true))) count += missing;
    } else {
      for (const [offset, cell] of actual) {
        host.tick();
        if (matches(offset)) collect(cell);
        if (failure) return failure;
      }
    }
  } else {
    const actual = (yield () => host.matrix(values)) as Matrix, matrices: Matrix[] = [];
    for (const range of ranges) matrices.push((yield () => host.matrix(range)) as Matrix);
    const height = actual.rows.length, width = actual.rows[0]?.length ?? 0;
    if (matrices.some(matrix => matrix.rows.length !== height || matrix.rows.some(row => row.length !== width))) return error("#VALUE!");
    for (let row = 0; row < height; row++) for (let column = 0; column < width; column++) {
      host.tick();
      if (!matrices.every((matrix: Matrix, i) => criterion(matrix.rows[row]![column]!, conditions[i]!, host, true))) continue;
      collect(actual.rows[row]![column]!);
      if (failure) return failure;
    }
  }
  if (name.startsWith("COUNT")) return numericResult(count);
  if (name.startsWith("AVERAGE")) return numbers.length ? numericResult(sum(numbers, host.tick) / numbers.length) : error("#DIV/0!");
  if (name.startsWith("MIN") || name.startsWith("MAX")) {
    if (!numbers.length) return numericResult(0);
    let result = numbers[0]!; for (const value of numbers) { host.tick(); result = name.startsWith("MIN") ? Math.min(result, value) : Math.max(result, value); } return numericResult(result);
  }
  return numericResult(sum(numbers, host.tick));
}
const conditionalMathFunctions: Readonly<Record<string, (args: Parameters<FunctionImplementation>[0], host: ResumableFunctionHost) => Value>> = Object.fromEntries(["COUNTIF", "SUMIF", "AVERAGEIF"].map(name => [name, (args: Parameters<FunctionImplementation>[0], host: ResumableFunctionHost) =>
  host.resume(aggregate(name, args[2] ?? args[0]!, [args[0]!], [host.scalar(args[1]!)], host))]));
const conditionalMathSpecialForms: Readonly<Record<string, (nodes: Parameters<SpecialForm>[0], host: ResumableFunctionHost) => Value>> = Object.fromEntries(["COUNTIFS", "SUMIFS", "AVERAGEIFS", "MINIFS", "MAXIFS"].map(name => [name, (nodes: Parameters<SpecialForm>[0], host: ResumableFunctionHost) => {
  const start = name === "COUNTIFS" ? 0 : 1;
  if (nodes.length < start || (nodes.length - start) % 2) return error("#VALUE!");
  let actual = start ? host.evaluate(nodes[0]!, true) : undefined;
  if (actual?.kind === "error") return actual;
  if (actual && actual.kind !== "range") return error("#VALUE!");
  const ranges: Value[] = [], conditions: CellValue[] = [];
  for (let i = start; i < nodes.length; i += 2) {
    const range = host.evaluate(nodes[i]!, true); if (range.kind === "error") return range;
    actual ??= range; ranges.push(range);
    const condition = host.scalar(host.evaluate(nodes[i + 1]!)); if (condition.kind === "error") return condition;
    conditions.push(condition.kind === "blank" ? { kind: "number", value: 0 } : condition);
  }
  return actual ? host.resume(aggregate(name, actual, ranges, conditions, host)) : error("#VALUE!");
}]));

export function callConditionalMath(name: string, nodes: Parameters<SpecialForm>[0], host: ResumableFunctionHost): Value | undefined {
  const special = conditionalMathSpecialForms[name];
  if (special) return special(nodes, host);
  const implementation = conditionalMathFunctions[name];
  return implementation ? evaluateFunctionArguments(functionDescriptors[name]!.signature!, nodes, host, args => implementation(args, host)) : undefined;
}
