import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { setCellText } from "../workbook/updates/index.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it("recalculates the seven uncached TOCOL scan and blank cases and follows an edited input", async () => {
  const input = await readFile(new URL("./fixtures/tocol-reduced.xlsx", import.meta.url));
  const before = read(input, { xlfn: true, sheetStubs: true }).Sheets.Checks!;
  let book = await readXlsx(input, context);
  for (const value of [2, 20]) {
    if (value === 20) book = setCellText(book,
      { sheet: book.sheets[0]!.id, startRow: 0, endRow: 0, startColumn: 1, endColumn: 1 }, "20", context);
    const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const after = read(bytes, { xlfn: true }).Sheets.Checks!;
    for (const [index, expected] of [value, 4, 9, 8, 6, 0, 1].entries()) {
      const address = `G${index + 1}`;
      expect(after[address], address).toMatchObject({ t: "n", v: expected, f: before[address]!.f });
    }
    for (const address of ["A1", "C1", "A2", "C2", "A3", "B3", "C3"]) {
      expect(after[address], address).toMatchObject({ t: before[address]!.t, v: before[address]!.v });
    }
    expect(after.B1).toMatchObject({ t: "n", v: value });
    book = await readXlsx(bytes, context);
  }
});

// Unmodified Excel reference and license: fixtures/tocol-NOTICE.md.
it("matches every public Excel TOCOL spill cache and preserves its formula, bounds, and input types", async () => {
  const input = await readFile(new URL("./fixtures/tocol-excel.xlsx", import.meta.url));
  const before = read(input, { xlfn: true }).Sheets.Sheet1!;
  let book = await readXlsx(input, context);
  expect(book.sheets[0]!.formulaGroups).toHaveLength(5);
  for (const edited of [false, true]) {
    if (edited) book = setCellText(book,
      { sheet: book.sheets[0]!.id, startRow: 0, endRow: 0, startColumn: 1, endColumn: 1 }, "10", context);
    const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const after = read(bytes, { xlfn: true }).Sheets.Sheet1!;
    for (const [address, cell] of Object.entries(before)) {
      if (address.startsWith("!") || cell.t === "z") continue;
      const changed = edited && ["B1", "A8", "C11", "E8", "G8", "I8"].includes(address);
      expect(after[address], address).toMatchObject({ t: cell.t, v: changed ? 10 : cell.v });
      if (cell.f) expect(after[address]!.f, address).toBe(cell.f);
      if (cell.F) expect(after[address]!.F, address).toBe(cell.F);
    }
    book = await readXlsx(bytes, context);
  }
});
