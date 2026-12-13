import { expect, it, vi } from "vitest";
import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Excel caches qualified in IronCalc cbb40012, LOGICAL/IFERROR.xlsx C49:D55
// and LINEST_LOGEST_issue_1599.xlsx F85:G86 (the latter differs in LibreOffice).
const cases: [string, string, (number | string)[][]][] = [
  ["IFERROR({1;0;2}/{0;0;0},{7,8})", "A1:B3", [[7, 8], [7, 8], [7, 8]]],
  ["IFERROR({1;2;3;4}/{0;1;1;0},{20;30})", "A1:A4", [[20], [2], [3], ["#N/A"]]],
  ["IFERROR({1;2;3;4}/{0;1;1;0},{20;30;40;50})", "A1:A4", [[20], [2], [3], [50]]],
  ["IFERROR({1;2;3;4}/{0;1;1;0},99)", "A1:A4", [[99], [2], [3], [99]]],
  ["LINEST({2;4;7},{1;2;3},{FALSE,TRUE},{TRUE;FALSE})", "A1:B2", [[31 / 14, 2.5], [31 / 14, 2.5]]],
  ["LINEST({2;4;7},{1;2;3},{FALSE,TRUE},{TRUE,FALSE})", "A1:B1", [[31 / 14, 2.5]]],
  ["LINEST({2;4;7},{1;2;3},{FALSE,TRUE},FALSE)", "A1:B1", [[31 / 14, 2.5]]]
];

it.each(cases)("recalculates and reimports Excel array %s", async (formula, range, expected) => {
  const sheet = utils.aoa_to_sheet([[0]]);
  utils.sheet_set_array_formula(sheet, range, formula);
  for (const [index, f] of ['IFERROR(1/0,99)', 'IFERROR(42,1/0)', 'IFERROR(Z99,"err")'].entries()) {
    sheet[`D${index + 1}`] = { t: "n", v: -1, f };
  }
  sheet["!ref"] = "A1:D5";
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "S");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  for (let pass = 0; pass < 2; pass++) {
    const calculated = recalculateWorkbook(book, context, true);
    const bytes = await createXlsxWriter("2008")(calculated, [], context);
    const saved = read(bytes).Sheets.S!;
    expect(saved.A1).toMatchObject({ f: formula, F: range });
    for (const [row, values] of expected.entries()) for (const [column, value] of values.entries()) {
      const cell = saved[utils.encode_cell({ r: row, c: column })]!;
      expect(cell.F).toBe(range);
      expect(cell.t).toBe(typeof value === "number" ? "n" : "e");
      if (typeof value === "number") expect(cell.v).toBeCloseTo(value, 12);
      else expect(cell.v).toBe(42);
    }
    for (const [index, value] of [99, 42, 0].entries()) {
      expect(saved[`D${index + 1}`]).toMatchObject({ t: "n", v: value, f: sheet[`D${index + 1}`]!.f });
    }
    book = await readXlsx(bytes, context);
    expect(book.sheets[0]!.formulaGroups).toEqual(calculated.sheets[0]!.formulaGroups);
  }
});

function calculate(formula: string, grammar = excelGrammar, supplied = context) {
  const parsed = parseExpression(formula, { grammar, position: { sheet: "s", row: 0, column: 0 } });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  return recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [], formulaGroups: [{
    id: "a", kind: "array", expression: serializeExpression(parsed.document, gnumericGrammar, false),
    range: { startRow: 0, endRow: 0, startColumn: 0, endColumn: 0 }
  }] }] }, supplied, true).sheets[0]!.cells[0]!.value;
}

it.each([cases[0]![0], cases[1]![0], cases[4]![0]])("retains native shape rejection: %s", formula => {
  expect(calculate(formula, gnumericGrammar)).toEqual({ kind: "error", value: "#VALUE!" });
  expect(calculate(`_xlfngnumeric.${formula}`)).toEqual({ kind: "error", value: "#VALUE!" });
});

it("bounds Excel IFERROR broadcasting before allocating the result", () => {
  expect(() => calculate("IFERROR(SEQUENCE(11),SEQUENCE(1,10))", excelGrammar,
    { ...context, limits: { ...context.limits, cells: 100 } })).toThrow("limit exceeded");
});

it("honors work limits and cancellation while broadcasting Excel IFERROR", () => {
  const formula = "IFERROR(SEQUENCE(20),SEQUENCE(1,20))";
  expect(() => calculate(formula, excelGrammar,
    { ...context, limits: { ...context.limits, workbookWork: 200 } })).toThrow("limit exceeded");
  const controller = new AbortController();
  let polls = 0;
  const check = controller.signal.throwIfAborted.bind(controller.signal);
  vi.spyOn(controller.signal, "throwIfAborted").mockImplementation(() => {
    if (++polls === 100) controller.abort();
    check();
  });
  expect(() => calculate(formula, excelGrammar, { ...context, signal: controller.signal })).toThrow();
  expect(controller.signal.aborted).toBe(true);
});
