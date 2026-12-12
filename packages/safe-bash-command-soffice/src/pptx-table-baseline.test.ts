import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createStoredZipArchive, runSofficeFileCli} from "./index.js";

async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/input.pptx', input);
    const result = await runSofficeFileCli(['--headless', '--convert-to', 'pdf', '/input.pptx'], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, '/input.pptx'), input);
    return PdfDocument.load(await readFuseFile(fs, '/input.pdf')).getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

// Recorded LibreOffice WASM 24.8.8 baselines, measured from the slide top.
// Horizontal offsets retain the supplied pre-fix output, including the kerned 11 pair.
for (const [fixture, baseline, offsets] of [['arial12', 82.913, [0, 8.664, 15.336, 18, 20.664, 24, 29.781375, 30.672]], ['arial18', 88.328, [0, 12.996, 23.004, 27, 30.996, 36, 44.6720625, 46.008]], ['arial24', 93.713, [0, 17.328, 30.672, 36, 41.328, 48, 59.56275, 61.344]], ['courier18', 86.995, [0, 10.8, 21.6, 32.4, 43.2, 54, 64.8, 64.8]], ['times18', 88.072, [0, 12.006, 19.998, 25.002, 30.006, 34.506, 43.506, 43.506]]] as const) {
  it(`matches the supplied ${fixture} first baseline without moving table geometry`, async () => {
    const display = await convert(new Uint8Array(await readFile(new URL(`./fixtures/pptx-table-baseline-${fixture}.pptx`, import.meta.url))));
    assert.equal(display.glyphs.map(g => g.unicode).join(''), 'Cell 11Cell 12Cell 21Cell 22');
    for (let cell = 0; cell < 4; cell++) {
      const glyphs = display.glyphs.slice(cell * 7, cell * 7 + 7);
      assert.equal(glyphs[0]!.matrix[4], 72 + cell % 2 * 144);
      for (const glyph of glyphs) assert.ok(Math.abs(540 - glyph.matrix[5] - baseline - Math.floor(cell / 2) * 72) < 0.002, `${fixture}: ${540 - glyph.matrix[5]}`);
      for (let i = 0; i < glyphs.length; i++) assert.ok(Math.abs(glyphs[i]!.matrix[4] - glyphs[0]!.matrix[4] - offsets[i === 6 && cell > 0 ? 7 : i]!) < 0.002);
    }
    const rows = display.paths.flatMap(p => p.segments.filter(s => s.kind === 'rect'));
    assert.deepEqual(rows.map(r => [r.x, r.y, r.width, r.height]), [[72, 396, 144, 72], [216, 396, 144, 72], [72, 396, 288, 72], [72, 324, 144, 72], [216, 324, 144, 72], [72, 324, 288, 72]]);
  });
}

const run = (size: number, family: string) => `<a:r><a:rPr sz="${size * 100}"><a:latin typeface="${family}"/></a:rPr><a:t>Wi</a:t></a:r>`;
for (const inset of [0, 20]) for (const content of [run(12, 'Arial') + run(24, 'Arial'), run(24, 'Arial') + run(12, 'Arial'), run(18, 'Courier New') + run(18, 'Times New Roman')]) {
  it(`uses maximum first-line ascent and composes the ${inset}pt top inset: ${content}`, async () => {
    const input = createStoredZipArchive({'ppt/slides/slide1.xml': new TextEncoder().encode(
      `<p:graphicFrame><p:xfrm><a:off x="914400" y="914400"/><a:ext cx="5080000" cy="1270000"/></p:xfrm><a:tbl><a:tr h="1270000"><a:tc><a:txBody><a:p>${content}</a:p></a:txBody><a:tcPr marL="0" marR="0" marT="${inset * 12700}" marB="0"/></a:tc></a:tr></a:tbl></p:graphicFrame>`)});
    const display = await convert(input);
    const expected = content.includes('2400') ? 93.713 : 88.072;
    assert.equal(display.glyphs.length, 4);
    for (const glyph of display.glyphs) assert.ok(Math.abs(540 - glyph.matrix[5] - expected - inset) < 0.002);
    assert.equal(display.glyphs[0]!.matrix[4], 72);
  });
}
