import { expect, it } from "vitest";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Excel caches: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// FINANCIAL/PRICE_YIELD.xlsx, H2:H6, H8:H12, H27:H31.
const cases = [
  [43891, 47543, .04, .05, 155, 1, 2, 126.04349401555694],
  [43891, 47543, .04, .05, 155, 2, 2, 125.77032071441235],
  [43891, 47543, .04, .05, 155, 1, 0, 126.04349401555696],
  [43891, 47543, .06, .07, 130, 1, 0, 108.22689722310892],
  [43891, 47543, .05, .065, 15, 1, 1, 43.935041646613442],
  [43891, 47543, .06, .07, 23, 1, 3, 53.833522964694119],
  [43891, 51210, .06, .07876, 1000, 1, 4, 278.38557902933076],
  [43891, 47543, .06, .07, 130, 2, 0, 107.97077488197409],
  [43891, 47543, .05, .065, 15, 2, 1, 44.260434120705149],
  [43891, 47543, .06, .07, 23, 2, 3, 54.196225247785335],
  [43891, 51210, .06, .07876, 1000, 2, 4, 272.65197825055986],
  [43891, 47552, .06, .07, 130, 1, 0, 108.1838495987657],
  [45748, 46825, .2, .3, 15, 1, 1, 42.702006194174814],
  [45748, 46825, .22, .12, 15, 1, 2, 62.736929069290866],
  [45748, 46825, .05, .065, 15, 1, 3, 25.484095435031719],
  [45748, 46825, .05, .065, 15, 1, 4, 25.491038294752322]
] as const;

function workbook(): Workbook {
  return { sheets: [{ id: "s", name: "Finance", cells: cases.flatMap((values, row) => [
    ...values.slice(0, 7).map((value, column) => ({ row, column, value: { kind: "number" as const, value } })),
    { row, column: 7, formula: `=PRICE(A${row + 1},B${row + 1},C${row + 1},D${row + 1},E${row + 1},F${row + 1},G${row + 1})`, value: { kind: "blank" } },
    { row, column: 8, formula: `=YIELD(A${row + 1},B${row + 1},C${row + 1},H${row + 1},E${row + 1},F${row + 1},G${row + 1})`, value: { kind: "blank" } }
  ]) }] };
}

it.each(cases)("prices settlement %s, maturity %s, rate %s, yield %s, redemption %s, frequency %s, basis %s", (...values) => {
  const formula = `=PRICE(${values.slice(0, 7).join(",")})`;
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Finance", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]).toMatchObject({ formula, value: { kind: "number", value: expect.closeTo(values[7], 10) } });
});

it.each([1, 2, 4])("discounts whole coupon periods at frequency %s", frequency => {
  for (const yieldRate of [0, .05, .5]) {
    const count = 10 * frequency;
    let expected = 155 / (1 + yieldRate / frequency) ** count;
    for (let period = 1; period <= count; period++) expected += 4 / frequency / (1 + yieldRate / frequency) ** period;
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Finance", cells: [
      { row: 0, column: 0, formula: `=PRICE(43891,47543,.04,${yieldRate},155,${frequency},2)`, value: { kind: "blank" } }
    ] }] }, context, true);
    expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: expect.closeTo(expected, 10) });
  }
});

it.each([
  ["PRICE(43891,44256,.04,.05,155,1,2)", 159 / (1 + .05 * 365 / 360)],
  ["PRICE(43892,44256,.04,.05,155,1,2)", 159 / (1 + .05 * 364 / 360) - 4 / 360],
  ["PRICE(43891,44256,.04,0,155,1,2)", 159],
  ["YIELD(43892,44256,.04,PRICE(43892,44256,.04,.05,155,1,2),155,1,2)", .05],
  ["COUPDAYBS(43891,47543,1,2)", 0],
  ["COUPDAYS(43891,47543,1,2)", 360],
  ["COUPDAYSNC(43891,47543,1,2)", 365],
  ["COUPDAYS(43891,47543,2,2)", 180],
  ["COUPDAYSNC(43891,47543,2,2)", 184],
  ["DURATION(43891,47543,0,.05,1,2)", 9 + 365 / 360],
  ["MDURATION(43891,47543,0,.05,1,2)", (9 + 365 / 360) / 1.05]
] as const)("preserves the separate coupon convention in %s", (formula, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Finance", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: expect.closeTo(expected, 10) });
});

it("preserves inputs, live PRICE/YIELD formulas, and recalculated caches through XLSX", async () => {
  const original = workbook();
  const input = await readXlsx(await createXlsxWriter("2008")(original, [], context), context);
  const calculated = recalculateWorkbook(input, context, true);
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  const saved = await readXlsx(bytes, context);
  const worksheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
  const cells = worksheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
  for (const [row, values] of cases.entries()) {
    for (let column = 0; column < 7; column++) {
      expect(saved.sheets[0]!.cells.find(cell => cell.row === row && cell.column === column)!.value).toEqual({ kind: "number", value: values[column] });
    }
    for (const [column, letter, expected] of [[7, "H", values[7]], [8, "I", values[3]]] as const) {
      const source = original.sheets[0]!.cells.find(cell => cell.row === row && cell.column === column)!;
      const xml = cells.find(node => node.attributes.some(attr => attr.localName === "r" && attr.value === `${letter}${row + 1}`))!;
      expect(xml.children.find(node => node.localName === "f")!.text.toUpperCase()).toBe(source.formula!.slice(1));
      expect(Number(xml.children.find(node => node.localName === "v")!.text)).toBeCloseTo(expected, 10);
      const value = { kind: "number", value: expect.closeTo(expected, 10) };
      expect(saved.sheets[0]!.cells.find(cell => cell.row === row && cell.column === column)).toMatchObject({ value, cachedResult: value });
    }
  }
});
