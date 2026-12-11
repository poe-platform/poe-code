import assert from 'node:assert/strict';
import { it } from 'node:test';
import { readFile } from 'node:fs/promises';
import { PdfDocument } from '@poe-code/pdf-ast';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { createStoredZipArchive, runSofficeFileCli } from './index.js';

function table(alignments: string[], margins = [6, 6], paragraphs = ['Alpha beta gamma delta']) {
  return createStoredZipArchive({
    'ppt/presentation.xml': new TextEncoder().encode('<p:sldSz cx="9144000" cy="5143500"/>'),
    'ppt/slides/slide1.xml': new TextEncoder().encode('<p:graphicFrame><a:off x="914400" y="914400"/><a:ext cx="5486400" cy="914400"/><a:tbl><a:tblGrid>'
      + alignments.map(() => '<a:gridCol w="1828800"/>').join('') + '</a:tblGrid><a:tr>'
      + alignments.map(alignment => '<a:tc><a:txBody>' + paragraphs.map((text, i) => `<a:p><a:pPr algn="${i ? 'r' : alignment}"/><a:r><a:rPr sz="1800"/><a:t>${text}</a:t></a:r></a:p>`).join('')
        + `</a:txBody><a:tcPr marL="${margins[0]! * 12700}" marR="${margins[1]! * 12700}"/></a:tc>`).join('')
      + '</a:tr></a:tbl></p:graphicFrame>')
  });
}

async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/input.pptx', input);
    const result = await runSofficeFileCli(['--headless', '--convert-to', 'pdf', '/input.pptx'], {
      filesystem: fs, stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, '/input.pptx'), input);
    return PdfDocument.load(await readFuseFile(fs, '/input.pdf')).getPage(0).evaluateDisplayList().glyphs;
  } finally { await fs.destroy(); }
}

for (const margins of [[6, 6], [18, 9], [0, 0]]) {
  it(`aligns mixed PPTX table cells and wrapped lines within margins ${margins}`, async () => {
    const control = await convert(table(['l', 'l', 'l'], margins));
    const actual = await convert(table(['l', 'ctr', 'r'], margins));
    assert.deepEqual(actual.map(g => [g.unicode, g.fontSize, g.baselineY]), control.map(g => [g.unicode, g.fontSize, g.baselineY]));
    actual.forEach((glyph, i) => assert.ok(Math.abs(glyph.advanceWidth - control[i]!.advanceWidth) < 0.000001));
    const length = actual.length / 3;
    for (let cell = 0; cell < 3; cell++) {
      const glyphs = actual.slice(cell * length, (cell + 1) * length);
      for (const baseline of new Set(glyphs.map(g => g.baselineY))) {
        const line = glyphs.filter(g => g.baselineY === baseline);
        const width = line.reduce((sum, g) => sum + g.advanceWidth, 0);
        const expected = 72 + cell * 144 + margins[0]! + (144 - margins[0]! - margins[1]! - width) * cell / 2;
        assert.ok(Math.abs(line[0]!.matrix[4] - expected) < 0.02, `cell ${cell}: ${line[0]!.matrix[4]} != ${expected}`);
      }
    }
  });
}

it('retains distinct paragraph alignment inside one cell', async () => {
  const glyphs = await convert(table(['l', 'ctr', 'r'], [6, 6], ['A', 'B']));
  assert.equal(glyphs.map(g => g.unicode).join(''), 'ABABAB');
  for (let cell = 0; cell < 3; cell++) {
    const a = glyphs[cell * 2]!, b = glyphs[cell * 2 + 1]!;
    assert.ok(b.baselineY < a.baselineY);
    assert.ok(Math.abs(b.matrix[4] + b.advanceWidth - (72 + (cell + 1) * 144 - 6)) < 0.02);
  }
});

it('centers the supplied table fixture without changing glyph advances', async () => {
  const left = (await convert(new Uint8Array(await readFile(new URL('./fixtures/pptx-table-2x2.pptx', import.meta.url))))).filter(g => g.baselineY < 400);
  const center = (await convert(new Uint8Array(await readFile(new URL('./fixtures/pptx-table-center.pptx', import.meta.url))))).filter(g => g.baselineY < 400);
  assert.equal(center.map(g => g.unicode).join(''), 'Cell 11Cell 12Cell 21Cell 22');
  center.forEach((glyph, i) => assert.ok(Math.abs(glyph.advanceWidth - left[i]!.advanceWidth) < 0.000001));
  for (let cell = 0; cell < 4; cell++) {
    const glyphs = center.slice(cell * 7, (cell + 1) * 7);
    const midpoint = (glyphs[0]!.matrix[4] + glyphs[6]!.matrix[4] + glyphs[6]!.advanceWidth) / 2;
    assert.ok(Math.abs(midpoint - (144 + cell % 2 * 144)) < 0.02);
  }
});
