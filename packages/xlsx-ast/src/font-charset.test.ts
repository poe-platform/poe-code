import { expect, it } from "vitest";
import { createZipCodec } from "@poe-code/office-package";
import { parseXml } from "@poe-code/safe-fs/xml";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { createXlsxWriter, readXlsx } from "./xlsx.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {}, environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 4, operations: 100000 } };
const limits = { maxArchiveBytes: 1000000, maxEntryBytes: 1000000, maxTotalBytes: 1000000, maxMembers: 100, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 1000000, chunkSize: 4096 };
const zip = createZipCodec();

for (const edition of ["2006", "2008"] as const) it(`preserves distinct explicit and absent font charsets (${edition})`, async () => {
  const initial = await createXlsxWriter(edition)({ sheets: [{ id: "s", name: "Data", cells: [] }] }, [], context);
  const archive = await zip.readZipArchive(initial, limits, context.signal);
  const parts: Record<string, string> = {
    "xl/styles.xml": '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="3">' +
      ["204", "0", undefined].map(charset => '<font><name val="Liberation Sans"/><sz val="11"/><b/>' + (charset === undefined ? "" : `<charset val="${charset}"/>`) + '</font>').join("") +
      '</fonts><cellStyleXfs count="1"><xf fontId="0"/></cellStyleXfs><cellXfs count="4"><xf fontId="0" xfId="0"/><xf fontId="1" xfId="0"/><xf fontId="2" xfId="0"/><xf xfId="0"/></cellXfs></styleSheet>',
    "xl/worksheets/sheet1.xml": '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1">' +
      ["A", "B", "C", "D"].map((column, style) => `<c r="${column}1" s="${style}" t="inlineStr"><is><t>Шампунь Šampūnas</t></is></c>`).join("") + '</row></sheetData></worksheet>'
  };
  for (const [name, content] of Object.entries(parts)) {
    const entry = await zip.makeZipEntry(name, new TextEncoder().encode(content), { modified: new Date("2000-01-01Z"), mode: 0o644, directory: false, symlink: false, compression: "store" }, limits, context.signal);
    archive.entries = archive.entries.map(old => old.name === name ? entry : old);
  }
  let bytes = await zip.writeZipArchive(archive, limits, context.signal);
  for (let pass = 0; pass < 2; pass++) {
    const book = await readXlsx(bytes, context);
    expect(book.sheets[0]!.cells.map(cell => cell.value)).toEqual(Array(4).fill({ kind: "string", value: "Шампунь Šampūnas" }));
    bytes = await createXlsxWriter(edition)(book, [], context);
    const output = await zip.readZipArchive(bytes, limits, context.signal);
    const xml = async (name: string) => {
      let text = "";
      for await (const chunk of zip.decodeZipEntry(output.entries.find(entry => entry.name === name)!, limits, context.signal)) text += new TextDecoder().decode(chunk);
      return parseXml(text);
    };
    const styles = await xml("xl/styles.xml"), sheet = await xml("xl/worksheets/sheet1.xml");
    const fonts = styles.children.find(node => node.localName === "fonts")!.children;
    const xfs = styles.children.find(node => node.localName === "cellXfs")!.children;
    const cells = sheet.children.find(node => node.localName === "sheetData")!.children[0]!.children;
    const usedFonts = cells.map(cell => fonts[Number(xfs[Number(cell.attributes.find(a => a.localName === "s")?.value ?? 0)]!.attributes.find(a => a.localName === "fontId")!.value)]!);
    expect(usedFonts.map(font => font.children.find(n => n.localName === "charset")?.attributes[0]?.value)).toEqual(["204", "0", undefined, "204"]);
    for (const font of usedFonts) {
      expect(font.children.find(n => n.localName === "name")!.attributes[0]!.value).toBe("Liberation Sans");
      expect(font.children.find(n => n.localName === "sz")!.attributes[0]!.value).toBe("11");
      expect(font.children.find(n => n.localName === "b")!.attributes[0]!.value).toBe("1");
    }
  }
});
