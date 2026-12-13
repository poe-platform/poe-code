import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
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

// Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// ENGINEERING/NUMBER_SYSTEMS.xlsx, Decimal!I32 = BIN2OCT(F32), absent F32, text "0".
it("distinguishes Excel blank references from native Gnumeric conversions", () => {
  for (const grammar of [excelGrammar, gnumericGrammar]) {
    for (const operand of ["A1", "A2"]) {
      const parsed = parseExpression(`=BIN2OCT(${operand})`, {
        grammar, position: { sheet: "s", row: 0, column: 1 }
      });
      if (!parsed.ok) throw new Error("Invalid test formula");
      const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Blank", cells: [
        { row: 1, column: 0, value: { kind: "blank" } },
        { row: 0, column: 1, value: { kind: "blank" },
          formula: serializeExpression(parsed.document, gnumericGrammar, false) }
      ] }] }, context, true);
      expect(book.sheets[0]!.cells.find(cell => cell.column === 1)!.value).toEqual(
        grammar === excelGrammar ? { kind: "string", value: "0" } : { kind: "error", value: "#NUM!" }
      );
    }
  }
});

it("recalculates and roundtrips Excel BIN2OCT blanks, controls and live formulas", async () => {
  const cases = [
    ["BIN2OCT(A1)", "s", "0"], ["BIN2OCT(A2)", "s", "0"],
    ["BIN2OCT(A3)", "s", "0"], ["BIN2OCT(A4)", "s", "0"],
    ["BIN2OCT(A5)", "s", "0"], ['BIN2OCT("")', "s", "0"],
    ["BIN2OCT(A1,4)", "s", "0000"],
    ["BIN2OCT(A1,0)", "e", 36], ["BIN2OCT(A1,11)", "e", 36],
    ["BIN2OCT(2)", "e", 36], ["BIN2OCT()", "e", 42],
    ["BIN2OCT(1/0)", "e", 7], ["BIN2OCT(A1,1/0)", "e", 7],
    ['BIN2OCT("1000000000")', "s", "7777777000"],
    ['BIN2OCT("0111111111")', "s", "777"],
    ['HEX2BIN("bad")', "e", 36]
  ] as const;
  const sheet = utils.aoa_to_sheet([]);
  sheet.A2 = { t: "s", v: "" };
  sheet.A3 = { t: "n", v: 0 };
  sheet.A4 = { t: "s", v: "0" };
  sheet.A5 = { t: "s", f: '""' };
  for (const [row, [f]] of cases.entries()) sheet[`B${row + 1}`] = { t: "n", f };
  sheet["!ref"] = `A1:B${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Blank");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  for (let pass = 0; pass < 2; pass++) {
    const original = structuredClone(book);
    const calculated = recalculateWorkbook(book, context, true);
    expect(book).toEqual(original);
    const bytes = await createXlsxWriter("2008")(calculated, [], context);
    const saved = read(bytes).Sheets.Blank!;
    for (const [row, [f, t, v]] of cases.entries()) {
      expect(saved[`B${row + 1}`], f).toMatchObject({ f, t, v });
    }
    expect(saved.A1).toBeUndefined();
    expect(saved.A2).toMatchObject({ t: "s", v: "" });
    expect(saved.A3).toMatchObject({ t: "n", v: 0 });
    expect(saved.A4).toMatchObject({ t: "s", v: "0" });
    expect(saved.A5).toMatchObject({ f: '""', t: "s", v: "" });
    book = await readXlsx(bytes, context);
  }
});
