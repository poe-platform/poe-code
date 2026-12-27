import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Netpbm 11.5.2 pnmtopalm/palmtopnm preserve red, red/blue, and the three
// primaries exactly using an 8-bit custom table. Low-depth Palm is grayscale.
// Its partial gray palettes also retain their actual levels, not palette ranks.
const fixtures = [
  { name: 'red', colors: [[255, 0, 0]], depth: 8 },
  { name: 'red/blue', colors: [[255, 0, 0], [0, 0, 255]], depth: 8 },
  { name: 'primaries', colors: [[255, 0, 0], [0, 255, 0], [0, 0, 255]], depth: 8 },
  { name: '16 custom colors', colors: Array.from({ length: 16 }, (_, i) => [17 * i, 13, 231]), depth: 8 },
  { name: 'black/white', colors: [[0, 0, 0], [255, 255, 255]], depth: 1 },
  { name: 'partial 2-bit gray', colors: [85, 170].map(v => [v, v, v]), depth: 2 },
  { name: 'partial 4-bit gray', colors: [17, 34, 51].map(v => [v, v, v]), depth: 4 },
  { name: 'single gray', colors: [[85, 85, 85]], depth: 2 },
  { name: 'custom gray', colors: [18, 36].map(v => [v, v, v]), depth: 8 },
  { name: '4 gray levels', colors: [0, 85, 170, 255].map(v => [v, v, v]), depth: 2 },
  { name: '16 gray levels', colors: Array.from({ length: 16 }, (_, i) => [17 * i, 17 * i, 17 * i]), depth: 4 },
];

for (const fixture of fixtures) for (const palette of [false, true]) {
  for (const [width, compression] of [[7, 'None'], [16, 'None'], [16, 'RLE'], [33, 'Fax']] as const) {
    test(`Palm writes ${fixture.name}, ${width}x3, ${compression}, palette=${palette}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const input = Buffer.from(Array.from({ length: width * 3 }, (_, i) =>
        fixture.colors[i % fixture.colors.length]!).flat());
      const execute = async (args: string[]) => {
        let stderr = '';
        const result = await createMagickCommand().execute({
          command: 'magick', args, fs, cwd: '/', env: {}, stdin: toByteSource(''),
          signal: AbortSignal.timeout(8000),
          stdout: { async write() { assert.fail('unexpected stdout'); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.deepEqual({ exitCode: result.exitCode, stderr }, { exitCode: 0, stderr: '' });
      };
      try {
        await writeFuseFile(fs, '/input.rgb', input);
        await execute(['-size', `${width}x3`, '-depth', '8', 'rgb:/input.rgb',
          ...(palette ? ['-type', 'Palette'] : []), '-compress', compression, 'palm:/out.palm']);
        const encoded = Buffer.from(await readFuseFile(fs, '/out.palm'));
        assert.equal(encoded.readUInt16BE(0), width);
        assert.equal(encoded.readUInt16BE(2), 3);
        assert.equal(encoded[8], fixture.depth);
        assert.equal(encoded[13], compression === 'None' ? 255 : compression === 'RLE' ? 1 : 0);
        assert.equal(encoded.readUInt16BE(6) & 0x8000, compression === 'None' ? 0 : 0x8000);
        let offset = 16;
        const colors = new Map<number, number[]>();
        if (fixture.depth === 8) {
          assert.equal(encoded.readUInt16BE(6) & 0x4000, 0x4000);
          const count = encoded.readUInt16BE(offset);
          offset += 2;
          assert.equal(count, fixture.colors.length);
          for (let i = 0; i < count; i++, offset += 4) {
            colors.set(encoded[offset]!, [...encoded.subarray(offset + 1, offset + 4)]);
          }
          assert.deepEqual([...colors.values()].sort(), [...fixture.colors].sort());
        }
        // Inspect the encoded uncompressed pixels independently of the reader.
        if (compression === 'None') {
          const stride = encoded.readUInt16BE(4), depth = fixture.depth;
          const actual = Array.from({ length: width * 3 }, (_, i) => {
            const x = i % width, y = Math.floor(i / width);
            const value = (encoded[offset + y * stride + (x * depth >> 3)]! >>
              (8 - depth - x * depth % 8)) & ((1 << depth) - 1);
            return depth === 8 ? colors.get(value)! : Array(3).fill(255 - value * 255 / ((1 << depth) - 1));
          }).flat();
          assert.deepEqual(Buffer.from(actual), input);
        }
        await execute(['palm:/out.palm', '-depth', '8', 'rgb:/decoded.rgb']);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/decoded.rgb')), input);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.rgb')), input);
      } finally { await fs.destroy(); }
    });
  }
}
