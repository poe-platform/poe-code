import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

// Reduced uncached fixture; Excel error oracle: IronCalc
// cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/STATISTICAL/BETA_GAMMA.xlsx, Sheet1!C4/D4 (Apache-2.0).
it("saves typed GAMMALN domain errors while preserving live Excel formulas and inputs", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const input = await readFile(new URL("./fixtures/excel-gammaln.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(9);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });

  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const before = read(input, { sheetStubs: true }).Sheets.Checks!;
  const after = read(bytes).Sheets.Checks!;
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!")) continue;
    if (cell.f) expect(after[address]!.f).toBe(cell.f);
    else expect(after[address]).toMatchObject({ t: cell.t, v: cell.v });
  }
  for (const address of ["B1", "B2", "B3", "B4"]) {
    expect(after[address]).toMatchObject({ t: "e", v: 36 }); // #NUM!
  }
  expect(after.B5).toMatchObject({ t: "n", v: expect.closeTo(Math.log(Math.sqrt(Math.PI)), 12) });
  expect(after.B6).toMatchObject({ t: "n", v: expect.closeTo(Math.log(24), 12) });
  expect(after.B7).toMatchObject({ t: "n", v: expect.closeTo(0.6890564120059791, 12) });
  const saved = await readXlsx(bytes, context);
  for (const row of [0, 1, 2, 3]) {
    expect(saved.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 1)).toMatchObject({
      value: { kind: "error", value: "#NUM!" }, cachedResult: { kind: "error", value: "#NUM!" }, formulaDirty: false
    });
  }
});
