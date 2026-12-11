import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it.each([
  '=HEX2BIN("FFF")', '=HEX2BIN("200")', '=HEX2BIN(200)', '=HEX2BIN("200",10)',
  '=HEX2OCT("20000000")', '=HEX2OCT(20000000)', '=HEX2OCT("20000000",10)',
  '=OCT2BIN("77777")', '=OCT2BIN("1000")', '=OCT2BIN(1000)',
  '=OCT2BIN("4000000000")', '=OCT2BIN("7777776777")', '=OCT2BIN(7777776777,10)',
  '=DEC2BIN(-513)', '=DEC2BIN(512)', '=DEC2OCT(-536870913)', '=DEC2OCT(536870912)'
])("rejects values outside the signed destination range: %s", formula => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "error", value: "#NUM!" });
});

it.each([
  ['=HEX2BIN("1FF")', "111111111"], ['=HEX2OCT("1FFFFFFF")', "3777777777"],
  ['=OCT2BIN("777")', "111111111"], ['=OCT2BIN("7777777777")', "1111111111"],
  ['=OCT2BIN("7777777000")', "1000000000"], ['=OCT2BIN("7777777001")', "1000000001"],
  ['=OCT2BIN("7777777000",1)', "1000000000"], ['=OCT2BIN("777",10)', "0111111111"],
  ['=HEX2BIN("0",10)', "0000000000"], ['=HEX2OCT("1",10)', "0000000001"],
  ['=DEC2BIN(-512)', "1000000000"], ['=DEC2BIN(511)', "111111111"],
  ['=DEC2OCT(-536870912)', "4000000000"], ['=DEC2OCT(536870911)', "3777777777"],
  ['=BIN2OCT("1000000000")', "7777777000"], ['=BIN2HEX("1000000000")', "FFFFFFFE00"],
  ['=OCT2HEX("4000000000")', "FFE0000000"]
])("preserves valid boundaries, negative words and padding: %s", (formula, expected) => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "string", value: expected });
});
