import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it.each([
  ["T(12)", "string", ""], ["T(TRUE)", "string", ""], ["T(FALSE)", "string", ""],
  ["T(A1)", "string", ""], ["T(A2)", "string", ""], ["T(A3)", "string", ""],
  ['T("")', "string", ""], ['T("hello")', "string", "hello"],
  ["T(1/0)", "error", "#DIV/0!"], ["T(NA())", "error", "#N/A"],
  ["TYPE(T(A1))", "number", 2], ["TYPE(T(A2))", "number", 2],
  ["ISTEXT(T(A1))", "boolean", true], ["ISTEXT(T(A2))", "boolean", true],
  ["ISBLANK(T(A1))", "boolean", false], ["ISBLANK(T(A2))", "boolean", false],
  ["ISBLANK(A3)", "boolean", true], ["ISBLANK(T(A3))", "boolean", false]
] as const)("preserves the text result type of %s", (expression, kind, value) => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 12 } },
    { row: 1, column: 0, value: { kind: "boolean", value: true } },
    { row: 0, column: 1, formula: `=${expression}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells.find(cell => cell.column === 1)!.value).toEqual({ kind, value });
});
