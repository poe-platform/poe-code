import { expect, it } from "vitest";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { readXlsx } from "@poe-code/xlsx-ast";
import { sheetPrintSettings } from "@poe-code/spreadsheet-engine/rendering/print/settings";
import { createOdfWriter, readOdf } from "./odf.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };

// Recorded LibreOffice 27.2.0.0.alpha0 (7528c0d406012e10c6ce34c3f24bf277302ec695):
// XlsxWriter 3.2.5 set_header("&CHeader audit"), set_footer("&CFooter audit")
// exports these literal strings in the ODS master page's header and footer.
for (const profile of ["strict", "extended"] as const) it.each([
  ["&amp;CHeader audit", "&amp;CFooter audit", ["", "Header audit", ""], ["", "Footer audit", ""]],
  ["&amp;LLeft &amp;&amp; &lt;tag&gt;&amp;CCenter&amp;RRight", "&amp;LBottom left&amp;RBottom right",
    ["Left & <tag>", "Center", "Right"], ["Bottom left", "", "Bottom right"]],
  ["", "", ["", "", ""], ["", "", ""]]
])(`${profile} exports XLSX header %s and footer %s in their ODS regions`, async (header, footer, expectedHeader, expectedFooter) => {
  const parts = {
    "_rels/.rels": '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    "[Content_Types].xml": '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    "xl/workbook.xml": '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels": '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Value</t></is></c></row></sheetData><headerFooter><oddHeader>${header}</oddHeader><oddFooter>${footer}</oddFooter></headerFooter></worksheet>`
  };
  const book = await readXlsx(createStoredZipArchive(Object.fromEntries(Object.entries(parts).map(([name, value]) =>
    [name, new TextEncoder().encode(value)]))), context);
  const before = structuredClone(book);
  const bytes = await createOdfWriter(profile)(book, [], context);
  const styles = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("styles.xml")));
  const master = styles.children.find(node => node.localName === "master-styles")!.children[0]!;
  for (const [name, expected] of [["header", expectedHeader], ["footer", expectedFooter]] as const) {
    const element = master.children.find(node => node.localName === name);
    if (expected.some(Boolean)) {
      expect(element, name).toBeDefined();
      for (const [index, region] of ["left", "center", "right"].entries()) {
        const node = element!.children.find(node => node.localName === "region-" + region);
        expect(Boolean(node), `${name} ${region}`).toBe(Boolean(expected[index]));
      }
    } else expect(element?.children ?? []).toEqual([]);
  }
  const reopened = await readOdf(bytes, context);
  const print = sheetPrintSettings(reopened.sheets[0]!, context);
  expect(Object.values(print.header)).toEqual(expectedHeader);
  expect(Object.values(print.footer)).toEqual(expectedFooter);
  expect(book).toEqual(before);
});
