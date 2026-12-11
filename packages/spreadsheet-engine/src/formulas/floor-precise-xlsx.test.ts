import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { defaultSsconvertLimits } from "../engine.js";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

// Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/MATH_AND_TRIGONOMETRY/FLOOR_CEILING.xlsx, FLOOR!E50 onward.
it("saves Excel FLOOR.PRECISE formulas and newly calculated caches from uncached XLSX input", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const input = await readFile(new URL("./fixtures/floor-precise.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(7);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });

  const calculated = recalculateWorkbook(book, context, true);
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  const saved = await readXlsx(bytes, context);
  for (const [index, expected] of [7, -14, -14, 7, -8, 0, 0.07].entries()) {
    expect(Number(xml.children.find(node => node.localName === "v")!.text)).toBe(expected);
    const value = { kind: "number", value: expected };
    expect(saved.sheets[0]!.cells.find(cell => cell.row === index + 1 && cell.column === 1))
      .toMatchObject({ formula: formulas[index]!.formula, value, cachedResult: value, formulaDirty: false });
  }
});
