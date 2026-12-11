import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

// Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/MATH_AND_TRIGONOMETRY/SERIESSUM.xlsx, Sheet1!C1/H7.
it("roundtrips SERIESSUM domain errors and controls with live formulas and unchanged inputs", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const cases = [
    ["SERIESSUM(0,0,2,{1,2,3})", "e", 36],
    ["SERIESSUM(0,0,1,{1,1,0.5})", "e", 36],
    ["SERIESSUM(0,0,2,A1:A3)", "e", 36],
    ["SERIESSUM(0,0,1,B1:B3)", "e", 36],
    ["SERIESSUM(0,1,2,A1:A3)", "n", 0],
    ["SERIESSUM(2,0,1,A1:A3)", "n", 17],
    ["SERIESSUM(2,0,1,B1:B3)", "n", 5],
    ["SERIESSUM(2,0,1,A4)", "e", 15],
    ["SERIESSUM(2,0,1,B4)", "e", 15]
  ] as const;
  const sheet = utils.aoa_to_sheet([[1, 1], [2, 1], [3, 0.5], [true, "2"]]);
  for (const [row, [formula]] of cases.entries()) sheet[`C${row + 1}`] = { t: "n", f: formula };
  sheet["!ref"] = `A1:C${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Checks");
  const input = new Uint8Array(write(source, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
  let book = await readXlsx(input, context);
  expect(book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
    .toEqual(cases.map(() => ({ kind: "blank" })));
  for (let pass = 0; pass < 2; pass++) {
    const original = structuredClone(book);
    const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    expect(book).toEqual(original);
    const saved = read(bytes).Sheets.Checks!;
    for (const [row, [f, t, v]] of cases.entries()) expect(saved[`C${row + 1}`]).toMatchObject({ f, t, v });
    for (const address of ["A1", "A2", "A3", "A4", "B1", "B2", "B3", "B4"]) {
      const { t, v } = sheet[address]!;
      expect(saved[address]).toMatchObject({ t, v });
    }
    book = await readXlsx(bytes, context);
  }
});
