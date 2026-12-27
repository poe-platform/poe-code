import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Decode the SGI specification directly, including byte lengths (not sample
// counts) in the row tables and bottom-up, channel-planar storage.
function decode(bytes: Buffer, width: number, height: number, channels: number, depth: number, rle: boolean) {
  const bpc = depth / 8, rows = height * channels;
  assert.equal(bytes.readUInt16BE(0), 474);
  assert.equal(bytes[2], rle ? 1 : 0);
  assert.equal(bytes[3], bpc);
  assert.equal(bytes.readUInt16BE(6), width);
  assert.equal(bytes.readUInt16BE(8), height);
  assert.equal(bytes.readUInt16BE(10), channels);
  const pixels = Buffer.alloc(width * height * channels * bpc);
  const spans: [number, number][] = [];
  let literal = false, repeat = false;
  for (let row = 0; row < rows; row++) {
    const start = rle ? bytes.readUInt32BE(512 + row * 4) : 512 + row * width * bpc;
    const end = start + (rle ? bytes.readUInt32BE(512 + (rows + row) * 4) : width * bpc);
    assert.ok(start >= 512 + (rle ? rows * 8 : 0) && end <= bytes.length);
    assert.equal((end - start) % bpc, 0);
    spans.push([start, end]);
    let offset = start, x = 0;
    const sample = () => {
      assert.ok(offset + bpc <= end, 'complete two-byte samples and packet headers');
      const value = bpc === 2 ? bytes.readUInt16BE(offset) : bytes.readUInt8(offset);
      offset += bpc;
      return value;
    };
    const put = (value: number) => {
      assert.ok(x < width, 'packet does not overrun row');
      const index = (((height - 1 - row % height) * width + x++) * channels + Math.floor(row / height)) * bpc;
      if (bpc === 2) pixels.writeUInt16BE(value, index);
      else pixels[index] = value;
    };
    if (rle) {
      while (true) {
        const control = sample(), count = control & 127;
        assert.ok(control <= 255, 'packet control is a big-endian word');
        if (count === 0) break;
        if (control & 128) {
          literal = true;
          for (let i = 0; i < count; i++) put(sample());
        } else {
          repeat = true;
          const value = sample();
          for (let i = 0; i < count; i++) put(value);
        }
      }
    } else while (offset < end) put(sample());
    assert.equal(x, width);
    assert.equal(offset, end, 'row length includes exactly the terminating packet');
  }
  spans.sort((a, b) => a[0] - b[0]);
  let end = 512 + (rle ? rows * 8 : 0);
  for (const span of spans) {
    assert.equal(span[0], end, 'row tables cover the payload without gaps or overlaps');
    end = span[1];
  }
  assert.equal(end, bytes.length);
  return { pixels, literal, repeat };
}

for (const [depth, compression] of [[16, 'RLE'], [16, 'None'], [8, 'RLE']] as const) {
  for (const [format, channels, type] of [['gray', 1, 'Grayscale'], ['rgb', 3, 'TrueColor'], ['rgba', 4, 'TrueColorAlpha']] as const) {
    for (const pattern of ['literal', 'repeat', 'mixed']) {
      test(`SGI ${depth}-bit ${format} ${compression} preserves ${pattern} packets across boundaries`, async () => {
        const fs = createMemoryFuseFileSystem();
        try {
          for (const width of [1, 2, 127, 128, 129, 257]) {
            const height = 3, bpc = depth / 8;
            const pixels = Buffer.alloc(width * height * channels * bpc);
            for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) for (let c = 0; c < channels; c++) {
              const varying = pattern === 'literal' || (pattern === 'mixed' && x >= 129);
              const value = (17 + y * 137 + c * 1447 + (varying ? x * 71 : 0)) % (depth === 16 ? 65536 : 256);
              const index = ((y * width + x) * channels + c) * bpc;
              if (bpc === 2) pixels.writeUInt16BE(value, index);
              else pixels[index] = value;
            }
            await writeFuseFile(fs, '/input', pixels);
            const stderr: Uint8Array[] = [];
            const result = await createMagickCommand().execute({
              command: 'magick', args: ['-size', `${width}x${height}`, '-depth', String(depth), '-endian', 'MSB',
                `${format}:/input`, '-type', type, '-compress', compression, '/out.sgi'],
              fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
              stdout: { async write() {} }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
            });
            assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
            assert.equal(Buffer.concat(stderr).length, 0);
            const decoded = decode(Buffer.from(await readFuseFile(fs, '/out.sgi')), width, height, channels, depth, compression === 'RLE');
            assert.deepEqual(decoded.pixels, pixels, `width ${width}`);
            if (compression === 'RLE' && width === 257) {
              if (pattern !== 'repeat') assert.ok(decoded.literal, 'literal packets');
              if (pattern !== 'literal') assert.ok(decoded.repeat, 'repeat packets');
            }
            assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input')), pixels);
          }
        } finally { await fs.destroy(); }
      });
    }
  }
}
