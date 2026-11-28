import { expect, it } from "vitest";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

it.each([
  "_xlfn._xlws.FILTER(C2:C4,B2:B4=1,0)",
  "_xlfn._xlws.SORT(C2:C4)",
  "SUM(_xlfn._xlws.FILTER(C2:C4,B2:B4=1,0))"
])("round trips the Excel worksheet function namespace in %s", formula => {
  const position = { sheet: "s", row: 1, column: 4 };
  const parsed = parseExpression(`=${formula}`, { grammar: excelGrammar, position });
  if (!parsed.ok) throw new Error("Invalid test formula");
  const internal = parseExpression(serializeExpression(parsed.document, gnumericGrammar, false, true), { position });
  if (!internal.ok) throw new Error("Invalid internal formula");
  expect(serializeExpression(internal.document, excelGrammar, false, true)).toBe(`=${formula}`);
});

it("keeps Excel SORT distinct from Gnumeric SORT", () => {
  const parsed = parseExpression("=_xlfn._xlws.SORT(A1:A3)", { grammar: excelGrammar, position: { sheet: "s", row: 0, column: 0 } });
  if (!parsed.ok) throw new Error("Invalid test formula");
  expect(parsed.document.root).toMatchObject({ kind: "call", name: "EXCEL.SORT" });
});
