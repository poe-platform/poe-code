import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/mat-complex-padding.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// SciPy 1.16.3 / NumPy 2.3.5 fixtures: zero real samples, imaginary samples
// uniformly zero or one. Odd miSINGLE payloads need four alignment bytes;
// even miSINGLE and all miDOUBLE payloads are already eight-byte aligned.
for (const fixture of fixtures.filter(fixture => fixture.pattern === 'uniform')) {
  for (const stdin of [false, true]) for (const following of [false, true]) {
    test(`MAT complex padding ${fixture.name}, stdin=${stdin}, following=${following}`, async () => {
      const zero = fixtures.find(candidate => candidate.name === fixture.name.replace('uniform', 'zero'))!;
      const baseline = Buffer.from(zero.source, 'base64');
      const uniform = Buffer.from(fixture.source, 'base64');
      const [height, width] = fixture.shape as [number, number];
      const pixels = height * width;
      const fs = createMemoryFuseFileSystem();
      try {
        async function decode(matrix: Buffer) {
          // A subsequent matrix checks that real/imaginary padding does not
          // change progression through either plain or compressed containers.
          const input = following ? Buffer.concat([matrix, baseline.subarray(128)]) : matrix;
          await writeFuseFile(fs, '/in.mat', input);
          await writeFuseFile(fs, '/out.rgba', Buffer.from('sentinel'));
          let stdout = '', stderr = '';
          const result = await createMagickCommand().execute({
            command: 'magick',
            args: [stdin ? 'mat:-' : 'mat:/in.mat', '-format', '%wx%h;', '-write', 'info:', '-depth', '8', 'rgba:/out.rgba'],
            fs, cwd: '/', env: {}, stdin: toByteSource(stdin ? input : ''), signal: AbortSignal.timeout(10000),
            stdout: { async write(data) { stdout += new TextDecoder().decode(data); } },
            stderr: { async write(data) { stderr += new TextDecoder().decode(data); } },
          });
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(stderr, '');
          assert.equal(stdout, `${width}x${height};`.repeat(following ? 2 : 1));
          assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.mat')), input);
          const output = Buffer.from(await readFuseFile(fs, '/out.rgba'));
          assert.equal(output.length, pixels * 4 * (following ? 2 : 1));
          return output;
        }
        const base = await decode(baseline);
        const output = await decode(uniform);
        let changed = 0;
        for (let offset = 0; offset < pixels * 4; offset += 4) {
          if (!output.subarray(offset, offset + 4).equals(base.subarray(offset, offset + 4))) changed++;
        }
        assert.equal(changed, pixels, 'every imaginary sample must affect its output pixel');
        assert.deepEqual(output.subarray(pixels * 4), base.subarray(pixels * 4));
      } finally { await fs.destroy(); }
    });
  }
}
