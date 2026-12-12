import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";
import { createPythonSampleFunctions, pythonSampleFunctions } from "./optional-providers.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, runtimeFunctions: pythonSampleFunctions,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 4, operations: 1000 }
};

function calculate(formula: string, supplied = context) {
  return recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [
    { row: 0, column: 0, formula, formulaDirty: true, value: { kind: "blank" } }
  ] }] }, supplied).sheets[0]!.cells[0]!.value;
}

it.each<[string, string]>([
  ['=PY_PRINTF("%s","Ada")', "Ada"],
  ['=PY_PRINTF("%.2f",1.25)', "1.25"],
  ['=PY_PRINTF("%s",NA())', "None"]
])("preserves Python formatting and loader conversion for %s", (formula, value) => {
  expect(calculate(formula)).toEqual({ kind: "string", value });
});

it("requires optional activation and preserves zero-argument refusal", () => {
  expect(calculate('=PY_PRINTF("%s","Ada")', { ...context, runtimeFunctions: {} }))
    .toEqual({ kind: "error", value: "#NAME?" });
  expect(calculate("=PY_PRINTF()")).toEqual({ kind: "error", value:
    "Python exception (<class 'TypeError'>: func_printf() missing 1 required positional argument: 'format')" });
});

it("uses the selected Unicode version for printable repr without changing string output", () => {
  const supplied = { ...context, runtimeFunctions: createPythonSampleFunctions({ unicodeVersion: "15.0.0" }) };
  expect(calculate('=PY_PRINTF("%r","\u1c89")', supplied)).toEqual({ kind: "string", value: "'\\u1c89'" });
  expect(calculate('=PY_PRINTF("%r","\u1c89")')).toEqual({ kind: "string", value: "'\u1c89'" });
  expect(calculate('=PY_PRINTF("%s","\u1c89")', supplied)).toEqual({ kind: "string", value: "\u1c89" });
});

it("rejects output amplification and bounds numeric formatting work", () => {
  expect(() => calculate('=PY_PRINTF("%.999999f",1)', { ...context, limits: { ...context.limits, outputBytes: 100 } }))
    .toThrow("text limit");
  expect(() => calculate('=PY_PRINTF("%.120f",1)', { ...context, limits: { ...context.limits, workbookWork: 50 } }))
    .toThrow("work limit exceeded");
});
