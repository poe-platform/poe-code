import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/dpx-rgba10.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded OpenImageIO 3.2.3.0 RGBA10 method-A inputs and float samples,
// independently checked with FFmpeg. Include 16-bit controls, both byte orders,
// widths 7/8, and zero/one/midpoint/maximum codes in every channel.
for (const fixture of fixtures) {
  test(`DPX RGBA normalization: ${fixture.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = gunzipSync(Buffer.from(fixture.input, 'base64'));
    const expected = Buffer.from(fixture.pixels, 'base64');
    try {
      await writeFuseFile(fs, '/in.dpx', input);
      let stderr = '';
      const result = await createMagickCommand().execute({
        command: 'magick', args: ['/in.dpx', '-set', 'colorspace', 'RGB',
          '-define', 'quantum:format=floating-point', '-depth', '32', '-endian', 'MSB', 'rgba:/out.raw'],
        fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.dpx')), input);
      const actual = Buffer.from(await readFuseFile(fs, '/out.raw'));
      assert.equal(actual.length, expected.length);
      for (let offset = 0; offset < expected.length; offset += 4) {
        const sample = actual.readFloatBE(offset);
        const reference = expected.readFloatBE(offset);
        if (reference === 0 || reference === 1) {
          assert.equal(sample, reference, offset % 16 === 12 ? 'alpha endpoint' : 'color endpoint');
        } else {
          assert.ok(Math.abs(sample - reference) <= 1 / 65535,
            `sample ${offset / 4}: ${sample} != ${reference}`);
        }
      }
    } finally { await fs.destroy(); }
  });
}
