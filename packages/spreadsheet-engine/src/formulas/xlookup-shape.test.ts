import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/LOOKUP_AND_REFERENCE/XLOOKUP.xlsx, Errors!H3:I3.
it.each([
  '=XLOOKUP("B",{"A";"B"},TRUE)',
  '=XLOOKUP("A",{"A";"B"},{10})',
  '=XLOOKUP("B",{"A";"B"},{10})',
  '=XLOOKUP("A",{"A";"B"},{10;20;30})',
  '=XLOOKUP("A",{"A";"B"},{10,20})',
  '=XLOOKUP("A",{"A","B"},{10})',
  '=XLOOKUP("B",{"A","B"},TRUE)',
  '=XLOOKUP("A",{"A","B"},{10,20,30})',
  '=XLOOKUP("A",{"A","B"},{10;20})',
  '=XLOOKUP("A",{"A","B";"C","D"},{10;20})',
  '=XLOOKUP("Missing",{"A";"B"},{10},"fallback")',
  '=XLOOKUP("Missing",{"A","B"},{10},"fallback")'
])("rejects incompatible dimensions in %s", formula => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "error", value: "#VALUE!" });
});

it.each([
  ['=XLOOKUP("B",{"A";"B"},{10;20})', 0, 0, [{ kind: "number", value: 20 }]],
  ['=XLOOKUP("A",{"A";"B"},{10,"first";20,"second"})', 0, 1,
    [{ kind: "number", value: 10 }, { kind: "string", value: "first" }]],
  ['=XLOOKUP("B",{"A","B"},{10,20;TRUE,FALSE})', 1, 0,
    [{ kind: "number", value: 20 }, { kind: "boolean", value: false }]],
  ['=XLOOKUP("A",{"A"},{TRUE})', 0, 0, [{ kind: "boolean", value: true }]],
  ['=XLOOKUP("Missing",{"A";"B"},{10;20},"fallback")', 0, 0,
    [{ kind: "string", value: "fallback" }]]
] as const)("preserves every selected result cell in %s", (expression, endRow, endColumn, expected) => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [], formulaGroups: [
    { id: "lookup", kind: "array", expression, range: { startRow: 0, startColumn: 0, endRow, endColumn } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells.map(cell => cell.value)).toEqual(expected);
});
