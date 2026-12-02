import { expect, it } from "vitest";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";
import { odfGrammar, excelGrammar } from "./conventions.js";

it("exports Calc STYLE with its XLSX extension prefix and preserves it on round trip", () => {
  const position = { sheet: "Data", row: 6, column: 0 };
  const parsed = parseExpression('of:="ABC abc (see formula)"&T(ORG.OPENOFFICE.STYLE([.C7]))', { position, grammar: odfGrammar });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  const formula = serializeExpression(parsed.document, excelGrammar, false, true);
  expect(formula).toBe('="ABC abc (see formula)"&T(_xlfn.ORG.OPENOFFICE.STYLE(C7))');
  const reopened = parseExpression(formula, { position, grammar: excelGrammar });
  if (!reopened.ok) throw new Error(reopened.diagnostic.message);
  expect(serializeExpression(reopened.document, excelGrammar, false, true)).toBe(formula);
  expect(serializeExpression(reopened.document, odfGrammar, false, true))
    .toBe('of:="ABC abc (see formula)"&T(ORG.OPENOFFICE.STYLE([.C7]))');
});
