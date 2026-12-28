import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/dcm-palette8.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded six-color palettes with byte and word entries; both the first
// two indices and the full table are checked against independently calculated colors.
// The same six 16-bit palette entries must work with 8-bit and 16-bit pixel indices.
for (const fixture of fixtures) for (const mode of ['prefix', 'suffix', 'stdin-prefix', 'stdin-detect']) {
  test(`DICOM ${fixture.id} via ${mode}`, async () => {
    const input = Buffer.from(fixture.input, 'base64');
    const fs = createMemoryFuseFileSystem();
    let stdout = '', stderr = '';
    try {
      await writeFuseFile(fs, '/input.dcm', input);
      await writeFuseFile(fs, '/output.rgba', Buffer.from('sentinel'));
      const result = await createMagickCommand().execute({
        command: 'magick',
        args: [mode === 'prefix' ? 'dcm:/input.dcm' : mode === 'suffix' ? '/input.dcm' : mode === 'stdin-prefix' ? 'dcm:-' : '-',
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
      assert.deepEqual(actual, expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.dcm')), input);
    } finally { await fs.destroy(); }
  });
}

for (const invalid of ['truncated-table', 'unsupported-precision']) {
  test(`DICOM rejects ${invalid}`, async () => {
    const fixture = fixtures[1];
    assert.ok(fixture);
    const input = Buffer.from(fixture.input, 'base64');
    for (const channel of [1, 2, 3]) {
      const descriptor = input.indexOf(Buffer.from([0x28, 0, channel, 0x11, 0x55, 0x53, 6, 0]));
      assert.ok(descriptor >= 0);
      input.writeUInt16LE(invalid === 'truncated-table' ? 7 : 12,
        descriptor + (invalid === 'truncated-table' ? 8 : 12));
    }
    const fs = createMemoryFuseFileSystem();
    let stderr = '';
    try {
      await writeFuseFile(fs, '/input.dcm', input);
      const result = await createMagickCommand().execute({
        command: 'magick', args: ['dcm:/input.dcm', 'rgba:/output.rgba'],
        fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 1);
      assert.match(stderr, invalid === 'truncated-table' ? /insufficient image data/i : /improper image header/i);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.dcm')), input);
    } finally { await fs.destroy(); }
  });
}
