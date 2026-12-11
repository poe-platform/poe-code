import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Excel caches: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// DATE_AND_TIME/DAYS_DAYS360.xlsx, Sheet1!D64:D69.
it.each([
  ["=DAYS360(45658,B1)", -45001], ["=DAYS360(B1,45667)", 45010],
  ["=DAYS360(,45658)", 45001], ["=DAYS360(45667,)", -45010],
  ["=DAYS360(B1,C1)", 0], ["=DAYS360(,)", 0],
  ["=DAYS360(45667,0)", -45010], ["=DAYS360(45667,0.5)", -45010]
] as const)("retains the Excel zero-date boundary in %s", (formula, value) => {
  const book = { sheets: [{ id: "s", name: "Days", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" as const } }
  ] }] };
  expect(recalculateWorkbook(book, context, true).sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value });
});
