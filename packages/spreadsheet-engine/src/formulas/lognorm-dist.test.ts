import { readFile } from "node:fs/promises";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import type { CellValue, Workbook } from "@poe-code/spreadsheet-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { excelGrammar, gnumericGrammar, odfGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 1, operations: 10000 }
};

// Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/STATISTICAL/LOGNORM.xlsx, LOGNORM.DIST LOGNORM.INV!E19/E27/E28.
const cases = [
  ["_xlfn.LOGNORM.DIST(0,0,1,TRUE)", "#NUM!"],
  ["_xlfn.LOGNORM.DIST(-1,0,1,TRUE)", "#NUM!"],
  ["_xlfn.LOGNORM.DIST(0,0,1,FALSE)", "#NUM!"],
  ["_xlfn.LOGNORM.DIST(-1,0,1,FALSE)", "#NUM!"],
  ["IFERROR(_xlfn.LOGNORM.DIST(0,0,1,TRUE),99)", 99],
  ["_xlfn.LOGNORM.DIST(1,0,1,TRUE)", 0.5],
  ["_xlfn.LOGNORM.DIST(1,0,1,FALSE)", 0.3989422804014327],
  ["_xlfn.LOGNORM.DIST(1,-1,1,TRUE)", 0.8413447460685429],
  ["_xlfn.LOGNORM.DIST(1,-1,1,FALSE)", 0.24197072451914337],
  ["_xlfn.LOGNORM.DIST(1,1,1,TRUE)", 0.15865525393145707],
  ["_xlfn.LOGNORM.DIST(1,0,0,TRUE)", "#NUM!"],
  ["_xlfn.LOGNORM.DIST(1,-1,-1,FALSE)", "#NUM!"],
  ['_xlfn.LOGNORM.DIST("0",0,1,TRUE)', "#NUM!"],
  ['_xlfn.LOGNORM.DIST("bad",0,1,TRUE)', "#VALUE!"],
  ["_xlfn.LOGNORM.DIST(1,#N/A,1,TRUE)", "#N/A"],
  ["_xlfn.LOGNORM.DIST(1,0,1,#DIV/0!)", "#DIV/0!"],
  ["_xlfn.LOGNORM.DIST(0,0,1,1=1)", "#NUM!"],
  ["_xlfn.LOGNORM.DIST(1,0,1,1=0)", 0.3989422804014327],
  ["LOGNORM.DIST(0,0,1,TRUE)", "#NUM!"],
  ["_xlfngnumeric.R.PLNORM(0,0,1)", 0],
  ["_xlfngnumeric.R.PLNORM(-1,-1,1)", 0],
  ["_xlfngnumeric.R.DLNORM(0,0,1)", 0],
  ["_xlfngnumeric.R.DLNORM(-1,-1,1)", 0],
  ["of:=COM.MICROSOFT.LOGNORM.DIST(0;0;1;TRUE())", "#NUM!"],
  ["of:=COM.MICROSOFT.LOGNORM.DIST(-1;0;1;FALSE())", "#NUM!"],
  ["of:=COM.MICROSOFT.LOGNORM.DIST(1;-1;1;FALSE())", 0.24197072451914337]
] as const;

it.each(cases)("evaluates lognormal domains without changing native R behavior: %s", (source, expected) => {
  const odf = source.startsWith("of:=");
  const parsed = parseExpression(odf ? source : `=${source}`, {
    grammar: odf ? odfGrammar : excelGrammar, position: { sheet: "s", row: 0, column: 0 }
  });
  if (!parsed.ok) throw new Error("Invalid test formula");
  const formula = serializeExpression(parsed.document, gnumericGrammar, false);
  const calculated = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(calculated.sheets[0]!.cells[0]!.value).toEqual(typeof expected === "number"
    ? { kind: "number", value: expect.closeTo(expected, 13) } : { kind: "error", value: expected });
});

