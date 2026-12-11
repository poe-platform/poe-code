import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

// Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/ENGINEERING/BESSEL.xlsx, All!C19:F19.
it("saves Bessel boolean errors and dependent numeric controls without changing XLSX formulas or inputs", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const input = await readFile(new URL("./fixtures/bessel-booleans.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(12);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });

  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const before = read(input, { sheetStubs: true }).Sheets.Checks!;
  const after = read(bytes).Sheets.Checks!;
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!")) continue;
    if (cell.f) expect(after[address]!.f).toBe(cell.f);
    else expect(after[address]).toMatchObject({ t: cell.t, v: cell.v });
  }
  for (const [column, value] of [["C", .5652], ["D", .4401], ["E", .6019], ["F", -.7812]] as const) {
    expect(after[`${column}2`]).toMatchObject({ t: "e", v: 15 }); // #VALUE!
    expect(after[`${column}3`]).toMatchObject({ t: "n", v: expect.closeTo(value, 4) });
    expect(after[`${column}4`]).toMatchObject({ t: "n", v: value });
  }
});
