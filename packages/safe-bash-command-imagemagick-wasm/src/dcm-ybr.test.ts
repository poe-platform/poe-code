import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/dcm-ybr.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded YBR_FULL and matching RGB samples, interleaved and planar.
// Neutral endpoints, mid-gray and chromatic triples were independently checked
// against the DICOM full-range conversion and pydicom 3.0.1.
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
      for (let i = 0; i < expected.length; i += 2) {
        assert.equal(Math.round(actual.readUInt16BE(i) * fixture.referenceMaximum / 65535),
          Math.round(expected.readUInt16BE(i) * fixture.referenceMaximum / 65535), `sample ${i / 2}`);
      }
      // Neutral values must remain exact, including opaque black and white.
      assert.deepEqual(actual.subarray(0, 24), expected.subarray(0, 24));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.dcm')), input);
    } finally { await fs.destroy(); }
  });
}
