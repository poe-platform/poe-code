import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { readFuseFile, statFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createOcrmypdfCommand } from './index.js';

test('composes virtual language models and applies repeatable virtual OCR config files', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const english = await readFile(new URL('../../tesseract-rust/assets/eng.traineddata', import.meta.url));
    await writeFuseFile(fs, '/scan.pdf', await readFile(new URL('../../tesseract-rust/tests/fixtures/scanned.pdf', import.meta.url)));
    await writeFuseFile(fs, '/eng.traineddata', english);
    await writeFuseFile(fs, '/second.traineddata', english);
    await writeFuseFile(fs, '/digits', Buffer.from('tessedit_char_whitelist 0123456789\n'));
    await writeFuseFile(fs, '/spacing', Buffer.from('preserve_interword_spaces 1\n'));
    for (const languages of [['-l', 'eng+second'], ['-l', 'eng', '-l', 'second']]) {
      let stderr = '';
      const result = await createOcrmypdfCommand().execute({ command: 'ocrmypdf', args: [...languages, '--output-type', 'pdf', '--tessdata-dir', '/', '--tesseract-pagesegmode', '6', '--tesseract-oem', '3', '--tesseract-config', '/digits', '--tesseract-config', '/spacing', '--sidecar', '/out.txt', '/scan.pdf', '/out.pdf'], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''), stdout: { async write() { assert.fail('unexpected stdout'); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out.txt')).trim(), '12345');
      assert.equal(new TextDecoder().decode((await readFuseFile(fs, '/out.pdf')).subarray(0, 5)), '%PDF-');
    }
    await writeFuseFile(fs, '/unsafe', Buffer.from('debug_file /denied\n'));
    let stderr = '';
    const result = await createOcrmypdfCommand().execute({ command: 'ocrmypdf', args: ['--tesseract-config', '/unsafe', '/scan.pdf', '/rejected.pdf'], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    assert.notEqual(result.exitCode, 0);
    assert.match(stderr, /configuration/);
    await assert.rejects(statFusePath(fs, '/rejected.pdf'));
    await assert.rejects(statFusePath(fs, '/denied'));
  } finally { await fs.destroy(); }
});

test('injected secondary models compose with bundled English and share its byte limit', async () => {
  const english = await readFile(new URL('../../tesseract-rust/assets/eng.traineddata', import.meta.url));
  for (const maxModelBytes of [english.length * 2, english.length * 2 - 1]) {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, '/scan.pdf', await readFile(new URL('../../tesseract-rust/tests/fixtures/scanned.pdf', import.meta.url)));
      let stderr = '';
      const result = await createOcrmypdfCommand({ models: { second: english }, limits: { maxModelBytes } }).execute({ command: 'ocrmypdf', args: ['-l', 'eng+second', '--output-type', 'pdf', '--sidecar', '/out.txt', '/scan.pdf', '/out.pdf'], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
      if (maxModelBytes === english.length * 2) {
        assert.equal(result.exitCode, 0, stderr);
        assert.match(new TextDecoder().decode(await readFuseFile(fs, '/out.txt')), /HELLO WORLD/);
      } else {
        assert.notEqual(result.exitCode, 0);
        assert.match(stderr, /model byte/);
        await assert.rejects(statFusePath(fs, '/out.pdf'));
        await assert.rejects(statFusePath(fs, '/out.txt'));
      }
    } finally { await fs.destroy(); }
  }
});


test('repeated config files share one byte limit and leave outputs untouched on rejection', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/scan.pdf', await readFile(new URL('../../tesseract-rust/tests/fixtures/scanned.pdf', import.meta.url)));
    await writeFuseFile(fs, '/first', Buffer.from('#'.repeat(32768)));
    await writeFuseFile(fs, '/second', Buffer.from('#'.repeat(32769)));
    const original = Buffer.from('keep existing output');
    await writeFuseFile(fs, '/out.pdf', original);
    await writeFuseFile(fs, '/out.txt', original);
    let stderr = '';
    const result = await createOcrmypdfCommand().execute({ command: 'ocrmypdf', args: ['--tesseract-config', '/first', '--tesseract-config', '/second', '--sidecar', '/out.txt', '/scan.pdf', '/out.pdf'], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''), stdout: { async write() { assert.fail('unexpected stdout'); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    assert.notEqual(result.exitCode, 0);
    assert.match(stderr, /EFBIG: file too large/);
    assert.deepEqual(await readFuseFile(fs, '/out.pdf'), new Uint8Array(original));
    assert.deepEqual(await readFuseFile(fs, '/out.txt'), new Uint8Array(original));
  } finally { await fs.destroy(); }
});
