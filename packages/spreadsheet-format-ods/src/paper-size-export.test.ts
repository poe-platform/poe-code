import { expect, it } from "vitest";
import { createZipCodec } from "@poe-code/office-package";
import { createStoredZipArchive } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast/xlsx";
import { createOdfWriter, readOdf } from "./odf.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
const limits = { maxArchiveBytes: 1000000, maxEntryBytes: 1000000, maxTotalBytes: 1000000,
  maxMembers: 100, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 1000000, chunkSize: 4096 };

async function part(bytes: Uint8Array, name: string) {
  const zip = createZipCodec(), archive = await zip.readZipArchive(bytes, limits, context.signal);
  const chunks: Uint8Array[] = [];
  for await (const chunk of zip.decodeZipEntry(archive.entries.find(entry => entry.name === name)!, limits, context.signal)) chunks.push(chunk);
  return parseXml(Buffer.concat(chunks).toString());
}
function find(node: ReturnType<typeof parseXml>, name: string): ReturnType<typeof parseXml> | undefined {
  if (node.localName === name) return node;
  for (const child of node.children) { const result = find(child, name); if (result) return result; }
}

// Minimized XlsxWriter 3.2.5 input. Recorded LibreOffice 27.2.0.0.alpha0
// (7528c0d406012e10c6ce34c3f24bf277302ec695): A4 landscape is
// 11.6929in x 8.2681in, orientation landscape; reopens as XLSX paperSize=9.
it.each(["strict", "extended"] as const)("preserves explicit A4 paper in %s ODS", async profile => {
  for (const orientation of ["landscape", "portrait"]) for (const explicit of [true, false]) {
    const input = createStoredZipArchive(Object.fromEntries(Object.entries({
      "_rels/.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="book" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
      "[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>`,
      "xl/workbook.xml": `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
      "xl/worksheets/sheet1.xml": `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Value</t></is></c></row></sheetData><pageSetup ${explicit ? 'paperSize="9"' : ""} orientation="${orientation}"/></worksheet>`
    }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
    const book = await readXlsx(input, context);
    const bytes = await createOdfWriter(profile)(book, [], context);
    const page = find(await part(bytes, "styles.xml"), "page-layout-properties")!;
    const attributes = Object.fromEntries(page.attributes.map(a => [a.name, a.value]));
    expect(attributes["style:print-orientation"]).toBe(orientation);
    if (!explicit) {
      expect(attributes["fo:page-width"]).toBeUndefined();
      expect(attributes["fo:page-height"]).toBeUndefined();
      continue;
    }
    const expected = orientation === "landscape" ? [11.6929, 8.2681] : [8.2681, 11.6929];
    for (const [index, side] of ["width", "height"].entries()) {
      expect(attributes["fo:page-" + side]?.endsWith("pt")).toBe(true);
      expect(Number.parseFloat(attributes["fo:page-" + side]!) / 72).toBeCloseTo(expected[index]!, 3);
    }
    const reopened = await readOdf(bytes, context);
    const xlsx = await createXlsxWriter("2006")(reopened, [], context);
    const setup = find(await part(xlsx, "xl/worksheets/sheet1.xml"), "pageSetup")!;
    expect(Object.fromEntries(setup.attributes.map(a => [a.localName, a.value])))
      .toMatchObject({ paperSize: "9", orientation });
  }
});
