import { read, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it.each([
  ["IF(A1,A2,A3)", "IF(A1,A2,A3)"],
  ["INDEX(A1:A3,A4+1)", "INDEX(A1:A3,A4+1)"],
  ["OFFSET(A1,A4,0)", "OFFSET(A1,A4,0)"],
  ["SUM(OFFSET(A1,0,0,A4+1,1))", "SUM(OFFSET(A1,0,0,A4+1,1))"],
  ["BITAND(3,1)", "_xlfngnumeric.BITAND(3,1)"],
  ["G_DURATION(0.1,100,200)", "_xlfngnumeric.G_DURATION(0.1,100,200)"]
])("exports the native formula %s with its XLSX identity", (formula, expected) => {
  const parsed = parseExpression("=" + formula, {
    grammar: gnumericGrammar, position: { sheet: "s", row: 0, column: 1 }
  });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  expect(serializeExpression(parsed.document, excelGrammar, false, true)).toBe("=" + expected);
});

// Reduced from a native Gnumeric 1.12.56 workbook. Native Gnumeric and
// LibreOffice 24.2.7.2 agree on both value vectors after clearing XLSX caches.
it.each([
  [[2, 3, 5, 0, 1], [20, 10, 14, 2, 22, 2, 2, 2, 2, 76]],
  [[10, 3, 5, 2, 0], [100, 18, 70, 5, 110, 5, 18, 5, 5, 336]]
])("exports live standard formulas for inputs %j", async (inputs, expected) => {
  const formulas = [
    "'Data Ω'!A1*10", "SUM('Data Ω'!A1:A3)", "INDIRECT(\"'Data Ω'!A1\")*7",
    "OFFSET('Data Ω'!$A$1,'Data Ω'!$A$4,0)", "InputValue*11",
    "IF('Data Ω'!A5,'Data Ω'!A1,'Data Ω'!A3)",
    "SUM(OFFSET('Data Ω'!$A$1,0,0,'Data Ω'!A4+1,1))",
    "INDIRECT(\"'Data Ω'!A\"&('Data Ω'!A4+1))",
    "INDEX('Data Ω'!A1:A3,'Data Ω'!A4+1)", "SUM(B1:B9)"
  ];
  const native: Workbook = {
    names: [{ name: "InputValue", expression: "='Data Ω'!$A$1" }],
    sheets: [
      { id: "data", name: "Data Ω", cells: inputs.map((value, row) => ({ row, column: 0, value: { kind: "number", value } })) },
      { id: "summary", name: "Summary", cells: formulas.map((formula, row) => ({ row, column: 1, formula: "=" + formula, value: { kind: "blank" } })) }
    ]
  };
  const calculated = recalculateWorkbook(native, context, true);
  expect(calculated.sheets[1]!.cells.map(cell => cell.value)).toEqual(expected.map(value => ({ kind: "number", value })));
  expect(calculated.sheets[1]!.cells.map(cell => cell.formula)).toEqual(native.sheets[1]!.cells.map(cell => cell.formula));
  const exported = read(await createXlsxWriter("2008")(calculated, [], context), { xlfn: true });
  for (const [row, formula] of formulas.entries()) {
    expect(exported.Sheets.Summary![`B${row + 1}`]).toMatchObject({ f: formula, t: "n", v: expected[row] });
    // Reopening must compute from formulas, never stale successful caches.
    delete exported.Sheets.Summary![`B${row + 1}`]!.v;
  }
  const reopened = await readXlsx(write(exported, { type: "buffer", bookType: "xlsx" }), context);
  expect(reopened.sheets[1]!.cells.filter(cell => cell.formula).every(cell => cell.value.kind === "blank")).toBe(true);
  const recalculated = recalculateWorkbook(reopened, context, true);
  expect(recalculated.sheets[1]!.cells.filter(cell => cell.formula).map(cell => cell.value))
    .toEqual(expected.map(value => ({ kind: "number", value })));
  // A direct XLSX control keeps the same public function names on another export.
  const control = read(await createXlsxWriter("2008")(recalculated, [], context), { xlfn: true });
  for (const [row, formula] of formulas.entries())
    expect(control.Sheets.Summary![`B${row + 1}`]).toMatchObject({ f: formula, t: "n", v: expected[row] });
});
