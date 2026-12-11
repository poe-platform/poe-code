import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it("preserves XLOOKUP shape errors, typed inputs, array cells and live dependents through XLSX recalculation", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const input = await readFile(new URL("./fixtures/xlookup-shape.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const source = book.sheets[0]!;
  const sheet: Workbook["sheets"][number] = {
    ...source, cells: [...source.cells,
      { row: 1, column: 5, value: { kind: "boolean", value: true } },
      { row: 2, column: 5, value: { kind: "boolean", value: false } },
      { row: 2, column: 4, formula: "=E2*2", value: { kind: "blank" } },
      { row: 3, column: 4, formula: '=IFERROR(D2,"invalid")', value: { kind: "blank" } }
    ],
    formulaGroups: [
      { id: "row", kind: "array", expression: "=XLOOKUP(A3,A2:A3,A2:B3)",
        range: { startRow: 0, endRow: 0, startColumn: 7, endColumn: 8 } },
      { id: "column", kind: "array", expression: "=XLOOKUP(B2,A2:B2,A2:B3)",
        range: { startRow: 2, endRow: 3, startColumn: 7, endColumn: 7 } },
      { id: "boolean", kind: "array", expression: "=XLOOKUP(A3,A2:A3,F2:F3)",
        range: { startRow: 5, endRow: 5, startColumn: 7, endColumn: 7 } }
    ]
  };

  for (const amount of [20, 35]) {
    const updated: Workbook = { ...book, sheets: [{ ...sheet, cells: sheet.cells.map(cell =>
      cell.row === 2 && cell.column === 1 ? { ...cell, value: { kind: "number", value: amount } } : cell) }] };
    const output = await createXlsxWriter("2008")(recalculateWorkbook(updated, context, true), [], context);
    const after = read(output, { cellFormula: true }).Sheets[sheet.name]!;
    expect(after.C2).toMatchObject({ t: "e", v: 15 }); // #VALUE!
    expect(after.D2).toMatchObject({ t: "e", v: 15 });
    expect(after.E2).toMatchObject({ t: "n", v: amount });
    expect(after.E3).toMatchObject({ t: "n", v: amount * 2, f: "E2*2" });
    expect(after.E4).toMatchObject({ t: "s", v: "invalid" });
    expect(after.H1).toMatchObject({ t: "s", v: "B", F: "H1:I1" });
    expect(after.I1).toMatchObject({ t: "n", v: amount, F: "H1:I1" });
    expect(after.H3).toMatchObject({ t: "n", v: 10, F: "H3:H4" });
    expect(after.H4).toMatchObject({ t: "n", v: amount, F: "H3:H4" });
    expect(after.H6).toMatchObject({ t: "b", v: false });
    expect(after.F2).toMatchObject({ t: "b", v: true });
    expect(after.F3).toMatchObject({ t: "b", v: false });
    const before = read(input, { sheetStubs: true }).Sheets[sheet.name]!;
    for (const [address, cell] of Object.entries(before)) {
      if (address.startsWith("!")) continue;
      // The XLSX writer canonicalizes a one-cell range (B2:B2) to B2.
      if (cell.f) expect(after[address]!.f).toBe(address === "D2" ? "XLOOKUP(A2,A2:A3,B2)" : cell.f);
      else expect(after[address]).toMatchObject({ t: cell.t, v: address === "B3" ? amount : cell.v });
    }
    const reopened = await readXlsx(output, context);
    expect(reopened.sheets[0]!.formulaGroups?.map(group => group.expression)).toEqual(
      sheet.formulaGroups!.map(group => group.expression));
  }
});
