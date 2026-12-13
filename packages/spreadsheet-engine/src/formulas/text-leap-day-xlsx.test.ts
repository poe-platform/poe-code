import { expect, it } from "vitest";
import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it.each(["1900", "1904"] as const)("preserves TEXT calendar boundaries and formulas through XLSX in the %s calendar", async dateSystem => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  // Excel caches: IronCalc cbb40012, rounding.xlsx C40 and DATE_around_1900.xlsx Sheet1!A5/A17.
  const cases = [
    [0, "m/d/yyyy", dateSystem === "1900" ? "1/0/1900" : "1/1/1904"],
    [0, "dd mmm mmmm mmmmm yy yyyy", dateSystem === "1900" ? "00 Jan January J 00 1900" : "01 Jan January J 04 1904"],
    [0, "hh:mm:ss", "00:00:00"],
    [0, "0.00", "0.00"],
    [1, "m/d/yyyy", dateSystem === "1900" ? "1/1/1900" : "1/2/1904"],
    [59, "yyyy-mm-dd hh:mm:ss", dateSystem === "1900" ? "1900-02-28 00:00:00" : "1904-02-29 00:00:00"],
    [60, "yyyy-mm-dd hh:mm:ss", dateSystem === "1900" ? "1900-02-29 00:00:00" : "1904-03-01 00:00:00"],
    [61, "yyyy-mm-dd hh:mm:ss", dateSystem === "1900" ? "1900-03-01 00:00:00" : "1904-03-02 00:00:00"],
    [59 + 86399.4 / 86400, "yyyy-mm-dd hh:mm:ss", dateSystem === "1900" ? "1900-02-28 23:59:59" : "1904-02-29 23:59:59"],
    [59 + 86399.6 / 86400, "yyyy-mm-dd hh:mm:ss", dateSystem === "1900" ? "1900-02-29 00:00:00" : "1904-03-01 00:00:00"],
    [60 + 86399.6 / 86400, "yyyy-mm-dd hh:mm:ss", dateSystem === "1900" ? "1900-03-01 00:00:00" : "1904-03-02 00:00:00"],
    [60, "mmmm d, dddd", dateSystem === "1900" ? "February 29, Wednesday" : "March 1, Tuesday"],
    [60.5, "mmm dd yy hh:mm:ss", dateSystem === "1900" ? "Feb 29 00 12:00:00" : "Mar 01 04 12:00:00"],
    [60.5, "mmmmm ddd", dateSystem === "1900" ? "F Wed" : "M Tue"],
    [60.5, "hh:mm:ss", "12:00:00"],
    [60, "0.00", "60.00"],
    [-1, "yyyy-mm-dd", dateSystem === "1900" ? "#VALUE!" : "1903-12-31"]
  ] as const;
  const sheet = utils.aoa_to_sheet(cases.map(([value, pattern]) => [value, pattern]));
  for (let row = 1; row <= cases.length; row++) {
    sheet[`C${row}`] = { t: "n", f: `TEXT(A${row},B${row})` };
    sheet[`D${row}`] = { t: "n", f: `IFERROR(C${row},"Invalid date")` };
    sheet[`E${row}`] = { t: "n", f: `IFERROR(TEXT(A${row},B${row}),"Invalid date")` };
  }
  sheet.F1 = { t: "n", f: 'TEXT(0,"m/d/yyyy")' };
  sheet.G1 = { t: "n", f: 'F1&"|ok"' };
  sheet["!ref"] = `A1:G${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Dates");
  source.Workbook = { WBProps: { date1904: dateSystem === "1904" } };
  const book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  expect(book.dateSystem).toBe(dateSystem);
  const original = structuredClone(book);
  expect(book.sheets[0]!.cells.filter(cell => cell.formula)).toHaveLength(cases.length * 3 + 2);
  const calculated = recalculateWorkbook(book, context, true);
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  expect(book).toEqual(original);
  const saved = read(bytes).Sheets.Dates!;
  expect(saved.F1).toMatchObject({ t: "s", v: cases[0][2], f: sheet.F1.f });
  expect(saved.G1).toMatchObject({ t: "s", v: `${cases[0][2]}|ok`, f: sheet.G1.f });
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
  expect(reloaded.dateSystem).toBe(dateSystem);
  for (const cell of calculated.sheets[0]!.cells) {
    const restored = reloaded.sheets[0]!.cells.find(other => other.row === cell.row && other.column === cell.column)!;
    expect(restored.value).toEqual(cell.value);
    expect(restored.formula).toBe(cell.formula);
  }
  expect(recalculateWorkbook(reloaded, context, true).sheets[0]!.cells.map(cell => cell.value))
    .toEqual(reloaded.sheets[0]!.cells.map(cell => cell.value));
});
