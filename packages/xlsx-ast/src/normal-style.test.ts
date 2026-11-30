import { expect, it } from "vitest";
import { createZipCodec } from "@poe-code/office-package";
import { parseXml } from "@poe-code/safe-fs/xml";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { createXlsxWriter, readXlsx } from "./xlsx.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {}, environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 4, operations: 100000 } };
const limits = { maxArchiveBytes: 1000000, maxEntryBytes: 1000000, maxTotalBytes: 1000000, maxMembers: 100, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 1000000, chunkSize: 4096 };
const zip = createZipCodec();
async function styles(bytes: Uint8Array) {
  const archive = await zip.readZipArchive(bytes, limits, context.signal);
  const entry = archive.entries.find(entry => entry.name === "xl/styles.xml")!;
  let xml = ""; for await (const chunk of zip.decodeZipEntry(entry, limits, context.signal)) xml += new TextDecoder().decode(chunk);
  return parseXml(xml);
}
for (const edition of ["2006", "2008"] as const) it(`preserves the named Normal font independently of cell style zero (${edition})`, async () => {
  const initial = await createXlsxWriter(edition)({ sheets: [{ id: "s", name: "Data", cells: [{ row: 0, column: 0, value: { kind: "number", value: 42 } }] }] }, [], context);
  const archive = await zip.readZipArchive(initial, limits, context.signal);
  const source = '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><name val="Courier New"/><sz val="8"/></font><font><name val="Arial"/><sz val="10"/></font></fonts><cellStyleXfs count="2"><xf fontId="0"/><xf fontId="1" numFmtId="2"/></cellStyleXfs><cellXfs count="1"><xf fontId="0" numFmtId="1" xfId="1"/></cellXfs><cellStyles count="2"><cellStyle name="Other" xfId="0"/><cellStyle name="Normal" builtinId="0" xfId="1"/></cellStyles></styleSheet>';
  const entry = await zip.makeZipEntry("xl/styles.xml", new TextEncoder().encode(source), { modified: new Date("2000-01-01Z"), mode: 0o644, directory: false, symlink: false, compression: "store" }, limits, context.signal);
  let bytes = await zip.writeZipArchive({ ...archive, entries: archive.entries.map(old => old.name === entry.name ? entry : old) }, limits, context.signal);
  for (let pass = 0; pass < 2; pass++) {
    const imported = await readXlsx(bytes, context);
    bytes = await createXlsxWriter(edition)({ ...imported, view: { ...imported.view, defaultStyle: { name: "Style", attributes: {}, children: [{ name: "Font", attributes: { Unit: "14" }, children: [], text: "Times New Roman" }], text: "" } } }, [], context);
    const root = await styles(bytes);
    const normal = root.children.find(n => n.localName === "cellStyleXfs")!.children[0]!;
    const fontId = Number(normal.attributes.find(a => a.localName === "fontId")!.value);
    const font = root.children.find(n => n.localName === "fonts")!.children[fontId]!;
    expect(font.children.find(n => n.localName === "name")!.attributes[0]!.value).toBe("Arial");
    expect(font.children.find(n => n.localName === "sz")!.attributes[0]!.value).toBe("10");
    expect(normal.attributes.find(a => a.localName === "numFmtId")!.value).toBe("2");
    const book = await readXlsx(bytes, context);
    expect(book.sheets[0]!.cells[0]!.format).toBe("0");
    expect(JSON.stringify(book.sheets[0]!.cells[0]!.style)).toContain("Courier New");
  }
});
it("uses deterministic Sans 10 Normal for newly authored workbooks", async () => {
  const bytes = await createXlsxWriter("2006")({ sheets: [{ id: "s", name: "Data", cells: [] }] }, [], context);
  const root = await styles(bytes);
  const font = root.children.find(n => n.localName === "fonts")!.children[0]!;
  expect(font.children.find(n => n.localName === "name")!.attributes[0]!.value).toBe("Sans");
  expect(font.children.find(n => n.localName === "sz")!.attributes[0]!.value).toBe("10");
});

for (const edition of ["2006", "2008"] as const) for (const name of ["Arial", "Times New Roman"]) it(`uses the imported default font (${edition}, ${name})`, async () => {
  const defaultStyle = { name: "Style", attributes: {}, children: [{ name: "Font", attributes: { Unit: "12" }, children: [], text: name }], text: "" };
  const bytes = await createXlsxWriter(edition)({ view: { defaultStyle }, sheets: [{ id: "s", name: "Data", cells: [] }] }, [], context);
  const root = await styles(bytes);
  const font = root.children.find(n => n.localName === "fonts")!.children[0]!;
  expect(font.children.find(n => n.localName === "name")!.attributes[0]!.value).toBe(name);
  expect(font.children.find(n => n.localName === "sz")!.attributes[0]!.value).toBe("12");
});
