import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import wildcardReference from "./fixtures/xlookup-wildcard-excel.json" with { type: "json" };
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { describe, expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

describe.each(["XLOOKUP", "XMATCH"])("%s match mode", name => {
  it.each([12, -2, 4, -3])("rejects mode %s before searching or returning a fallback", mode => {
    for (const seek of ['"A"', '"Missing"', 'TRUE']) {
      for (const search of [1, -1, 2, -2]) {
        const formula = name === "XLOOKUP"
          ? `=XLOOKUP(${seek},{"A";"B"},{10;20},"missing",${mode},${search})`
          : `=XMATCH(${seek},{"A";"B"},${mode},${search})`;
        const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [
          { row: 0, column: 0, formula, value: { kind: "blank" } }
        ] }] }, context, true);
        expect(result.sheets[0]!.cells[0]!.value, formula).toEqual({ kind: "error", value: "#VALUE!" });
      }
    }
  });
});

it.each([
  ['=XLOOKUP("A",{"A";"B"},{10;20},,0)', 10],
  ['=XLOOKUP("A",{"A";"B"},{10;20})', 10],
  ['=XLOOKUP(2,{1;3},{10;30},,-1)', 10],
  ['=XLOOKUP(2,{1;3},{10;30},,1)', 30],
  ['=XLOOKUP("B*",{"A";"Bee"},{10;20},,2)', 20],
  ['=XLOOKUP("A",{"A";"A"},{10;20},,0,-1)', 20],
  ['=XLOOKUP(2,{1;3},{10;30},,1,2)', 30],
  ['=XLOOKUP(2,{3;1},{30;10},,-1,-2)', 10],
  ['=XMATCH("A",{"A";"B"},0)', 1],
  ['=XMATCH("A",{"A";"A"},0,-1)', 2],
  ['=XLOOKUP("A",{"A";"B"},{10;20},,"0")', 10],
  ['=XLOOKUP("A",{"A";"B"},{10;20},,0.9)', 10]
] as const)("preserves %s", (formula, value) => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value });
});

// Expected invalid-mode errors agree with Excel's caches in IronCalc's
// XLOOKUP.xlsx, revision cbb40012a4e3a69a989058ce0e24e17438668522, Errors!H5/I5.
it("recalculates XLSX invalid modes while preserving typed inputs, live formulas and dependents", async () => {
  const input = await readFile(new URL("./fixtures/xlookup-match-mode.xlsx", import.meta.url));
  const imported = await readXlsx(input, context);
  const book = { ...imported, sheets: imported.sheets.map(sheet => ({ ...sheet, cells: [
    ...sheet.cells,
    { row: 1, column: 5, formula: '=IFERROR(C2,"invalid")', value: { kind: "blank" as const } },
    { row: 1, column: 6, formula: '=E2*2', value: { kind: "blank" as const } }
  ] })) };
  const before = read(input, { sheetStubs: true }).Sheets[book.sheets[0]!.name]!;
  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const after = read(bytes).Sheets[book.sheets[0]!.name]!;
  for (const address of ["C2", "D2"]) expect(after[address]).toMatchObject({ t: "e", v: 15 }); // #VALUE!
  expect(after.E2).toMatchObject({ t: "n", v: 10 });
  expect(after.F2).toMatchObject({ t: "s", v: "invalid", f: 'IFERROR(C2,"invalid")' });
  expect(after.G2).toMatchObject({ t: "n", v: 20, f: "E2*2" });
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!")) continue;
    if (cell.f) expect(after[address]!.f).toBe(cell.f);
    else expect(after[address]).toMatchObject({ t: cell.t, v: cell.v });
  }
  const reopened = await readXlsx(bytes, context);
  const changed = { ...reopened, sheets: reopened.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
    cell.row === 1 && cell.column === 1 ? { ...cell, value: { kind: "number" as const, value: 25 } } : cell) })) };
  const edited = read(await createXlsxWriter("2008")(recalculateWorkbook(changed, context, true), [], context)).Sheets[book.sheets[0]!.name]!;
  for (const address of ["C2", "D2"]) expect(edited[address]).toMatchObject({ t: "e", v: 15, f: after[address]!.f });
  expect(edited.E2).toMatchObject({ t: "n", v: 25, f: after.E2!.f });
  expect(edited.F2).toMatchObject({ t: "s", v: "invalid", f: after.F2!.f });
  expect(edited.G2).toMatchObject({ t: "n", v: 50, f: after.G2!.f });
});

// Original formulas, referenced inputs and Excel caches from IronCalc
// cbb40012a4e3a69a989058ce0e24e17438668522; see the fixture notice.
it("rejects wildcard binary searches from the original Excel workbook", () => {
  const book = structuredClone(wildcardReference) as Workbook;
  const after = recalculateWorkbook(book, context, true);
  let formulas = 0;
  for (const [index, sheet] of book.sheets.entries()) {
    for (const cell of sheet.cells) {
      const result = after.sheets[index]!.cells.find(candidate => candidate.row === cell.row && candidate.column === cell.column)!;
      expect(result.value).toEqual(cell.value);
      if (cell.formula) {
        formulas++;
        expect(cell.value).toEqual({ kind: "error", value: "#VALUE!" });
        expect(result.formula).toBe(cell.formula);
      }
    }
  }
  expect(formulas).toBe(4);
  expect(book).toEqual(wildcardReference);
});

it.each([2, -2])("rejects wildcard binary mode %s before a match or fallback", search => {
  for (const seek of ['"Abra"', '"A*"', '"missing"', 'TRUE', '11']) {
    const formula = `=XLOOKUP(${seek},{"Abra";"Bra"},{11;22},"fallback",2,${search})`;
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [
      { row: 0, column: 0, formula, value: { kind: "blank" } }
    ] }] }, context, true);
    expect(result.sheets[0]!.cells[0]!.value, formula).toEqual({ kind: "error", value: "#VALUE!" });
  }
});
