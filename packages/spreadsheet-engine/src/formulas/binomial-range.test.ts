import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { CellValue, Workbook } from "@poe-code/spreadsheet-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/STATISTICAL/BINOM.xlsx, BINOM.DIST.RANGE!E19/E20/E27/E28.
it.each([
  ["10,0.3,5,3", "#NUM!"], ["10,0.3,2,-2", "#NUM!"],
  ["10,0.3,5,12", "#NUM!"], ["2,0.3,10,3", "#NUM!"],
  ["10,0.3,-1,3", "#NUM!"], ["10,0.3,11", "#NUM!"],
  ["10,0.3,-1", "#NUM!"], ["-1,0.3,0,0", "#NUM!"],
  ["10,-0.1,2,3", "#NUM!"], ["10,1.1,2,3", "#NUM!"],
  ["10.9,0.3,5.9,3.9", "#NUM!"], ["10.9,0.3,5,11.1", "#NUM!"],
  ["10,0.3,2,3", 0.5003023725], ["10,0.3,2", 0.2334744405],
  ["10.9,0.3,2.9,3.9", 0.5003023725], ["10,0.3,2.9,2.1", 0.2334744405],
  ["10,0.3,2.9", 0.2334744405], ["10.1,0.3,10,10.9", 0.0000059049],
  ["10,0.3,0,10", 1], ["0,0.3,0", 1],
  ["10,0,0,0", 1], ["10,1,10", 1],
  ["10,0.3,#N/A,3", "#N/A"], ["10,0.3,5,#DIV/0!", "#DIV/0!"],
  ['10,0.3,"invalid",3', "#VALUE!"]
] as const)("validates BINOM.DIST.RANGE(%s) after integer coercion", (args, expected) => {
  const formula = `=BINOM.DIST.RANGE(${args})`;
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Binomial", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells[0]).toMatchObject({ formula, value: typeof expected === "number"
    ? { kind: "number", value: expect.closeTo(expected, 12) } : { kind: "error", value: expected } });
});

it("recalculates XLSX range errors and probabilities while preserving formulas and input types", async () => {
  const inputs: CellValue[] = [
    { kind: "number", value: 10 }, { kind: "number", value: 0.3 },
    { kind: "number", value: 5 }, { kind: "number", value: 3 },
    { kind: "number", value: 12 }, { kind: "number", value: 2 },
    { kind: "number", value: -2 }, { kind: "string", value: "2" },
    { kind: "boolean", value: false }
  ];
  const cases = [
    ["BINOM.DIST.RANGE(A1,A2,A3,A4)", "#NUM!"],
    ["BINOM.DIST.RANGE(A1,A2,A3,A5)", "#NUM!"],
    ["BINOM.DIST.RANGE(A1,A2,A6,A7)", "#NUM!"],
    ["BINOM.DIST.RANGE(A1,A2,A6,A4)", 0.5003023725],
    ["BINOM.DIST.RANGE(A1,A2,A6)", 0.2334744405],
    ["BINOM.DIST.RANGE(A1,A2,A8,A4)", 0.5003023725],
    ["BINOM.DIST.RANGE(A1,A2,A9,A1)", 1],
    ["ERROR.TYPE(B1)", 6], ["B2+1", "#NUM!"], ["IFERROR(B3,99)", 99]
  ] as const;
  const source: Workbook = { sheets: [{ id: "s", name: "Binomial", cells: [
    ...inputs.map((value, row) => ({ row, column: 0, value })),
    ...cases.map(([formula], row) => ({ row, column: 1, formula: `=${formula}`, value: { kind: "number" as const, value: 123 }, cachedResult: { kind: "number" as const, value: 123 } }))
  ] }] };
  const imported = await readXlsx(await createXlsxWriter("2008")(source, [], context), context);
  const formulas = imported.sheets[0]!.cells.filter(cell => cell.column === 1);
  expect(formulas).toHaveLength(cases.length);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "number", value: 123 });
  const calculated = recalculateWorkbook(imported, context, true);
  const saved = await readXlsx(await createXlsxWriter("2008")(calculated, [], context), context);
  for (const result of [calculated, saved]) {
    for (const [row, [formula, expected]] of cases.entries()) {
      const value = typeof expected === "number"
        ? { kind: "number", value: expect.closeTo(expected, 12) } : { kind: "error", value: expected };
      expect(result.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 1), formula)
        .toMatchObject({ formula: formulas[row]!.formula, value, cachedResult: value, formulaDirty: false });
    }
    expect(result.sheets[0]!.cells.filter(cell => cell.column === 0).map(cell => cell.value)).toEqual(inputs);
  }
});
