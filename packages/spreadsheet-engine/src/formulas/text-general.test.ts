import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";
import type { CapabilityContext } from "../contracts.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 } };

it.each(["C", "de_DE"])("scopes General TEXT compatibility to numeric formula results (%s)", locale => {
  const book = { sheets: [{ id: "s", name: "Sheet1", cells: [
    '=TEXT(0.000000001,"General")', '=TEXT(-0.000000001,"gEnErAl")',
    '=TEXT(0.000000001,"0.000000000")', '=TEXT("hello","General")', '=0.000000001&""'
  ].map((formula, row) => ({ row, column: 0, formula, value: { kind: "blank" as const } })) }] };
  const baseline = recalculateWorkbook(book, context, true).sheets[0]!.cells.map(cell => cell.value);
  expect(baseline).toEqual(["1E-09", "-1E-09", "0.000000001", "hello", "1E-09"].map(value => ({kind: "string", value})));
  const values: number[] = [];
  const actual = recalculateWorkbook(book, { ...context, environment: { ...context.environment, locale },
    textGeneralNumber(value) { values.push(value); return value < 0 ? "-0.000000001" : "0.000000001"; }
  }, true).sheets[0]!.cells;
  expect(values).toEqual([1e-9, -1e-9]);
  expect(actual.slice(0, 2).map(cell => cell.value)).toEqual(["0.000000001", "-0.000000001"].map(value =>
    ({ kind: "string", value: locale === "C" ? value : value.replace(".", ",") })));
  expect(actual[3]!.value).toEqual(baseline[3]);
  expect(actual[4]!.value).toEqual(baseline[4]);
});
