import { expect, it } from "vitest";
import { excelGrammar, odfGrammar } from "./conventions.js";
import { parseExpression } from "./parser.js";
import { rewriteReferences } from "./rewriting.js";
import { serializeExpression } from "./serialization.js";

const position = { sheet: "Report", row: 0, column: 0 };

// Gnumeric 1.12.61 writes sheet-local names bare and cell references bracketed.
it.each(["Input Data", "O'Brien", "x.y", "東京", "$Revenue"])("round-trips the quoted ODF name scope %s", sheet => {
  const quoted = "'" + sheet.replaceAll("'", "''") + "'";
  const source = `of:=${quoted}.Rate+[$${quoted}.$A$1]`;
  const names: [string, string | undefined][] = [];
  const parsed = parseExpression(source, { position, grammar: odfGrammar,
    onName: (name, scope) => names.push([name, scope]) });
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  expect(names).toEqual([["Rate", sheet]]);
  expect(parsed.document.root).toMatchObject({ kind: "binary",
    left: { kind: "name", name: "Rate", sheet },
    right: { kind: "reference", first: { sheet, sheetRelative: false } } });
  expect(serializeExpression(parsed.document, odfGrammar, false, true)).toBe(source);
  expect(serializeExpression(parsed.document, excelGrammar, false, true)).toBe(`=${quoted}!Rate+${quoted}!$A$1`);
  expect(rewriteReferences(parsed.document, { sheets: new Map([[sheet, "Renamed"]]) }))
    .toBe("of:='Renamed'.Rate+[$'Renamed'.$A$1]");
});

it("exports local names without changing cell-reference brackets", () => {
  const parsed = parseExpression("='Input Data'!Rate+'Input Data'!$A$1", { position, grammar: excelGrammar });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  expect(serializeExpression(parsed.document, odfGrammar, false, true))
    .toBe("of:='Input Data'.Rate+[$'Input Data'.$A$1]");
});

it.each(["Rate.Commission", "_xlpm.rate.part", "A1.part"])("keeps bare dotted identifier %s unqualified", name => {
  const parsed = parseExpression(`of:=${name}`, { position, grammar: odfGrammar });
  expect(parsed).toMatchObject({ ok: true, document: { root: { kind: "name", name } } });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  expect(parsed.document.root).not.toHaveProperty("sheet");
  expect(serializeExpression(parsed.document, odfGrammar, false, true)).toBe(`of:=${name}`);
});

it.each(["of:=['file:///other.ods'#'Input Data'.Rate]", "of:=['file:///other.ods'#Rate]"])("retains external name syntax: %s", source => {
  const parsed = parseExpression(source, { position, grammar: odfGrammar });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  expect(parsed.document.root).toMatchObject({ kind: "name", name: "Rate", workbook: "file:///other.ods" });
  expect(serializeExpression(parsed.document, odfGrammar, false, true)).toBe(source);
});

it("still imports the previous bracketed local-name spelling", () => {
  const parsed = parseExpression("of:=['Input Data'.Rate]", { position, grammar: odfGrammar });
  expect(parsed).toMatchObject({ ok: true, document: { root: { kind: "name", name: "Rate", sheet: "Input Data" } } });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  expect(serializeExpression(parsed.document, odfGrammar, false, true)).toBe("of:='Input Data'.Rate");
});
