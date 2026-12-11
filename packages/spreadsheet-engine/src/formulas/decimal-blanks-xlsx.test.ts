import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it("saves blank decimal conversions as XLSX text caches with formulas and inputs intact", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  // First five results independently cached in IronCalc's Apache-2.0 reference:
  // cbb40012a4e3a69a989058ce0e24e17438668522, NUMBER_SYSTEMS.xlsx, Decimal!C19:G19.
  const cases = [
    ["DEC2BIN(A7)", "0"], ["DEC2HEX(A7)", "0"], ["DEC2OCT(A7)", "0"],
    ["DEC2BIN(A7,7)", "0000000"], ["DEC2OCT(A7,7)", "0000000"],
    ["DEC2HEX(A7,7)", "0000000"],
    ["DEC2BIN(A1)", "0"], ["DEC2HEX(A2)", "FF"], ["DEC2OCT(A3)", "10"]
  ] as const;
  const sheet = utils.aoa_to_sheet([[0], [255], [8], ["unchanged"], [true]]);
  for (const [row, [f]] of cases.entries()) sheet[`B${row + 1}`] = { t: "n", f };
  sheet["!ref"] = `A1:B${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Decimal");
  const input = new Uint8Array(write(source, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
  const book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(cases.length);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });
  const original = structuredClone(book);
  const output = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  expect(book).toEqual(original);
  const before = read(input, { sheetStubs: true }).Sheets.Decimal!;
  const after = read(output).Sheets.Decimal!;
  for (const [row, [f, v]] of cases.entries()) {
    expect(after[`B${row + 1}`]).toMatchObject({ f, t: "s", v });
  }
  expect(before.A7).toBeUndefined();
  expect(after.A7).toBeUndefined();
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!") || cell.f) continue;
    expect(after[address]).toMatchObject({ t: cell.t, v: cell.v });
  }
});
