import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { createEngine, defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/evaluator";
import { setCellText } from "@poe-code/spreadsheet-engine/workbook/updates/index";
import { readXlsx } from "@poe-code/xlsx-ast";
import { odsFormat } from "./index.js";
import { createOdfWriter, readOdf } from "./odf.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
const content = (bytes: Uint8Array) => new TextDecoder().decode(readZipArchiveEntries(bytes).get("content.xml"));
const values = (book: Workbook) => book.sheets[0]!.cells.map(cell => cell.value);
function withoutCaches(book: Workbook): Workbook {
  return { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell => {
    if (!cell.formula) return cell;
    const { cachedResult: ignored, ...rest } = cell;
    return { ...rest, value: { kind: "blank" as const } };
  }) })) };
}

it.each(["1900", "1904"] as const)("converts live XLSX DATE with the %s calendar and stale or absent caches", async dateSystem => {
  const entries = readZipArchiveEntries(await readFile(new URL("./fixtures/date/live.xlsx", import.meta.url)));
  const workbook = new TextDecoder().decode(entries.get("xl/workbook.xml"));
  entries.set("xl/workbook.xml", new TextEncoder().encode(workbook.replace('date1904="0"', `date1904="${dateSystem === "1904" ? 1 : 0}"`)));
  const engine = createEngine({ formats: [odsFormat],
    codecs: [{ id: "xlsx", description: "XLSX", extensions: ["xlsx"], read: readXlsx }] });
  try {
    for (const cached of [true, false]) {
      if (!cached) entries.set("xl/worksheets/sheet1.xml", new TextEncoder().encode(
        new TextDecoder().decode(entries.get("xl/worksheets/sheet1.xml")).replaceAll("<ns0:v>999</ns0:v>", "")));
      const input = createStoredZipArchive(Object.fromEntries(entries));
      const imported = await readXlsx(input, context);
      expect(imported.sheets[0]!.cells[1]!.formula).toBe("=N(EXCEL.DATE(A1,2,29))");
      expect(imported.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
        .toEqual(Array.from({ length: 2 }, () => cached ? { kind: "number", value: 999 } : { kind: "blank" }));
      for (const exportType of ["Gnumeric_OpenCalc:odf", "Gnumeric_OpenCalc:openoffice"]) {
        const chunks: Uint8Array[] = [];
        const result = await engine.convert({ input: { kind: "stream", filename: "dates.xlsx", source: [input] },
          destination: { kind: "stream", sink: { async write(bytes) { chunks.push(bytes.slice()); } } },
          recalc: true, importType: "xlsx", exportType }, { signal: context.signal });
        expect(result.exitCode).toBe(0);
        expect(result.diagnostics).toEqual([]);
        const bytes = Buffer.concat(chunks), xml = content(bytes);
        expect(xml).toContain('table:formula="of:=N(DATE([.A1];2;29))"');
        expect(xml).toContain('table:formula="of:=[.B1]+1"');
        expect(xml).not.toContain("ORG.GNUMERIC.EXCEL.DATE");
        expect(xml).toContain(`table:date-value="${dateSystem === "1904" ? "1904-1-1" : "1899-12-30"}"`);
        const reopened = await readOdf(bytes, context);
        expect(reopened.dateSystem).toBe(dateSystem);
        const offset = dateSystem === "1904" ? 1462 : 0;
        expect(values(reopened)).toEqual([2024, 45351 - offset, 45352 - offset].map(value => ({ kind: "number", value })));
        // Gnumeric 1.12.61 native XLSX -> ODS -> recalculated CSV:
        // 2024,45351,45352; editing A1 to 2023 gives 2023,44986,44987.
        // The 1904 calendar subtracts 1462 from both serials.
        for (const [year, serial] of [[2024, 45351], [2023, 44986]] as const) {
          const edited = setCellText(withoutCaches(reopened), { sheet: reopened.sheets[0]!.id,
            startRow: 0, endRow: 0, startColumn: 0, endColumn: 0 }, String(year), context);
          expect(values(recalculateWorkbook(edited, context, true)))
            .toEqual([year, serial - offset, serial + 1 - offset].map(value => ({ kind: "number", value })));
        }
      }
    }
  } finally { await engine.dispose(); }
});

it("preserves DATE argument coercion, rollover, arity and errors", async () => {
  const controls: [string, number | string][] = [
    ['"2024",2,29', 45351], ["2024.9,2.9,29.9", 45351], ["2023,2,29", 44986],
    ["2024,3,0", 45351], ["2024,0,1", 45261], ["24,2,29", 8826],
    ["TRUE(),1,1", 367], ["A1,1,1", 1], ["2024,,1", 45261],
    ['"bad",2,29', "#VALUE!"], ["NA(),2,29", "#N/A"], ["2024,1/0,1", "#DIV/0!"],
    ['"bad",NA(),29', "#VALUE!"], ["-1,1,1", "#NUM!"], ["10000,1,1", "#NUM!"],
    ["2024,2", "#N/A"], ["2024,2,29,1", "#N/A"]
  ];
  const book: Workbook = { sheets: [{ id: "s", name: "Dates", cells: controls.map(([args], row) =>
    ({ row, column: 1, formula: `=EXCEL.DATE(${args})`, value: { kind: "blank" } })) }] };
  const expected = controls.map(([, value]) => typeof value === "number" ? { kind: "number", value } : { kind: "error", value });
  expect(values(recalculateWorkbook(book, context, true))).toEqual(expected);
  const bytes = await createOdfWriter("strict")(book, [], context);
  expect(content(bytes)).not.toContain("ORG.GNUMERIC.EXCEL.DATE");
  expect(values(recalculateWorkbook(withoutCaches(await readOdf(bytes, context)), context, true))).toEqual(expected);
});

it("keeps native DATE, unrelated Excel names and string literals intact", async () => {
  const book: Workbook = { sheets: [{ id: "s", name: "Dates", cells: [
    { row: 0, column: 0, formula: '=DATE(2024,2,29)', value: { kind: "blank" } },
    { row: 1, column: 0, formula: '=EXCEL.DATE_CUSTOM("EXCEL.DATE")', value: { kind: "blank" } }
  ] }] };
  const xml = content(await createOdfWriter("strict")(book, [], context));
  expect(xml).toContain('table:formula="of:=DATE(2024;2;29)"');
  expect(xml).toContain('table:formula="of:=ORG.GNUMERIC.EXCEL.DATE_CUSTOM(&quot;EXCEL.DATE&quot;)"');
});
