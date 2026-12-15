import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import type { Cell, Workbook } from "@poe-code/spreadsheet-ast";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/evaluator";
import { readXlsx } from "@poe-code/xlsx-ast";
import { createOdfWriter, readOdf } from "./odf.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
const names = ["SIN", "COS", "TAN", "ASIN", "ACOS", "ATAN", "SINH", "COSH", "TANH"];
const content = (bytes: Uint8Array) => new TextDecoder().decode(readZipArchiveEntries(bytes).get("content.xml"));
function values(book: Workbook) {
  return recalculateWorkbook({ ...book, sheets: book.sheets.map(sheet => ({ ...sheet,
    cells: sheet.cells.map(cell => {
      const { cachedResult: ignored, ...rest } = cell;
      return cell.formula ? { ...rest, value: { kind: "blank" as const } } : cell;
    }) })) }, context, true).sheets[0]!.cells.slice().sort((a, b) => a.row - b.row || a.column - b.column).map(cell => cell.value);
}

it.each(["strict", "extended"] as const)("exports live Excel trigonometry as %s OpenFormula", async profile => {
  const source = await readFile(new URL("./fixtures/trig/scalar.xlsx", import.meta.url));
  const original = Buffer.from(source), book = await readXlsx(source, context), before = structuredClone(book);
  const bytes = await createOdfWriter(profile)(book, [], context);
  expect(content(bytes)).not.toContain("ORG.GNUMERIC.EXCEL.");
  for (const name of ["SIN", "COS", "TAN"]) expect(content(bytes)).toContain(`${name}(`);
  const reopened = await readOdf(bytes, context);
  expect(reopened.sheets[0]!.cells.filter(cell => cell.formula)).toHaveLength(30);
  // Python libm oracle; independently recalculated by Gnumeric 1.12.56 and Calc 24.2.7.
  const expected = [
    [0, 0, 0, 1000000, 0, 1000000], [0.25, 1, 247404, 968912, 255342, 1471658],
    [-0.5, -2, -479426, 877583, -546302, -148145], [1, 4, 841471, 540302, 1557408, 2939181],
    [2, 8, 909297, -416147, -2185040, -1691890], [-2, -8, -909297, -416147, 2185040, 859596]
  ].flat().map(value => ({ kind: "number", value }));
  expect(values(book)).toEqual(expected);
  expect(values(reopened)).toEqual(expected);
  const edit = (input: Workbook): Workbook => ({ ...input, sheets: input.sheets.map(sheet => ({ ...sheet,
    cells: sheet.cells.map(cell => cell.column === 0
      ? { ...cell, value: { kind: "number" as const, value: 0.5 } } : cell) })) });
  expect(values(edit(reopened))).toEqual(values(edit(book)));
  expect(book).toEqual(before);
  expect(source).toEqual(original);
});

it.each(["strict", "extended"] as const)("exports live inverse and hyperbolic calls as %s OpenFormula", async profile => {
  const source = await readFile(new URL("./fixtures/trig/inverse-hyperbolic.xlsx", import.meta.url));
  const original = Buffer.from(source), book = await readXlsx(source, context), before = structuredClone(book);
  const bytes = await createOdfWriter(profile)(book, [], context);
  expect(content(bytes)).not.toContain("ORG.GNUMERIC.EXCEL.");
  for (const name of ["ASIN", "ACOS", "ATAN", "SINH", "COSH", "TANH"]) expect(content(bytes)).toContain(`${name}(`);
  const reopened = await readOdf(bytes, context);
  expect(reopened.sheets[0]!.cells.filter(cell => cell.formula)).toHaveLength(48);
  // Independent Python libm oracle, rounded away from half boundaries.
  const expected = [
    [-0.75, -3, -848062, 2418858, -643501, -822317, 1294683, -635149, 764512],
    [-0.25, -1, -252680, 1823477, -244979, -252612, 1031413, -244919, 1859700],
    [0, 0, 0, 1570796, 0, 0, 1000000, 0, 2570796],
    [0.25, 1, 252680, 1318116, 244979, 252612, 1031413, 244919, 3344719],
    [0.5, 2, 523599, 1047198, 463648, 521095, 1127626, 462117, 4145283],
    [0.75, 3, 848062, 722734, 643501, 822317, 1294683, 635149, 4966446]
  ];
  expect(values(book)).toEqual(expected.flat().map(value => ({ kind: "number", value })));
  expect(values(reopened)).toEqual(values(book));
  const edited: Workbook = { ...reopened, sheets: reopened.sheets.map(sheet => ({ ...sheet,
    cells: sheet.cells.map(cell => cell.column === 0
      ? { ...cell, value: { kind: "number" as const, value: 0.5 } } : cell) })) };
  expect(values(edited)).toEqual(Array.from({ length: 6 }, () => expected[4]!).flat()
    .map(value => ({ kind: "number", value })));
  expect(book).toEqual(before);
  expect(source).toEqual(original);
});

