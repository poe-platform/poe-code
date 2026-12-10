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
