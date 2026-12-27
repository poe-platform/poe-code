import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Netpbm 11.5.2 pamtopdbimg -4depth / pdbimgtopam preserve all sixteen
// multiples of 17. PDB stores inverted gray samples and pads width to 16.
const fixtures = [
  { name: 'sixteen grays', grays: Array.from({ length: 16 }, (_, i) => i * 17), depth: 4, type: 2 },
  { name: 'four grays', grays: [0, 85, 170, 255], depth: 2, type: 0 },
  { name: 'monochrome', grays: [0, 255], depth: 1, type: 255 },
  { name: 'two low grays', grays: [17, 34], depth: 4, type: 2 },
];

for (const fixture of fixtures) for (const palette of [false, true]) for (const width of [16, 19]) {
  test(`PDB writes ${fixture.name}, ${width}x3, palette=${palette}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const grays = Array.from({ length: width * 3 }, (_, i) =>
      fixture.grays[(i + Math.floor(i / width)) % fixture.grays.length]!);
    const input = Buffer.from(grays.flatMap(gray => [gray, gray, gray, 255]));
    try {
      await writeFuseFile(fs, '/input.rgba', input);
      let stderr = '';
      const result = await createMagickCommand().execute({
        command: 'magick', args: ['-size', `${width}x3`, '-depth', '8', 'rgba:/input.rgba',
          ...(palette ? ['-type', 'Palette'] : []), '-compress', 'None', 'pdb:/out.pdb'],
        fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(8000),
        stdout: { async write() { assert.fail('unexpected stdout'); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ exitCode: result.exitCode, stderr }, { exitCode: 0, stderr: '' });
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.rgba')), input);
      const encoded = Buffer.from(await readFuseFile(fs, '/out.pdb'));
      const offset = encoded.readUInt32BE(78), paddedWidth = Math.ceil(width / 16) * 16;
      assert.equal(encoded[offset + 33], fixture.type);
      assert.equal(encoded.readUInt16BE(offset + 54), paddedWidth);
      assert.equal(encoded.readUInt16BE(offset + 56), 3);
      assert.equal(encoded[offset + 32], 1); // The writer always uses RLE.
      const stride = paddedWidth * fixture.depth / 8, raster: number[] = [];
      let cursor = offset + 58;
      while (cursor < encoded.length) {
        const token = encoded[cursor++]!;
        if (token >= 128) {
          assert.ok(cursor < encoded.length);
          raster.push(...Array<number>(token - 127).fill(encoded[cursor++]!));
        } else {
          assert.ok(cursor + token + 1 <= encoded.length);
          raster.push(...encoded.subarray(cursor, cursor + token + 1));
          cursor += token + 1;
        }
      }
      assert.equal(raster.length, stride * 3);
      // Decode independently of the product reader, including white padding.
      const actual = Array.from({ length: paddedWidth * 3 }, (_, i) => {
        const x = i % paddedWidth, y = Math.floor(i / paddedWidth), depth = fixture.depth;
        const value = (raster[y * stride + (x * depth >> 3)]! >>
          (8 - depth - x * depth % 8)) & ((1 << depth) - 1);
        return 255 - value * 255 / ((1 << depth) - 1);
      });
      assert.deepEqual(actual, Array.from({ length: paddedWidth * 3 }, (_, i) =>
        i % paddedWidth < width ? grays[Math.floor(i / paddedWidth) * width + i % paddedWidth]! : 255));
    } finally { await fs.destroy(); }
  });
}
