import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";
import recorded from "./fixtures/odt-terminal-space/wasm.json" with { type: "json" };

const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const inputFor = (text: string, alignment: string, margin: number) => createStoredZipArchive({
  "content.xml": new TextEncoder().encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="Body" style:family="paragraph" style:master-page-name="Standard"><style:paragraph-properties fo:text-align="${alignment}" fo:margin-right="${margin}pt"/><style:text-properties fo:font-family="Arial" fo:font-size="12pt"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Body">${text}</text:p></office:text></office:body></office:document-content>`),
  "styles.xml": new TextEncoder().encode(`<office:document-styles ${namespaces}><office:automatic-styles><style:page-layout style:name="Layout"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin="54pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Layout"/></office:master-styles></office:document-styles>`)
});

// Recorded Matbee 2.7.2 / LibreOfficeDev 24.8.8.0.0 WASM glyphs. The
// nonzero margins are arithmetic controls: whole twips move all glyphs alike.
// "A " occupies 11.337890625pt in the physical font and 11.34pt in
// standard metrics: both round to 227 twips. No one-twip shift is warranted.
const controls = [
  {alignment: "center", trailing: true, text: "A ", font: "LiberationSans", size: 12, y: 65.25, x: [300.45, 308.442]},
  {alignment: "right", trailing: true, text: "A ", font: "LiberationSans", size: 12, y: 65.25, x: [546.8, 554.792]}
];
for (const expected of [...recorded, ...controls]) for (const margin of [-0.1, 0, 0.1])
it(`keeps the terminal ordinary space in ${expected.alignment} layout (${expected.trailing}, margin ${margin})`, async () => {
  const input = inputFor(expected.text, expected.alignment, margin), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), {glyphs, paths, images} = page.evaluateDisplayList();
    assert.equal(page.width, 612); assert.equal(page.height, 792);
    assert.equal(paths.length, 0); assert.equal(images.length, 0);
    assert.equal(glyphs.map(g => g.unicode).join(""), expected.text);
    const shift = expected.alignment === "left" ? 0 : -margin / (expected.alignment === "center" ? 2 : 1);
    for (const [index, glyph] of glyphs.entries()) {
      assert.equal(glyph.fontName, expected.font); assert.equal(glyph.fontSize, expected.size);
      assert.ok(Math.abs(glyph.baselineY - (792 - expected.y)) < 0.001);
      assert.ok(Math.abs(glyph.matrix[4] - expected.x[index]! - shift) < 0.001,
        `glyph ${index}: ${glyph.matrix[4]} != ${expected.x[index]! + shift}`);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