it.each(["2006", "2008"] as const)("recalculates XLSX %s lognormal errors while preserving formulas and input types", async version => {
  const inputs: CellValue[] = [
    { kind: "number", value: 0 }, { kind: "number", value: -1 }, { kind: "number", value: 1 },
    { kind: "boolean", value: true }, { kind: "boolean", value: false }, { kind: "string", value: "0" }
  ];
  const formulas = [
    ["LOGNORM.DIST(A1,0,1,A4)", "#NUM!"],
    ["LOGNORM.DIST(A2,0,1,A4)", "#NUM!"],
    ["LOGNORM.DIST(A1,0,1,A5)", "#NUM!"],
    ["LOGNORM.DIST(A3,0,1,A4)", 0.5],
    ["LOGNORM.DIST(A3,0,1,A5)", 0.3989422804014327],
    ["IFERROR(B1,99)", 99],
    ["LOGNORM.DIST(A6,0,1,A4)", "#NUM!"],
    ["LOGNORM.DIST(A3,A2,1,A5)", 0.24197072451914337],
    ["ERROR.TYPE(B1)", 6]
  ] as const;
  const book: Workbook = { sheets: [{ id: "s", name: "Checks", cells: [
    ...inputs.map((value, row) => ({ row, column: 0, value })),
    ...formulas.map(([formula], row) => ({ row, column: 1, formula: `=${formula}`, value: { kind: "blank" as const } }))
  ] }] };
  const imported = await readXlsx(await createXlsxWriter(version)(book, [], context), context);
  const original = structuredClone(imported);
  const calculated = recalculateWorkbook(imported, context, true);
  const saved = await readXlsx(await createXlsxWriter(version)(calculated, [], context), context);
  expect(imported).toEqual(original);
  for (const result of [calculated, saved]) {
    for (const [row, [formula, expected]] of formulas.entries()) {
      const value = typeof expected === "number"
        ? { kind: "number", value: expect.closeTo(expected, 13) } : { kind: "error", value: expected };
      expect(result.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 1), formula)
        .toMatchObject({ formula: `=${formula}`, value, cachedResult: value, formulaDirty: false });
    }
    expect(result.sheets[0]!.cells.filter(cell => cell.column === 0).map(cell => cell.value)).toEqual(inputs);
  }
});

it("recalculates the reduced Excel workbook and exports live standard formulas with typed results", async () => {
  const input = await readFile(new URL("./fixtures/lognorm-domain.xlsx", import.meta.url));
  const imported = await readXlsx(input, context);
  expect(imported.sheets[0]!.cells).toHaveLength(6);
  for (const cell of imported.sheets[0]!.cells) expect(cell.value).toEqual({ kind: "blank" });
  const calculated = recalculateWorkbook(imported, context, true);
  const output = await createXlsxWriter("2008")(calculated, [], context);
  const xml = parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("xl/worksheets/sheet1.xml")));
  const cells = xml.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
  for (const [row, expected] of ["#NUM!", "#NUM!", "#NUM!", 0.5, 0.3989422804014327, 99].entries()) {
    const value = typeof expected === "number"
      ? { kind: "number", value: expect.closeTo(expected, 13) } : { kind: "error", value: expected };
    expect(calculated.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 1))
      .toMatchObject({ value, cachedResult: value, formulaDirty: false });
    const cell = cells.find(cell => cell.attributes.some(attribute => attribute.localName === "r" && attribute.value === `B${row + 1}`))!;
    const formula = cell.children.find(node => node.localName === "f")!.text;
    expect(formula).toBe(row === 5 ? "IFERROR(B1,99)"
      : ["_xlfn.LOGNORM.DIST(0,0,1,TRUE)", "_xlfn.LOGNORM.DIST(-1,0,1,TRUE)",
        "_xlfn.LOGNORM.DIST(0,0,1,FALSE)", "_xlfn.LOGNORM.DIST(1,0,1,TRUE)",
        "_xlfn.LOGNORM.DIST(1,0,1,FALSE)"][row]);
    expect(cell.attributes.find(attribute => attribute.localName === "t")?.value)
      .toBe(typeof expected === "number" ? undefined : "e");
    const cached = cell.children.find(node => node.localName === "v")!.text;
    if (typeof expected === "number") expect(Number(cached)).toBeCloseTo(expected, 13);
    else expect(cached).toBe(expected);
  }
});
