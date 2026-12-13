import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { CellValue, Workbook } from "@poe-code/spreadsheet-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";
import { setCellText } from "../workbook/updates/index.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Saved Microsoft Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/TEXT/TEXTBEFORE_TEXTAFTER.xlsx, G14/I14 through G17/I17.
// Positive fractions truncate; negative fractions round down, rather than toward zero.
it.each([
  [-1.2, "123 ", " 456 the 891"],
  [-1.6, "123 ", " 456 the 891"],
  [-1, "123 the 456 ", " 891"],
  [1.2, "123 ", " 456 the 891"],
  [1.6, "123 ", " 456 the 891"]
] as const)("selects the Excel occurrence for %s", (instance, before, after) => {
  const book: Workbook = { sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula: `=EXCEL.TEXTBEFORE("123 the 456 the 891","the",${instance},1,0,1/0)`, value: { kind: "blank" } },
    { row: 0, column: 1, formula: `=EXCEL.TEXTAFTER("123 the 456 the 891","the",${instance},1,0,1/0)`, value: { kind: "blank" } }
  ] }] };
  expect(recalculateWorkbook(book, context, true).sheets[0]!.cells.map(cell => cell.value))
    .toEqual([{ kind: "string", value: before }, { kind: "string", value: after }]);
});

it.each<[string, CellValue]>([
  ['TEXTBEFORE("a-b-c","-",-1.2)', { kind: "string", value: "a-b" }],
  ['TEXTAFTER("a-b-c","-",-1.6)', { kind: "string", value: "c" }],
  ['EXCEL.TEXTBEFORE("a-b-c","-",-2.2,0,0,7)', { kind: "number", value: 7 }],
  ['EXCEL.TEXTAFTER("a-b-c","-",-2.2,0,0,1/0)', { kind: "error", value: "#DIV/0!" }],
  ['EXCEL.TEXTBEFORE("a-b-c","",-1.2)', { kind: "string", value: "a-b-c" }],
  ['EXCEL.TEXTAFTER("","",-1.6)', { kind: "string", value: "" }],
  ['EXCEL.TEXTBEFORE("a-b-c","-",0.5)', { kind: "error", value: "#VALUE!" }]
])("preserves native conversion and boundary behavior for %s", (formula, expected) => {
  const book: Workbook = { sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] };
  expect(recalculateWorkbook(book, context, true).sheets[0]!.cells[0]!.value).toEqual(expected);
});

// The original workbook is unchanged (SHA-256
// 4dfaea426edbb51657a853c3090735cf0a4276fc581913e47f328a6cf51af863).
// The reduced workbook retains the four failures and exact/positive controls.
it.each([
  ["text-negative-instance.xlsx", {
    B2: "123 ", B3: " 456 the 891", B4: "123 ", B5: " 456 the 891",
    B6: "123 the 456 ", B7: " 891", B8: "123 ", B9: " 456 the 891"
  }],
  ["text-boundary-excel.xlsx", {
    G14: " 456 the 891", I14: "123 ", G15: " 456 the 891", I15: "123 ",
    G16: " 456 the 891", I16: "123 ", G17: " 456 the 891", I17: "123 "
  }]
] as const)("recalculates %s with typed caches and retained formulas", async (fixture, expected) => {
  const input = await readFile(new URL(`./fixtures/${fixture}`, import.meta.url));
  const original = read(input, { sheetStubs: true });
  const source = original.Sheets[original.SheetNames[0]!]!;
  const book = await readXlsx(input, context);
  const calculated = recalculateWorkbook(book, context, true);
  const output = await createXlsxWriter("2008")(calculated, [], context);
  const saved = read(output).Sheets[book.sheets[0]!.name]!;
  for (const [address, value] of Object.entries(expected)) {
    expect(saved[address], address).toMatchObject({ t: "s", v: value });
    expect(saved[address]!.f).toEqual(expect.any(String));
  }
  for (const [address, cell] of Object.entries(source)) {
    if (address.startsWith("!")) continue;
    if (!cell.f && cell.v !== undefined) expect(saved[address], address).toMatchObject({ t: cell.t, v: cell.v });
  }
  expect(calculated.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.formula))
    .toEqual(book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.formula));
  const restored = await readXlsx(output, context);
  for (const cell of calculated.sheets[0]!.cells.filter(cell => cell.formula)) {
    expect(restored.sheets[0]!.cells.find(other => other.row === cell.row && other.column === cell.column))
      .toMatchObject({ formula: cell.formula, value: cell.value, cachedResult: cell.value, formulaDirty: false });
  }
  if (fixture === "text-boundary-excel.xlsx") {
    const updated = setCellText(restored, { sheet: restored.sheets[0]!.id,
      startRow: 15, endRow: 15, startColumn: 0, endColumn: 0 }, "one the two the three the four", context);
    const changed = recalculateWorkbook(updated, context);
    const changedOutput = read(await createXlsxWriter("2008")(changed, [], context)).Sheets[book.sheets[0]!.name]!;
    expect(changedOutput.G16).toMatchObject({ t: "s", v: " three the four", f: saved.G16!.f });
    expect(changedOutput.I16).toMatchObject({ t: "s", v: "one the two ", f: saved.I16!.f });
  }
});
