import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

// Reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/ENGINEERING/NUMBER_SYSTEMS.xlsx, HEX!D10/F29/G29 and OCT!D10/C20/D20.
it.each(["2006", "2008"] as const)("roundtrips signed base conversion ranges in XLSX %s", async version => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const cases = [
    ["FFF", "HEX2BIN(A1)", "#NUM!"],
    ["20000000", "HEX2OCT(A2)", "#NUM!"],
    ["77777", "OCT2BIN(A3)", "#NUM!"],
    ["4000000000", "OCT2BIN(A4)", "#NUM!"],
    ["1FF", "HEX2BIN(A5)", "111111111"],
    ["1FFFFFFF", "HEX2OCT(A6)", "3777777777"],
    ["777", "OCT2BIN(A7)", "111111111"],
    ["7777777777", "OCT2BIN(A8)", "1111111111"],
    ["7777777000", "OCT2BIN(A9)", "1000000000"],
    ["7777776777", "OCT2BIN(A10)", "#NUM!"],
    [1000, "OCT2BIN(A11)", "#NUM!"],
    ["777", "OCT2BIN(A12,10)", "0111111111"]
  ] as const;
  const sheet = utils.aoa_to_sheet(cases.map(([input]) => [input]));
  for (const [row, [, f]] of cases.entries()) sheet[`B${row + 1}`] = { t: "n", f };
  sheet.C1 = { t: "n", f: "ERROR.TYPE(B1)" };
  sheet.C2 = { t: "n", f: 'IFERROR(B4,"invalid")' };
  sheet["!ref"] = `A1:C${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Checks");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  expect(book.sheets[0]!.cells.filter(cell => cell.formula).every(cell => cell.value.kind === "blank")).toBe(true);
  for (let pass = 0; pass < 2; pass++) {
    const before = structuredClone(book);
    const calculated = recalculateWorkbook(book, context, true);
    expect(book).toEqual(before);
    for (const [row, [, , expected]] of cases.entries()) {
      expect(calculated.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 1)!.value).toEqual({
        kind: expected === "#NUM!" ? "error" : "string", value: expected
      });
    }
    const bytes = await createXlsxWriter(version)(calculated, [], context);
    const saved = read(bytes).Sheets.Checks!;
    for (const [row, [input, f, expected]] of cases.entries()) {
      expect(saved[`A${row + 1}`]).toMatchObject({ t: typeof input === "number" ? "n" : "s", v: input });
      expect(saved[`A${row + 1}`]!.f).toBeUndefined();
      expect(saved[`B${row + 1}`]).toMatchObject(expected === "#NUM!"
        ? { f, t: "e", v: 36, w: expected } : { f, t: "s", v: expected });
    }
    expect(saved.C1).toMatchObject({ f: "ERROR.TYPE(B1)", t: "n", v: 6 });
    expect(saved.C2).toMatchObject({ f: 'IFERROR(B4,"invalid")', t: "s", v: "invalid" });
    book = await readXlsx(bytes, context);
  }
});
