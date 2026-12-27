import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/dpx-padding.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded OpenImageIO 3.2.3.0 RGB8/10 filled A/12 packed/16 files and float
// RGBA samples. Each 8x3 image has distinct rows and already aligned scanlines.
for (const fixture of fixtures) {
  for (const padding of [0, 12, 28]) {
    test(`DPX row padding ${padding}: ${fixture.name}`, async () => {
      const original = gunzipSync(Buffer.from(fixture.input, 'base64'));
      const littleEndian = original.toString('ascii', 0, 4) === 'XPDS';
      const header = new DataView(original.buffer, original.byteOffset, original.byteLength);
      const offset = header.getUint32(808, littleEndian);
      const rowBytes = (original.length - offset) / 3;
      const input = Buffer.concat([original.subarray(0, offset), ...Array.from({ length: 3 }, (_, row) =>
        Buffer.concat([original.subarray(offset + row * rowBytes, offset + (row + 1) * rowBytes),
          Buffer.alloc(padding, 0xad)]))]);
      const paddedHeader = new DataView(input.buffer, input.byteOffset, input.byteLength);
      paddedHeader.setUint32(16, input.length, littleEndian);
      paddedHeader.setUint32(812, padding, littleEndian);
      const expected = Buffer.from(fixture.pixels, 'base64');
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, '/in.dpx', input);
        let stdout = '', stderr = '';
        const result = await createMagickCommand().execute({
          command: 'magick', args: ['/in.dpx', '-format', '%w %h', '-write', 'info:',
            '-set', 'colorspace', 'RGB', '-define', 'quantum:format=floating-point',
            '-depth', '32', '-endian', 'MSB', 'rgba:/out.raw'],
          fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, '');
        assert.equal(stdout, '8 3');
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.dpx')), input);
        const actual = Buffer.from(await readFuseFile(fs, '/out.raw'));
        assert.equal(actual.length, expected.length);
        for (let offset = 0; offset < expected.length; offset += 4) {
          const sample = actual.readFloatBE(offset);
          assert.ok(Math.abs(sample - expected.readFloatBE(offset)) <= 1 / 65535,
            `sample ${offset / 4}: ${sample} != ${expected.readFloatBE(offset)}`);
        }
      } finally { await fs.destroy(); }
    });
  }
}
