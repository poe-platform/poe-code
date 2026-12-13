import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it.each(["XLOOKUP", "XMATCH"])("%s propagates lookup errors in every search direction", name => {
  for (const [seek, value] of [["1/0", "#DIV/0!"], ["NA()", "#N/A"], ['VALUE("bad")', "#VALUE!"], ["SQRT(-1)", "#NUM!"]]) {
    for (const mode of [-1, 0, 1]) {
      for (const search of [-2, -1, 1, 2]) {
        const formula = name === "XLOOKUP"
          ? `=XLOOKUP(${seek},{1;5},{"one";"five"},"missing",${mode},${search})`
          : `=XMATCH(${seek},{1;5},${mode},${search})`;
        const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [
          { row: 0, column: 0, formula, value: { kind: "blank" } }
        ] }] }, context, true);
        expect(result.sheets[0]!.cells[0]!.value, formula).toEqual({ kind: "error", value });
      }
    }
  }
});

it("preserves reduced XLSX result types, controls, and dependent recalculation", async () => {
  const input = await readFile(new URL("./fixtures/xlookup-error.xlsx", import.meta.url));
  let book = await readXlsx(input, context);
  const before = read(input).Sheets[book.sheets[0]!.name]!;
  for (const changed of [false, true]) {
    if (changed) book = { ...book, sheets: book.sheets.map(sheet => ({ ...sheet,
      cells: sheet.cells.map(cell => cell.row === 0 && cell.column === 3
        ? { ...cell, formula: "=5", formulaDirty: true } : cell)
    })) };
    const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const saved = read(bytes).Sheets[book.sheets[0]!.name]!;
    for (const address of ["G1", "G2", "G3", "G4"]) {
      expect(saved[address]).toMatchObject(changed ? { t: "s", v: "five" } : { t: "e", v: 7 });
    }
    expect(saved.G5).toMatchObject({ t: "s", v: "missing" });
    expect(saved.G6).toMatchObject({ t: "s", v: "five" });
    for (const [address, cell] of Object.entries(before)) {
      if (address.startsWith("!") || address === "D1") continue;
      if (cell.f) expect(saved[address]!.f).toBe(cell.f);
      else expect(saved[address]).toMatchObject({ t: cell.t, v: cell.v });
    }
    book = await readXlsx(bytes, context);
  }
});

// Saved Excel caches, not a live Excel run: IronCalc
// cbb40012a4e3a69a989058ce0e24e17438668522, XLOOKUP.xlsx sheets 3 and 4.
it("matches all six original Excel cached lookup-value errors", async () => {
  const input = await readFile(new URL("./fixtures/xlookup-excel.xlsx", import.meta.url));
  const original = read(input);
  const imported = await readXlsx(input, context);
  const book = { ...imported, sheets: imported.sheets.map((sheet, index) => ({ ...sheet,
    cells: sheet.cells.map(cell => {
      if ([2, 3].includes(index) && cell.row === 9 && [4, 5, 6].includes(cell.column)) return cell;
      const cached = { ...cell };
      delete cached.formula;
      return cached;
    })
  })) };
  const result = recalculateWorkbook(book, context, true);
  for (const index of [2, 3]) {
    for (const column of [4, 5, 6]) {
      expect(original.Sheets[original.SheetNames[index]!]![`${String.fromCharCode(65 + column)}10`]).toMatchObject({ t: "e", v: 7 });
      expect(result.sheets[index]!.cells.find(cell => cell.row === 9 && cell.column === column)?.value)
        .toEqual({ kind: "error", value: "#DIV/0!" });
    }
  }
});
