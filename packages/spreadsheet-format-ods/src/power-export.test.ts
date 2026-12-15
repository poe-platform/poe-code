import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/evaluator";
import { readXlsx } from "@poe-code/xlsx-ast";
import { createOdfWriter, readOdf } from "./odf.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };

function recalculate(book: Workbook) {
  return recalculateWorkbook({ ...book, sheets: book.sheets.map(sheet => ({ ...sheet,
    cells: sheet.cells.map(cell => {
      if (!cell.formula) return cell;
      const { cachedResult: ignored, ...rest } = cell;
      return { ...rest, value: { kind: "blank" as const } };
    }) })) }, context, true);
}

const values = (book: Workbook) => book.sheets[0]!.cells.map(cell => cell.value);

// The seven rows also recalculate exactly in LibreOffice 24.2.7.2 and
// Gnumeric 1.12.56 when their private power names are replaced with POWER.
it.each(["strict", "extended"] as const)("exports live scalar Excel powers as %s OpenFormula", async profile => {
  const source = await readFile(new URL("./fixtures/power/scalar.xlsx", import.meta.url));
  const original = Buffer.from(source), book = await readXlsx(source, context), before = structuredClone(book);
  const expected = recalculate(book);
  expect(expected.sheets[0]!.cells.filter(cell => cell.column === 2).map(cell => cell.value))
    .toEqual([8, -8, 16, 1, 0.125, 2, 0].map(value => ({ kind: "number", value })));
  const bytes = await createOdfWriter(profile)(book, [], context);
  const xml = new TextDecoder().decode(readZipArchiveEntries(bytes).get("content.xml"));
  expect(xml).not.toContain("EXCEL.POW");
  expect(xml).toContain("ABS([.A1]+0)^([.B1]+0)");
  expect(xml).toContain("POWER(ABS([.A1]+0);[.B1]+0)");
  const reopened = await readOdf(bytes, context);
  expect(values(recalculate(reopened))).toEqual(values(expected));
  const edit = (input: Workbook): Workbook => ({ ...input, sheets: input.sheets.map(sheet => ({ ...sheet,
    cells: sheet.cells.map(cell => cell.column === 0
      ? { ...cell, value: { kind: "number" as const, value: 16 } } : cell) })) });
  expect(values(recalculate(edit(reopened)))).toEqual(values(recalculate(edit(book))));
  expect(book).toEqual(before);
  expect(source).toEqual(original);
});

it("preserves Excel power domains, coercion and errors without cached results", async () => {
  const operands = [
    ["0", "0"], ["0", "-1"], ["0", "2"], ["-8", "1/3"], ["-32", "1/5"],
    ["-8", "-1/3"], ["-1", "1/49"], ["-8", "2/3"], ["-8", "0.5"],
    ["-8", "0.3333333333333332"], ["-8", "0.3333333333333334"], ["-8", "1E-20"],
    ["-1", "2147483649"], ["-1", "-2147483649"], ["-1", "9007199254740992"],
    ["0.5", "-2000"], ["-1E-200", "-3"], ["10", "400"], ["2", "-2000"],
    ["-1E-320", "-1/3"], ["2", "-2"], ["TRUE()", "3"], ['"2"', "3"],
    ['"bad"', "3"], ["NA()", "2"], ["2", "1/0"], ['"bad"', "NA()"],
    ["NA()", "1/0"], ["A1", "3"], ["2", "A1"]
  ];
  const formulas = operands.flatMap(([base, exponent]) => [
    `EXCEL.POW(${base},${exponent})`, `EXCEL.POWER(${base},${exponent})`
  ]);
  formulas.push("EXCEL.POWER(EXCEL.POW(-8,1/3),2)+1", "IFERROR(EXCEL.POW(0,-1),42)");
  let book: Workbook = { sheets: [{ id: "s", name: "Data", cells: formulas.map((formula, row) =>
    ({ row, column: 1, formula: "=" + formula, value: { kind: "blank" } })) }] };
  const expected = values(recalculate(book));
  for (let round = 0; round < 2; round++) {
    const bytes = await createOdfWriter("strict")(book, [], context);
    expect(new TextDecoder().decode(readZipArchiveEntries(bytes).get("content.xml"))).not.toContain("EXCEL.POW");
    book = await readOdf(bytes, context);
    expect(values(recalculate(book))).toEqual(expected);
  }
});

it("retains native powers, arrays, range operands and genuine extension names", async () => {
  const formulas = ["0^(-1)", "POWER(0,-1)", "POWER(-8,1,3)", "(-8)^(1/3)",
    "EXCEL.POW({-8,-27},1/3)", "EXCEL.POWER(A1:A2,3)",
    'EXCEL.POWER_CUSTOM("EXCEL.POW")', "EXCEL.POWER(2,3,4)"];
  const book: Workbook = { sheets: [{ id: "s", name: "Data", cells: formulas.map((formula, row) =>
    ({ row, column: 1, formula: "=" + formula, value: { kind: "blank" } })) }] };
  const bytes = await createOdfWriter("strict")(book, [], context);
  const xml = new TextDecoder().decode(readZipArchiveEntries(bytes).get("content.xml"));
  for (const formula of ["0^(-1)", "POWER(0;-1)", "POWER(-8;1;3)", "(-8)^(1/3)",
    "EXCEL.POW({-8;-27};1/3)", "ORG.GNUMERIC.EXCEL.POWER([.A1:.A2];3)",
    "ORG.GNUMERIC.EXCEL.POWER_CUSTOM(&quot;EXCEL.POW&quot;)", "ORG.GNUMERIC.EXCEL.POWER(2;3;4)"])
    expect(xml).toContain(`table:formula="of:=${formula}"`);
  expect(values(recalculate(await readOdf(bytes, context)))).toEqual(values(recalculate(book)));
});

it("bounds duplicated operands in nested power exports", async () => {
  const formula = "=EXCEL.POW(2,EXCEL.POWER(3,EXCEL.POW(4,5)))";
  const book: Workbook = { sheets: [{ id: "s", name: "Data", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" } }
  ] }] };
  await expect(createOdfWriter("strict")(book, [], { ...context,
    limits: { ...context.limits, workbookWork: 100000 } }))
    .rejects.toMatchObject({ code: "resource-limit" });
});
