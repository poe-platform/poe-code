import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Filled method A stores 12-bit codes in bits 15..4 of each 16-bit slot.
// RGB12 and gray16 exercise the adjacent, already-correct export paths.
for (const [channels, depth] of [[1, 12], [3, 12], [1, 16]] as const) {
  for (const width of [6, 7, 8, 9]) for (const endian of ['MSB', 'LSB']) {
    test(`DPX filled output: gray/RGB ${channels} channels, ${depth} bits, width ${width}, ${endian}`, async () => {
      const height = 3;
      const max = 2 ** depth - 1;
      const values = [0, max, max >> 1, 1, 17, 1464, 2911, 262, max - 1];
      const codes = Array.from({ length: width * height * channels }, (_, i) => values[i % values.length]!);
      const pixels = Buffer.alloc(codes.length * 2);
      codes.forEach((code, i) => pixels.writeUInt16BE(code, i * 2));
      const input = Buffer.concat([
        Buffer.from(`P7\nWIDTH ${width}\nHEIGHT ${height}\nDEPTH ${channels}\nMAXVAL ${max}\nTUPLTYPE ${channels === 1 ? 'GRAYSCALE' : 'RGB'}\nENDHDR\n`),
        pixels,
      ]);
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, '/in.pam', input);
        let stderr = '';
        const context = {
          command: 'magick', fs, cwd: '/', env: {}, stdin: toByteSource(''),
          signal: AbortSignal.timeout(10000), stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
        };
        const result = await createMagickCommand().execute({
          ...context, args: ['/in.pam', '-set', 'colorspace', 'RGB', '-depth', String(depth), '-endian', endian, '/out.dpx'],
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, '');
        const output = Buffer.from(await readFuseFile(fs, '/out.dpx'));
        const header = new DataView(output.buffer, output.byteOffset, output.byteLength);
        const little = endian === 'LSB';
        assert.equal(output.toString('ascii', 0, 4), little ? 'XPDS' : 'SDPX');
        assert.equal(header.getUint32(772, little), width);
        assert.equal(header.getUint32(776, little), height);
        assert.equal(header.getUint8(800), channels === 1 ? 6 : 50);
        assert.equal(header.getUint8(803), depth);
        assert.equal(header.getUint16(804, little), depth === 12 ? 1 : 0);
        const offset = header.getUint32(808, little);
        const rowPadding = header.getUint32(812, little);
        const rowBytes = width * channels * 2;
        for (const [i, code] of codes.entries()) {
          const row = Math.floor(i / (width * channels));
          const word = header.getUint16(offset + i * 2 + row * rowPadding, little);
          assert.equal(word, depth === 12 ? code << 4 : code, `sample ${i}`);
        }
        assert.ok(output.length >= offset + height * (rowBytes + rowPadding));
        const readback = await createMagickCommand().execute({
          ...context, args: ['/out.dpx', '-set', 'colorspace', 'RGB', '-define', 'quantum:format=floating-point',
            '-depth', '32', '-endian', 'MSB', 'rgb:/out.raw'],
        });
        assert.equal(readback.exitCode, 0, stderr);
        assert.equal(stderr, '');
        const actual = Buffer.from(await readFuseFile(fs, '/out.raw'));
        const expected = channels === 1 ? codes.flatMap(code => [code, code, code]) : codes;
        assert.equal(actual.length, expected.length * 4);
        for (const [i, code] of expected.entries()) {
          assert.ok(Math.abs(actual.readFloatBE(i * 4) - code / max) <= 1 / 65535, `readback sample ${i}`);
        }
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.pam')), input);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.dpx')), output);
      } finally { await fs.destroy(); }
    });
  }
}
