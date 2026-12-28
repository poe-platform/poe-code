import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/mat-complex-real.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Independently authored, SciPy-verified 2x3 MAT5 real and complex matrices.
// Adding an all-zero imaginary plane must preserve every grayscale channel.
for (const fixture of fixtures) for (const compressed of [false, true]) {
  for (const stdin of [false, true]) {
    test(`MAT complex real ${fixture.name} float${fixture.bits}, compressed=${compressed}, stdin=${stdin}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        async function decode(source: Buffer) {
          let input = source;
          if (compressed) {
            const payload = deflateSync(source.subarray(128));
            const tag = Buffer.alloc(8);
            tag.writeUInt32LE(15); // miCOMPRESSED
            tag.writeUInt32LE(payload.length, 4);
            input = Buffer.concat([source.subarray(0, 128), tag, payload]);
          }
          await writeFuseFile(fs, '/in.mat', input);
          let stdout = '', stderr = '';
          const result = await createMagickCommand().execute({
            command: 'magick',
            args: [stdin ? 'mat:-' : 'mat:/in.mat', '-format', '%wx%h', '-write', 'info:', '-depth', '8', 'rgba:/out.rgba'],
            fs, cwd: '/', env: {}, stdin: toByteSource(stdin ? input : ''), signal: AbortSignal.timeout(10000),
            stdout: { async write(data) { stdout += new TextDecoder().decode(data); } },
            stderr: { async write(data) { stderr += new TextDecoder().decode(data); } },
          });
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(stderr, '');
          assert.equal(stdout, '3x2');
          assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.mat')), input);
          return Buffer.from(await readFuseFile(fs, '/out.rgba'));
        }
        const expected = Buffer.from(fixture.rgba, 'hex');
        assert.deepEqual(await decode(Buffer.from(fixture.real, 'base64')), expected);
        const complex = Buffer.from(fixture.complex, 'base64');
        assert.deepEqual(await decode(complex), expected);
        if (fixture.name === 'constant0') {
          const bytes = fixture.bits / 8;
          const write = bytes === 4 ? Buffer.prototype.writeFloatLE : Buffer.prototype.writeDoubleLE;
          const imaginaryOffset = complex.length - 6 * bytes;
          // Column-major samples: +i at [0,1], -i at [1,0]. The remaining
          // pixels stay black; the imaginary overlay produces red and blue.
          write.call(complex, 1, imaginaryOffset + 2 * bytes);
          write.call(complex, -1, imaginaryOffset + bytes);
          expected.set([255, 0, 0, 255], 4);
          expected.set([0, 0, 255, 255], 12);
          assert.deepEqual(await decode(complex), expected);
        }
      } finally { await fs.destroy(); }
    });
  }
}
