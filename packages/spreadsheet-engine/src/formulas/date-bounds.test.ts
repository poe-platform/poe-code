import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { CellValue, Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Excel caches: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/DATE_AND_TIME/DATE.xlsx, Sheet1!D16:D39 (selected cases).
const cases = [
  [0, 0, 0, "#NUM!"], [1900, 0, 1, "#NUM!"], [1900, -1, 1, "#NUM!"],
  [9999, 12, 32, "#NUM!"], [9999, 12, 31, 2958465], [1900, 1, 1, 1],
  [2026, 0, 17, 46008], [2026, 8, 0, 46234], [2025, 13, 1, 46023],
  [2025, 25, 1, 46388], [2025, 0, 0, 45626], [2025, 12, 32, 46023],
  [2025, 1, -1, 45656], [2025, 1, 400, 46057],
  [1900, 1, 0, 0], [1900, 1, -1, "#NUM!"], [9999, 13, 1, "#NUM!"]
] as const;

it.each(cases)("bounds normalized DATE(%s,%s,%s)", (year, month, day, value) => {
  const book: Workbook = { dateSystem: "1900", sheets: [{ id: "s", name: "Dates", cells: [
    { row: 0, column: 0, formula: `=DATE(${year},${month},${day})`, value: { kind: "blank" } }
  ] }] };
  expect(recalculateWorkbook(book, context, true).sheets[0]!.cells[0]!.value)
    .toEqual({ kind: typeof value === "number" ? "number" : "error", value });
});

it.each([
  ["=DATE(1904,1,1)", 0], ["=DATE(1904,1,0)", -1], ["=DATE(1900,1,-1)", "#NUM!"],
  ["=DATE(9999,12,31)", 2957003], ["=DATE(9999,12,32)", "#NUM!"]
] as const)("uses the 1904 calendar bounds for %s", (formula, value) => {
  const book: Workbook = { dateSystem: "1904", sheets: [{ id: "s", name: "Dates", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" } }
  ] }] };
  expect(recalculateWorkbook(book, context, true).sheets[0]!.cells[0]!.value)
    .toEqual({ kind: typeof value === "number" ? "number" : "error", value });
});

it("saves DATE errors, valid serials, and dependent results while preserving formulas and input types", async () => {
  const rows: { inputs: CellValue[]; expected: number | string }[] = cases.map(([year, month, day, expected]) => ({
    inputs: [year, month, day].map(value => ({ kind: "number", value })), expected
  }));
  rows.push(
    { inputs: [{ kind: "string", value: "9999" }, { kind: "number", value: 12 }, { kind: "number", value: 32 }], expected: "#NUM!" },
    { inputs: [{ kind: "number", value: 2025 }, { kind: "boolean", value: true }, { kind: "boolean", value: false }], expected: 45657 }
  );
  const book: Workbook = { dateSystem: "1900", sheets: [{ id: "s", name: "Dates", cells: rows.flatMap(({ inputs }, row) => [
    ...inputs.map((value, column) => ({ row, column, value })),
    { row, column: 3, formula: `=DATE(A${row + 1},B${row + 1},C${row + 1})`, value: { kind: "blank" as const } },
    { row, column: 4, formula: `=D${row + 1}+1`, value: { kind: "blank" as const } },
    { row, column: 5, formula: `=ISERROR(D${row + 1})`, value: { kind: "blank" as const } }
  ]) }] };
  const input = await createXlsxWriter("2008")(book, [], context);
  const imported = await readXlsx(input, context);
  const output = await createXlsxWriter("2008")(recalculateWorkbook(imported, context, true), [], context);
  const before = read(input, { sheetStubs: true }).Sheets.Dates!;
  const after = read(output).Sheets.Dates!;
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!")) continue;
    if (cell.f) expect(after[address]!.f).toBe(cell.f);
    else expect(after[address]).toMatchObject({ t: cell.t, v: cell.v });
  }
  rows.forEach(({ expected }, row) => {
    const invalid = typeof expected !== "number";
    expect(after[`D${row + 1}`]).toMatchObject({ t: invalid ? "e" : "n", v: invalid ? 36 : expected });
    expect(after[`E${row + 1}`]).toMatchObject({ t: invalid ? "e" : "n", v: typeof expected === "number" ? expected + 1 : 36 });
    expect(after[`F${row + 1}`]).toMatchObject({ t: "b", v: invalid });
  });
});

it("recalculates uncached DATE formulas from XLSX", async () => {
  const input = await readFile(new URL("./fixtures/date-bounds.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(5);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });
  const output = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const before = read(input, { sheetStubs: true }).Sheets.Checks!;
  const after = read(output).Sheets.Checks!;
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!")) continue;
    if (cell.f) expect(after[address]!.f).toBe(cell.f);
    else expect(after[address]).toMatchObject({ t: cell.t, v: cell.v });
  }
  for (const address of ["D2", "D3", "D4"]) expect(after[address]).toMatchObject({ t: "e", v: 36 });
  expect(after.D5).toMatchObject({ t: "n", v: 2958465 });
  expect(after.D6).toMatchObject({ t: "n", v: 1 });
});
