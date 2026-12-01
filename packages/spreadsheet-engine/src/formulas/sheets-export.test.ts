import { expect, it } from "vitest";
import { excelGrammar, odfGrammar } from "./conventions.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

it.each(["of:=SHEETS()", "=_xlfn.SHEETS()"])("exports SHEETS in the destination namespace from %s", source => {
  const parsed = parseExpression(source, {
    grammar: source.startsWith("of:") ? odfGrammar : excelGrammar,
    position: { sheet: "Sheet1", row: 4, column: 6 }
  });
  if (!parsed.ok) throw new Error("Invalid test formula");
  expect(serializeExpression(parsed.document, excelGrammar, false)).toBe("=_xlfn.SHEETS()");
  expect(serializeExpression(parsed.document, odfGrammar, false)).toBe("of:=SHEETS()");
});
