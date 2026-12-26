import { expect, it } from "vitest";
import { parseExpression } from "./parser.js";
import { rewriteReferences } from "./rewriting.js";
import { excelGrammar, odfGrammar, sylkGrammar } from "./conventions.js";

const workbook = { sheets: [
  { id: "report", name: "Report", size: { rows: 1048576, columns: 16384 }, cells: [] },
  { id: "input", name: "Input Data", size: { rows: 128, columns: 128 }, cells: [] },
  { id: "legacy", name: "Legacy", cells: [] }
] };
const position = { sheet: "report", row: 1, column: 5 };

it.each([
  [excelGrammar, "='Input Data'!A128", "=#REF!"],
  [excelGrammar, "='Input Data'!DX1", "=#REF!"],
  [excelGrammar, "=SUM('Input Data'!A127:A128)", "=SUM(#REF!)"],
  [excelGrammar, "=SUM('Input Data'!127:128)", "=SUM(#REF!)"],
  [excelGrammar, "=SUM('Input Data'!DW:DX)", "=SUM(#REF!)"],
  [excelGrammar, "=Legacy!A65536", "=#REF!"],
  [excelGrammar, "=A128", "=B129"],
  [excelGrammar, "='Input Data'!$A$128", "='Input Data'!$A$128"],
  [excelGrammar, "=[other.xlsx]'Input Data'!A128", "=[other.xlsx]'Input Data'!B129"],
  [odfGrammar, "of:=SUM([$'Input Data'.A127:.A128])", "of:=SUM([#REF!])"],
  [sylkGrammar, "='Input Data'!R[126]C[-5]", "=#REF!"]
])("checks the referenced sheet's bounds when copying case %#", (grammar, source, expected) => {
  const parsed = parseExpression(source, { position, workbook, grammar });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  expect(rewriteReferences(parsed.document, { translation: "copy", position: { ...position, row: 2, column: 6 } })).toBe(expected);
  expect(rewriteReferences(parsed.document, { translation: "move", position: { ...position, row: 2, column: 6 } }))
    .not.toContain("#REF!");
});

it("checks the destination sheet for unqualified references on cross-sheet copy", () => {
  const parsed = parseExpression("=A129", { position, workbook });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  expect(rewriteReferences(parsed.document, { translation: "copy", position: { ...position, sheet: "input" } })).toBe("=#REF!");
});
