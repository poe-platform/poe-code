import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createZipCodec, type ZipLimits } from "@poe-code/office-package";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { createXlsxWriter, readXlsx } from "./xlsx.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 10, operations: 100000, workbookWork: 10000000 } };
const limits: ZipLimits = { maxArchiveBytes: 1000000, maxEntryBytes: 1000000, maxTotalBytes: 1000000,
  maxMembers: 100, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 1000000, chunkSize: 4096 };
function descendants(node: XmlElement, name: string): XmlElement[] {
  return [...(node.localName === name ? [node] : []), ...node.children.flatMap(child => descendants(child, name))];
}
for (const edition of ["2006", "2008"] as const) it(`reads HTML breaks and retains the legacy button on repeated ${edition} saves`, async () => {
  let bytes: Uint8Array = await readFile(new URL("./fixtures/vml-textbox-breaks.xlsx", import.meta.url));
  for (let pass = 0; pass < 2; pass++) {
    const book = await readXlsx(bytes, context);
    expect(book.sheets).toHaveLength(3);
    bytes = await createXlsxWriter(edition)(book, [], context);
    const zip = createZipCodec(), archive = await zip.readZipArchive(bytes, limits, context.signal);
    const parts = new Map<string, XmlElement>();
    for (const entry of archive.entries) {
      const chunks = []; for await (const chunk of zip.decodeZipEntry(entry, limits, context.signal)) chunks.push(chunk);
      parts.set(entry.name, parseXml(Buffer.concat(chunks).toString()));
    }
    const sheet = parts.get("xl/worksheets/sheet1.xml")!;
    const legacy = descendants(sheet, "legacyDrawing");
    expect(legacy).toHaveLength(1);
    const id = legacy[0]!.attributes.find(a => a.localName === "id")!.value;
    const relationship = parts.get("xl/worksheets/_rels/sheet1.xml.rels")!.children.find(n => n.attributes.some(a => a.name === "Id" && a.value === id))!;
    const target = relationship.attributes.find(a => a.name === "Target")!.value;
    const drawing = parts.get(new URL(target, "https://package/xl/worksheets/sheet1.xml").pathname.slice(1))!;
    expect(descendants(drawing, "ClientData")[0]!.attributes.find(a => a.name === "ObjectType")!.value).toBe("Button");
    expect(descendants(drawing, "Anchor")[0]!.text.split(",").map(value => Number(value))).toEqual([2, 14, 3, 6, 4, 3, 8, 0]);
    expect(descendants(drawing, "PrintObject")[0]!.text).toBe("False");
    expect(descendants(drawing, "FmlaMacro")[0]!.text).toBe("[0]!Button1_Click");
    const caption = descendants(drawing, "b")[0]!;
    expect(caption.text.trim().split(/\s+/)).toEqual(["Multi", "Line", "Text"]);
    expect(caption.children.map(node => node.localName)).toEqual(["br", "br"]);
  }
});
