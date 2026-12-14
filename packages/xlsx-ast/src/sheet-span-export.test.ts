import { read, utils, write } from "@e965/xlsx";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/evaluator";
import { expect, it } from "vitest";
import { createXlsxWriter, readXlsx } from "./xlsx.js";

it.each([11, 20])("exports interoperable sheet spans with its installed engine (Alpha!A1=%i)", async value => {
  const source = utils.book_new();
  utils.book_append_sheet(source, utils.aoa_to_sheet([[value]]), "Alpha");
  utils.book_append_sheet(source, utils.aoa_to_sheet([[22]]), "Beta");
  utils.book_append_sheet(source, {
    B1: { t: "n", f: "SUM(Alpha:Beta!A1)" }, C1: { t: "n", f: "B1*2" }, "!ref": "B1:C1"
  }, "Summary");
  const context = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const input = new Uint8Array(write(source, { type: "buffer", bookType: "xlsx" }));
  const book = recalculateWorkbook(await readXlsx(input, context), context, true);
  const saved = read(await createXlsxWriter("2008")(book, [], context));
  expect(saved.Sheets.Summary!.B1).toMatchObject({ f: "SUM(Alpha:Beta!A1)", t: "n", v: value + 22 });
  expect(saved.Sheets.Summary!.C1).toMatchObject({ f: "B1*2", t: "n", v: (value + 22) * 2 });
});
