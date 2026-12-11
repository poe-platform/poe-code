import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 2, operations: 10000 } };

it.each([true, false])("retains explicit array string semantics (%s) through parsing and calculation", arrayStringLiterals => {
  const source = '={"1","TRUE","#N/A"}';
  const position = { sheet: "s", row: 0, column: 0 };
  const parsed = parseExpression(source, { grammar: arrayStringLiterals ? excelGrammar : gnumericGrammar, position, ...(arrayStringLiterals ? { arrayStringLiterals: true } : {}) });
  if (!parsed.ok) throw new Error("Invalid test expression");
  const expression = serializeExpression(parsed.document, gnumericGrammar, false);
  expect(expression).toBe(arrayStringLiterals ? source : "={1,TRUE,#N/A}");
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [1, 2, 3].map(column => ({
    row: 0, column: column - 1, value: { kind: "blank" }, arrayStringLiterals,
    formula: `=TYPE(INDEX(${expression.slice(1)},1,${column}))`, formulaDirty: true
  })) }] }, context);
  expect(result.sheets[0]!.cells.map(cell => cell.value)).toEqual((arrayStringLiterals ? [2, 2, 2] : [1, 4, 16]).map(value => ({ kind: "number", value })));
});
