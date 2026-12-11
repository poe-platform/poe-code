import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeFileCli } from "./index.js";

async function convert(widths: readonly number[], words = false) {
  const fs = createMemoryFuseFileSystem();
  const grid = widths.map(width => `<a:gridCol w="${width * 12700}"/>`).join('');
  const rows = [0, 1].map(row => `<a:tr>${widths.map((_, column) => `<a:tc><a:txBody><a:p><a:r><a:t>${words ? 'alpha beta gamma delta epsilon' : String.fromCharCode(65 + row * widths.length + column)}</a:t></a:r></a:p></a:txBody></a:tc>`).join('')}</a:tr>`).join('');
  const input = createStoredZipArchive({
    'ppt/presentation.xml': new TextEncoder().encode('<p:sldSz cx="9144000" cy="5143500"/>'),
    'ppt/slides/slide1.xml': new TextEncoder().encode(`<p:graphicFrame><a:off x="914400" y="914400"/><a:ext cx="3657600" cy="914400"/><a:tbl><a:tblGrid>${grid}</a:tblGrid>${rows}</a:tbl></p:graphicFrame>`)
  });
  try {
    await writeFuseFile(fs, '/input.pptx', input);
    const result = await runSofficeFileCli(['--headless', '--convert-to', 'pdf', '/input.pptx'], {
      filesystem: fs, stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, '/input.pptx'), input);
    return PdfDocument.load(await readFuseFile(fs, '/input.pdf')).getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}

for (const widths of [[144, 144], [72, 216], [48, 96, 144]]) {
  it(`preserves PPTX table column boundaries and text order: ${widths.join('/')}`, async () => {
    const display = await convert(widths);
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(''), widths.length === 2 ? 'ABCD' : 'ABCDEF');
    const origins = widths.map((_, column) => 79.2 + widths.slice(0, column).reduce((sum, width) => sum + width, 0));
    assert.deepEqual(display.glyphs.map(glyph => glyph.matrix[4]), [...origins, ...origins]);
    const frames = display.paths.flatMap(path => path.segments.filter(segment => segment.kind === 'rect'));
    assert.equal(frames.length, 2);
    assert.ok(frames.every(frame => frame.x === 72 && frame.width === 288));
  });
}

it('wraps PPTX cell text at the authored column width', async () => {
  const display = await convert([72, 216], true);
  const text = 'alphabetagammadeltaepsilon';
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join('').split(' ').join(''), text.repeat(4));
  const first = display.glyphs.filter(glyph => glyph.matrix[4] < 144);
  const second = display.glyphs.filter(glyph => glyph.matrix[4] >= 150);
  assert.ok(new Set(first.map(glyph => glyph.matrix[5])).size > new Set(second.map(glyph => glyph.matrix[5])).size);
});
