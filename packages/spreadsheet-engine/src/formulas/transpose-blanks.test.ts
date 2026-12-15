import { expect, it } from "vitest";
import { read, utils, write, type CellObject } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Missing-reference and typed-control results agree in Gnumeric 1.12.56 and
// LibreOffice 24.2.7.2. TYPE(array member) differs and is deliberately excluded.
const cases: { name: string; source?: CellObject; expected: CellObject; count: number; blanks: number }[] = [
  { name: "missing reference", expected: { t: "n", v: 0 }, count: 3, blanks: 0 },
  { name: "numeric zero", source: { t: "n", v: 0 }, expected: { t: "n", v: 0 }, count: 3, blanks: 0 },
  { name: "empty text", source: { t: "s", v: "" }, expected: { t: "s", v: "" }, count: 2, blanks: 1 },
  { name: "formula empty text", source: { t: "s", f: '""' }, expected: { t: "s", v: "" }, count: 2, blanks: 1 },
  { name: "boolean", source: { t: "b", v: false }, expected: { t: "b", v: false }, count: 2, blanks: 0 },
  { name: "error", source: { t: "e", v: 42 }, expected: { t: "e", v: 42 }, count: 2, blanks: 0 }
];

it.each(cases)("roundtrips legacy TRANSPOSE $name", async ({ source, expected, count, blanks }) => {
  const sheet = utils.aoa_to_sheet([[7], ["x", 8]]);
  if (source) sheet.B1 = source;
  utils.sheet_set_array_formula(sheet, "D1:E2", "TRANSPOSE(A1:B2)");
  utils.sheet_set_array_formula(sheet, "J1:K2", "A1:B2");
  for (const [row, formula] of ["COUNT(D1:E2)", "ISBLANK(D2)", "COUNTBLANK(D1:E2)", "SUM(D1:E2)", "D2+1"].entries())
    sheet[`H${row + 1}`] = { t: "n", f: formula };
  sheet["!ref"] = "A1:K5";
  const input = utils.book_new(); utils.book_append_sheet(input, sheet, "S");
  let book = await readXlsx(write(input, { type: "buffer", bookType: "xlsx" }), context);
  if (!source) expect(book.sheets[0]!.cells.find(cell => cell.row === 0 && cell.column === 1)).toBeUndefined();
  for (let pass = 0; pass < 2; pass++) {
    const before = structuredClone(book);
    const calculated = recalculateWorkbook(book, context, true);
    expect(book).toEqual(before);
    const bytes = await createXlsxWriter("2008")(calculated, [], context);
    const saved = read(bytes).Sheets.S!;
    expect(saved.D1).toMatchObject({ t: "n", v: 7, f: "TRANSPOSE(A1:B2)", F: "D1:E2" });
    expect(saved.E1).toMatchObject({ t: "s", v: "x" });
    expect(saved.D2).toMatchObject(expected);
    expect(saved.E2).toMatchObject({ t: "n", v: 8 });
    expect(saved.K1).toMatchObject(expected);
    expect(saved.H1).toMatchObject({ t: "n", v: count });
    expect(saved.H2).toMatchObject({ t: "b", v: false });
    expect(saved.H3).toMatchObject({ t: "n", v: blanks });
    if (!source || source.t === "n") {
      expect(saved.H4).toMatchObject({ t: "n", v: 15 });
      expect(saved.H5).toMatchObject({ t: "n", v: 1 });
    }
    book = await readXlsx(bytes, context);
  }
});

it.each([false, true])("preserves intentional native empty members alongside referenced blanks (dynamic=%s)", dynamic => {
  let book: Workbook = { sheets: [{ id: "s", name: "S", cells: [], formulaGroups: [{
    id: "a", kind: "array", dynamic,
    expression: '=TRANSPOSE(IF({TRUE,FALSE},CELL("contents",A1),A1))',
    range: { startRow: 0, endRow: 1, startColumn: 3, endColumn: 3 }
  }] }] };
  for (let pass = 0; pass < 2; pass++) {
    book = recalculateWorkbook(book, context, true);
    expect(book.sheets[0]!.cells.find(cell => cell.row === 0 && cell.column === 3)!.value).toEqual({ kind: "blank" });
    expect(book.sheets[0]!.cells.find(cell => cell.row === 1 && cell.column === 3)!.value).toEqual({ kind: "number", value: 0 });
  }
});
