import { expect, it } from "vitest";
import type { Cell, CellValue, Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
};
const inputs: Cell[] = [4, 8, 8, 16].map((value, row) => ({
  row, column: 0, value: { kind: "number", value }
}));
function calculate(formula: string, cells = inputs, supplied = context, hidden = false): CellValue {
  return recalculateWorkbook({ sheets: [{ id: "s", name: "Data",
    rows: hidden ? [{ index: 3, hidden: true }] : [], cells: [
      ...cells, { row: 0, column: 1, value: { kind: "blank" }, formula: `=${formula}` }
    ] }] }, supplied, true).sheets[0]!.cells.at(-1)!.value;
}

// Recorded reduced workbook: all eight options for each selector, with SUM controls.
it.each([
  [9, "", 36], [12, "", 8], [13, "", 8], [14, ",2", 8], [15, ",2", 8],
  [16, ",0.25", 7], [17, ",1", 7], [18, ",0.25", 5], [19, ",1", 5]
] as const)("recalculates selector %s for every option", (selector, k, expected) => {
  for (let option = 0; option < 8; option++) {
    expect(calculate(`AGGREGATE(${selector},${option},A1:A4${k})`), `option ${option}`)
      .toEqual({ kind: "number", value: expected });
  }
});

// Edge expectations also follow the Excel-saved IronCalc AGGREGATE corpus at
// cbb40012a4e3a69a989058ce0e24e17438668522 (MEDIAN through QUARTILE.EXC).
it.each([
  ["AGGREGATE(12,0,A1:A2,A3:A4)", 8], ["AGGREGATE(13,0,A1:A2,A3:A4)", 8],
  ["AGGREGATE(12,0,A10:A11)", "#NUM!"], ["AGGREGATE(13,0,A10:A11)", "#N/A"],
  ["AGGREGATE(13,0,A1,A4)", "#N/A"],
  ["AGGREGATE(12,0,{4,8,8,16})", "#VALUE!"], ["AGGREGATE(13,0,A1:A4*1)", "#VALUE!"],
  ["AGGREGATE(14,0,A1:A4,1)", 16], ["AGGREGATE(15,0,A1:A4,4)", 16],
  ["AGGREGATE(14,0,A1:A4,0)", "#NUM!"], ["AGGREGATE(15,0,A1:A4,5)", "#NUM!"],
  ["AGGREGATE(14,0,A1:A4,0.5)", "#NUM!"], ["AGGREGATE(15,0,A1:A4,0.5)", "#NUM!"],
  ["AGGREGATE(14,0,{1,4,8,16},2.7)", 4], ["AGGREGATE(15,0,{1,4,8,16},2.7)", 4],
  ["AGGREGATE(16,0,A1:A4,0)", 4], ["AGGREGATE(16,0,A1:A4,1)", 16],
  ["AGGREGATE(16,0,A1:A4,-0.1)", "#NUM!"], ["AGGREGATE(16,0,A1:A4,1.1)", "#NUM!"],
  ["AGGREGATE(17,0,A1:A4,0)", 4], ["AGGREGATE(17,0,A1:A4,4)", 16],
  ["AGGREGATE(17,0,A1:A4,2.5)", 8], ["AGGREGATE(17,0,A1:A4,-1)", "#NUM!"],
  ["AGGREGATE(17,0,A1:A4,5)", "#NUM!"],
  ["AGGREGATE(18,0,A1:A4,0)", "#NUM!"], ["AGGREGATE(18,0,A1:A4,1)", "#NUM!"],
  ["AGGREGATE(18,0,A1:A4,0.1)", "#NUM!"], ["AGGREGATE(18,0,A1:A4,0.9)", "#NUM!"],
  ["AGGREGATE(18,0,A1:A4,0.2)", 4], ["AGGREGATE(18,0,A1:A4,0.8)", 16],
  ["AGGREGATE(19,0,A1:A4,0)", "#NUM!"], ["AGGREGATE(19,0,A1:A4,4)", "#NUM!"],
  ["AGGREGATE(19,0,A1:A4,2.5)", 8],
  ["AGGREGATE(14,6,A1:A4,NA())", "#VALUE!"],
  ["AGGREGATE(20,0,A1:A4)", "#VALUE!"], ["SUBTOTAL(12,A1:A4)", "#VALUE!"],
  ["SUBTOTAL(112,A1:A4)", "#VALUE!"]
] as const)("evaluates %s", (formula, expected) => {
  expect(calculate(formula)).toEqual({ kind: typeof expected === "number" ? "number" : "error", value: expected });
});

it.each([14, 15, 16, 17, 18, 19])("validates the required k for selector %s", selector => {
  for (const suffix of ["", ',"text"', ",NA()", ",1,2"]) {
    expect(calculate(`AGGREGATE(${selector},6,A1:A4${suffix})`), suffix).toEqual({ kind: "error", value: "#VALUE!" });
  }
  const k = selector === 16 || selector === 18 ? "0.5" : "2";
  expect(calculate(`AGGREGATE(${selector},0,A1:A4,"${k}")`)).toEqual({ kind: "number", value: 8 });
  expect(calculate(`AGGREGATE(${selector},0,A10:A11,${k})`)).toEqual({ kind: "error", value: "#NUM!" });
  expect(calculate(`AGGREGATE(${selector},0,A1:A4,C1)`)).toEqual(
    selector === 16 || selector === 17 ? { kind: "number", value: 4 } : { kind: "error", value: "#NUM!" }
  );
});

