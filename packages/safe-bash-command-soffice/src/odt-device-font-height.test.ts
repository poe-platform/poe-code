import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, properties: string, parent = "") => `<style:style style:name="${name}" style:family="paragraph"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
// Recorded LibreOffice WASM 2.7.2 paint heights. Authored 8.25 and 8.35pt
// retain narrower advances than 8.3 and 8.4pt despite equal PDF font sizes.
const sizes = [8.25, 8.35, 12.25, 8.2, 8.3, 8.4, 11, 12.5];
const paintSizes = [8.3, 8.4, 12.3, 8.2, 8.3, 8.4, 11, 12.5, 8.3, 8.3];
// Paint-size compensation used to preserve legacy fractional positions here.
// Recorded ordinary ODT glyphs instead use integer PDF font-unit advances;
// exact glyph origins are covered by odt-fractional-glyphs.test.ts.
for (const family of ["Arial", "Helvetica", "Times New Roman", "Courier New"]) it(`rounds ODT glyph paint without rounding layout (${family})`, async () => {
  const base = `fo:font-family="${family}" fo:font-size="11pt" fo:color="#3466A3"`;
  const styles = style("Base", base) + style("Named", 'fo:font-size="8.25pt"', "Base") + style("Percent", 'fo:font-size="75%"', "Base");
  const automatic = sizes.map((size, index) => style(`Size${index}`, `fo:font-size="${size}pt"`, "Base")).join("");
  const body = [...sizes.map((_, index) => `Size${index}`), "Named", "Percent"].map(name => `<text:p text:style-name="${name}">Abc Def MW</text:p>`).join("");
  const input = createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles></office:document-styles>`)
  });
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  let diagnostic = "";
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {},
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "Abc Def MW".repeat(10));
    const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
    assert.equal(lines.length, 10);
    for (const [index, line] of lines.slice(0, 3).entries()) {
      assert.ok(Math.abs(line[0]!.matrix[4] - 54.1) < 0.00001);
      for (let glyph = 1; glyph < line.length; glyph++) {
        const advance = (line[glyph]!.matrix[4] - line[glyph - 1]!.matrix[4]) * 1000 / paintSizes[index]!;
        assert.ok(Math.abs(advance - Math.round(advance)) < 0.00001, `paragraph ${index}, glyph ${glyph} uses integer PDF advances`);
      }
    }
    for (const [index, line] of lines.entries()) for (const glyph of line) {
      assert.equal(glyph.fontSize, paintSizes[index], `paragraph ${index}`);
      assert.deepEqual(glyph.color, {r: 52 / 255, g: 102 / 255, b: 163 / 255});
    }
    for (const index of [8, 9]) for (const [offset, glyph] of lines[index]!.entries())
      assert.ok(Math.abs(glyph.matrix[4] - lines[0]![offset]!.matrix[4]) < 0.00001, "named, percentage and automatic advances agree");
    assert.ok(lines[0]!.at(-1)!.matrix[4] < lines[4]!.at(-1)!.matrix[4]);
    assert.ok(lines[1]!.at(-1)!.matrix[4] < lines[5]!.at(-1)!.matrix[4]);
  } finally {await fs.destroy();}
});
