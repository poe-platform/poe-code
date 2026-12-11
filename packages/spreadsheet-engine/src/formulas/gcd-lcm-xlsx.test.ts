import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

// Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/MATH_AND_TRIGONOMETRY/GCD_LCM.xlsx,
// Sheet1!D44/E44/I44/J44/K44/L44/D45/E45.
it("saves GCD/LCM Boolean errors with typed caches while preserving formulas and inputs", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const cases = [
    ["GCD(A5,2)", "e", 15], ["LCM(A5,2)", "e", 15],
    ["GCD(A5:A6)", "e", 15], ["LCM(A5:A6)", "e", 15],
    ["GCD({4,TRUE,12})", "e", 15], ["LCM({4,TRUE,12})", "e", 15],
    ["GCD(4,8,12)", "n", 4], ["LCM(4,8,12)", "n", 24],
    ["GCD(A4,2)", "e", 7], ["LCM(A4,2)", "e", 7],
    ["GCD(TRUE,2)", "e", 15], ["LCM(FALSE,2)", "e", 15],
    ["GCD(A7,2)", "e", 15], ["LCM(A6:A7)", "e", 15],
    ["GCD({4,FALSE,12})", "e", 15], ["LCM({4,FALSE,12})", "e", 15]
  ] as const;
  const sheet = utils.aoa_to_sheet([[null], [0.333333333333333], [0.333333333333334], [null], [true], [2], [false]]);
  sheet.A1 = { t: "n", f: "1/3" };
  sheet.A4 = { t: "n", f: "1/0" };
  for (const [row, [formula]] of cases.entries()) sheet[`B${row + 1}`] = { t: "n", f: formula };
  sheet["!ref"] = `A1:B${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Checks");
  const input = new Uint8Array(write(source, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
  let book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(cases.length + 2);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });
  for (let pass = 0; pass < 2; pass++) {
    const original = structuredClone(book);
    const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    expect(book).toEqual(original);
    const saved = read(bytes).Sheets.Checks!;
    for (const [row, [f, t, v]] of cases.entries()) expect(saved[`B${row + 1}`]).toMatchObject({ f, t, v });
    expect(saved.A1).toMatchObject({ f: "1/3", t: "n", v: 1 / 3 });
    expect(saved.A4).toMatchObject({ f: "1/0", t: "e", v: 7 });
    for (const address of ["A2", "A3", "A5", "A6", "A7"]) {
      const { t, v } = sheet[address]!;
      expect(saved[address]).toMatchObject({ t, v });
    }
    book = await readXlsx(bytes, context);
  }
});
