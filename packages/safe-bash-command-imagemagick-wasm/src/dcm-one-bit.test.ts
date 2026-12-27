import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/dcm-one-bit.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded Explicit VR Little Endian MONOCHROME2 fixtures and small layout variants.
// Original samples were validated with pydicom 3.0.1.
// Samples are packed least-significant-bit first across rows and frames, with even-length padding.
for (const fixture of fixtures) for (const mode of ['file', 'stdin']) {
  test(`DICOM ${fixture.id} via ${mode}`, async () => {
    const input = Buffer.from(fixture.input, 'base64');
    const fs = createMemoryFuseFileSystem();
    let stdout = '', stderr = '';
    try {
      await writeFuseFile(fs, '/input.dcm', input);
      const result = await createMagickCommand().execute({
        command: 'magick',
        args: ['-define', 'dcm:rescale=false', mode === 'file' ? 'dcm:/input.dcm' : 'dcm:-',
          '-format', '%wx%h;', '-write', 'info:', '-set', 'colorspace', 'sRGB', '-depth', '16', '-endian', 'MSB', 'rgba:/output.rgba'],
        fs, cwd: '/', env: {}, stdin: toByteSource(mode === 'stdin' ? input : ''), signal: AbortSignal.timeout(10000),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ exitCode: result.exitCode, stderr }, { exitCode: 0, stderr: '' });
      assert.equal(stdout, `${fixture.width}x${fixture.height};`.repeat(fixture.frames));
      const expected = Buffer.from(fixture.samples.flatMap(sample => [
        sample * 255, sample * 255, sample * 255, sample * 255, sample * 255, sample * 255, 255, 255,
      ]));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/output.rgba')), expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.dcm')), input);
    } finally { await fs.destroy(); }
  });
}
