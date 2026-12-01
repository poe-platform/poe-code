import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { readOdf } from "@poe-code/spreadsheet-format-ods/odf";
import { metadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createXlsxWriter, readXlsx } from "./xlsx.js";

const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };
const original = readFileSync(new URL("../../safe-bash-command-soffice/src/fixtures/merged-autofill.ods", import.meta.url));

for (const [family, size, digitPoints] of [["Calibri", 11, 5.55], ["Times New Roman", 12, 6]] as const) {
  it(`preserves ODS physical widths with Normal ${family} ${size}`, async () => {
    const entries = readZipArchiveEntries(original);
    if (family !== "Calibri") {
      const xml = new TextDecoder().decode(entries.get("styles.xml")!);
      entries.set("styles.xml", new TextEncoder().encode(xml.split("Calibri").join(family).split('fo:font-size="11pt"').join(`fo:font-size="${size}pt"`)));
    }
    const book = await readOdf(createStoredZipArchive(Object.fromEntries(entries)), context);
    const bytes = await createXlsxWriter("2008")(book, [], context);
    const output = readZipArchiveEntries(bytes);
    const styles = parseXml(new TextDecoder().decode(output.get("xl/styles.xml")!));
    const font = styles.children.find(n => n.localName === "fonts")!.children[0]!;
    expect(font.children.find(n => n.localName === "name")!.attributes[0]!.value).toBe(family);
    expect(font.children.find(n => n.localName === "sz")!.attributes[0]!.value).toBe(String(size));
    const sheet = parseXml(new TextDecoder().decode(output.get("xl/worksheets/sheet1.xml")!));
    const cells = sheet.children.find(n => n.localName === "sheetData")!.children.flatMap(row => row.children);
    for (const address of ["B3", "B4", "B5", "B6"]) {
      expect(cells.find(cell => cell.attributes.some(a => a.localName === "r" && a.value === address))!
        .attributes.find(a => a.localName === "s")?.value).toBe("0");
    }
    const columns = sheet.children.find(n => n.localName === "cols")!.children;
    for (const [index, cm] of [[0, 1.12], [1, 1.7]]) {
      const width = Number(columns[index!]!.attributes.find(a => a.localName === "width")!.value);
      // Independent native oracle: Calibri 11 uses 111 twips/digit; Times 12 uses 120.
      expect(width * digitPoints * 2.54 / 72).toBeCloseTo(cm!, 3);
    }
    const reread = await readXlsx(bytes, context);
    expect(reread.sheets[0]!.columns![0]!.sizePoints).toBeCloseTo(1.12 * 72 / 2.54, 3);
  });
}

for (const named of [true, false]) it(`resolves the effective default font and retains cell overrides (${named ? "named" : "family"})`, async () => {
  const namespaces = `xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" office:version="1.2"`;
  const stylesXml = `<office:document-styles ${namespaces}><office:styles>
      <style:default-style style:family="table-cell"><style:text-properties fo:font-family="Times New Roman" fo:font-size="12pt"/></style:default-style>
      ${named ? '<style:style style:name="Default" style:family="table-cell"><style:text-properties fo:font-family="Arial"/></style:style>' : ""}
      <style:style style:name="Override" style:family="table-cell"${named ? ' style:parent-style-name="Default"' : ""}><style:text-properties fo:font-family="Courier New" fo:font-size="14pt"/></style:style>
    </office:styles></office:document-styles>`;
  const xml = `<office:document-content ${namespaces}><office:body><office:spreadsheet><table:table table:name="Data"><table:table-row><table:table-cell table:style-name="Override" office:value-type="string"><text:p>Override</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet></office:body>
  </office:document-content>`;
  const book = await readOdf(createStoredZipArchive({ "mimetype": new TextEncoder().encode("application/vnd.oasis.opendocument.spreadsheet"), "content.xml": new TextEncoder().encode(xml), "styles.xml": new TextEncoder().encode(stylesXml) }), context);
  const bytes = await createXlsxWriter("2008")(book, [], context);
  const output = readZipArchiveEntries(bytes);
  const styles = parseXml(new TextDecoder().decode(output.get("xl/styles.xml")!));
  const fonts = styles.children.find(n => n.localName === "fonts")!.children;
  expect(fonts[0]!.children.find(n => n.localName === "name")!.attributes[0]!.value).toBe(named ? "Arial" : "Times New Roman");
  expect(fonts[0]!.children.find(n => n.localName === "sz")!.attributes[0]!.value).toBe("12");
  const reread = await readXlsx(bytes, context);
  const cellFont = metadataNode(reread.sheets[0]!.cells[0]!.style?.gnumeric)?.children.find(n => n.name === "Font");
  expect(cellFont?.text).toBe("Courier New");
  expect(cellFont?.attributes.Unit).toBe("14");
});
