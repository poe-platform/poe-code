import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/dpx-packed.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded OpenImageIO 3.2.3.0 DPX files and float RGBA samples, independently
// checked against the authored integer codes. Packed gray/RGBA and RGB controls
// cover 10/12 bits, both byte orders and widths 7/8 over three rows. Expanded
// 16-bit controls cover both affected descriptors. Gzip compacts the headers.
for (const fixture of fixtures) {
  test(`DPX packed samples: ${fixture.name}`, async () => {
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
      const actual = Buffer.from(await readFuseFile(fs, '/out.raw'));
      assert.equal(actual.length, expected.length);
      for (let offset = 0; offset < expected.length; offset += 4) {
        const sample = actual.readFloatBE(offset);
        assert.ok(Math.abs(sample - expected.readFloatBE(offset)) <= 1 / 65535,
          `sample ${offset / 4}: ${sample} != ${expected.readFloatBE(offset)}`);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.dpx')), input);
    } finally { await fs.destroy(); }
  });
}

// Raw 12-bit samples remain an MSB-first byte stream, not DPX word packing.
for (const format of ['gray', 'rgba']) {
  test(`byte-packed ${format}12 input retains its sample order`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from('0115b8b5f106', 'hex');
    const codes = [17, 1464, 2911, 262];
    try {
      await writeFuseFile(fs, '/in.raw', input);
      let stderr = '';
      const result = await createMagickCommand().execute({
        command: 'magick', args: ['-size', format === 'gray' ? '4x1' : '1x1',
          '-depth', '12', '-endian', 'MSB', `${format}:/in.raw`,
          '-define', 'quantum:format=floating-point',
          '-depth', '32', '-endian', 'MSB', `${format}:/out.raw`],
        fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      const actual = Buffer.from(await readFuseFile(fs, '/out.raw'));
      assert.equal(actual.length, codes.length * 4);
      for (const [index, code] of codes.entries()) {
        assert.ok(Math.abs(actual.readFloatBE(index * 4) - code / 4095) <= 1 / 65535);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.raw')), input);
    } finally { await fs.destroy(); }
  });
}
