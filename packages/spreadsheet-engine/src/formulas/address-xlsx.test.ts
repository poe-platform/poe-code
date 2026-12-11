import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

// Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/LOOKUP_AND_REFERENCE/ADDRESS.xlsx, Sheet1!E22/G22/B40.
it("saves invalid Excel ADDRESS modes as typed errors while retaining formulas, inputs and native modes", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const cases = [
    ["ADDRESS(2,3,5)", "e", 15], ["ADDRESS(2,3,6)", "e", 15],
    ["ADDRESS(2,3,7,FALSE)", "e", 15], ["ADDRESS(2,3,8,FALSE)", "e", 15],
    ["ADDRESS(2,3,1)", "s", "$C$2"], ["ADDRESS(2,3,4)", "s", "C2"],
    ["ADDRESS(2,3,4,FALSE)", "s", "R[2]C[3]"],
    ["ADDRESS(2,3,A1)", "e", 15], ["ADDRESS(2,3,A2)", "s", "C2"],
    ["ADDRESS(2,3,A3)", "s", "$C$2"], ["ADDRESS(2,3,A4)", "e", 15],
    ['IFERROR(B1,"invalid mode")', "s", "invalid mode"],
    ["ISERROR(B4)", "b", true],
    ["_xlfngnumeric.ADDRESS(2,3,5)", "s", "$C$2"],
    ["_xlfngnumeric.ADDRESS(2,3,8,FALSE)", "s", "R[2]C[3]"]
  ] as const;
  const sheet = utils.aoa_to_sheet([[5], [4.9], [true], ["5"]]);
  for (const [row, [formula]] of cases.entries()) sheet[`B${row + 1}`] = { t: "n", f: formula };
  sheet["!ref"] = `A1:B${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Checks");
  const input = new Uint8Array(write(source, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
  let book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(cases.length);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });
  for (let pass = 0; pass < 2; pass++) {
    const original = structuredClone(book);
    const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    expect(book).toEqual(original);
    const saved = read(bytes).Sheets.Checks!;
    for (const [row, [f, t, v]] of cases.entries()) expect(saved[`B${row + 1}`]).toMatchObject({ f, t, v });
    for (const address of ["A1", "A2", "A3", "A4"]) {
      const { t, v } = sheet[address]!;
      expect(saved[address]).toMatchObject({ t, v });
    }
    book = await readXlsx(bytes, context);
  }
});
