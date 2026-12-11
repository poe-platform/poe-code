import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

// Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/ENGINEERING/GESTEP_DELTA.xlsx, Sheet1!F6/C7/D7/E7.
it.each(["2006", "2008"] as const)("roundtrips GESTEP and DELTA Boolean errors with unchanged formulas and inputs in XLSX %s", async version => {
  const context: CapabilityContext = {
    own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const cases = [
    ["GESTEP(A5,1)", "#VALUE!"], ["DELTA(A5,1)", "#VALUE!"],
    ["GESTEP(A5)", "#VALUE!"], ["DELTA(A5)", "#VALUE!"],
    ["GESTEP(1,A6)", "#VALUE!"], ["DELTA(1,A6)", "#VALUE!"],
    ["GESTEP(A6)", "#VALUE!"], ["DELTA(A6)", "#VALUE!"],
    ["GESTEP(5,4)", 1], ["DELTA(4,4)", 1], ["DELTA(4)", 0],
    ["GESTEP(3,4)", 0], ["GESTEP(-1)", 0], ["DELTA(0)", 1],
    ["GESTEP(A7)", "#DIV/0!"], ["DELTA(1,A7)", "#DIV/0!"],
    ["ERROR.TYPE(B1)", 3], ['IFERROR(B2,"invalid")', "invalid"]
  ] as const;
  const sheet = utils.aoa_to_sheet([["Inputs"], [4], ["4"], [], [true], [false]]);
  sheet.A7 = { t: "n", f: "1/0" };
  cases.forEach(([f], row) => { sheet[`B${row + 1}`] = { t: "n", f }; });
  sheet["!ref"] = `A1:B${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Checks");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  expect(book.sheets[0]!.cells.filter(cell => cell.formula).every(cell => cell.value.kind === "blank")).toBe(true);
  for (let pass = 0; pass < 2; pass++) {
    const before = structuredClone(book);
    const calculated = recalculateWorkbook(book, context, true);
    expect(book).toEqual(before);
    const bytes = await createXlsxWriter(version)(calculated, [], context);
    const saved = read(bytes).Sheets.Checks!;
    for (const [row, [f, expected]] of cases.entries()) {
      expect(saved[`B${row + 1}`]).toMatchObject(typeof expected === "number"
        ? { f, t: "n", v: expected }
        : expected === "invalid" ? { f, t: "s", v: expected } : { f, t: "e", w: expected });
    }
    for (const address of ["A1", "A2", "A3", "A5", "A6"]) {
      const { t, v } = sheet[address]!;
      expect(saved[address]).toMatchObject({ t, v });
    }
    expect(saved.A7).toMatchObject({ f: "1/0", t: "e", w: "#DIV/0!" });
    book = await readXlsx(bytes, context);
  }
});
