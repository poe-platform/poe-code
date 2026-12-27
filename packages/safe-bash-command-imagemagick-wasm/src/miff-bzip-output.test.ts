import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// MIFF stores a bzip2 stream in length-prefixed chunks for each frame. Decode
// with the independent host codec so an ImageMagick round trip cannot hide a
// fallback to uncompressed pixels or matching encoder/decoder mistakes.
function checkBzipFrames(bytes: Buffer, frames: Buffer[], depth: number) {
  let offset = 0;
  for (const expected of frames) {
    const end = bytes.indexOf(Buffer.from(':\x1a'), offset);
    assert.ok(end > offset, 'MIFF header terminator');
    const header = bytes.toString('ascii', offset, end);
    assert.match(header, /^id=ImageMagick/);
    assert.match(header, /compression=BZip\b/);
    assert.match(header, new RegExp(`depth=${depth}\\b`));
    assert.match(header, /columns=2\s+rows=2\b/);
    offset = end + 2;
    const chunks: Buffer[] = [];
    while (offset < bytes.length && bytes.toString('ascii', offset, offset + 14) !== 'id=ImageMagick') {
      const length = bytes.readUInt32BE(offset);
      offset += 4;
      assert.ok(length > 0 && offset + length <= bytes.length, 'complete compressed chunk');
      chunks.push(bytes.subarray(offset, offset + length));
      offset += length;
    }
    const compressed = Buffer.concat(chunks);
    assert.equal(compressed.toString('ascii', 0, 3), 'BZh');
    assert.deepEqual(execFileSync('bzip2', ['-dc'], { input: compressed }), expected);
  }
  assert.equal(offset, bytes.length, 'all frames consumed');
}

for (const depth of [8, 16]) for (const format of ['rgb', 'rgba', 'gray', 'cmyk']) {
  for (const pipe of [false, true]) test(`writes exact ${depth}-bit ${format} BZip MIFF through ${pipe ? 'binary streams' : 'files'}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const channels = format === 'gray' ? 1 : format === 'rgb' ? 3 : 4;
    const pixels = Buffer.alloc(4 * channels * depth / 8);
    for (let i = 0; i < 4 * channels; i++) {
      if (depth === 8) pixels[i] = (i * 73) % 256;
      else pixels.writeUInt16BE((i * 7919) % 65536, i * 2);
    }
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    try {
      await writeFuseFile(fs, '/pixels', pixels);
      const result = await createMagickCommand().execute({
        command: 'magick', args: ['-size', '2x2', '-depth', String(depth), '-endian', 'MSB',
          `${format}:${pipe ? '-' : '/pixels'}`, '-compress', 'BZip', pipe ? 'miff:-' : '/out.miff'],
        fs, cwd: '/', env: {}, stdin: toByteSource(pipe ? pixels : ''), signal: AbortSignal.timeout(10000),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).length, 0);
      checkBzipFrames(pipe ? Buffer.concat(stdout) : Buffer.from(await readFuseFile(fs, '/out.miff')), [pixels], depth);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/pixels')), pixels);
    } finally { await fs.destroy(); }
  });
}

for (const depth of [8, 16]) test(`writes both ${depth}-bit RGBA frames in one BZip MIFF stream`, async () => {
  const fs = createMemoryFuseFileSystem();
  const frames = [Buffer.alloc(16 * depth / 8), Buffer.alloc(16 * depth / 8)];
  for (const [frame, pixels] of frames.entries()) for (let i = 0; i < 16; i++) {
    if (depth === 8) pixels[i] = (frame * 127 + i * 31) % 256;
    else pixels.writeUInt16BE((frame * 33001 + i * 3011) % 65536, i * 2);
  }
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    const result = await createMagickCommand().execute({
      command: 'magick', args: ['-size', '2x2', '-depth', String(depth), '-endian', 'MSB', 'rgba:-', '-compress', 'BZip', 'miff:-'],
      fs, cwd: '/', env: {}, stdin: toByteSource(Buffer.concat(frames)), signal: AbortSignal.timeout(10000),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.equal(Buffer.concat(stderr).length, 0);
    checkBzipFrames(Buffer.concat(stdout), frames, depth);
  } finally { await fs.destroy(); }
});

for (const depth of [8, 16]) for (const compression of ['None', 'RLE', 'Zip']) {
  test(`${compression} MIFF retains exact ${depth}-bit RGBA samples`, async () => {
    const fs = createMemoryFuseFileSystem();
    const pixels = Buffer.from(Array.from({ length: 16 * depth / 8 }, (_, i) => (i * 73) % 256));
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const context = { command: 'magick', fs, cwd: '/', env: {}, signal: AbortSignal.timeout(10000),
      stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } } };
    try {
      const encoded = await createMagickCommand().execute({ ...context, stdin: toByteSource(pixels),
        args: ['-size', '2x2', '-depth', String(depth), '-endian', 'MSB', 'rgba:-', '-compress', compression, '/out.miff'] });
      assert.equal(encoded.exitCode, 0, Buffer.concat(stderr).toString());
      const bytes = Buffer.from(await readFuseFile(fs, '/out.miff'));
      assert.match(bytes.toString('ascii', 0, bytes.indexOf(Buffer.from(':\x1a'))), new RegExp(`compression=${compression}\\b`));
      const decoded = await createMagickCommand().execute({ ...context, stdin: toByteSource(''),
        args: ['/out.miff', '-depth', String(depth), '-endian', 'MSB', 'rgba:-'] });
      assert.equal(decoded.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).length, 0);
      assert.deepEqual(Buffer.concat(stdout), pixels);
    } finally { await fs.destroy(); }
  });
}
