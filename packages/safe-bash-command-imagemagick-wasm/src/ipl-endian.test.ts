import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded IPLab values independently checked with Bio-Formats 8.1.1.
// Decode the output according to its header, without using ImageMagick's reader.
const values = [0, 1234, 16384, 32768, 49151, 65535];
for (const profile of [
  { bits: 8, format: 'unsigned', type: 0 },
  { bits: 64, format: 'floating-point', type: 10 },
]) for (const endian of ['MSB', 'LSB', 'default']) for (const stream of [false, true]) {
  test(`IPLab ${profile.bits}-bit ${endian} output via ${stream ? 'stdout' : 'filename'}`, async () => {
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
          ...(endian === 'default' ? ['+endian'] : ['-endian', endian]),
          stream ? 'ipl:-' : 'ipl:/out.ipl'],
        fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(8000),
        stdout: { async write(bytes) { chunks.push(Buffer.from(bytes)); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ exitCode: result.exitCode, stderr }, { exitCode: 0, stderr: '' });
      const output = stream ? Buffer.concat(chunks) : Buffer.from(await readFuseFile(fs, '/out.ipl'));
      const little = output.toString('ascii', 0, 4) === 'iiii';
      const word = (offset: number) => little ? output.readUInt32LE(offset) : output.readUInt32BE(offset);
      assert.deepEqual([20, 24, 28, 32, 36, 40].map(word), [3, 2, 3, 1, 1, profile.type]);
      for (let plane = 0; plane < 3; plane++) for (const [index, source] of values.entries()) {
        const offset = 44 + (plane * values.length + index) * profile.bits / 8;
        const actual = profile.bits === 8 ? output.readUInt8(offset)
          : little ? output.readDoubleLE(offset) : output.readDoubleBE(offset);
        const expected = profile.bits === 8 ? Math.round(source / 257) : source / 65535;
        assert.ok(Math.abs(actual - expected) <= 1e-12,
          `plane ${plane}, sample ${index}: ${actual} != ${expected}`);
      }
      assert.equal(output.toString('ascii', 0, 4), endian === 'MSB' ? 'mmmm' : 'iiii');
      assert.equal(word(4), 4);
      const dataBytes = 3 * values.length * profile.bits / 8;
      assert.equal(word(16), 28 + dataBytes);
      assert.equal(output.length, 44 + dataBytes + 8);
      assert.equal(output.toString('ascii', 44 + dataBytes, 48 + dataBytes), 'fini');
      assert.equal(word(48 + dataBytes), 0);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.gray')), input);
    } finally { await fs.destroy(); }
  });
}
