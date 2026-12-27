import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

const types = [
  { name: 'float64', bytes: 8, min: 0, max: 65535, write: Buffer.prototype.writeDoubleLE },
  { name: 'float32', bytes: 4, min: 0, max: 65535, write: Buffer.prototype.writeFloatLE },
  { name: 'int32', bytes: 4, min: -2147483648, max: 2147483647, write: Buffer.prototype.writeInt32LE },
  { name: 'int16', bytes: 2, min: -32768, max: 32767, write: Buffer.prototype.writeInt16LE },
  { name: 'uint16', bytes: 2, min: 0, max: 65535, write: Buffer.prototype.writeUInt16LE },
  { name: 'uint8', bytes: 1, min: 0, max: 255, write: Buffer.prototype.writeUInt8 },
];

// MAT4's decimal MOPT word stores precision in the tens digit. Samples are
// column-major. Signed integers span black at their minimum to white at maximum;
// floating samples retain the existing MAT4 quantum-unit convention.
function matrix(precision: number, width: number, height: number) {
  const type = types[precision];
  assert.ok(type);
  const input = Buffer.alloc(22 + width * height * type.bytes);
  [precision * 10, height, width, 0, 2].forEach((value, index) => input.writeUInt32LE(value, index * 4));
  input[20] = 0x78;
  const expected = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const level = (y * width + x) % 5;
    const value = Math.round(type.min + (type.max - type.min) * level / 4);
    type.write.call(input, value, 22 + (x * height + y) * type.bytes);
    const pixel = Math.round(255 * (value - type.min) / (type.max - type.min));
    expected.set([pixel, pixel, pixel, 255], (y * width + x) * 4);
  }
  return { input, expected };
}

for (const [precision, type] of types.entries()) for (const stdin of [false, true]) {
  for (const ping of [false, true]) {
    test(`MAT4 ${type.name} and following matrix via ${stdin ? 'stdin' : 'file'}${ping ? ' ping' : ''}`, async () => {
      const first = matrix(precision, 40, 3);
      const following = matrix(0, 3, 5);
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

for (const mopt of [100, 60]) {
  test(`MAT4 rejects invalid MOPT ${mopt}`, async () => {
    const { input } = matrix(0, 40, 3);
    input.writeUInt32LE(mopt, 0);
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
