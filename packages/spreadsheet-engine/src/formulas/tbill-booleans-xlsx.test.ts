import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

// Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/FINANCIAL/TBILLs.xlsx, Sheet1!D12/N12/R12/D17/N17.
it("saves Treasury-bill Boolean errors with typed caches, live formulas and unchanged inputs", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const cases = [
    ["TBILLEQ(A5,45731,0.5)", "e", 15],
    ["TBILLPRICE(A5,45731,0.5)", "e", 15],
    ["TBILLYIELD(A5,45731,2000)", "e", 15],
    ["TBILLEQ(45366,45731,A5)", "e", 15],
    ["TBILLPRICE(45366,45731,A5)", "e", 15],
    ["TBILLPRICE(45000,45030,0.05)", "n", 99.58333333333333],
    ["TBILLYIELD(45000,45030,A5)", "e", 15],
    ["TBILLEQ(0,A5,0.5)", "e", 15],
    ["TBILLPRICE(0,A5,0.5)", "e", 15],
    ["TBILLYIELD(0,A5,95)", "e", 15],
    ["TBILLEQ(A4,45030,0.05)", "e", 7],
    ["TBILLPRICE(45000,A4,0.05)", "e", 7],
    ["TBILLYIELD(45000,45030,A4)", "e", 7],
    ["TBILLEQ(1,181,0.1)", "n", 36.5 / 342],
    ["TBILLYIELD(1,181,95)", "n", 10 / 95]
  ] as const;
  const sheet = utils.aoa_to_sheet([[null], [0.333333333333333], [0.333333333333334], [null], [true], [2]]);
  sheet.A1 = { t: "n", f: "1/3" };
  sheet.A4 = { t: "n", f: "1/0" };
  for (const [row, [formula]] of cases.entries()) sheet[`B${row + 1}`] = { t: "n", f: formula };
  sheet["!ref"] = `A1:B${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Bills");
  const input = new Uint8Array(write(source, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
  let book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(cases.length + 2);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });
  for (let pass = 0; pass < 2; pass++) {
    const original = structuredClone(book);
    const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    expect(book).toEqual(original);
    const saved = read(bytes).Sheets.Bills!;
    for (const [row, [f, t, v]] of cases.entries()) {
      expect(saved[`B${row + 1}`]).toMatchObject({ f, t, v: t === "n" ? expect.closeTo(v, 12) : v });
    }
    expect(saved.A1).toMatchObject({ f: "1/3", t: "n", v: 1 / 3 });
    expect(saved.A4).toMatchObject({ f: "1/0", t: "e", v: 7 });
    for (const address of ["A2", "A3", "A5", "A6"]) {
      const { t, v } = sheet[address]!;
      expect(saved[address]).toMatchObject({ t, v });
    }
    book = await readXlsx(bytes, context);
    for (const cell of book.sheets[0]!.cells.filter(cell => cell.formula)) {
      expect(cell.cachedResult).toEqual(cell.value);
      expect(cell.formulaDirty).toBe(false);
    }
  }
});
