import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { defaultSsconvertLimits } from "../engine.js";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

// Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/MATH_AND_TRIGONOMETRY/FLOOR_CEILING.xlsx, CEILING rows 50 and 175.
it("saves precise ceiling formulas and recalculated caches from uncached XLSX input", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const input = await readFile(new URL("./fixtures/ceiling-precise.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(14);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });

  const calculated = recalculateWorkbook(book, context, true);
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  const saved = await readXlsx(bytes, context);
  for (const offset of [0, 7]) {
    for (const [index, expected] of [14, -7, -7, 14, -7, 0, 0.07].entries()) {
      const value = { kind: "number", value: expected };
      expect(saved.sheets[0]!.cells.find(cell => cell.row === offset + index + 1 && cell.column === 1))
        .toMatchObject({ formula: formulas[offset + index]!.formula, value, cachedResult: value, formulaDirty: false });
    }
  }
});
