import { expect, it } from "vitest";
import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it("recalculates negative TEXT dates as catchable XLSX errors and preserves inputs and live formulas", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  // Excel reference: IronCalc cbb40012, calc_tests/TEXT/TEXT.xlsx, DATES!B26:F26.
  const cases = [
    [-1, "yyyy-mm-dd", "#VALUE!"],
    [-1, "m/d/y", "#VALUE!"],
    [-1, "dd/mm--yy", "#VALUE!"],
    [-1, "ddd--/--mmm--/++yyy", "#VALUE!"],
    [-1, "dddd/mmmm/yyyyy", "#VALUE!"],
    [-1, "ddddd/mmmmm/yyyyy", "#VALUE!"],
    [-1, "0.00", "-1.00"],
    [45292, "yyyy-mm-dd", "2024-01-01"]
  ] as const;
  const sheet = utils.aoa_to_sheet(cases.map(([value, pattern]) => [value, pattern]));
  for (let row = 1; row <= cases.length; row++) {
    sheet[`C${row}`] = { t: "n", f: `TEXT(A${row},B${row})` };
    sheet[`D${row}`] = { t: "n", f: `IFERROR(C${row},"Invalid date")` };
    sheet[`E${row}`] = { t: "n", f: `IFERROR(TEXT(A${row},B${row}),"Invalid date")` };
  }
  sheet["!ref"] = `A1:E${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Dates");
  const book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  const original = structuredClone(book);
  expect(book.sheets[0]!.cells.filter(cell => cell.formula)).toHaveLength(cases.length * 3);
  const calculated = recalculateWorkbook(book, context, true);
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  expect(book).toEqual(original);
  const saved = read(bytes).Sheets.Dates!;
  cases.forEach(([value, pattern, expected], index) => {
    const row = index + 1;
    expect(saved[`A${row}`]).toMatchObject({ t: "n", v: value });
    expect(saved[`B${row}`]).toMatchObject({ t: "s", v: pattern });
    expect(saved[`C${row}`]).toMatchObject({
      t: expected === "#VALUE!" ? "e" : "s", v: expected === "#VALUE!" ? 15 : expected,
      w: expected, f: sheet[`C${row}`]!.f
    });
    for (const column of ["D", "E"]) expect(saved[`${column}${row}`]).toMatchObject({
      t: "s", v: expected === "#VALUE!" ? "Invalid date" : expected, f: sheet[`${column}${row}`]!.f
    });
  });
  const reloaded = await readXlsx(bytes, context);
  for (const cell of calculated.sheets[0]!.cells) {
    const restored = reloaded.sheets[0]!.cells.find(other => other.row === cell.row && other.column === cell.column)!;
    expect(restored.value).toEqual(cell.value);
    expect(restored.formula).toBe(cell.formula);
  }
  expect(recalculateWorkbook(reloaded, context, true).sheets[0]!.cells.map(cell => cell.value))
    .toEqual(reloaded.sheets[0]!.cells.map(cell => cell.value));
});
