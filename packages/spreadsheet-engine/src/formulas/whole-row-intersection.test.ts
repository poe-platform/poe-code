import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

it.each([excelGrammar, gnumericGrammar])("parses whole-row intersections in $id", grammar => {
  for (const source of ["=B:B 2:2", "=B:B $2:$2", "=B:B 2:$2", "=B:B $2:2", "=SUM(A:C 2:2)", "=2:2 B:B", "=A1:C2 B:B", "=XFD:XFD 1048576:1048576"]) {
    const result = parseExpression(source, { position: { sheet: "S", row: 3, column: 4 }, grammar });
    expect(result.ok, source).toBe(true);
    if (!result.ok) throw new Error(result.diagnostic.message);
    expect(parseExpression(serializeExpression(result.document, grammar, false), {
      position: { sheet: "S", row: 3, column: 4 }, grammar
    }).ok).toBe(true);
  }
});

it.each(["0:0", "2:", "2:0", "2:2:2", "2:A", "2", "2.5", "2e2", "9007199254740992:9007199254740992"])("rejects invalid intersection operand %s", operand => {
  expect(parseExpression(`=B:B ${operand}`, {
    position: { sheet: "S", row: 0, column: 0 }, grammar: excelGrammar
  }).ok).toBe(false);
});

it("recalculates and retains live whole-row intersections through XLSX export and reimport", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const formulas = ["B:B 2:2", "SUM(A:C 2:2)", "SUM(A1:C2 B:B)", "SUM(B:B A1:C2)", "B:B $2:$2", "SUM(A:C $2:$2)", "2:2 B:B", "C:C 7:7"];
  const sheet = utils.aoa_to_sheet([[1, 10, 100], [2, 20, 200]]);
  sheet.C7 = { t: "n", v: 21 };
  formulas.forEach((f, index) => { sheet[`E${index + 1}`] = { t: "n", f }; });
  utils.sheet_set_array_formula(sheet, "G1:I1", "A:C 2:2");
  sheet["!ref"] = "A1:I8";
  const input = utils.book_new();
  utils.book_append_sheet(input, sheet, "S");
  const book = await readXlsx(write(input, { type: "buffer", bookType: "xlsx" }), context);
  const calculated = recalculateWorkbook(book, context, true);
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  const exported = read(bytes).Sheets.S!;
  const expected = [20, 222, 30, 30, 20, 222, 20, 21];
  formulas.forEach((f, index) => {
    expect(exported[`E${index + 1}`]).toMatchObject({ f, t: "n", v: expected[index] });
  });
  for (const [address, v] of [["G1", 2], ["H1", 20], ["I1", 200]] as const) {
    expect(exported[address]).toMatchObject({ t: "n", v, F: "G1:I1" });
  }
  const restored = await readXlsx(bytes, context);
  expect(restored.sheets[0]!.formulaGroups).toEqual(book.sheets[0]!.formulaGroups);
  expect(restored.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.formula))
    .toEqual(book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.formula));
  const recalculated = recalculateWorkbook(restored, context, true);
  expect(recalculated.sheets[0]!.cells.filter(cell => cell.formula && cell.column === 4).map(cell => cell.value))
    .toEqual(expected.map(value => ({ kind: "number", value })));
});
