import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/exr-chroma.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded HALF files from the YC/YCA writer (2x2 chroma sampling), plus
// RGB/RGBA/Y controls. Expected RGBA was captured with OpenEXR 3.1.5, including
// varying color/alpha and shifted data windows. Multipart files reuse those parts.
for (const fixture of fixtures) test(`EXR reconstructs ${fixture.name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const input = Buffer.from(fixture.input, 'base64');
  try {
    await writeFuseFile(fs, '/in.exr', input);
    let stderr = '';
    const result = await createMagickCommand().execute({
      command: 'magick', args: [
        `/in.exr[${fixture.part}]`, '-set', 'colorspace', 'RGB', '-depth', '32', '-endian', 'LSB',
        '-define', 'quantum:format=floating-point', 'rgba:/out.rgba',
      ],
      fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    const actual = Buffer.from(await readFuseFile(fs, '/out.rgba'));
    const expected = Buffer.from(fixture.rgba, 'hex');
    assert.equal(actual.length, expected.length);
    for (let offset = 0; offset < actual.length; offset += 4) {
      const value = actual.readFloatLE(offset);
      const reference = expected.readFloatLE(offset);
      // Scaling through Q16 HDRI can round a HALF sample by one float32 ULP.
      assert.ok(Math.abs(value - reference) <= Math.abs(reference) * 2 ** -23,
        `sample ${offset / 4}: ${value} != ${reference}`);
    }
    assert.equal(stderr, '');
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.exr')), input);
  } finally { await fs.destroy(); }
});

test('EXR reports a truncated chroma scanline as an error', async () => {
  const fs = createMemoryFuseFileSystem();
  const fixture = fixtures.find(({ name }) => name === 'color-YCA-Zip')!;
  const input = Buffer.from(fixture.input, 'base64');
  try {
    await writeFuseFile(fs, '/in.exr', input.subarray(0, input.length - 8));
    let stderr = '';
    const result = await createMagickCommand().execute({
      command: 'magick', args: ['/in.exr', 'rgba:/out.rgba'],
      fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.notEqual(result.exitCode, 0);
    assert.notEqual(stderr, '');
  } finally { await fs.destroy(); }
});
