import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/mat-packed-data.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// MAT5 numeric elements use either an eight-byte tag or a four-byte packed
// tag followed by four inline bytes. Authored uint8/uint16/RGB fixtures were
// checked with SciPy; rectangular matrices also check column-major ordering.
for (const fixture of fixtures) for (const compressed of [false, true]) {
  test(`MAT ${fixture.name}, ${compressed ? 'compressed' : 'uncompressed'}`, async () => {
    let input = Buffer.from(fixture.source, 'base64');
    if (compressed) {
      const payload = deflateSync(input.subarray(128));
      const tag = Buffer.alloc(8);
      tag.writeUInt32LE(15, 0); // miCOMPRESSED
      tag.writeUInt32LE(payload.length, 4);
      input = Buffer.concat([input.subarray(0, 128), tag, payload]);
    }
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, '/in.mat', input);
      for (const stdin of [false, true]) {
        let stderr = '';
        await writeFuseFile(fs, '/out.raw', Buffer.from('sentinel'));
        const result = await createMagickCommand().execute({
          command: 'magick', args: [stdin ? 'mat:-' : '/in.mat', '-depth', '8', 'rgba:/out.raw'],
          fs, cwd: '/', env: {}, stdin: toByteSource(stdin ? input : ''),
          signal: AbortSignal.timeout(10000),
          stdout: { async write() { assert.fail('unexpected stdout'); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, '');
        assert.equal(Buffer.from(await readFuseFile(fs, '/out.raw')).toString('hex'), fixture.expected);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.mat')), input);
      }
    } finally { await fs.destroy(); }
  });
}

for (const invalid of ['oversized', 'undersized', 'truncated']) {
  test(`MAT rejects ${invalid} inline numeric data`, async () => {
    let input = Buffer.from(fixtures.find(fixture => fixture.name === 'data-rgb-smallTrue')!.source, 'base64');
    if (invalid === 'truncated') {
      input = input.subarray(0, input.length - 1);
      input.writeUInt32LE(input.length - 136, 132);
    } else {
      input.writeUInt32LE(((invalid === 'oversized' ? 5 : 2) << 16) | 2, input.length - 8);
    }
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, '/in.mat', input);
      let stderr = '';
      const result = await createMagickCommand().execute({
        command: 'magick', args: ['/in.mat', '-depth', '8', 'rgba:/out.raw'],
        fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
        stdout: { async write() { assert.fail('unexpected stdout'); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.notEqual(result.exitCode, 0);
      assert.match(stderr, /improper image header/i);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.mat')), input);
    } finally { await fs.destroy(); }
  });
}
