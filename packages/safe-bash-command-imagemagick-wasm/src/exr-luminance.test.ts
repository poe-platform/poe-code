import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/exr-luminance.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded OpenEXR 3.5.5 fixtures, independently checked with OpenImageIO 3.2.3.0:
// 3x2 HALF/FLOAT YA/YZ/Y/RGBA, none/ZIP/PIZ, scanlines and partial 2x2 tiles.
// Y = [.125, .25, .5, .75, 1, .25], A = .5, Z = 2. No native tools at test time.
for (const fixture of fixtures) test(`EXR luminance ${fixture.name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const input = Buffer.from(fixture.input, 'base64');
  try {
    await writeFuseFile(fs, '/in.exr', input);
    let stdout = '';
    let stderr = '';
    const result = await createMagickCommand().execute({
      command: 'magick', args: [
        '/in.exr', '-set', 'colorspace', 'RGB',
        '-define', 'quantum:format=floating-point', '-depth', '32', '-endian', 'LSB',
        '-write', 'rgba:/out.rgba',
        ...(fixture.metaName ? [
          '-format', '%[exr:meta-channel.0]', '-write', 'info:',
          '-channel', 'Meta0', '-separate', 'gray:/meta.raw',
        ] : ['null:']),
      ],
      fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(Buffer.from(await readFuseFile(fs, '/out.rgba')).toString('hex'), fixture.rgba);
    assert.equal(stderr, '');
    assert.equal(stdout, fixture.metaName);
    if (fixture.metaName) {
      assert.equal(Buffer.from(await readFuseFile(fs, '/meta.raw')).toString('hex'), '00000040'.repeat(6));
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.exr')), input);
  } finally { await fs.destroy(); }
});
