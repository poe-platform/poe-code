import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

for (const sourceDepth of [8, 16]) for (const channels of [1, 3]) for (const depth of [8, 16, 32, 64]) {
  test(`FITS ${sourceDepth}-bit input, ${channels} planes, ${depth}-bit output`, async () => {
    const width = 4, height = 2, floating = depth > 16;
    const maximum = 2 ** sourceDepth - 1;
    const levels = [0, maximum, 1, Math.floor(maximum / 3), maximum - 1, Math.floor(maximum / 2), 0, maximum];
    const samples = Array.from({ length: width * height * channels }, (_, i) =>
      levels[(Math.floor(i / channels) + i % channels * 3) % levels.length]!);
    const pixels = Buffer.alloc(samples.length * sourceDepth / 8);
    samples.forEach((value, i) => pixels.writeUIntBE(value, i * sourceDepth / 8, sourceDepth / 8));
    const input = Buffer.concat([Buffer.from(`P${channels === 1 ? 5 : 6}\n${width} ${height}\n${maximum}\n`), pixels]);
    const fs = createMemoryFuseFileSystem();
    try {
      const run = async (args: string[]) => {
        let stderr = '';
        const result = await createMagickCommand().execute({
          command: 'magick', args, fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
          stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, '');
      };
      await writeFuseFile(fs, '/input.pnm', input);
      await run(['/input.pnm', '-depth', String(depth), '-define',
        `quantum:format=${floating ? 'floating-point' : 'unsigned'}`, '/out.fits']);
      const output = Buffer.from(await readFuseFile(fs, '/out.fits'));
      // FITS 4.0: 80-byte cards, 2880-byte blocks, big-endian samples;
      // physical values = BZERO + BSCALE * stored values. Decode independently.
      const cards = new Map<string, string>();
      let end = 0;
      for (; end < 2880; end += 80) {
        const key = output.toString('ascii', end, end + 8).trim();
        if (key === 'END') break;
        cards.set(key, output.toString('ascii', end + 10, end + 80).trim());
      }
      assert.ok(end < 2880, 'END card');
      assert.equal(cards.get('SIMPLE'), 'T');
      assert.equal(Number(cards.get('BITPIX')), floating ? -depth : depth);
      assert.equal(Number(cards.get('NAXIS')), channels === 1 ? 2 : 3);
      assert.equal(Number(cards.get('NAXIS1')), width);
      assert.equal(Number(cards.get('NAXIS2')), height);
      if (channels === 3) assert.equal(Number(cards.get('NAXIS3')), channels);
      const zero = Number(cards.get('BZERO')), scale = Number(cards.get('BSCALE'));
      const range = floating ? 1 : 2 ** depth - 1;
      assert.equal(scale, 1);
      assert.equal(zero, depth === 16 ? 32768 : 0);
      assert.equal(Number(cards.get('DATAMIN')), 0);
      assert.equal(Number(cards.get('DATAMAX')), range);
      assert.deepEqual(output.subarray(end + 80, 2880), Buffer.alloc(2880 - end - 80, ' '));
      assert.equal(output.length, 5760);
      const expected = (i: number) => floating ? samples[i]! / maximum : Math.round(samples[i]! / maximum * range);
      for (let c = 0; c < channels; c++) for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const offset = 2880 + ((c * height + height - y - 1) * width + x) * depth / 8;
        const stored = depth === 64 ? output.readDoubleBE(offset) : depth === 32 ? output.readFloatBE(offset)
          : depth === 16 ? output.readInt16BE(offset) : output.readUInt8(offset);
        const value = expected((y * width + x) * channels + c);
        assert.ok(Math.abs(zero + scale * stored - value) <= (floating ? 1e-7 : 0), `physical sample ${c},${x},${y}`);
      }
      const dataEnd = 2880 + samples.length * depth / 8;
      assert.deepEqual(output.subarray(dataEnd), Buffer.alloc(output.length - dataEnd));
      await run(['/out.fits', '-define', 'quantum:format=floating-point', '-depth', '32', '-endian', 'MSB', 'gray:/decoded']);
      const decoded = Buffer.from(await readFuseFile(fs, '/decoded'));
      assert.equal(decoded.length, samples.length * 4);
      // The reader exposes each RGB plane as a separate grayscale image.
      for (let c = 0; c < channels; c++) for (let i = 0; i < width * height; i++) {
        assert.ok(Math.abs(decoded.readFloatBE((c * width * height + i) * 4) - expected(i * channels + c) / range) < 1e-6);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.pnm')), input);
    } finally { await fs.destroy(); }
  });
}
