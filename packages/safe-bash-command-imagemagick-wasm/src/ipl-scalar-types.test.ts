import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// IPLab scalar tags and normalized values independently checked with Bio-Formats
// 8.1.1. Keep LSB output fixed to isolate scalar types from byte-order handling.
const values = [0, 1234, 16384, 32768, 49151, 65535];
for (const profile of [
  { bits: 8, format: 'unsigned', type: 0 },
  { bits: 16, format: 'unsigned', type: 2 },
  { bits: 32, format: 'floating-point', type: 4 },
  { bits: 64, format: 'floating-point', type: 10 },
]) for (const stream of [false, true]) {
  test(`IPLab ${profile.format}${profile.bits} scalar values via ${stream ? 'stdout' : 'filename'}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.alloc(values.length * 2);
    values.forEach((value, index) => input.writeUInt16BE(value, index * 2));
    const chunks: Buffer[] = [];
    let stderr = '';
    try {
      await writeFuseFile(fs, '/in.gray', input);
      const result = await createMagickCommand().execute({
        command: 'magick',
        args: ['-size', '3x2', '-depth', '16', '-endian', 'MSB', 'gray:/in.gray',
          '-define', `quantum:format=${profile.format}`, '-depth', String(profile.bits),
          '-endian', 'LSB', stream ? 'ipl:-' : 'ipl:/out.ipl'],
        fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(8000),
        stdout: { async write(bytes) { chunks.push(Buffer.from(bytes)); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ exitCode: result.exitCode, stderr }, { exitCode: 0, stderr: '' });
      const output = stream ? Buffer.concat(chunks) : Buffer.from(await readFuseFile(fs, '/out.ipl'));
      assert.equal(output.toString('ascii', 0, 4), 'iiii');
      assert.deepEqual([20, 24, 28, 32, 36].map(offset => output.readUInt32LE(offset)), [3, 2, 3, 1, 1]);
      const type = output.readUInt32LE(40);
      assert.equal(type, profile.type, 'declared IPLab datatype');
      // Interpret each plane using the declared datatype, without ImageMagick.
      for (let plane = 0; plane < 3; plane++) for (const [index, source] of values.entries()) {
        const offset = 44 + (plane * values.length + index) * profile.bits / 8;
        const actual = type === 0 ? output.readUInt8(offset) : type === 2 ? output.readUInt16LE(offset)
          : type === 4 ? output.readFloatLE(offset) : output.readDoubleLE(offset);
        const expected = type === 0 ? Math.round(source / 257) : type === 2 ? source : source / 65535;
        assert.ok(Math.abs(actual - expected) <= (type === 4 ? 1e-7 : type === 10 ? 1e-12 : 0),
          `plane ${plane}, sample ${index}: ${actual} != ${expected}`);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.gray')), input);
    } finally { await fs.destroy(); }
  });
}
