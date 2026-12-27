import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

for (const width of [1, 2, 6, 7, 8, 9]) for (const endian of ['MSB', 'LSB']) {
  test(`DPX RGBA10 output: width ${width}, ${endian}`, async () => {
    const height = 3;
    // Authored integer codes, including endpoints and distinct nonzero row tails.
    // Decode the stored words directly so reader normalization cannot hide loss.
    const codes = Array.from({ length: width * height * 4 }, (_, i) =>
      (Math.floor(i / 4) * 179 + (i % 4) * 401 + 17) % 1023);
    codes.splice(0, 4, 0, 1023, 511, 1);
    const pixels = Buffer.alloc(codes.length * 2);
    codes.forEach((code, i) => pixels.writeUInt16BE(Math.round(code / 1023 * 65535), i * 2));
    const input = Buffer.concat([
      Buffer.from(`P7\nWIDTH ${width}\nHEIGHT ${height}\nDEPTH 4\nMAXVAL 65535\nTUPLTYPE RGB_ALPHA\nENDHDR\n`), pixels,
    ]);
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, '/in.pam', input);
      let stderr = '';
      const result = await createMagickCommand().execute({
        command: 'magick', args: ['/in.pam', '-set', 'colorspace', 'RGB', '-depth', '10', '-endian', endian, '/out.dpx'],
        fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.pam')), input);
      const output = Buffer.from(await readFuseFile(fs, '/out.dpx'));
      assert.equal(output.toString('ascii', 0, 4), endian === 'LSB' ? 'XPDS' : 'SDPX');
      const view = new DataView(output.buffer, output.byteOffset, output.byteLength);
      const little = endian === 'LSB';
      assert.equal(view.getUint32(772, little), width);
      assert.equal(view.getUint32(776, little), height);
      assert.equal(view.getUint8(800), 51); // RGBA channel order
      assert.equal(view.getUint8(803), 10);
      assert.equal(view.getUint16(804, little), 1); // Filled method A
      const offset = view.getUint32(808, little);
      const wordsPerRow = Math.ceil(width * 4 / 3);
      assert.equal(output.length - offset, wordsPerRow * 4 * height);
      for (let y = 0; y < height; y++) {
        for (let wordIndex = 0; wordIndex < wordsPerRow; wordIndex++) {
          const word = view.getUint32(offset + (y * wordsPerRow + wordIndex) * 4, little);
          assert.equal(word & 3, 0, 'low padding bits');
          for (let slot = 0; slot < 3; slot++) {
            const component = wordIndex * 3 + slot;
            const expected = component < width * 4 ? codes[y * width * 4 + component] : 0;
            assert.equal((word >>> (22 - slot * 10)) & 1023, expected,
              `row ${y}, component ${component}`);
          }
        }
      }
    } finally { await fs.destroy(); }
  });
}
