import { expect, it } from "vitest";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = { own() {}, signal: new AbortController().signal,
  limits: defaultSsconvertLimits, environment: { env: {}, locale: "C", timezone: "UTC" } };

const cases = [
  ["ISOMITTED(0)", false],
  ["ISOMITTED(FALSE)", false],
  ['ISOMITTED("")', false],
  ["ISOMITTED(A4)", false],
  ["ISOMITTED(A1:A3)", false],
  ["ISOMITTED({1,2,3})", false],
  ["ISOMITTED({1;2;3})", false],
  ["ISOMITTED(1/0)", false],
  ["LAMBDA(x,y,ISOMITTED(y))(1,)", true],
  ["LAMBDA(x,y,ISOMITTED(x))(,1)", true],
  ["LAMBDA(x,y,ISOMITTED((y)))(1,)", true],
  ["LAMBDA(x,y,ISOMITTED(y))(1,0)", false],
  ["LAMBDA(x,y,ISOMITTED(y))(1,FALSE)", false],
  ['LAMBDA(x,y,ISOMITTED(y))(1,"")', false],
  ["LAMBDA(x,y,ISOMITTED(y))(1,A4)", false],
  ["LAMBDA(x,y,ISOMITTED(y))(1,A1:A3)", false],
  ["LAMBDA(x,y,ISOMITTED(y))(1,{1,2,3})", false],
  ["LAMBDA(x,y,LAMBDA(y,ISOMITTED(y))(0))(1,)", false],
  ["LAMBDA(x,y,LAMBDA(z,ISOMITTED(y))(0))(1,)", true],
  ["LAMBDA(x,y,LET(y,A4,ISOMITTED(y)))(1,)", false],
  ["LET(y,0,LAMBDA(x,y,ISOMITTED(y))(1,))", true],
  ["LAMBDA(x,y,ISOMITTED(y+0))(1,)", false]
] as const;

function workbook(formula: string): Workbook {
  return { sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 1, column: 0, formula: "=1+1", value: { kind: "blank" } },
    { row: 2, column: 0, formula: "=NA()", value: { kind: "blank" } },
    { row: 0, column: 2, formula: "=" + formula, value: { kind: "blank" } }
  ] }] };
}

it.each(cases)("recognizes omission without coercing supplied values: %s", (formula, expected) => {
  const result = recalculateWorkbook(workbook(formula), context, true);
  expect(result.sheets[0]!.cells[2]!.value).toEqual({ kind: "boolean", value: expected });
});

it("uses the omission control in a live LAMBDA branch", () => {
  const formula = 'LAMBDA(x,y,IF(ISOMITTED(y),"Missing second argument",x+y))(1,)';
  expect(recalculateWorkbook(workbook(formula), context, true).sheets[0]!.cells[2]!.value)
    .toEqual({ kind: "string", value: "Missing second argument" });
});

it.each(["ISOMITTED()", "ISOMITTED(1,2)"])("rejects invalid arity: %s", formula => {
  expect(recalculateWorkbook(workbook(formula), context, true).sheets[0]!.cells[2]!.value)
    .toEqual({ kind: "error", value: "#VALUE!" });
});

it("preserves live formulas and Boolean XLSX caches, including array formula bounds", async () => {
  const book: Workbook = { sheets: [{ id: "s", name: "Sheet1", cells: cases.map(([formula], row) => ({
    row, column: 2, formula: "=" + formula, value: { kind: "blank" as const },
    ...(row === 5 ? { formulaGroup: "array" } : {})
  })), formulaGroups: [{ id: "array", kind: "array", expression: "=ISOMITTED({1,2,3})",
    range: { startRow: 5, endRow: 5, startColumn: 2, endColumn: 2 } }] }] };
  const imported = await readXlsx(await createXlsxWriter("2008")(book, [], context), context);
  const calculated = recalculateWorkbook(imported, context, true);
  expect(calculated.sheets[0]!.cells.map(cell => cell.value))
    .toEqual(cases.map(([, value]) => ({ kind: "boolean", value })));
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  const saved = await readXlsx(bytes, context);
  expect(saved.sheets[0]!.cells.map(cell => cell.formula)).toEqual(imported.sheets[0]!.cells.map(cell => cell.formula));
  expect(saved.sheets[0]!.formulaGroups).toEqual(imported.sheets[0]!.formulaGroups);
  const xml = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
  const cells = xml.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
  expect(cells.map(cell => cell.attributes.find(attribute => attribute.localName === "t")?.value)).toEqual(cases.map(() => "b"));
  expect(cells.map(cell => cell.children.find(node => node.localName === "v")!.text))
    .toEqual(cases.map(([, value]) => value ? "1" : "0"));
  expect(cells.every(cell => cell.children.find(node => node.localName === "f")!.text.includes("_xlfn.ISOMITTED("))).toBe(true);
  const changed = { ...saved, sheets: saved.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
    cell.row === 8 ? { ...cell, formula: "=LAMBDA(x,y,ISOMITTED(y))(1,A4)" } : cell) })) };
  expect(recalculateWorkbook(changed, context, true).sheets[0]!.cells[8]!.value)
    .toEqual({ kind: "boolean", value: false });
});
