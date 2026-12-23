import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

for (const limit of ['0', '0 seconds', 'unlimited', '30']) {
  test(`embedded GIF pixel reads honor time limit ${limit}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stderr = '';
    const keep = new TextEncoder().encode('keep');
    try {
      await writeFuseFile(fs, '/out.raw', keep);
      const result = await createMagickCommand().execute({
        command: 'magick', args: ['-limit', 'time', limit, 'LOGO:', '-crop', '3x3+0+0', '+repage', '-depth', '8', 'rgba:/out.raw'],
        fs, cwd: '/', env: {}, signal: AbortSignal.timeout(10000), stdin: toByteSource(''),
        stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      if (limit.startsWith('0')) {
        assert.notEqual(result.exitCode, 0);
        assert.match(stderr, /time limit exceeded/);
        assert.deepEqual(await readFuseFile(fs, '/out.raw'), keep);
      } else {
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, '');
        assert.deepEqual(await readFuseFile(fs, '/out.raw'), new Uint8Array(36).fill(255));
      }
    } finally { await fs.destroy(); }
  });
}
