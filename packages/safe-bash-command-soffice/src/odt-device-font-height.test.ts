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
// Standard-family positions stay unchanged. Arial integer advances are covered
// by the recorded ODT Arial paint cases; fractional heights are checked below.
const positions: Record<string, number[][]> = {
  "Helvetica": [
    [54.1, 59.60275, 64.18975, 68.31475, 70.60825, 76.56475, 81.15175, 83.44525, 85.73875, 92.611],
    [54.1, 59.66945, 64.31205, 68.48705, 70.80835, 76.83705, 81.47965, 83.80095, 86.12225, 93.0778],
    [54.1, 62.27075, 69.08175, 75.20675, 78.61225, 87.45675, 94.26775, 97.67325, 101.07875, 111.283]
  ],
  "Times New Roman": [
    [54.1, 60.0565, 64.1815, 67.8445, 69.907, 75.8635, 79.5265, 82.27375, 84.33625, 91.6705],
    [54.1, 60.1287, 64.3037, 68.0111, 70.0986, 76.1273, 79.8347, 82.61525, 84.70275, 92.1259],
    [54.1, 62.9445, 69.0695, 74.5085, 77.571, 86.4155, 91.8545, 95.93375, 98.99625, 109.8865]
  ],
  "Courier New": [
    [54.1, 59.05, 64, 68.95, 73.9, 78.85, 83.8, 88.75, 93.7, 98.65],
    [54.1, 59.11, 64.12, 69.13, 74.14, 79.15, 84.16, 89.17, 94.18, 99.19],
    [54.1, 61.45, 68.8, 76.15, 83.5, 90.85, 98.2, 105.55, 112.9, 120.25]
  ]
};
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
    for (const [index, expected] of (positions[family] ?? []).entries()) for (const [glyph, x] of expected.entries())
      assert.ok(Math.abs(lines[index]![glyph]!.matrix[4] - x) < 0.00001, `paragraph ${index}, glyph ${glyph} retains its position`);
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
