import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createZipCodec } from "@poe-code/office-package";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/evaluator";
import { readXlsx } from "@poe-code/xlsx-ast";
import { createOdfWriter, readOdf } from "./odf.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
const limits = { maxArchiveBytes: 100000, maxEntryBytes: 100000, maxTotalBytes: 100000,
  maxMembers: 10, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 100000, chunkSize: 4096 };

async function contentXml(bytes: Uint8Array) {
  const zip = createZipCodec(), archive = await zip.readZipArchive(bytes, limits, context.signal);
  let xml = "";
  for await (const chunk of zip.decodeZipEntry(archive.entries.find(entry => entry.name === "content.xml")!, limits, context.signal))
    xml += new TextDecoder().decode(chunk);
  return xml;
}

function withoutCaches(book: Workbook): Workbook {
  return { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell => {
    if (!cell.formula) return cell;
    const { cachedResult: ignored, ...rest } = cell;
    return { ...rest, formulaDirty: true, value: { kind: "blank" as const } };
  }) })) };
}

it.each(["strict", "extended"] as const)("exports numeric SUMPRODUCT arrays as portable %s OpenFormula", async profile => {
  const book = await readXlsx(await readFile(new URL("./fixtures/sumproduct/minimal.xlsx", import.meta.url)), context);
  expect(book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.formula)).toEqual([
    "=sumproduct(A1:B2,D1:E2)", "=sumproduct((A1:B2>0)*D1:E2)", "=sumproduct(A1:B2)",
    "=sumproduct(TRANSPOSE(A1:B2),D1:E2)", "=SUM(A1:B2)"
  ]);
  const before = structuredClone(book), bytes = await createOdfWriter(profile)(book, [], context), xml = await contentXml(bytes);
  expect(xml).not.toContain("ORG.GNUMERIC.SUMPRODUCT");
  expect(xml).toContain('table:formula="of:=SUMPRODUCT(IF(ISLOGICAL([.A1:.B2]);0;[.A1:.B2]);IF(ISLOGICAL([.D1:.E2]);0;[.D1:.E2]))"');
  expect(book).toEqual(before);
  let reopened = await readOdf(bytes, context);
  const formulas = reopened.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.formula);
  for (let pass = 0; pass < 2; pass++) {
    const calculated = recalculateWorkbook(withoutCaches(reopened), context, true);
    expect(calculated.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
      .toEqual([4, 6, 6, 69, 6].map(value => ({ kind: "number", value })));
    expect(calculated.sheets[0]!.cells.filter(cell => !cell.formula).map(cell => cell.value))
      .toEqual(book.sheets[0]!.cells.filter(cell => !cell.formula).map(cell => cell.value));
    const next = await createOdfWriter(profile)(calculated, [], context);
    expect(await contentXml(next)).not.toContain("ORG.GNUMERIC.SUMPRODUCT");
    reopened = await readOdf(next, context);
    expect(reopened.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.formula)).toEqual(formulas);
  }
});

