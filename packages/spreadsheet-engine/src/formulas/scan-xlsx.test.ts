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

// Independent Excel caches from IronCalc; see fixtures/scan-NOTICE.md.
it("recalculates public numeric and string SCAN arrays and keeps live XLSX formulas", async () => {
  const input = await readFile(new URL("./fixtures/scan.xlsx", import.meta.url));
  const before = read(input, { xlfn: true }).Sheets.Sheet1!;
  let book = await readXlsx(input, context);
  for (const increment of [0, 10]) {
    book = { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
      cell.row === 0 && cell.column === 0 ? { ...cell, value: { kind: "number" as const, value: 3 + increment } } :
      increment && cell.row === 5 && cell.column === 0 ? { ...cell, value: { kind: "string" as const, value: "Friday" } } : cell) })) };
    const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const after = read(bytes, { xlfn: true }).Sheets.Sheet1!;
    let spilled = 0;
    for (const [address, cell] of Object.entries(before)) {
      if (address.startsWith("!") || cell.t === "z") continue;
      const value = address === "A1" ? 3 + increment : cell.F === "E1:G2" ? cell.v + increment * 8 :
        increment && typeof cell.v === "string" ? cell.v.replace("Monday", "Friday") : cell.v;
      expect(after[address], address).toMatchObject({ t: cell.t, v: value });
      if (cell.f) {
        expect(after[address]!.f).toContain("_xlfn.SCAN(");
        expect(after[address]!.f).toContain("_xlfn.LAMBDA(");
      }
      if (cell.F) { expect(after[address]!.F).toBe(cell.F); spilled++; }
    }
    expect(spilled).toBe(9);
    const reopened = await readXlsx(bytes, context);
    expect(reopened.sheets[0]!.formulaGroups).toEqual(book.sheets[0]!.formulaGroups);
    book = reopened;
  }
});

it("recalculates all six uncached reduced formulas without replacing formulas with values", async () => {
  const input = await readXlsx(await readFile(new URL("./fixtures/scan-reduced.xlsx", import.meta.url)), context);
  const formulas = input.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.formula);
  expect(formulas).toHaveLength(6);
  let book = input;
  for (let round = 0; round < 2; round++) {
    const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const after = Object.values(read(bytes, { xlfn: true }).Sheets)[0]!;
    for (const [index, value] of [6, 10, 2, 2, "abc", 10].entries()) {
      expect(after[`G${index + 1}`]).toMatchObject({ t: typeof value === "number" ? "n" : "s", v: value });
      expect(after[`G${index + 1}`]!.f).toBeTruthy();
    }
    expect(after.B2).toMatchObject({ t: "n", v: 1 });
    expect(after.D4).toMatchObject({ t: "n", v: 2 });
    book = await readXlsx(bytes, context);
    expect(book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.formula)).toEqual(formulas);
  }
});
