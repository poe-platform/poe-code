import { expect, it } from "vitest";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";
import { odfGrammar, excelGrammar, gnumericGrammar } from "./conventions.js";

it("preserves Microsoft SORT identity through ODF and Excel serialization", () => {
  const position = { sheet: "Data", row: 0, column: 1 };
  const parsed = parseExpression("of:=COM.MICROSOFT.SORT([.A1:.A4];1;-1)", { position, grammar: odfGrammar });
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  for (const grammar of [odfGrammar, excelGrammar, gnumericGrammar]) {
    const text = serializeExpression(parsed.document, grammar, false);
    expect(text).toContain(grammar === odfGrammar ? "COM.MICROSOFT.SORT(" : grammar === excelGrammar ? "_xlfn._xlws.SORT(" : "EXCEL.SORT(");
    const reopened = parseExpression(text, { position, grammar });
    expect(reopened.ok).toBe(true);
    if (reopened.ok) expect(reopened.document.root).toMatchObject({ kind: "call", name: "EXCEL.SORT" });
  }
});
