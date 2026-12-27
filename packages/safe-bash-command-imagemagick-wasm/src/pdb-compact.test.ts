import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// ImageViewer header and small rasters checked with Netpbm 11.5.2 pdbimgtopam.
// The 160x160 raster was produced by pamtopdbimg from a 16x3 checkerboard;
// the remaining pixels are white. RLE counts span rows and encode up to 128 bytes.
const header = Buffer.from(
  '4175646974000000000000000000000000000000000000000000000000000000' +
  '00000000d144ae06d144ae060000000000000000000000000000000076494d47' +
  '566965770000000000000000000100000056406f800041756469740000000000' +
  '0000000000000000000000000000000000000000000000ff0000000000000000' +
  '0000000000000000ffffffff00100003', 'hex');

const fixtures = [
  { depth: 1, rle: false, width: 16, height: 3, raster: 'aaaaaaaaaaaa' },
  { depth: 1, rle: true, width: 16, height: 3, raster: '85aa' },
  { depth: 2, rle: false, width: 16, height: 3, raster: 'e4e4e4e44e4e4e4ee4e4e4e4' },
  { depth: 2, rle: true, width: 16, height: 3, raster: '83e4834e83e4' },
  { depth: 4, rle: false, width: 16, height: 3,
    raster: 'fedcba9876543210dcba9876543210feba9876543210fedc' },
  { depth: 4, rle: true, width: 16, height: 3,
    raster: '00fe00dc00ba0098007600540032001000dc00ba0098007600540032001000fe00ba0098007600540032001000fe00dc' },
  { depth: 1, rle: true, width: 160, height: 160,
    raster: '81aa910081aa910081aa' + 'ff00'.repeat(24) + 'd500' },
  // 512 rows in a complete 160-byte file: height is not an encoded size bound.
  { depth: 1, rle: true, width: 16, height: 512, raster: 'ffff'.repeat(8) },
];

for (const fixture of fixtures) {
  const { depth, rle, width, height, raster } = fixture;
  const input = Buffer.concat([header, Buffer.from(raster, 'hex')]);
  input[118] = rle ? 1 : 0;
  input[119] = depth === 1 ? 255 : depth === 2 ? 0 : 2;
  input.writeUInt16BE(width, 140);
  input.writeUInt16BE(height, 142);
  const pixels = Buffer.from(Array.from({ length: width * height }, (_, i) => {
    const x = i % width, y = Math.floor(i / width), max = (1 << depth) - 1;
    const value = height === 512 ? 0 : x >= 16 || y >= 3 ? 255 : ((x + 2 * y) % (max + 1)) * 255 / max;
    return [value, value, value, 255];
  }).flat());
  const name = `${depth}-bit ${width}x${height} ${rle ? 'RLE' : 'uncompressed'}`;

  for (const padding of [false, true]) {
    test(`PDB ${name}, ${padding ? 'padded' : 'compact'}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const source = padding ? Buffer.concat([input, Buffer.alloc(Math.max(0, 400 - input.length))]) : input;
      let stderr = '';
      try {
        await writeFuseFile(fs, '/input.pdb', source);
        const result = await createMagickCommand().execute({
          command: 'magick', args: ['pdb:/input.pdb', '-format', '%w,%h',
            '-write', 'info:/dimensions', '-depth', '8', 'rgba:/out.rgba'],
          fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
          stdout: { async write() { assert.fail('unexpected stdout'); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.deepEqual({ exitCode: result.exitCode, stderr }, { exitCode: 0, stderr: '' });
        assert.equal(Buffer.from(await readFuseFile(fs, '/dimensions')).toString(), `${width},${height}`);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.rgba')), pixels);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.pdb')), source);
      } finally { await fs.destroy(); }
    });
  }

  test(`PDB ${name} rejects a truncated payload`, async () => {
    const fs = createMemoryFuseFileSystem();
    const source = input.subarray(0, input.length - 1);
    let stderr = '';
    try {
      await writeFuseFile(fs, '/input.pdb', source);
      const result = await createMagickCommand().execute({
        command: 'magick', args: ['pdb:/input.pdb', '-depth', '8', 'rgba:/out.rgba'],
        fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
        stdout: { async write() { assert.fail('unexpected stdout'); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.notEqual(result.exitCode, 0);
      assert.match(stderr, /insufficient image data|RLEDecoderError/i);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.pdb')), source);
    } finally { await fs.destroy(); }
  });
}
