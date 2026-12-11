import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

function evaluate(formula: string) {
  return recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, value: { kind: "boolean", value: true } },
    { row: 1, column: 0, value: { kind: "number", value: 2 } },
    { row: 2, column: 0, value: { kind: "boolean", value: false } },
    { row: 3, column: 0, value: { kind: "error", value: "#DIV/0!" } },
    { row: 0, column: 1, formula, value: { kind: "blank" } }
  ] }] }, context, true).sheets[0]!.cells.find(cell => cell.column === 1)!.value;
}

it.each(["GCD", "LCM"])("rejects Boolean operands in %s regardless of their source", name => {
  for (const args of ["TRUE,2", "FALSE,2", "A1,2", "A3,2", "A1:A2", "A2:A3",
    "{4,TRUE,12}", "{4,FALSE,12}", "{4;TRUE;12}", "1=1,2", "0,FALSE"]) {
    const formula = `=${name}(${args})`;
    expect(evaluate(formula), formula).toEqual({ kind: "error", value: "#VALUE!" });
  }
});

it.each(["GCD", "LCM"])("preserves numeric inputs and error propagation in %s", name => {
  for (const args of ["4,8,12", "{4,8,12}", '4,"8",12']) {
    expect(evaluate(`=${name}(${args})`)).toEqual({ kind: "number", value: name === "GCD" ? 4 : 24 });
  }
  for (const args of ["A4,2", "2,A4", "{4,#DIV/0!,12}"]) {
    expect(evaluate(`=${name}(${args})`)).toEqual({ kind: "error", value: "#DIV/0!" });
  }
});

it.each([
  ["SUMA", 5], ["SUMSQ", 16], ["HYPOT", 4], ["G_PRODUCT", 4]
] as const)("retains %s Boolean handling", (name, expected) => {
  for (const args of ["TRUE,4", "A1,4", "{TRUE,4}"]) {
    expect(evaluate(`=${name}(${args})`)).toEqual({ kind: "number", value: expected });
  }
});
