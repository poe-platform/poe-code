import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

// Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/STATISTICAL/SMALL_LARGE.xlsx, Sheet1!J3/H4/J4.
it("preserves SMALL/LARGE formulas and inputs while saving coerced numbers and error types", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const cases = [
    ['"3.4",1', "n", 3.4], ["TRUE,1", "n", 1], ["FALSE,1", "n", 0],
    ['"Hello",1', "e", 15], // #VALUE!
    ["A1,1", "e", 36], ["A2,1", "e", 36], ["A3,1", "e", 36], // #NUM!
    ["{1,2,3},2", "n", 2], ["A1:A4,1", "n", 7],
    ['{"Hello",TRUE,FALSE},1', "e", 36]
  ] as const;
  const sheet = utils.aoa_to_sheet([["3.4"], [true], [false], [7]]);
  for (const [column, name] of [["B", "SMALL"], ["C", "LARGE"]]) {
    for (let row = 0; row < cases.length; row++) {
      sheet[`${column}${row + 1}`] = { t: "n", v: 99, f: `${name}(${cases[row]![0]})` };
    }
  }
  sheet["!ref"] = `A1:C${cases.length}`;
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
  for (const column of ["B", "C"]) {
    for (let row = 0; row < cases.length; row++) {
      const [, t, v] = cases[row]!;
      expect(after[`${column}${row + 1}`]).toMatchObject({ t, v });
    }
  }
});
