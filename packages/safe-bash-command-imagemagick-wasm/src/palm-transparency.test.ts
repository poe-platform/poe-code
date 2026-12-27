import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Reported Palm/Netpbm cases: fixed gray ramps, an 8-bit custom table and
// 257 distinct RGB565 colors. Palm uses one transparent index (version 2),
// or a transparent RGB565 key for direct color. No reference tools at runtime.
const fixtures = [
  { name: 'black/white', colors: [0, 255].map(v => [v, v, v]), depth: 1, key: 0 },
  { name: '4 gray levels', colors: [0, 85, 170, 255].map(v => [v, v, v]), depth: 2, key: 0 },
  { name: '16 gray levels', colors: Array.from({ length: 16 }, (_, i) => [17 * i, 17 * i, 17 * i]), depth: 4, key: 0 },
  { name: 'partial gray ramp', colors: [0, 34, 51].map(v => [v, v, v]), depth: 4, key: 0 },
  { name: 'custom palette', colors: Array.from({ length: 32 }, (_, i) => [(i % 6) * 51, Math.floor(i / 6) * 51, 255]), depth: 8, key: 0 },
  { name: 'direct color', colors: Array.from({ length: 257 }, (_, i) => [Math.round((i % 32) * 255 / 31), Math.round(Math.floor(i / 32) * 255 / 63), Math.round((i % 32) * 255 / 31)]), depth: 16, key: 0 },
];

for (const fixture of fixtures) for (const alpha of [false, true]) {
  for (const compression of ['None', 'RLE', 'Fax']) {
    test(`Palm ${fixture.name} preserves binary alpha=${alpha}, ${compression}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const width = Math.max(33, fixture.colors.length), height = 2;
      const input = Buffer.from(Array.from({ length: width * height }, (_, i) => [
        ...fixture.colors[i % fixture.colors.length]!,
        alpha && i % fixture.colors.length === fixture.key ? 0 : 255,
      ]).flat());
      const execute = async (args: string[], stdin: Uint8Array = new Uint8Array()) => {
        let stderr = '';
        const result = await createMagickCommand().execute({
          command: 'magick', args, fs, cwd: '/', env: {}, stdin: toByteSource(stdin),
          signal: AbortSignal.timeout(8000),
          stdout: { async write() { assert.fail('unexpected stdout'); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.deepEqual({ exitCode: result.exitCode, stderr }, { exitCode: 0, stderr: '' });
      };
      try {
        await writeFuseFile(fs, '/input.rgba', input);
        await execute(['-size', `${width}x${height}`, '-depth', '8', 'rgba:/input.rgba',
          ...(fixture.depth < 16 ? ['-type', 'Palette'] : []),
          '-compress', compression, 'palm:/out.palm']);
        const encoded = Buffer.from(await readFuseFile(fs, '/out.palm'));
        assert.equal(encoded[8], fixture.depth);
        assert.equal(encoded.readUInt16BE(6) & 0x2000, alpha ? 0x2000 : 0, 'transparency flag');
        if (alpha) {
          assert.equal(encoded[9], 2, 'transparency requires version 2');
          if (fixture.depth < 8) {
            const gray = fixture.colors[fixture.key]![0]!;
            assert.equal(encoded[12], ((1 << fixture.depth) - 1) * (255 - gray) / 255);
          } else if (fixture.depth === 8) {
            const count = encoded.readUInt16BE(16);
            const indices = [];
            for (let i = 0; i < count; i++) {
              indices.push(encoded[18 + i * 4]);
            }
            assert.ok(indices.includes(encoded[12]), 'transparent index belongs to the color table');
          }
        }
        for (const mode of ['filename', 'stdin']) {
          await execute([mode === 'filename' ? 'palm:/out.palm' : 'palm:-',
            '-depth', '8', 'rgba:/decoded.rgba'], encoded);
          const actual = Buffer.from(await readFuseFile(fs, '/decoded.rgba'));
          assert.equal(actual.length, input.length);
          for (let i = 0; i < input.length; i += 4) {
            assert.equal(actual[i + 3], input[i + 3], `${mode} alpha at pixel ${i / 4}`);
            if (input[i + 3] === 0) continue;
            for (let channel = 0; channel < 3; channel++) {
              assert.ok(Math.abs(actual[i + channel]! - input[i + channel]!) <= (fixture.depth === 16 ? 1 : 0),
                `${mode} RGB at pixel ${i / 4}, channel ${channel}`);
            }
          }
        }
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.rgba')), input);
      } finally { await fs.destroy(); }
    });
  }
}
