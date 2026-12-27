import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/dcm-compact.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded Explicit VR Little Endian MONOCHROME2 samples independently decoded
// with pydicom 3.0.1 and a word decoder. Expected codes are the original samples.
for (const fixture of fixtures) for (const padded of [false, true]) for (const stdin of [false, true]) {
  const compact = Buffer.from(fixture.input, 'base64');
  const pixelData = compact.indexOf(Buffer.from('e07f1000', 'hex'));
  assert.ok(pixelData > 0);
  // Insert a private OB element before PixelData, leaving every sample unchanged.
  const metadata = Buffer.alloc(12 + (1 << fixture.stored));
  metadata.set(Buffer.from('290010104f420000', 'hex'));
  metadata.writeUInt32LE(metadata.length - 12, 8);
  const input = padded ? Buffer.concat([compact.subarray(0, pixelData), metadata, compact.subarray(pixelData)]) : compact;

  for (const truncated of [false, true]) {
    test(`DICOM ${fixture.id}, padded=${padded}, stdin=${stdin}, truncated=${truncated}`, async () => {
      const source = truncated ? input.subarray(0, input.length - 2) : input;
      const fs = createMemoryFuseFileSystem();
      let stdout = '', stderr = '';
      try {
        await writeFuseFile(fs, '/input.dcm', source);
        const result = await createMagickCommand().execute({
          command: 'magick',
          args: ['-define', 'dcm:rescale=false', `dcm:${stdin ? '-' : '/input.dcm'}`,
            '-format', '%wx%h', '-write', 'info:', '-set', 'colorspace', 'sRGB',
            '-depth', '16', '-endian', 'MSB', 'rgba:/output.rgba'],
          fs, cwd: '/', env: {}, stdin: toByteSource(stdin ? source : ''), signal: AbortSignal.timeout(10000),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        if (truncated) {
          assert.notEqual(result.exitCode, 0);
          assert.match(stderr, /insufficient image data|unexpected end.of.file/i);
        } else {
          assert.deepEqual({ exitCode: result.exitCode, stderr }, { exitCode: 0, stderr: '' });
          assert.equal(stdout, `${fixture.width}x${fixture.height}`);
          const actual = Buffer.from(await readFuseFile(fs, '/output.rgba'));
          assert.equal(actual.length, fixture.width * fixture.height * 8);
          const max = (1 << fixture.stored) - 1;
          for (const [i, code] of fixture.codes.entries()) {
            const gray = actual.readUInt16BE(i * 8);
            assert.equal(Math.round(gray * max / 65535), code, `pixel ${i}`);
            assert.equal(actual.readUInt16BE(i * 8 + 2), gray);
            assert.equal(actual.readUInt16BE(i * 8 + 4), gray);
            assert.equal(actual.readUInt16BE(i * 8 + 6), 65535);
          }
        }
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.dcm')), source);
      } finally { await fs.destroy(); }
    });
  }
}
