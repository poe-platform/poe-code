import type { Sheet } from "@poe-code/spreadsheet-ast";
import { expect, it } from "vitest";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { readOdf } from "@poe-code/spreadsheet-format-ods/odf";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/evaluator";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createXlsxWriter } from "./xlsx.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
const cases = [
  ["A8", "A36:.B47", "'_LUT'!A29:B40"],
  ["A8", "A3:.C31", "'_LUT'!#REF!"],
  ["A1", "A36:.B47", "'_LUT'!A36:B47"],
  ["A1", "A3:.C31", "'_LUT'!A3:C31"],
  ["A8", "$A$36:.$B$47", "'_LUT'!$A$36:$B$47"],
  ["C8", "$D36:.F$47", "'_LUT'!$D29:D$47"],
  ["C8", "D$36:.$F47", "'_LUT'!B$36:$F40"],
  ["C8", "A36:.B47", "'_LUT'!#REF!"],
] as const;

for (const edition of ["2006", "2008"] as const)
it.each(cases)(`exports ODS names at A1 in XLSX ${edition}: base %s, range %s`, async (base, range, expected) => {
  const input = createStoredZipArchive({ "content.xml": new TextEncoder().encode(
    `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><office:body><office:spreadsheet>
      <table:table table:name="_LUT"/>
      <table:named-expressions><table:named-range table:name="Lookup" table:base-cell-address="$_LUT.${base}" table:cell-range-address="$_LUT.${range}"/></table:named-expressions>
    </office:spreadsheet></office:body></office:document-content>`) });
  const book = await readOdf(input, context);
  const before = structuredClone(book);
  const output = await createXlsxWriter(edition)(book, [], context);
  const xml = parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("xl/workbook.xml")!));
  const name = xml.children.find(node => node.localName === "definedNames")!.children.find(node => node.attributes.find(attribute => attribute.name === "name")?.value === "Lookup")!;
  expect(name.text).toBe(expected);
  expect(book).toEqual(before);
  if (range === "A36:.B47" && base !== "C8" || range === "$A$36:.$B$47") {
    const sheets: Sheet[] = [{ ...book.sheets[0]!, cells: [{ row: 6, column: 2, value: { kind: "blank" }, formula: "=ROW(INDEX(Lookup,1,1))" }] }];
    const value = { kind: "number", value: base === "A1" ? 42 : range.startsWith("$") ? 36 : 35 };
    expect(recalculateWorkbook({ ...book, sheets }, context, true).sheets[0]!.cells[0]!.value).toEqual(value);
    // Use only the standard XLSX definition: neither cached results nor our ODF annotation.
    expect(recalculateWorkbook({ sheets, names: [{ name: "Lookup", expression: "=" + name.text }] }, context, true)
      .sheets[0]!.cells[0]!.value).toEqual(value);
  }
});
