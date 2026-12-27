import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/mat4-endian.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Independently authored float64 matrices validated with SciPy. Each pair has
// identical samples and dimensions; only the header and sample byte order differ.
for (const fixture of fixtures) for (const stdin of [false, true]) {
  test(`MAT4 ${fixture.name} via ${stdin ? 'stdin' : 'file'}`, async () => {
    const input = Buffer.from(fixture.source, 'base64');
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, '/in.mat', input);
      await writeFuseFile(fs, '/out.raw', Buffer.from('sentinel'));
      let stdout = '', stderr = '';
      const result = await createMagickCommand().execute({
        command: 'magick',
        args: [stdin ? 'mat:-' : 'mat:/in.mat', '-format', '%wx%h', '-write', 'info:', '-depth', '8', 'rgba:/out.raw'],
        fs, cwd: '/', env: {}, stdin: toByteSource(stdin ? input : ''), signal: AbortSignal.timeout(10000),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.mat')), input);
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      assert.equal(stdout, fixture.name.endsWith('4x4') ? '4x4' : '5x3');
      assert.equal(Buffer.from(await readFuseFile(fs, '/out.raw')).toString('hex'), fixture.expected);
    } finally { await fs.destroy(); }
  });
}
