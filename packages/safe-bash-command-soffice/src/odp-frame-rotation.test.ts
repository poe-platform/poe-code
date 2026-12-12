import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odp", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odp"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}

function near(actual: number, expected: number, tolerance = 0.001) {
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} should be near ${expected}`);
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM output (LibreOffice 24.8.8.0.0).
// The existing font baseline differs by 0.033pt; rotation must preserve that baseline.
for (const [angle, x, y, dx, dy] of [[0, 223.087, 91.871, 1, 0], [90, 196.129, 79.087, 0, -1]] as const) {
  it(`matches the recorded ${angle}-degree ODP text origin and direction`, async () => {
    const pdf = await convert(new Uint8Array(await readFile(new URL(`./fixtures/odp-rotation/rotate${angle}.odp`, import.meta.url))));
    assert.deepEqual(pdf.extractPages().map(page => [page.width, page.height]), [[720, 540]]);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "MARKER");
    near(glyphs[0]!.matrix[4], x!, 0.04);
    near(540 - glyphs[0]!.matrix[5], y!, 0.04);
    for (const glyph of glyphs) {
      near(glyph.fontSize, 18);
      near(glyph.matrix[0], dx!);
      near(glyph.matrix[1], dy!);
    }
  });
}

for (const alignment of ["top", "middle", "bottom"]) for (const [angle, transform, x, y] of [
  [-Math.PI / 6, `rotate(${-Math.PI / 6}) translate(216pt 72pt)`, 216, 72],
  [Math.PI / 3, `translate(120pt 160pt) rotate(${Math.PI / 3})`, 60 + 80 * Math.sqrt(3), 80 - 60 * Math.sqrt(3)],
  [-Math.PI / 2, `rotate(${-Math.PI / 6}) translate(40pt 20pt) rotate(${-Math.PI / 3}) translate(216pt 72pt)`, 236 - 10 * Math.sqrt(3), 82 + 20 * Math.sqrt(3)]
] as const) it(`rotates wrapped paragraphs aligned ${alignment} with authored order: ${transform}`, async () => {
  const frame = (attributes: string) => `<draw:frame draw:style-name="Aligned" ${attributes} svg:width="80pt" svg:height="180pt"><draw:text-box><text:p><text:a xlink:href="https://example.com/">Alpha beta gamma</text:a></text:p><text:p>Next</text:p></draw:text-box></draw:frame>`;
  const pdf = await convert(createStoredZipArchive({"content.xml": new TextEncoder().encode(
    `<office:document-content xmlns:office="office" xmlns:draw="draw" xmlns:svg="svg" xmlns:text="text" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:style="style"><office:automatic-styles><style:style style:name="Aligned" style:family="graphic"><style:graphic-properties draw:textarea-vertical-align="${alignment}"/></style:style></office:automatic-styles><office:body><office:presentation><draw:page>${frame('svg:x="12pt" svg:y="24pt"')}</draw:page><draw:page>${frame(`svg:x="12pt" svg:y="24pt" draw:transform="${transform}"`)}${frame('svg:x="300pt" svg:y="300pt"')}</draw:page></office:presentation></office:body></office:document-content>`
  )}));
  const height = pdf.extractPages()[0]!.height;
  const control = pdf.getPage(0).evaluateDisplayList().glyphs;
  const display = pdf.getPage(1).evaluateDisplayList();
  const actual = display.glyphs;
  assert.ok(display.annotations.length >= 4, "wrapped links retain their annotations");
  assert.ok(new Set(control.map(glyph => glyph.baselineY)).size >= 3);
  assert.equal(actual.map(glyph => glyph.unicode).join(""), control.map(glyph => glyph.unicode).join("").repeat(2));
  for (const [index, glyph] of control.entries()) {
    const rotated = actual[index]!;
    const px = glyph.matrix[4], py = height - glyph.matrix[5];
    near(rotated.matrix[4], Math.cos(angle) * px + Math.sin(angle) * py + x);
    near(height - rotated.matrix[5], -Math.sin(angle) * px + Math.cos(angle) * py + y);
    near(rotated.matrix[0], Math.cos(angle) * glyph.matrix[0]);
    near(rotated.matrix[1], Math.sin(angle) * glyph.matrix[0]);
    near(rotated.fontSize, glyph.fontSize);
    assert.equal(rotated.fontName, glyph.fontName);
    if (index < control.length - 4) {
      const x = (rotated.bbox[0] + rotated.bbox[2]) / 2, y = (rotated.bbox[1] + rotated.bbox[3]) / 2;
      assert.ok(display.annotations.some(link => link.uri === "https://example.com/" &&
        x >= link.rect[0] && x <= link.rect[2] && y >= link.rect[1] && y <= link.rect[3]), `link follows rotated ${glyph.unicode}`);
    }
    const other = actual[index + control.length]!;
    near(other.matrix[4], px + 288);
    near(height - other.matrix[5], py + 276);
    near(other.matrix[1], 0);
  }
});
