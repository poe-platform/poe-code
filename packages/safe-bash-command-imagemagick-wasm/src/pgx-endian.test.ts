import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/pgx-endian.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded whole-byte PGX samples. Each ML/LM pair represents identical pixels;
// asymmetric word bytes distinguish correct decoding from black/white controls.
for (const fixture of fixtures) {
  test(`PGX ${fixture.marker} ${fixture.bits}-bit ${fixture.width}x3`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      const input = Buffer.concat([
        Buffer.from(`PG ${fixture.marker} + ${fixture.bits} ${fixture.width} 3\n`),
        Buffer.from(fixture.payload, 'hex'),
      ]);
      await writeFuseFile(fs, '/in.pgx', input);
      let stderr = '';
      const result = await createMagickCommand().execute({
        command: 'magick', args: ['pgx:/in.pgx', '-depth', '16', '-endian', 'MSB', 'rgba:/out.raw'],
        fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(8000),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ exitCode: result.exitCode, stderr }, { exitCode: 0, stderr: '' });
      const output = Buffer.from(await readFuseFile(fs, '/out.raw'));
      assert.equal(output.length, fixture.width * 3 * 8);
      for (const [index, value] of fixture.values.entries()) {
        for (const channel of [0, 2, 4]) {
          assert.equal(output.readUInt16BE(index * 8 + channel),
            fixture.bits === 8 ? value * 257 : value, `pixel ${index}, channel ${channel / 2}`);
        }
        assert.equal(output.readUInt16BE(index * 8 + 6), 65535);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.pgx')), input);
    } finally { await fs.destroy(); }
  });
}
