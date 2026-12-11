import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

// Negative-date expectations match Q11/R11 in IronCalc's Excel-saved XNPV.xlsx:
// https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/FINANCIAL/XNPV.xlsx
it("saves negative-date errors and valid cashflow results without changing XLSX formulas or input types", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const input = await readFile(new URL("./fixtures/xnpv-negative-dates.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(4);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });

  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const before = read(input, { sheetStubs: true }).Sheets.Cashflows!;
  const after = read(bytes).Sheets.Cashflows!;
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!")) continue;
    if (cell.f) expect(after[address]!.f).toBe(cell.f);
    else expect(after[address]).toMatchObject({ t: cell.t, v: cell.v });
  }
  expect(after.Q2).toMatchObject({ t: "e", v: 36 }); // #NUM!
  expect(after.R2).toMatchObject({ t: "e", v: 36 });
  expect(after.Q4).toMatchObject({ t: "n", v: expect.closeTo(0, 8) });
  expect(after.R4).toMatchObject({ t: "n", v: expect.closeTo(.1, 8) });
});
