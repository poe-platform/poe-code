import { expect, it } from "vitest";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it.each(["GESTEP", "DELTA"])("%s rejects Boolean arguments and preserves numeric coercion and errors", name => {
  const cases = [
    ...["TRUE", "FALSE", "A1", "A2", "1=1"].flatMap(value => [
      [`${value},1`, "#VALUE!"], [`1,${value}`, "#VALUE!"], [value, "#VALUE!"]
    ] as const),
    ["5,4", name === "GESTEP" ? 1 : 0], ["4,4", 1], ["3,4", 0],
    ["4", name === "GESTEP" ? 1 : 0], ["0", 1], ["-1", 0],
    ["0,", 1], ["A3,0", 1], ['"4",4', 1], ["A4,4", 1],
    ["1/0,1", "#DIV/0!"], ["1,1/0", "#DIV/0!"], ["NA()", "#N/A"],
    ['"invalid",1', "#VALUE!"], ['1,"invalid"', "#VALUE!"]
  ] as const;
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, value: { kind: "boolean", value: true } },
    { row: 1, column: 0, value: { kind: "boolean", value: false } },
    { row: 3, column: 0, value: { kind: "string", value: "4" } },
    ...cases.map(([args], row) => ({ row, column: 1, formula: `=${name}(${args})`, value: { kind: "blank" as const } })),
    { row: 0, column: 2, formula: "=ERROR.TYPE(B1)", value: { kind: "blank" } },
    { row: 1, column: 2, formula: '=IFERROR(B1,"invalid")', value: { kind: "blank" } }
  ] }] }, {
    own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  }, true);
  for (const [row, [args, expected]] of cases.entries()) {
    expect(result.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 1)!.value, `${name}(${args})`).toEqual(
      typeof expected === "number" ? { kind: "number", value: expected } : { kind: "error", value: expected }
    );
  }
  expect(result.sheets[0]!.cells.filter(cell => cell.column === 2).map(cell => cell.value)).toEqual([
    { kind: "number", value: 3 }, { kind: "string", value: "invalid" }
  ]);
});
