import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";
import origins from "./fixtures/odt-heading-line-origin/origins.json" with {type: "json"};

async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    return PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
  } finally {await fs.destroy();}
}

// Recorded LibreOfficeDev 24.8.8.0.0 WASM results, converter 2.7.2, source
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1; origins measured with PyMuPDF.
for (const reference of origins) it(`matches recorded Writer line origins for ${reference.input}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-heading-line-origin/${reference.input}`, import.meta.url)));
  const pdf = await convert(input), page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(pdf.pageCount, 1);
  const baselines = [...new Set(glyphs.map(glyph => glyph.baselineY))];
  assert.equal(baselines.length, reference.lines.length);
  for (const [index, baseline] of baselines.entries()) {
    const line = reference.lines[index]!;
    assert.equal(glyphs.filter(glyph => glyph.baselineY === baseline).map(glyph => glyph.unicode).join(""), line.text);
    assert.ok(Math.abs(page.height - baseline - line.top) <= 0.1, `${line.text}: expected ${line.top}, got ${page.height - baseline}`);
  }
});

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="office" xmlns:text="text" xmlns:style="style" xmlns:fo="fo"';
function document(body: string, margins: string) {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>
<style:style style:name="Body" style:family="paragraph"><style:text-properties fo:font-size="12pt" fo:font-family="Arial" fo:font-weight="normal"/><style:paragraph-properties fo:margin-top="6pt" fo:margin-bottom="8pt"/></style:style>
<style:style style:name="Large" style:family="text"><style:text-properties fo:font-size="18pt" fo:font-weight="bold"/></style:style>
<style:style style:name="Small" style:family="text"><style:text-properties fo:font-size="9pt" fo:font-style="italic"/></style:style>
<style:style style:name="DefaultHeading" style:family="paragraph"><style:text-properties fo:font-size="18pt" fo:font-weight="bold"/></style:style>
</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:automatic-styles><style:page-layout style:name="Page"><style:page-layout-properties ${margins}/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Page"/></office:master-styles></office:document-styles>`)
  });
}

for (const [margins, left, top] of [
  ['', 54, 84.6],
  ['fo:margin="54pt"', 54, 76.9],
  ['fo:margin-left="90pt" fo:margin-top="108pt"', 90, 130.9]
] as const)
it(`places mixed-size heading lines like matching paragraphs with margins ${margins}`, async () => {
  const content = 'A<text:span text:style-name="Large">B</text:span><text:span text:style-name="Small">C</text:span><text:line-break/>D';
  const heading = await convert(document(`<text:h text:style-name="Body">${content}</text:h><text:p text:style-name="Body">E</text:p>`, margins));
  const paragraph = await convert(document(`<text:p text:style-name="Body">${content}</text:p><text:p text:style-name="Body">E</text:p>`, margins));
  const glyphs = heading.getPage(0).evaluateDisplayList().glyphs;
  const control = paragraph.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "ABCDE");
  assert.deepEqual(glyphs.map(g => [g.fontSize, g.baselineY]), control.map(g => [g.fontSize, g.baselineY]));
  assert.deepEqual(glyphs.map(g => g.fontSize), [12, 18, 9, 12, 12]);
  assert.equal(glyphs[0]!.matrix[4], left + 0.1);
  assert.ok(Math.abs(heading.getPage(0).height - glyphs[0]!.baselineY - top) < 0.1);
  assert.ok(Math.abs(glyphs[0]!.baselineY - glyphs[3]!.baselineY - 15.05) < 0.1);
  assert.ok(Math.abs(glyphs[3]!.baselineY - glyphs[4]!.baselineY - (13.8 + 8 + 6)) < 0.1);
});

it("positions unnamed headings using their retained 18pt font metrics", async () => {
  const heading = await convert(document('<text:h>A</text:h>', 'fo:margin="54pt"'));
  const paragraph = await convert(document('<text:p text:style-name="DefaultHeading">A</text:p>', 'fo:margin="54pt"'));
  const page = heading.getPage(0), glyph = page.evaluateDisplayList().glyphs[0]!;
  assert.equal(glyph.fontSize, 18);
  assert.equal(glyph.fontName, "Helvetica-Bold");
  assert.ok(Math.abs(page.height - glyph.baselineY - 70.9) < 0.1);
  assert.equal(glyph.baselineY, paragraph.getPage(0).evaluateDisplayList().glyphs[0]!.baselineY);
});
