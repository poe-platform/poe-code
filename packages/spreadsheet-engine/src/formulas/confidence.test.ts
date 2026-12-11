import { readFile } from "node:fs/promises";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

function calculate(source: string) {
  const parsed = parseExpression(source, { grammar: excelGrammar, position: { sheet: "s", row: 0, column: 0 } });
  if (!parsed.ok) throw new Error("Invalid test formula");
  const formula = serializeExpression(parsed.document, gnumericGrammar, false);
  return recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, formula, formulaDirty: true, value: { kind: "blank" } }
  ] }] }, context).sheets[0]!.cells[0]!.value;
}

for (const name of ["CONFIDENCE", "_xlfn.CONFIDENCE.NORM"]) {
  it.each([-1, -0.5, 0, 0.5, 0.999999])(`${name} rejects sample size %s with NUM`, size => {
    expect(calculate(`=${name}(0.05,1,${size})`)).toEqual({ kind: "error", value: "#NUM!" });
  });

  it.each([
    [1, 1.959963984540054],
    [1.9, 1.959963984540054],
    [100, 0.1959963984540054],
    [100.9, 0.1959963984540054]
  ])(`${name} preserves normal confidence for sample size %s`, (size, expected) => {
    expect(calculate(`=${name}(0.05,1,${size})`)).toEqual({ kind: "number", value: expect.closeTo(expected, 13) });
  });
}

it.each([
  ["=_xlfn.CONFIDENCE.T(0.05,1,0)", "#NUM!"],
  ["=_xlfn.CONFIDENCE.T(0.05,1,0.999999)", "#NUM!"],
  ["=_xlfn.CONFIDENCE.T(0.05,1,1)", "#DIV/0!"],
  ["=_xlfn.CONFIDENCE.T(0.05,1,1.9)", "#DIV/0!"],
  ["=_xlfn.CONFIDENCE.NORM(0.05,0,100)", "#NUM!"],
  ["=_xlfn.CONFIDENCE.NORM(0.05,1,NA())", "#N/A"]
])("preserves errors in %s", (formula, value) => {
  expect(calculate(formula)).toEqual({ kind: "error", value });
});

it.each(["CONFIDENCE", "CONFIDENCE.T"])("validates the significance domain for %s", name => {
  const alphas = [-0.000001, 0, 1, 1.000001, 2, 0.05, 0.999999];
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: alphas.map((alpha, row) => ({
    row, column: 0, formula: `=${name}(${alpha},1,100)`, value: { kind: "blank" as const }
  })) }] }, context, true);
  const cells = book.sheets[0]!.cells;
  for (const cell of cells.slice(0, 5)) expect(cell.value).toEqual({ kind: "error", value: "#NUM!" });
  expect(cells[5]!.value).toEqual({ kind: "number", value: expect.closeTo(
    name === "CONFIDENCE.T" ? 0.1984216951508683 : 0.1959963984540054, 10
  ) });
  const nearBoundary = cells[6]!.value;
  expect(nearBoundary.kind).toBe("number");
  if (nearBoundary.kind === "number") expect(nearBoundary.value).toBeGreaterThan(0);
});

it("recalculates XLSX confidence formulas with typed errors and preserves live formulas and inputs", async () => {
  const book = await readXlsx(await readFile(new URL("./fixtures/confidence-alpha.xlsx", import.meta.url)), context);
  const original = structuredClone(book.sheets[0]!.cells);
  expect(original).toHaveLength(5);
  for (const cell of original) expect(cell.value).toEqual({ kind: "blank" });
  const calculated = recalculateWorkbook(book, context, true);
  const saved = await readXlsx(await createXlsxWriter("2008")(calculated, [], context), context);
  for (const [index, cell] of saved.sheets[0]!.cells.entries()) {
    const value = index < 4 ? { kind: "error", value: "#NUM!" }
      : { kind: "number", value: expect.closeTo(0.1959963984540054, 12) };
    expect(cell).toMatchObject({ formula: original[index]!.formula, value, cachedResult: value, formulaDirty: false });
  }
  expect(book.sheets[0]!.cells).toEqual(original);
});
