import { expect, it } from "vitest";
import { excelGrammar, odfGrammar, gnumericGrammar } from "./conventions.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";
import { recalculateWorkbook } from "./evaluator.js";

it.each([
  ["of:=PDURATION([.A5];[.$B$5];[.C5])", odfGrammar],
  ["=_xlfn.PDURATION(A5,$B$5,C5)", excelGrammar]
] as const)("preserves standard PDURATION identity from %s", (source, grammar) => {
  const parsed = parseExpression(source, { grammar, position: { sheet: "Sheet1", row: 4, column: 3 } });
  if (!parsed.ok) throw new Error("Invalid test formula");
  expect(serializeExpression(parsed.document, excelGrammar, false)).toBe("=_xlfn.PDURATION(A5,$B$5,C5)");
  expect(serializeExpression(parsed.document, odfGrammar, false)).toBe("of:=PDURATION([.A5];[.$B$5];[.C5])");
});

it("retains the intentional Gnumeric function export", () => {
  const parsed = parseExpression("=G_DURATION(A5,B5,C5)", { grammar: gnumericGrammar, position: { sheet: "Sheet1", row: 4, column: 3 } });
  if (!parsed.ok) throw new Error("Invalid test formula");
  expect(serializeExpression(parsed.document, excelGrammar, false)).toBe("=_xlfngnumeric.G_DURATION(A5,B5,C5)");
});

it.each(["ODF.PDURATION", "G_DURATION"])("calculates %s without a cached result", name => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, formula: `=${name}(0.1,100,200)`, value: { kind: "blank" } }
  ] }] }, {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
  }, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: expect.closeTo(Math.log(2) / Math.log1p(0.1), 12) });
});
