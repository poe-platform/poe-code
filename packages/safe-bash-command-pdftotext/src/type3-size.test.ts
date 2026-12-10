import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { PdfDocument, cosArray, cosNumber, dictSet, renderDisplayListToBitmap } from '@poe-code/pdf-ast';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { createCommandArguments } from 'safe-bash-contracts';
import { createPdftohtmlCommand, createPdftotextCommand, extractPdfToTextBytes, runPdftotextCli, runPdftohtmlCli, runPdftohtmlCliSync } from './index.js';

const original = readFileSync(new URL('../../pdf-ast/src/fixtures/pdfjs-issue6605.pdf', import.meta.url));
function control(factor: number): Uint8Array {
  const doc = PdfDocument.load(original), page = doc.getPage(0), font = doc.cos.getObject(8);
  assert.equal(font?.kind, 'dict');
  if (font?.kind !== 'dict') throw new Error('Expected font');
  dictSet(font, 'FontMatrix', cosArray([.0042 / factor, 0, 0, .0042 / factor, 0, 0].map(value => cosNumber(value))));
  page.setRawContentStream(`BT /F0 ${58 * factor} Tf 1 0 0 1 100 600 Tm <C1> Tj 1 0 0 1 100 400 Tm <C1> Tj ET`);
  return doc.save();
}

for (const variant of ['original', 1, 2] as const) it(`preserves effective Type3 sizes (${variant})`, async () => {
  const input = variant === 'original' ? original : control(variant), before = input.slice();
  for (const xml of [true, false]) {
    const output = xml ? 'out.xml' : 'out.html';
    const args = [...(xml ? ['-xml', '-hidden'] : ['-c', '-s', '-noframes']), '-i', 'input.pdf', output];
    const files = new Map([['input.pdf', input]]);
    assert.equal(runPdftohtmlCliSync(args, files).exitCode, 0);
    const expected = files.get(output)!; assert.ok(expected);
    const html = new TextDecoder().decode(expected);
    for (const size of variant === 'original' ? [18, 27, 19, 20, 24] : [20]) {
      assert.ok(html.includes(xml ? `size="${size}"` : `font-size:${size}px`), html);
    }
    assert.ok(!html.includes(xml ? 'size="87"' : 'font-size:87px'));
    // Exercise retained command parity on the small scale controls below.
    if (variant === 'original') continue;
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
    assert.equal(result.exitCode, 0); assert.deepEqual(await readFuseFile(fs, '/' + output), expected);
    assert.deepEqual(await readFuseDirectory(fs, '/scratch'), []);
  }
  for (const flags of [[], ['-layout'], ['-raw'], ['-bbox']]) {
    const direct = extractPdfToTextBytes(input, flags); assert.equal(direct.exitCode, 0);
    if (variant !== 'original' && flags[0] === '-layout') assert.equal(direct.output, 'A\n\n\n\n\nA\n\f');
    if (variant === 'original' && flags[0] === '-bbox') assert.equal(direct.output.split('<word ').length - 1, 51);
    if (variant === 'original') continue;
    const args = [...flags, 'input.pdf', '-'];
    assert.equal((await runPdftotextCli(args, new Map([['input.pdf', input]]))).output, direct.output);
    const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/input.pdf', input);
    const carrier = createCommandArguments(args), stdout: Uint8Array[] = [];
    const result = await createPdftotextCommand().execute({
      command: 'pdftotext', args: carrier.args, argumentValues: carrier, cwd: '/', env: { TMPDIR: '/scratch' }, fs:fs,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } },
    });
    assert.equal(result.exitCode, 0); assert.equal(Buffer.concat(stdout).toString(), direct.output);
    assert.deepEqual(await readFuseDirectory(fs, '/scratch'), []);
  }
  assert.deepEqual(input, before);
});

it('keeps scale-equivalent Type3 glyph raster and bounding boxes identical', () => {
  const first = control(1), second = control(2);
  assert.equal(extractPdfToTextBytes(first, ['-bbox']).output, extractPdfToTextBytes(second, ['-bbox']).output);
  assert.deepEqual(renderDisplayListToBitmap(PdfDocument.load(first).getPage(0).getDisplayList()),
    renderDisplayListToBitmap(PdfDocument.load(second).getPage(0).getDisplayList()));
});
