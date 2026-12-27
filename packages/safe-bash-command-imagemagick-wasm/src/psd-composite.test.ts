import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/psd-composite.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

async function decode(input: Buffer, extension: string, depth: number, selector: string, expected?: Buffer) {
  const fs = createMemoryFuseFileSystem();
  const sentinel = Buffer.from('preserve existing output');
  try {
    await writeFuseFile(fs, '/in.' + extension, input);
    await writeFuseFile(fs, '/out.raw', sentinel);
    let stderr = '';
    const result = await createMagickCommand().execute({
      command: 'magick', args: ['/in.' + extension + selector, '-depth', String(depth), '-endian', 'MSB', 'rgba:/out.raw'],
      fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    if (expected) {
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.raw')), expected);
    } else {
      assert.notEqual(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.raw')), sentinel);
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.' + extension)), input);
  } finally { await fs.destroy(); }
}

// Authored PSD/PSB samples independently decoded with psd-tools 1.29.0.
// Includes raw/RLE composites and ZIP layer controls; 16-bit expectations
// retain every sample bit rather than comparing an 8-bit conversion.
for (const fixture of fixtures) {
  for (const selector of fixture.selector === 0 ? ['', '[0]'] : ['[1]']) {
    test(`PSD reads exact ${fixture.name} ${selector || 'default'}`, async () => {
      await decode(Buffer.from(fixture.input, 'base64'), fixture.extension, fixture.depth,
        selector, Buffer.from(fixture.pixels, 'hex'));
    });
  }
}

for (const width of [1, 10003]) for (const depth of [8, 16]) for (const compression of [2, 3]) {
  test(`PSB ZIP ${compression} depth ${depth} width ${width} resets each row and plane`, async () => {
    const height = 3, channels = 3, bytes = depth / 8;
    const header = Buffer.alloc(42);
    header.write('8BPS'); header.writeUInt16BE(2, 4);
    header.writeUInt16BE(channels, 12); header.writeUInt32BE(height, 14);
    header.writeUInt32BE(width, 18); header.writeUInt16BE(depth, 22); header.writeUInt16BE(3, 24);
    const planes = Buffer.alloc(width * height * channels * bytes);
    const expected = Buffer.alloc(width * height * 4 * bytes, 255);
    let random = 0x12345678;
    for (let channel = 0; channel < channels; channel++) for (let y = 0; y < height; y++) {
      let previous = 0;
      for (let x = 0; x < width; x++) {
        random ^= random << 13; random ^= random >>> 17; random ^= random << 5;
        const value = random & (depth === 8 ? 255 : 65535);
        const encoded = (compression === 3 ? value - previous : value) & (depth === 8 ? 255 : 65535);
        planes.writeUIntBE(encoded, ((channel * height + y) * width + x) * bytes, bytes);
        expected.writeUIntBE(value, ((y * width + x) * 4 + channel) * bytes, bytes);
        previous = value;
      }
    }
    await decode(Buffer.concat([header, Buffer.from([0, compression]), deflateSync(planes)]), 'psb', depth, '[0]', expected);
  });
}

test('PSD ZIP prediction restores shuffled 32-bit samples across rows', async () => {
  const header = Buffer.alloc(38);
  header.write('8BPS'); header.writeUInt16BE(1, 4); header.writeUInt16BE(1, 12);
  header.writeUInt32BE(2, 14); header.writeUInt32BE(3, 18);
  header.writeUInt16BE(32, 22); header.writeUInt16BE(1, 24);
  const samples = [0, 0.25, 1, 0.5, 0.75, 0];
  const predicted = Buffer.alloc(24), expected = Buffer.alloc(48, 255);
  for (let y = 0; y < 2; y++) {
    const row = Buffer.alloc(12), shuffled = Buffer.alloc(12);
    for (let x = 0; x < 3; x++) {
      const value = samples[y * 3 + x]!;
      row.writeFloatBE(value, x * 4);
      for (let channel = 0; channel < 3; channel++) expected.writeUInt16BE(Math.round(value * 65535), ((y * 3 + x) * 4 + channel) * 2);
    }
    for (let byte = 0; byte < 4; byte++) for (let x = 0; x < 3; x++) shuffled[byte * 3 + x] = row[x * 4 + byte]!;
    for (let i = 0; i < 12; i++) predicted[y * 12 + i] = (shuffled[i]! - (i === 0 ? 0 : shuffled[i - 1]!)) & 255;
  }
  await decode(Buffer.concat([header, Buffer.from([0, 3]), deflateSync(predicted)]), 'psd', 16, '[0]', expected);
});

for (const corruption of ['truncated', 'checksum', 'short', 'extra']) {
  test(`PSD rejects ${corruption} ZIP composites without replacing output`, async () => {
    const fixture = fixtures.find(fixture => fixture.name === 'v1-d8-c3-zip2-w7-literal')!;
    let input = Buffer.from(fixture.input, 'base64');
    if (corruption === 'truncated') input = input.subarray(0, input.length - 2);
    else if (corruption === 'checksum') input[input.length - 1] = input[input.length - 1]! ^ 255;
    else input = Buffer.concat([input.subarray(0, 40), deflateSync(Buffer.alloc(corruption === 'short' ? 62 : 64))]);
    await decode(input, 'psd', 8, '[0]');
  });
}
