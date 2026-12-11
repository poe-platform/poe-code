import { expect, it, vi } from "vitest";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { createEngine, defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { createXlsxStreamWriter, createXlsxWriter, readXlsx } from "./xlsx.js";

const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const vba = "http://schemas.microsoft.com/office/2006/relationships/vbaProject";
const pkg = "http://schemas.openxmlformats.org/package/2006/relationships";
const ss = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const encoder = new TextEncoder(), decoder = new TextDecoder();
const context: CapabilityContext = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };

function input(project: string | undefined, macroEnabled = true) {
  const parts: Record<string, Uint8Array> = {
    "[Content_Types].xml": encoder.encode(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="bin" ContentType="application/vnd.ms-office.vbaProject"/><Override PartName="/xl/workbook.xml" ContentType="${macroEnabled ? "application/vnd.ms-excel.sheet.macroEnabled.main+xml" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"}"/></Types>`),
    "_rels/.rels": encoder.encode(`<Relationships xmlns="${pkg}"><Relationship Id="w" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    "xl/workbook.xml": encoder.encode(`<workbook xmlns="${ss}" xmlns:r="${rel}"><sheets>${[1, 2, 3].map(n => `<sheet name="Sheet${n}" sheetId="${n}" r:id="s${n}"/>`).join("")}</sheets></workbook>`),
    "xl/_rels/workbook.xml.rels": encoder.encode(`<Relationships xmlns="${pkg}">${[1, 2, 3].map(n => `<Relationship Id="s${n}" Type="${rel}/worksheet" Target="worksheets/sheet${n}.xml"/>`).join("")}${project ? `<Relationship Id="macro" Type="${vba}" Target="${project}"/>` : ""}</Relationships>`)
  };
  for (const n of [1, 2, 3]) parts[`xl/worksheets/sheet${n}.xml`] = encoder.encode(`<worksheet xmlns="${ss}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Original</t></is></c></row></sheetData></worksheet>`);
  // Detection uses the relationship and part's presence, without parsing or executing VBA.
  if (project) parts[`xl/${project}`] = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]);
  return createStoredZipArchive(parts);
}

it.each(["vbaProject.bin", "macros/custom-project.bin"])("classifies embedded VBA at its relationship target %s", async project => {
  const book = await readXlsx(input(project), context);
  expect(book.unsupportedRecords ?? []).toContainEqual({ source: `xl/${project}`, kind: "VBA project", disposition: "dropped" });
});

for (const edition of ["2006", "2008"] as const) for (const extension of ["xlsm", "xlsx"]) {
  it(`warns when explicit XLSX ${edition} export to .${extension} drops VBA while preserving edits`, async () => {
    const diagnostic = vi.fn(), output: Uint8Array[] = [];
    const engine = createEngine({ codecs: [{ id: "Gnumeric_Excel:xlsx", description: "XLSX", extensions: ["xlsx"],
      read: readXlsx, write: createXlsxWriter(edition), writeStream: createXlsxStreamWriter(edition) }], filesystem: {
      async read() { return [input("vbaProject.bin")]; },
      async write(uri, bytes) { expect(uri).toBe(`/output.${extension}`); output.push(bytes.slice()); }
    } });
    try {
      const operation = { signal: context.signal, diagnostic };
      await engine.convert({
        input: { kind: "stream", filename: "input.xlsm", source: [input("vbaProject.bin")] },
        importType: "Gnumeric_Excel:xlsx", exportType: "Gnumeric_Excel:xlsx",
        updateExpressions: ["A1=Reviewed macro workbook"],
        destination: { kind: "resource", uri: `/output.${extension}` }
      }, operation);
      const bytes = Buffer.concat(output), parts = readZipArchiveEntries(bytes);
      expect(parts.has("xl/vbaProject.bin")).toBe(false);
      expect(decoder.decode(parts.get("xl/_rels/workbook.xml.rels"))).not.toContain(vba);
      expect(decoder.decode(parts.get("[Content_Types].xml"))).not.toContain("macroEnabled");
      expect(decoder.decode(parts.get("[Content_Types].xml"))).toContain("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml");
      expect(diagnostic).toHaveBeenCalledWith(expect.objectContaining({ code: "xlsx-write-loss", severity: "warning",
        message: "XLSX writer does not export workbook record 'VBA project'" }));
      const reopened = await readXlsx(bytes, context);
      expect(reopened.sheets.map(sheet => sheet.name)).toEqual(["Sheet1", "Sheet2", "Sheet3"]);
      expect(reopened.sheets[0]!.cells[0]!.value).toEqual({ kind: "string", value: "Reviewed macro workbook" });
    } finally { await engine.dispose(); }
  });
}

it.each([false, true])("does not warn about VBA without a project (macro-enabled content type: %s)", async macroEnabled => {
  const diagnostic = vi.fn(), scoped = { ...context, diagnostic };
  const book = await readXlsx(input(undefined, macroEnabled), scoped);
  expect(book.unsupportedRecords ?? []).not.toContainEqual(expect.objectContaining({ kind: "VBA project" }));
  await createXlsxWriter("2006")(book, [], scoped);
  expect(diagnostic).not.toHaveBeenCalled();
});
