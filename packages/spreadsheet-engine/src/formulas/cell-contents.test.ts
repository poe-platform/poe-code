import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { Cell, CellValue } from "@poe-code/spreadsheet-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it.each([excelGrammar, gnumericGrammar])("preserves $id CELL value types and formula identity", grammar => {
  const inputs: CellValue[] = [
    { kind: "blank" }, { kind: "number", value: 42 }, { kind: "string", value: "text" },
    { kind: "string", value: "" }, { kind: "boolean", value: false }, { kind: "error", value: "#DIV/0!" }
  ];
  const formulas = [
    '=CELL("contents",A1)', '=ISNUMBER(CELL("contents",A1))', '=ISBLANK(CELL("contents",A1))',
    '=CELL("type",A1)', '=CELL("CoNtEnTs",A2)',
    ...inputs.slice(1).map((_, index) => `=CELL("contents",A${index + 3})`),
    '=CELL("contents",A1:A3)', '=CELL("contents",OFFSET(A1,0,0))',
    '=CELL("contents",INDIRECT("A1"))'
  ];
  const cells: Cell[] = inputs.map((value, index) => ({ row: index + 1, column: 0, value }));
  for (const [row, formula] of formulas.entries()) {
    const position = { sheet: "s", row, column: 2 };
    const parsed = parseExpression(formula, { grammar, position });
    if (!parsed.ok) throw new Error("Invalid test formula");
    const internal = serializeExpression(parsed.document, gnumericGrammar, false, true);
    const reparsed = parseExpression(internal, { position });
    if (!reparsed.ok) throw new Error("Invalid internal formula");
    expect(serializeExpression(reparsed.document, grammar, false, true)).toBe(formula);
    const exported = serializeExpression(reparsed.document, excelGrammar, false, true);
    const reimported = parseExpression(exported, { grammar: excelGrammar, position });
    if (!reimported.ok) throw new Error("Invalid exported formula");
    expect(serializeExpression(reimported.document, gnumericGrammar, false, true)).toBe(internal);
    cells.push({ row, column: 2, formula: internal, value: { kind: "blank" } });
  }
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells }] }, context, true);
  const empty: CellValue = grammar === excelGrammar ? { kind: "number", value: 0 } : { kind: "blank" };
  expect(book.sheets[0]!.cells.filter(cell => cell.column === 2).map(cell => cell.value)).toEqual([
    empty, { kind: "boolean", value: grammar === excelGrammar },
    { kind: "boolean", value: grammar !== excelGrammar }, { kind: "string", value: "b" },
    empty, ...inputs.slice(1), empty, empty, empty
  ]);
});

// Excel's cached zero is also recorded at CELL!B11 in the Apache-2.0 reference:
// https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/INFORMATION/CELL.xlsx
it("exports numeric zero and typed controls while retaining live CELL formulas across XLSX round-trips", async () => {
  const input = await readFile(new URL("./fixtures/cell-contents.xlsx", import.meta.url));
  let book = await readXlsx(input, context);
  const original = read(input, { sheetStubs: true }).Sheets[book.sheets[0]!.name]!;
  for (const cell of book.sheets[0]!.cells.filter(cell => cell.formula)) expect(cell.value).toEqual({ kind: "blank" });
  const expected = [
    { t: "n", v: 0 }, { t: "b", v: true }, { t: "b", v: false }, { t: "s", v: "b" },
    { t: "n", v: 42 }, { t: "s", v: "text" }, { t: "b", v: false }, { t: "e", v: 7 }
  ];
  for (let pass = 0; pass < 2; pass++) {
    const output = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const saved = read(output).Sheets[book.sheets[0]!.name]!;
    for (const [row, value] of expected.entries()) expect(saved[`C${row + 1}`]).toMatchObject(value);
    for (const [address, cell] of Object.entries(original)) {
      if (address.startsWith("!")) continue;
      if (cell.f) expect(saved[address]!.f).toBe(cell.f);
      else if (cell.t !== "z") expect(saved[address]).toMatchObject({ t: cell.t, v: cell.v });
    }
    book = await readXlsx(output, context);
  }
});
