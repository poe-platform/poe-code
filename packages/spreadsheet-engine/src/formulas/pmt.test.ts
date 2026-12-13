import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/FINANCIAL/PMT.xlsx, Sheet1!F8/G8/G24.
it.each([
  ["-3,5,100", "#NUM!"], ["-3,5,100,300,1", "#NUM!"],
  ["-1,1,-100", "#NUM!"], ["-2,2,100", "#NUM!"],
  ["-1,5,100,300,1", "#NUM!"], ["-1.0000000000000002,1,100", "#NUM!"],
  ["0,5,100", -20], [".1,2,100", -57.61904761904762],
  ["-.5,2,100", -16.666666666666668],
  ["-.5,2,100,0,1", -33.333333333333336],
  ["-.9999999999999999,1,-100", 1.1102230246251565e-14],
  ["#N/A,5,100", "#N/A"], ["-3,#REF!,100", "#REF!"],
  ["-3,5,#DIV/0!", "#DIV/0!"], ["-3,5,100,#VALUE!", "#VALUE!"]
] as const)("evaluates PMT(%s) within its rate domain", (args, expected) => {
  const formula = `=PMT(${args})`;
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Payments", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]).toMatchObject({ formula, value: typeof expected === "number"
    ? { kind: "number", value: expect.closeTo(expected, 12) } : { kind: "error", value: expected } });
});

it("recalculates XLSX payments and dependent errors while preserving inputs and formulas", async () => {
  const cases = [
    { inputs: [-3, 5, 100, 0, 0], payment: "#NUM!", present: "#NUM!", classification: 6 },
    { inputs: [-3, 5, 100, 300, 1], payment: "#NUM!", present: "#NUM!", classification: 6 },
    { inputs: [-1, 1, -100, 0, 0], payment: "#NUM!", present: "#NUM!", classification: 6 },
    { inputs: [0, 5, 100, 0, 0], payment: -20, present: 34.71074380165289, classification: 0 },
    { inputs: [.1, 2, 100, 0, 0], payment: -57.61904761904762, present: 100, classification: 0 }
  ];
  const source: Workbook = { sheets: [{ id: "s", name: "Payments", cells: cases.flatMap(({ inputs }, row) => [
    ...inputs.map((value, column) => ({ row, column, value: { kind: "number" as const, value } })),
    ...[
      `=PMT(A${row + 1},B${row + 1},C${row + 1},D${row + 1},E${row + 1})`,
      `=PV(0.1,2,F${row + 1})`,
      `=IFERROR(ERROR.TYPE(G${row + 1}),0)`
    ].map((formula, index) => ({ row, column: index + 5, formula,
      value: { kind: "number" as const, value: 123 }, cachedResult: { kind: "number" as const, value: 123 }
    }))
  ]) }] };
  const inputBytes = await createXlsxWriter("2008")(source, [], context);
  const input = await readXlsx(inputBytes, context);
  expect(input.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
    .toEqual(Array(15).fill({ kind: "number", value: 123 }));
  const calculated = recalculateWorkbook(input, context, true);
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  const saved = await readXlsx(bytes, context);
  const worksheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
  const xmlCells = worksheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);

  for (const cell of input.sheets[0]!.cells) {
    const output = saved.sheets[0]!.cells.find(candidate => candidate.row === cell.row && candidate.column === cell.column)!;
    if (!cell.formula) {
      expect(output.value).toEqual(cell.value);
      continue;
    }
    const { payment, present, classification } = cases[cell.row]!;
    const expected = [payment, present, classification][cell.column - 5]!;
    const value = typeof expected === "number"
      ? { kind: "number", value: expect.closeTo(expected, 9) } : { kind: "error", value: expected };
    expect(output).toMatchObject({ formula: cell.formula, value, cachedResult: value, formulaDirty: false });
    const address = `${"FGH"[cell.column - 5]}${cell.row + 1}`;
    const xml = xmlCells.find(candidate => candidate.attributes.some(attribute => attribute.localName === "r" && attribute.value === address))!;
    const sourceFormula = source.sheets[0]!.cells.find(candidate => candidate.row === cell.row && candidate.column === cell.column)!.formula!;
    expect(xml.children.find(node => node.localName === "f")!.text.toUpperCase()).toBe(sourceFormula.slice(1).toUpperCase());
    const cache = xml.children.find(node => node.localName === "v")!.text;
    if (typeof expected === "number") expect(Number(cache)).toBeCloseTo(expected, 9);
    else {
      expect(xml.attributes).toContainEqual(expect.objectContaining({ localName: "t", value: "e" }));
      expect(cache).toBe(expected);
    }
  }
});
