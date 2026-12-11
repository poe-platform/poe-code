import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it("saves GEOMEAN empty samples as typed XLSX NUM errors and preserves formulas and inputs", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const cases = [
    ["A1:A3", "e", 36], ["C1:C2", "e", 36], ["A1,A2", "e", 36],
    ["A6", "e", 36], // #NUM!, including numeric-looking text references
    ['"x"', "e", 15], // #VALUE!
    ['"2"', "n", 2], ["A4:A5", "n", 4], ["0", "e", 36], ["-2", "e", 36]
  ] as const;
  const sheet = utils.aoa_to_sheet([["x"], [true], [], [2], [8], ["2"]]);
  for (let row = 0; row < cases.length; row++) {
    sheet[`B${row + 1}`] = { t: "n", f: `GEOMEAN(${cases[row]![0]})` };
  }
  sheet["!ref"] = `A1:C${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Checks");
  const input = new Uint8Array(write(source, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
  const book = await readXlsx(input, context);
  const original = structuredClone(book);
  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  expect(book).toEqual(original);
  const before = read(input, { sheetStubs: true }).Sheets.Checks!;
  const after = read(bytes).Sheets.Checks!;
  for (let row = 0; row < cases.length; row++) {
    const [args, t, v] = cases[row]!;
    expect(after[`B${row + 1}`]).toMatchObject({ f: `GEOMEAN(${args})`, t, v });
  }
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!") || cell.f) continue;
    expect(after[address]).toMatchObject({ t: cell.t, v: cell.v });
  }
});
