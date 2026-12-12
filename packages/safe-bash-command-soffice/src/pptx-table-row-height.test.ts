import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeFileCli } from "./index.js";

async function convert(heights: readonly number[], content = '<a:r><a:t>Cell</a:t></a:r>', source?: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  const table = `<p:graphicFrame><a:tbl>${heights.map(height => `<a:tr h="${height * 12700}"><a:tc><a:txBody><a:p>${content}</a:p></a:txBody></a:tc></a:tr>`).join('')}</a:tbl></p:graphicFrame>`;
  const input = source ?? createStoredZipArchive({'ppt/slides/slide1.xml': new TextEncoder().encode(table)});
  try {
    await writeFuseFile(fs, '/input.pptx', input);
    const result = await runSofficeFileCli(['--headless', '--convert-to', 'pdf', '/input.pptx'], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, '/input.pptx'), input);
    const display = PdfDocument.load(await readFuseFile(fs, '/input.pdf')).getPage(0).evaluateDisplayList();
    const rows = display.paths.filter(path => path.strokeColor).flatMap(path => path.segments.filter(segment => segment.kind === 'rect'));
    return {rows, glyphs: display.glyphs};
  } finally { await fs.destroy(); }
}

for (const [name, heights] of [['pptx-table-2x2', [72,72]], ['pptx-table-3x1', [48,48,48]]] as const) {
  it(`preserves the supplied ${name} row boundaries`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/${name}.pptx`, import.meta.url)));
    const {rows} = await convert([], undefined, input);
    assert.equal(rows.length, heights.length);
    rows.forEach((row, index) => assert.ok(Math.abs(row.height - heights[index]!) < 0.002));
  });
}

for (const heights of [[72,72], [36,36], [48,48,48], [36,72,48]]) {
  it(`preserves PPTX table row heights and origins: ${heights.join('/')}`, async () => {
    const {rows, glyphs} = await convert(heights);
    assert.equal(rows.length, heights.length);
    rows.forEach((row, index) => assert.ok(Math.abs(row.height - heights[index]!) < 0.002));
    for (let row = 1; row < rows.length; row++) {
      assert.ok(Math.abs(rows[row]!.y + rows[row]!.height - rows[row - 1]!.y) < 0.002);
      assert.ok(Math.abs(glyphs[(row - 1) * 4]!.matrix[5] - glyphs[row * 4]!.matrix[5] - heights[row - 1]!) < 0.002);
    }
  });
}

it('grows undersized rows to contain all lines and large text', async () => {
  const {rows, glyphs} = await convert([1,36], '<a:r><a:rPr sz="2800"/><a:t>Large</a:t></a:r><a:br/><a:r><a:rPr sz="2800"/><a:t>Text</a:t></a:r>');
  assert.equal(rows.length, 2);
  assert.ok(rows[0]!.height > 56);
  assert.equal(glyphs.map(glyph => glyph.unicode).join(''), 'LargeTextLargeText');
  for (let row = 0; row < rows.length; row++) for (const glyph of glyphs.slice(row * 9, (row + 1) * 9)) {
    assert.ok(glyph.matrix[5] - glyph.fontSize * 0.2 >= rows[row]!.y);
    assert.ok(glyph.matrix[5] + glyph.fontSize <= rows[row]!.y + rows[row]!.height + 0.002);
  }
});

it('expands rows for automatically wrapped text', async () => {
  const {rows, glyphs} = await convert([1], `<a:r><a:rPr sz="2800"/><a:t>${'Wrapped words '.repeat(20).trim()}</a:t></a:r>`);
  assert.equal(rows.length, 1);
  assert.ok(new Set(glyphs.map(glyph => glyph.matrix[5])).size > 1);
  for (const glyph of glyphs) {
    assert.ok(glyph.matrix[5] - glyph.fontSize * 0.2 >= rows[0]!.y - 0.002);
    assert.ok(glyph.matrix[5] + glyph.fontSize <= rows[0]!.y + rows[0]!.height + 0.002);
  }
});
