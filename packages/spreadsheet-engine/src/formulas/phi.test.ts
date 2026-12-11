import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it.each([
  ["0", 0.3989422804014327],
  ["1", 0.24197072451914337], ["-1", 0.24197072451914337],
  ["2", 0.05399096651318806], ["-2", 0.05399096651318806],
  ["4", 0.00013383022576488537], ["-4", 0.00013383022576488537],
  ["10", 7.69459862670642e-23], ["-10", 7.69459862670642e-23],
  ["1e308", 0], ["-1e308", 0],
  ['"1"', 0.24197072451914337], ["TRUE", 0.24197072451914337],
  ["FALSE", 0.3989422804014327],
  ['"bad"', "#VALUE!"], ["1/0", "#DIV/0!"], ["NA()", "#N/A"],
  ["", "#N/A"], ["0,1", "#N/A"]
] as const)("evaluates PHI(%s) with numeric results and typed errors", (args, expected) => {
  for (const prefix of ["", "_xlfn."]) {
    const parsed = parseExpression(`=${prefix}PHI(${args})`, {
      grammar: excelGrammar, position: { sheet: "s", row: 0, column: 0 }
    });
    if (!parsed.ok) throw new Error("Invalid test formula");
    expect(parsed.document.root).toMatchObject({ kind: "call", name: "PHI" });
    const formula = serializeExpression(parsed.document, gnumericGrammar, false);
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
      { row: 0, column: 0, formula, value: { kind: "blank" } }
    ] }] }, context, true).sheets[0]!.cells[0]!.value;
    if (typeof expected === "number") {
      expect(result.kind).toBe("number");
      if (result.kind !== "number") throw new Error("Expected a numeric density");
      if (expected === 0) expect(result.value).toBe(0);
      else expect(result.value / expected).toBeCloseTo(1, 13);
    } else expect(result).toEqual({ kind: "error", value: expected });
  }
});

it.each(["=PHI(A1)", "=_xlfn.PHI(A1)"])("preserves Excel identity for %s", source => {
  const parsed = parseExpression(source, { grammar: excelGrammar, position: { sheet: "s", row: 0, column: 0 } });
  if (!parsed.ok) throw new Error("Invalid test formula");
  expect(serializeExpression(parsed.document, excelGrammar, false, true)).toBe("=_xlfn.PHI(A1)");
});
