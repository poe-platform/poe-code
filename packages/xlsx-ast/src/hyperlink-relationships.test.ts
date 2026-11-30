import { expect, it } from "vitest";
import { createZipCodec } from "@poe-code/office-package";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { metadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { createXlsxWriter, readXlsx } from "./xlsx.js";

const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const strict = "http://purl.oclc.org/ooxml/officeDocument/relationships";
const pkg = "http://schemas.openxmlformats.org/package/2006/relationships";
const ss = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 2, operations: 100000 } };
async function workbook(target: string, type = rel + "/hyperlink", external = false) {
  const zip = createZipCodec();
  const limits = { maxArchiveBytes: 1000000, maxEntryBytes: 1000000, maxTotalBytes: 1000000,
    maxMembers: 100, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 1000000, chunkSize: 4096 };
  const parts = {
    "_rels/.rels": `<Relationships xmlns="${pkg}"><Relationship Id="w" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<workbook xmlns="${ss}" xmlns:r="${rel}"><sheets><sheet name="Data" sheetId="1" r:id="s"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${pkg}"><Relationship Id="s" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ss}" xmlns:r="${rel}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Link</t></is></c></row></sheetData><hyperlinks><hyperlink ref="A1" r:id="h" tooltip="Go"/></hyperlinks></worksheet>`,
    "xl/worksheets/_rels/sheet1.xml.rels": `<Relationships xmlns="${pkg}"><Relationship Id="h" Type="${type}" Target="${target}"${external ? ' TargetMode="External"' : ""}/></Relationships>`
  };
  const entries = [];
  for (const [name, text] of Object.entries(parts)) entries.push(await zip.makeZipEntry(name, new TextEncoder().encode(text),
    { modified: new Date("2000-01-01Z"), mode: 0o644, directory: false, symlink: false, compression: "store" }, limits, context.signal));
  return zip.writeZipArchive({ entries, comment: new Uint8Array() }, limits, context.signal);
}

for (const namespace of [rel, strict]) for (const target of ["#Sheet2!A1", "#'Other Sheet'!$A$1", "#'O''Brien'!B2"]) {
  it(`round-trips internal hyperlink ${target} (${namespace})`, async () => {
    let book = await readXlsx(await workbook(target, namespace + "/hyperlink"), context);
    for (const edition of ["2006", "2008"] as const) {
      expect(metadataNode(book.sheets[0]!.cells[0]!.style?.gnumeric)).toMatchObject({ children: expect.arrayContaining([
        expect.objectContaining({ name: "HyperLink", attributes: { type: "GnmHLinkCurWB", target: target.slice(1), tip: "Go" } })
      ]) });
      book = await readXlsx(await createXlsxWriter(edition)(book, [], context), context);
    }
    expect(JSON.stringify(book.sheets[0]!.cells[0]!.style)).toContain(target.slice(1));
  });
}
for (const target of ["https://example.invalid/a?b=1#section", "file:///private/document.xlsx#Sheet1!A1"]) {
  it(`preserves passive external hyperlink ${target}`, async () => {
    const book = await readXlsx(await workbook(target, rel + "/hyperlink", true), context);
    const reopened = await readXlsx(await createXlsxWriter("2008")(book, [], context), context);
    expect(JSON.stringify(reopened.sheets[0]!.cells[0]!.style)).toContain(target);
  });
}
for (const target of ["#Sheet2!A1", "../charts/chart.xml#part", "../charts/chart.xml?query", "../../../escape.xml", "%2e%2e/%2e%2e/%2e%2e/escape.xml", "%ZZ", "file:///private/file", "..%5cescape.xml"]) {
  it(`still rejects invalid package-part target ${target}`, async () => {
    await expect(readXlsx(await workbook(target, rel + "/drawing"), context)).rejects.toThrow("Invalid XLSX");
  });
}
