import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Parse MAT5 tags independently of ImageMagick, including the compact name tag.
function matrix(bytes: Buffer) {
  assert.equal(bytes.subarray(0, 6).toString(), 'MATLAB');
  assert.equal(bytes.subarray(126, 128).toString(), 'IM');
  function element(offset: number, end: number) {
    assert.ok(offset + 8 <= end, 'complete element header');
    const tag = bytes.readUInt32LE(offset), small = tag >>> 16;
    const size = small || bytes.readUInt32LE(offset + 4);
    const start = offset + (small ? 4 : 8);
    const next = small ? offset + 8 : start + Math.ceil(size / 8) * 8;
    assert.ok(small <= 4 && next <= end, 'declared element fits in its parent');
    return { type: small ? tag & 65535 : tag, data: bytes.subarray(start, start + size), next };
  }
  const outer = element(128, bytes.length);
  assert.equal(outer.type, 14);
  assert.equal(outer.next, bytes.length);
  const parts = [];
  for (let offset = 136; offset < bytes.length;) {
    const part = element(offset, bytes.length);
    parts.push(part);
    offset = part.next;
  }
  assert.deepEqual(parts.map(part => part.type), [6, 5, 1, 2]);
  assert.ok(parts[1] && parts[3]);
  const dimensions = parts[1].data;
  return {
    shape: Array.from({ length: dimensions.length / 4 }, (_, i) => dimensions.readInt32LE(i * 4)),
    pixels: parts[3].data,
  };
}

for (const [width, height] of [[2, 3], [3, 2], [1, 3], [3, 1], [1, 1], [4, 4], [7, 7]] as const) {
  for (const [format, channels] of [['gray', 1], ['rgb', 3]] as const) for (const stream of [false, true]) {
    test(`MAT ${width}x${height} ${format} writes complete ${stream ? 'stdout' : 'file'} pixels`, async () => {
      const fs = createMemoryFuseFileSystem();
      const input = Buffer.alloc(width * height * channels);
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) for (let c = 0; c < channels; c++) {
        input[(y * width + x) * channels + c] = (17 + x * 31 + y * 47 + c * 61) % 256;
      }
      async function run(args: string[]) {
        const stdout: Buffer[] = [], stderr: Buffer[] = [];
        const result = await createMagickCommand().execute({
          command: 'magick', args, fs, cwd: '/', env: {}, stdin: toByteSource(''),
          signal: AbortSignal.timeout(10000),
          stdout: { async write(bytes) { stdout.push(Buffer.from(bytes)); } },
          stderr: { async write(bytes) { stderr.push(Buffer.from(bytes)); } },
        });
        assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
        assert.equal(Buffer.concat(stderr).length, 0);
        return Buffer.concat(stdout);
      }
      try {
        await writeFuseFile(fs, '/input.raw', input);
        const stdout = await run(['-size', `${width}x${height}`, '-depth', '8', `${format}:/input.raw`,
          stream ? 'mat:-' : '/output.mat']);
        const output = stream ? stdout : Buffer.from(await readFuseFile(fs, '/output.mat'));
        if (stream) await writeFuseFile(fs, '/output.mat', output);
        else assert.equal(stdout.length, 0);
        const decoded = matrix(output), expected = [];
        for (let c = 0; c < channels; c++) for (let x = 0; x < width; x++) for (let y = 0; y < height; y++) {
          expected.push(input.readUInt8((y * width + x) * channels + c));
        }
        assert.deepEqual(decoded.shape, channels === 1 ? [height, width] : [height, width, channels]);
        assert.deepEqual(decoded.pixels, Buffer.from(expected), 'column-major channel planes');
        await writeFuseFile(fs, '/readback.raw', Buffer.from('fresh sentinel'));
        await run(['/output.mat', '-depth', '8', `${format}:/readback.raw`]);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/readback.raw')), input);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.raw')), input);
      } finally { await fs.destroy(); }
    });
  }
}
