import { expect, it } from "vitest";
import { excelGrammar, gnumericGrammar, odfGrammar, sylkGrammar } from "./conventions.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const position = { sheet: "Summary", row: 0, column: 1 };

it.each([
  ["'Alpha':'Beta'!A1", "Alpha:Beta!A1"],
  ["'Alpha':'Beta'!$A$1:B2", "Alpha:Beta!$A$1:B2"],
  ["'_Alpha.1':'Beta_2'!A1", "_Alpha.1:Beta_2!A1"],
  ["'First sheet':'Last sheet'!A1", "'First sheet':'Last sheet'!A1"],
  ["'O''Brien':'Last sheet'!A1", "'O''Brien':'Last sheet'!A1"],
  ["'A1':'B2'!A1", "'A1':'B2'!A1"],
  ["'001':'002'!A1", "'001':'002'!A1"],
  ["'Alpha':'Last sheet'!A1", "Alpha:'Last sheet'!A1"],
  ["'Alpha'!A1", "'Alpha'!A1"]
])("serializes Excel sheet references with required escaping: %s", (reference, expected) => {
  const parsed = parseExpression(`=SUM(${reference})`, { grammar: excelGrammar, position });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  const exported = serializeExpression(parsed.document, excelGrammar, false);
  expect(exported).toBe(`=SUM(${expected})`);
  const reparsed = parseExpression(exported, { grammar: excelGrammar, position });
  if (!reparsed.ok) throw new Error(reparsed.diagnostic.message);
  expect(serializeExpression(reparsed.document, gnumericGrammar, false))
    .toBe(serializeExpression(parsed.document, gnumericGrammar, false));
});

it.each([
  [gnumericGrammar, "=SUM('Alpha':'Beta'!A1)"],
  [odfGrammar, "of:=SUM([$'Alpha'.A1:$'Beta'.A1])"],
  [sylkGrammar, "=SUM('Alpha':'Beta'!RC[-1])"]
] as const)("retains $id sheet span spelling outside Excel", (grammar, expected) => {
  const parsed = parseExpression("=SUM(Alpha:Beta!A1)", { grammar: excelGrammar, position });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  expect(serializeExpression(parsed.document, grammar, false)).toBe(expected);
});
