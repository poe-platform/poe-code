import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { createEngine } from "@poe-code/spreadsheet-engine";
import { readXlsx, probeXlsx, createXlsxWriter } from "@poe-code/xlsx-ast";
import { odsFormat } from "@poe-code/spreadsheet-format-ods";

// Recorded with Gnumeric 1.12.61: global Rate=2, Input Data!Rate=7,
// Report!A1 = 'Input Data'!Rate + 'Input Data'!$A$1. The native ODS
// spells it of:='Input Data'.Rate+[$'Input Data'.$A$1]. A1=2 gives 9;
// editing the input to 11 gives 18, including after ODS/XLSX round trips.
it.each(["qualified-local.ods", "qualified-local-stale.xlsx"])("keeps scoped names live through conversion of %s", async filename => {
  const original = await readFile(new URL(`./fixtures/qualified-names/${filename}`, import.meta.url));
  const engine = createEngine({ formats: [odsFormat],
    codecs: [{ id: "xlsx", description: "XLSX", extensions: ["xlsx"], probeContent: probeXlsx,
      read: readXlsx, write: createXlsxWriter("2008") }] });
  const operation = { signal: new AbortController().signal };
  const input = (bytes: Uint8Array, name: string) => ({ kind: "stream" as const, filename: name, source: [bytes] });
  try {
    const imported = await engine.readWorkbook(input(original, filename), {}, operation);
    expect(imported.sheets.find(sheet => sheet.name === "Report")!.cells[0]!.formula).toBeDefined();
    expect(imported.names!.filter(name => name.name === "Rate")).toHaveLength(2);
    for (const exportType of ["xlsx", "Gnumeric_OpenCalc:openoffice", "Gnumeric_OpenCalc:odf"]) {
      const chunks: Uint8Array[] = [];
      const converted = await engine.convert({ input: input(original, filename), recalc: true, exportType,
        destination: { kind: "stream", sink: { async write(bytes) { chunks.push(bytes.slice()); } } } }, operation);
      expect(converted.exitCode).toBe(0);
      expect(converted.diagnostics.filter(diagnostic => diagnostic.code === "odf-import-warning")).toEqual([]);
      const output = Buffer.concat(chunks), outputName = exportType === "xlsx" ? "output.xlsx" : "output.ods";
      if (exportType !== "xlsx") {
        const xml = new TextDecoder().decode(readZipArchiveEntries(output).get("content.xml"));
        expect(xml).toContain('table:formula="of:=\'Input Data\'.Rate+[$\'Input Data\'.$A$1]"');
      }
      const reopened = await engine.readWorkbook(input(output, outputName), {}, operation);
      const report = reopened.sheets.find(sheet => sheet.name === "Report")!.cells[0]!;
      expect(report.formula).toBeDefined();
      expect(report.value).toEqual({ kind: "number", value: 9 });
      const edited: Uint8Array[] = [];
      const result = await engine.convert({ input: input(output, outputName), recalc: true, exportType: "xlsx",
        updates: [{ sheet: reopened.sheets.find(sheet => sheet.name === "Input Data")!.id,
          row: 0, column: 0, value: { kind: "number", value: 11 } }],
        destination: { kind: "stream", sink: { async write(bytes) { edited.push(bytes.slice()); } } } }, operation);
      expect(result.exitCode).toBe(0);
      expect(result.diagnostics.filter(diagnostic => diagnostic.code === "odf-import-warning")).toEqual([]);
      const changed = await engine.readWorkbook(input(Buffer.concat(edited), "changed.xlsx"), {}, operation);
      const changedReport = changed.sheets.find(sheet => sheet.name === "Report")!.cells[0]!;
      expect(changedReport.formula).toBeDefined();
      expect(changedReport.value).toEqual({ kind: "number", value: 18 });
    }
  } finally { await engine.dispose(); }
});
