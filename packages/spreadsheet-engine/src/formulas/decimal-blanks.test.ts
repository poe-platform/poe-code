import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Excel caches: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// ENGINEERING/NUMBER_SYSTEMS.xlsx, Decimal!C19:G19 (blank A19, remapped to A7 here).
it.each(["DEC2BIN", "DEC2HEX", "DEC2OCT"])("converts blank operands to text zero in %s", name => {
  const cases = [
    [`${name}(A7)`, "string", "0"],
    [`${name}(B7)`, "string", "0"],
    [`${name}(A7,7)`, "string", "0000000"],
    [`${name}(B7,7)`, "string", "0000000"],
    [`${name}(0)`, "string", "0"],
    [`${name}(A7,0)`, "error", "#NUM!"],
    [`${name}(A7,11)`, "error", "#NUM!"],
    [`${name}(TRUE)`, "error", "#VALUE!"],
    [`${name}(FALSE)`, "error", "#VALUE!"],
    [`${name}(A7,TRUE)`, "error", "#VALUE!"],
    [`${name}("")`, "error", "#VALUE!"],
    [`${name}("invalid")`, "error", "#VALUE!"],
    [`${name}(NA())`, "error", "#N/A"],
    [`${name}(A7,NA())`, "error", "#N/A"]
  ] as const;
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 6, column: 1, value: { kind: "blank" } },
    ...cases.map(([formula], row) => ({ row, column: 2, formula: `=${formula}`, value: { kind: "blank" as const } }))
  ] }] }, context, true);
  for (const [row, [formula, kind, value]] of cases.entries()) {
    expect(book.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 2), formula)
      .toMatchObject({ formula: `=${formula}`, value: { kind, value } });
  }
});

it.each([
  ["DEC2BIN(511)", "string", "111111111"],
  ["DEC2BIN(-512)", "string", "1000000000"],
  ["DEC2BIN(512)", "error", "#NUM!"],
  ["DEC2BIN(-513)", "error", "#NUM!"],
  ["DEC2HEX(255)", "string", "FF"],
  ["DEC2HEX(2^39-1)", "string", "7FFFFFFFFF"],
  ["DEC2HEX(-2^39)", "string", "8000000000"],
  ["DEC2HEX(2^39)", "error", "#NUM!"],
  ["DEC2HEX(-2^39-1)", "error", "#NUM!"],
  ["DEC2OCT(8)", "string", "10"],
  ["DEC2OCT(2^29-1)", "string", "3777777777"],
  ["DEC2OCT(-2^29)", "string", "4000000000"],
  ["DEC2OCT(2^29)", "error", "#NUM!"],
  ["DEC2OCT(-2^29-1)", "error", "#NUM!"],
  ['BIN2DEC(" 1")', "error", "#NUM!"],
  ['BIN2DEC("2")', "error", "#NUM!"],
  ['OCT2DEC("8")', "error", "#NUM!"],
  ['HEX2DEC("G")', "error", "#NUM!"]
] as const)("preserves radix and numeric bounds in %s", (formula, kind, value) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind, value });
});
