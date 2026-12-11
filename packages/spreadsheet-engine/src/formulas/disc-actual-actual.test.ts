import { expect, it } from "vitest";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it.each([
  // Excel cache: IronCalc FINANCIAL/DISC.xlsx, Sheet1!F16.
  ["DISC(46170,48728,12.5,123,1)", 0.1282764259425237],
  ["DISC(46170,48728,12.5,123,2)", (1 - 12.5 / 123) * 360 / 2558],
  ["DISC(46170,48728,12.5,123,3)", (1 - 12.5 / 123) * 365 / 2558],
  ["DISC(DATE(2023,3,1),DATE(2024,3,1),90,100,1)", .1],
  ["DISC(DATE(2023,12,31),DATE(2024,2,28),90,100,1)", .1 * 365 / 59],
  ["DISC(DATE(2023,12,31),DATE(2024,2,29),90,100,1)", .1 * 366 / 60],
  ["DISC(DATE(2024,3,1),DATE(2025,3,1),90,100,1)", .1],
  ["DISC(DATE(2024,2,29),DATE(2025,2,28),90,100,1)", .1 * 366 / 365],
  ["DISC(DATE(2024,3,1),DATE(2024,4,1),90,100,1)", .1 * 366 / 31],
  ["DISC(DATE(2023,3,1),DATE(2023,4,1),90,100,1)", .1 * 365 / 31],
  ["DISC(DATE(2023,1,1),DATE(2024,1,2),90,100,1)", .1 * 365.5 / 366],
  ["DISC(DATE(2099,3,1),DATE(2100,3,1),90,100,1)", .1],
  ["DISC(DATE(1999,3,1),DATE(2000,3,1),90,100,1)", .1],
  ["DISC(DATE(2024,1,1),DATE(2025,1,1),90,100)", .1],
  ["DISC(DATE(2024,1,1),DATE(2025,1,1),90,100,4)", .1],
  ["DISC(46170,46170,90,100,1)", "#NUM!"],
  ["DISC(48728,46170,90,100,1)", "#NUM!"],
  ["DISC(46170,48728,90,0,1)", "#NUM!"]
] as const)("annualizes %s using its day-count basis", (formula, expected) => {
  const book = recalculateWorkbook({ dateSystem: "1900", sheets: [{ id: "s", name: "Discount", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  }, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual(typeof expected === "number"
    ? { kind: "number", value: expect.closeTo(expected, 14) }
    : { kind: "error", value: expected });
});
