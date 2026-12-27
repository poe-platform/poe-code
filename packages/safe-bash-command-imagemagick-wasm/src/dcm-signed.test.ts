import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/dcm-signed.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded Explicit VR Little Endian samples checked with pydicom 3.0.1 and
// an independent word decoder. Unsigned controls add 2^(BitsStored-1).
for (const fixture of fixtures) for (const stdin of [false, true]) for (const monochrome1 of [false, true]) {
  test(`DICOM ${fixture.id}, stdin=${stdin}, monochrome1=${monochrome1}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from(fixture.input, 'base64');
    if (monochrome1) input.write('MONOCHROME1', input.indexOf('MONOCHROME2'));
    try {
      await writeFuseFile(fs, '/input.dcm', input);
      let stdout = '', stderr = '';
      const result = await createMagickCommand().execute({
        command: 'magick',
        args: ['-define', 'dcm:rescale=false', `dcm:${stdin ? '-' : '/input.dcm'}`,
          '-format', '%wx%h', '-write', 'info:', '-set', 'colorspace', 'sRGB',
          '-depth', '16', '-endian', 'MSB', 'rgba:/output.rgba'],
        fs, cwd: '/', env: {}, stdin: toByteSource(stdin ? input : ''), signal: AbortSignal.timeout(10000),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ exitCode: result.exitCode, stderr }, { exitCode: 0, stderr: '' });
      assert.equal(stdout, `${fixture.width}x${fixture.height}`);
      const actual = Buffer.from(await readFuseFile(fs, '/output.rgba'));
      assert.equal(actual.length, fixture.codes.length * 8);
      const max = (1 << fixture.stored) - 1;
      for (const [i, code] of fixture.codes.entries()) {
        const gray = actual.readUInt16BE(i * 8);
        assert.equal(Math.round(gray * max / 65535), monochrome1 ? max - code : code, `pixel ${i}`);
        assert.equal(actual.readUInt16BE(i * 8 + 2), gray);
        assert.equal(actual.readUInt16BE(i * 8 + 4), gray);
        assert.equal(actual.readUInt16BE(i * 8 + 6), 65535);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.dcm')), input);
    } finally { await fs.destroy(); }
  });
}

for (const fixture of fixtures.filter(value => value.id.startsWith('signed-'))) {
  for (const modality of [false, true]) {
    test(`DICOM ${fixture.id} retains signed values through ${modality ? 'modality rescale' : 'windowing'}`, async () => {
      const control = fixtures.find(value => value.id === `un${fixture.id}`)!;
      const fs = createMemoryFuseFileSystem();
      const outputs: Buffer[] = [];
      try {
        for (const source of [fixture, control]) {
          let input = Buffer.from(source.input, 'base64');
          if (modality) {
            // A slope of two and compensating intercept must preserve the same
            // physical values for signed samples and their biased controls.
            const intercept = String(source === fixture ? (1 << fixture.stored) : 0);
            const value = Buffer.from(intercept.padEnd(intercept.length + intercept.length % 2, ' '));
            const tag = Buffer.from('2800521044530000', 'hex');
            tag.writeUInt16LE(value.length, 6);
            const slope = Buffer.from('28005310445302003220', 'hex');
            const pixelData = input.indexOf(Buffer.from('e07f1000', 'hex'));
            input = Buffer.concat([input.subarray(0, pixelData), tag, value, slope, input.subarray(pixelData)]);
          }
          await writeFuseFile(fs, '/input.dcm', input);
          let stderr = '';
          const result = await createMagickCommand().execute({
            command: 'magick',
            args: ['-define', 'dcm:rescale=true',
              ...(modality ? ['-define', `dcm:window=${1 << fixture.stored}x${2 << fixture.stored}`] : []),
              'dcm:/input.dcm', '-set', 'colorspace', 'sRGB', '-depth', '16', '-endian', 'MSB', 'rgba:/output.rgba'],
            fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
            stdout: { async write() {} },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.deepEqual({ exitCode: result.exitCode, stderr }, { exitCode: 0, stderr: '' });
          outputs.push(Buffer.from(await readFuseFile(fs, '/output.rgba')));
          assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.dcm')), input);
        }
        assert.equal(outputs[0]!.length, fixture.codes.length * 8);
        // Equivalent signed/unsigned physical values must render identically.
        // These full-range windows also have exact integral LINEAR results.
        assert.deepEqual(outputs[0], outputs[1]);
        if (!modality) {
          const max = (1 << fixture.stored) - 1;
          assert.deepEqual(fixture.codes.map((_, i) =>
            Math.round(outputs[0]!.readUInt16BE(i * 8) * max / 65535)), fixture.codes);
        }
        assert.ok(outputs[0]!.readUInt16BE(0) < outputs[0]!.readUInt16BE(outputs[0]!.length - 8));
      } finally { await fs.destroy(); }
    });
  }
}
