import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/mat-complex-alignment.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// SciPy-verified MAT5 zero matrices, stored column-major with separate real and
// imaginary payloads. Even element counts keep both payloads eight-byte aligned.
for (const fixture of fixtures) for (const stdin of [false, true]) {
  for (const patterned of [false, true]) {
    test(`MAT ${fixture.dtype} ${fixture.shape.join('x')} imaginary coordinates via ${stdin ? 'stdin' : 'file'}, ${patterned ? 'patterned' : 'zero'} real samples`, async () => {
      const [height, width] = fixture.shape as [number, number];
      const bytes = fixture.dtype === 'complex64' ? 4 : 8;
      const write = bytes === 4 ? Buffer.prototype.writeFloatLE : Buffer.prototype.writeDoubleLE;
      const baseline = Buffer.from(fixture.source, 'base64');
      const imaginaryOffset = baseline.length - height * width * bytes;
      const realOffset = imaginaryOffset - 8 - height * width * bytes;
      const expectedReal = Buffer.alloc(height * width * 4);
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const level = patterned ? (y + x * 2) % 3 === 0 ? 1 : 0 : 0;
        write.call(baseline, level, realOffset + (x * height + y) * bytes);
        expectedReal.set([level * 255, level * 255, level * 255, 255], (y * width + x) * 4);
      }
      const fs = createMemoryFuseFileSystem();
      try {
        async function decode(input: Buffer) {
          await writeFuseFile(fs, '/in.mat', input);
          await writeFuseFile(fs, '/out.rgba', Buffer.from('sentinel'));
          let stdout = '', stderr = '';
          const result = await createMagickCommand().execute({
            command: 'magick',
            args: [stdin ? 'mat:-' : 'mat:/in.mat', '-format', '%wx%h', '-write', 'info:', '-depth', '8', 'rgba:/out.rgba'],
            fs, cwd: '/', env: {}, stdin: toByteSource(stdin ? input : ''), signal: AbortSignal.timeout(10000),
            stdout: { async write(data) { stdout += new TextDecoder().decode(data); } },
            stderr: { async write(data) { stderr += new TextDecoder().decode(data); } },
          });
          assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.mat')), input);
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(stderr, '');
          assert.equal(stdout, `${width}x${height}`);
          const output = Buffer.from(await readFuseFile(fs, '/out.rgba'));
          assert.equal(output.length, width * height * 4);
          return output;
        }
        const base = await decode(baseline);
        // Real samples currently populate the red channel for complex matrices.
        // Check their placement without asserting the overall complex color map.
        if (patterned) for (let pixel = 0; pixel < width * height; pixel++) {
          assert.equal(base[pixel * 4], expectedReal[pixel * 4]);
        }
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
          const input = Buffer.from(baseline);
          const target = y * width + x;
          // Fully white pixels cannot change under this color map. The zero
          // baseline covers every coordinate, including these saturated pixels.
          if (expectedReal[target * 4] === 255) continue;
          write.call(input, 1, imaginaryOffset + (x * height + y) * bytes);
          const output = await decode(input);
          const changed = [];
          for (let pixel = 0; pixel < width * height; pixel++) {
            if (!output.subarray(pixel * 4, pixel * 4 + 4).equals(base.subarray(pixel * 4, pixel * 4 + 4))) {
              changed.push([Math.floor(pixel / width), pixel % width]);
            }
          }
          assert.deepEqual(changed, [[y, x]], `imaginary sample [${y}, ${x}]`);
        }
      } finally { await fs.destroy(); }
    });
  }
}
