import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

// Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/STATISTICAL/MEDIAN_KURT_SKEW_HARMEAN.xlsx, issue_1730!B3/B4.
it("preserves SKEW.P formulas, inputs and error caches through XLSX recalculation", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const cases = [
    ["_xlfn.SKEW.P(1,2)", "#DIV/0!"],
    ["_xlfn.SKEW.P(1,10)", "#DIV/0!"],
    ["_xlfn.SKEW.P(1,2,10)", 0.674555484545766],
    ["_xlfn.SKEW.P(5,5,5)", "#DIV/0!"],
    ["SKEW(1,2)", "#DIV/0!"],
    ["SKEW(1,2,10)", 1.6523167403329904],
    ["_xlfn.SKEW.P(A1:A5)", "#DIV/0!"],
    ["_xlfn.SKEW.P(A1:A6)", 0.674555484545766]
  ] as const;
  const sheet = utils.aoa_to_sheet([[1], [2], [true], ["10"], [], [10]]);
  for (const [index, [formula]] of cases.entries()) {
    sheet[`B${index + 1}`] = { t: "n", f: formula };
    sheet[`C${index + 1}`] = { t: "n", f: `IFERROR(B${index + 1},-1)` };
  }
  sheet["!ref"] = `A1:C${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Checks");
  const input = new Uint8Array(write(source, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
  const original = read(input, { sheetStubs: true }).Sheets.Checks!;
  let book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(cases.length * 2);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });
  for (let pass = 0; pass < 2; pass++) {
    const before = structuredClone(book);
    const output = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    expect(book).toEqual(before);
    const saved = read(output).Sheets.Checks!;
    for (const [address, cell] of Object.entries(original)) {
      if (address.startsWith("!")) continue;
      if (cell.f) expect(saved[address]!.f).toBe(cell.f);
      else expect(saved[address]).toMatchObject({ t: cell.t, v: cell.v });
    }
    for (const [index, [, expected]] of cases.entries()) {
      expect(saved[`B${index + 1}`]).toMatchObject(typeof expected === "number"
        ? { t: "n", v: expect.closeTo(expected, 13) }
        : { t: "e", v: 7 }); // #DIV/0!
      expect(saved[`C${index + 1}`]).toMatchObject({ t: "n",
        v: typeof expected === "number" ? expect.closeTo(expected, 13) : -1 });
    }
    book = await readXlsx(output, context);
  }
});
