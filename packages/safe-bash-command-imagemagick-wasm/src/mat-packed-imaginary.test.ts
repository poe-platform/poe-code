import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/mat-packed-imaginary.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Independently authored MAT5 arrays, checked with SciPy before embedding:
// zero real samples and zero/unit imaginary samples, encoded as complex64
// or complex128. Packed and regular tags must produce the same pixels.
function matrix(source: string, compressed: boolean) {
  const input = Buffer.from(source, 'base64');
  if (!compressed) return input;
  const payload = deflateSync(input.subarray(128));
  const tag = Buffer.alloc(8);
  tag.writeUInt32LE(15); // miCOMPRESSED
  tag.writeUInt32LE(payload.length, 4);
  return Buffer.concat([input.subarray(0, 128), tag, payload]);
}

for (const fixture of fixtures) for (const compressed of [false, true]) {
  for (const stdin of [false, true]) for (const following of [false, true]) {
    test(`MAT imaginary ${fixture.name}, compressed=${compressed}, stdin=${stdin}, following=${following}`, async () => {
      const reference = fixtures.find(candidate => candidate.dtype === 'complex128' && candidate.imag === fixture.imag)!;
      const zero = fixtures.find(candidate => candidate.dtype === 'complex128' && candidate.imag === 0)!;
      const fs = createMemoryFuseFileSystem();
      try {
        async function decode(input: Buffer, width: number) {
          await writeFuseFile(fs, '/in.mat', input);
          await writeFuseFile(fs, '/out.rgba', Buffer.from('sentinel'));
          let stdout = '', stderr = '';
          const result = await createMagickCommand().execute({
            command: 'magick',
            args: [stdin ? 'mat:-' : 'mat:/in.mat', '-format', '%wx%h;', '-write', 'info:', '-depth', '8', 'rgba:/out.rgba'],
            fs, cwd: '/', env: {}, stdin: toByteSource(stdin ? input : ''), signal: AbortSignal.timeout(10000),
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(stderr, '');
          assert.equal(stdout, `${width}x1;${following ? '1x1;' : ''}`);
          assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.mat')), input);
          const output = Buffer.from(await readFuseFile(fs, '/out.rgba'));
          assert.equal(output.length, 4 * (width + Number(following)));
          return output;
        }
        const suffix = following ? matrix(zero.source, compressed).subarray(128) : Buffer.alloc(0);
        const baseline = await decode(Buffer.concat([matrix(reference.source, compressed), suffix]), 1);
        const actual = await decode(Buffer.concat([matrix(fixture.source, compressed), suffix]), fixture.width);
        assert.deepEqual(actual, Buffer.concat([
          ...Array.from({ length: fixture.width }, () => baseline.subarray(0, 4)), baseline.subarray(4),
        ]));
      } finally { await fs.destroy(); }
    });
  }
}

for (const invalid of ['undersized', 'oversized', 'wrong-type', 'truncated']) {
  for (const stdin of [false, true]) {
    test(`MAT rejects ${invalid} packed imaginary samples via ${stdin ? 'stdin' : 'file'}`, async () => {
      const fixture = fixtures.find(candidate => candidate.realPacked && candidate.imagPacked && candidate.imag === 1)!;
      let input = Buffer.from(fixture.source, 'base64');
      if (invalid === 'truncated') {
        input = input.subarray(0, input.length - 1);
        input.writeUInt32LE(input.length - 136, 132);
        // Bytes in a following matrix cannot complete the short sample.
        input = Buffer.concat([input, matrix(fixture.source, false).subarray(128)]);
      } else {
        const size = invalid === 'undersized' ? 3 : invalid === 'oversized' ? 5 : 4;
        input.writeUInt32LE((size << 16) | (invalid === 'wrong-type' ? 9 : 7), input.length - 8);
      }
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, '/in.mat', input);
        const sentinel = Buffer.from('sentinel');
        await writeFuseFile(fs, '/out.rgba', sentinel);
        let stderr = '';
        const result = await createMagickCommand().execute({
          command: 'magick', args: [stdin ? 'mat:-' : 'mat:/in.mat', '-depth', '8', 'rgba:/out.rgba'],
          fs, cwd: '/', env: {}, stdin: toByteSource(stdin ? input : ''), signal: AbortSignal.timeout(10000),
          stdout: { async write() { assert.fail('unexpected stdout'); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.notEqual(result.exitCode, 0);
        assert.match(stderr, /unexpected end-of-file/i);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.mat')), input);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.rgba')), sentinel);
      } finally { await fs.destroy(); }
    });
  }
}
