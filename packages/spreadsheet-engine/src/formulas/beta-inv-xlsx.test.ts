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
  own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Zero-probability oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/STATISTICAL/BETADIST_BETAINV.xlsx, Sheet1!H7/H68.
// Probability one retains the existing contract; the reference caches conflict
// with Microsoft's documented upper boundary and are not an oracle for it.
const cases = [
  ["_xlfn.BETA.INV(0,1,2)", "#NUM!"],
  ["_xlfn.BETA.INV(0,1,2,1,10)", "#NUM!"],
  ["_xlfn.BETA.INV(0,2,2.5,0.234,1.2)", "#NUM!"],
  ["_xlfn.BETA.INV(A1,1,2)", "#NUM!"],
  ["_xlfn.BETA.INV(-0.1,1,2)", "#NUM!"],
  ["_xlfn.BETA.INV(1.1,1,2)", "#NUM!"],
  ["_xlfn.BETA.INV(0.5,2,2)", 0.5],
  ["_xlfn.BETA.INV(0.5,1,2)", 1 - Math.sqrt(0.5)],
  ["_xlfn.BETA.INV(0.5,1,2,1,10)", 1 + 9 * (1 - Math.sqrt(0.5))],
  ["_xlfn.BETA.INV(1,1,2)", 1],
  ["_xlfn.BETA.INV(1,1,2,1,10)", 10],
  ["IFERROR(_xlfn.BETA.INV(A1,1,2),99)", 99]
] as const;

it.each(cases)("evaluates the Excel beta inverse boundary: %s", (source, expected) => {
  const parsed = parseExpression(source, { grammar: excelGrammar, position: { sheet: "s", row: 0, column: 1 } });
  if (!parsed.ok) throw new Error("Invalid test formula");
  const formula = serializeExpression(parsed.document, gnumericGrammar, false);
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 0 } },
    { row: 0, column: 1, formula, formulaDirty: true, value: { kind: "blank" } }
  ] }] }, context);
  expect(book.sheets[0]!.cells.find(cell => cell.column === 1)!.value).toEqual(
    typeof expected === "number"
      ? { kind: "number", value: expect.closeTo(expected, 12) }
      : { kind: "error", value: expected }
  );
});

it.each(["2006", "2008"] as const)("saves beta inverse errors and live formulas without changing inputs (%s)", async version => {
  const sheet = utils.aoa_to_sheet([[0], ["unchanged"], [true]]);
  cases.forEach(([formula], row) => { sheet[`B${row + 1}`] = { t: "n", f: formula }; });
  sheet["!ref"] = `A1:B${cases.length}`;
  const source = utils.book_new();
  utils.book_append_sheet(source, sheet, "Checks");
  const book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  const before = structuredClone(book);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(cases.length);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });

  const bytes = await createXlsxWriter(version)(recalculateWorkbook(book, context, true), [], context);
  const output = read(bytes, { xlfn: true }).Sheets.Checks!;
  cases.forEach(([formula, expected], row) => {
    expect(output[`B${row + 1}`]).toMatchObject({ f: formula, ...(
      typeof expected === "number"
        ? { t: "n", v: expect.closeTo(expected, 12) }
        : { t: "e", v: 36 } // #NUM!
    ) });
  });
  expect(book).toEqual(before);
  const saved = (await readXlsx(bytes, context)).sheets[0]!;
  for (const cell of book.sheets[0]!.cells.filter(cell => !cell.formula)) {
    expect(saved.cells.find(other => other.row === cell.row && other.column === cell.column)?.value).toEqual(cell.value);
  }
});
