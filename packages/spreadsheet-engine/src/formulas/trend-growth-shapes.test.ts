import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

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
