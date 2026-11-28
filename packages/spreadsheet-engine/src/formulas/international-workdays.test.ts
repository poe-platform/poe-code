import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 10, operations: 100, workbookWork: 100000 },
  own() {}
};
function calculate(formula: string, dateSystem: "1900" | "1904" = "1900") {
  return recalculateWorkbook({ dateSystem, sheets: [{ id: "s", name: "S", cells: [{
    row: 0, column: 0, formula, formulaDirty: true, value: { kind: "blank" }
  }] }] }, context).sheets[0]!.cells[0]!.value;
}

it.each([
  ["=WORKDAY.INTL(DATE(2025,1,9),1,7)", 45669],
  ["=NETWORKDAYS.INTL(DATE(2025,1,9),DATE(2025,1,12),7)", 2],
  ["=WORKDAY.INTL(DATE(2025,1,12),-1,7)", 45666],
  ["=WORKDAY.INTL(DATE(2025,1,11),-1,7)", 45666],
  ["=WORKDAY.INTL(DATE(2025,1,11),0,7)", 45668],
  ["=NETWORKDAYS.INTL(DATE(2025,1,12),DATE(2025,1,9),7)", -2],
  ["=WORKDAY.INTL(DATE(2025,1,10),1)", 45670],
  ["=WORKDAY.INTL(DATE(2025,1,10),1,,{45670})", 45671],
  ["=NETWORKDAYS.INTL(DATE(2025,1,9),DATE(2025,1,12))", 2],
  ['=WORKDAY.INTL(DATE(2025,1,9),1,"0000110")', 45669],
  ['=NETWORKDAYS.INTL(DATE(2025,1,9),DATE(2025,1,12),"0000110")', 2],
  ['=WORKDAY.INTL(DATE(2025,1,9),1,"0000000")', 45667],
  ['=NETWORKDAYS.INTL(DATE(2025,1,9),DATE(2025,1,12),"1111111")', 0],
  ["=WORKDAY.INTL(DATE(2025,1,9),1,7,{45669;45669})", 45670],
  ["=NETWORKDAYS.INTL(DATE(2025,1,9),DATE(2025,1,12),7,{45667;45669;45669})", 1],
  ["=WORKDAY.INTL(45666.9,1.9,7)", 45669]
])("calculates %s", (formula, value) => {
  expect(calculate(formula as string)).toEqual({ kind: "number", value });
});

it.each([
  [1, 45670], [2, 45671], [3, 45669], [4, 45669], [5, 45669], [6, 45669], [7, 45669],
  [11, 45670], [12, 45669], [13, 45669], [14, 45669], [15, 45669], [16, 45669], [17, 45669]
])("supports weekend code %s", (weekend, value) => {
  expect(calculate(`=WORKDAY.INTL(DATE(2025,1,11),1,${weekend})`)).toEqual({ kind: "number", value });
  expect(calculate(`=NETWORKDAYS.INTL(DATE(2025,1,6),DATE(2025,1,19),${weekend})`))
    .toEqual({ kind: "number", value: weekend < 10 ? 10 : 12 });
});

it.each([
  ["=WORKDAY.INTL(45666,1,0)", "#NUM!"],
  ["=NETWORKDAYS.INTL(45666,45669,8)", "#NUM!"],
  ['=WORKDAY.INTL(45666,1,"000011")', "#VALUE!"],
  ['=NETWORKDAYS.INTL(45666,45669,"00001x0")', "#VALUE!"],
  ['=WORKDAY.INTL(45666,1,"1111111")', "#VALUE!"],
  ["=WORKDAY.INTL(45666,1,1/0)", "#DIV/0!"],
  ["=NETWORKDAYS.INTL(45666,45669,7,{#DIV/0!})", "#DIV/0!"],
  ["=WORKDAY.INTL(45666)", "#N/A"],
  ["=NETWORKDAYS.INTL(45666,45669,7,,1)", "#N/A"]
])("validates %s", (formula, value) => {
  expect(calculate(formula)).toEqual({ kind: "error", value });
});

it("uses the workbook date system", () => {
  expect(calculate("=WORKDAY.INTL(DATE(2025,1,9),1,7)", "1904"))
    .toEqual({ kind: "number", value: 44207 });
});
