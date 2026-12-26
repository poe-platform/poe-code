import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { createEngine, defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/evaluator";
import { createXlsxWriter, probeXlsx, readXlsx } from "@poe-code/xlsx-ast";
import { odsFormat } from "./index.js";
import { createOdfWriter, readOdf } from "./odf.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
const content = (bytes: Uint8Array) => new TextDecoder().decode(readZipArchiveEntries(bytes).get("content.xml"));

// Recorded Gnumeric 1.12.61 results for these synthetic XLSX fixtures and
// name-repaired ODS: SUM of the 2x2 block is 17, then 26 after A1=11.
// Native XLSX-to-ODS export of the cell formula also spells the call OFFSET.
it.each(["offset-cell.xlsx", "offset-stale.xlsx"])("keeps OFFSET live when converting %s to ODS", async filename => {
  const original = await readFile(new URL(`./fixtures/offset/${filename}`, import.meta.url));
  const engine = createEngine({ formats: [odsFormat], codecs: [{ id: "xlsx", description: "XLSX",
    extensions: ["xlsx"], probeContent: probeXlsx, read: readXlsx, write: createXlsxWriter("2008") }] });
  const operation = { signal: context.signal };
  const input = (bytes: Uint8Array, name: string) => ({ kind: "stream" as const, filename: name, source: [bytes] });
  try {
    const imported = await engine.readWorkbook(input(original, filename), {}, operation);
    if (filename === "offset-cell.xlsx") {
      expect(imported.names ?? []).toEqual([]);
      expect(imported.sheets.find(sheet => sheet.name === "Report")!.cells[0]!.formula).toContain("EXCEL.OFFSET(");
    } else expect(imported.names!.find(name => name.name === "Block")!.expression).toContain("EXCEL.OFFSET(");
    for (const exportType of ["Gnumeric_OpenCalc:openoffice", "Gnumeric_OpenCalc:odf"]) {
      const chunks: Uint8Array[] = [];
      const result = await engine.convert({ input: input(original, filename), exportType, recalc: true,
        destination: { kind: "stream", sink: { async write(bytes) { chunks.push(bytes.slice()); } } } }, operation);
      expect(result.exitCode).toBe(0);
      const bytes = Buffer.concat(chunks), xml = content(bytes);
      expect(xml).not.toContain("ORG.GNUMERIC.EXCEL.OFFSET");
      const offset = "OFFSET([$'Input Data'.$A$1];0;0;2;2)";
      expect(xml).toContain(filename === "offset-cell.xlsx"
        ? `table:formula="of:=SUM(${offset})"` : `table:expression="of:=${offset}"`);
      const reopened = await engine.readWorkbook(input(bytes, "output.ods"), {}, operation);
      const report = reopened.sheets.find(sheet => sheet.name === "Report")!.cells[0]!;
      expect(report.formula).toBeDefined();
      expect(report.value).toEqual({ kind: "number", value: 17 });
      expect(report.cachedResult).toEqual({ kind: "number", value: 17 });
      const edited: Uint8Array[] = [];
      const changed = await engine.convert({ input: input(bytes, "output.ods"), exportType,
        updates: [{ sheet: reopened.sheets.find(sheet => sheet.name === "Input Data")!.id,
          row: 0, column: 0, value: { kind: "number", value: 11 } }],
        destination: { kind: "stream", sink: { async write(chunk) { edited.push(chunk.slice()); } } } }, operation);
      expect(changed.exitCode).toBe(0);
      const updated = await engine.readWorkbook(input(Buffer.concat(edited), "updated.ods"), {}, operation);
      const updatedReport = updated.sheets.find(sheet => sheet.name === "Report")!.cells[0]!;
      expect(updatedReport.formula).toBeDefined();
      expect(updatedReport.value).toEqual({ kind: "number", value: 26 });
      expect(updatedReport.cachedResult).toEqual({ kind: "number", value: 26 });
    }
  } finally { await engine.dispose(); }
});

it("only rewrites OFFSET calls whose dimensions cannot become zero", async () => {
  const controls = [
    ["SUM(EXCEL.OFFSET(A1,0,0,2,2))", "SUM(OFFSET([.A1];0;0;2;2))", 17],
    ["SUM(EXCEL.OFFSET(A1:B2,0,0))", "SUM(OFFSET([.A1:.B2];0;0))", 17],
    ["SUM(EXCEL.OFFSET(A1:B2,0,0,,))", "SUM(OFFSET([.A1:.B2];0;0;;))", 17],
    ["SUM(EXCEL.OFFSET(A1,0,0,2.9,2.9))", "SUM(OFFSET([.A1];0;0;2.9;2.9))", 17],
    ["SUM(EXCEL.OFFSET(A1,0,0,(+2),2))", "SUM(OFFSET([.A1];0;0;(+2);2))", 17],
    ["ISREF(EXCEL.OFFSET(A1,0,0,2,2))", "ISREF(OFFSET([.A1];0;0;2;2))", true],
    ["SUM(EXCEL.OFFSET(A1,0,0,2,2):B2)", "SUM(OFFSET([.A1];0;0;2;2):[.B2])", 17],
    ["SUM(EXCEL.OFFSET(A1,0,0,-1,2))", "SUM(OFFSET([.A1];0;0;-1;2))", "#VALUE!"],
    ["SUM(EXCEL.OFFSET(A1,0,0,2,-1))", "SUM(OFFSET([.A1];0;0;2;-1))", "#VALUE!"],
    ["SUM(EXCEL.OFFSET(A1,0,0,0,2))", "SUM(ORG.GNUMERIC.EXCEL.OFFSET([.A1];0;0;0;2))", "#REF!"],
    ["SUM(EXCEL.OFFSET(A1,0,0,2,0))", "SUM(ORG.GNUMERIC.EXCEL.OFFSET([.A1];0;0;2;0))", "#REF!"],
    ["SUM(EXCEL.OFFSET(A1,0,0,-1,0))", "SUM(ORG.GNUMERIC.EXCEL.OFFSET([.A1];0;0;-1;0))", "#VALUE!"],
    ["SUM(EXCEL.OFFSET(A1,0,0,A1,2))", "SUM(ORG.GNUMERIC.EXCEL.OFFSET([.A1];0;0;[.A1];2))", 17],
    ["SUM(OFFSET(A1,0,0,0,2))", "SUM(OFFSET([.A1];0;0;0;2))", "#VALUE!"],
    ['EXCEL.OFFSET_CUSTOM("EXCEL.OFFSET")', 'ORG.GNUMERIC.EXCEL.OFFSET_CUSTOM(&quot;EXCEL.OFFSET&quot;)', "#NAME?"],
    ["EXCEL.OFFSET(A1,0)", "ORG.GNUMERIC.EXCEL.OFFSET([.A1];0)", "#N/A"]
  ] as const;
  const book: Workbook = { sheets: [{ id: "s", name: "Data", cells: [
    ...[[2, 5], [3, 7]].flatMap((values, row) => values.map((value, column) =>
      ({ row, column, value: { kind: "number" as const, value } }))),
    ...controls.map(([formula], row) => ({ row, column: 3, formula: "=" + formula, value: { kind: "blank" as const } }))
  ] }] };
  const before = structuredClone(book), bytes = await createOdfWriter("strict")(book, [], context);
  for (const [, formula] of controls) expect(content(bytes)).toContain(`table:formula="of:=${formula}"`);
  expect(book).toEqual(before);
  const reopened = await readOdf(bytes, context);
  const calculated = recalculateWorkbook(reopened, context, true);
  expect(calculated.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value)).toEqual(
    controls.map(([, , value]) => ({ kind: typeof value === "string" ? "error" : typeof value, value })));
  const edited: Workbook = { ...calculated, sheets: calculated.sheets.map(sheet => ({ ...sheet,
    cells: sheet.cells.map(cell => cell.row === 0 && cell.column === 0
      ? { ...cell, value: { kind: "number", value: 0 } } : cell)
  })) };
  expect(recalculateWorkbook(edited, context, true).sheets[0]!.cells.find(cell => cell.row === 12 && cell.column === 3)!.value)
    .toEqual({ kind: "error", value: "#REF!" });
});
