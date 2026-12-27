import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/dpx-gray10.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded filled-A gray10 files: both byte orders encode the same low-first
// samples in each 32-bit word. Authored codes were independently checked with
// FFmpeg. Widths 6/7/8/9 cover full and partial triplets over three distinct rows.
for (const fixture of fixtures) {
  test(`DPX filled gray10: ${fixture.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = gunzipSync(Buffer.from(fixture.input, 'base64'));
    const expected = Buffer.from(fixture.pixels, 'base64');
    try {
      await writeFuseFile(fs, '/in.dpx', input);
      let stdout = '';
      let stderr = '';
      const result = await createMagickCommand().execute({
        command: 'magick', args: ['/in.dpx', '-format', '%wx%h', '-write', 'info:',
          '-set', 'colorspace', 'RGB', '-define', 'quantum:format=floating-point',
          '-depth', '32', '-endian', 'MSB', 'rgba:/out.raw'],
        fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      assert.equal(stdout, `${fixture.width}x${fixture.height}`);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.dpx')), input);
      const actual = Buffer.from(await readFuseFile(fs, '/out.raw'));
      assert.equal(actual.length, fixture.width * fixture.height * 16);
      for (let offset = 0; offset < expected.length; offset += 4) {
        const sample = actual.readFloatBE(offset);
        if (offset % 16 === 12) assert.equal(sample, 1, 'opaque alpha');
        else assert.ok(Math.abs(sample - expected.readFloatBE(offset)) <= 1 / 65535,
          `sample ${offset / 4}: ${sample} != ${expected.readFloatBE(offset)}`);
      }
    } finally { await fs.destroy(); }
  });
}
