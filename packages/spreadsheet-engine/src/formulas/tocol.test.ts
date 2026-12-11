import { expect, it } from "vitest";
import type { CellValue, Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 2, operations: 10000, workbookWork: 10000 }
};
const inputs: CellValue[][] = [
  [{ kind: "number", value: 1 }, { kind: "blank" }, { kind: "error", value: "#N/A" }],
  [{ kind: "string", value: "" }, { kind: "boolean", value: false }, { kind: "number", value: 0 }]
];

function calculate(formula: string, ctx = context) {
  const book: Workbook = { sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 4, formula: `=${formula}`, value: { kind: "blank" } },
    ...inputs.flatMap((row, r) => row.map((value, c) => ({ row: r, column: c, value })))
  ] }] };
  return recalculateWorkbook(book, ctx, true).sheets[0]!.cells.find(cell => cell.column === 4)!.value;
}

it.each([false, true])("scans mixed cell types in column order %s with all ignore modes", byColumn => {
  const ordered = byColumn ? [inputs[0]![0]!, inputs[1]![0]!, inputs[0]![1]!, inputs[1]![1]!, inputs[0]![2]!, inputs[1]![2]!]
    : inputs.flat();
  for (const ignore of [0, 1, 2, 3]) {
    const kept = ordered.filter(cell => !(ignore % 2 === 1 && cell.kind === "blank") && !(ignore >= 2 && cell.kind === "error"));
    const formula = `TOCOL(A1:C2,${ignore},${byColumn ? "TRUE" : "FALSE"})`;
    expect(calculate(`ROWS(${formula})`)).toEqual({ kind: "number", value: kept.length });
    expect(calculate(`COLUMNS(${formula})`)).toEqual({ kind: "number", value: 1 });
    for (const [index, cell] of kept.entries()) expect(calculate(`INDEX(${formula},${index + 1})`))
      .toEqual(cell.kind === "blank" ? { kind: "number", value: 0 } : cell);
  }
});

it.each<[string, CellValue]>([
  ["INDEX(TOCOL({1,2;3,4}),2)", { kind: "number", value: 2 }],
  ["INDEX(TOCOL({1,2;3,4},,TRUE),2)", { kind: "number", value: 3 }],
  ["INDEX(TOCOL({1,2;3,4},0,1),2)", { kind: "number", value: 3 }],
  ['INDEX(TOCOL({1,2;3,4},"0","TRUE"),2)', { kind: "number", value: 3 }],
  ["TOCOL(7)", { kind: "number", value: 7 }],
  ['TOCOL("text")', { kind: "string", value: "text" }],
  ["TOCOL(TRUE)", { kind: "boolean", value: true }],
  ["TOCOL(B1)", { kind: "number", value: 0 }],
  ["ROWS(TOCOL(B1,1))", { kind: "error", value: "#CALC!" }],
  ["ROWS(TOCOL({#N/A,#DIV/0!},2))", { kind: "error", value: "#CALC!" }],
  ["TOCOL(A1:C2,4)", { kind: "error", value: "#VALUE!" }],
  ["TOCOL(A1:C2,-1)", { kind: "error", value: "#VALUE!" }],
  ['TOCOL(A1:C2,"bad")', { kind: "error", value: "#VALUE!" }],
  ['TOCOL(A1:C2,0,"bad")', { kind: "error", value: "#VALUE!" }],
  ["TOCOL(A1:C2,1/0)", { kind: "error", value: "#DIV/0!" }],
  ["TOCOL(A1:C2,0,NA())", { kind: "error", value: "#N/A" }],
  ["TOCOL()", { kind: "error", value: "#N/A" }],
  ["TOCOL(A1:C2,0,FALSE,1)", { kind: "error", value: "#N/A" }]
])("calculates %s", (formula, expected) => {
  expect(calculate(formula)).toEqual(expected);
});

it("round trips the future function through native formula syntax", () => {
  const position = { sheet: "s", row: 0, column: 4 };
  const parsed = parseExpression("=_xlfn.TOCOL(A1:C2,3,TRUE)", { grammar: excelGrammar, position });
  if (!parsed.ok) throw new Error("Invalid Excel formula");
  const native = serializeExpression(parsed.document, gnumericGrammar, false);
  expect(native).toBe("=TOCOL(A1:C2,3,TRUE)");
  const reparsed = parseExpression(native, { position });
  if (!reparsed.ok) throw new Error("Invalid native formula");
  expect(serializeExpression(reparsed.document, excelGrammar, false)).toBe("=_xlfn.TOCOL(A1:C2,3,TRUE)");
});

it("bounds scanning even when every scanned cell would be ignored", () => {
  expect(() => calculate("ROWS(TOCOL(A10:C1000,3))")).toThrow(/array limit/);
  expect(() => calculate("ROWS(TOCOL(A10:A99,3))", { ...context, limits: { ...context.limits, workbookWork: 40 } }))
    .toThrow(/work limit/);
});

it("observes cancellation while scanning", () => {
  const controller = new AbortController();
  let checks = 0;
  const signal = { throwIfAborted() { if (++checks === 40) controller.abort(new Error("cancel TOCOL")); controller.signal.throwIfAborted(); } } as AbortSignal;
  expect(() => calculate("ROWS(TOCOL(A10:A99,3))", { ...context, signal })).toThrow("cancel TOCOL");
});
