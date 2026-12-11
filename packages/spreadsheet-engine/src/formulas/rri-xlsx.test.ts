import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it("saves RRI domain errors and dependent classifications with live formulas and inputs intact", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  // Excel NUM errors independently cached in IronCalc's Apache-2.0 reference:
  // cbb40012a4e3a69a989058ce0e24e17438668522, FINANCIAL/RRI.xlsx Sheet1!D9/D11.
  const cases = [
    ["RRI(A1,B1,C1)", "e", 36], ["RRI(A2,B2,C2)", "e", 36],
    ["RRI(A3,B3,C3)", "n", expect.closeTo(0.1, 12)],
    ["RRI(A4,B4,C4)", "e", 36],
    ["ERROR.TYPE(D1)", "n", 6], ["ERROR.TYPE(D2)", "n", 6],
    ["D1+1", "e", 36], ["IFERROR(D2,\"domain error\")", "s", "domain error"]
  ] as const;
  const sheet = utils.aoa_to_sheet([[0, 3, 4], [2, 0, 1], [2, 100, 121], [-1, 100, 121], ["unchanged", true]]);
  for (let row = 0; row < cases.length; row++) {
    sheet[`D${row + 1}`] = { t: "n", f: cases[row]![0] };
  }
  sheet["!ref"] = `A1:D${cases.length}`;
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
    expect(after[`D${row + 1}`]).toMatchObject({ f, t, v });
  }
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!") || cell.f) continue;
    expect(after[address]).toMatchObject({ t: cell.t, v: cell.v });
  }
});
