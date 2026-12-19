import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createConvertCommand, createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

for (const [name, create] of [['magick', createMagickCommand], ['convert', createConvertCommand]] as const) {
  test(`${name} preserves Cineon destinations when encoded output exceeds its budget`, async () => {
    const fs = createMemoryFuseFileSystem(), original = new TextEncoder().encode('KEEP');
    let live = 0, stderr = '';
    try {
      await writeFuseFile(fs, '/out.cin', original);
      const result = await create({ limits: { maxFileBytes: 64 } }).execute({
        command: name, args: ['-size', '17x11', 'xc:red', 'cin:/out.cin'], fs, cwd: '/', env: {},
        stdin: toByteSource(''), stdout: { async write() { assert.fail('Unexpected stdout'); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }, signal: AbortSignal.timeout(5000),
        memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
      });
      assert.equal(result.exitCode, 1, stderr);
      assert.ok(stderr.includes('limit'), stderr);
      assert.deepEqual(await readFuseFile(fs, '/out.cin'), original);
      assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry => new TextDecoder().decode(entry.name)), ['out.cin']);
      assert.equal(live, 0);
    } finally { await fs.destroy(); }
  });
}

for (const refusal of ['cancel', 'cpu'] as const) {
  test(`magick discards staged Cineon output on ${refusal} after encoding`, async () => {
    const fs = createMemoryFuseFileSystem(), original = new TextEncoder().encode('KEEP');
    const controller = new AbortController(), reason = new Error(refusal);
    let written = false, live = 0;
    try {
      await writeFuseFile(fs, '/out.cin', original);
      await assert.rejects(async () => createMagickCommand().execute({
        command: 'magick', args: ['-size', '17x11', 'xc:red', '-write', 'cin:/out.cin', '-print', 'encoded', 'null:'],
        fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: controller.signal,
        stdout: { async write() { written = true; if (refusal === 'cancel') controller.abort(reason); } },
        stderr: { async write() {} }, checkBudget() { if (written && refusal === 'cpu') throw reason; },
        memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
      }), error => error === reason);
      assert.ok(written);
      assert.equal(live, 0);
      assert.deepEqual(await readFuseFile(fs, '/out.cin'), original);
    } finally { await fs.destroy(); }
  });
}