it("retains numeric text, date text, blanks, Booleans and errors after input edits", async () => {
  const inputs = ['"2024-01-10"', '" 2024-01-10 "', '"0.25"', '" 0.25 "', '"bad"',
    '""', '"TRUE"', '"FALSE"', 'TRUE()', 'FALSE()', 'NA()', '1/0', '0.25', '"12:00"', '"25:00"', '"12pm"',
    '"2024-01-10 12:00"', '"Jan  10 2024"', '" $10 "', '" (10) "', '"1 2"', '-1', '1', '1.01', '-1.01', '1000', '-1000'];
  const cells: Cell[] = inputs.flatMap((input, row) => [
    { row, column: 0, formula: `=${input}`, value: { kind: "blank" } },
    ...names.flatMap((name, column) => [
      { row, column: column + 1, formula: `=EXCEL.${name}(A${row + 1})`, value: { kind: "blank" as const } },
      { row, column: column + names.length + 1, formula: `=EXCEL.${name}(${input})`, value: { kind: "blank" as const } }
    ])
  ]);
  cells.push(...names.map((name, column) => ({ row: inputs.length, column: column + 1,
    formula: `=EXCEL.${name}(A${inputs.length + 1})`, value: { kind: "blank" as const } })));
  const book: Workbook = { sheets: [{ id: "s", name: "Checks", cells }] };
  const bytes = await createOdfWriter("strict")(book, [], context);
  expect(content(bytes)).not.toContain("ORG.GNUMERIC.EXCEL.");
  const reopened = await readOdf(bytes, context);
  expect(values(reopened)).toEqual(values(book));
  for (const text of [" 2024-01-10 ", "2024-01-10", " 0.5 "]) {
    const edit = (input: Workbook): Workbook => ({ ...input, sheets: input.sheets.map(sheet => ({ ...sheet,
      cells: sheet.cells.map(cell => cell.column === 0
        ? { row: cell.row, column: 0, value: { kind: "string" as const, value: text } } : cell) })) });
    expect(values(edit(reopened))).toEqual(values(edit(book)));
  }
});

it("keeps ODS-origin calls and genuine extension names intact", async () => {
  const formulas = [...names.map(name => `${name}(" 2024-01-10 ")`), 'EXCEL.SIN_CUSTOM("EXCEL.COS")'];
  const book: Workbook = { sheets: [{ id: "s", name: "Data", cells: formulas.map((formula, row) =>
    ({ row, column: 1, formula: "=" + formula, value: { kind: "blank" } })) }] };
  const bytes = await createOdfWriter("strict")(book, [], context);
  for (const formula of [...names.map(name => `${name}(&quot; 2024-01-10 &quot;)`),
    'ORG.GNUMERIC.EXCEL.SIN_CUSTOM(&quot;EXCEL.COS&quot;)']) expect(content(bytes)).toContain(`of:=${formula}`);
  expect(values(await readOdf(bytes, context))).toEqual(values(book));
});

it("preserves elementwise coercion in Excel array formulas", async () => {
  const book: Workbook = { sheets: [{ id: "s", name: "Arrays",
    formulaGroups: names.map((name, column) => ({ id: name, kind: "array" as const,
      expression: `=EXCEL.${name}(A1:A4)`,
      range: { startRow: 0, endRow: 3, startColumn: column + 1, endColumn: column + 1 } })),
    cells: [
      ...["2024-01-10", " 2024-01-10 ", " 0.25 ", "12:00"].map((value, row) =>
        ({ row, column: 0, value: { kind: "string" as const, value } })),
      ...names.map((name, column) => ({ row: 0, column: column + 1, formulaGroup: name,
        formula: `=EXCEL.${name}(A1:A4)`, value: { kind: "blank" as const } }))
    ] }] };
  const bytes = await createOdfWriter("strict")(book, [], context);
  expect(content(bytes)).not.toContain("ORG.GNUMERIC.EXCEL.");
  expect(values(await readOdf(bytes, context))).toEqual(values(book));
});

it("retains invalid arities and bounds duplicated nested operands", async () => {
  const book: Workbook = { sheets: [{ id: "s", name: "Data", cells: names.flatMap((name, row) => [
    { row, column: 0, formula: `=EXCEL.${name}()`, value: { kind: "blank" as const } },
    { row, column: 1, formula: `=EXCEL.${name}(1,2)`, value: { kind: "blank" as const } }
  ]) }] };
  const bytes = await createOdfWriter("strict")(book, [], context);
  for (const name of names) {
    expect(content(bytes)).toContain(`ORG.GNUMERIC.EXCEL.${name}()`);
    expect(content(bytes)).toContain(`ORG.GNUMERIC.EXCEL.${name}(1;2)`);
  }
  expect(values(await readOdf(bytes, context))).toEqual(values(book));
  const nested: Workbook = { sheets: [{ id: "s", name: "Data", cells: [
    { row: 0, column: 0, formula: "=EXCEL.SIN(EXCEL.COS(EXCEL.TAN(A1)))", value: { kind: "blank" } }
  ] }] };
  await expect(createOdfWriter("strict")(nested, [], { ...context,
    limits: { ...context.limits, workbookWork: 10000 } })).rejects.toMatchObject({ code: "resource-limit" });
});
