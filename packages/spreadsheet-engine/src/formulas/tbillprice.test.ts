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

// Negative-price errors: IronCalc's Apache-2.0 FINANCIAL/TBILLs.xlsx,
// cbb40012a4e3a69a989058ce0e24e17438668522, Sheet1!N29/N31.
// Microsoft documents discount <= 0 as #NUM! for TBILLPRICE.
const cases = [
  ["TBILLPRICE(45332,45650,7)", "#NUM!"],
  ["TBILLPRICE(45332,45650,1.19)", "#NUM!"],
  ["TBILLPRICE(45000,45030,0)", "#NUM!"],
  ["TBILLPRICE(45000,45030,-0.05)", "#NUM!"],
  ["TBILLPRICE(45000,45030,12)", "#NUM!"],
  ["TBILLPRICE(45000,45030,12.000001)", "#NUM!"],
  ["TBILLPRICE(45000,45030,11.999999)", 0.00000833333332339592],
  ["TBILLPRICE(45000,45030,0.05)", 99.58333333333333],
  ["TBILLPRICE(45000,45030,1.19)", 90.08333333333333],
  ["TBILLPRICE(45000.9,45030.1,1.19)", 90.08333333333333],
  ["TBILLPRICE(45030,45000,0.05)", "#NUM!"],
  ["TBILLPRICE(45000,45367,0.05)", "#NUM!"],
  ["TBILLPRICE(45000,45030,1/0)", "#DIV/0!"],
  ['TBILLPRICE(45000,45030,"bad")', "#VALUE!"]
] as const;

it.each(cases)("validates the discount and resulting price for %s", (formula, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Bills", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual(typeof expected === "number"
    ? { kind: "number", value: expect.closeTo(expected, 12) }
    : { kind: "error", value: expected });
});

it("preserves TBILLPRICE formulas and inputs with correctly typed XLSX caches", async () => {
  const sheet = utils.aoa_to_sheet([[45332, 45650, 7], [45332, 45650, 1.19],
    [45000, 45030, 0], [45000, 45030, .05], [45000, 45030, 1.19], ["unchanged", true]]);
  cases.forEach(([formula], row) => { sheet[`D${row + 1}`] = { t: "n", f: formula }; });
  const references = ["#NUM!", "#NUM!", "#NUM!", 99.58333333333333, 90.08333333333333] as const;
  references.forEach((_, row) => {
    sheet[`E${row + 1}`] = { t: "n", f: `TBILLPRICE(A${row + 1},B${row + 1},C${row + 1})` };
  });
  sheet["!ref"] = `A1:E${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Bills");
  const input = write(source, { type: "buffer", bookType: "xlsx", ignoreEC: false });
  const book = await readXlsx(input, context);
  expect(book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
    .toEqual(Array.from({ length: cases.length + references.length }, () => ({ kind: "blank" })));
  const original = structuredClone(book);
  const output = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  expect(book).toEqual(original);
  const before = read(input).Sheets.Bills!;
  const after = read(output).Sheets.Bills!;
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!") || cell.f) continue;
    expect(after[address]).toMatchObject({ t: cell.t, v: cell.v });
  }
  for (const [column, values] of [["D", cases.map(([, value]) => value)], ["E", references]] as const) {
    values.forEach((expected, row) => {
      const address = `${column}${row + 1}`;
      expect(after[address]).toMatchObject(typeof expected === "number"
        ? { f: before[address]!.f, t: "n", v: expect.closeTo(expected, 12) }
        : { f: before[address]!.f, t: "e", v: expected === "#NUM!" ? 36 : expected === "#DIV/0!" ? 7 : 15, w: expected });
    });
  }
});
