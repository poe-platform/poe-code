import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

// A fresh process catches native writes to fd 2 independently of command sinks.
test('orientation writes its OSD file without writing to host stderr', () => {
  const child = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
    import { readFile } from 'node:fs/promises';
    import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
    import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
    import { createTesseractCommand } from './src/index.ts';
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, '/scan.png', await readFile('../tesseract-rust/tests/fixtures/orientation.png'));
      let stdout = '', stderr = '';
      const result = await createTesseractCommand().execute({
        command: 'tesseract', args: ['scan.png', 'out', '--psm', '0'],
        fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
        stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
        stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
      });
      const osd = Buffer.from(await readFuseFile(fs, '/out.osd')).toString();
      process.stdout.write(JSON.stringify({ ...result, stdout, stderr, osd }));
    } finally { await fs.destroy(); }
  `], { cwd: new URL('../', import.meta.url), encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout), {
    exitCode: 0, stdout: '', stderr: '',
    osd: 'Page number: 0\nOrientation in degrees: 0\nRotate: 0\nOrientation confidence: 9.77\nScript: Latin\nScript confidence: 14.44\n',
  });
  assert.equal(child.stderr, '');
});
