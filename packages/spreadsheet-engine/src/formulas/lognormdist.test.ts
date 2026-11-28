import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";
import type { CapabilityContext } from "../contracts.js";

it.each([
  ["LOGNORMDIST(0.5,LN(0.5),0.4)", { kind: "number", value: 0.5 }],
  ["LOGNORMDIST(1,0,0.4)", { kind: "number", value: 0.5 }],
  ["LOGNORMDIST(EXP(1),1,0.4)", { kind: "number", value: 0.5 }],
  ...["0,-1,0.4", "-1,-1,0.4", "0.5,-1,0", "0.5,-1,-0.4"].map(args =>
    [`LOGNORMDIST(${args})`, { kind: "error", value: "#NUM!" }] as const)
] as const)("evaluates %s with valid log-mean and domain checks", (formula, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [{
    row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" }
  }] }] }, {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
  }, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual(expected);
});

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
};

it.each([
  ["LOGNORMDIST(.5,LN(.5),.4)", .5],
  ["LOGNORMDIST(1,0,.4)", .5],
  ["LOGNORMDIST(2,LN(2),.4)", .5],
  ["LOGNORMDIST(1,-1,1)", .8413447460685429],
  ["LOGNORMDIST(EXP(-2),-1,1)", .15865525393145707],
  ["R.PLNORM(.5,LN(.5),.4)", .5],
  ["of:=COM.MICROSOFT.LOGNORM.DIST(.5;LN(.5);.4;TRUE())", .5],
  ["LOGNORMDIST(0,-1,.4)", "#NUM!"],
  ["LOGNORMDIST(-1,-1,.4)", "#NUM!"],
  ["LOGNORMDIST(.5,-1,0)", "#NUM!"],
  ["LOGNORMDIST(.5,-1,-.4)", "#NUM!"]
] as const)("calculates %s", (formula, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Lifetimes", cells: [
    { row: 0, column: 0, formula: formula.startsWith("of:=") ? formula : `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual(typeof expected === "number"
    ? { kind: "number", value: expect.closeTo(expected, 12) }
    : { kind: "error", value: expected });
});
