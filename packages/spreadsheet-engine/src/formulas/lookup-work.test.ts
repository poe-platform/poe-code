import { expect, it } from "vitest";
import type { Cell, CellValue } from "@poe-code/spreadsheet-ast";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it.each(["XMATCH(40,A1:A256,0,2)", "XLOOKUP(40,A1:A256,B1:B256,,0,2)", "MATCH(40,A1:A256,1)", "VLOOKUP(40,A1:B256,2,TRUE)"])("bounds repeated lookup traversal: %s", formula => {
  const cells: Cell[] = Array.from({ length: 256 }, (_, row) => ({ row, column: 0, value: { kind: "number", value: Math.floor(row / 3) } }));
  cells.push(...Array.from({ length: 256 }, (_, row): Cell => ({ row, column: 1, value: { kind: "number", value: row + 1 } })));
  cells.push({ row: 0, column: 2, value: { kind: "number", value: 999 }, formula: "=" + formula });
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells }] }, {
    signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { ...defaultSsconvertLimits, workbookWork: 20_000 }
  }, true);
  const value: CellValue = result.sheets[0]!.cells.at(-1)!.value;
  expect(value).toEqual({ kind: "number", value: formula.startsWith("X") ? 122 : 123 });
});

it.each([false, true])("evaluates every key once, keeping result cells lazy (horizontal: %s)", horizontal => {
  const values: CellValue[] = [
    { kind: "number", value: 1 }, { kind: "string", value: "2" },
    { kind: "number", value: 2 }, { kind: "error", value: "#DIV/0!" },
    { kind: "number", value: 2 }, { kind: "boolean", value: true },
    { kind: "number", value: 3 }
  ];
  const cells: Cell[] = values.flatMap((value, index) => [
    { row: horizontal ? 0 : index, column: horizontal ? index : 0, value, formula: `=OBSERVE(${index + 1})` },
    { row: horizontal ? 1 : index, column: horizontal ? index : 1, value: { kind: "number", value: 999 }, formula: `=OBSERVE(${index + 11})` }
  ]);
  cells.unshift({ row: 8, column: 8, value: { kind: "number", value: 999 }, formula: horizontal ? "=HLOOKUP(2,A1:G2,2)" : "=VLOOKUP(2,A1:B7,2)" });
  const observed: number[] = [];
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells }] }, {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    runtimeFunctions: { OBSERVE: { signature: "f", implementation(args) {
      const index = (args[0] as Extract<CellValue, { kind: "number" }>).value;
      observed.push(index);
      return index <= values.length ? values[index - 1]! : { kind: "number", value: index };
    } } }
  }, true, undefined, { target: { sheet: "s", row: 8, column: 8 } });
  expect(observed).toEqual([1, 2, 3, 4, 5, 6, 7, 15]);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: 15 });
});

it.each([
  ["=XMATCH(1,A1:A1000,0,2)", { cells: 10 }, "lookup limit"],
  ["=MATCH(1,A1:A1000,1)", { workbookWork: 100 }, "work limit"]
] as const)("retains resource bounds for %s", (formula, limits, message) => {
  expect(() => recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 1 } },
    { row: 0, column: 1, value: { kind: "number", value: 999 }, formula }
  ] }] }, {
    signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { ...defaultSsconvertLimits, ...limits }
  }, true)).toThrow(message);
});

it("stops materializing keys when a dependency cancels the calculation", () => {
  const controller = new AbortController(), reason = new Error("cancel lookup");
  const observed: number[] = [];
  const cells: Cell[] = Array.from({ length: 10 }, (_, row) => ({ row, column: 0,
    value: { kind: "number", value: 999 }, formula: `=OBSERVE(${row + 1})` }));
  cells.unshift({ row: 0, column: 1, value: { kind: "number", value: 999 }, formula: "=XMATCH(2,A1:A10,0,2)" });
  expect(() => recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells }] }, {
    signal: controller.signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    runtimeFunctions: { OBSERVE: { signature: "f", implementation(args) {
      const value = args[0] as Extract<CellValue, { kind: "number" }>;
      observed.push(value.value);
      if (value.value === 3) controller.abort(reason);
      return value;
    } } }
  }, true, undefined, { target: { sheet: "s", row: 0, column: 1 } })).toThrow(reason);
  expect(observed).toEqual([1, 2, 3]);
});
