import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/heif-alpha.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded Pillow 12/libavif 1.3 AVIF and libheif HEIC images. Alpha was
// independently checked against transformed source arrays and FFmpeg/libdav1d.
// Cover all eight orientations on rectangular/square images, primary-only clap
// crops, and opaque, physically transformed, and independently oriented HEIC controls.
for (const fixture of fixtures) for (const autoOrient of [false, true]) {
  test(`HEIF alpha ${fixture.name} auto-orient=${autoOrient}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from(fixture.input, 'base64');
    const path = `/${fixture.name}`;
    try {
      await writeFuseFile(fs, path, input);
      let stdout = '', stderr = '';
      const result = await createMagickCommand().execute({
        command: 'magick', args: [path, ...(autoOrient ? ['-auto-orient'] : []),
          '-format', '%wx%h', '-write', 'info:', '-depth', '8', 'rgba:/out.rgba'],
        fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      assert.equal(stdout, `${fixture.width}x${fixture.height}`);
      const rgba = Buffer.from(await readFuseFile(fs, '/out.rgba'));
      assert.equal(rgba.length, fixture.width * fixture.height * 4);
      const alpha = Buffer.from(fixture.alpha, 'hex');
      for (let index = 0; index < alpha.length; index++) {
        assert.equal(rgba[index * 4 + 3], alpha[index], `alpha at pixel ${index}`);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, path)), input);
    } finally { await fs.destroy(); }
  });
}
