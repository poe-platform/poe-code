import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/cin-endian.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded RGB Cineon pairs independently decoded by OpenImageIO 3.2.3.0.
// Compare recovered channel codes to avoid differences in 10-to-16-bit rounding.
for (const fixture of fixtures) for (const mode of ['prefix', 'suffix', 'stdin-prefix', 'stdin-detect']) {
  test(`Cineon ${fixture.id} via ${mode}`, async () => {
    const input = Buffer.from(fixture.input, 'base64');
    assert.equal(input.subarray(0, 4).toString('hex'), fixture.id.startsWith('lsb') ? 'd75f2a80' : '802a5fd7');
    const fs = createMemoryFuseFileSystem();
    let stdout = '', stderr = '';
    try {
      await writeFuseFile(fs, '/input.cin', input);
      await writeFuseFile(fs, '/output.rgba', Buffer.from('sentinel'));
      const result = await createMagickCommand().execute({
        command: 'magick',
        args: [mode === 'prefix' ? 'cin:/input.cin' : mode === 'suffix' ? '/input.cin' : mode === 'stdin-prefix' ? 'cin:-' : '-',
          '-format', '%wx%h', '-write', 'info:', '-set', 'colorspace', 'sRGB', '-depth', '16', '-endian', 'MSB', 'rgba:/output.rgba'],
        fs, cwd: '/', env: {}, stdin: toByteSource(mode.startsWith('stdin') ? input : ''), signal: AbortSignal.timeout(10000),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ exitCode: result.exitCode, stderr }, { exitCode: 0, stderr: '' });
      assert.equal(stdout, `${fixture.width}x${fixture.height}`);
      const actual = Buffer.from(await readFuseFile(fs, '/output.rgba'));
      const expected = Buffer.from(fixture.rgba16, 'base64');
      assert.equal(actual.length, fixture.width * fixture.height * 8);
      assert.equal(actual.length, expected.length);
      for (let offset = 0; offset < expected.length; offset += 2) {
        const maximum = (1 << fixture.bits) - 1;
        assert.equal(Math.round(actual.readUInt16BE(offset) * maximum / 65535),
          Math.round(expected.readUInt16BE(offset) * maximum / 65535), `channel ${offset / 2}`);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.cin')), input);
    } finally { await fs.destroy(); }
  });
}
