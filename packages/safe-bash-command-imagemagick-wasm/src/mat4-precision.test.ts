import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

const types = [
  { name: 'float64', bytes: 8, min: 0, max: 65535, writeLE: Buffer.prototype.writeDoubleLE, writeBE: Buffer.prototype.writeDoubleBE },
  { name: 'float32', bytes: 4, min: 0, max: 65535, writeLE: Buffer.prototype.writeFloatLE, writeBE: Buffer.prototype.writeFloatBE },
  { name: 'int32', bytes: 4, min: -2147483648, max: 2147483647, writeLE: Buffer.prototype.writeInt32LE, writeBE: Buffer.prototype.writeInt32BE },
  { name: 'int16', bytes: 2, min: -32768, max: 32767, writeLE: Buffer.prototype.writeInt16LE, writeBE: Buffer.prototype.writeInt16BE },
  { name: 'uint16', bytes: 2, min: 0, max: 65535, writeLE: Buffer.prototype.writeUInt16LE, writeBE: Buffer.prototype.writeUInt16BE },
  { name: 'uint8', bytes: 1, min: 0, max: 255, writeLE: Buffer.prototype.writeUInt8, writeBE: Buffer.prototype.writeUInt8 },
];

// MAT4's decimal MOPT word stores precision in the tens digit. Samples are
// column-major. Signed integers span black at their minimum to white at maximum;
// floating samples retain the existing MAT4 quantum-unit convention.
function matrix(precision: number, width: number, height: number, bigEndian = false) {
  const type = types[precision];
  assert.ok(type);
  const input = Buffer.alloc(22 + width * height * type.bytes);
  const writeHeader = bigEndian ? Buffer.prototype.writeUInt32BE : Buffer.prototype.writeUInt32LE;
  [(bigEndian ? 1000 : 0) + precision * 10, height, width, 0, 2]
    .forEach((value, index) => writeHeader.call(input, value, index * 4));
  input[20] = 0x78;
  const expected = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const level = (y * 3 + x) % 5;
    const value = Math.round(type.min + (type.max - type.min) * level / 4);
    (bigEndian ? type.writeBE : type.writeLE).call(input, value, 22 + (x * height + y) * type.bytes);
    const pixel = Math.round(255 * (value - type.min) / (type.max - type.min));
    expected.set([pixel, pixel, pixel, 255], (y * width + x) * 4);
  }
  return { input, expected };
}

for (const [precision, type] of types.entries()) for (const stdin of [false, true]) {
  for (const ping of [false, true]) for (const bigEndian of [false, true]) {
    test(`MAT4 ${bigEndian ? 'BE' : 'LE'} ${type.name} and opposite-endian following matrix via ${stdin ? 'stdin' : 'file'}${ping ? ' ping' : ''}`, async () => {
      const first = matrix(precision, 40, 3, bigEndian);
      const following = matrix(0, 3, 5, !bigEndian);
      assert.ok(first.input.length > 124);
      const input = Buffer.concat([first.input, following.input]);
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, '/in.mat', input);
        await writeFuseFile(fs, '/out.raw', Buffer.from('sentinel'));
        let stdout = '', stderr = '';
        const result = await createMagickCommand().execute({
          command: 'magick',
          args: [...(ping ? ['-ping'] : []), stdin ? 'mat:-' : 'mat:/in.mat',
            '-format', '%wx%h;', ...(ping ? ['info:'] : ['-write', 'info:', '-depth', '8', 'rgba:/out.raw'])],
          fs, cwd: '/', env: {}, stdin: toByteSource(stdin ? input : ''), signal: AbortSignal.timeout(10000),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.mat')), input);
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, '');
        assert.equal(stdout, '40x3;3x5;');
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.raw')),
          ping ? Buffer.from('sentinel') : Buffer.concat([first.expected, following.expected]));
      } finally { await fs.destroy(); }
    });
  }
}

for (const bigEndian of [false, true]) for (const mopt of [60, 100, 1060, 1100, 1001, 2000, 3000, 4000, 0xffffffff, ...(bigEndian ? [] : [1000])]) {
  test(`MAT4 rejects invalid ${bigEndian ? 'BE' : 'LE'} MOPT ${mopt}`, async () => {
    const { input } = matrix(0, 40, 3, bigEndian);
    if (bigEndian) input.writeUInt32BE(mopt, 0);
    else input.writeUInt32LE(mopt, 0);
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, '/in.mat', input);
      await writeFuseFile(fs, '/out.raw', Buffer.from('sentinel'));
      const result = await createMagickCommand().execute({
        command: 'magick', args: ['mat:/in.mat', '-depth', '8', 'rgba:/out.raw'],
        fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
        stdout: { async write() {} }, stderr: { async write() {} },
      });
      assert.notEqual(result.exitCode, 0);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.raw')), Buffer.from('sentinel'));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.mat')), input);
    } finally { await fs.destroy(); }
  });
}
