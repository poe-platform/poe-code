import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};
const cases = [
  // IronCalc INTRATE.xlsx Sheet1!F2 independently caches this interval at 8%.
  ["INTRATE(46433,46522,2000000,2040000,0)", .08],
  ["INTRATE(46433,46522,2000000,2040000,4)", .08],
  ["INTRATE(46433,46522,2000000,2040000,2)", .02 * 360 / 89],
  ["INTRATE(46433,46522,2000000,2040000)", .08],
  ["INTRATE(DATE(2028,2,15),DATE(2028,5,15),2000000,2040000,0)", .08],
  ["INTRATE(DATE(2028,2,28),DATE(2028,5,28),2000000,2040000,0)", .08],
  ["INTRATE(DATE(2027,2,27),DATE(2027,5,27),2000000,2040000,0)", .08],
  ["INTRATE(DATE(2027,2,28),DATE(2027,5,30),2000000,2040000,0)", .08],
  ["INTRATE(DATE(2028,2,29),DATE(2028,5,30),2000000,2040000,0)", .08],
  ["INTRATE(DATE(2027,2,28),DATE(2027,5,30),2000000,2040000,4)", .02 * 360 / 92],
  ["INTRATE(DATE(2028,1,31),DATE(2028,2,29),2000000,2040000,0)", .02 * 360 / 28],
  ["INTRATE(DATE(2027,2,15),DATE(2027,2,28),2000000,2040000,0)", .02 * 360 / 13],
  ["INTRATE(DATE(2027,2,15),DATE(2028,5,15),2000000,2040000,0)", .02 * 360 / 450],
  ["ACCRINTM(46433,46522,0.08,2000000,0)", 40000],
  ["RECEIVED(46433,46522,2000000,0.08,0)", 2000000 / .98],
  ["PRICEDISC(46433,46522,0.08,100,0)", 98],
  ["DISC(46433,46522,98,100,0)", .08]
] as const;

it.each(cases)("counts February days for %s", (formula, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: expect.closeTo(expected, 12) });
});

it.each(["2006", "2008"] as const)("preserves INTRATE formulas, inputs and numeric XLSX caches (%s)", async version => {
  const sheet = utils.aoa_to_sheet([[46433], [46522], [2000000], [2040000]]);
  const formulas = [...cases, ["INTRATE(A1,A2,A3,A4,0)", .08] as const];
  formulas.forEach(([formula], row) => { sheet[`B${row + 1}`] = { t: "n", f: formula }; });
  sheet["!ref"] = `A1:B${formulas.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Checks");
  const input = new Uint8Array(write(source, { type: "buffer", bookType: "xlsx" }));
  const originalInput = input.slice();
  let book = await readXlsx(input, context);
  expect(book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
    .toEqual(formulas.map(() => ({ kind: "blank" })));

  for (let pass = 0; pass < 2; pass++) {
    const before = structuredClone(book);
    const output = await createXlsxWriter(version)(recalculateWorkbook(book, context, true), [], context);
    expect(book).toEqual(before);
    expect(input).toEqual(originalInput);
    const result = read(output).Sheets.Checks!;
    for (const address of ["A1", "A2", "A3", "A4"]) {
      expect(result[address]).toMatchObject({ t: sheet[address].t, v: sheet[address].v });
    }
    formulas.forEach(([formula, expected], row) => {
      expect(result[`B${row + 1}`]).toMatchObject({ f: formula, t: "n", v: expect.closeTo(expected, 12) });
    });
    book = await readXlsx(output, context);
    formulas.forEach(([, expected], row) => {
      expect(book.sheets[0]!.cells.find(cell => cell.column === 1 && cell.row === row)).toMatchObject({
        formulaDirty: false,
        cachedResult: { kind: "number", value: expect.closeTo(expected, 12) }
      });
    });
  }
});
