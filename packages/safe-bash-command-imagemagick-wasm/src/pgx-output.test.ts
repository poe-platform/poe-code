import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/pgx-endian.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded whole-byte PGX samples: odd/even widths, three rows, 8/16-bit depth.
// Decode the output directly so a matching bug in the PGX reader cannot hide padding.
for (const fixture of fixtures.filter(fixture => fixture.marker === 'ML')) {
  for (const stdout of [false, true]) {
    test(`PGX writes contiguous ${fixture.bits}-bit ${fixture.width}x3 rows via ${stdout ? 'stdout' : 'file'}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const input = Buffer.alloc(fixture.values.length * 2);
      fixture.values.forEach((value, i) => input.writeUInt16BE(value * (fixture.bits === 8 ? 257 : 1), i * 2));
      const chunks: Buffer[] = [];
      let stderr = '';
      try {
        await writeFuseFile(fs, '/in.gray', input);
        const result = await createMagickCommand().execute({
          command: 'magick', args: ['-size', `${fixture.width}x3`, '-depth', '16', '-endian', 'MSB',
            'gray:/in.gray', '-depth', String(fixture.bits), stdout ? 'pgx:-' : 'pgx:/out.pgx'],
          fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(8000),
          stdout: { async write(bytes) { chunks.push(Buffer.from(bytes)); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.deepEqual({ exitCode: result.exitCode, stderr }, { exitCode: 0, stderr: '' });
        if (!stdout) assert.equal(chunks.length, 0);
        const encoded = stdout ? Buffer.concat(chunks) : Buffer.from(await readFuseFile(fs, '/out.pgx'));
        const headerEnd = encoded.indexOf(10) + 1;
        assert.equal(encoded.subarray(0, headerEnd).toString(), `PG ML + ${fixture.bits} ${fixture.width} 3\n`);
        const raster = encoded.subarray(headerEnd);
        assert.equal(raster.length, fixture.width * 3 * fixture.bits / 8);
        assert.equal(raster.toString('hex'), fixture.payload);
        assert.deepEqual(Array.from({ length: fixture.width * 3 }, (_, i) =>
          fixture.bits === 8 ? raster[i] : raster.readUInt16BE(i * 2)), fixture.values);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.gray')), input);
      } finally { await fs.destroy(); }
    });
  }
}
