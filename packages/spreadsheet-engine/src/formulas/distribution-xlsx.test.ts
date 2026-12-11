import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { Workbook } from "@poe-code/spreadsheet-ast";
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
const formulas = [
  "_xlfn.LOGNORM.DIST(A2,0,1,TRUE)",
  "_xlfn.LOGNORM.DIST(A2,0,1,FALSE)",
  "_xlfn.LOGNORM.DIST(A2,0,1,A1)",
  "_xlfn.NEGBINOM.DIST(A3,10,0.5,TRUE)",
  "_xlfn.NEGBINOM.DIST(A3,10,0.5,FALSE)",
  "_xlfn.NEGBINOM.DIST(A3,10,0.5,A1)",
  "SUM(B1:B6)"
];

it.each(formulas)("preserves the Excel function and cumulative argument: %s", formula => {
  const position = { sheet: "s", row: 0, column: 1 };
  const parsed = parseExpression(formula, { grammar: excelGrammar, position });
  if (!parsed.ok) throw new Error("Invalid test formula");
  const native = serializeExpression(parsed.document, gnumericGrammar, false);
  const reloaded = parseExpression(native, { grammar: gnumericGrammar, position });
  if (!reloaded.ok) throw new Error("Invalid saved formula");
  expect(serializeExpression(reloaded.document, excelGrammar, false)).toBe(`=${formula}`);
});

it.each(["2006", "2008"] as const)("saves live Excel distribution formulas and recalculates changed inputs (%s)", async version => {
  const sheet = utils.aoa_to_sheet([[true], [1], [2]]);
  formulas.forEach((formula, row) => { sheet[`B${row + 1}`] = { t: "n", f: formula }; });
  sheet["!ref"] = "A1:B7";
  const source = utils.book_new();
  utils.book_append_sheet(source, sheet, "Checks");
  const input = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  const before = structuredClone(input);
  expect(input.sheets[0]!.cells.filter(cell => cell.formula).every(cell => cell.value.kind === "blank")).toBe(true);
  async function save(book: Workbook, values: readonly number[]) {
    const bytes = await createXlsxWriter(version)(recalculateWorkbook(book, context, true), [], context);
    const output = read(bytes, { xlfn: true }).Sheets.Checks!;
    formulas.forEach((formula, row) => {
      expect(output[`B${row + 1}`]).toMatchObject({ f: formula, t: "n", v: expect.closeTo(values[row]!, 12) });
    });
    return readXlsx(bytes, context);
  }
  const initial = [.5, .3989422804014327, .5, .019287109375, .013427734375, .019287109375];
  const saved = await save(input, [...initial, initial.reduce((a, b) => a + b, 0)]);
  expect(input).toEqual(before);
  // Change both distribution inputs and the referenced flag after reload. Forced
  // recalculation must replace every old cache, including the dependent total.
  const changed: Workbook = { ...saved, sheets: saved.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
    cell.column !== 0 ? cell : { ...cell, value: cell.row === 0
      ? { kind: "boolean", value: false } : { kind: "number", value: cell.row === 1 ? Math.E : 3 } }) })) };
  const updated = [.8413447460685429, .08901605491595148, .08901605491595148, .046142578125, .02685546875, .02685546875];
  await save(changed, [...updated, updated.reduce((a, b) => a + b, 0)]);
});
