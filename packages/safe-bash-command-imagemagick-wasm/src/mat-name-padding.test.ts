import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

function words(...values: number[]): Buffer {
  const bytes = Buffer.alloc(values.length * 4);
  values.forEach((value, index) => bytes.writeUInt32LE(value, index * 4));
  return bytes;
}

// MAT5 regular elements have eight-byte tags and eight-byte-aligned payloads.
// Compact elements instead store their length in the tag and four payload bytes.
function element(type: number, bytes: Buffer): Buffer {
  return Buffer.concat([words(type, bytes.length), bytes, Buffer.alloc((8 - bytes.length % 8) % 8)]);
}

for (const channels of [1, 3]) for (const compressed of [false, true]) {
  const expected = Buffer.alloc(5 * 3 * 4);
  const samples = Buffer.alloc(5 * 3 * channels);
  for (let y = 0; y < 3; y++) for (let x = 0; x < 5; x++) {
    for (let c = 0; c < 3; c++) {
      const value = (17 + (y * 5 + x) * 37 + (channels === 3 ? c * 61 : 0)) % 256;
      expected[(y * 5 + x) * 4 + c] = value;
      // MATLAB stores columns first, then color planes.
      if (c < channels) samples[c * 15 + x * 3 + y] = value;
    }
    expected[(y * 5 + x) * 4 + 3] = 255;
  }
  for (const compact of [false, true]) {
    const lengths = compact ? [1, 2, 3, 4] : [1, 4, 5, 7, 8, 9, 11, 12, 15, 16, 17, 24];
    for (const length of lengths) for (const stdin of [false, true]) {
      test(`MAT5 ${channels === 1 ? 'gray' : 'RGB'} ${compressed ? 'compressed' : 'uncompressed'} ${compact ? 'compact' : 'regular'} name ${length} via ${stdin ? 'stdin' : 'file'}`, async () => {
        const name = Buffer.alloc(length, 'x');
        const matrix = element(14, Buffer.concat([
          element(6, words(9, 0)), // miUINT32 array flags: mxUINT8_CLASS
          element(5, channels === 1 ? words(3, 5) : words(3, 5, 3)),
          compact ? Buffer.concat([words((length << 16) | 1), name, Buffer.alloc(4 - length)]) : element(1, name),
          element(2, samples), // miUINT8 numeric data, always a regular element
        ]));
        const header = Buffer.alloc(128);
        header.fill(' ', 0, 116);
        header.write('MATLAB 5.0 MAT-file');
        header.writeUInt16LE(0x100, 124);
        header.write('IM', 126);
        const payload = compressed ? deflateSync(matrix) : matrix;
        // The compressed outer element does not have trailing alignment bytes.
        const input = Buffer.concat([header, ...(compressed ? [words(15, payload.length)] : []), payload]);
        const fs = createMemoryFuseFileSystem();
        try {
          await writeFuseFile(fs, '/in.mat', input);
          let stdout = '', stderr = '';
          const result = await createMagickCommand().execute({
            command: 'magick',
            args: [stdin ? 'mat:-' : '/in.mat', '-format', '%wx%h', '-write', 'info:-', '-depth', '8', 'rgba:/out.raw'],
            fs, cwd: '/', env: {}, stdin: toByteSource(stdin ? input : ''),
            signal: AbortSignal.timeout(10000),
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.mat')), input);
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(stderr, '');
          assert.equal(stdout, '5x3');
          assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.raw')), expected);
        } finally { await fs.destroy(); }
      });
    }
  }
}
