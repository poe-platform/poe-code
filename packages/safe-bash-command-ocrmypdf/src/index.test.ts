import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createOcrmypdfCommand } from './index.js';

test('Ocrmypdf recognizes virtual PDFs and writes searchable bytes and sidecar text', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/scan.pdf', await readFile(new URL('../../tesseract-rust/tests/fixtures/scanned.pdf', import.meta.url)));
  let stderr = '';
  const result = await createOcrmypdfCommand().execute({ command: 'ocrmypdf', args: ['scan.pdf', 'result.pdf', '--sidecar', 'result.txt'], fs:fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''), stdout: { async write() { assert.fail('output should go to the virtual file'); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  assert.equal(result.exitCode, 0, stderr);
  assert.match(new TextDecoder().decode(await readFuseFile(fs, '/result.txt')), /HELLO/);
  assert.equal(new TextDecoder().decode((await readFuseFile(fs, '/result.pdf')).subarray(0, 5)), '%PDF-');
  assert.ok(new TextDecoder().decode(await readFuseFile(fs, '/result.pdf')).includes('<pdfaid:part>2</pdfaid:part>'));
});

test('PDF/A selection reaches the engine and conversion failure preserves both destinations', async () => {
  const fs = createMemoryFuseFileSystem();
  const input = await readFile(new URL('../../tesseract-rust/tests/fixtures/scanned.pdf', import.meta.url));
  await writeFuseFile(fs, '/scan.pdf', input);
  const command = createOcrmypdfCommand();
  const execute = async (args: string[]) => {
    let stderr = '';
    const result = await command.execute({ command: 'ocrmypdf', args, fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''), stdout: { async write() { assert.fail('unexpected stdout'); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    return { ...result, stderr };
  };
  assert.deepEqual(await execute(['--output-type', 'pdfa-1', '/scan.pdf', '/result.pdf', '--sidecar', '/result.txt']), { exitCode: 0, stderr: '' });
  const pdf = await readFuseFile(fs, '/result.pdf'), sidecar = await readFuseFile(fs, '/result.txt');
  assert.ok(new TextDecoder().decode(pdf).includes('<pdfaid:part>1</pdfaid:part>'));
  // Remove the embedded-font reference without changing offsets in the PDF.
  const invalid = Buffer.from(pdf);
  const offset = invalid.indexOf('/FontFile2');
  assert.ok(offset >= 0);
  invalid.write('/OtherFile', offset);
  await writeFuseFile(fs, '/unembedded.pdf', invalid);
  const rejected = await execute(['--skip-text', '/unembedded.pdf', '/result.pdf', '--sidecar', '/result.txt']);
  assert.equal(rejected.exitCode, 10, rejected.stderr);
  assert.deepEqual(await readFuseFile(fs, '/result.pdf'), pdf);
  assert.deepEqual(await readFuseFile(fs, '/result.txt'), sidecar);
  assert.deepEqual(await readFuseFile(fs, '/scan.pdf'), new Uint8Array(input));
});

test('limits reject input before producing a virtual output', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/scan.pdf', new Uint8Array(10));
  let stderr = '';
  const result = await createOcrmypdfCommand({ limits: { maxInputBytes: 1 } }).execute({ command: 'ocrmypdf', args: ['scan.pdf', 'result.pdf'], fs:fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  assert.equal(result.exitCode, 1);
  await assert.rejects(statFusePath(fs, '/result.pdf'));
  assert.ok(stderr.length > 0);
});

test('standard processing flags reach OCR and skipped sidecars retain page markers', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/scan.pdf', await readFile(new URL('../../tesseract-rust/tests/fixtures/scanned.pdf', import.meta.url)));
  const command = createOcrmypdfCommand();
  const execute = async (args: string[]) => {
    let stderr = '';
    const result = await command.execute({ command: 'ocrmypdf', args, fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''), stdout: { async write() { assert.fail('unexpected stdout'); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    return { ...result, stderr };
  };
  assert.deepEqual(await execute(['--deskew', '--force-ocr', '--oversample', '144', '--optimize', '1', 'scan.pdf', 'out.pdf']), { exitCode: 0, stderr: '' });
  assert.equal((await execute(['out.pdf', 'rejected.pdf'])).exitCode, 6);
  await assert.rejects(statFusePath(fs, '/rejected.pdf'));
  assert.deepEqual(await execute(['--skip-text', '--sidecar', 'skipped.txt', 'out.pdf', 'skipped.pdf']), { exitCode: 0, stderr: '' });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/skipped.txt')), '[OCR skipped on page(s) 1]');
  assert.deepEqual(await execute(['--output-type', 'none', 'scan.pdf', 'none.pdf', '--sidecar']), { exitCode: 0, stderr: '' });
  await assert.rejects(statFusePath(fs, '/none.pdf'));
  assert.match(new TextDecoder().decode(await readFuseFile(fs, '/none.pdf.txt')), /HELLO WORLD/);
});

function modelWithSublanguage(data: Buffer, language: string): Uint8Array {
  const config = Buffer.from(`tessedit_load_sublangs ${language}\n`);
  const count = data.readUInt32LE(0), header = 4 + 8 * count;
  const result = Buffer.concat([data.subarray(0, header), config, data.subarray(header)]);
  for (let index = 0; index < count; index++) {
    const position = 4 + 8 * index, offset = data.readBigInt64LE(position);
    if (offset >= 0n) result.writeBigInt64LE(offset + BigInt(config.length), position);
  }
  result.writeBigInt64LE(BigInt(header), 4);
  return result;
}

test('loads only referenced sublanguages and bounds their combined bytes', async () => {
  const english = await readFile(new URL('../../tesseract-rust/assets/eng.traineddata', import.meta.url));
  const parent = modelWithSublanguage(english, 'child');
  const child = modelWithSublanguage(english, 'parent');
  let loads = 0;
  const models = { parent, get child() { loads++; return child; }, get unrelated() { assert.fail('unrelated model must stay unloaded'); return english; } };
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/scan.pdf', await readFile(new URL('../../tesseract-rust/tests/fixtures/scanned.pdf', import.meta.url)));
  for (const maxModelBytes of [parent.length + child.length, parent.length]) {
    let stderr = '';
    const result = await createOcrmypdfCommand({ models, limits: { maxModelBytes } }).execute({ command: 'ocrmypdf', args: ['-l', 'parent', '/scan.pdf', "/result.pdf"], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    if (maxModelBytes > parent.length) assert.equal(result.exitCode, 0, stderr);
    else { assert.notEqual(result.exitCode, 0); assert.match(stderr, /model byte/); }
  }
  assert.equal(loads, 1);
  await fs.destroy();
});

test('secondary models stay in the explicitly selected virtual directory', async () => {
  const english = await readFile(new URL('../../tesseract-rust/assets/eng.traineddata', import.meta.url));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/parent.traineddata', modelWithSublanguage(english, 'child'));
  await writeFuseFile(fs, '/child.traineddata', modelWithSublanguage(english, 'parent'));
  await writeFuseFile(fs, '/scan.pdf', await readFile(new URL('../../tesseract-rust/tests/fixtures/scanned.pdf', import.meta.url)));
  let stderr = '';
  const result = await createOcrmypdfCommand({ models: { get child() { assert.fail('host models must not replace virtual files'); return english; } } }).execute({ command: 'ocrmypdf', args: ['--tessdata-dir', '/', '-l', 'parent', '/scan.pdf', '/result.pdf'], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  assert.equal(result.exitCode, 0, stderr);
  await fs.destroy();
});

test('PNG input with image DPI writes a searchable PDF and sidecar', async () => {
  const fs = createMemoryFuseFileSystem();
  const input = await readFile(new URL('../../tesseract-rust/tests/fixtures/english.png', import.meta.url));
  await writeFuseFile(fs, '/scan.png', input);
  let stderr = '';
  const result = await createOcrmypdfCommand().execute({ command: 'ocrmypdf', args: ['--image-dpi', '300', 'scan.png', 'result.pdf', '--sidecar', 'result.txt'], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''), stdout: { async write() { assert.fail('unexpected stdout'); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  assert.equal(result.exitCode, 0, stderr);
  assert.match(new TextDecoder().decode(await readFuseFile(fs, '/result.txt')), /HELLO WORLD/);
  assert.equal(new TextDecoder().decode((await readFuseFile(fs, '/result.pdf')).subarray(0, 5)), '%PDF-');
  assert.deepEqual(Buffer.from(await readFuseFile(fs, '/scan.png')), input);
  await fs.destroy();
});

test('image input failures leave PDF and sidecar files untouched', async () => {
  const input = await readFile(new URL('../../tesseract-rust/tests/fixtures/english.png', import.meta.url));
  for (const limited of [false, true]) {
    const fs = createMemoryFuseFileSystem();
    const command = createOcrmypdfCommand(limited ? { limits: { maxPixels: 1 } } : {});
    const args = [...(limited ? ['--image-dpi', '300'] : []), '-', 'result.pdf', '--sidecar', 'result.txt'];
    let stderr = '';
    const result = await command.execute({ command: 'ocrmypdf', args, fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(input), stdout: { async write() { assert.fail('unexpected stdout'); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    assert.equal(result.exitCode, limited ? 15 : 2, stderr);
    assert.ok(stderr.includes(limited ? 'pixel limit' : '--image-dpi'), stderr);
    await assert.rejects(statFusePath(fs, '/result.pdf'));
    await assert.rejects(statFusePath(fs, '/result.txt'));
    await fs.destroy();
  }
});
