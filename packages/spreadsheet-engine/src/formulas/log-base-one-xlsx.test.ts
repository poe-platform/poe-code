import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it("saves LOG base-one errors and dependent classifications with XLSX types, formulas, and inputs intact", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  // Base-one errors independently cached in IronCalc's Apache-2.0 reference:
  // cbb40012a4e3a69a989058ce0e24e17438668522, LOG_LOG10_LN.xlsx C36/C37/C56/C59.
  const cases = [
    ["LOG(5,1)", "e", 7], ["LOG(1,1)", "e", 7],
    ["LOG(100,TRUE)", "e", 7], ["LOG(100,A5)", "e", 7],
    ["LOG(100,0)", "e", 36], ["LOG(0,10)", "e", 36],
    ["LOG(8,2)", "n", 3], ["LOG(100,10)", "n", 2],
    ["ERROR.TYPE(B1)", "n", 2], ["ERROR.TYPE(B2)", "n", 2],
    ["ERROR.TYPE(B3)", "n", 2], ["ERROR.TYPE(B4)", "n", 2],
    ["ERROR.TYPE(B5)", "n", 6], ["ERROR.TYPE(B6)", "n", 6],
    ["IFERROR(B4,42)", "n", 42]
  ] as const;
  const sheet = utils.aoa_to_sheet([[5], [1], [100], ["unchanged"], [true]]);
  for (let row = 0; row < cases.length; row++) {
    sheet[`B${row + 1}`] = { t: "n", f: cases[row]![0] };
  }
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
  const before = read(input, { sheetStubs: true }).Sheets.Checks!;
  const after = read(output).Sheets.Checks!;
  for (let row = 0; row < cases.length; row++) {
    const [f, t, v] = cases[row]!;
    expect(after[`B${row + 1}`]).toMatchObject({ f, t, v });
  }
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!") || cell.f) continue;
    expect(after[address]).toMatchObject({ t: cell.t, v: cell.v });
  }
});
