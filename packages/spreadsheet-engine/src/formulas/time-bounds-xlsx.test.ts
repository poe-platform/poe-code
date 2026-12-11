import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { defaultSsconvertLimits } from "../engine.js";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

it("preserves TIME inputs and formulas while saving freshly calculated Excel-compatible caches", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const input = await readFile(new URL("./fixtures/time-bounds.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(6);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });
  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const before = read(input, { sheetStubs: true }).Sheets.Checks!;
  const after = read(bytes).Sheets.Checks!;
  for (let row = 2; row <= 7; row++) {
    for (const column of ["A", "B", "C"]) {
      expect(after[`${column}${row}`]).toMatchObject({
        t: before[`${column}${row}`]!.t, v: before[`${column}${row}`]!.v
      });
    }
    expect(after[`D${row}`]!.f).toBe(before[`D${row}`]!.f);
    expect(after[`D${row}`]).toMatchObject(row <= 5
      ? { t: "e", v: 36 } // #NUM!
      : { t: "n", v: expect.closeTo(row === 6 ? 0.5 : 1 / 24, 14) });
  }
});
