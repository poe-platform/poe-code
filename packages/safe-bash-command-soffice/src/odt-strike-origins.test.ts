import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand} from "./index.js";

// Recorded @matbee/libreoffice-converter 2.7.2, LibreOfficeDev 24.8.8.0.0
// Emscripten, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Single and double strike create identical glyph origins. Empty automatic
// styles do not create the portions, so plain origins need not be invariant.
// Stroke geometry is independent of this glyph-origin oracle.
const reference = [
  {name: "Times-New-Roman-12-regular", size: 12, font: "LiberationSerif", y: 65.2,
    plain: [54.1, 62.764, 70.756, 78.748], marked: [54.1, 62.75, 70.742, 78.75]},
  {name: "Times-New-Roman-18-regular", size: 18, font: "LiberationSerif", y: 70.8,
    plain: [54.1, 67.096, 79.084, 91.072], marked: [54.1, 67.1, 79.088, 91.1]},
  {name: "Times-New-Roman-18-bolditalic", size: 18, font: "LiberationSerif-BoldItalic", y: 70.8,
    plain: [54.1, 66.088, 78.076, 90.064], marked: [54.1, 66.1, 78.088, 90.1]},
  {name: "Arial-18-regular", size: 18, font: "LiberationSans", y: 70.9,
    plain: [54.1, 66.088, 78.076, 91.072], marked: [54.1, 66.1, 78.088, 91.1]}
];
for (const sample of reference) for (const strike of ["plain", "single", "double"])
it(`matches recorded ODT strike portion origins: ${sample.name} ${strike}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-strike-origins/${sample.name}-${strike}.odt`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf")), page = pdf.getPage(0), display = page.evaluateDisplayList();
    assert.equal(pdf.pageCount, 1);
    assert.deepEqual([page.width, page.height], [612, 792]);
    assert.equal(display.glyphs.map(g => g.unicode).join(""), "ABCD");
    const expected = strike === "plain" ? sample.plain : sample.marked;
    for (const [index, glyph] of display.glyphs.entries()) {
      assert.equal(glyph.fontName, sample.font);
      assert.equal(glyph.fontSize, sample.size);
      assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
      assert.ok(Math.abs(glyph.matrix[4] - expected[index]!) < 0.0001, `${glyph.unicode}: ${glyph.matrix[4]}, expected ${expected[index]}`);
      assert.ok(Math.abs(page.height - glyph.baselineY - sample.y) < 0.0001);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
