import { describe, expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 1, operations: 10000 }
};

describe.each(["AND", "OR", "XOR"])("%s text arguments", name => {
  // Excel caches Boolean results for C47:E48 in IronCalc's LOGICAL/AND_OR_XOR.xlsx:
  // https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/LOGICAL/AND_OR_XOR.xlsx
  it.each([
    ['"TRUE"', true], ['"FALSE"', false],
    ['"true"', true], ['"FaLsE"', false],
    ['"TR"&"UE"', true], ['IF(TRUE,"FALSE","TRUE")', false],
    ['"TRUE",TRUE', name !== "XOR"], ['"FALSE",FALSE', false],
    ['"TRUE","FALSE"', name !== "AND"],
    ['"bad"', "#VALUE!"], ['"bad",TRUE', "#VALUE!"], ['"bad",FALSE', "#VALUE!"],
    ['TRUE,"bad"', "#VALUE!"], ['FALSE,"bad"', "#VALUE!"],
    ['"1",TRUE', "#VALUE!"], ['"0",FALSE', "#VALUE!"], ['"",TRUE', "#VALUE!"],
    ["TRUE", true], ["FALSE", false], ["1", true], ["0", false], ["-2", true],
    ["TRUE,FALSE", name !== "AND"], ["1,1", name !== "XOR"],
    ["A1", "#VALUE!"], ["A1:A2", "#VALUE!"], ["A1:A4", true],
    ["A1:A4,FALSE", name !== "AND"], ["A1:A5", name !== "AND"],
    ["A1,TRUE", true], ["A2,FALSE", false],
    ['{"bad",1}', true], ['{"bad"}', "#VALUE!"],
    ['"TRUE",1/0', "#DIV/0!"], ["A6,TRUE", "#N/A"]
  ] as const)("evaluates %s", (args, expected) => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Logic", cells: [
      { row: 0, column: 0, value: { kind: "string", value: "TRUE" } },
      { row: 1, column: 0, value: { kind: "string", value: "bad" } },
      { row: 2, column: 0, value: { kind: "blank" } },
      { row: 3, column: 0, value: { kind: "number", value: 1 } },
      { row: 4, column: 0, value: { kind: "boolean", value: false } },
      { row: 5, column: 0, value: { kind: "error", value: "#N/A" } },
      { row: 0, column: 1, formula: `=${name}(${args})`, value: { kind: "blank" } }
    ] }] }, context, true);
    expect(result.sheets[0]!.cells.find(cell => cell.column === 1)!.value).toEqual({
      kind: typeof expected === "boolean" ? "boolean" : "error", value: expected
    });
  });
});
