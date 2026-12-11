import { describe, expect, it } from "vitest";
import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { CellValue } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

function calculate(formula: string, dateSystem: "1900" | "1904" = "1900") {
  return recalculateWorkbook({ dateSystem, sheets: [{ id: "s", name: "Calendar", cells: [
    { row: 0, column: 2, formula, value: { kind: "blank" } }
  ] }] }, context, true).sheets[0]!.cells[0]!.value;
}

describe.each(["EXCEL.NETWORKDAYS", "NETWORKDAYS.INTL"])("%s zero endpoints", name => {
  // Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
  // xlsx/tests/calc_tests/DATE_AND_TIME/WORKDAY_NETWORKDAYS_issue_624.xlsx, rows 2–6.
  it.each([
    ["0,10", 7], ["0,1", 0], ["10,0", -7], ["0,0", 0],
    ["A1,B1", 0], ["45658,A1", -32613], ["A1,45667", 32620],
    ["45658,45667", 8], ["0.9,10.9", 7], ["10.9,0.9", -7],
    ["1,1", 0], ["2,2", 1], ["59,61", 3], ["60,60", 1], ["61,59", -3]
  ])("counts %s as %s with Excel's serial weekdays", (args, value) => {
    expect(calculate(`=${name}(${args})`)).toEqual({ kind: "number", value });
  });

  it.each([-1, -0.1, 2958466])("rejects invalid endpoint %s beside zero", invalid => {
    for (const args of [`${invalid},0`, `0,${invalid}`])
      expect(calculate(`=${name}(${args})`)).toEqual({ kind: "error", value: "#NUM!" });
  });

  it.each([[0, 0, 1], [0, 1, 1], [0, 10, 7], [10, 0, -7]])(
    "uses the 1904 calendar for %s to %s", (start, end, value) => {
      expect(calculate(`=${name}(${start},${end})`, "1904")).toEqual({ kind: "number", value });
    }
  );

  it.each([["0,10", "{0,2,2,10}", 5], ["10,0", "{2,10}", -5], ["59,61", "{60}", 2]])(
    "excludes unique working holidays %s / %s", (args, holidays, value) => {
      expect(calculate(`=${name}(${args},${name.endsWith(".INTL") ? "1," : ""}${holidays})`))
        .toEqual({ kind: "number", value });
    }
  );
});

it.each([
  ['0,1,"0000000"', 2], ['0,1,"1111111"', 0], ['0,1,"1000000"', 2],
  ["0,1,11", 1], ["0,1,17", 1], ['0,10,"0000000",{0,0,1}', 9]
])("applies custom weekends to zero endpoints: %s", (args, value) => {
  expect(calculate(`=NETWORKDAYS.INTL(${args})`)).toEqual({ kind: "number", value });
});

it.each([
  ["0,10", "#NUM!"], ["A1,B1", "#NUM!"], ["1,1", 1], ["59,61", 2],
  ["60,60", "#VALUE!"], ["1,10,{2}", 7], ["10,1,{2}", -7]
])("preserves native NETWORKDAYS(%s)", (args, value) => {
  expect(calculate(`=NETWORKDAYS(${args})`)).toEqual(typeof value === "number"
    ? { kind: "number", value } : { kind: "error", value });
});

it.each(["1900", "1904"] as const)("preserves %s XLSX formulas, input types and typed caches", async dateSystem => {
  const cases = [
    [0, 10, 7], [0, 1, dateSystem === "1900" ? 0 : 1], [10, 0, -7],
    [null, null, dateSystem === "1900" ? 0 : 1], [45658, 45667, 8],
    [-1, 0, "#NUM!"], [0, dateSystem === "1900" ? 2958466 : 2957004, "#NUM!"]
  ] as const;
  const sheet = utils.aoa_to_sheet(cases.map(([start, end]) => [start, end]), { sheetStubs: true });
  for (let row = 1; row <= cases.length; row++) {
    sheet[`C${row}`] = { t: "n", f: `NETWORKDAYS(A${row},B${row})` };
    sheet[`D${row}`] = { t: "n", f: `NETWORKDAYS.INTL(A${row},B${row})` };
  }
  sheet.E1 = { t: "n", f: "_xlfngnumeric.NETWORKDAYS(0,10)" };
  sheet["!ref"] = `A1:E${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Calendar");
  source.Workbook = { WBProps: { date1904: dateSystem === "1904" } };
  const input = await readXlsx(new Uint8Array(write(source, { type: "buffer", bookType: "xlsx" })), context);
  expect(input.sheets[0]!.cells.filter(cell => cell.formula).every(cell => cell.value.kind === "blank")).toBe(true);
  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(input, context, true), [], context);
  const saved = await readXlsx(bytes, context);
  const exported = read(bytes, { xlfn: true }).Sheets.Calendar!;
  expect(exported.E1).toMatchObject({ f: sheet.E1.f, t: "e", v: 36 });
  for (let row = 1; row <= cases.length; row++) {
    expect(exported[`C${row}`]!.f).toBe(sheet[`C${row}`]!.f);
    expect(exported[`D${row}`]!.f).toBe(sheet[`D${row}`]!.f);
  }
  expect(saved.dateSystem).toBe(dateSystem);
  for (const cell of input.sheets[0]!.cells) {
    const result = cell.column === 4 ? "#NUM!" : cases[cell.row]![2];
    const value: CellValue = cell.formula
      ? typeof result === "number" ? { kind: "number", value: result } : { kind: "error", value: result }
      : cell.value;
    expect(saved.sheets[0]!.cells.find(other => other.row === cell.row && other.column === cell.column))
      .toMatchObject({ row: cell.row, column: cell.column, value,
        ...(cell.formula ? { formula: cell.formula, cachedResult: value, formulaDirty: false } : {}) });
  }
});
