import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 10, operations: 100, workbookWork: 100000 },
  own() {}
};

function calculate(source: string, grammar = excelGrammar) {
  const parsed = parseExpression(source, { grammar, position: { sheet: "s", row: 0, column: 1 } });
  if (!parsed.ok) throw new Error("Invalid test formula");
  const formula = serializeExpression(parsed.document, gnumericGrammar, false);
  return recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 1.9 } },
    { row: 0, column: 1, formula, formulaDirty: true, value: { kind: "blank" } }
  ] }] }, context).sheets[0]!.cells.find(cell => cell.column === 1)!.value;
}

for (const name of ["CEILING.PRECISE", "ISO.CEILING"]) {
  it.each([
    ["10,7", 14], ["-10,7", -7], ["-10,-7", -7], ["10,-7", 14],
    ["-7.1", -7], ["10,0", 0], ["0.07,0.01", 0.07], ["-0.07,-0.01", -0.07],
    ["0,-7", 0], ["14,7", 14], ["-14,-7", -14], ["7.1", 8],
    ['"10","-7"', 14]
  ] as const)(`calculates ${name}(%s)`, (args, expected) => {
    expect(calculate(`=_xlfn.${name}(${args})`)).toEqual({ kind: "number", value: expected });
    expect(calculate(`=${name}(${args})`)).toEqual({ kind: "number", value: expected });
  });

  it.each([
    ['10,"invalid"', "#VALUE!"], ["1,1/0", "#DIV/0!"],
    ["1/0,0", "#DIV/0!"], ["0,1/0", "#DIV/0!"],
    ["", "#N/A"], ["1,2,3", "#N/A"]
  ])(`propagates errors from ${name}(%s)`, (args, expected) => {
    expect(calculate(`=${name}(${args})`)).toEqual({ kind: "error", value: expected });
  });

  it(`preserves ${name} on Excel export`, () => {
    const parsed = parseExpression(`=${name}(10,7)`, { position: { sheet: "s", row: 0, column: 0 } });
    if (!parsed.ok) throw new Error("Invalid test formula");
    expect(serializeExpression(parsed.document, excelGrammar, false)).toBe(`=_xlfn.${name}(10,7)`);
  });
}
