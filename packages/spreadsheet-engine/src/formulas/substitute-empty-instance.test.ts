import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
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

it.each([
  ['SUBSTITUTE("a-b-c","-","+",)', "#VALUE!", "a+b+c"],
  ['SUBSTITUTE("a-b-c","-","+")', "a+b+c", "a+b+c"],
  ['SUBSTITUTE("a-b-c","-","+",0)', "#VALUE!", "#VALUE!"],
  ['SUBSTITUTE("a-b-c","-","+",A2)', "#VALUE!", "#VALUE!"],
  ['SUBSTITUTE("a-b-c","-","+",2)', "a-b+c", "a-b+c"],
  ['SUBSTITUTE("a-b-c","-","+",-1)', "#VALUE!", "#VALUE!"],
  ['SUBSTITUTE("a-b-c","-","+",1/0)', "#DIV/0!", "#DIV/0!"],
  ['IFERROR(SUBSTITUTE("a-b-c","-","+",),"invalid")', "invalid", "a+b+c"]
] as const)("preserves Excel and native instance selection for %s", (formula, excel, native) => {
  for (const [grammar, expected] of [[excelGrammar, excel], [gnumericGrammar, native]] as const) {
    const parsed = parseExpression("=" + formula, { grammar, position: { sheet: "s", row: 0, column: 2 } });
    if (!parsed.ok) throw new Error("Invalid test formula");
    const book = { sheets: [{ id: "s", name: "Checks", cells: [{ row: 0, column: 2,
      formula: serializeExpression(parsed.document, gnumericGrammar, false), value: { kind: "blank" as const }
    }] }] };
    expect(recalculateWorkbook(book, context, true).sheets[0]!.cells[0]!.value).toEqual({
      kind: expected.startsWith("#") ? "error" : "string", value: expected
    });
  }
});

it("saves native empty-instance caches with a standard XLSX name", async () => {
  const formula = '=SUBSTITUTE("a-b-c","-","+",)';
  const book = { sheets: [{ id: "s", name: "Checks", cells: [{ row: 0, column: 0,
    formula, value: { kind: "blank" as const }
  }] }] };
  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  expect(read(bytes, { xlfn: true }).Sheets.Checks!.A1)
    .toMatchObject({ f: 'SUBSTITUTE("a-b-c","-","+",)', t: "s", v: "a+b+c" });
  // Reopening selects Excel's distinct empty-selector coercion.
  const imported = await readXlsx(bytes, context);
  expect(recalculateWorkbook(imported, context, true).sheets[0]!.cells[0]!.value)
    .toEqual({ kind: "error", value: "#VALUE!" });
});

it("preserves live SUBSTITUTE formulas and typed XLSX caches (2008)", async () => {
  // Reduced from the Excel-tested absent/empty cases in IronCalc's SUBSTITUTE_issue_1889.xlsx.
  const input = await readFile(new URL("./fixtures/substitute-empty-instance.xlsx", import.meta.url));
  const before = read(input, { sheetStubs: true }).Sheets.Checks!;
  let book = await readXlsx(input, context);
  expect(book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
    .toEqual(Array.from({ length: 5 }, () => ({ kind: "blank" })));

  for (let pass = 0; pass < 2; pass++) {
    const original = structuredClone(book);
    const output = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    expect(book).toEqual(original);
    const sheet = read(output).Sheets.Checks!;
    for (const [address, t, v] of [
      ["C1", "e", 15], ["C2", "s", "a+b+c"], ["C3", "e", 15],
      ["C4", "e", 15], ["C5", "s", "a-b+c"]
    ] as const) expect(sheet[address]).toMatchObject({ f: before[address]!.f, t, v });
    expect(sheet.A1).toMatchObject({ t: "b", v: true });
    expect(sheet.A2).toBeUndefined();
    book = await readXlsx(output, context);
    expect(book.sheets[0]!.cells.find(cell => cell.row === 0 && cell.column === 2))
      .toMatchObject({ formulaDirty: false, cachedResult: { kind: "error", value: "#VALUE!" } });
  }
});
