import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/dcm-rle-polarity.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded raw/RLE MONOCHROME1/2 fixtures with exact unsigned sample values.
// The original interior samples were independently checked with pydicom 3.0.1.
// Endpoint fixtures add 0/65535 and 0/255 plus mixed high/low bytes;
// MONOCHROME1 expectations are max-sample, scaled to 16-bit RGBA.
for (const fixture of fixtures) for (const stdin of [false, true]) {
  test(`DICOM polarity ${fixture.id}, stdin=${stdin}`, async () => {
    const input = Buffer.from(fixture.input, 'base64');
    const fs = createMemoryFuseFileSystem();
    let stdout = '', stderr = '';
    try {
      await writeFuseFile(fs, '/input.dcm', input);
      await writeFuseFile(fs, '/output.rgba', Buffer.from('sentinel'));
      const result = await createMagickCommand().execute({
        command: 'magick',
        args: [`dcm:${stdin ? '-' : '/input.dcm'}`, '-format', '%wx%h;', '-write', 'info:',
          '-depth', '16', '-endian', 'MSB', 'rgba:/output.rgba'],
        fs, cwd: '/', env: {}, stdin: toByteSource(stdin ? input : ''), signal: AbortSignal.timeout(10000),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ exitCode: result.exitCode, stderr }, { exitCode: 0, stderr: '' });
      assert.equal(stdout, `${fixture.width}x${fixture.height};`.repeat(fixture.frames));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/output.rgba')), Buffer.from(fixture.rgba16, 'base64'));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.dcm')), input);
    } finally { await fs.destroy(); }
  });
}
