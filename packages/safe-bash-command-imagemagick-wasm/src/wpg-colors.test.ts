import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { createBytePipe, toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Decode the stored palette and level-1 RLE independently of ImageMagick so a
// matching reader/writer mistake cannot conceal lost colors.
function storedPixels(bytes: Buffer, width: number, height: number) {
  assert.equal(bytes.readUInt32LE(0), 0x435057ff);
  assert.equal(bytes[10], 1);
  let offset = bytes.readUInt32LE(4);
  const palette: Buffer[] = [];
  while (offset < bytes.length) {
    const type = bytes.readUInt8(offset++);
    let length = bytes.readUInt8(offset++);
    if (length === 255) {
      length = bytes.readUInt16LE(offset);
      offset += 2;
      if (length >= 0x8000) {
        length = (length & 0x7fff) * 65536 + bytes.readUInt16LE(offset);
        offset += 2;
      }
    }
    const end = offset + length;
    assert.ok(end <= bytes.length);
    if (type === 14) {
      const first = bytes.readUInt16LE(offset), last = bytes.readUInt16LE(offset + 2);
      offset += 4;
      for (let i = first; i < last; i++, offset += 3) palette[i] = bytes.subarray(offset, offset + 3);
      assert.equal(offset, end);
    }
    if (type === 11) {
      assert.equal(bytes.readUInt16LE(offset), width);
      assert.equal(bytes.readUInt16LE(offset + 2), height);
      const depth = bytes.readUInt16LE(offset + 4);
      assert.ok([1, 4, 8].includes(depth));
      offset += 10;
      const stride = Math.ceil(width * depth / 8), raster: number[] = [];
      while (offset < end && raster.length < stride * height) {
        const token = bytes.readUInt8(offset++), count = token & 127;
        if (token >= 128) {
          const value = bytes.readUInt8(offset++);
          raster.push(...Array<number>(count || value).fill(count ? value : 255));
        } else if (count) {
          raster.push(...bytes.subarray(offset, offset + count));
          offset += count;
        } else {
          const repeats = bytes.readUInt8(offset++);
          assert.equal(raster.length % stride, 0);
          assert.ok(raster.length >= stride);
          const row = raster.slice(-stride);
          for (let i = 0; i < repeats; i++) raster.push(...row);
        }
      }
      assert.equal(offset, end);
      assert.equal(raster.length, stride * height);
      const pixels = Buffer.alloc(width * height * 4);
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const bit = x * depth;
        const index = (raster[y * stride + (bit >> 3)]! >> (8 - depth - bit % 8)) & ((1 << depth) - 1);
        const color = depth === 1 ? [index * 255, index * 255, index * 255] : palette[index]!;
        pixels.set([...color, 255], (y * width + x) * 4);
      }
      return { pixels, depth };
    }
    offset = end;
  }
  assert.fail('missing WPG bitmap');
}

const profiles = [
  ['red-blue', [[255, 0, 0], [0, 0, 255]], 4],
  ['black-green', [[0, 0, 0], [0, 255, 0]], 4],
  ['gray-pair', [[64, 64, 64], [192, 192, 192]], 4],
  ['solid-red', [[255, 0, 0]], 4],
  ['solid-gray', [[64, 64, 64]], 4],
  ['black-white', [[0, 0, 0], [255, 255, 255]], 1],
  ['solid-black', [[0, 0, 0]], 1],
  ['solid-white', [[255, 255, 255]], 1],
  ['three-color', [[255, 0, 0], [0, 255, 0], [0, 0, 255]], 4],
] as const;

for (const [width, height] of [[8, 1], [17, 3]] as const) {
  for (const [name, colors, depth] of profiles) {
    test(`WPG ${name} ${width}x${height} preserves stored and decoded pixels`, async () => {
      const fs = createMemoryFuseFileSystem();
      const pixels = Buffer.from(Array.from({ length: width * height }, (_, i) =>
        [...colors[(i + Math.floor(i / width)) % colors.length]!, 255]).flat());
      const signal = AbortSignal.timeout(10000);
      const pipe = createBytePipe({ signal, highWaterMark: 32 });
      let stderr = '';
      const context = { command: 'magick', fs, cwd: '/', env: {}, signal,
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
      const silent = { async write() { assert.fail('unexpected stdout'); } };
      const encode = ['-size', `${width}x${height}`, '-depth', '8', 'rgba:/source.rgba'];
      try {
        await writeFuseFile(fs, '/source.rgba', pixels);
        await writeFuseFile(fs, '/encoded.wpg', Buffer.from('sentinel'));
        const written = await createMagickCommand().execute({ ...context,
          args: [...encode, 'wpg:/encoded.wpg'], stdin: toByteSource(''), stdout: silent });
        assert.equal(written.exitCode, 0, stderr);
        assert.equal(stderr, '');
        const encoded = Buffer.from(await readFuseFile(fs, '/encoded.wpg'));
        assert.deepEqual(storedPixels(encoded, width, height), { pixels, depth });
        for (const mode of ['filename', 'stdin', 'pipeline']) {
          await writeFuseFile(fs, '/decoded.rgba', Buffer.from('sentinel'));
          const decode = () => createMagickCommand().execute({ ...context,
            args: [mode === 'filename' ? 'wpg:/encoded.wpg' : 'wpg:-', '-depth', '8', 'rgba:/decoded.rgba'],
            stdin: mode === 'pipeline' ? pipe.readable : toByteSource(mode === 'stdin' ? encoded : ''),
            stdout: silent });
          const results = mode === 'pipeline' ? await Promise.all([
            Promise.resolve(createMagickCommand().execute({ ...context,
              args: [...encode, 'wpg:-'], stdin: toByteSource(''), stdout: pipe.writable,
            })).finally(() => pipe.close()), decode(),
          ]) : [await decode()];
          assert.deepEqual(results.map(result => result.exitCode), mode === 'pipeline' ? [0, 0] : [0], stderr);
          assert.equal(stderr, '');
          assert.deepEqual(Buffer.from(await readFuseFile(fs, '/decoded.rgba')), pixels, mode);
          assert.deepEqual(Buffer.from(await readFuseFile(fs, '/source.rgba')), pixels);
          assert.deepEqual(Buffer.from(await readFuseFile(fs, '/encoded.wpg')), encoded);
        }
      } finally {
        await pipe.abort();
        await fs.destroy();
      }
    });
  }
}
