import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { setCellText } from "../workbook/updates/index.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

function workbook(formula: string): Workbook {
  return {
    names: [{ name: "multi", expression: "=Data!$A$1:$B$2,Data!$B$2:$C$3" },
      { name: "constant", expression: "=1" }],
    sheets: [{ id: "s", name: "Data", cells: [
      ...[1, 2, 3].flatMap((value, row) => [1, 10, 100].map((scale, column) => ({
        row, column, value: { kind: "number" as const, value: value * scale }
      }))),
      { row: 0, column: 6, formula, value: { kind: "blank" } }
    ] }, { id: "other", name: "Other", cells: [] }]
  };
}

it.each([
  ["=SUM((A1:A3,C1:C3) A2:C2)", 202],
  ["=SUM((A2:C2) (A1:A3,C1:C3))", 202],
  ["=SUM(multi A2:C2)", 242],
  ["=SUM(A2:C2 multi)", 242],
  ["=SUM((A1:A3,(B1:B3,C1:C3)) (A2:C2,B2:B3))", 272],
  ["=SUM((A1:A3,C1:C3) (A2:C2,A2:C2))", 404],
  ["=SUM((A1:A3,C1:C3) B1:C3)", 600],
  ["=SUM((A1:A3,C1:C3) A2)", 2],
  ["=SUM((A2) (A1:A3,C1:C3))", 2],
  ["=SUM(A1:C2 B1:B3)", 30],
  ["=SUM(A2,C2)", 202],
  ["=SUM((Data!A1:A3,Data!C1:C3) Data!A2:C2)", 202],
  ["=SUM((A1:A3,C1:C3) B1:B3)", "#NULL!"],
  ["=SUM(A1:A3 C1:C3)", "#NULL!"],
  ["=SUM((A1:A3,C1:C3) Other!A2:C2)", "#VALUE!"],
  ["=SUM((A1:A3,Other!C1:C3) A2:C2)", "#VALUE!"],
  ["=SUM((Data:Other!A1:A3,C1:C3) A2:C2)", "#VALUE!"],
  ["=SUM((A1:A3,constant) A2:C2)", "#VALUE!"],
  ["=SUM(A1:A3 constant)", "#VALUE!"],
  ["=(A1:A3,C1:C3) A2:C2", "#VALUE!"]
] as const)("intersects reference areas in %s", (formula, value) => {
  const result = recalculateWorkbook(workbook(formula), context, true);
  expect(result.sheets[0]!.cells.at(-1)!.value).toEqual({
    kind: typeof value === "number" ? "number" : "error", value
  });
});

it("charges work for disjoint area pairs even when the result is empty", () => {
  const left = `(${Array(100).fill("A1").join(",")})`;
  const right = `(${Array(100).fill("C1").join(",")})`;
  const limited = { ...context, limits: { ...context.limits, workbookWork: 5000 } };
  expect(recalculateWorkbook(workbook(`=SUM(${left},${right})`), limited, true)
    .sheets[0]!.cells.at(-1)!.value).toEqual({ kind: "number", value: 10100 });
  expect(() => recalculateWorkbook(workbook(`=SUM(${left} ${right})`), limited, true))
    .toThrow("work limit exceeded");
});

it("recalculates an overlapping named union after an input changes", () => {
  const before = recalculateWorkbook(workbook("=SUM(multi A2:C2)"), context, true);
  const changed = setCellText(before, { sheet: "s", startRow: 1, endRow: 1, startColumn: 1, endColumn: 1 }, "25", context);
  expect(changed.sheets[0]!.cells.at(-1)!.formulaDirty).toBe(true);
  expect(recalculateWorkbook(changed, context).sheets[0]!.cells.at(-1)!.value).toEqual({ kind: "number", value: 252 });
});

// Excel oracle reduced from IronCalc (Apache-2.0), with target formula caches removed:
// https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/UNION_INTERSECTION.xlsx
it.each([
  ["union-intersection.xlsx", [
    ["Checks", "G1", "n", 202], ["Checks", "G2", "n", 242],
    ["Checks", "G3", "n", 30], ["Checks", "G4", "n", 202]
  ]],
  ["union-intersection-excel.xlsx", [
    ["Examples", "K26", "n", 155], ["Examples", "K28", "n", 16],
    ["Examples", "K29", "e", 0], ["Examples", "K30", "e", 0],
    ["Examples", "K31", "n", 40], ["Examples", "K34", "e", 15],
    ["Examples", "K36", "n", 3], ["Names", "B18", "n", 9],
    ["Names", "G12", "e", 15], ["Names", "H35", "n", 12]
  ]]
] as const)("preserves live XLSX formulas, names, array dimensions and types: %s", async (fixture, expected) => {
  const input = await readFile(new URL(`./fixtures/${fixture}`, import.meta.url));
  const original = read(input, { sheetStubs: true });
  const book = await readXlsx(input, context);
  for (const sheet of book.sheets) for (const cell of sheet.cells) {
    if (cell.formula) expect(cell.value).toEqual({ kind: "blank" });
  }
  const before = structuredClone(book);
  const calculated = recalculateWorkbook(book, context, true);
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  expect(book).toEqual(before);
  const saved = read(bytes);
  for (const [sheet, address, t, v] of expected) {
    expect(saved.Sheets[sheet]![address]).toMatchObject({ f: expect.any(String), t, v });
  }
  for (const name of original.SheetNames) for (const [address, cell] of Object.entries(original.Sheets[name]!)) {
    if (address.startsWith("!")) continue;
    if (cell.F) expect(saved.Sheets[name]![address]!.F).toBe(cell.F);
  }
  const restored = await readXlsx(bytes, context);
  for (const name of book.names!) expect(restored.names).toContainEqual(name);
  for (const sheet of book.sheets) for (const cell of sheet.cells) {
    if (cell.formula) {
      const savedCell = restored.sheets.find(other => other.name === sheet.name)!.cells
        .find(other => other.row === cell.row && other.column === cell.column)!;
      expect(savedCell.formula).toBe(cell.formula);
      expect(savedCell.cachedResult).toEqual(savedCell.value);
      expect(savedCell.formulaDirty).toBe(false);
    }
  }
  expect(recalculateWorkbook(restored, context, true).sheets.map(sheet => sheet.cells.map(cell => cell.value)))
    .toEqual(restored.sheets.map(sheet => sheet.cells.map(cell => cell.value)));
});