it.each([
  [12, "", [8, 8, 8, 8]], [13, "", [8, 8, 8, 8]],
  [14, ",1", [16, 8, 36, 36]], [15, ",4", [16, "#NUM!", 16, 36]],
  [16, ",0.25", [7, 6, 8, 7]], [17, ",1", [7, 6, 8, 7]],
  [18, ",0.25", [5, 4, 6, 5]], [19, ",1", [5, 4, 6, 5]]
] as const)("preserves filtering for selector %s", (selector, k, results) => {
  const cells: Cell[] = [...inputs,
    { row: 4, column: 0, value: { kind: "error", value: "#DIV/0!" } },
    { row: 5, column: 0, value: { kind: "blank" }, formula: "=SUBTOTAL(9,A1:A4)" }
  ];
  for (let option = 0; option < 8; option++) {
    const expected = [2, 3, 6, 7].includes(option) ? results[option < 4 ? option - 2 : option - 4] : "#DIV/0!";
    expect(calculate(`AGGREGATE(${selector},${option},A1:A6${k})`, cells, context, true), `option ${option}`)
      .toEqual({ kind: typeof expected === "number" ? "number" : "error", value: expected });
  }
});

it.each([[14, "2", 8], [15, "2", 8], [16, "0.25", 7], [17, "1", 7], [18, "0.25", 5], [19, "1", 5]] as const)(
  "accepts literal and calculated arrays for selector %s", (selector, k, expected) => {
    expect(calculate(`AGGREGATE(${selector},0,{4,8;8,16},${k})`)).toEqual({ kind: "number", value: expected });
    // Calculated arrays have no hidden-row metadata; options still filter errors.
    expect(calculate(`AGGREGATE(${selector},7,A1:A4*1,${k})`, inputs, context, true)).toEqual({ kind: "number", value: expected });
  }
);
it("filters errors from calculated array elements without collapsing the range", () => {
  expect(calculate("AGGREGATE(14,6,A1:A4/(A1:A4>4),1)")).toEqual({ kind: "number", value: 16 });
  expect(calculate("AGGREGATE(14,4,A1:A4/(A1:A4>4),1)")).toEqual({ kind: "error", value: "#DIV/0!" });
});

it.each(["AGGREGATE(12,0,A1:A101)", "AGGREGATE(14,0,A1:A101,1)"])("bounds reference traversal: %s", formula => {
  expect(() => calculate(formula)).toThrow("ssconvert calculation range limit exceeded");
});
it("bounds combined median input and array input", () => {
  expect(() => calculate("AGGREGATE(12,0,A1:A60,A1:A60)")).toThrow("ssconvert calculation array limit exceeded");
  expect(() => calculate("AGGREGATE(14,0,SEQUENCE(101),1)")).toThrow("limit exceeded");
});
it.each(["AGGREGATE(12,0,A1:A4)", "AGGREGATE(14,0,A1:A4,2)"])("keeps input atomic on work exhaustion: %s", formula => {
  const book: Workbook = { sheets: [{ id: "s", name: "Data", cells: [...inputs,
    { row: 0, column: 1, value: { kind: "number", value: 999 }, formula: `=${formula}` }
  ] }] };
  const original = structuredClone(book);
  expect(() => recalculateWorkbook(book, { ...context, limits: { ...context.limits, workbookWork: 40 } }, true))
    .toThrow("ssconvert workbook work limit exceeded");
  expect(book).toEqual(original);
});
it.each([[12, ""], [13, ""], [14, ",2"], [19, ",1"]] as const)("cancels selector %s during evaluation without changing input", (selector, k) => {
  const controller = new AbortController(), reason = new Error("cancel aggregate");
  const book: Workbook = { sheets: [{ id: "s", name: "Data", cells: [...inputs,
    { row: 0, column: 1, value: { kind: "number", value: 999 }, formula: `=AGGREGATE(${selector},0,A1:A4${k})` }
  ] }] };
  const original = structuredClone(book);
  let evaluating = false, ticks = 0;
  expect(() => recalculateWorkbook(book, { ...context, signal: controller.signal }, true, undefined, {
    target: { sheet: "s", row: 0, column: 1 }, tick() { if (evaluating && ++ticks === 20) controller.abort(reason); }
  }, () => { evaluating = true; })).toThrow(reason);
  expect(ticks).toBe(20);
  expect(book).toEqual(original);
});

// Existing selectors retain their statistical definitions and filtering path.
it.each([9, 4, 4, 16, 4, 4096, Math.sqrt(76 / 3), Math.sqrt(19), 36, 76 / 3, 19].map((expected, index) => [index + 1, expected] as const))(
  "preserves selector %s", (selector, expected) => {
    expect(calculate(`AGGREGATE(${selector},0,A1:A4)`)).toEqual({ kind: "number", value: expected });
  }
);
