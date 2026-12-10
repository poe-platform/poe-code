import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { PdfDocument, cosArray, cosNumber, dictSet, renderDisplayListToBitmap } from '@poe-code/pdf-ast';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { createCommandArguments } from 'safe-bash-contracts';
import { createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from './index.js';

const original = readFileSync(new URL('./fixtures/pdfjs-issue18768.pdf', import.meta.url));
const control = readFileSync(new URL('./fixtures/type3-unused-m.pdf', import.meta.url));

function withFontBox(input: Uint8Array, height: number): Uint8Array {
  const doc = PdfDocument.load(input), font = doc.cos.getObject(4);
  if (font?.kind !== 'dict') throw new Error('Expected Type3 font');
  dictSet(font, 'FontBBox', cosArray([0, 0, 1000, height].map(value => cosNumber(value))));
  return doc.save();
}

for (const xml of [true, false]) it(`Type3 ${xml ? 'XML' : 'HTML'} size is unchanged by an unused m glyph`, async () => {
  const output = xml ? 'out.xml' : 'out.html';
  const args = [...(xml ? ['-xml', '-hidden'] : ['-c', '-s', '-noframes']), '-i', '-f', '5', '-l', '6', 'input.pdf', output];
  for (const [input, size] of [
    [original, 15], [control, 15],
    [withFontBox(original, 0), 15],
    [withFontBox(original, 2000), 30],
  ] as const) {
    const before = Uint8Array.from(input), files = new Map([['input.pdf', input]]);
    assert.equal(runPdftohtmlCliSync(args, files).exitCode, 0);
    const expected = files.get(output)!;
    const html = new TextDecoder().decode(expected);
    assert.ok(html.includes(xml ? `size="${size}"` : `font-size:${size}px`), html);
    assert.ok(!html.includes(xml ? 'size="9"' : 'font-size:9px'), html);
    for (const letter of ['A', 'B', 'C']) assert.ok(html.includes(letter), html);
    const asyncFiles = new Map([['input.pdf', input]]);
    assert.equal((await runPdftohtmlCli(args, asyncFiles)).exitCode, 0);
    assert.deepEqual(asyncFiles.get(output), expected);
    const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/input.pdf', input);
    const carrier = createCommandArguments(args);
    const result = await createPdftohtmlCommand().execute({
      command: 'pdftohtml', args: carrier.args, argumentValues: carrier, cwd: '/', env: { TMPDIR: '/scratch' }, fs:fs,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } },
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, '/' + output), expected);
    assert.deepEqual(await readFuseDirectory(fs, '/scratch'), []);
    assert.equal(Buffer.compare(input, before), 0);
  }
});

it('unused Type3 m preserves page paint and glyph geometry', () => {
  for (const page of [4, 5]) {
    const first = PdfDocument.load(original).getPage(page).getDisplayList();
    const second = PdfDocument.load(control).getPage(page).getDisplayList();
    const geometry = (list: typeof first) => list.glyphs.map(glyph => ({
      text: glyph.unicode, matrix: glyph.matrix,
      baseline: glyph.baselineY, advance: glyph.advanceWidth, fontSize: glyph.fontSize,
    }));
    assert.deepEqual(geometry(first), geometry(second));
    // Plain-text calibration deliberately remains separate from HTML sizing.
    assert.deepEqual(first.glyphs.map(g => [g.bbox[1], g.bbox[3]]),
      [[97.9, 105.7], [97.9, 105.7], [97.9, 105.7]]);
    assert.deepEqual(second.glyphs.map(g => [g.bbox[1], g.bbox[3]]),
      [[96.5, 109.5], [96.5, 109.5], [96.5, 109.5]]);
    assert.deepEqual(renderDisplayListToBitmap(first), renderDisplayListToBitmap(second));
  }
});
