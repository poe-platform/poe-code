import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};
// First expectation is also cached in IronCalc's Apache-2.0 Excel reference, Sheet1!B13:
// https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/FINANCIAL/ACCRINTM.xlsx
const cases = [
  ["ACCRINTM(DATE(2023,1,15),DATE(2023,3,31),0.1,1000,4)", 20.833333333333336],
  ["ACCRINTM(DATE(2023,1,15),DATE(2023,3,30),0.1,1000,4)", 100 * 75 / 360],
  ["ACCRINTM(DATE(2023,1,15),DATE(2023,3,31),0.1,1000,0)", 100 * 76 / 360],
  ["ACCRINTM(DATE(2023,1,15),DATE(2023,3,31),0.1)", 100 * 76 / 360],
  ["ACCRINTM(DATE(2023,1,15),DATE(2023,3,31),0.1,1000,1)", 100 * 75 / 365],
  ["ACCRINTM(DATE(2023,1,15),DATE(2023,3,31),0.1,1000,2)", 100 * 75 / 360],
  ["ACCRINTM(DATE(2023,1,15),DATE(2023,3,31),0.1,1000,3)", 100 * 75 / 365],
  ["ACCRINTM(DATE(2024,1,31),DATE(2024,2,29),0.1,1000,4)", 100 * 29 / 360],
  ["ACCRINTM(DATE(2023,1,31),DATE(2023,3,31),0.1,1000,4)", 100 * 60 / 360],
  ["_xlfngnumeric.ACCRINTM(DATE(2024,1,31),DATE(2024,2,29),0.1,1000,4)", 100 * 28 / 360]
] as const;

it.each(cases)("calculates imported Excel %s", (source, expected) => {
  const position = { sheet: "s", row: 0, column: 0 };
  const parsed = parseExpression(`=${source}`, { grammar: excelGrammar, position });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  const formula = serializeExpression(parsed.document, gnumericGrammar, false, true);
  const calculated = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { ...position, formula, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(calculated.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: expect.closeTo(expected, 12) });
});

it.each(["2006", "2008"] as const)("round trips uncached ACCRINTM formulas and numeric caches in XLSX %s", async version => {
  const source = utils.book_new();
  const sheet = utils.aoa_to_sheet([[44941, 45016, 0.1, 1000, 4]]);
  const formulas = [...cases, ["ACCRINTM(A1,B1,C1,D1,E1)", cases[0][1]], ["F1-F3", -100 / 360]] as const;
  formulas.forEach(([f], row) => { sheet[`F${row + 1}`] = { t: "n", f }; });
  sheet["!ref"] = `A1:F${formulas.length}`;
  utils.book_append_sheet(source, sheet, "Checks");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  const imported = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(imported).toHaveLength(formulas.length);
  for (const cell of imported) expect(cell.value).toEqual({ kind: "blank" });
  for (let pass = 0; pass < 2; pass++) {
    const original = structuredClone(book);
    const bytes = await createXlsxWriter(version)(recalculateWorkbook(book, context, true), [], context);
    expect(book).toEqual(original);
    const saved = read(bytes, { xlfn: true }).Sheets.Checks!;
    for (const [row, [f, expected]] of formulas.entries()) {
      expect(saved[`F${row + 1}`]).toMatchObject({ f, t: "n", v: expect.closeTo(expected, 12) });
    }
    for (const address of ["A1", "B1", "C1", "D1", "E1"]) {
      expect(saved[address]).toMatchObject({ t: sheet[address]!.t, v: sheet[address]!.v });
    }
    book = await readXlsx(bytes, context);
    for (const cell of book.sheets[0]!.cells.filter(cell => cell.formula)) {
      expect(cell.cachedResult).toEqual(cell.value);
      expect(cell.formulaDirty).toBe(false);
    }
  }
});
