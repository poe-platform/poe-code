import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

// Reduced from Excel's CONCATENATE range-intersection example:
// https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/TEXT/CONCATENATE.xlsx
it("saves CONCATENATE intersection caches while preserving live XLSX formulas and inputs", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" },
  };
  const input = await readFile(new URL("./fixtures/concatenate-intersection.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const original = structuredClone(book);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(8);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });

  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  expect(book).toEqual(original);
  const before = read(input, { sheetStubs: true }).Sheets[book.sheets[0]!.name]!;
  const after = read(bytes).Sheets[book.sheets[0]!.name]!;
  for (const [address, t, v] of [
    ["B1", "s", "Hello!"], ["B2", "s", " !"], ["B3", "s", "World!"],
    ["B4", "e", 15], ["B5", "s", "Hello World!"], ["B6", "s", "Hello World!"],
    ["A1", "n", 1 / 3], ["A4", "e", 7],
  ] as const) expect(after[address]).toMatchObject({ f: before[address]!.f, t, v });

  const saved = await readXlsx(bytes, context);
  for (const cell of book.sheets[0]!.cells) {
    const restored = saved.sheets[0]!.cells.find(other => other.row === cell.row && other.column === cell.column)!;
    if (cell.formula) {
      expect(restored.formula).toBe(cell.formula);
      expect(restored.cachedResult).toEqual(restored.value);
      expect(restored.formulaDirty).toBe(false);
    } else expect(restored.value).toEqual(cell.value);
  }
  expect(recalculateWorkbook(saved, context, true).sheets[0]!.cells.map(cell => cell.value))
    .toEqual(saved.sheets[0]!.cells.map(cell => cell.value));
});
