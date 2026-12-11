import { expect, it } from "vitest";
import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it.each([
  ["NPER(1,3,100,12,0)", "#NUM!"],
  ["NPER(-0.9,3,120,12,1)", "#NUM!"],
  ["NPER(1,3,100,3,0)", "#NUM!"],
  ["NPER(1,-100,100,12,0)", "#NUM!"],
  ["NPER(-1,3,100)", "#NUM!"],
  ["NPER(0,-10,100)", 10],
  ["NPER(0,0,100)", "#DIV/0!"],
  ["NPER(1,3,100)", -5.1015380264620624],
  ["NPER(1,0,-100,200)", 1],
  ['NPER("bad",3,100)', "#VALUE!"],
  ['NPER(1,"bad",100)', "#VALUE!"],
  ['NPER(1,3,"bad")', "#VALUE!"],
  ['NPER(1,3,100,"bad")', "#VALUE!"],
  ['NPER(1,3,100,12,"bad")', "#VALUE!"],
  ["NPER(#N/A,3,100)", "#N/A"],
  ["ERROR.TYPE(NPER(1,3,100,12,0))", 6],
  ["ERROR.TYPE(NPER(-0.9,3,120,12,1))", 6],
  ['ERROR.TYPE(NPER("bad",3,100))', 3]
])("evaluates %s", (formula, expected) => {
  const calculated = recalculateWorkbook({ sheets: [{ id: "s", name: "Finance", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(calculated.sheets[0]!.cells[0]!.value).toEqual(typeof expected === "number"
    ? { kind: "number", value: expect.closeTo(expected, 12) }
    : { kind: "error", value: expected });
});

it("recalculates NPER domains and dependent error types in XLSX without changing inputs or formulas", async () => {
  // Excel reference: IronCalc cbb40012, calc_tests/FINANCIAL/NPER.xlsx, Sheet1!F4/F10/G10.
  const cases = [
    [1, 3, 100, 12, 0, "#NUM!", 6],
    [-0.9, 3, 120, 12, 1, "#NUM!", 6],
    [1, 3, 100, 3, 0, "#NUM!", 6],
    [0, -10, 100, 0, 0, 10, 0],
    [1, 3, 100, 0, 0, -5.1015380264620624, 0],
    ["bad", 3, 100, 0, 0, "#VALUE!", 3]
  ] as const;
  const sheet = utils.aoa_to_sheet(cases.map(row => row.slice(0, 5)));
  cases.forEach((_, index) => {
    const row = index + 1;
    sheet[`F${row}`] = { t: "n", f: `NPER(A${row},B${row},C${row},D${row},E${row})` };
    sheet[`G${row}`] = { t: "n", f: `IFERROR(ERROR.TYPE(F${row}),0)` };
  });
  sheet["!ref"] = `A1:G${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Finance");
  const book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  const original = structuredClone(book);
  expect(book.sheets[0]!.cells.filter(cell => cell.formula)).toHaveLength(cases.length * 2);
  const calculated = recalculateWorkbook(book, context, true);
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  expect(book).toEqual(original);
  const saved = read(bytes).Sheets.Finance!;
  cases.forEach((entry, index) => {
    const row = index + 1, expected = entry[5];
    for (const column of ["A", "B", "C", "D", "E"]) {
      const input = sheet[`${column}${row}`]!;
      expect(saved[`${column}${row}`]).toMatchObject({ t: input.t, v: input.v });
    }
    expect(saved[`F${row}`]).toMatchObject({
      t: typeof expected === "number" ? "n" : "e",
      v: typeof expected === "number" ? expect.closeTo(expected, 12) : expected === "#NUM!" ? 36 : 15,
      f: sheet[`F${row}`]!.f
    });
    expect(saved[`G${row}`]).toMatchObject({ t: "n", v: entry[6], f: sheet[`G${row}`]!.f });
  });
  const reloaded = await readXlsx(bytes, context);
  for (const cell of calculated.sheets[0]!.cells) {
    const restored = reloaded.sheets[0]!.cells.find(other => other.row === cell.row && other.column === cell.column)!;
    expect(restored.value).toEqual(cell.value);
    expect(restored.formula).toBe(cell.formula);
  }
  expect(recalculateWorkbook(reloaded, context, true).sheets[0]!.cells.map(cell => cell.value))
    .toEqual(reloaded.sheets[0]!.cells.map(cell => cell.value));
});
