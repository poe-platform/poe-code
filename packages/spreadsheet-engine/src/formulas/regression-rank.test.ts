import { expect, it } from "vitest";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const collinear = "LINEST({3;5;7;10},{1,2;2,4;3,6;4,8},TRUE,TRUE)";
const reversed = "LINEST({3;5;7;10},{2,1;4,2;6,3;8,4},TRUE,TRUE)";

it.each([
  ["INDEX(LINEST({2;4;7},{1;1;1}),1,1)", 0],
  ["INDEX(LINEST({2;4;7},{1;1;1}),1,2)", 13 / 3],
  ["INDEX(LINEST({5},{1}),1,1)", 0],
  ["INDEX(LINEST({5},{1}),1,2)", 5],
  ["INDEX(LINEST({2;4;7},{0;0;0},FALSE),1,1)", 0],
  ["INDEX(LINEST({2;4;7},{0;0;0},FALSE,TRUE),2,1)", 0],
  ["INDEX(LINEST({2;4;7},{0;0;0},FALSE,TRUE),4,2)", 3],
  ["INDEX(LOGEST({2,4,7},{1,1,1}),1,1)", 1],
  ["INDEX(LOGEST({2,4,7},{1,1,1}),1,2)", 56 ** (1 / 3)],
  ["TREND({2,4,7},{1,1,1},4)", 13 / 3],
  ["GROWTH({2,4,7},{1,1,1},4)", 56 ** (1 / 3)],
  ["GROWTH({2;4;7},{1;1;1},4)", 56 ** (1 / 3)],
  [`INDEX(${collinear},1,1)`, 1.15],
  [`INDEX(${collinear},1,2)`, 0],
  [`INDEX(${collinear},1,3)`, 0.5],
  [`INDEX(${collinear},2,1)`, Math.sqrt(0.0075)],
  [`INDEX(${collinear},2,2)`, 0],
  [`INDEX(${collinear},2,3)`, Math.sqrt(0.225)],
  [`INDEX(${collinear},3,1)`, 26.45 / 26.75],
  [`INDEX(${collinear},3,2)`, Math.sqrt(0.15)],
  [`INDEX(${collinear},4,1)`, 26.45 / 0.15],
  [`INDEX(${collinear},4,2)`, 2],
  [`INDEX(${collinear},5,1)`, 26.45],
  [`INDEX(${collinear},5,2)`, 0.3],
  [`INDEX(${reversed},1,1)`, 0],
  [`INDEX(${reversed},1,2)`, 1.15],
  [`INDEX(${reversed},1,3)`, 0.5],
  [`INDEX(${reversed},2,1)`, 0],
  [`INDEX(${reversed},2,2)`, Math.sqrt(0.0075)],
  [`INDEX(${reversed},4,2)`, 2],
  ["TREND({3;5;7;10},{1,2;2,4;3,6;4,8},{5,10})", 12],
  ["INDEX(LINEST({2;4;7},{1;2;3}),1,1)", 2.5],
  ["INDEX(LINEST({3;5;7;10},{1;2;3;4}),1,1)", 2.3],
  // More columns than observations can still have a valid retained model.
  ["INDEX(LINEST({5;5},{1,1,0;1,1,0}),1,4)", 5],
  ["INDEX(LINEST({3;5;7;10},{0,1,2;0,2,4;0,3,6;0,4,8}),1,1)", 1.15],
  ["INDEX(LINEST({3;5;7;10},{1,2;2,4;3,6;4,8},FALSE,TRUE),4,2)", 3],
  ["INDEX(LINEST({3;5;7;10},{1,2;2,4;3,6;4,8},FALSE,TRUE),1,1)", 37 / 30]
] as const)("fits %s", (formula, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits
  }, true);
  const value = book.sheets[0]!.cells[0]!.value;
  expect(value.kind).toBe("number");
  if (value.kind === "number") expect(value.value).toBeCloseTo(expected, 10);
});
