import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { it } from 'node:test';
import { PdfDocument, type PdfPlacedGlyph } from '@poe-code/pdf-ast';
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { createCommandArguments, toByteSource } from 'safe-bash-contracts';
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from './index.js';

const encode = (value: string) => new TextEncoder().encode(value);
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/input.pptx', input);
    let stderr = '';
    const result = await createSofficeCommand().execute({
      command: 'soffice', cwd: '/', env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(['--headless', '--convert-to', 'pdf', '--outdir', '/', '/input.pptx']),
      stdin: toByteSource(''), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, '/input.pptx'), input);
    assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry => new TextDecoder().decode(entry.name)).sort(), ['input.pdf', 'input.pptx']);
    return PdfDocument.load(await readFuseFile(fs, '/input.pdf')).getPage(0);
  } finally { await fs.destroy(); }
}
function near(actual: number, expected: number, tolerance = 0.002) {
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} should be ${expected}`);
}
function label(glyphs: readonly PdfPlacedGlyph[], text: string) {
  const offset = glyphs.map(glyph => glyph.unicode).join('').indexOf(text);
  assert.ok(offset >= 0, `missing ${text}`);
  return glyphs.slice(offset, offset + text.length);
}

// Recorded LibreOffice WASM 24.8.8 results (@matbee/libreoffice-converter 2.7.2).
// Origins use top-down page coordinates; baseline vectors are PDF bottom-up.
for (const [direction, origin, vector] of [
  ['horz', [79.2, 91.928], [1, 0]],
  ['vert', [79.427, 79.2], [0, -1]],
  ['vert270', [91.928, 136.828], [0, 1]]
] as const) it(`matches WASM table ${direction} glyph directions and cell-relative placement`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/pptx-table-direction-${direction}.pptx`, import.meta.url)));
  const page = await convert(input), display = page.evaluateDisplayList();
  const control = (await convert(new Uint8Array(await readFile(new URL('./fixtures/pptx-table-direction-horz.pptx', import.meta.url))))).evaluateDisplayList();
  assert.deepEqual(display.paths, control.paths);
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(''), 'Cell 11Cell 12Cell 21Cell 22');
  for (const [cell, text] of ['Cell 11', 'Cell 12', 'Cell 21', 'Cell 22'].entries()) {
    const run = label(display.glyphs, text), base = label(control.glyphs, text);
    near(run[0]!.matrix[4], origin[0] + cell % 2 * 144, 0.12);
    near(page.height - run[0]!.matrix[5], origin[1] + Math.floor(cell / 2) * 72, 0.12);
    for (const [i, glyph] of run.entries()) {
      assert.deepEqual(glyph.matrix.slice(0, 4), [vector[0], vector[1], -vector[1] || 0, vector[0]]);
      near(glyph.fontSize, 18);
      near(glyph.advanceWidth, base[i]!.advanceWidth);
      const advance = base[i]!.matrix[4] - base[0]!.matrix[4];
      near(glyph.matrix[4] - run[0]!.matrix[4], vector[0] * advance);
      near(glyph.matrix[5] - run[0]!.matrix[5], vector[1] * advance);
    }
  }
});

function deck(directions: readonly string[], margins = [7.2, 7.2, 3.6, 3.6], text = 'Alpha beta gamma', height = 120, anchor = 't') {
  return createStoredZipArchive({
    'ppt/presentation.xml': encode('<p:sldSz cx="9144000" cy="5143500"/>'),
    'ppt/slides/slide1.xml': encode(`<p:graphicFrame><a:off x="914400" y="914400"/><a:ext cx="${directions.length * 144 * 12700}" cy="${height * 12700}"/><a:tbl><a:tblGrid>`
      + directions.map(() => '<a:gridCol w="1828800"/>').join('') + `</a:tblGrid><a:tr h="${height * 12700}">`
      + directions.map(direction => '<a:tc><a:txBody><a:p><a:r><a:rPr sz="1800"/><a:t>' + text + '</a:t></a:r></a:p></a:txBody>'
        + `<a:tcPr vert="${direction}" anchor="${anchor}" ${['marL', 'marR', 'marT', 'marB'].map((name, i) => `${name}="${margins[i]! * 12700}"`).join(' ')}/></a:tc>`).join('')
      + '</a:tr></a:tbl></p:graphicFrame>')
  });
}

