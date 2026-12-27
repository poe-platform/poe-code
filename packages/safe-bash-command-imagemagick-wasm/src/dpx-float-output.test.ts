import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

for (const channels of [1, 3, 4]) for (const endian of ['MSB', 'LSB']) {
  for (const [depth, floating] of [[32, false], [32, true], [16, false]] as const) {
    test(`DPX ${channels} channels, ${endian}, ${depth} bits, explicit float ${floating}`, async () => {
      const width = 4, height = 2;
      const levels = [0, 255, 64, 128, 255, 0, 128, 64];
      const samples = Buffer.from(Array.from({ length: width * height * channels }, (_, i) =>
        levels[(Math.floor(i / channels) + i % channels * 3) % levels.length]!));
      const input = Buffer.concat([
        Buffer.from(`P7\nWIDTH ${width}\nHEIGHT ${height}\nDEPTH ${channels}\nMAXVAL 255\nTUPLTYPE ${channels === 1 ? 'GRAYSCALE' : channels === 3 ? 'RGB' : 'RGB_ALPHA'}\nENDHDR\n`),
        samples,
      ]);
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, '/input.pam', input);
        let stderr = '';
        const result = await createMagickCommand().execute({
          command: 'magick', args: ['/input.pam', '-set', 'colorspace', 'RGB', '-depth', String(depth),
            '-endian', endian, ...(floating ? ['-define', 'quantum:format=floating-point'] : []), '/out.dpx'],
          fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
          stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, '');
        const output = Buffer.from(await readFuseFile(fs, '/out.dpx'));
        const header = new DataView(output.buffer, output.byteOffset, output.byteLength);
        const little = endian === 'LSB';
        assert.equal(output.toString('ascii', 0, 4), little ? 'XPDS' : 'SDPX');
        assert.equal(header.getUint32(772, little), width);
        assert.equal(header.getUint32(776, little), height);
        assert.equal(header.getUint8(800), channels === 1 ? 6 : channels === 3 ? 50 : 51);
        assert.equal(header.getUint8(803), depth);
        const offset = header.getUint32(808, little);
        // Decode the file payload independently of ImageMagick's DPX reader.
        const expected = Buffer.alloc(samples.length * depth / 8);
        const words = new DataView(expected.buffer, expected.byteOffset, expected.byteLength);
        samples.forEach((value, i) => {
          if (depth === 32) words.setFloat32(i * 4, value / 255, little);
          else words.setUint16(i * 2, value * 257, little);
        });
        assert.deepEqual(output.subarray(offset, offset + expected.length), expected);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.pam')), input);
      } finally { await fs.destroy(); }
    });
  }
}
