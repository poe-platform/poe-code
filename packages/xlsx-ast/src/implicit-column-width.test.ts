import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import { metadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { createXlsxWriter, readXlsx } from "./xlsx.js";

const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };
const original = readFileSync(new URL("../../safe-bash-command-soffice/src/fixtures/font-charset.xlsx", import.meta.url));
const decoder = new TextDecoder(), encoder = new TextEncoder();

for (const edition of ["2006", "2008"] as const) for (const family of ["Liberation Sans", "Times New Roman"]) {
  for (const explicit of [false, true]) it(`preserves implicit widths and explicit column overrides (${edition}, ${family}, ${explicit})`, async () => {
    const entries = readZipArchiveEntries(original);
    entries.set("xl/styles.xml", encoder.encode(`<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><name val="${family}"/><sz val="11"/><charset val="204"/></font><font><name val="${family}"/><sz val="11"/><b/></font></fonts><cellStyleXfs count="1"><xf fontId="0"/></cellStyleXfs><cellXfs count="2"><xf fontId="0" xfId="0"/><xf fontId="1" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" builtinId="0" xfId="0"/></cellStyles></styleSheet>`));
    entries.set("xl/worksheets/sheet1.xml", encoder.encode(`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${explicit ? '<cols><col min="2" max="2" width="20" customWidth="1"/><col min="4" max="4" style="1"/></cols>' : ""}<sheetData><row r="1">${["A", "B", "C", "D", "E", "F"].map(col => `<c r="${col}1" t="inlineStr"><is><t>Šampūnas</t></is></c>`).join("")}</row></sheetData></worksheet>`));
    let bytes = createStoredZipArchive(Object.fromEntries(entries));
    for (let pass = 0; pass < 2; pass++) {
      bytes = await createXlsxWriter(edition)(await readXlsx(bytes, context), [], context);
      const output = readZipArchiveEntries(bytes);
      const sheet = parseXml(decoder.decode(output.get("xl/worksheets/sheet1.xml")!));
      expect(sheet.children.find(n => n.localName === "sheetFormatPr")?.attributes.some(a => a.localName === "defaultColWidth")).toBeFalsy();
      const columns = sheet.children.find(n => n.localName === "cols")?.children ?? [];
      const widths = columns.filter(n => n.attributes.some(a => a.localName === "width"));
      expect(widths.map(n => Object.fromEntries(n.attributes.map(a => [a.localName, a.value])))).toEqual(explicit ? [expect.objectContaining({ min: "2", max: "2", width: "20" })] : []);
      if (explicit) {
        const styled = columns.find(n => n.attributes.some(a => a.localName === "min" && a.value === "4"));
        expect(styled?.attributes.some(a => a.localName === "width")).toBe(false);
        const reread = await readXlsx(bytes, context);
        expect(metadataNode(reread.sheets[0]!.cells[3]!.style?.gnumeric)?.children.find(n => n.name === "Font")?.attributes.Bold).toBe("1");
      }
      const styles = decoder.decode(output.get("xl/styles.xml")!);
      expect(styles).toContain(family);
      expect(styles).toContain('charset val="204"');
      expect((await readXlsx(bytes, context)).sheets[0]!.cells).toHaveLength(6);
    }
  });
}

it("preserves the original implicit-width fixture", async () => {
  const bytes = await createXlsxWriter("2006")(await readXlsx(original, context), [], context);
  const sheet = parseXml(decoder.decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")!));
  expect(sheet.children.find(n => n.localName === "cols")?.children ?? []).toEqual([]);
});
