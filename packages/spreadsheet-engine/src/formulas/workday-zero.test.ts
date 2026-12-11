import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { describe, expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

describe.each(["1900", "1904"] as const)("WORKDAY serial zero in %s workbooks", dateSystem => {
  describe.each(["EXCEL.WORKDAY", "WORKDAY.INTL"])("%s", name => {
    it.each([
      ["0,0", 0], ["A1,B1", 0], ["0,0.9", 0], ["0,-0.9", 0],
      ["0.5,0", 0], ["45292,0", 45292], ["0,65", dateSystem === "1900" ? 90 : 91],
      ["FALSE,0", "#VALUE!"], ["0,FALSE", "#VALUE!"], ["0,1/0", "#DIV/0!"],
      ["0,0," + (name.endsWith(".INTL") ? "1," : "") + "{#DIV/0!}", "#DIV/0!"],
      ["0,0," + (name.endsWith(".INTL") ? "1," : "") + "{-1}", "#VALUE!"]
    ] as const)("evaluates %s", (args, expected) => {
      const result = recalculateWorkbook({ dateSystem, sheets: [{ id: "s", name: "Checks", cells: [
        { row: 0, column: 2, formula: `=${name}(${args})`, value: { kind: "blank" } }
      ] }] }, context, true);
      expect(result.sheets[0]!.cells[0]!.value).toEqual(typeof expected === "number"
        ? { kind: "number", value: expected } : { kind: "error", value: expected });
    });
  });

  // Saved Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
  // xlsx/tests/calc_tests/DATE_AND_TIME/WORKDAY_NETWORKDAYS_issue_624.xlsx,
  // D10:E10 and D15:E15. Recreate the reduced uncached numeric/blank inputs in memory.
  it.each(["2006", "2008"] as const)("round-trips live formulas and typed caches through XLSX %s", async version => {
    const cases = [
      ["0,0", "n", 0], ["A3,B3", "n", 0], ["A1,B1", "n", 0],
      ["0,65", "n", dateSystem === "1900" ? 90 : 91], ["A2,0", "n", 45292],
      ["FALSE,0", "e", 15], ["0,1/0", "e", 7]
    ] as const;
    const sheet = utils.aoa_to_sheet([[0, 0], [45292]]);
    for (const [column, name] of [["C", "WORKDAY"], ["D", "_xlfn.WORKDAY.INTL"]]) {
      cases.forEach(([args], row) => { sheet[`${column}${row + 1}`] = { t: "n", f: `${name}(${args})` }; });
    }
    sheet.E1 = { t: "n", f: "_xlfngnumeric.WORKDAY(0,0)" };
    sheet["!ref"] = `A1:E${cases.length}`;
    const source = utils.book_new();
    source.Workbook = { WBProps: { date1904: dateSystem === "1904" } };
    utils.book_append_sheet(source, sheet, "Checks");
    const book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
    expect(book.sheets[0]!.cells.filter(cell => cell.formula).every(cell => cell.value.kind === "blank")).toBe(true);
    const original = structuredClone(book);
    const bytes = await createXlsxWriter(version)(recalculateWorkbook(book, context, true), [], context);
    expect(book).toEqual(original);
    const saved = read(bytes, { xlfn: true }).Sheets.Checks!;
    const reopened = await readXlsx(bytes, context);
    expect(reopened.dateSystem).toBe(dateSystem);
    expect(saved.E1).toMatchObject({ f: sheet.E1.f,
      ...(dateSystem === "1900" ? { t: "e", v: 36 } : { t: "n", v: 0 }) });
    for (const column of ["C", "D"]) {
      cases.forEach(([, t, v], row) => {
        const address = `${column}${row + 1}`;
        expect(saved[address], address).toMatchObject({ f: sheet[address]!.f!.replace("_xlfn.", ""), t, v });
      });
    }
    for (const cell of book.sheets[0]!.cells) {
      const after = reopened.sheets[0]!.cells.find(candidate => candidate.row === cell.row && candidate.column === cell.column)!;
      if (cell.formula) {
        expect(after).toMatchObject({ formula: cell.formula, formulaDirty: false, cachedResult: after.value });
      } else expect(after.value).toEqual(cell.value);
    }
    expect(saved.A3).toBeUndefined();
    expect(saved.B3).toBeUndefined();
    expect(recalculateWorkbook(reopened, context, true).sheets[0]!.cells.map(cell => cell.value))
      .toEqual(reopened.sheets[0]!.cells.map(cell => cell.value));
  });
});

it.each([
  ["=WORKDAY(0,0)", "#NUM!"], // Gnumeric 1.12.61 fn-date/functions.c checks year >= 1900.
  ["=EXCEL.WORKDAY(-1,0)", "#NUM!"], ["=EXCEL.WORKDAY(0,-1)", "#NUM!"],
  ["=WORKDAY.INTL(0,0,0)", "#NUM!"], ["=WORKDAY.INTL(0,0,\"000011\")", "#VALUE!"]
])("preserves validation for %s", (formula, value) => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "error", value });
});
