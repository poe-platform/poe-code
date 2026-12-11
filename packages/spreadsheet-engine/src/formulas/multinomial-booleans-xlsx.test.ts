import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

// Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/MATH_AND_TRIGONOMETRY/MULTINOMIAL.xlsx, Sheet1!F20/H20/H22/B27.
it("saves MULTINOMIAL Boolean errors and numeric controls without changing XLSX formulas or inputs", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const input = await readFile(new URL("./fixtures/multinomial-booleans.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const original = structuredClone(book);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(10);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });

  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  expect(book).toEqual(original);
  const before = read(input, { sheetStubs: true }).Sheets[book.sheets[0]!.name]!;
  const after = read(bytes).Sheets[book.sheets[0]!.name]!;
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!")) continue;
    if (cell.f) expect(after[address]!.f).toBe(cell.f);
    else expect(after[address]).toMatchObject({ t: cell.t, v: cell.v });
  }
  for (const row of [1, 2, 3, 4]) expect(after[`B${row}`]).toMatchObject({ t: "e", v: 15 }); // #VALUE!
  expect(after.B5).toMatchObject({ t: "n", v: 60 });
  expect(after.B6).toMatchObject({ t: "n", v: 10 });
  expect(after.B7).toMatchObject({ t: "e", v: 36 }); // #NUM!
  expect(after.B8).toMatchObject({ t: "e", v: 7 }); // #DIV/0!
  expect(after.A1).toMatchObject({ t: "n", v: 1 / 3 });
  expect(after.A4).toMatchObject({ t: "e", v: 7 });
});
