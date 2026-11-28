import { expect, it } from "vitest";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const position = { sheet: "Report", row: 5, column: 3 };

for (const grammar of [excelGrammar, gnumericGrammar]) {
  it.each(["Rate1", "Cost1", "Tier101", "XFE1", "ZZZ1", "Rate_1"])(`${grammar.id} preserves the defined name %s`, name => {
    const names: string[] = [];
    const parsed = parseExpression(`=${name}`, { grammar, position, onName: name => names.push(name) });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.document.root).toMatchObject({ kind: "name", name });
    expect(names).toEqual([name]);
    const restored = parseExpression(serializeExpression(parsed.document, gnumericGrammar, false), { position });
    expect(restored.ok && restored.document.root).toMatchObject({ kind: "name", name });
  });

  it(`${grammar.id} preserves sheet-qualified digit-suffixed names`, () => {
    const parsed = parseExpression("='Report'!Rate1", { grammar, position });
    expect(parsed.ok && parsed.document.root).toMatchObject({ kind: "name", name: "Rate1", sheet: "Report" });
  });

  it.each(["XFD1", "$XFD$1048576", "XFD:XFD", "XFD1:XFD2"])(`${grammar.id} keeps valid boundary references: %s`, address => {
    const parsed = parseExpression(`=${address}`, { grammar, position });
    expect(parsed.ok && parsed.document.root).toMatchObject({ kind: "reference" });
    if (!parsed.ok || parsed.document.root.kind !== "reference") return;
    const column = parsed.document.root.first.column!;
    expect(column.value + (column.relative ? position.column : 0)).toBe(16383);
  });
}
