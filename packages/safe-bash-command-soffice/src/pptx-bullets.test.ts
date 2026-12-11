import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const paragraph = (text: string, properties = "") => `<a:p>${properties}<a:r><a:t>${text}</a:t></a:r></a:p>`;
function deck(paragraphs: string, positioned: boolean, wrap = true, style = "") {
  return createStoredZipArchive({
    "ppt/slides/slide1.xml": encode('<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp>'
      + (positioned ? '<p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="4572000" cy="5486400"/></a:xfrm></p:spPr>' : "")
      + `<p:txBody><a:bodyPr wrap="${wrap ? "square" : "none"}"/><a:lstStyle>${style}</a:lstStyle>${paragraphs}</p:txBody>`
      + '</p:sp></p:spTree></p:cSld></p:sld>')
  });
}
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.pptx"]),
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
    const glyphs = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
    const lines: string[] = [];
    let previousY: number | undefined;
    for (const glyph of glyphs) {
      if (glyph.matrix[5] !== previousY) { lines.push(""); previousY = glyph.matrix[5]; }
      lines[lines.length - 1] += glyph.unicode;
    }
    return lines;
  } finally { await fs.destroy(); }
}

for (const positioned of [false, true]) {
  it(`keeps multiple plain paragraphs and wrapped lines unmarked (positioned=${positioned})`, async () => {
    const long = "Second plain paragraph " + "continuation ".repeat(12).trim();
    const lines = await convert(deck(paragraph("First plain paragraph") + paragraph(long)
      + paragraph("Explicitly plain", '<a:pPr><a:buNone/></a:pPr>'), positioned));
    assert.ok(lines.length > 3, "the long paragraph must wrap");
    assert.equal(lines.join(" "), `First plain paragraph ${long} Explicitly plain`);
  });

  it(`preserves explicit bullet characters and numbers only on first lines (positioned=${positioned})`, async () => {
    const long = "Bullet paragraph " + "continuation ".repeat(12).trim();
    const lines = await convert(deck(paragraph("Title")
      + paragraph(long, '<a:pPr><a:buChar char="•"/></a:pPr>')
      + paragraph("First numbered", '<a:pPr><a:buAutoNum type="arabicPeriod" startAt="3"/></a:pPr>')
      + paragraph("Second numbered", '<a:pPr><a:buAutoNum type="arabicPeriod"/></a:pPr>')
      + paragraph("Plain again"), positioned));
    assert.ok(lines.length > 5, "the bullet paragraph must wrap");
    assert.equal(lines.join(" "), `Title • ${long} 3. First numbered 4. Second numbered Plain again`);
    assert.equal(lines.filter(line => line.startsWith("•")).length, 1);
  });
}

it("preserves markers in unwrapped text boxes, including their first paragraph", async () => {
  assert.deepEqual(await convert(deck(paragraph("First", '<a:pPr><a:buChar char="&#8226;"/></a:pPr>')
    + paragraph("Second", '<a:pPr><a:buAutoNum type="alphaLcParenR"/></a:pPr>'), true, false)), ["• First", "a) Second"]);
});

it("uses shape list styles and lets explicit buNone override them", async () => {
  assert.deepEqual(await convert(deck(paragraph("Inherited")
    + paragraph("Plain", '<a:pPr><a:buNone/></a:pPr>')
    + paragraph("Nested", '<a:pPr lvl="1"/>'), true, false,
  '<a:lvl1pPr><a:buChar char="•"/></a:lvl1pPr><a:lvl2pPr><a:buChar char="-"/></a:lvl2pPr>')), ["• Inherited", "Plain", "- Nested"]);
});

it("tracks numbering by level and honors explicit starts", async () => {
  assert.deepEqual(await convert(deck(paragraph("Parent", '<a:pPr><a:buAutoNum type="arabicPeriod"/></a:pPr>')
    + paragraph("Child", '<a:pPr lvl="1"><a:buAutoNum type="romanUcParenBoth"/></a:pPr>')
    + paragraph("Parent again", '<a:pPr><a:buAutoNum type="arabicPeriod"/></a:pPr>')
    + paragraph("New child", '<a:pPr lvl="1"><a:buAutoNum type="romanUcParenBoth"/></a:pPr>')
    + paragraph("Restart", '<a:pPr><a:buAutoNum type="arabicPeriod" startAt="7"/></a:pPr>'), true, false)),
  ["1. Parent", "(I) Child", "2. Parent again", "(I) New child", "7. Restart"]);
});