it("preserves source coercion, errors and live inputs while retaining ODF Boolean coercion", async () => {
  const controls = [
    ["SUMPRODUCT(A1:A6,B1:B6)", 6],
    ["SUMPRODUCT(A2,B2)", 0], ["SUMPRODUCT(A3,B3)", 0],
    ["SUMPRODUCT(A4,B4)", 0], ["SUMPRODUCT(A5,B5)", 0],
    ["SUMPRODUCT(A7,B7)", "#N/A"], ["SUMPRODUCT(A2,A7)", "#N/A"], ["SUMPRODUCT(A7:A7,B7:B7)", "#N/A"],
    ["SUMPRODUCT(A2:A2,B2:B2)", 0], ["SUMPRODUCT(A5:A5,B5:B5)", 0],
    ["SUMPRODUCT(A1:A2>0)", 0], ["SUMPRODUCT((A1:A2>0)*1)", 2],
    ["SUMPRODUCT(TRUE,2)", 0], ["SUMPRODUCT({TRUE,3},{2,2})", 6],
    ["SUMPRODUCT(A1:A2,B1:B3)", "#VALUE!"],
    ["SUMPRODUCT(A1:A2/0)", "#DIV/0!"], ["SUM(SUMPRODUCT(A2,B2),3)", 3],
    ["ODF.SUMPRODUCT(A2,B2)", 2], ["ODF.SUMPRODUCT(A1:A6,B1:B6)", 8],
    ["SUMPRODUCT(SUMPRODUCT(A2,B2),2)", 0]
  ] as const;
  const book: Workbook = { sheets: [{ id: "s", name: "Data", cells: [
    ...[3, true, "3", "text", null, false, "#N/A"].flatMap((value, row) => [
      { row, column: 0, value: value === null ? { kind: "blank" as const } :
        value === "#N/A" ? { kind: "error" as const, value } : typeof value === "string" ? { kind: "string" as const, value } :
          typeof value === "boolean" ? { kind: "boolean" as const, value } : { kind: "number" as const, value } },
      { row, column: 1, value: { kind: "number" as const, value: 2 } }
    ]),
    ...controls.map(([formula], row) => ({ row, column: 3, formula: "=" + formula, value: { kind: "blank" as const } }))
  ] }] };
  const expected = controls.map(([, value]) => ({ kind: typeof value === "number" ? "number" : "error", value }));
  expect(recalculateWorkbook(book, context, true).sheets[0]!.cells.filter(cell => cell.column === 3).map(cell => cell.value)).toEqual(expected);
  const bytes = await createOdfWriter("strict")(book, [], context), xml = await contentXml(bytes);
  expect(xml).not.toContain("ORG.GNUMERIC.SUMPRODUCT");
  expect(xml).toContain('table:formula="of:=SUMPRODUCT([.A2];[.B2])"');
  const reopened = withoutCaches(await readOdf(bytes, context));
  expect(recalculateWorkbook(reopened, context, true).sheets[0]!.cells.filter(cell => cell.column === 3).map(cell => cell.value)).toEqual(expected);
  const changed: Workbook = { ...reopened, sheets: reopened.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
    cell.row === 1 && cell.column === 0 ? { ...cell, value: { kind: "number" as const, value: 5 } } : cell) })) };
  expect(recalculateWorkbook(changed, context, true).sheets[0]!.cells.find(cell => cell.row === 1 && cell.column === 3)?.value)
    .toEqual({ kind: "number", value: 10 });
});

// XLSX imports IF as EXCEL.IF, including Boolean guards from a prior ODS export.
it.each(["A1:B2", "(A1:B2>0)*D1:E2", "TRANSPOSE(A1:B2)"])("keeps a roundtripped Boolean guard portable for %s", async argument => {
  const book = await readXlsx(await readFile(new URL("./fixtures/sumproduct/minimal.xlsx", import.meta.url)), context);
  const formula = `=ODF.SUMPRODUCT(EXCEL.IF(ISLOGICAL(${argument}),0,${argument}))`;
  const guarded: Workbook = { ...book, sheets: book.sheets.map(sheet => ({ ...sheet,
    cells: [...sheet.cells.filter(cell => !cell.formula), { row: 0, column: 9, formula, value: { kind: "blank" as const } }]
  })) };
  const bytes = await createOdfWriter("strict")(guarded, [], context);
  expect(await contentXml(bytes)).not.toContain("ORG.GNUMERIC.EXCEL.IF");
  expect(recalculateWorkbook(withoutCaches(await readOdf(bytes, context)), context, true).sheets[0]!.cells.find(cell => cell.formula)?.value)
    .toEqual(recalculateWorkbook(guarded, context, true).sheets[0]!.cells.find(cell => cell.formula)?.value);
});

it("retains Excel conditionals when a similar Boolean guard has different array operands", async () => {
  const book: Workbook = { sheets: [{ id: "s", name: "Data", cells: [
    { row: 0, column: 0, formula: '=ODF.SUMPRODUCT(EXCEL.IF(ISLOGICAL({TRUE;1}),0,{1,2}))', value: { kind: "blank" } }
  ] }] };
  const bytes = await createOdfWriter("strict")(book, [], context);
  expect(await contentXml(bytes)).toContain("ORG.GNUMERIC.EXCEL.IF");
  expect(recalculateWorkbook(withoutCaches(await readOdf(bytes, context)), context, true).sheets[0]!.cells[0]!.value)
    .toEqual({ kind: "number", value: 3 });
});
