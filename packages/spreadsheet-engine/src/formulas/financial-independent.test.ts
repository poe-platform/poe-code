import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";
import type { CapabilityContext } from "../contracts.js";
import type { Cell, Workbook } from "@poe-code/spreadsheet-ast";
const context: CapabilityContext = {
  signal: new AbortController().signal, environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 1000, sheets: 10, operations: 100, workbookWork: 100000 },
  clock: { now: () => 0 }, own() {}
};
function calculate(formula: string, extra: readonly Cell[] = []) {
  const book: Workbook = { dateSystem: "1900", sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, formula, value: { kind: "number", value: 0 }, formulaDirty: true }, ...extra
  ] }] };
  return recalculateWorkbook(book, context).sheets[0]!.cells[0]!.value;
}
it.each([
  ["=FV(-2,2,0,100)", -100],
  ["=PMT(.1,2,100,0,2)", -110 / 2.1],
  ["=PMT(.1,2,100,0,-.5)", -110 / 2.1],
  ["=IRR({-100;200100},2000)", 2000],
  ["=RATE(1,0,-100,200100)", 2000],
  ["=RATE(48,-200,8000,0,0,0)", .0077014724882],
  ["=RATE(1,0,-100,100,0,0)", 0],
  ["=RATE(1,0,-100,90,0,0)", -.1],
  ["=RATE(2,-100,180,0,1,0)", .25],
  ["=IRR({-100;50})", -.5]
] as const)("matches independent source case %s", (formula, value) => {
  expect(calculate(formula)).toEqual({ kind: "number", value: expect.closeTo(value, 10) });
});
it.each([
  ["=IRR({-100;200100})", "#NUM!"],
  ["=RRI(0,100,110)", "#NUM!"], ["=RRI(1,0,110)", "#NUM!"],
  ["=RRI(0,3,4)", "#NUM!"], ["=RRI(2,0,1)", "#NUM!"],
  ["=RRI(-1,100,121)", "#NUM!"], ["=RRI(0,0,1)", "#NUM!"],
  ["=RRI(2,1/0,1)", "#DIV/0!"],
  ["=PRICE(DATE(2024,1,1),DATE(2025,1,1),.1,-.1,100,2,0)", "#NUM!"]
] as const)("matches independent source error %s", (formula, value) => {
  expect(calculate(formula)).toEqual({ kind: "error", value });
});

