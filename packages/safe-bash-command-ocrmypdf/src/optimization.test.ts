import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createOcrmypdfCommand } from './index.js';

test('quality controls reach the engine and invalid requests preserve virtual outputs', async () => {
  const fs = createMemoryFuseFileSystem();
  const input = await readFile(new URL('../../tesseract-rust/tests/fixtures/scanned.pdf', import.meta.url));
  await writeFuseFile(fs, '/scan.pdf', input);
  await writeFuseFile(fs, '/out.pdf', new TextEncoder().encode('existing PDF'));
  await writeFuseFile(fs, '/sidecar.txt', new TextEncoder().encode('existing sidecar'));
  const command = createOcrmypdfCommand();
  const execute = async (args: string[]) => {
    let stderr = '';
    const result = await command.execute({ command: 'ocrmypdf', args, fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''), stdout: { async write() { assert.fail('unexpected stdout'); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    return { ...result, stderr };
  };
  try {
    for (const option of ['--jpeg-quality=101', '--png-quality=-1', '--jbig2-lossy']) {
      const result = await execute([option, '/missing.pdf', '/out.pdf', '--sidecar=/sidecar.txt']);
      assert.notEqual(result.exitCode, 0, result.stderr);
      assert.match(result.stderr, option === '--jbig2-lossy' ? /JBIG2 encoding is unavailable/ : /quality/);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out.pdf')), 'existing PDF');
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/sidecar.txt')), 'existing sidecar');
    }
    assert.deepEqual(await execute(['--optimize=3', '--jpeg-quality=45', '--png-quality=100', '--pages=2', '--output-type=pdf', '/scan.pdf', '/out.pdf', '--sidecar=/sidecar.txt']), { exitCode: 0, stderr: '' });
    assert.equal(new TextDecoder().decode((await readFuseFile(fs, '/out.pdf')).subarray(0, 5)), '%PDF-');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/sidecar.txt')), '[OCR skipped on page(s) 1]');
    assert.deepEqual(await readFuseFile(fs, '/scan.pdf'), new Uint8Array(input));
  } finally { await fs.destroy(); }
});
