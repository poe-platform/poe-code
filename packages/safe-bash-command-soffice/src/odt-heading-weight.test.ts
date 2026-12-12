import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, measureStandard14TextWidth } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="office" xmlns:text="text" xmlns:style="style" xmlns:fo="fo"';
async function convert(body: string, styles: string) {
  const input = createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles>${styles}</office:styles></office:document-styles>`)
  });
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
  } finally {await fs.destroy();}
}

for (const [family, font, size] of [["Arial", "Helvetica", 9], ["Arial", "Helvetica", 12], ["Arial", "Helvetica", 18], ["Times New Roman", "Times-Roman", 12]] as const)
it(`uses authored regular ${family} ${size}pt for heading paint and wrapping`, async () => {
  const styles = `<style:style style:name="Normal" style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="${size}pt" fo:font-weight="normal" fo:color="#000000"/></style:style>`;
  const body = "mm ".repeat(50) + "end";
  const heading = await convert(`<text:h text:style-name="Normal" text:outline-level="2">${body}</text:h>`, styles);
  const paragraph = await convert(`<text:p text:style-name="Normal">${body}</text:p>`, styles);
  assert.ok(heading.every(g => g.fontName === font && g.fontSize === size));
  assert.ok(heading.every(g => g.color.r === 0 && g.color.g === 0 && g.color.b === 0));
  assert.equal(heading.map(g => g.unicode).join("").replaceAll(" ", ""), body.replaceAll(" ", ""));
  const lines = (glyphs: typeof heading) => [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y).map(g => g.unicode).join(""));
  assert.deepEqual(lines(heading), lines(paragraph));
  assert.ok(Math.abs(heading[3]!.matrix[4] - heading[0]!.matrix[4] - measureStandard14TextWidth("mm ", font, size)) < 0.002);
  assert.deepEqual(heading.map(g => g.matrix[4]), paragraph.map(g => g.matrix[4]));
});

it("preserves inherited bold, explicit normal overrides and unnamed heading defaults", async () => {
  const styles = '<style:style style:name="Bold" style:family="paragraph"><style:text-properties fo:font-weight="bold"/></style:style>' +
    '<style:style style:name="Child" style:family="paragraph" style:parent-style-name="Bold"/>' +
    '<style:style style:name="Reset" style:family="paragraph" style:parent-style-name="Bold"><style:text-properties fo:font-weight="normal"/></style:style>' +
    '<style:style style:name="Normal" style:family="text"><style:text-properties fo:font-weight="normal"/></style:style>' +
    '<style:style style:name="Sized" style:family="paragraph"><style:text-properties fo:font-size="12pt"/></style:style>';
  const glyphs = await convert('<text:h text:style-name="Bold">A<text:span text:style-name="Normal">B</text:span>C</text:h><text:h text:style-name="Child">D</text:h><text:h text:style-name="Reset">E</text:h><text:h>F<text:span text:style-name="Normal">G</text:span>H</text:h><text:h text:style-name="Sized">I</text:h>', styles);
  assert.equal(glyphs.map(g => g.unicode).join(""), "ABCDEFGHI");
  assert.deepEqual(glyphs.map(g => g.fontName), [true, false, true, true, false, true, false, true, false].map(bold => bold ? "Helvetica-Bold" : "Helvetica"));
});

it("uses regular metrics and paint when a heading requires bidi shaping", async () => {
  const styles = '<style:style style:name="Normal" style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="12pt" fo:font-weight="normal"/></style:style>';
  const body = '\u200e' + "mm ".repeat(50) + "end";
  const heading = await convert(`<text:h text:style-name="Normal">${body}</text:h>`, styles);
  const paragraph = await convert(`<text:p text:style-name="Normal">${body}</text:p>`, styles);
  assert.ok(heading.length > 100);
  assert.deepEqual(heading.map(g => [g.unicode, g.fontName, g.fontSize, g.matrix[4], Number((g.baselineY - heading[0]!.baselineY).toFixed(3))]),
    paragraph.map(g => [g.unicode, g.fontName, g.fontSize, g.matrix[4], Number((g.baselineY - paragraph[0]!.baselineY).toFixed(3))]));
});
