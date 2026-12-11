import { expect, it } from "vitest";
import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { CellValue } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};
const distributions = ["NEGBINOM.DIST(7,8,0.7", "CHISQ.DIST(2,3", "F.DIST(2,3,4", "T.DIST(2,3", "LOGNORM.DIST(2,0,1"];
function calculate(formula: string, input: CellValue = { kind: "blank" }) {
  const parsed = parseExpression(formula, { grammar: excelGrammar, position: { sheet: "s", row: 0, column: 1 } });
  if (!parsed.ok) throw new Error("Invalid test formula");
  return recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, value: input },
    { row: 0, column: 1, formula: serializeExpression(parsed.document, gnumericGrammar, false), value: { kind: "blank" } }
  ] }] }, context, true).sheets[0]!.cells[1]!.value;
}

it.each(distributions)("validates the cumulative argument of %s", distribution => {
  for (const flag of ['"abc"', '""', '"1"', 'A1']) {
    expect(calculate(`=_xlfn.${distribution},${flag})`, { kind: "string", value: "abc" })).toEqual({ kind: "error", value: "#VALUE!" });
  }
  expect(calculate(`=_xlfn.${distribution},1/0)`)).toEqual({ kind: "error", value: "#DIV/0!" });
  for (const flag of [false, true]) {
    const expected = calculate(`=_xlfn.${distribution},${flag})`);
    expect(expected.kind).toBe("number");
    for (const value of [flag, flag ? 2 : 0, flag ? -1 : 0, String(flag)]) {
      const input: CellValue = typeof value === "boolean" ? { kind: "boolean", value }
        : typeof value === "number" ? { kind: "number", value } : { kind: "string", value };
      expect(calculate(`=_xlfn.${distribution},A1)`, input)).toEqual(expected);
    }
  }
});

it("preserves ordinary IF text coercion", () => {
  expect(calculate('=IF(A1,1,2)', { kind: "string", value: "abc" })).toEqual({ kind: "number", value: 2 });
});

// Independent Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/STATISTICAL/BINOM.xlsx, NEGBINOM.DIST!E63/E64.
it("recalculates XLSX cumulative flags while preserving live formulas and input types", async () => {
  const sheet = utils.aoa_to_sheet([["abc"], [true], [false], [2], [0]]);
  const flags = ['"abc"', 'A1', 'TRUE', 'FALSE', 'A2', 'A3', 'A4', 'A5'];
  flags.forEach((flag, row) => { sheet[`B${row + 1}`] = { t: "n", f: `_xlfn.NEGBINOM.DIST(7,8,0.7,${flag})` }; });
  sheet['!ref'] = 'A1:B8';
  const workbook = utils.book_new();
  utils.book_append_sheet(workbook, sheet, "Checks");
  const input = await readXlsx(write(workbook, { type: "buffer", bookType: "xlsx" }), context);
  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(input, context, true), [], context);
  const after = read(bytes).Sheets.Checks!;
  for (let row = 1; row <= 5; row++) expect(after[`A${row}`]).toMatchObject({ t: sheet[`A${row}`]!.t, v: sheet[`A${row}`]!.v });
  const saved = await readXlsx(bytes, context);
  const changed = { ...saved, sheets: saved.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
    cell.row === 0 && cell.column === 0 ? { ...cell, value: { kind: "boolean" as const, value: true } } : cell) })) };
  const recalculated = recalculateWorkbook(changed, context, true);
  expect(recalculated.sheets[0]!.cells.find(cell => cell.row === 1 && cell.column === 1)!.value)
    .toEqual({ kind: "number", value: expect.closeTo(0.949987459946224, 12) });
  const cdf = 0.949987459946224;
  const pdf = 0.04326935110898375;
  const expected = [undefined, undefined, cdf, pdf, cdf, pdf, cdf, pdf];
  flags.forEach((_, row) => {
    const cell = after[`B${row + 1}`]!;
    expect(cell.f).toBeTruthy();
    expect(cell).toMatchObject(expected[row] === undefined ? { t: "e", v: 15 } : { t: "n", v: expect.closeTo(expected[row]!, 12) });
  });
});
