import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/psd-mask-flags.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Authored PSD/PSB planes independently decoded with psd-tools. Coverage is
// mask * density/255 + (1 - density/255), multiplied by the original alpha.
// Rendered provenance and zero feather do not change the raster coverage.
for (const fixture of fixtures) {
  test(`Photoshop layer mask flags: ${fixture.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from(fixture.input, 'base64');
    const filename = '/in.' + fixture.extension;
    try {
      await writeFuseFile(fs, filename, input);
      let stderr = '';
      const result = await createMagickCommand().execute({
        command: 'magick', args: [filename + '[1]',
          ...(fixture.floating ? ['-define', 'quantum:format=floating-point'] : []),
          '-depth', String(fixture.depth), '-endian', 'MSB', 'rgba:/out.raw'],
        fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      const actual = Buffer.from(await readFuseFile(fs, '/out.raw'));
      const expected = Buffer.from(fixture.pixels, 'hex');
      assert.equal(actual.length, expected.length);
      if (fixture.floating) {
        for (let offset = 0; offset < expected.length; offset += 4) {
          assert.ok(Math.abs(actual.readFloatBE(offset) - expected.readFloatBE(offset)) <= 1e-6,
            `sample ${offset / 4}: ${actual.readFloatBE(offset)} != ${expected.readFloatBE(offset)}`);
        }
      } else {
        assert.deepEqual(actual, expected);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, filename)), input);
    } finally { await fs.destroy(); }
  });
}

for (const length of [18, 19]) {
  test(`rejects truncated Photoshop mask parameters of length ${length}`, async () => {
    const fixture = fixtures.find(fixture => fixture.name === 'v1-d8-density128-c0');
    assert.ok(fixture);
    const input = Buffer.from(fixture.input, 'base64');
    // The mask data follows the layer blend record and its extra-data length.
    input.writeUInt32BE(length, input.indexOf('8BIMnorm') + 16);
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, '/in.psd', input);
      const result = await createMagickCommand().execute({
        command: 'magick', args: ['/in.psd[1]', 'rgba:/out.raw'],
        fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
        stdout: { async write() {} }, stderr: { async write() {} },
      });
      assert.notEqual(result.exitCode, 0);
    } finally { await fs.destroy(); }
  });
}
