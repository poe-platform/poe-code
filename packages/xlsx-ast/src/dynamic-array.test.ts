import { expect, it } from "vitest";
import { createZipCodec, type ZipLimits } from "@poe-code/office-package";
import { parseXml } from "@poe-code/safe-fs/xml";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { createXlsxWriter, readXlsx } from "./xlsx.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 2, operations: 100000 } };
const limits: ZipLimits = { maxArchiveBytes: 1000000, maxEntryBytes: 1000000, maxTotalBytes: 1000000,
  maxMembers: 100, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 1000000, chunkSize: 4096 };
const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const dynamic = "http://schemas.microsoft.com/office/spreadsheetml/2017/dynamicarray";
const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const pkg = "http://schemas.openxmlformats.org/package/2006/relationships";
const metadata = `<metadata xmlns="${ns}" xmlns:xda="${dynamic}"><metadataTypes count="1"><metadataType name="XLDAPR" minSupportedVersion="120000" cellMeta="1"/></metadataTypes><futureMetadata name="XLDAPR" count="1"><bk><extLst><ext uri="{bdbb8cdc-fa1e-496e-a857-3c3f30c029c3}"><xda:dynamicArrayProperties fDynamic="1" fCollapsed="0"/></ext></extLst></bk></futureMetadata><cellMetadata count="1"><bk><rc t="1" v="0"/></bk></cellMetadata></metadata>`;
async function fixture(enabled: boolean, metadataXml = metadata, cm = "1") {
  const zip = createZipCodec();
  const parts = {
    "_rels/.rels": `<Relationships xmlns="${pkg}"><Relationship Id="w" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets><sheet name="Payees" sheetId="1" r:id="s"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${pkg}"><Relationship Id="s" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/>${enabled ? `<Relationship Id="m" Type="${rel}/sheetMetadata" Target="custom-metadata.xml"/>` : ""}</Relationships>`,
    "xl/custom-metadata.xml": metadataXml,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ns}"><sheetData><row r="2"><c r="A2"><v>101</v></c><c r="C2" ${enabled && cm ? `cm="${cm}"` : ""}><f t="array" ref="C2:C3">_xlfn.UNIQUE(A2:A4)</f><v>101</v></c><c r="E2"><f>COUNTA(C2:C8)</f><v>2</v></c></row><row r="3"><c r="A3"><v>101</v></c><c r="C3"><v>205</v></c></row><row r="4"><c r="A4"><v>205</v></c></row></sheetData></worksheet>`
  };
  const entries = [];
  for (const [name, text] of Object.entries(parts)) entries.push(await zip.makeZipEntry(name, new TextEncoder().encode(text),
    { modified: new Date(0), mode: 0o644, directory: false, symlink: false, compression: "store" }, limits, context.signal));
  return zip.writeZipArchive({ entries, comment: new Uint8Array() }, limits, context.signal);
}
async function unpack(bytes: Uint8Array) {
  const zip = createZipCodec(), archive = await zip.readZipArchive(bytes, limits, context.signal);
  const parts = new Map<string, string>();
  for (const entry of archive.entries) {
    let text = "";
    for await (const chunk of zip.decodeZipEntry(entry, limits, context.signal)) text += new TextDecoder().decode(chunk);
    parts.set(entry.name, text);
  }
  return parts;
}
it.each(["2006", "2008"] as const)("preserves dynamic spill metadata through repeated %s saves without promoting legacy arrays", async edition => {
  for (const enabled of [true, false]) {
    let bytes = await fixture(enabled);
    for (let pass = 0; pass < 2; pass++) {
      const book = await readXlsx(bytes, context);
      bytes = await createXlsxWriter(edition)(book, [], context);
      const parts = await unpack(bytes);
      const sheet = parts.get("xl/worksheets/sheet1.xml")!;
      expect(sheet.includes('cm="1"')).toBe(enabled);
      expect(sheet).toContain('ref="C2:C3"');
      expect(parts.has("xl/metadata.xml")).toBe(enabled);
      if (enabled) {
        const tree = parseXml(parts.get("xl/metadata.xml")!);
        const future = tree.children.find(node => node.localName === "futureMetadata")!;
        const properties = future.children[0]!.children[0]!.children[0]!.children[0]!;
        expect(properties.namespace).toBe(dynamic);
        expect(properties.attributes.find(attr => attr.name === "fDynamic")?.value).toBe("1");
        expect(parts.get("xl/_rels/workbook.xml.rels")).toContain(`${rel}/sheetMetadata`);
        expect(parts.get("[Content_Types].xml")).toContain('PartName="/xl/metadata.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheetMetadata+xml"');
      }
    }
  }
});
it("does not emit dangling cell metadata references when workbook metadata is removed", async () => {
  const book = await readXlsx(await fixture(true), context);
  const bytes = await createXlsxWriter("2008")({ ...book, unsupportedRecords: [] }, [], context);
  const parts = await unpack(bytes);
  expect(parts.get("xl/worksheets/sheet1.xml")).not.toContain('cm="1"');
  expect(parts.has("xl/metadata.xml")).toBe(false);
});

it("resolves dynamic metadata through the cell reference, type and future block", async () => {
  for (const [source, cm, expected] of [
    [metadata, "1", true], [metadata, "2", false], [metadata, "", false], [metadata, "01", true],
    [metadata.replace('fDynamic="1"', 'fDynamic="0"'), "1", false],
    [metadata.replace('fDynamic="1"', 'fDynamic="true"'), "1", true],
    [metadata.replace('rc t="1"', 'rc t="2"'), "1", false],
    [metadata.replace('v="0"', 'v="1"'), "1", false],
    [metadata.replace(dynamic, "urn:unrelated"), "1", false],
    [metadata.replace('name="XLDAPR" min', 'name="OTHER" min'), "1", false],
  ] as const) {
    const book = await readXlsx(await fixture(true, source, cm), context);
    expect(book.sheets[0]!.formulaGroups![0]).toMatchObject(expected ? { dynamic: true } : { kind: "array" });
    if (!expected) expect(book.sheets[0]!.formulaGroups![0]).not.toHaveProperty("dynamic");
    if (expected) expect(book.sheets[0]!.cells.find(cell => cell.row === 2 && cell.column === 2)?.formulaGroup)
      .toBe(book.sheets[0]!.formulaGroups![0]!.id);
  }
});
