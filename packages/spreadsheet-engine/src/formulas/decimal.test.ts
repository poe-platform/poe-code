import { readFile } from "node:fs/promises";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// MATH_AND_TRIGONOMETRY/BASE_DECIMAL.xlsx, DECIMAL and issue_1615/1616/1617/1618.
it.each([
  ['DECIMAL("1111111111",2)', 1023],
  ['DECIMAL("10011010010",2)', 1234],
  ['DECIMAL("1FFFFFFFFFFFFF",16)', 9007199254740991],
  ['DECIMAL("20000000000000",16)', 9007199254740992],
  [`DECIMAL("${"1".repeat(53)}",2)`, 9007199254740991],
  [`DECIMAL("${"0".repeat(254)}1",2)`, 1],
  [`DECIMAL("${"0".repeat(255)}1",2)`, "#VALUE!"],
  ['DECIMAL("FF",16)', 255],
  ['DECIMAL("fF",16)', 255],
  ['DECIMAL("ZZ",36)', 1295],
  ['DECIMAL("1E1",16)', 481],
  ['DECIMAL("10",2.9)', 2],
  ['DECIMAL("10",36.9)', 36],
  ['DECIMAL("10",1.9)', "#NUM!"],
  ['DECIMAL("10",37)', "#NUM!"],
  ['DECIMAL("10",0)', "#NUM!"],
  ['DECIMAL("10","sixteen")', "#VALUE!"],
  ['DECIMAL("10","16")', 16],
  ['DECIMAL("10",#DIV/0!)', "#DIV/0!"],
  ['DECIMAL(#N/A,2)', "#N/A"],
  ['DECIMAL(101,2)', 5],
  ['DECIMAL(TRUE,36)', 1389110],
  ['DECIMAL(FALSE,36)', 25689038],
  ['DECIMAL("",2)', 0],
  ['DECIMAL(,2)', 0],
  ['DECIMAL("   10",2)', 2],
  ['DECIMAL("10 ",2)', "#NUM!"],
  ['DECIMAL("-10",2)', "#NUM!"],
  ['DECIMAL("+10",2)', "#NUM!"],
  ['DECIMAL("2",2)', "#NUM!"],
  ['DECIMAL("G",16)', "#NUM!"],
  ['DECIMAL("1.5",10)', "#NUM!"],
  ['DECIMAL("0xFF",16)', "#NUM!"],
  ['DECIMAL("ß",36)', "#NUM!"],
  ['DECIMAL("10000000000000000",16)', 18446744073709551616],
  [`DECIMAL("${"Z".repeat(255)}",36)`, "#NUM!"],
  ['BIN2DEC("1111111111")', -1],
  ['BIN2DEC("10011010010")', "#NUM!"],
  ['HEX2DEC("FFFFFFFFFF")', -1],
  ['HEX2DEC("1FFFFFFFFFFFFF")', "#NUM!"],
  ['OCT2DEC("7777777777")', -1],
  ['DEC2HEX(-1)', "FFFFFFFFFF"]
] as const)("evaluates %s with function-specific radix rules", (expression, expected) => {
  const formula = `=${expression}`;
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]).toMatchObject({ formula, value: {
    kind: typeof expected === "number" ? "number" : expected.startsWith("#") ? "error" : "string",
    value: expected
  } });
});

it("recalculates uncached DECIMAL formulas and preserves typed inputs, formulas, and XLSX caches", async () => {
  const book = await readXlsx(await readFile(new URL("./fixtures/decimal.xlsx", import.meta.url)), context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(6);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });

  const calculated = recalculateWorkbook(book, context, true);
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  const saved = await readXlsx(bytes, context);
  const worksheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
  const cells = worksheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
  const expected = [1023, 1234, 9007199254740991, 1, "#VALUE!", 255];
  for (const cell of book.sheets[0]!.cells) {
    const value = expected[cell.row - 1]!;
    const result = cell.formula ? { kind: typeof value === "number" ? "number" : "error", value } : cell.value;
    expect(calculated.sheets[0]!.cells.find(item => item.row === cell.row && item.column === cell.column))
      .toMatchObject({ value: result });
    expect(saved.sheets[0]!.cells.find(item => item.row === cell.row && item.column === cell.column))
      .toMatchObject({ value: result, ...(cell.formula ? { formula: cell.formula, cachedResult: result, formulaDirty: false } : {}) });
    if (!cell.formula) continue;
    const xml = cells.find(node => node.attributes.some(attr => attr.localName === "r" && attr.value === `C${cell.row + 1}`))!;
    expect(xml.children.find(node => node.localName === "f")!.text.toUpperCase()).toBe(`_XLFN.${cell.formula.slice(1).toUpperCase()}`);
    expect(xml.children.find(node => node.localName === "v")!.text).toBe(String(value));
    if (typeof value === "string") expect(xml.attributes).toContainEqual(expect.objectContaining({ localName: "t", value: "e" }));
  }
});
