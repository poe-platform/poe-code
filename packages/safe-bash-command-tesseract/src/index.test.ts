import { readFuseFile, statFusePath, writeFuseFile, mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createTesseractCommand } from './index.js';

test('Tesseract recognizes virtual files and writes positioned output', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/scan.png', await readFile(new URL('../../tesseract-rust/tests/fixtures/english.png', import.meta.url)));
  let stderr = '';
  const result = await createTesseractCommand().execute({ command: 'tesseract', args: ['scan.png', 'result', 'tsv'], fs:fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''), stdout: { async write() { assert.fail('output should go to the virtual file'); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  assert.equal(result.exitCode, 0, stderr);
  assert.match(new TextDecoder().decode(await readFuseFile(fs, '/result.tsv')), /HELLO/);
});

test('limits reject input before producing a virtual output', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/scan.png', new Uint8Array(10));
  let stderr = '';
  const result = await createTesseractCommand({ limits: { maxInputBytes: 1 } }).execute({ command: 'tesseract', args: ['scan.png', 'result'], fs:fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  assert.equal(result.exitCode, 1);
  await assert.rejects(statFusePath(fs, '/result.txt'));
  assert.ok(stderr.length > 0);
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
  await writeFuseFile(fs, '/scan.png', await readFile(new URL('../../tesseract-rust/tests/fixtures/english.png', import.meta.url)));
  for (const maxModelBytes of [parent.length + child.length, parent.length]) {
    let stderr = '';
    const result = await createTesseractCommand({ models, limits: { maxModelBytes } }).execute({ command: 'tesseract', args: ['-l', 'parent', '/scan.png', "stdout"], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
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
  await writeFuseFile(fs, '/scan.png', await readFile(new URL('../../tesseract-rust/tests/fixtures/english.png', import.meta.url)));
  let stderr = '';
  const result = await createTesseractCommand({ models: { get child() { assert.fail('host models must not replace virtual files'); return english; } } }).execute({ command: 'tesseract', args: ['--tessdata-dir', '/', '-l', 'parent', '/scan.png', 'stdout'], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  assert.equal(result.exitCode, 0, stderr);
  await fs.destroy();
});

test('combines renderer configs with virtual configuration and writes only requested artifacts', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/scan.png', await readFile(new URL('../../tesseract-rust/tests/fixtures/english.png', import.meta.url)));
  await writeFuseFile(fs, '/settings', new TextEncoder().encode('preserve_interword_spaces 1\ntessedit_create_tsv 1\n'));
  let stderr = '';
  const result = await createTesseractCommand().execute({ command: 'tesseract', args: ['scan.png', 'result', 'pdf', 'txt', 'settings'], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''), stdout: { async write() { assert.fail('expected virtual files'); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(new TextDecoder().decode((await readFuseFile(fs, '/result.pdf')).subarray(0, 5)), '%PDF-');
  assert.match(new TextDecoder().decode(await readFuseFile(fs, '/result.txt')), /HELLO WORLD/);
  assert.match(new TextDecoder().decode(await readFuseFile(fs, '/result.tsv')), /HELLO/);
  await assert.rejects(statFusePath(fs, '/result.hocr'));
  await fs.destroy();
});

test('combined stdout renderers stay on the supplied stream and config failures write no artifacts', async () => {
  const image = await readFile(new URL('../../tesseract-rust/tests/fixtures/english.png', import.meta.url));
  for (const config of ['txt', 'missing', 'unsafe', 'oversized']) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, '/unsafe', new TextEncoder().encode('debug_file /denied\n'));
    await writeFuseFile(fs, '/oversized', new Uint8Array(65537));
    let stdout = '', stderr = '';
    const result = await createTesseractCommand().execute({ command: 'tesseract', args: ['stdin', 'stdout', 'tsv', config], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(image), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    assert.equal(result.exitCode, config === 'txt' ? 0 : 1, stderr);
    if (config === 'txt') { assert.match(stdout, /level\tpage_num/); assert.match(stdout, /HELLO WORLD/); }
    else { assert.equal(stdout, ''); assert.ok(stderr.length > 0); }
    await fs.destroy();
  }
});

test('processed images remain virtual files when recognized text uses stdout', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    let stdout = '', stderr = '';
    const result = await createTesseractCommand().execute({ command: 'tesseract', args: ['stdin', 'stdout', 'get.images'], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(await readFile(new URL('../../tesseract-rust/tests/fixtures/english.png', import.meta.url))), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    assert.equal(result.exitCode, 0, stderr);
    assert.match(stdout, /HELLO WORLD/);
    assert.equal(new TextDecoder().decode((await readFuseFile(fs, '/stdout.processed.tif')).subarray(0, 2)), 'II');
    await assert.rejects(statFusePath(fs, '/stdout.txt'));
  } finally { await fs.destroy(); }
});

test('image lists resolve virtual paths from cwd, preserve page order and fail atomically', async () => {
  const fs = createMemoryFuseFileSystem();
  const first = await readFile(new URL('../../tesseract-rust/tests/fixtures/english.png', import.meta.url));
  const second = await readFile(new URL('../../tesseract-rust/tests/fixtures/second-page.png', import.meta.url));
  await writeFuseFile(fs, '/first.png', first);
  await writeFuseFile(fs, '/second.png', second);
  await writeFuseFile(fs, '/stdin', first);
  await mkdirFusePath(fs, '/lists');
  for (const [list, limits, succeeds] of [
    ['first.png\r\nsecond.png\r\n', {}, true],
    ['stdin\nsecond.png\n', {}, true],
    ['first.png\nmissing.png\n', {}, false],
    ['first.png\nsecond.png\n', { maxInputBytes: first.length + second.length }, false],
    ['first.png\nsecond.png\n', { maxPixels: 1 }, false],
  ] as const) {
    await writeFuseFile(fs, '/lists/pages.txt', new TextEncoder().encode(list));
    let stdout = '', stderr = '';
    const result = await createTesseractCommand({ limits }).execute({ command: 'tesseract', args: ['lists/pages.txt', 'stdout'], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    assert.equal(result.exitCode, succeeds ? 0 : 1, stderr);
    if (succeeds) assert.match(stdout, /HELLO WORLD 12345\n\fSECOND PAGE 67890/);
    else assert.equal(stdout, '');
  }
  await fs.destroy();
});

