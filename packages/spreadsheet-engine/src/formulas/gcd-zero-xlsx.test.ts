import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it("saves zero GCD results as numeric XLSX caches with formulas and inputs intact", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  // Zero results independently cached in IronCalc's Apache-2.0 reference:
  // cbb40012a4e3a69a989058ce0e24e17438668522, GCD_LCM.xlsx E12/J12/L12/E22/J22.
  const cases = [
    ["GCD(0,0)", "n", 0], ["GCD({0,0,0})", "n", 0],
    ["GCD(0.00037,0.0001)", "n", 0], ["GCD(A1:A3)", "n", 0],
    ["GCD(0,6)", "n", 6], ["GCD(8,12)", "n", 4],
    ["GCD(-1,2)", "e", 36], ["LCM(0,6)", "n", 0],
    ["GCD(8.9,12.7)", "n", 4]
  ] as const;
  const sheet = utils.aoa_to_sheet([[0], [0.00037], [0.0001], ["unchanged"], [true]]);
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