it('isolates mixed adjacent directions, including the following horizontal cell and borders', async () => {
  const directions = ['vert', 'horz', 'vert270', 'horz'];
  const mixed = (await convert(deck(directions))).evaluateDisplayList();
  const horizontal = (await convert(deck(directions.map(() => 'horz')))).evaluateDisplayList();
  assert.deepEqual(mixed.paths, horizontal.paths);
  for (const [cell, direction] of directions.entries()) {
    const standalone = (await convert(deck([direction]))).evaluateDisplayList().glyphs;
    const actual = mixed.glyphs.filter(glyph => glyph.matrix[4] >= 72 + cell * 144 && glyph.matrix[4] < 72 + (cell + 1) * 144);
    assert.equal(actual.map(g => g.unicode).join(''), standalone.map(g => g.unicode).join(''));
    actual.forEach((glyph, i) => {
      assert.deepEqual(glyph.matrix.slice(0, 4), standalone[i]!.matrix.slice(0, 4));
      near(glyph.matrix[4] - cell * 144, standalone[i]!.matrix[4]);
      near(glyph.matrix[5], standalone[i]!.matrix[5]);
    });
  }
});

for (const direction of ['vert', 'vert270']) it(`wraps ${direction} text within cell height and applies logical margins`, async () => {
  const control = (await convert(deck([direction]))).evaluateDisplayList();
  const inset = (await convert(deck([direction], [19.2, 7.2, 13.6, 3.6]))).evaluateDisplayList();
  assert.deepEqual(control.paths, inset.paths);
  assert.equal(control.glyphs.map(g => g.unicode).join(''), inset.glyphs.map(g => g.unicode).join(''));
  control.glyphs.forEach((glyph, i) => {
    near(inset.glyphs[i]!.matrix[4] - glyph.matrix[4], 10);
    near(inset.glyphs[i]!.matrix[5] - glyph.matrix[5], direction === 'vert' ? -12 : 0);
  });
  const narrow = (await convert(deck([direction], [7.2, 47.2, 3.6, 3.6]))).evaluateDisplayList();
  assert.deepEqual(control.paths, narrow.paths);
  assert.ok(new Set(narrow.glyphs.map(g => g.matrix[4])).size > new Set(control.glyphs.map(g => g.matrix[4])).size);
  for (const glyph of narrow.glyphs) {
    assert.ok(glyph.matrix[4] >= 72 && glyph.matrix[4] <= 216);
    assert.ok(glyph.matrix[5] >= 405 - 192 && glyph.matrix[5] <= 405 - 72);
  }
});

for (const direction of ['vert', 'vert270']) it(`combines ${direction} with center and bottom cell anchors`, async () => {
  const top = (await convert(deck([direction], undefined, 'Cell'))).evaluateDisplayList();
  const center = (await convert(deck([direction], undefined, 'Cell', 120, 'ctr'))).evaluateDisplayList();
  const bottom = (await convert(deck([direction], undefined, 'Cell', 120, 'b'))).evaluateDisplayList();
  assert.deepEqual(center.paths, top.paths);
  assert.deepEqual(bottom.paths, top.paths);
  for (const [i, glyph] of top.glyphs.entries()) {
    near(center.glyphs[i]!.matrix[5], glyph.matrix[5]);
    near(bottom.glyphs[i]!.matrix[5], glyph.matrix[5]);
    const shift = bottom.glyphs[i]!.matrix[4] - glyph.matrix[4];
    assert.ok(shift > 100 && bottom.glyphs[i]!.matrix[4] < 216);
    near(center.glyphs[i]!.matrix[4] - glyph.matrix[4], shift / 2);
  }
});

for (const mode of ['budget', 'cancel', 'direction'] as const) it(`preserves rotated source and destination on ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), input = deck(mode === 'direction' ? ['x'.repeat(65)] : ['vert', 'vert270']), previous = encode('previous PDF');
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (mode === 'cancel') controller.abort(new Error('cancel rotated cell'));
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, '/input.pptx', input); await writeFuseFile(fs, '/input.pdf', previous);
    let stderr = '';
    const conversion = runSofficeFileCli(['--convert-to', 'pdf', '/input.pptx'], {
      filesystem: fs, signal: controller.signal, limits: mode === 'budget' ? {maxOutputBytes: 8} : {},
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    if (mode === 'direction') {
      assert.equal((await conversion).exitCode, 1);
      assert.ok(stderr.includes('Invalid PPTX table cell direction'));
    } else await assert.rejects(conversion);
    assert.deepEqual(await readFuseFile(fs, '/input.pptx'), input);
    assert.deepEqual(await readFuseFile(fs, '/input.pdf'), previous);
  } finally { await backing.destroy(); }
});
