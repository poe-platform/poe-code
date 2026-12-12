import { expect, it } from "vitest";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { readOdf } from "@poe-code/spreadsheet-format-ods/odf";
import { createXlsxWriter, readXlsx } from "./xlsx.js";

const context: CapabilityContext = { signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }, own() {} };

it.each(["2006", "2008"] as const)("preserves Calc STYLE formulas and caches when converting ODS to XLSX %s", async edition => {
  const content = `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2">
    <office:body><office:spreadsheet><table:table table:name="Data"><table:table-row>
      <table:table-cell table:formula="of:=&quot;ABC abc (see formula)&quot;&amp;T(ORG.OPENOFFICE.STYLE([.B1]))" office:value-type="string" office:string-value="ABC abc (see formula)"/>
      <table:table-cell table:formula="of:=ROW(INDEX([.C1:.C2];1;1))" office:value-type="float" office:value="1"/>
      <table:table-cell office:value-type="float" office:value="35"/>
    </table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`;
  const ods = createStoredZipArchive({ "content.xml": new TextEncoder().encode(content) });
  const book = await readOdf(ods, context);
  const bytes = await createXlsxWriter(edition)(book, [], context);
  const xml = new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml"));
  expect(xml).toContain("T(_xlfn.ORG.OPENOFFICE.STYLE(B1))");
  expect(xml).toContain("ROW(_xlfngnumeric.INDEX(C1:C2,1,1))");
  const reopened = await readXlsx(bytes, context);
  expect(reopened.sheets[0]!.cells.map(cell => cell.value)).toEqual(book.sheets[0]!.cells.map(cell => cell.value));
  const roundTrip = await createXlsxWriter(edition)(reopened, [], context);
  expect(new TextDecoder().decode(readZipArchiveEntries(roundTrip).get("xl/worksheets/sheet1.xml")))
    .toContain("T(_xlfn.ORG.OPENOFFICE.STYLE(B1))");
});
