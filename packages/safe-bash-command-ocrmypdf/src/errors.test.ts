import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createOcrmypdfCommand } from './index.js';

// Recorded contract: OCRmyPDF v16.10.4 argparse and exceptions.ExitCode.
test('OCRmyPDF distinguishes syntax, missing input, output access and configuration failures', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/scan.pdf', await readFile(new URL('../../tesseract-rust/tests/fixtures/scanned.pdf', import.meta.url)));
    await writeFuseFile(fs, '/result.pdf', new TextEncoder().encode('previous PDF'));
    await writeFuseFile(fs, '/result.txt', new TextEncoder().encode('previous sidecar'));
    await writeFuseFile(fs, '/config', new TextEncoder().encode('unknown_parameter 1'));
    const execute = async (args: string[]) => {
      let stdout = '', stderr = '';
      const result = await createOcrmypdfCommand().execute({
        command: 'ocrmypdf', args, fs, cwd: '/', env: {}, signal: new AbortController().signal,
        stdin: toByteSource(''), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      return { ...result, stdout, stderr };
    };
    for (const [args, exitCode, diagnostic] of [
      [['--unknown'], 2, 'Unsupported ocrmypdf option'],
      [['/missing.pdf', '/result.pdf'], 2, 'ENOENT'],
      [['--force-ocr', '--skip-text', '/scan.pdf', '/result.pdf'], 1, 'Choose only one'],
      [['-l', 'deu', '/scan.pdf', '/result.pdf'], 3, 'model'],
      [['--tessdata-dir', '/missing-models', '/scan.pdf', '/result.pdf'], 3, 'ENOENT'],
      [['--tesseract-config', '/missing-config', '/scan.pdf', '/result.pdf'], 9, 'ENOENT'],
      [['--tesseract-config', '/config', '/scan.pdf', '/result.pdf'], 9, 'configuration'],
      [['/scan.pdf', '/result.pdf/output.pdf'], 5, 'ENOTDIR'],
    ] as const) {
      const result = await execute([...args, '--sidecar', '/result.txt']);
      assert.equal(result.exitCode, exitCode, result.stderr);
      assert.equal(result.stdout, '');
      assert.ok(result.stderr.includes(diagnostic), result.stderr);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/result.pdf')), 'previous PDF');
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/result.txt')), 'previous sidecar');
    }
    assert.deepEqual(await execute(['--version']), { exitCode: 0, stdout: '16.10.4+poe\n', stderr: '' });
    const help = await execute(['--help']);
    assert.equal(help.exitCode, 0);
    assert.equal(help.stderr, '');
    assert.match(help.stdout, /Usage: ocrmypdf/);
  } finally { await fs.destroy(); }
});
