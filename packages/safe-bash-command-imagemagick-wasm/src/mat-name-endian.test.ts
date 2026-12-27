import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/mat-name-endian.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Independently authored MAT5 uint8 arrays, checked with SciPy. The same 3x5
// pixels use both byte orders and regular/compact names. Lengths 4, 5 and 12
// isolate name-tag dispatch from the separate regular-name padding defect.
for (const fixture of fixtures) for (const stream of [false, true]) {
  test(`MAT ${fixture.name} via ${stream ? 'stdin' : 'filename'}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from(fixture.source, 'base64');
    try {
      await writeFuseFile(fs, '/in.mat', input);
      let stdout = '', stderr = '';
      const result = await createMagickCommand().execute({
        command: 'magick',
        args: [stream ? 'mat:-' : '/in.mat', '-format', '%w %h', '-write', 'info:', '-depth', '8', 'rgba:/out.raw'],
        fs, cwd: '/', env: {}, signal: AbortSignal.timeout(10000),
        stdin: toByteSource(stream ? input : ''),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      assert.equal(stdout, '5 3');
      assert.equal(Buffer.from(await readFuseFile(fs, '/out.raw')).toString('hex'), fixture.expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.mat')), input);
    } finally { await fs.destroy(); }
  });
}
