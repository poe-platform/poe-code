import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { excelGrammar, gnumericGrammar, odfGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 2, operations: 100 },
  own() {}
};

for (const grammar of [odfGrammar, excelGrammar, gnumericGrammar]) {
  it(`preserves ${grammar.id} QUOTIENT error identity through import and export`, () => {
    const formulas = ["QUOTIENT(10,0)", "ERROR.TYPE(QUOTIENT(10,0))", "ERROR.TYPE(10/0)",
      "QUOTIENT(10,3)", "QUOTIENT(-10,3)", "QUOTIENT(5,-2)", "QUOTIENT(-5,-2)"];
    const cells = formulas.map((source, row) => {
      const parsed = parseExpression("=" + source.split(",").join(grammar.arguments), { grammar, position: { sheet: "s", row, column: 0 } });
      if (!parsed.ok) throw new Error("Invalid test formula");
      const exported = serializeExpression(parsed.document, grammar, false);
      const roundtrip = parseExpression(exported, { grammar, position: { sheet: "s", row, column: 0 } });
      if (!roundtrip.ok) throw new Error("Invalid exported formula");
      return { row, column: 0, formula: serializeExpression(roundtrip.document, gnumericGrammar, false),
        formulaDirty: true, value: { kind: "blank" as const } };
    });
    expect(recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells }] }, context).sheets[0]!.cells.map(cell => cell.value)).toEqual([
      { kind: "error", value: grammar === odfGrammar ? "Err:502" : "#DIV/0!" },
      grammar === odfGrammar ? { kind: "error", value: "#N/A" } : { kind: "number", value: 2 },
      ...[2, 3, -3, -2, 2].map(value => ({ kind: "number", value }))
    ]);
  });
}

it("keeps native QUOTIENT semantics when exported to ODF", () => {
  const position = { sheet: "s", row: 0, column: 0 };
  const parsed = parseExpression("=QUOTIENT(10,0)", { position });
  if (!parsed.ok) throw new Error("Invalid test formula");
  const exported = serializeExpression(parsed.document, odfGrammar, false);
  expect(exported).toBe("of:=ORG.GNUMERIC.QUOTIENT(10;0)");
  const imported = parseExpression(exported, { grammar: odfGrammar, position });
  if (!imported.ok) throw new Error("Invalid exported formula");
  expect(imported.document.root).toMatchObject({ kind: "call", name: "QUOTIENT" });
});