it.each([
  ["=ISPMT(TRUE,7,TRUE,4)", 24],
  ["=ISPMT(-10,-5,-9,-1)", -4.444444444444445],
  ["=ISPMT(-20,1000,3,120)", -797600],
  ["=ISPMT(5.7,-4.9,3.4,8.9)", -123.8408823529412],
  ["=ISPMT(.1,1.9,3.9,100)", -5.128205128205129],
  ["=ISPMT(.01,0,12,120000)", -1200],
  ["=ISPMT(.01,1,12,120000)", -1100],
  ["=ISPMT(.01,11,12,120000)", -100],
  ["=ISPMT(0,0,12,120000)", 0],
  ["=DDB(100,0,4,1.5)", 50 * Math.sqrt(.5)],
  ["=DDB(100,0,4,.5)", 50],
  ["=DDB(80000,8000,2,1,3)", 72000],
  ["=DDB(80000,8000,2,2,3)", 0],
  ["=DDB(80000,8000,2,1.5,3)", 0],
  ["=DDB(80000,8000,4,3,12)", 0],
  ["=DDB(80000,8000,2,2,2)", 0],
  ["=DDB(80000,8000,2,.5,3)", 72000],
  ["=DB(0,0,4,1)", 0],
  ["=ACCRINTM(DATE(2024,1,31),DATE(2024,2,29),.1,1000,0)", 100 * 28 / 360],
  ["=ACCRINTM(DATE(2024,1,31),DATE(2024,2,29),.1,1000,4)", 100 * 28 / 360],
  ["=ACCRINTM(DATE(2024,2,29),DATE(2024,3,31),.1,1000,0)", 100 * 31 / 360],
  ["=PRICEDISC(DATE(2024,1,31),DATE(2024,2,29),.1,100,0)", 100 * (1 - .1 * 28 / 360)],
  ["=DURATION(DATE(2024,4,1),DATE(2025,1,1),0,.1,2,0)", .75],
  ["=MDURATION(DATE(2024,4,1),DATE(2025,1,1),0,.1,2,0)", .75 / 1.05],
  ["=MIRR({-100;110},.1,.1)", .1],
  ["=XNPV(.1,{-100;110},{1;366})", 0],
  ["=XIRR({-100;110},{1;366})", .1],
  ["=EURO(\"DEM\")", 1.95583],
  ["=DOLLARDE(1.02,16)", 1.125], ["=DOLLARFR(-1.125,16)", -1.02],
  ["=EFFECT(.1,2)", .1025], ["=NOMINAL(.1025,2)", .1],
  ["=G_DURATION(.1,100,110)", 1], ["=NPV(.1,110,TRUE)", 100],
  ["=INTRATE(DATE(2024,1,1),DATE(2025,1,1),100,110,0)", .1],
  ["=RECEIVED(DATE(2024,1,1),DATE(2025,1,1),100,.1,0)", 100 / .9],
  ["=DISC(DATE(2024,1,1),DATE(2025,1,1),90,100,0)", .1],
  ["=YIELDDISC(DATE(2024,1,1),DATE(2025,1,1),100,110,0)", .1],
  ["=TBILLPRICE(1,181,.1)", 95], ["=TBILLYIELD(1,181,95)", 10 / 95],
  ["=TBILLEQ(1,181,.1)", 36.5 / 342],
  ["=COUPNUM(DATE(2024,4,1),DATE(2025,1,1),2)", 2],
  ["=COUPDAYBS(DATE(2024,4,1),DATE(2025,1,1),2,0)", 90],
  ["=COUPDAYS(DATE(2024,4,1),DATE(2025,1,1),2,0)", 180],
  ["=COUPDAYSNC(DATE(2024,4,1),DATE(2025,1,1),2,0)", 90],
  ["=COUPPCD(DATE(2024,4,1),DATE(2025,1,1),2,0)", 45292],
  ["=COUPNCD(DATE(2024,4,1),DATE(2025,1,1),2,0)", 45474],
  ["=VDB(100,0,4,0,4)", 100], ["=SLN(100,0,4)", 25],
  ["=RRI(1,100,110)", .1], ["=RRI(2,100,121)", .1],
  ["=ERROR.TYPE(RRI(0,3,4))", 6], ["=ERROR.TYPE(RRI(2,0,1))", 6],
  ["=EUROCONVERT(1,\"DEM\",\"EUR\",FALSE)", .51]
] as const)("covers financial source branch %s", (formula, value) => expect(calculate(formula)).toEqual({ kind: "number", value: expect.closeTo(value, 10) }));
it.each([
  ["=ISPMT(1,2,0,3)", "#DIV/0!"],
  ["=ISPMT(1,2,,3)", "#DIV/0!"],
  ["=DDB(100,0,4,0)", "#NUM!"], ["=DB(100,0,2,1,24)", "#NUM!"],
  ["=DB(100,0,2,0)", "#NUM!"],
  ["=ACCRINTM(1,2,.1,1000,5)", "#NUM!"],
  ["=ACCRINTM(1,2,.1,1000,-.5)", "#NUM!"],
  ["=COUPDAYS(1,366,2,-.5)", "#NUM!"],
  ["=YIELDDISC(1,366,-1,100,0)", "#NUM!"],
  ["=MIRR({-100;110},.1,-2)", "#DIV/0!"],
  ["=FVSCHEDULE(100,{.1;\"bad\"})", "#VALUE!"]
] as const)("covers financial source invalid input %s", (formula, value) => expect(calculate(formula)).toEqual({ kind: "error", value }));

