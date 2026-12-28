import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { toByteSource } from 'safe-bash-contracts';
import { createVipsCommands, preloadVipsWasm } from './index.js';

// Recorded 13×7 asymmetric JPEG. All variants retain identical encoded pixels.
const jpeg = await readFile(new URL('./fixtures/orientation.jpg', import.meta.url));
const commands = createVipsCommands();
before(() => preloadVipsWasm(new URL('../dist/runtime/', import.meta.url)));

function orientedJpeg(orientation: number, bigEndian = false) {
  // APP1, Exif signature, TIFF header, one IFD0 SHORT Orientation, no next IFD.
  const exif = Buffer.from(bigEndian
    ? 'ffe100224578696600004d4d002a00000008000101120003000000010000000000000000'
    : 'ffe1002245786966000049492a0008000000010012010300010000000000000000000000', 'hex');
  if (bigEndian) exif.writeUInt16BE(orientation, 28);
  else exif.writeUInt16LE(orientation, 28);
  return Buffer.concat([jpeg.subarray(0, 2), exif, jpeg.subarray(2)]);
}

async function run(name: string, args: string[], fs: ReturnType<typeof createMemoryFuseFileSystem>) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  let reserved = 0;
  const result = await commands.find(command => command.name === name)!.execute({
    command: name, args, fs, cwd: '/', env: {}, stdin: toByteSource(''),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    signal: AbortSignal.timeout(10000),
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
  });
  assert.equal(reserved, 0);
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

async function image(fs: ReturnType<typeof createMemoryFuseFileSystem>, filename: string) {
  const header = await run('vipsheader', ['-a', filename], fs);
  assert.equal(header.exitCode, 0, header.stderr);
  const width = Number(/^width: (\d+)$/m.exec(header.stdout)![1]);
  const height = Number(/^height: (\d+)$/m.exec(header.stdout)![1]);
  assert.match(header.stdout, /^bands: 3$/m);
  const raw = await run('vips', ['rawsave', filename, '/pixels.bin'], fs);
  assert.equal(raw.exitCode, 0, raw.stderr);
  return { width, height, pixels: Buffer.from(await readFuseFile(fs, '/pixels.bin')) };
}

function orient(input: Awaited<ReturnType<typeof image>>, orientation: number) {
  const { width, height, pixels } = input;
  const output = { width: orientation >= 5 ? height : width, height: orientation >= 5 ? width : height, pixels: Buffer.alloc(pixels.length) };
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const [dx, dy] = ([
      [x, y], [width - 1 - x, y], [width - 1 - x, height - 1 - y], [x, height - 1 - y],
      [y, x], [height - 1 - y, x], [height - 1 - y, width - 1 - x], [y, width - 1 - x],
    ] as const)[orientation - 1]!;
    pixels.copy(output.pixels, (dy * output.width + dx) * 3, (y * width + x) * 3, (y * width + x + 1) * 3);
  }
  return output;
}

test('JPEG EXIF orientation controls metadata, thumbnails and autorot', async t => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/base.jpg', jpeg);
    const thumbnail = await run('vipsthumbnail', ['/base.jpg', '--size=8x8', '--output=/baseline.png'], fs);
    assert.equal(thumbnail.exitCode, 0, thumbnail.stderr);
    const full = await image(fs, '/base.jpg');
    const small = await image(fs, '/baseline.png');
    assert.equal(full.width, 13);
    assert.equal(full.height, 7);
    assert.equal(small.width, 8);
    assert.equal(small.height, 4);

    for (const orientation of [0, 1, 2, 3, 4, 5, 6, 7, 8]) {
      await writeFuseFile(fs, '/input.jpg', orientation ? orientedJpeg(orientation) : jpeg);
      await t.test(`orientation ${orientation || 'absent'} metadata`, async () => {
        for (const bigEndian of [false, true]) {
          await writeFuseFile(fs, '/metadata.jpg', orientation ? orientedJpeg(orientation, bigEndian) : jpeg);
          const result = await run('vipsheader', ['-f', 'orientation', '/metadata.jpg'], fs);
          assert.equal(result.exitCode, orientation ? 0 : 1, result.stderr);
          assert.equal(result.stdout, orientation ? orientation + '\n' : '');
        }
      });
      for (const operation of ['thumbnail', 'autorot', 'no-rotate']) {
        await t.test(`orientation ${orientation || 'absent'} ${operation}`, async () => {
          const result = operation === 'autorot'
            ? await run('vips', ['autorot', '/input.jpg', '/output.png'], fs)
            : await run('vipsthumbnail', ['/input.jpg', '--size=8x8', '--output=/output.png', ...(operation === 'no-rotate' ? ['--no-rotate'] : [])], fs);
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stderr, '');
          assert.deepEqual(await image(fs, '/output.png'), orient(operation === 'autorot' ? full : small, operation === 'no-rotate' ? 1 : orientation || 1));
        });
      }
    }
  } finally { await fs.destroy(); }
});
