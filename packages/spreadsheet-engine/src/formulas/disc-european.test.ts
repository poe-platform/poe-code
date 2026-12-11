import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};
// European 30/360 clips each day 31 to 30. The first case is IronCalc
// cbb40012a4e3a69a989058ce0e24e17438668522 FINANCIAL/DISC.xlsx, Sheet1!F19.
const cases = [
  ["DISC(46173,48731,12.5,123,4)", (1 - 12.5 / 123) * 360 / 2521],
  ["DISC(DATE(2026,5,31),DATE(2026,6,30),90,100,4)", 1.2],
  ["DISC(DATE(2026,5,30),DATE(2026,6,30),90,100,4)", 1.2],
  ["DISC(DATE(2026,4,30),DATE(2026,5,31),90,100,4)", 1.2],
  ["DISC(DATE(2026,5,31),DATE(2026,7,31),90,100,4)", .6],
  ["DISC(DATE(2026,5,15),DATE(2026,6,15),90,100,4)", 1.2],
  ["DISC(DATE(2026,5,31),DATE(2026,6,30),90,100,0)", 36 / 29],
  ["DISC(DATE(2026,5,31),DATE(2026,6,30),90,100,2)", 1.2],
  ["ACCRINTM(DATE(2024,1,31),DATE(2024,2,29),0.1,1000,4)", 100 * 28 / 360]
] as const;

it.each(cases)("calculates %s with its maintained day-count convention", (formula, expected) => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: expect.closeTo(expected, 13) });
});

it("recalculates uncached DISC XLSX formulas and preserves formulas, numeric types and inputs", async () => {
  const source = utils.book_new();
  const sheet = utils.aoa_to_sheet([[46173, 48731, 12.5, 123, 4]]);
  const formulas = [...cases.map(([formula]) => formula.startsWith("ACCRINTM(") ? "_xlfngnumeric." + formula : formula), "DISC(A1,B1,C1,D1,E1)"];
  formulas.forEach((f, row) => { sheet[`F${row + 1}`] = { t: "n", f }; });
  sheet["!ref"] = `A1:F${formulas.length}`;
  utils.book_append_sheet(source, sheet, "Checks");
  const book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  expect(book.sheets[0]!.cells.filter(cell => cell.formula).every(cell => cell.value.kind === "blank")).toBe(true);
  const calculated = recalculateWorkbook(book, context, true);
  const saved = read(await createXlsxWriter("2008")(calculated, [], context), { xlfn: true }).Sheets.Checks!;
  for (const [row, formula] of formulas.entries()) {
    expect(saved[`F${row + 1}`]).toMatchObject({
      f: formula, t: "n", v: expect.closeTo(cases[row]?.[1] ?? cases[0][1], 13)
    });
  }
  for (const address of ["A1", "B1", "C1", "D1", "E1"]) {
    expect(saved[address]).toMatchObject({ t: sheet[address]!.t, v: sheet[address]!.v });
  }
});