it.each(["XNPV(.1,B1:B3,C1:C3)", "XIRR(B1:B3,C1:C3)"])("handles a payment without a date in %s", expression => {
  const result = calculate(`=${expression}`, [
    { row: 0, column: 1, value: { kind: "number", value: -100 } },
    { row: 1, column: 1, value: { kind: "number", value: 999 } },
    { row: 2, column: 1, value: { kind: "number", value: 110 } },
    { row: 0, column: 2, value: { kind: "number", value: 1 } },
    { row: 2, column: 2, value: { kind: "number", value: 366 } }
  ]);
  expect(result).toEqual(expression.startsWith("XNPV") ? { kind: "error", value: "#NUM!" }
    : { kind: "number", value: expect.closeTo(.1, 10) });
});
it.each(["XNPV(.1,B1:B3,C1:C3)", "XIRR(B1:B3,C1:C3)"])("ignores pairs with both cells blank in %s", expression => {
  const result = calculate(`=${expression}`, [
    { row: 0, column: 1, value: { kind: "number", value: -100 } },
    { row: 2, column: 1, value: { kind: "number", value: 110 } },
    { row: 0, column: 2, value: { kind: "number", value: 1 } },
    { row: 2, column: 2, value: { kind: "number", value: 366 } }
  ]);
  expect(result).toEqual({ kind: "number", value: expect.closeTo(expression.startsWith("XNPV") ? 0 : .1, 10) });
});
it("resolves the IRR bracket toward a multiple root", () => {
  expect(calculate("=IRR({-100;200;-100})")).toEqual({ kind: "number", value: expect.closeTo(0, 6) });
});
it.each([
  ["=VDB(100,0,4,3,4,2,.5)", 12.5],
  ["=VDB(100,0,4,1.5,3.5,2,TRUE)", 28.125],
  ["=VDB(100,10,5,2.5,4.5,1)", 35],
  ["=VDB(100,0,0,0,0)", 0]
] as const)("matches VDB fractional branch %s", (formula, value) => expect(calculate(formula)).toEqual({ kind: "number", value: expect.closeTo(value, 10) }));
it("rejects the reference no-switch VDB range cap", () => expect(calculate("=VDB(100,0,20000,0,10001,2,TRUE)")).toEqual({ kind: "error", value: "#VALUE!" }));
it("uses the reference exact-base power path", () => expect(calculate("=FV(.5,10,0,1)")).toEqual({ kind: "number", value: -57.6650390625 }));
it.each([
  ["=IPMT(.1,1,2,100)", -10], ["=PPMT(.1,1,2,100)", -100 * 1.21 / 2.1 + 10],
  ["=CUMIPMT(.1,2,100,1,2,0)", -10 - 110 / 2.1 * .1],
  ["=CUMPRINC(.1,2,100,1,2,0)", -100],
  ["=CUMIPMT(.1,2,100,1,2,1)", -100 * .1 / 2.1],
  ["=NPER(.1,-100 * 1.21 / 2.1,100)", 2],
  ["=YIELD(DATE(2024,7,1),DATE(2025,1,1),.1,110,100,2,0)", -1 / 11],
  ["=PRICE(DATE(2024,1,1),DATE(2024,1,1),.1,.1,100,2,0)", 100],
  ["=YIELD(DATE(2024,1,1),DATE(2025,1,1),.1,100,100,2,0)", .1]
] as const)("covers annuity/yield branch %s", (formula, value) => expect(calculate(formula)).toEqual({ kind: "number", value: expect.closeTo(value, 10) }));
it.each([
  ["=EUROCONVERT(-1.005,\"EUR\",\"EUR\",FALSE)", -1.01],
  ["=EUROCONVERT(-1.0005,\"EUR\",\"EUR\",TRUE,3)", -1.001]
] as const)("rounds signed Euro ties per reference %s", (formula, value) => expect(calculate(formula)).toEqual({ kind: "number", value }));
it("rounds negative French depreciation ties to even", () => expect(calculate("=AMORDEGRC(-10,DATE(2024,1,1),DATE(2025,1,1),0,0,.1,0)")).toEqual({ kind: "number", value: -2 }));

// Authenticated released native oracle: out/ssconvert-date-finance-comparison.json.
it.each([
  ["=IRR({-1;TRUE})", "#VALUE!"],
  ["=FVSCHEDULE(100,{.1;TRUE})", "#VALUE!"],
  ["=MIRR({-100;TRUE},.1,.1)", "#VALUE!"],
  ["=XNPV(.1,{-100;TRUE},{1;366})", "#VALUE!"],
  ["=IRR({-100;#DIV/0!})", "#DIV/0!"],
  ["=FVSCHEDULE(100,{.1;#DIV/0!})", "#DIV/0!"]
] as const)("preserves released collection errors %s", (formula, value) => expect(calculate(formula)).toEqual({ kind: "error", value }));
it("keeps the released finite zero-yield one-coupon formula", () => expect(calculate("=PRICE(DATE(2024,7,1),DATE(2025,1,1),.1,0,100,2,0)")).toEqual({ kind: "number", value: 105 }));
it("matches the captured aarch64 FMA IRR multiple-root residual", () => expect(calculate("=IRR({-100;200;-100})")).toEqual({ kind: "number", value: expect.closeTo(5.907981582180289e-9, 20) }));

// A two-payment advance loan pays 110 / 2.1 immediately, then accrues
// interest only on the remaining principal before the second payment.
it.each([
  ["=IPMT(.1,1,2,100,0,1)", 0],
  ["=PPMT(.1,1,2,100,0,1)", -110 / 2.1],
  ["=IPMT(.1,2,2,100,0,1)", -(100 - 110 / 2.1) * .1],
  ["=PPMT(.1,2,2,100,0,1)", -(100 - 110 / 2.1)],
  ["=IPMT(.1,1,2,-100,20,1)", 0],
  ["=PPMT(.1,1,2,-100,20,1)", 101 / 2.31],
  ["=IPMT(0,1,2,100,0,1)", 0],
  ["=PPMT(0,1,2,100,0,1)", -50],
  ["=CUMIPMT(.1,2,100,1,1,1)", 0],
  ["=CUMPRINC(.1,2,100,1,1,1)", -110 / 2.1],
] as const)("splits advance payments by accrued interest: %s", (formula, value) => {
  expect(calculate(formula)).toEqual({ kind: "number", value: expect.closeTo(value, 10) });
});

