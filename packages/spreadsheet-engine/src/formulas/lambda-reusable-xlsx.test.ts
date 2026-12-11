import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { defaultSsconvertLimits } from "../engine.js";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = { own() {}, signal: new AbortController().signal,
  limits: defaultSsconvertLimits, environment: { env: {}, locale: "C", timezone: "UTC" } };

// Public reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/LOGICAL/LAMBDA.xlsx (Apache-2.0), plus reduced inputs without caches.
it.each([
  ["lambda-named.xlsx", [0, 100, -40, -155 / 9, -155 / 9]],
  ["lambda-let.xlsx", [42, 2, 14, 42]],
  ["lambda-reusable-excel.xlsx", [6, 5, 9, 42, -160 / 9, 340 / 9, 10, -70 / 3]]
] as const)("recalculates and reimports reusable functions in %s", async (filename, expected) => {
  const input = await readXlsx(await readFile(new URL(`./fixtures/${filename}`, import.meta.url)), context);
  const calculated = recalculateWorkbook(input, context, true);
  const results = calculated.sheets[0]!.cells.filter(cell => cell.formula);
  expect(results).toHaveLength(expected.length);
  for (const [index, cell] of results.entries()) {
    expect(cell.value.kind).toBe("number");
    if (cell.value.kind === "number") expect(cell.value.value).toBeCloseTo(expected[index]!, 12);
  }
  const saved = await readXlsx(await createXlsxWriter("2008")(calculated, [], context), context);
  for (const name of input.names ?? []) expect(saved.names?.find(other => other.name === name.name && other.sheet === name.sheet)?.expression).toEqual(name.expression);
  expect(saved.sheets[0]!.formulaGroups?.map(({ range }) => range)).toEqual(input.sheets[0]!.formulaGroups?.map(({ range }) => range));
  for (const cell of calculated.sheets[0]!.cells) {
    const output = saved.sheets[0]!.cells.find(other => other.row === cell.row && other.column === cell.column)!;
    expect(output.formula).toEqual(cell.formula);
    expect(output.value).toEqual(cell.value);
  }
  expect(recalculateWorkbook(saved, context, true).sheets[0]!.cells.map(cell => cell.value))
    .toEqual(calculated.sheets[0]!.cells.map(cell => cell.value));
  if (filename !== "lambda-reusable-excel.xlsx") {
    const changed = { ...saved, sheets: saved.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
      cell.row === 1 && cell.column === 1 ? { ...cell, value: { kind: "number" as const, value: 212 } } : cell) })) };
    const next = recalculateWorkbook(changed, context, true);
    const row = filename === "lambda-named.xlsx" ? 3 : 1;
    expect(next.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 6)!.value)
      .toEqual({ kind: "number", value: filename === "lambda-named.xlsx" ? 100 : 213 });
  }
});
