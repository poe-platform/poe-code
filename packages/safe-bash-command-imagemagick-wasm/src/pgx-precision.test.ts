import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/pgx-precision.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded PGX files, independently decoded with OpenJPEG 2.5.0. Precision
// describes significant bits; each sample occupies a whole byte or word.
// Additional boundary fixtures record RGBA16 values for 32/64-bit containers.
for (const fixture of fixtures) {
  test(`PGX whole-byte samples: ${fixture.id}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      const input = Buffer.from(fixture.input, 'base64');
      await writeFuseFile(fs, '/in.pgx', input);
      let stderr = '';
      const result = await createMagickCommand().execute({
        command: 'magick', args: ['pgx:/in.pgx', '-depth', '16', '-endian', 'MSB', 'rgba:/out.raw'],
        fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(8000),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      const output = Buffer.from(await readFuseFile(fs, '/out.raw'));
      assert.equal(output.length, fixture.width * fixture.height * 8);
      const codes = fixture.values.map((_, index) => {
        const gray = output.readUInt16BE(index * 8);
        assert.equal(output.readUInt16BE(index * 8 + 2), gray);
        assert.equal(output.readUInt16BE(index * 8 + 4), gray);
        assert.equal(output.readUInt16BE(index * 8 + 6), 65535);
        return fixture.bits <= 16 ? Math.round(gray * (2 ** fixture.bits - 1) / 65535) : gray;
      });
      if (fixture.bits <= 16) assert.deepEqual(codes, fixture.values);
      else {
        // Q16 HDRI uses float pixels; allow one output unit at rounding ties.
        codes.forEach((value, index) => assert.ok(Math.abs(value - fixture.values[index]!) <= 1));
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.pgx')), input);
    } finally { await fs.destroy(); }
  });
}
