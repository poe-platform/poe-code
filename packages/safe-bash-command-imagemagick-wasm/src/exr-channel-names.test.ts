import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/exr-channel-names.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Auxiliary HALF/ZIP and FLOAT/uncompressed planes were checked independently
// with OpenEXR and OpenImageIO. RGBA and Y controls are authored 2x2 scanlines.
for (const fixture of fixtures) test(`EXR preserves ${fixture.name} channels`, async () => {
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
      assert.equal(Buffer.from(await readFuseFile(fs, '/meta.raw')).toString('hex'), fixture.meta);
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.exr')), input);
  } finally { await fs.destroy(); }
});
