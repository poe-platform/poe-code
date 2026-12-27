import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { deflateSync, inflateSync } from 'node:zlib';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/mat-incomplete.json' with { type: 'json' };
import complexFixtures from './fixtures/mat-complex-alignment.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded SciPy complex64 matrices containing only 1j. Store the compact
// level-six files and derive equivalent plain/level-zero representations.
function compressed(header: Buffer, matrix: Buffer, level: number): Buffer {
  const payload = deflateSync(matrix, { level });
  const tag = Buffer.alloc(8);
  tag.writeUInt32LE(15);
  tag.writeUInt32LE(payload.length, 4);
  return Buffer.concat([header, tag, payload]);
}

async function decode(input: Buffer, stdin: boolean) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/in.mat', input);
    await writeFuseFile(fs, '/out.raw', Buffer.from('sentinel'));
    let stderr = '';
    const result = await createMagickCommand().execute({
      command: 'magick', args: [stdin ? 'mat:-' : 'mat:/in.mat', '-depth', '8', 'rgba:/out.raw'],
      fs, cwd: '/', env: {}, stdin: toByteSource(stdin ? input : ''), signal: AbortSignal.timeout(10000),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.mat')), input);
    return { ...result, stderr, output: Buffer.from(await readFuseFile(fs, '/out.raw')) };
  } finally { await fs.destroy(); }
}

for (const fixture of fixtures) for (const stdin of [false, true]) {
  test(`MAT complete complex samples ${fixture.size}x${fixture.size}, stdin=${stdin}`, async () => {
    const source = Buffer.from(fixture.source, 'base64');
    const header = source.subarray(0, 128);
    const matrix = inflateSync(source.subarray(136));
    const plain = await decode(Buffer.concat([header, matrix]), stdin);
    assert.equal(plain.exitCode, 0, plain.stderr);
    assert.equal(plain.stderr, '');
    assert.equal(plain.output.length, fixture.size ** 2 * 4);
    for (let i = 4; i < plain.output.length; i += 4)
      assert.deepEqual(plain.output.subarray(i, i + 4), plain.output.subarray(0, 4));
    for (const [level, input] of [[0, compressed(header, matrix, 0)], [6, source]] as const) {
      const result = await decode(input, stdin);
      if (level === 6 && fixture.size >= 32 && result.exitCode !== 0) {
        // These exceed the existing expansion limit. Explicit rejection is OK.
        assert.match(result.stderr, /unable to uncompress image/i);
        assert.equal(result.output.toString(), 'sentinel');
      } else {
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, '');
        assert.deepEqual(result.output, plain.output);
      }
    }
  });
}

for (const stdin of [false, true]) {
  const source = Buffer.from(fixtures[0]!.source, 'base64');
  const header = source.subarray(0, 128);
  const matrix = inflateSync(source.subarray(136));
  for (const fault of ['checksum', 'unfinished stream', 'short real samples', 'short imaginary samples', 'short imaginary row', 'short imaginary declaration']) {
    test(`MAT rejects ${fault}, stdin=${stdin}`, async () => {
      let input: Buffer;
      if (fault === 'checksum' || fault === 'unfinished stream') {
        input = Buffer.from(source.subarray(0, fault === 'checksum' ? source.length : source.length - 4));
        input.writeUInt32LE(input.length - 136, 132);
        if (fault === 'checksum') input.writeUInt8(input.readUInt8(input.length - 1) ^ 1, input.length - 1);
      } else {
        const length = fault === 'short real samples' ? 56 + 1023
          : matrix.length - (fault === 'short imaginary declaration' ? 0 : fault === 'short imaginary row' ? 64 : 1);
        const partial = Buffer.from(matrix.subarray(0, length));
        partial.writeUInt32LE(partial.length - 8, 4);
        if (fault === 'short imaginary declaration') partial.writeUInt32LE(1023, 56 + 1024 + 4);
        input = Buffer.concat([header, partial]);
      }
      const result = await decode(input, stdin);
      assert.notEqual(result.exitCode, 0, 'Incomplete matrices must not render successfully');
      assert.notEqual(result.stderr, '');
      assert.equal(result.output.toString(), 'sentinel');
    });
  }
}

for (const fixture of complexFixtures.filter(fixture => fixture.dtype === 'complex128')) {
  for (const stdin of [false, true]) for (const level of [null, 0]) {
    test(`MAT rejects truncated complex128 ${fixture.shape.join('x')}, level=${level}, stdin=${stdin}`, async () => {
      const source = Buffer.from(fixture.source, 'base64');
      const matrix = Buffer.from(source.subarray(128, source.length - 1));
      matrix.writeUInt32LE(matrix.length - 8, 4);
      const input = level === null ? Buffer.concat([source.subarray(0, 128), matrix])
        : compressed(source.subarray(0, 128), matrix, level);
      const result = await decode(input, stdin);
      assert.notEqual(result.exitCode, 0);
      assert.notEqual(result.stderr, '');
      assert.equal(result.output.toString(), 'sentinel');
    });
  }
}

for (const stdin of [false, true]) for (const level of [null, 0]) {
  test(`MAT cannot read missing samples from a following matrix, level=${level}, stdin=${stdin}`, async () => {
    const source = Buffer.from(fixtures[0]!.source, 'base64');
    const header = source.subarray(0, 128);
    const matrix = inflateSync(source.subarray(136));
    const partial = Buffer.from(matrix.subarray(0, matrix.length - 1));
    partial.writeUInt32LE(partial.length - 8, 4);
    const matrices = Buffer.concat([partial, matrix]);
    const input = level === null ? Buffer.concat([header, matrices]) : compressed(header, matrices, level);
    const result = await decode(input, stdin);
    assert.notEqual(result.exitCode, 0);
    assert.notEqual(result.stderr, '');
    assert.equal(result.output.toString(), 'sentinel');
  });
}
