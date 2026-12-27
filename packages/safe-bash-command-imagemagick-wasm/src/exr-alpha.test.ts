import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/exr-alpha.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded 2x2 OpenEXR 3.5.5 RGB/RGBA files, independently decoded with
// OpenImageIO 3.2.3.0. Explicit A samples are all one; RGB must stay unchanged.
for (const fixture of fixtures) {
  for (const alpha of [[], ['-alpha', 'set'], ['-alpha', 'off']]) {
    test(`EXR alpha ${fixture.name} ${alpha.join(' ') || 'implicit'}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const input = Buffer.from(fixture.input, 'base64');
      try {
        await writeFuseFile(fs, '/in.exr', input);
        let stderr = '';
        const result = await createMagickCommand().execute({
          command: 'magick', args: [
            '/in.exr', ...alpha, '-channel', 'A', '-evaluate', 'Divide', '2', '+channel',
            '-depth', '8', 'rgba:/out.rgba',
          ],
          fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
          stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, '');
        assert.equal(Buffer.from(await readFuseFile(fs, '/out.rgba')).toString('hex'),
          alpha[1] === 'off' ? fixture.rgba : fixture.halfAlpha);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.exr')), input);
      } finally { await fs.destroy(); }
    });
  }
}

test('EXR original RGB input exposes alpha when writing PNG32', async () => {
  const fs = createMemoryFuseFileSystem();
  const fixture = fixtures.find(fixture => fixture.name === 'original-none-half')!;
  try {
    await writeFuseFile(fs, '/in.exr', Buffer.from(fixture.input, 'base64'));
    const rasters = [];
    for (const alpha of [[], ['-alpha', 'set']]) {
      for (const args of [
        ['/in.exr', ...alpha, '-channel', 'A', '-evaluate', 'Divide', '2', '+channel', 'PNG32:/out.png'],
        ['/out.png', '-depth', '8', 'rgba:/out.rgba'],
      ]) {
        let stderr = '';
        const result = await createMagickCommand().execute({
          command: 'magick', args,
          fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
          stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, '');
      }
      const rgba = await readFuseFile(fs, '/out.rgba');
      assert.equal(rgba.length, 144);
      for (let i = 3; i < rgba.length; i += 4) assert.equal(rgba[i], 128);
      rasters.push(rgba);
    }
    assert.deepEqual(rasters[0], rasters[1]);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.exr')), Buffer.from(fixture.input, 'base64'));
  } finally { await fs.destroy(); }
});
