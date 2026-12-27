import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Photoshop's default HDR toning descriptor, independently checked with
// psd-tools 1.29.0. The source planes below are authored IEEE float32 bytes.
const hdrToning = Buffer.from('68647274000000033f000000000000020000000800440065006600610075006c00740000000200020000000000ff00ff010100000000000000004180000000000001000000003f800000', 'hex');
const width = 9, height = 3;

// Parse the file structure and PackBits directly, without ImageMagick. Check
// channel lengths as well as samples so a header-only fix cannot pass.
function checkDocument(bytes: Buffer, version: number, depth: number, channels: number, compression: string, expected: Buffer[]) {
  let offset = 0;
  const take = (length: number) => {
    assert.ok(offset + length <= bytes.length);
    const value = bytes.subarray(offset, offset + length);
    offset += length;
    return value;
  };
  const u16 = () => take(2).readUInt16BE();
  const u32 = () => take(4).readUInt32BE();
  const size = () => version === 1 ? u32() : Number(take(8).readBigUInt64BE());
  assert.equal(take(4).toString(), '8BPS');
  assert.equal(u16(), version);
  assert.deepEqual(take(6), Buffer.alloc(6));
  assert.equal(u16(), channels);
  assert.equal(u32(), height);
  assert.equal(u32(), width);
  assert.equal(u16(), depth);
  assert.equal(u16(), channels === 1 ? 1 : 3);
  const color = take(u32());
  assert.deepEqual(color, depth === 32 ? hdrToning : Buffer.alloc(0));
  take(u32()); // image resources
  const sectionSize = size(), sectionEnd = offset + sectionSize;
  if (depth === 32) {
    assert.equal(size(), 0, '32-bit layers belong in Lr32');
    assert.equal(u32(), 0, 'global layer mask');
    assert.equal(take(8).toString(), '8BIMLr32');
  }
  const layerSize = size(), layerEnd = offset + layerSize;
  assert.equal(u16(), 1, 'one layer');
  assert.deepEqual([u32(), u32(), u32(), u32()], [0, 0, height, width]);
  assert.equal(u16(), channels);
  const lengths = Array.from({ length: channels }, (_, channel) => {
    assert.equal(u16(), channel);
    return size();
  });
  assert.equal(take(8).toString(), '8BIMnorm');
  take(4); // opacity, clipping, flags, padding
  take(u32()); // layer metadata
  const planes = (count: number) => {
    const rle = u16();
    assert.equal(rle, compression === 'RLE' ? 1 : 0);
    const rows = rle ? Array.from({ length: count * height }, () => version === 1 ? u16() : u32()) : [];
    return Array.from({ length: count }, (_, channel) => Buffer.concat(Array.from({ length: height }, (_, y) => {
      const length = width * depth / 8;
      if (!rle) return take(length);
      const encoded = take(rows[channel * height + y]!);
      const decoded: number[] = [];
      for (let i = 0; i < encoded.length;) {
        const control = encoded[i++]!;
        if (control < 128) {
          assert.ok(i + control + 1 <= encoded.length);
          decoded.push(...encoded.subarray(i, i + control + 1));
          i += control + 1;
        } else if (control > 128) {
          assert.ok(i < encoded.length);
          decoded.push(...Array<number>(257 - control).fill(encoded[i++]!));
        }
      }
      assert.equal(decoded.length, length);
      return Buffer.from(decoded);
    })));
  };
  for (let channel = 0; channel < channels; channel++) {
    const start = offset;
    assert.deepEqual(planes(1), [expected[channel]], 'layer samples');
    assert.equal(offset - start, lengths[channel], 'layer channel byte count');
  }
  if (offset % 2) assert.equal(take(1)[0], 0);
  assert.equal(offset, layerEnd);
  if (depth === 32) assert.deepEqual(take((4 - layerSize % 4) % 4), Buffer.alloc((4 - layerSize % 4) % 4));
  else assert.equal(u32(), 0, 'global layer mask');
  assert.equal(offset, sectionEnd);
  assert.deepEqual(planes(channels), expected, 'composite samples');
  assert.equal(offset, bytes.length);
}

for (const version of [1, 2]) for (const channels of [1, 3]) for (const compression of ['None', 'RLE']) {
  for (const extended of [false, true]) for (const depth of [32, 16, 8]) {
    test(`PSD v${version} ${channels} channels ${compression} depth ${depth} extended ${extended}`, async () => {
      const levels = extended ? [-0.5, 0, 0.125, 0.5, 1, 1.5, 2, 4] : [0, 0.125, 0.5, 1];
      const samples = Array.from({ length: channels }, (_, channel) => Array.from({ length: width * height }, (_, i) => levels[(i + channel) % levels.length]!));
      const sourcePlanes = samples.map(values => {
        const plane = Buffer.alloc(values.length * 4);
        values.forEach((value, i) => plane.writeFloatBE(value, i * 4));
        return plane;
      });
      const header = Buffer.alloc(30);
      header.write('8BPS'); header.writeUInt16BE(1, 4); header.writeUInt16BE(channels, 12);
      header.writeUInt32BE(height, 14); header.writeUInt32BE(width, 18);
      header.writeUInt16BE(32, 22); header.writeUInt16BE(channels === 1 ? 1 : 3, 24);
      header.writeUInt32BE(hdrToning.length, 26);
      const input = Buffer.concat([header, hdrToning, Buffer.alloc(10), ...sourcePlanes]);
      const expected = samples.map(values => {
        const plane = Buffer.alloc(values.length * depth / 8);
        values.forEach((value, i) => {
          if (depth === 32) plane.writeFloatBE(value, i * 4);
          else plane.writeUIntBE(Math.round(Math.max(0, Math.min(1, value)) * (2 ** depth - 1)), i * depth / 8, depth / 8);
        });
        return plane;
      });
      const fs = createMemoryFuseFileSystem();
      try {
        const run = async (args: string[]) => {
          let stderr = '';
          const result = await createMagickCommand().execute({
            command: 'magick', args, fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
            stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(stderr, '');
        };
        await writeFuseFile(fs, '/input.psd', input);
        const output = version === 1 ? '/out.psd' : '/out.psb';
        await run(['/input.psd[0]', '-depth', String(depth), '-compress', compression, output]);
        checkDocument(Buffer.from(await readFuseFile(fs, output)), version, depth, channels, compression, expected);
        const interleaved = Buffer.alloc(width * height * channels * depth / 8);
        for (let i = 0; i < width * height; i++) for (let c = 0; c < channels; c++) {
          expected[c]!.copy(interleaved, (i * channels + c) * depth / 8, i * depth / 8, (i + 1) * depth / 8);
        }
        for (const selector of [0, 1]) {
          await run([`${output}[${selector}]`, '-define', `quantum:format=${depth === 32 ? 'floating-point' : 'unsigned'}`,
            '-depth', String(depth), '-endian', 'MSB', `${channels === 1 ? 'gray' : 'rgb'}:/decoded`]);
          assert.deepEqual(Buffer.from(await readFuseFile(fs, '/decoded')), interleaved, `readback selector ${selector}`);
        }
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.psd')), input);
      } finally { await fs.destroy(); }
    });
  }
}
