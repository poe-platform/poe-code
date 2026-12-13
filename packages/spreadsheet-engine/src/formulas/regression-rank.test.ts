import { describe, expect, it } from "vitest";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";
import type { CapabilityContext } from "../contracts.js";

describe("regression-rank", () => {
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
});

describe("growth", () => {
  it.each([
    ["INDEX(GROWTH({100;200;300;600},{0,0;1,0;0,1;1,1},{2,1;1,1}),1,1)", 1200],
    ["INDEX(GROWTH({100;200;300;600},{0,0;1,0;0,1;1,1},{2,1;1,1}),2,1)", 600],
    ["INDEX(GROWTH({100,200,300,600},{0,1,0,1;0,0,1,1},{2,1;1,1}),1,2)", 600],
    ["INDEX(GROWTH({100;200;300;600},{0,0;1,0;0,1;1,1}),4,1)", 600],
    ["INDEX(GROWTH({100,200,300,600},{0,1,0,1;0,0,1,1}),1,4)", 600],
    ["GROWTH({1;2;3;6},{0,0;1,0;0,1;1,1},{2,1},FALSE)", 12],
    ["GROWTH({2;4;8},{1;2;3},{4})", 16],
    ["INDEX(GROWTH({2,4,8},{1,2,3},{4,5}),1,2)", 32],
    ["INDEX(GROWTH({2;4;8}),3,1)", 8],
    ["GROWTH({100;200;300;600},{0,0;1,0;0,1;1,1},{2})", "#NUM!"],
    ["GROWTH({100,200,300,600},{0,1,0,1;0,0,1,1},{2,1})", "#NUM!"],
    ["GROWTH({0;200;300;600},{0,0;1,0;0,1;1,1},{2,1})", "#NUM!"],
    ["GROWTH({-100;200;300;600},{0,0;1,0;0,1;1,1},{2,1})", "#NUM!"]
  ] as const)("evaluates %s", (expression, expected) => {
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
      { row: 0, column: 0, formula: `=${expression}`, value: { kind: "blank" } }
    ] }] }, {
      own() {}, signal: new AbortController().signal,
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
    }, true);
    const value = book.sheets[0]!.cells[0]!.value;
    if (typeof expected === "number") {
      expect(value.kind).toBe("number");
      if (value.kind === "number") expect(value.value).toBeCloseTo(expected, 8);
    } else {
      expect(value).toEqual({ kind: "error", value: expected });
    }
  });
});

describe("trend-growth-shapes", () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };

  function calculate(formula: string) {
    return recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
      { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
    ] }] }, context, true).sheets[0]!.cells[0]!.value;
  }

  for (const name of ["TREND", "GROWTH"]) {
    for (const separator of [",", ";"]) {
      it.each([
        { targets: "{4,5}", values: [[4, 5]] },
        { targets: "{4;5}", values: [[4], [5]] },
        { targets: "{4,5;6,7}", values: [[4, 5], [6, 7]] }
      ])(`${name} preserves $targets with ${separator === "," ? "horizontal" : "vertical"} training data`, ({ targets, values }) => {
        const formula = `${name}({${[2, 4, 7].join(separator)}},{${[1, 2, 3].join(separator)}},${targets})`;
        expect(calculate(`ROWS(${formula})`)).toEqual({ kind: "number", value: values.length });
        expect(calculate(`COLUMNS(${formula})`)).toEqual({ kind: "number", value: values[0]!.length });
        for (const [row, cells] of values.entries()) for (const [column, x] of cells.entries()) {
          // Independent least-squares solutions for y = {2,4,7}, x = {1,2,3}.
          const expected = name === "TREND" ? 2.5 * x - 2 / 3
            : Math.exp(Math.log(56) / 3 + (x - 2) * Math.log(3.5) / 2);
          expect(calculate(`INDEX(${formula},${row + 1},${column + 1})`))
            .toEqual({ kind: "number", value: expect.closeTo(expected, 10) });
        }
      });
    }

    it(`${name} preserves explicit target shapes when known x is omitted`, () => {
      expect(calculate(`COLUMNS(${name}({2;4;7},,{4,5;6,7}))`)).toEqual({ kind: "number", value: 2 });
      expect(calculate(`ROWS(${name}({2;4;7},,{4,5;6,7}))`)).toEqual({ kind: "number", value: 2 });
    });

    it(`${name} preserves the existing implicit predictor column`, () => {
      expect(calculate(`ROWS(${name}({2,4,7}))`)).toEqual({ kind: "number", value: 3 });
      expect(calculate(`COLUMNS(${name}({2,4,7}))`)).toEqual({ kind: "number", value: 1 });
    });

    it.each([
      ["{2;4;7}", "{1,10;2,15;3,25}", "{4,30;5,35}", 2, 1],
      ["{2,4,7}", "{1,2,3;10,15,25}", "{4,5;30,35}", 1, 2]
    ] as const)(`${name} preserves multivariate predictions for %s`, (ys, xs, targets, rows, columns) => {
      const formula = `${name}(${ys},${xs},${targets})`;
      expect(calculate(`ROWS(${formula})`)).toEqual({ kind: "number", value: rows });
      expect(calculate(`COLUMNS(${formula})`)).toEqual({ kind: "number", value: columns });
      expect(calculate(`INDEX(${formula},1,1)`)).toEqual({ kind: "number", value: expect.closeTo(name === "TREND" ? 9 : 14, 10) });
      expect(calculate(`INDEX(${formula},${rows},${columns})`)).toEqual({ kind: "number", value: expect.closeTo(name === "TREND" ? 11 : 28, 10) });
      expect(calculate(`${name}(${ys},${xs},{4})`)).toEqual({ kind: "error", value: "#NUM!" });
    });

    it(`${name} preserves target coercion in each cell`, () => {
      const formula = `${name}({2;4;7},{1;2;3},{4,"5";TRUE,7})`;
      for (const [row, column, index] of [[1, 2, 2], [2, 1, 3]]) {
        expect(calculate(`INDEX(${formula},${row},${column})`))
          .toEqual(calculate(`INDEX(${name}({2;4;7},{1;2;3},{4;"5";TRUE;7}),${index},1)`));
      }
    });
  }
});
