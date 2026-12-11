import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it.each([
  ["10,0.3,2", 0.2334744405],
  ["10,0.3,2,3", 0.5003023725]
] as const)("preserves the Excel BINOM.DIST.RANGE(%s) formula across XLSX save and reload", async (args, expected) => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const formula = `_xlfn.BINOM.DIST.RANGE(${args})`;
  const source = utils.book_new();
  utils.book_append_sheet(source, { A1: { t: "n", f: formula }, "!ref": "A1" }, "Checks");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "blank" });

  for (let pass = 0; pass < 2; pass++) {
    const calculated = recalculateWorkbook(book, context, true);
    expect(calculated.sheets[0]!.cells[0]!.value)
      .toEqual({ kind: "number", value: expect.closeTo(expected, 13) });
    const bytes = await createXlsxWriter("2008")(calculated, [], context);
    expect(read(bytes, { xlfn: true }).Sheets.Checks!.A1)
      .toMatchObject({ f: formula, t: "n", v: expect.closeTo(expected, 13) });
    book = await readXlsx(bytes, { ...context, signal: new AbortController().signal });
    expect(book.sheets[0]!.cells[0])
      .toMatchObject({ cachedResult: { kind: "number", value: expect.closeTo(expected, 13) }, formulaDirty: false });
    book = { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell => ({
      ...cell, value: { kind: "blank" as const }, cachedResult: { kind: "blank" as const }, formulaDirty: true
    })) })) };
  }
});
