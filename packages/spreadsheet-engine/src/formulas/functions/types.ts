import type { CapabilityContext, Diagnostic } from "../../contracts.js";
import type { Cell, CellValue, Sheet, Workbook } from "@poe-code/spreadsheet-ast";
import type { FormulaNode, ParsePosition } from "../ast.js";

export interface Reference {
  readonly kind: "range";
  readonly sheets: readonly Sheet[];
  readonly firstRow: number;
  readonly lastRow: number;
  readonly firstColumn: number;
  readonly lastColumn: number;
}
export interface Matrix { readonly kind: "matrix"; readonly rows: readonly (readonly CellValue[])[] }
export interface SetValue { readonly kind: "set"; readonly values: readonly Value[] }
export type Value = CellValue | Reference | Matrix | SetValue;
export interface FunctionHost {
  readonly book: Workbook;
  readonly dialect?: "calc";
  readonly context: CapabilityContext;
  readonly position: ParsePosition;
  readonly array: boolean;
  evaluate(node: FormulaNode, wantReference?: boolean, permitNonScalar?: boolean, aggregate?: boolean): Value;
  scalar(value: Value): CellValue;
  matrix(value: Value): Matrix;
  /** Positions are row-major offsets in the full logical range, with sheets stacked vertically. */
  storedRangeValues(value: Reference, onPosition?: (offset: number) => void): Iterable<CellValue>;
  cell(sheet: Sheet, row: number, column: number): Cell | undefined;
  fetchCell(sheet: Sheet, row: number, column: number): Cell;
  /** A row offset evaluates a copied formula without changing the source cell's cache. */
  read(sheet: Sheet, row: number, column: number, rowOffset?: number): CellValue;
  indirect(text: string, a1: boolean): Value;
  tick(): void;
  diagnostic?(diagnostic: Diagnostic): void;
}
export interface ResumableFunctionHost extends FunctionHost {
  resume(steps: Generator<() => Value, Value, Value>): Value;
  storedRangePositions(value: Reference): Iterable<{ sheet: Sheet; row: number; column: number; offset: number }>;
}
export type FunctionImplementation = (args: readonly (Value | undefined)[], host: FunctionHost) => Value;
export type SpecialForm = (args: readonly FormulaNode[], host: FunctionHost) => Value;
