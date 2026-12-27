import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/dcm-endian.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded synthetic MONOCHROME1, MONOCHROME2 and interleaved RGB DICOM samples validated with pydicom 3.0.1.
// Expected RGBA values come from the original sample arrays.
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
