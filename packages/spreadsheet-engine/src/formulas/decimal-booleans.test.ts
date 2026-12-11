import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Excel caches: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/MATH_AND_TRIGONOMETRY/BASE_DECIMAL.xlsx, DECIMAL!C47/C48/C77.
it.each([
  ['=DECIMAL(TRUE,36)', 'number', 1389110],
  ['=DECIMAL(FALSE,36)', 'number', 25689038],
  ['=DECIMAL(TRUE(),36)', 'number', 1389110],
  ['=DECIMAL(FALSE(),36)', 'number', 25689038],
  ['=DECIMAL("TRUE",36)', 'number', 1389110],
  ['=DECIMAL("FALSE",36)', 'number', 25689038],
  ['=DECIMAL(TRUE,30)', 'error', '#NUM!'],
  ['=DECIMAL(FALSE,28)', 'error', '#NUM!'],
  ['=DECIMAL(TRUE,2)', 'error', '#NUM!'],
  ['=DECIMAL(FALSE,16)', 'error', '#NUM!'],
  ['=DECIMAL(TRUE,1)', 'error', '#NUM!'],
  ['=DECIMAL(FALSE,37)', 'error', '#NUM!'],
  ['=DECIMAL(NA(),36)', 'error', '#N/A'],
  ['=DECIMAL(TRUE,NA())', 'error', '#N/A'],
  ['=DECIMAL("FF",16)', 'number', 255],
  ['=DECIMAL(101,2)', 'number', 5],
  ['=BIN2DEC(TRUE)', 'error', '#VALUE!'],
  ['=BIN2DEC(FALSE)', 'error', '#VALUE!'],
  ['=HEX2DEC(TRUE)', 'error', '#VALUE!'],
  ['=HEX2DEC(FALSE)', 'error', '#VALUE!'],
  ['=BIN2DEC("101")', 'number', 5],
  ['=HEX2DEC("FF")', 'number', 255]
] as const)("evaluates %s", (formula, kind, value) => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind, value });
});

it("recalculates uncached DECIMAL formulas while preserving XLSX formulas and typed inputs", async () => {
  const input = await readFile(new URL("./fixtures/decimal-booleans.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(4);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });
  const output = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const before = read(input, { sheetStubs: true }).Sheets.Checks!;
  const after = read(output).Sheets.Checks!;
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!")) continue;
    if (cell.f) expect(after[address]!.f).toBe(cell.f);
    else expect(after[address]).toMatchObject({ t: cell.t, v: cell.v });
  }
  for (const [address, value] of [['C2', 1389110], ['C3', 25689038], ['C4', 1389110], ['C5', 25689038]] as const) {
    expect(after[address]).toMatchObject({ t: 'n', v: value });
  }
  expect(after.A2).toMatchObject({ t: 'b', v: true });
  expect(after.A3).toMatchObject({ t: 'b', v: false });
  expect(after.A4).toMatchObject({ t: 's', v: 'TRUE' });
  expect(after.A5).toMatchObject({ t: 's', v: 'FALSE' });
});
