import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

// Reduced from Excel's cached EXACT(1/3, 0.333333333333333) = TRUE:
// https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/TEXT/EXACT.xlsx
it("saves EXACT numeric comparisons with typed caches, full precision, inputs and live formulas", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const input = await readFile(new URL("./fixtures/exact-numeric.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const original = structuredClone(book);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(10);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });

  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  expect(book).toEqual(original);
  const saved = read(bytes).Sheets[book.sheets[0]!.name]!;
  expect(saved.A1).toMatchObject({ t: "n", v: 1 / 3, f: "1/3" });
  expect(saved.A4).toMatchObject({ t: "e", v: 7, f: "1/0" });
  for (const [row, value] of [true, false, true, true, false, false, false].entries()) {
    expect(saved[`B${row + 1}`]).toMatchObject({ t: "b", v: value });
  }
  expect(saved.B8).toMatchObject({ t: "e", v: 7 });
  const reloaded = await readXlsx(bytes, context);
  for (const cell of book.sheets[0]!.cells) {
    const restored = reloaded.sheets[0]!.cells.find(other => other.row === cell.row && other.column === cell.column)!;
    if (cell.formula) {
      expect(restored.formula).toBe(cell.formula);
      expect(restored.cachedResult).toEqual(restored.value);
      expect(restored.formulaDirty).toBe(false);
    } else expect(restored.value).toEqual(cell.value);
  }
  expect(recalculateWorkbook(reloaded, context, true).sheets[0]!.cells.map(cell => cell.value))
    .toEqual(reloaded.sheets[0]!.cells.map(cell => cell.value));
});
