import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it("saves TEXTSPLIT delimiter errors as typed caches while preserving live Excel formulas and constants", async () => {
  const context: CapabilityContext = {
    own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  // Reduced TEXTSPLIT.xlsx reproduction, plus row-only and array controls.
  const cases = [
    ['_xlfn.TEXTSPLIT("Hello","")', "e", 15],
    ['_xlfn.TEXTSPLIT("Hello",)', "e", 15],
    ['_xlfn.TEXTSPLIT("Hello",A3)', "e", 15],
    ['_xlfn.TEXTSPLIT("Hello",,"")', "e", 15],
    ['_xlfn.TEXTSPLIT("Hello",,)', "e", 15],
    ['_xlfn.TEXTSPLIT("Hello",",")', "s", "Hello"],
    ['_xlfn.TEXTSPLIT("Hello",,A3)', "e", 15],
    ['INDEX(_xlfn.TEXTSPLIT("a;b",,";"),2,1)', "s", "b"],
    ['INDEX(_xlfn.TEXTSPLIT("a,b;c",{",",";"}),1,3)', "s", "c"]
  ] as const;
  const sheet = utils.aoa_to_sheet([[12], [true], [], ["unchanged"]]);
  for (const [row, [f]] of cases.entries()) sheet[`B${row + 1}`] = { t: "n", f };
  sheet["!ref"] = `A1:B${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Checks");
  const input = new Uint8Array(write(source, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
  const book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(cases.length);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });
  const original = structuredClone(book);
  const output = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  expect(book).toEqual(original);
  const after = read(output, { xlfn: true }).Sheets.Checks!;
  for (const [row, [f, t, v]] of cases.entries()) {
    expect(after[`B${row + 1}`]).toMatchObject({ t, v });
    expect(after[`B${row + 1}`]!.f).toBe(f);
  }
  const before = read(input, { sheetStubs: true }).Sheets.Checks!;
  expect(after.A3).toBeUndefined();
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!") || cell.f) continue;
    expect(after[address]).toMatchObject({ t: cell.t, v: cell.v });
  }
  const reopened = await readXlsx(output, context);
  expect(reopened.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.formula))
    .toEqual(formulas.map(cell => cell.formula));
});
