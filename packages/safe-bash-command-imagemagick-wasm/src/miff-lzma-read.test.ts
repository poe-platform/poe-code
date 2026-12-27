import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/miff-lzma-read.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

for (const corrupt of [false, true]) test(`MIFF ${corrupt ? 'rejects corrupt' : 'consumes'} LZMA footer chunks before the next frame`, async () => {
  const fs = createMemoryFuseFileSystem();
  const fixture = fixtures.find(fixture => fixture.name === 'int16-None')!;
  const raw = Buffer.from(fixture.input, 'base64');
  const boundary = raw.indexOf(Buffer.from('\f\n:\x1a')) + 4;
  const header = Buffer.from(raw.subarray(0, boundary).toString().replace('compression=None', 'compression=LZMA'));
  const compressed = execFileSync('xz', ['-c'], { input: raw.subarray(boundary) });
  if (corrupt) compressed[compressed.length - 1] = compressed[compressed.length - 1]! ^ 0xff;
  // Independent xz encoding split into small MIFF chunks leaves the stream footer
  // after the final pixel row. Neither frame depends on the command's writer.
  const chunks = [];
  for (let offset = 0; offset < compressed.length; offset += 8) {
    const bytes = compressed.subarray(offset, offset + 8);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(bytes.length);
    chunks.push(length, bytes);
  }
  const frame = Buffer.concat([header, ...chunks]);
  const input = Buffer.concat([frame, frame]);
  const sentinel = Buffer.from('preserve existing output');
  try {
    await writeFuseFile(fs, '/in.miff', input);
    await writeFuseFile(fs, '/out.raw', sentinel);
    let stderr = '';
    const result = await createMagickCommand().execute({
      command: 'magick', args: ['/in.miff', '-depth', '16', '-endian', 'MSB', 'rgba:/out.raw'],
      fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    if (corrupt) {
      assert.notEqual(result.exitCode, 0, stderr);
      assert.match(stderr, /unable to read image data/i);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.raw')), sentinel);
    } else {
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      assert.equal(Buffer.from(await readFuseFile(fs, '/out.raw')).toString('hex'), fixture.pixels.repeat(2));
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.miff')), input);
  } finally { await fs.destroy(); }
});

// Native ImageMagick 7.1.2-38 Q16-HDRI encoded authored RGBA samples.
// Integer expectations preserve all 16 bits; floats include negative and >1 values.
for (const fixture of fixtures) test(`MIFF reads exact ${fixture.name} RGBA samples`, async () => {
  const fs = createMemoryFuseFileSystem();
  const input = Buffer.from(fixture.input, 'base64');
  try {
    await writeFuseFile(fs, '/in.miff', input);
    await writeFuseFile(fs, '/out.raw', Buffer.from('sentinel'));
    let stderr = '';
    const result = await createMagickCommand().execute({
      command: 'magick', args: ['/in.miff', '-depth', fixture.floating ? '32' : '16',
        ...(fixture.floating ? ['-define', 'quantum:format=floating-point'] : []),
        '-endian', 'MSB', 'rgba:/out.raw'],
      fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, '');
    assert.equal(Buffer.from(await readFuseFile(fs, '/out.raw')).toString('hex'), fixture.pixels);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.miff')), input);
  } finally { await fs.destroy(); }
});

for (const compression of ['LZMA', 'JPEG']) test(`MIFF rejects invalid ${compression} data without replacing output`, async () => {
  const fs = createMemoryFuseFileSystem();
  const fixture = fixtures.find(fixture => fixture.name === 'int8-LZMA')!;
  const input = Buffer.from(fixture.input, 'base64');
  const boundary = input.indexOf(Buffer.from('\f\n:\x1a')) + 4;
  // JPEG is a known compression enum with no MIFF decoder. LZMA has an invalid stream header.
  const corrupt = compression === 'LZMA' ? Buffer.from(input) : Buffer.concat([
    Buffer.from(input.subarray(0, boundary).toString().replace('compression=LZMA', 'compression=JPEG')),
    input.subarray(boundary),
  ]);
  if (compression === 'LZMA') corrupt.fill(0, boundary + 4, boundary + 10);
  const sentinel = Buffer.from('preserve existing output');
  try {
    await writeFuseFile(fs, '/in.miff', corrupt);
    await writeFuseFile(fs, '/out.raw', sentinel);
    let stderr = '';
    const result = await createMagickCommand().execute({
      command: 'magick', args: ['/in.miff', '-depth', '16', '-endian', 'MSB', 'rgba:/out.raw'],
      fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.notEqual(result.exitCode, 0, stderr);
    assert.match(stderr, compression === 'JPEG' ? /compression|delegate/i : /unable to read image data|corrupt|compress/i);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.raw')), sentinel);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.miff')), corrupt);
  } finally { await fs.destroy(); }
});
