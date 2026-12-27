import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/cin-gray.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded MSB Cineon files, independently decoded by OpenImageIO 3.2.3.0.
// Widths 1/2/3/4 cover both partial packed words and crossing a word boundary.
// Recover source codes to allow different 10-to-16-bit rounding conventions.
for (const fixture of fixtures) for (const stdin of [false, true]) {
  const conversions = fixture.channels === 1 && fixture.width === 4
    ? ['codes', 'implicit', 'sRGB'] : ['codes'];
  for (const conversion of conversions) test(`Cineon ${fixture.id} ${stdin ? 'stdin' : 'file'} ${conversion}`, async () => {
    const input = gunzipSync(Buffer.from(fixture.input, 'base64'));
    const fs = createMemoryFuseFileSystem();
    let stderr = '';
    try {
      await writeFuseFile(fs, '/input.cin', input);
      const result = await createMagickCommand().execute({
        command: 'magick', args: [stdin ? 'cin:-' : 'cin:/input.cin',
          ...(conversion === 'codes' ? ['-set', 'colorspace', 'sRGB'] : conversion === 'sRGB' ? ['-colorspace', 'sRGB'] : []),
          '-depth', '16', '-endian', 'MSB', 'rgba:/output.rgba'],
        fs, cwd: '/', env: {}, stdin: toByteSource(stdin ? input : ''), signal: AbortSignal.timeout(10000),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ exitCode: result.exitCode, stderr }, { exitCode: 0, stderr: '' });
      const actual = Buffer.from(await readFuseFile(fs, '/output.rgba'));
      const expected = Buffer.from(fixture.rgba16, 'base64');
      assert.equal(actual.length, fixture.width * fixture.height * 8);
      for (let offset = 0; offset < actual.length; offset += 8) {
        assert.equal(actual.readUInt16BE(offset + 6), 65535, 'opaque alpha');
        if (fixture.channels === 1) {
          assert.equal(actual.readUInt16BE(offset + 2), actual.readUInt16BE(offset), `green at pixel ${offset / 8}`);
          assert.equal(actual.readUInt16BE(offset + 4), actual.readUInt16BE(offset), `blue at pixel ${offset / 8}`);
        }
        if (conversion === 'codes') for (let channel = 0; channel < 6; channel += 2) {
          const maximum = (1 << fixture.bits) - 1;
          assert.equal(Math.round(actual.readUInt16BE(offset + channel) * maximum / 65535),
            Math.round(expected.readUInt16BE(offset + channel) * maximum / 65535), `sample ${(offset + channel) / 2}`);
        }
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.cin')), input);
    } finally { await fs.destroy(); }
  });
}
