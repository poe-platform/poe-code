import { read, utils, write } from "@e965/xlsx";
import { csvFormat } from "@poe-code/spreadsheet-format-csv";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { createEngine, defaultSsconvertLimits } from "../engine.js";
import { setCellText } from "../workbook/updates/index.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it.each(["csv", "xlsx"])("exports standard DATE from %s and recalculates without caches after editing the year", async format => {
  const engine = createEngine({ formats: [csvFormat] });
  try {
    const source = utils.book_new();
    const sheet = utils.aoa_to_sheet([["year", "date", "next"], [2024]]);
    sheet.B2 = { t: "n", f: "DATE(A2,2,29)" };
    sheet.C2 = { t: "n", f: "B2+1" };
    sheet["!ref"] = "A1:C2";
    utils.book_append_sheet(source, sheet, "Dates");
    let book = format === "xlsx"
      ? await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context)
      : await engine.readWorkbook({ kind: "stream", filename: "dates.csv", source: [new TextEncoder().encode(
        '"year","date","next"\n"2024","=DATE(A2,2,29)","=B2+1"\n'
      )] }, {}, context);
    expect(book.sheets[0]!.cells.find(cell => cell.row === 1 && cell.column === 1)!.formula)
      .toBe(format === "csv" ? "=DATE(A2,2,29)" : "=EXCEL.DATE(A2,2,29)");

    // Gregorian dates plus Excel's serial offset: 2024-02-29 and 2023-03-01.
    for (const [year, serial] of [[2024, 45351], [2023, 44986]] as const) {
      for (let pass = 0; pass < 2; pass++) {
        book = setCellText(book, { sheet: book.sheets[0]!.id, startRow: 1, endRow: 1, startColumn: 0, endColumn: 0 }, String(year), context);
        const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
        const saved = read(bytes, { xlfn: true });
        const output = saved.Sheets[saved.SheetNames[0]!]!;
        expect(output.A2).toMatchObject({ t: "n", v: year });
        expect(output.B2).toMatchObject({ t: "n", v: serial, f: "DATE(A2,2,29)" });
        expect(output.C2).toMatchObject({ t: "n", v: serial + 1, f: "B2+1" });
        output.B2 = { t: "n", f: output.B2!.f! };
        output.C2 = { t: "n", f: output.C2!.f! };
        book = await readXlsx(write(saved, { type: "buffer", bookType: "xlsx" }), context);
        expect(book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
          .toEqual([{ kind: "blank" }, { kind: "blank" }]);
      }
    }
  } finally { await engine.dispose(); }
});

it("exports DATE without changing native coercion or source-specific function names", () => {
  const position = { sheet: "s", row: 0, column: 0 };
  const formula = '=DATE("2024",2,29)+EXP(0)';
  const parsed = parseExpression(formula, { grammar: gnumericGrammar, position });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  expect(serializeExpression(parsed.document, excelGrammar, false))
    .toBe('=(DATE("2024",2,29)+_xlfngnumeric.EXP(0))');
  expect(serializeExpression(parsed.document, gnumericGrammar, false)).toBe('=(DATE("2024",2,29)+EXP(0))');
  expect(recalculateWorkbook({ sheets: [{ id: "s", name: "Dates", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" } }
  ] }] }, context, true).sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: 45352 });
});