// A single remaining cash flow has duration equal to its time from settlement.
it.each([1, 2, 4])("weights one-day cash flows at frequency %s", frequency => {
  for (const [basis, days] of [[0, 360], [1, frequency === 1 ? 365 : frequency === 2 ? 181 : 91], [2, 360], [3, 365], [4, 360]] as const) {
    const duration = basis === 1 ? 1 / days / frequency : 1 / days;
    for (const name of ["DURATION", "MDURATION"]) {
      expect(calculate(`=${name}(DATE(2025,6,30),DATE(2025,7,1),.06,.05,${frequency},${basis})`)).toEqual({
        kind: "number", value: expect.closeTo(duration / (name === "MDURATION" ? 1 + .05 / frequency : 1), 12)
      });
    }
  }
});
it.each(["DURATION", "MDURATION"])("weights every remaining payment from settlement for %s", name => {
  // Semiannual payments of 3 in 0.25 years and 103 in 0.75 years.
  const first = 3 / Math.pow(1.025, .5), last = 103 / Math.pow(1.025, 1.5);
  const duration = (.25 * first + .75 * last) / (first + last);
  expect(calculate(`=${name}(DATE(2024,4,1),DATE(2025,1,1),.06,.05,2,0)`)).toEqual({
    kind: "number", value: expect.closeTo(duration / (name === "MDURATION" ? 1.025 : 1), 12)
  });
});

// At zero yield, price is redemption plus all remaining coupons minus accrued interest.
it.each([
  ["=PRICE(DATE(2024,1,1),DATE(2025,1,1),.1,0,100,2,0)", 110],
  ["=PRICE(DATE(2026,1,1),DATE(2028,1,1),.05,0,100,1,0)", 110],
  ["=PRICE(DATE(2026,1,1),DATE(2028,1,1),.05,0,100,2,0)", 110],
  ["=PRICE(DATE(2026,1,1),DATE(2028,1,1),.05,0,100,4,0)", 110],
  ["=PRICE(DATE(2026,4,1),DATE(2028,1,1),.05,0,100,2,0)", 108.75],
  ["=PRICE(DATE(2026,4,1),DATE(2028,1,1),.05,0,100,2,1)", 110 - 2.5 * 90 / 181],
  ["=PRICE(DATE(2026,4,1),DATE(2028,1,1),.05,0,100,2,2)", 108.75],
  ["=PRICE(DATE(2026,4,1),DATE(2028,1,1),.05,0,100,2,3)", 110 - 2.5 * 90 / 182.5],
  ["=PRICE(DATE(2026,4,1),DATE(2028,1,1),.05,0,100,2,4)", 108.75],
  ["=PRICE(DATE(2026,1,1),DATE(2028,1,1),0,0,95,2,0)", 95],
  ["=PRICE(DATE(2026,1,1),DATE(2028,1,1),.05,0,95,2,0)", 105],
  ["=PRICE(DATE(2026,1,1),DATE(2028,1,1),.05,1e-12,100,2,0)", 109.9999999997875],
  ["=PRICE(DATE(2026,1,1),DATE(2028,1,1),.05,.05,100,2,0)", 100],
  ["=YIELD(DATE(2026,1,1),DATE(2028,1,1),.05,100,100,2,0)", .05]
] as const)("prices undiscounted coupons and preserves nonzero yields: %s", (formula, value) => {
  expect(calculate(formula)).toEqual({ kind: "number", value: expect.closeTo(value, 10) });
});

it.each([
  [{ kind: "blank" }, Math.sqrt(1.21) - 1],
  [{ kind: "number", value: 0 }, Math.cbrt(1.21) - 1],
  [{ kind: "error", value: "#DIV/0!" }, "#DIV/0!"]
] as const)("preserves numeric periods and errors in annotated IRR references (%j)", (middle, expected) => {
  const result = calculate("=IRR(B1:B9)", [
    { row: 0, column: 1, value: { kind: "number", value: -100 } },
    { row: 1, column: 1, value: { kind: "string", value: "pending" } },
    { row: 2, column: 1, value: { kind: "boolean", value: true } },
    { row: 3, column: 1, value: { kind: "boolean", value: false } },
    { row: 4, column: 1, value: { kind: "string", value: "999" } },
    { row: 5, column: 1, value: middle },
    { row: 6, column: 1, value: { kind: "number", value: 0 } },
    { row: 8, column: 1, value: { kind: "number", value: 121 } }
  ]);
  expect(result).toEqual(typeof expected === "number"
    ? { kind: "number", value: expect.closeTo(expected, 10) }
    : { kind: "error", value: expected });
});
