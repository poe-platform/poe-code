import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { deflateSync, inflateSync } from 'node:zlib';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/mat-logical-flags.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// SciPy 1.16.3 savemat logical and uint8 arrays, independently read back with
// loadmat. Expected RGBA comes from the source arrays, not another decoder.
// Authored complex single/double arrays also set the global flag. Their expected
// pixels are red (+i over black), blue (-i over black), and white (real-only),
// checking that compression preserves the baseline and imaginary coordinates.
for (const fixture of fixtures) for (const pattern of fixture.name.startsWith('complex') ? ['mixed'] : ['mixed', 'false', 'true']) {
  for (const stdin of [false, true]) {
    test(`MAT ${fixture.name}, ${pattern}, ${stdin ? 'stdin' : 'file'}`, async () => {
      let input = Buffer.from(fixture.source, 'base64');
      let expected = fixture.expected;
      if (pattern !== 'mixed') {
        const compressed = input.readUInt32LE(128) === 15;
        const matrix = compressed ? inflateSync(input.subarray(136)) : input.subarray(128);
        const value = pattern === 'false' ? 0 : fixture.name.startsWith('logical') ? 1 : 255;
        matrix.fill(value, 56, 56 + fixture.width * fixture.height);
        if (compressed) {
          const payload = deflateSync(matrix);
          input = Buffer.concat([input.subarray(0, 136), payload]);
          input.writeUInt32LE(payload.length, 132);
        }
        expected = (pattern === 'false' ? '000000ff' : 'ffffffff').repeat(fixture.width * fixture.height);
      }
      const original = Buffer.from(input);
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, '/in.mat', input);
        await writeFuseFile(fs, '/out.raw', Buffer.from('sentinel'));
        let stdout = '', stderr = '';
        const result = await createMagickCommand().execute({
          command: 'magick',
          args: [stdin ? 'mat:-' : '/in.mat', '-format', '%wx%h', '-write', 'info:', '-depth', '8', 'rgba:/out.raw'],
          fs, cwd: '/', env: {}, signal: AbortSignal.timeout(10000),
          stdin: toByteSource(stdin ? input : ''),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, '');
        assert.equal(stdout, `${fixture.width}x${fixture.height}`);
        assert.equal(Buffer.from(await readFuseFile(fs, '/out.raw')).toString('hex'), expected);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.mat')), original);
        assert.deepEqual(input, original);
      } finally { await fs.destroy(); }
    });
  }
}
