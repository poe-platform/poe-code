import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

// Recorded with Tesseract 5.3.4 and english.png. Separate processes ensure the
// native logger cannot hide a first-invocation write to the host's fd 2.
for (const dpi of [undefined, 300]) {
  test(`resolution diagnostics use command stderr (dpi=${dpi})`, () => {
    const child = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
      import { readFile } from 'node:fs/promises';
      import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
      import { writeFuseFile } from '@poe-code/safe-fs/runtime-core';
      import { createTesseractCommand } from './src/index.ts';
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, '/scan.png', await readFile('../tesseract-rust/tests/fixtures/english.png'));
        let stdout = '', stderr = '';
        const result = await createTesseractCommand().execute({
          command: 'tesseract', args: ${JSON.stringify(['scan.png', 'stdout', ...(dpi ? ['--dpi', String(dpi)] : [])])},
          fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
          stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
          stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
        });
        process.stdout.write(JSON.stringify({ ...result, stdout, stderr }));
      } finally { await fs.destroy(); }
    `], { cwd: new URL('../', import.meta.url), encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    assert.deepEqual(JSON.parse(child.stdout), {
      exitCode: 0, stdout: 'HELLO WORLD 12345\n',
      stderr: dpi ? '' : 'Estimating resolution as 720\n',
    });
    assert.equal(child.stderr, '');
  });
}
