import { readFile } from "node:fs/promises";
import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};
const cases = [
  ['MAX("12:00",0.4)', 0.5], ['MIN("12:00",0.6)', 0.5],
  ['MAX(0.5,0.4)', 0.5], ['MIN(0.5,0.6)', 0.5],
  ['MAX(A1,0.4)', 0.4], ['MIN(A1,0.6)', 0.6],
  ['MAX(A1:A3,0.4)', 0.4], ['MIN(A1:A3,0.6)', 0.6],
  ['MAX({"12:00",0.4})', 0.4], ['MIN({"12:00",0.6})', 0.6],
  ['MAX("12:"&"00",0.4)', 0.5], ['MIN("12:"&"00",0.6)', 0.5],
  ['MAX("12:00 PM",0.4)', 0.5], ['MIN("12:00 AM",0.6)', 0],
  ['MAX("06:00:00",0.2)', 0.25], ['MIN("18:00:00",0.8)', 0.75],
  ['MAX("0.5",0.4)', 0.5], ['MIN("50%",0.6)', 0.5],
  ['MAX(TRUE,0.4)', 1], ['MIN(FALSE,0.6)', 0],
  ['MAX("invalid",0.4)', "#VALUE!"], ['MIN("invalid",0.6)', "#VALUE!"],
  ['MAX("12:61",0.4)', "#VALUE!"], ['MIN("12:61",0.6)', "#VALUE!"],
  ['MAX("TRUE",0.4)', "#VALUE!"], ['MIN("FALSE",0.6)', "#VALUE!"],
  ['MAX(NA(),0.4)', "#N/A"], ['MIN(NA(),0.6)', "#N/A"],
  // The new coercion belongs to MIN/MAX, not the shared numeric parser.
  ['AVERAGE("12:00",0.4)', "#VALUE!"], ['MEDIAN("12:00",0.6)', "#VALUE!"],
  ['SIN("12:00")', "#VALUE!"], ['SIN(" 2024-01-10 ")', "#VALUE!"]
] as const;

it("coerces direct MIN/MAX times while preserving typed inputs, other functions and XLSX caches", async () => {
  const sheet = utils.aoa_to_sheet([["12:00"], [true], ["0.5"]]);
  for (const [row, [f]] of cases.entries()) sheet[`B${row + 1}`] = { t: "n", f };
  sheet["!ref"] = `A1:B${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Checks");
  let book = await readXlsx(new Uint8Array(write(source, { type: "buffer", bookType: "xlsx" })), context);
  for (let pass = 0; pass < 2; pass++) {
    const calculated = recalculateWorkbook(book, context, true);
    for (const [row, [formula, expected]] of cases.entries()) {
      expect.soft(calculated.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 1)!.value, formula)
        .toEqual({ kind: typeof expected === "number" ? "number" : "error", value: expected });
    }
    const output = await createXlsxWriter("2008")(calculated, [], context);
    const saved = read(output).Sheets.Checks!;
    for (const [row, [f, expected]] of cases.entries()) {
      expect(saved[`B${row + 1}`], f).toMatchObject({ f, t: typeof expected === "number" ? "n" : "e",
        v: typeof expected === "number" ? expected : expected === "#N/A" ? 42 : 15 });
    }
    for (const address of ["A1", "A2", "A3"]) expect(saved[address]).toMatchObject({ t: sheet[address]!.t, v: sheet[address]!.v });
    book = await readXlsx(output, context);
    for (const [row, [, expected]] of cases.entries()) {
      const value = { kind: typeof expected === "number" ? "number" : "error", value: expected };
      expect(book.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 1))
        .toMatchObject({ value, cachedResult: value, formulaDirty: false });
    }
  }
});

// Reduced uncached fixture. Independent Excel cache: IronCalc
// cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/STATISTICAL/MAX_MIN.xlsx, Sheet1!H20 = 0.5 (Apache-2.0).
it("recalculates the original reduced XLSX without replacing formulas or text inputs", async () => {
  const input = await readFile(new URL("./fixtures/minmax-time-text.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  expect(book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
    .toEqual(Array.from({ length: 6 }, () => ({ kind: "blank" })));
  const output = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const original = read(input, { sheetStubs: true }).Sheets[book.sheets[0]!.name]!;
  const saved = read(output).Sheets[book.sheets[0]!.name]!;
  for (const [row, value] of [0.5, 0.5, 0.5, 0.5, 0.4, 0.6].entries()) {
    const address = `G${row + 1}`;
    expect(saved[address]).toMatchObject({ f: original[address]!.f, t: "n", v: value });
  }
  expect(saved.A1).toMatchObject({ t: "s", v: "12:00" });
});
