import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
function document(width: number, padding: number, size: number, bold: boolean, paragraphs: readonly (readonly [string, string])[], presentation = false, italic = false) {
  const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"';
  const table = `<table:table table:style-name="Table"><table:table-column table:style-name="Column"/><table:table-row table:style-name="Row"><table:table-cell table:style-name="Cell">${paragraphs.map(([alignment, text]) => `<text:p text:style-name="${alignment}">${text}</text:p>`).join("")}</table:table-cell></table:table-row></table:table>`;
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>
      <style:style style:name="Table" style:family="table"><style:table-properties style:width="${width}pt" table:align="left"/></style:style>
      <style:style style:name="Column" style:family="table-column"><style:table-column-properties style:column-width="${width}pt"/></style:style>
      <style:style style:name="Row" style:family="table-row"><style:table-row-properties style:min-row-height="0.4in"/></style:style>
      <style:style style:name="Cell" style:family="table-cell"><style:table-cell-properties fo:padding="${padding}pt" fo:border="none"/></style:style>
      ${["left", "center", "right"].map(alignment => `<style:style style:name="${alignment}" style:family="paragraph"><style:paragraph-properties fo:text-align="${alignment}"/><style:text-properties fo:font-family="Courier New" fo:font-size="${size}pt" fo:font-weight="${bold ? "bold" : "normal"}" fo:font-style="${italic ? "italic" : "normal"}"/></style:style>`).join("")}
      </office:automatic-styles><office:body>${presentation ? `<office:presentation><draw:page><draw:frame svg:x="54pt" svg:y="54pt" svg:width="${width}pt" svg:height="100pt">${table}</draw:frame></draw:page></office:presentation>` : `<office:text>${table}</office:text>`}</office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:automatic-styles><style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="8.5in" fo:page-height="11in" fo:margin="0.75in"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Page"/></office:master-styles></office:document-styles>`)
  });
}
async function convert(input: Uint8Array, extension = "odt") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, `/input.${extension}`, input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", `/input.${extension}`]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, `/input.${extension}`), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [`input.${extension}`, "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}
function close(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 0.001, `${actual} versus ${expected}`);
}

// Recorded @matbee/libreoffice-converter 2.7.2, LibreOfficeDev 24.8.8.0.0
// WASM, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0, support revision
// 45363cd37d67fe0649e423ea047246bf2a7331fa. Each row records left/center/right
// origins for both upright Courier faces; no live reference is run by tests.
for (const bold of [false, true]) for (const [width, padding, size, y, origins] of [
  [144, 0, 12, 64, [54.1, 82.9, 111.75]],
  [144, 0, 12.5, 64.4, [54.1, 81.1, 108.15]],
  [143.95, 3, 12, 67, [57.1, 82.9, 108.7]],
  [144, 3, 12, 67, [57.1, 82.9, 108.75]],
  [144.05, 3, 12, 67, [57.1, 82.95, 108.8]]
] as const) for (const [index, alignment] of ["left", "center", "right"].entries())
it(`matches recorded upright table alignment: ${bold ? "bold" : "regular"} ${alignment}, ${size}pt, ${width}pt cell, ${padding}pt padding`, async () => {
  const page = await convert(document(width, padding, size, bold, [[alignment, "AV jolt Test"]]));
  assert.equal(page.glyphs.map(g => g.unicode).join(""), "AV jolt Test");
  assert.equal(page.paths.length, 0);
  for (const [at, glyph] of page.glyphs.entries()) {
    assert.equal(glyph.fontName, bold ? "LiberationMono-Bold" : "LiberationMono");
    assert.equal(glyph.fontSize, size);
    assert.deepEqual(glyph.matrix.slice(0, 4), [1, 0, 0, 1]);
    close(glyph.matrix[4], origins[index]! + at * size * 0.6);
    close(glyph.baselineY, page.height - y);
  }
});

it("rounds fractional cell and measured widths only for alignment, preserving glyph advances", async () => {
  // 137.92pt available, 88.56pt measured: 2758 and 1771 twips, respectively.
  for (const [alignment, x] of [["left", 57.15], ["center", 81.85], ["right", 106.55]] as const) {
    const page = await convert(document(144.02, 3.05, 12.3, false, [[alignment, "AV jolt Test"]]));
    for (const [index, glyph] of page.glyphs.entries()) close(glyph.matrix[4], x + index * 7.38);
  }
});

it("recomputes wrapped and explicit line offsets and scopes subsequent paragraph alignments", async () => {
  const page = await convert(document(57.65, 0, 12, false, [
    ["right", "AV jolt Test"], ["center", "AV<text:line-break/>Test"], ["left", "AV"]
  ]));
  assert.equal(page.glyphs.map(g => g.unicode).join(""), "AV jolt TestAVTestAV");
  const baselines = [...new Set(page.glyphs.map(glyph => glyph.baselineY))];
  const lines = baselines.map(y => page.glyphs.filter(glyph => glyph.baselineY === y));
  assert.deepEqual(lines.map(glyphs => glyphs.map(g => g.unicode).join("")), ["AV jolt ", "Test", "AV", "Test", "AV"]);
  for (const [index, glyphs] of lines.entries()) close(glyphs[0]!.matrix[4], [61.4, 83, 75.75, 68.55, 54.1][index]!);
});

it("keeps presentation table fallback alignment in points", async () => {
  for (const [alignment, offset] of [["left", 0], ["center", 25.775], ["right", 51.55]] as const) {
    const page = await convert(document(143.95, 3, 12, false, [[alignment, "AV jolt Test"]], true), "odp");
    close(page.glyphs[0]!.matrix[4], 57 + offset);
  }
});

// Same recorded WASM export as the upright controls above. The italic allowance
// changes the line origin only; all twelve glyph advances and baselines match.
for (const bold of [false, true]) for (const [size, y, origins] of [
  [12, 64, [54.1, 82.35, 110.65]],
  [12.5, 64.4, [54.1, 80.55, 107]]
] as const) for (const [index, alignment] of ["left", "center", "right"].entries())
it(`matches recorded italic table alignment: ${bold ? "bolditalic" : "italic"} ${alignment}, ${size}pt`, async () => {
  const page = await convert(document(144, 0, size, bold, [[alignment, "AV jolt Test"]], false, true));
  assert.equal(page.glyphs.map(g => g.unicode).join(""), "AV jolt Test");
  assert.equal(page.paths.length, 0);
  for (const [at, glyph] of page.glyphs.entries()) {
    assert.equal(glyph.fontName, bold ? "LiberationMono-BoldItalic" : "LiberationMono-Italic");
    assert.equal(glyph.fontSize, size);
    assert.deepEqual(glyph.matrix.slice(0, 4), [1, 0, 0, 1]);
    close(glyph.matrix[4], origins[index]! + at * size * 0.6);
    close(glyph.baselineY, page.height - y);
  }
});

it("keeps italic presentation table alignment in points without Writer allowance", async () => {
  for (const [alignment, offset] of [["left", 0], ["center", 25.775], ["right", 51.55]] as const) {
    const page = await convert(document(143.95, 3, 12, false, [[alignment, "AV jolt Test"]], true, true), "odp");
    close(page.glyphs[0]!.matrix[4], 57 + offset);
  }
});
