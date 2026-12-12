import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeFileCli } from "./index.js";

async function convert(heights: readonly number[], margins = '', content = 'Cell', source?: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  const table = `<p:graphicFrame><a:ext cx="5080000" cy="2540000"/><a:tbl>${heights.map(height => `<a:tr h="${height * 12700}"><a:tc><a:txBody><a:p><a:r><a:t>${content}</a:t></a:r></a:p></a:txBody><a:tcPr ${margins}/></a:tc></a:tr>`).join('')}</a:tbl></p:graphicFrame>`;
  const input = source ?? createStoredZipArchive({'ppt/slides/slide1.xml': new TextEncoder().encode(table)});
  try {
    await writeFuseFile(fs, '/input.pptx', input);
    const result = await runSofficeFileCli(['--headless', '--convert-to', 'pdf', '/input.pptx'], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, '/input.pptx'), input);
    const display = PdfDocument.load(await readFuseFile(fs, '/input.pdf')).getPage(0).evaluateDisplayList();
    const rows = display.paths.flatMap(path => path.segments.filter(segment => segment.kind === 'rect'));
    return {rows, glyphs: display.glyphs};
  } finally { await fs.destroy(); }
}

it('applies the supplied 7.2 to 36 point left margin without moving row boundaries', async () => {
  const control = await convert([], '', '', new Uint8Array(await readFile(new URL('./fixtures/pptx-table-2x2.pptx', import.meta.url))));
  const actual = await convert([], '', '', new Uint8Array(await readFile(new URL('./fixtures/pptx-table-margin36.pptx', import.meta.url))));
  assert.deepEqual(actual.rows, control.rows);
  assert.equal(actual.glyphs.length, control.glyphs.length);
  actual.glyphs.forEach((glyph, i) => {
    assert.ok(Math.abs(glyph.matrix[4] - control.glyphs[i]!.matrix[4] - 28.8) < 0.002);
    assert.equal(glyph.matrix[5], control.glyphs[i]!.matrix[5]);
  });
});

it('honors zero and top margins while preserving roomy row boundaries', async () => {
  const control = await convert([72], 'marL="0" marT="0"');
  const actual = await convert([72], 'marL="457200" marT="254000"');
  assert.deepEqual(actual.rows, control.rows);
  assert.ok(Math.abs(control.glyphs[0]!.matrix[4] - control.rows[0]!.x) < 0.002);
  assert.ok(Math.abs(actual.glyphs[0]!.matrix[4] - control.glyphs[0]!.matrix[4] - 36) < 0.002);
  assert.ok(Math.abs(control.glyphs[0]!.matrix[5] - actual.glyphs[0]!.matrix[5] - 20) < 0.002);
});

it('uses both horizontal margins when wrapping text', async () => {
  const text = 'Wrapped words '.repeat(12).trim();
  const control = await convert([200], 'marL="0" marR="0"', text);
  for (const side of ['marL', 'marR']) {
    const actual = await convert([200], `${side}="3810000"`, text);
    assert.deepEqual(actual.rows, control.rows);
    assert.ok(new Set(actual.glyphs.map(g => g.matrix[5])).size > new Set(control.glyphs.map(g => g.matrix[5])).size);
  }
});

it('includes top and bottom margins in minimum row height', async () => {
  const control = await convert([1], 'marT="0" marB="0"');
  for (const side of ['marT', 'marB']) {
    const actual = await convert([1], `${side}="457200" ${side === 'marT' ? 'marB' : 'marT'}="0"`);
    assert.ok(Math.abs(actual.rows[0]!.height - control.rows[0]!.height - 36) < 0.002);
  }
});
