import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 1, operations: 10000 }
};

it.each([
  ['NUMBERVALUE("9%")', 0.09],
  ['NUMBERVALUE("9%%")', 0.0009],
  ['NUMBERVALUE("9%%%")', 0.000009],
  ['NUMBERVALUE("-9%%")', -0.0009],
  ['NUMBERVALUE("0.5%")', 0.005],
  ['NUMBERVALUE("%")', 0],
  ['NUMBERVALUE("%%")', 0],
  ['NUMBERVALUE(" 9% ")', 0.09],
  ['NUMBERVALUE(" 9 % % ")', 0.0009],
  ['NUMBERVALUE("1.234,5%%",",",".")', 0.12345],
  ['NUMBERVALUE("9%0")', "#VALUE!"],
  ['NUMBERVALUE("9%0%")', "#VALUE!"],
  ['NUMBERVALUE("%9")', "#VALUE!"],
  ['NUMBERVALUE("9%%x")', "#VALUE!"],
  ['NUMBERVALUE("+%%")', "#VALUE!"],
  ['NUMBERVALUE("TRUE%%")', "#VALUE!"],
  ['VALUE("9%")', 0.09],
  ['VALUE("9%%")', "#VALUE!"],
  ['VALUE("%")', "#VALUE!"]
] as const)("evaluates percent signs in %s", (formula, expected) => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  const value = result.sheets[0]!.cells[0]!.value;
  if (typeof expected === "number") {
    expect(value.kind).toBe("number");
    if (value.kind === "number") expect(value.value).toBeCloseTo(expected, 12);
  } else expect(value).toEqual({ kind: "error", value: expected });
});
