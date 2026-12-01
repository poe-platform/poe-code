import { expect, it } from "vitest";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";
import { odfGrammar, excelGrammar } from "./conventions.js";

it("exports imported ODF UNIQUE with the Excel future-function qualifier", () => {
  const position = { sheet: "Data", row: 22, column: 12 };
  const parsed = parseExpression("of:=COM.MICROSOFT.UNIQUE([.H10:.H13])", { position, grammar: odfGrammar });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  const formula = serializeExpression(parsed.document, excelGrammar, false);
  expect(formula).toBe("=_xlfn.UNIQUE(H10:H13)");
  const reopened = parseExpression(formula, { position, grammar: excelGrammar });
  if (!reopened.ok) throw new Error(reopened.diagnostic.message);
  expect(reopened.document.root).toMatchObject({ kind: "call", name: "UNIQUE" });
  expect(serializeExpression(reopened.document, excelGrammar, false)).toBe(formula);
});
