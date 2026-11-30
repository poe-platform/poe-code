import { expect, it } from "vitest";
import { fixedNumber, precisionAsDisplayed, type FormatHost } from "./number-format.js";
import { createFormattingCapability } from "./cell-text.js";
import { recalculateWorkbook } from "../formulas/evaluator.js";

const host: FormatHost = {
  book: {}, context: { signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 } }, tick() {}
};

it.each([
  [1.005, 2, "1.01"], [-1.005, 2, "-1.01"],
  [1.00499999999999, 2, "1.00"], [-1.00499999999999, 2, "-1.00"],
  [9.995, 2, "10.00"], [0.005, 2, "0.01"], [-0.004, 2, "0.00"],
  [0.0012345678901234567, 19, "0.0012345678901234600"],
  [1.2345678901234567, 16, "1.2345678901234600"],
  [1234567890123456, 2, "1234567890123456.00"],
  [1e21, 2, "1000000000000000000000.00"],
  [1250, -2, "1300"], [-1250, -2, "-1300"]
] as const)("rounds decimal %s at %s places", (value, decimals, expected) => {
  expect(fixedNumber(value, decimals, false, 0, "decimal")).toBe(expected);
});

it("retains the GOffice binary64 rounding and precision-as-displayed defaults", async () => {
  expect(fixedNumber(1.005, 2, false)).toBe("1.00");
  expect(precisionAsDisplayed(1.005, "0.00", host)).toBe(1);
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells:
    ['=TEXT(1.005,"0.00")', '=FIXED(1.005,2,TRUE)', '=DOLLAR(1.005,2)'].map((formula, row) =>
      ({ row, column: 0, formula, value: { kind: "blank" as const } })) }] }, host.context, true);
  expect(book.sheets[0]!.cells.map(cell => cell.value)).toEqual([
    { kind: "string", value: "1.00" }, { kind: "string", value: "1.00" }, { kind: "string", value: "$1.00" }
  ]);
  expect(await createFormattingCapability().format({ kind: "number", value: 1.005 }, "0.00E+00", host.context)).toBe("1.00E+00");
});

it("applies decimal rounding during General width reduction", async () => {
  expect(await createFormattingCapability("decimal").format({ kind: "number", value: 1.005 }, "General", host.context,
    { generalLayout: { width: 4, measure: text => text.length } })).toBe("1.01");
  expect(await createFormattingCapability("decimal").format({ kind: "number", value: 1.005e20 }, "General", host.context,
    { generalLayout: { width: 8, measure: text => text.length } })).toBe("1.01E+20");
});

it("uses Calc's corrected ROUND only for fixed display formats", async () => {
  const formatting = createFormattingCapability("decimal");
  for (const sign of [1, -1]) {
    const value = { kind: "number" as const, value: sign * 1.0049999999999997 };
    expect(await formatting.format(value, "0.00", host.context)).toBe(sign < 0 ? "-1.01" : "1.01");
    expect(await formatting.format(value, "0.00E+00", host.context)).toBe(sign < 0 ? "-1.00E+00" : "1.00E+00");
  }
});
