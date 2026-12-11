import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

// Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/STATISTICAL/CONFIDENCE.xlsx, CONFIDENCE.NORM CONFIDENCE.T!D4/D19/D23/D24.
it("recalculates confidence errors and numbers while preserving live XLSX formulas and input types", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const sizes = [0, 0.999999, -1, 1, 100, 100.9, "100", true];
  const sheet = utils.aoa_to_sheet(sizes.map(size => [size]));
  for (let row = 1; row <= sizes.length; row++) {
    sheet[`B${row}`] = { t: "n", v: 99, f: `_xlfn.CONFIDENCE.NORM(0.05,1,A${row})` };
  }
  sheet.C1 = { t: "n", v: 99, f: "_xlfn.CONFIDENCE.T(0.05,1,0)" };
  sheet.C2 = { t: "n", v: 99, f: "_xlfn.CONFIDENCE.T(0.05,1,1)" };
  sheet["!ref"] = "A1:C8";
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Checks");
  const input = new Uint8Array(write(source, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
  const book = await readXlsx(input, context);
  const original = structuredClone(book);
  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  expect(book).toEqual(original);
  const before = read(input).Sheets.Checks!;
  const after = read(bytes).Sheets.Checks!;
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!")) continue;
    if (cell.f) expect(after[address]!.f).toBe(cell.f);
    else expect(after[address]).toMatchObject({ t: cell.t, v: cell.v });
  }
  for (let row = 1; row <= sizes.length; row++) {
    expect(after[`B${row}`]).toMatchObject(row <= 3
      ? { t: "e", v: 36 } // #NUM!
      : { t: "n", v: expect.closeTo(row === 4 || row === 8 ? 1.959963984540054 : 0.1959963984540054, 13) });
  }
  expect(after.C1).toMatchObject({ t: "e", v: 36 }); // #NUM!
  expect(after.C2).toMatchObject({ t: "e", v: 7 }); // #DIV/0!
});
