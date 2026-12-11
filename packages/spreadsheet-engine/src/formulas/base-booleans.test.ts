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
// xlsx/tests/calc_tests/MATH_AND_TRIGONOMETRY/BASE_DECIMAL.xlsx,
// BASE!D53/E55/D104/E104 and issue_1610!D6.
it.each([
  ['=BASE(TRUE,2)', 'string', '1'],
  ['=BASE(FALSE,2)', 'string', '0'],
  ['=BASE(TRUE,2,4)', 'string', '0001'],
  ['=BASE(5,2,TRUE)', 'string', '101'],
  ['=BASE(5,2,FALSE)', 'string', '101'],
  ['=BASE(5,2,5)', 'string', '00101'],
  ['=BASE(5,2,0)', 'string', '101'],
  ['=BASE(5,2,1)', 'string', '101'],
  ['=BASE("255","16","4")', 'string', '00FF'],
  ['=BASE("TRUE",2)', 'error', '#VALUE!'],
  ['=BASE("FALSE",2)', 'error', '#VALUE!'],
  ['=BASE(5,2,"TRUE")', 'error', '#VALUE!'],
  ['=BASE(5,2,"FALSE")', 'error', '#VALUE!'],
  ['=BASE(5,TRUE)', 'error', '#NUM!'],
  ['=BASE(NA(),2)', 'error', '#N/A'],
  ['=BASE(5,2,NA())', 'error', '#N/A'],
  ['=BASE(255.9,16.9,4.9)', 'string', '00FF'],
  ['=BASE(5,2,255)', 'string', '101'.padStart(255, '0')],
  ['=BASE(5,2,256)', 'error', '#NUM!'],
  ['=BASE(5,2,-1)', 'error', '#NUM!'],
  ['=BASE(-1,2)', 'error', '#NUM!'],
  ['=BASE(2^53,2)', 'error', '#NUM!'],
  ['=BASE(2^53-1,2)', 'string', '1'.repeat(53)],
  ['=DEC2BIN(TRUE)', 'error', '#VALUE!'],
  ['=DEC2BIN(5,TRUE)', 'error', '#VALUE!'],
  ['=DEC2HEX(FALSE)', 'error', '#VALUE!'],
  ['=BIN2DEC(TRUE)', 'error', '#VALUE!'],
  ['=DEC2BIN(5,1)', 'error', '#NUM!'],
  ['=DEC2BIN(5,5)', 'string', '00101']
] as const)("evaluates %s", (formula, kind, value) => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind, value });
});

it("recalculates uncached BASE formulas while preserving XLSX formulas and boolean inputs", async () => {
  const input = await readFile(new URL("./fixtures/base-booleans.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(4);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });
  const output = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const before = read(input, { sheetStubs: true }).Sheets[book.sheets[0]!.name]!;
  const after = read(output).Sheets[book.sheets[0]!.name]!;
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!")) continue;
    if (cell.f) expect(after[address]!.f).toBe(cell.f);
    else expect(after[address]).toMatchObject({ t: cell.t, v: cell.v });
  }
  for (const [address, value] of [['D2', '1'], ['D3', '0'], ['D4', '101'], ['D5', '00101']] as const) {
    expect(after[address]).toMatchObject({ t: 's', v: value });
  }
});
