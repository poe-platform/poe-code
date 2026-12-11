import { describe, expect, it, vi } from "vitest";
import type { CellValue, Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};
function calculate(formula: string, supplied = context): CellValue {
  const book: Workbook = { sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" }, formulaDirty: true,
      ...(formula.includes("{") ? { formulaGroup: "array" } : {}) }
  ], ...(formula.includes("{") ? { formulaGroups: [{ id: "array", kind: "array" as const, expression: formula,
    range: { startRow: 0, endRow: 0, startColumn: 0, endColumn: 0 } }] } : {}) }] };
  return recalculateWorkbook(book, supplied).sheets[0]!.cells[0]!.value;
}

describe.each(["TEXTBEFORE", "TEXTAFTER"])("%s fallback", name => {
  const match = name === "TEXTBEFORE" ? "a" : "b";
  it.each([
    ['"missing"', { kind: "string", value: "missing" }],
    ["7", { kind: "number", value: 7 }],
    ["TRUE", { kind: "boolean", value: true }],
    ['"007"', { kind: "string", value: "007" }],
    ["1/0", { kind: "error", value: "#DIV/0!" }]
  ] as const)("selects %s only when no delimiter matches", (fallback, expected) => {
    expect(calculate(`=${name}("a-b","-",1,0,0,${fallback})`)).toEqual({ kind: "string", value: match });
    expect(calculate(`=${name}("abc","-",1,0,0,${fallback})`)).toEqual(expected);
  });
  it("evaluates the fallback only when selected, including match_end", () => {
    const next = vi.fn(() => 0.25), supplied = { ...context, random: { next } };
    expect(calculate(`=${name}("a-b","-",1,0,0,RAND())`, supplied)).toEqual({ kind: "string", value: match });
    expect(calculate(`=${name}("abc","-",1,0,1,RAND())`, supplied)).toEqual({ kind: "string", value: name === "TEXTBEFORE" ? "abc" : "" });
    expect(next).not.toHaveBeenCalled();
    expect(calculate(`=${name}("abc","-",1,0,0,RAND())`, supplied)).toEqual({ kind: "number", value: 0.25 });
    expect(next).toHaveBeenCalledTimes(1);
  });
  it("keeps omitted arguments and validation of the first five arguments", () => {
    expect(calculate(`=${name}("a-b","-")`)).toEqual({ kind: "string", value: match });
    expect(calculate(`=${name}("abc","-")`)).toEqual({ kind: "error", value: "#N/A" });
    expect(calculate(`=${name}("abc","-",,,,)`)).toEqual({ kind: "error", value: "#N/A" });
    expect(calculate(`=${name}("abc","-",,,,"missing")`)).toEqual({ kind: "string", value: "missing" });
    expect(calculate(`=${name}("a-b","-",0,0,0,1/0)`)).toEqual({ kind: "error", value: "#VALUE!" });
    expect(calculate(`=${name}("a-b","-",1,0,"invalid","missing")`)).toEqual({ kind: "error", value: "#VALUE!" });
    expect(calculate(`=${name}("a-b","-",1,0,1/0,"missing")`)).toEqual({ kind: "error", value: "#DIV/0!" });
    expect(calculate(`=${name}("a-b","-","1","0","0","missing")`)).toEqual({ kind: "string", value: match });
  });
  it("preserves array evaluation of text and instance arguments", () => {
    expect(calculate(`=SUM(LEN(${name}({"a-b","abc"},"-",1,0,0,"missing")))`)).toEqual({ kind: "number", value: 8 });
    expect(calculate(`=SUM(LEN(${name}("a-b-c","-",{1,2},0,0,1/0)))`)).toEqual({ kind: "number", value: 4 });
  });
  it("does not read an unused reference or coerce a selected reference", () => {
    expect(calculate(`=${name}("a-b","-",1,0,0,A1)`)).toEqual({ kind: "string", value: match });
    const book: Workbook = { sheets: [{ id: "s", name: "Sheet1", cells: [
      { row: 0, column: 0, value: { kind: "string", value: "007" } },
      { row: 0, column: 1, formula: `=${name}("abc","-",1,0,0,A1)`, value: { kind: "blank" }, formulaDirty: true }
    ] }] };
    expect(recalculateWorkbook(book, context).sheets[0]!.cells[1]!.value).toEqual({ kind: "string", value: "007" });
  });
});
