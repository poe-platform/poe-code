import { describe, expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

describe.each(["SMALL", "LARGE"])("%s scalar coercion", name => {
  it.each([
    ['"3.4",1', 3.4], ["TRUE,1", 1], ["FALSE,1", 0], ["TRUE(),1", 1],
    ["1=2,1", 0], ['"3"&".4",1', 3.4], ["3.4,1", 3.4],
    ['"Hello",1', "#VALUE!"], ['"",1', "#VALUE!"],
    ['"3.4",0', "#NUM!"], ['"3.4",2', "#NUM!"],
    ["A1,1", "#NUM!"], ["A2,1", "#NUM!"], ["A3,1", "#NUM!"],
    ["A4,1", "#NUM!"], ["A1:A4,1", "#NUM!"], ["A1:A5,1", 7],
    ['{"3.4",TRUE,FALSE},1', "#NUM!"], ['{"Hello",7},1', 7],
    ["NA(),1", "#N/A"], ["{1,#N/A},1", "#N/A"], ["{1,2,3},2", 2],
    ["{1,2,3},1", name === "SMALL" ? 1 : 3]
  ] as const)("evaluates %s", (args, expected) => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
      { row: 0, column: 0, value: { kind: "string", value: "3.4" } },
      { row: 1, column: 0, value: { kind: "boolean", value: true } },
      { row: 2, column: 0, value: { kind: "boolean", value: false } },
      { row: 3, column: 0, value: { kind: "string", value: "Hello" } },
      { row: 4, column: 0, value: { kind: "number", value: 7 } },
      { row: 0, column: 1, value: { kind: "blank" }, formula: `=${name}(${args})`, arrayStringLiterals: true }
    ] }] }, context, true);
    expect(result.sheets[0]!.cells.find(cell => cell.column === 1)!.value).toEqual(
      typeof expected === "number" ? { kind: "number", value: expected } : { kind: "error", value: expected }
    );
  });
});
