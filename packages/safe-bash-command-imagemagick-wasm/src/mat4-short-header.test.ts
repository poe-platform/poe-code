import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// MAT4: five little-endian uint32 header fields, NUL-terminated name,
// then column-major float64 samples. Black/white values avoid range ambiguity.
function matrix(width: number, height: number, nameLength: number): Buffer {
  const input = Buffer.alloc(20 + nameLength + 1 + width * height * 8);
  [0, height, width, 0, nameLength + 1].forEach((value, index) => input.writeUInt32LE(value, index * 4));
  input.fill('x', 20, 20 + nameLength);
  for (let x = 0; x < width; x++) for (let y = 0; y < height; y++) {
    input.writeDoubleLE(((y * width + x) % 3 === 1) ? 65535 : 0, 21 + nameLength + (x * height + y) * 8);
  }
  return input;
}

for (const [width, height] of [[1, 1], [9, 1], [12, 1], [13, 1], [3, 3], [4, 3]] as const) {
  for (const nameLength of [1, 121]) for (const stdin of [false, true]) {
    test(`MAT4 ${width}x${height}, name ${nameLength}, via ${stdin ? 'stdin' : 'file'}`, async () => {
      const input = matrix(width, height, nameLength);
      assert.equal(input.length, 21 + nameLength + width * height * 8);
      const expected = Buffer.from(Array.from({ length: width * height }, (_, i) => {
        const value = i % 3 === 1 ? 255 : 0;
        return [value, value, value, 255];
      }).flat());
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, '/in.mat', input);
        await writeFuseFile(fs, '/out.raw', new TextEncoder().encode('sentinel'));
        let stdout = '', stderr = '';
        const result = await createMagickCommand().execute({
          command: 'magick',
          args: [stdin ? 'mat:-' : 'mat:/in.mat', '-format', '%wx%h', '-write', 'info:', '-depth', '8', 'rgba:/out.raw'],
          fs, cwd: '/', env: {}, signal: AbortSignal.timeout(10000),
          stdin: toByteSource(stdin ? input : ''),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.mat')), input);
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, '');
        assert.equal(stdout, `${width}x${height}`);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.raw')), expected);
      } finally { await fs.destroy(); }
    });
  }
}

const mat5 = Buffer.alloc(128);
mat5.write('MATLAB 5.0 MAT-file');
mat5.writeUInt16LE(0x100, 124);
mat5.write('IM', 126);
for (const [format, input, lengths] of [
  ['MAT4', matrix(1, 1, 1), [0, 5, 6, 19, 21, 29]],
  ['MAT5', mat5, [5, 6, 123, 124, 125, 127]],
] as const) for (const length of lengths) for (const stdin of [false, true]) {
  test(`${format} rejects truncated ${length}-byte input via ${stdin ? 'stdin' : 'file'}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      const truncated = input.subarray(0, length);
      await writeFuseFile(fs, '/in.mat', truncated);
      let stderr = '';
      const result = await createMagickCommand().execute({
        command: 'magick', args: [stdin ? 'mat:-' : 'mat:/in.mat', '-depth', '8', 'rgba:/out.raw'],
        fs, cwd: '/', env: {}, signal: AbortSignal.timeout(10000),
        stdin: toByteSource(stdin ? truncated : ''), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.notEqual(result.exitCode, 0, stderr);
      assert.notEqual(stderr, '');
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.mat')), truncated);
    } finally { await fs.destroy(); }
  });
}
