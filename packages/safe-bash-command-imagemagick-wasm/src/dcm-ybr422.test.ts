import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/dcm-ybr422.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded 4x2 and 2x4 Explicit VR Little Endian inputs: four Y1/Y2/Cb/Cr pairs
// and their independently expanded RGB control. Expected 8-bit colors agree
// with pydicom 3.0.1 and the DICOM full-range YCbCr conversion equation.
for (const fixture of fixtures) for (const stdin of [false, true]) {
  test(`DICOM ${fixture.id}, stdin=${stdin}`, async () => {
    const input = Buffer.from(fixture.input, 'base64');
    const expected = Buffer.from(fixture.rgba16, 'base64');
    const fs = createMemoryFuseFileSystem();
    let stdout = '', stderr = '';
    try {
      await writeFuseFile(fs, '/input.dcm', input);
      const result = await createMagickCommand().execute({
        command: 'magick',
        args: [`dcm:${stdin ? '-' : '/input.dcm'}`, '-format', '%wx%h', '-write', 'info:',
          '-depth', '16', '-endian', 'MSB', 'rgba:/output.rgba'],
        fs, cwd: '/', env: {}, stdin: toByteSource(stdin ? input : ''), signal: AbortSignal.timeout(10000),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ exitCode: result.exitCode, stderr }, { exitCode: 0, stderr: '' });
      assert.equal(stdout, `${fixture.width}x${fixture.height}`);
      const output = Buffer.from(await readFuseFile(fs, '/output.rgba'));
      assert.equal(output.length, expected.length);
      for (let i = 0; i < expected.length; i += 2) {
        assert.equal(Math.round(output.readUInt16BE(i) / 257), expected.readUInt16BE(i) / 257,
          `sample ${i / 2}`);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.dcm')), input);
    } finally { await fs.destroy(); }
  });
}
