import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/mat-signed-values.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// SciPy-generated 2×3 MAT5 arrays, independently read back to verify each sample.
// Signed values are level * (2**bits - 1) / 255 - 2**(bits - 1), for
// levels 0, 17, 85, 170, 238, 255. Unsigned controls omit the signed bias.
// Additional big-endian RGB fixtures rotate these levels separately per plane.
for (const fixture of fixtures) for (const stdin of [false, true]) {
  test(`MAT ${fixture.name} via ${stdin ? 'stdin' : 'file'}`, async () => {
    const input = Buffer.from(fixture.source, 'base64');
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, '/in.mat', input);
      await writeFuseFile(fs, '/out.rgba', Buffer.from('sentinel'));
      let stdout = '', stderr = '';
      const result = await createMagickCommand().execute({
        command: 'magick',
        args: [stdin ? 'mat:-' : 'mat:/in.mat', '-format', '%wx%h;', '-write', 'info:',
          '-depth', '8', 'rgba:/out.rgba'],
        fs, cwd: '/', env: {}, stdin: toByteSource(stdin ? input : ''),
        signal: AbortSignal.timeout(10000),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.mat')), input);
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      assert.equal(stdout, '3x2;');
      assert.equal(Buffer.from(await readFuseFile(fs, '/out.rgba')).toString('hex'), fixture.expected);
    } finally { await fs.destroy(); }
  });
}
