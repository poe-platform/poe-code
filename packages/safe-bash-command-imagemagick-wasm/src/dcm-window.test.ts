import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/dcm-window.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded unsigned Explicit VR Little Endian MONOCHROME2 samples. Expected
// codes agree with DICOM C.11.2 LINEAR and pydicom 3.0.1 apply_windowing.
for (const fixture of fixtures) for (const rescale of [false, true]) for (const stdin of [false, true]) {
  test(`DICOM ${fixture.id}, rescale=${rescale}, stdin=${stdin}`, async () => {
    const input = Buffer.from(fixture.input, 'base64');
    const fs = createMemoryFuseFileSystem();
    let stdout = '', stderr = '';
    try {
      await writeFuseFile(fs, '/input.dcm', input);
      const result = await createMagickCommand().execute({
        command: 'magick',
        args: ['-define', `dcm:rescale=${rescale}`, `dcm:${stdin ? '-' : '/input.dcm'}`,
          '-format', '%wx%h', '-write', 'info:', '-set', 'colorspace', 'sRGB',
          '-depth', '16', '-endian', 'MSB', 'rgba:/output.rgba'],
        fs, cwd: '/', env: {}, stdin: toByteSource(stdin ? input : ''), signal: AbortSignal.timeout(10000),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ exitCode: result.exitCode, stderr }, { exitCode: 0, stderr: '' });
      assert.equal(stdout, `${fixture.width}x${fixture.height}`);
      const output = Buffer.from(await readFuseFile(fs, '/output.rgba'));
      assert.equal(output.length, fixture.width * fixture.height * 8);
      const max = (1 << fixture.stored) - 1;
      for (const [i, code] of (rescale ? fixture.expected.window : fixture.expected.raw).entries()) {
        const gray = output.readUInt16BE(i * 8);
        assert.equal(Math.round(gray * max / 65535), code, `pixel ${i}`);
        assert.equal(output.readUInt16BE(i * 8 + 2), gray);
        assert.equal(output.readUInt16BE(i * 8 + 4), gray);
        assert.equal(output.readUInt16BE(i * 8 + 6), 65535);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.dcm')), input);
    } finally { await fs.destroy(); }
  });
}
