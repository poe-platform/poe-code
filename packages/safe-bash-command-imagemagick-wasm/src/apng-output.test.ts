import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { crc32, inflateSync } from 'node:zlib';
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Decode the PNG scanlines independently of ImageMagick, including all five
// filters. Each APNG frame uses the full canvas with SOURCE blending.
function checkAnimation(bytes: Buffer, colors: number[][], plays: number, delay = 0.2) {
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  const frames: Buffer[][] = [];
  let sequence = 0, ended = false, animation = false;
  for (let offset = 8; offset < bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    assert.equal(bytes.readUInt32BE(offset + 8 + length), crc32(bytes.subarray(offset + 4, offset + 8 + length)), type);
    if (type === 'IHDR') {
      assert.equal(data.readUInt32BE(0), 2);
      assert.equal(data.readUInt32BE(4), 2);
      assert.deepEqual([...data.subarray(8)], [8, 6, 0, 0, 0]);
    } else if (type === 'acTL') {
      assert.equal(animation, false);
      animation = true;
      assert.equal(data.readUInt32BE(0), colors.length);
      assert.equal(data.readUInt32BE(4), plays);
    } else if (type === 'fcTL') {
      assert.equal(animation, true);
      assert.equal(data.readUInt32BE(0), sequence++);
      assert.equal(data.readUInt32BE(4), 2);
      assert.equal(data.readUInt32BE(8), 2);
      assert.equal(data.readUInt32BE(12), 0);
      assert.equal(data.readUInt32BE(16), 0);
      assert.equal(data.readUInt16BE(20) / data.readUInt16BE(22), delay);
      assert.deepEqual([...data.subarray(24)], [0, 0]);
      frames.push([]);
    } else if (type === 'IDAT') {
      assert.equal(frames.length, 1);
      frames[0]!.push(data);
    } else if (type === 'fdAT') {
      assert.ok(frames.length > 1);
      assert.equal(data.readUInt32BE(0), sequence++);
      frames.at(-1)!.push(data.subarray(4));
    } else if (type === 'IEND') {
      assert.equal(length, 0);
      assert.equal(offset + 12, bytes.length);
      ended = true;
    }
    offset += length + 12;
  }
  assert.equal(ended, true);
  assert.equal(frames.length, colors.length);
  for (const [index, parts] of frames.entries()) {
    const raw = inflateSync(Buffer.concat(parts));
    assert.equal(raw.length, 18);
    const pixels = Buffer.alloc(16);
    for (let y = 0; y < 2; y++) {
      const filter = raw[y * 9]!;
      assert.ok(filter <= 4);
      for (let x = 0; x < 8; x++) {
        const left = x >= 4 ? pixels[y * 8 + x - 4]! : 0;
        const up = y ? pixels[x]! : 0;
        const corner = y && x >= 4 ? pixels[x - 4]! : 0;
        const p = left + up - corner;
        const pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - corner);
        const predictor = [0, left, up, Math.floor((left + up) / 2), pa <= pb && pa <= pc ? left : pb <= pc ? up : corner][filter]!;
        pixels[y * 8 + x] = raw[y * 9 + x + 1]! + predictor;
      }
    }
    assert.deepEqual([...pixels], Array.from({ length: 4 }, () => colors[index]!).flat());
  }
}

const colors = [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255]];
const input = ['-size', '2x2', '-delay', '20', 'xc:red', '-delay', '40', 'xc:lime', '-delay', '20', 'xc:blue'];

for (const [delay, seconds] of [['65535x1', 65535], ['65536x1', 65535], ['1x65536', 1 / 65535]] as const) {
  test(`APNG delay ${delay} respects the unsigned-short boundary`, async () => {
    const fs = createMemoryFuseFileSystem();
    const stdout: Uint8Array[] = [];
    let stderr = '';
    try {
      const result = await createMagickCommand().execute({
        command: 'magick', args: ['-size', '2x2', '-delay', delay, 'xc:red', '-loop', '0', 'APNG:-'],
        fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      checkAnimation(Buffer.concat(stdout), colors.slice(0, 1), 0, seconds);
    } finally { await fs.destroy(); }
  });
}

for (const output of ['APNG:/out', '/out.apng', '/out.APNG', 'APNG:-']) {
  for (const count of [1, 3]) for (const plays of [0, 2]) test(`writes one ${count}-frame APNG to ${output}, plays=${plays}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const path = output.replace('APNG:', '');
    try {
      if (path !== '-') await writeFuseFile(fs, path, new TextEncoder().encode('saved'));
      const result = await createMagickCommand().execute({
        command: 'magick', args: [...(count === 1 ? input.slice(0, 5) : input), '-loop', String(plays), output], fs, cwd: '/', env: {},
        stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).length, 0);
      checkAnimation(path === '-' ? Buffer.concat(stdout) : Buffer.from(await readFuseFile(fs, path)), colors.slice(0, count), plays);
      assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry => new TextDecoder().decode(entry.name)), path === '-' ? [] : [path.slice(1)]);
    } finally { await fs.destroy(); }
  });
}

test('intermediate APNG writes preserve the image list and observe subsequent operations', async () => {
  const fs = createMemoryFuseFileSystem();
  let stderr = '';
  try {
    const result = await createMagickCommand().execute({
      command: 'magick', args: [...input, '-loop', '2', '-write', 'APNG:/first', '-reverse', '-write', '/second.apng', 'null:'],
      fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
      stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, '');
    checkAnimation(Buffer.from(await readFuseFile(fs, '/first')), colors, 2);
    checkAnimation(Buffer.from(await readFuseFile(fs, '/second.apng')), [...colors].reverse(), 2);
    assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry => new TextDecoder().decode(entry.name)).sort(), ['first', 'second.apng']);
  } finally { await fs.destroy(); }
});

test('failed conversion after an intermediate APNG write preserves the destination', async () => {
  const fs = createMemoryFuseFileSystem();
  const sentinel = new TextEncoder().encode('saved');
  let stderr = '';
  try {
    await writeFuseFile(fs, '/out.apng', sentinel);
    const result = await createMagickCommand().execute({
      command: 'magick', args: [...input, '-write', '/out.apng', '/missing.png', 'null:'],
      fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
      stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.notEqual(result.exitCode, 0);
    assert.match(stderr, /unable to open image '\/missing.png'/);
    assert.deepEqual(await readFuseFile(fs, '/out.apng'), sentinel);
    assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry => new TextDecoder().decode(entry.name)), ['out.apng']);
  } finally { await fs.destroy(); }
});

test('APNG output obeys file limits and releases memory reservations', async () => {
  const fs = createMemoryFuseFileSystem();
  const sentinel = new TextEncoder().encode('saved');
  let stderr = '', reserved = 0;
  try {
    await writeFuseFile(fs, '/out.apng', sentinel);
    const result = await createMagickCommand({ limits: { maxFileBytes: 64 } }).execute({
      command: 'magick', args: [...input, '/out.apng'],
      fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
      stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
    });
    assert.equal(result.exitCode, 1, stderr);
    assert.match(stderr, /limit/);
    assert.deepEqual(await readFuseFile(fs, '/out.apng'), sentinel);
    assert.equal(reserved, 0);
  } finally { await fs.destroy(); }
});
