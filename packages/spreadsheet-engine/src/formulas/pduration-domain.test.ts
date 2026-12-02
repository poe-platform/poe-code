import { expect, it } from "vitest";
import { gnumericGrammar, odfGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

it.each([
  ["PDURATION(0.0256;-8740.96;-1515.57)", "Err:502"],
  ["PDURATION(0.0256;-8740.96;1515.57)", "Err:502"],
  ["PDURATION(0.0256;8740.96;-1515.57)", "Err:502"],
  ["PDURATION(0.0256;0;1515.57)", "Err:502"],
  ["PDURATION(0.0256;8740.96;0)", "Err:502"],
  ["PDURATION(0;100;200)", "Err:502"],
  ["PDURATION(-0.1;100;200)", "Err:502"],
  ["PDURATION(0.0256;8740.96;1515.57)", -69.3188457706666],
  ["PDURATION(0.1;100;200)", 7.272540897341719],
  ["PDURATION(0.1;100;100)", 0],
  ["PDURATION(1/0;100;200)", "#DIV/0!"],
  ["ORG.GNUMERIC.G_DURATION(0.1;-100;-200)", 7.272540897341719],
  ["ORG.GNUMERIC.G_DURATION(0;100;200)", "#DIV/0!"]
])("evaluates and roundtrips ODF %s", (source, expected) => {
  const position = { sheet: "s", row: 0, column: 0 };
  const parsed = parseExpression(`of:=${source}`, { grammar: odfGrammar, position });
  if (!parsed.ok) throw new Error("Invalid formula");
  const exported = serializeExpression(parsed.document, odfGrammar, false);
  expect(exported.split("(")[0]).toBe(`of:=${source.split("(")[0]}`);
  const imported = parseExpression(exported, { grammar: odfGrammar, position });
  if (!imported.ok) throw new Error("Invalid exported formula");
  const formula = serializeExpression(imported.document, gnumericGrammar, false);
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, formula, formulaDirty: true, value: { kind: "blank" } }
  ] }] }, {
    signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 2, operations: 1000 }
  }).sheets[0]!.cells[0]!.value;
  expect(result).toEqual(typeof expected === "number"
    ? { kind: "number", value: expect.closeTo(expected, 10) }
    : { kind: "error", value: expected });
});
