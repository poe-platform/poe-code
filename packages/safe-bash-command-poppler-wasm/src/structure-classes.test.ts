import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { toByteSource } from 'safe-bash-contracts';
import { createPopplerCommand, preloadPopplerWasm } from './index.js';

before(() => preloadPopplerWasm(new URL('../dist/runtime/', import.meta.url)));

test('pdfinfo resolves ClassMap names and lists with direct and later-class precedence', async () => {
  const fs = createMemoryFuseFileSystem();
  const input = await readFile(new URL('./fixtures/structure-classes.pdf', import.meta.url));
  // The first two rows are recorded Poppler controls for /C and neighboring /A.
  // Lists extend the same format, with later classes winning and /A overriding /C.
  const expected = 'P <ID.0007> (block):\n   /TextAlign /Center\n' +
    'P <direct> (block):\n   /TextAlign /End\n' +
    'P <classes> (block):\n   /SpaceAfter 6\n   /TextAlign /Center\n' +
    'P <override> (block):\n   /TextAlign /Start\n   /SpaceAfter 6\n' +
    'P <later> r2 (block):\n   /TextAlign /End\n';
  try {
    await writeFuseFile(fs, '/input.pdf', input);
    for (const flag of ['-struct', '-struct-text']) {
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const result = await createPopplerCommand('pdfinfo').execute({
        command: 'pdfinfo', args: [flag, '/input.pdf'], fs, cwd: '/', env: {}, stdin: toByteSource(''),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(5000),
      });
      assert.deepEqual([result.exitCode, Buffer.concat(stdout).toString(), Buffer.concat(stderr).toString()], [0, expected, '']);
    }
    assert.deepEqual(await readFuseFile(fs, '/input.pdf'), new Uint8Array(input));
  } finally { await fs.destroy(); }
});
