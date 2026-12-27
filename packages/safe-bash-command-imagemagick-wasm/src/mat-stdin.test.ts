import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/mat-stdin.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// SciPy 1.16.3 savemat uint8 arrays: 3x5 gray/RGB, compressed/uncompressed.
// Expected pixels come from the source arrays, independently read back by SciPy.
for (const fixture of fixtures) for (const comma of [false, true]) {
  for (const source of ['/in.mat', '-', 'mat:-']) {
    test(`MAT ${fixture.name} ${comma ? 'comma' : 'SciPy'} header via ${source}`, async () => {
      const input = Buffer.from(fixture.source, 'base64');
      if (comma) {
        // Change only the descriptive text; preserve the binary header/payload.
        input.copyWithin(20, 19, 115);
        input[19] = 0x2c;
      }
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, '/in.mat', input);
        let stdout = '', stderr = '';
        const result = await createMagickCommand().execute({
          command: 'magick',
          args: [source, '-format', '%wx%h', '-write', 'info:', '-depth', '8', 'rgba:/out.raw'],
          fs, cwd: '/', env: {}, signal: AbortSignal.timeout(10000),
          stdin: toByteSource(source === '/in.mat' ? '' : input),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, '');
        assert.equal(stdout, '5x3');
        assert.equal(Buffer.from(await readFuseFile(fs, '/out.raw')).toString('hex'), fixture.expected);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.mat')), input);
      } finally { await fs.destroy(); }
    });
  }
}
