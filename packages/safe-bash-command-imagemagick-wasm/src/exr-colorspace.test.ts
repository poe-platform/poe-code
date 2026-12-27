import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/exr-colorspace.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded 2x2 OpenEXR 3.5.5 fixtures, checked with OpenImageIO 3.2.3.0:
// HALF/FLOAT, scanline/tiled, none/ZIP, RGB/RGBA. Linear .25/.5 become
// sRGB bytes 137/188; unchanged output and explicit RGB retain bytes 64/128.
// The original 2x18 fixture also retains its ImageMagick 7.1.2-35 PNG32 results.
for (const fixture of fixtures) for (const output of ['raw', 'PNG32']) {
  for (const [mode, options, expected] of [
    ['unchanged', [], fixture.linear],
    ['sRGB', ['-colorspace', 'sRGB'], fixture.srgb],
    ['RGB', ['-colorspace', 'RGB'], fixture.linear],
    ['explicit source', ['-set', 'colorspace', 'RGB', '-colorspace', 'sRGB'], fixture.srgb],
  ] as const) {
    test(`EXR colorspace ${fixture.name}: ${mode} via ${output}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const input = Buffer.from(fixture.input, 'base64');
      try {
        await writeFuseFile(fs, '/in.exr', input);
        let stderr = '';
        const result = await createMagickCommand().execute({
          command: 'magick', args: ['/in.exr', ...options,
            ...(output === 'PNG32' ? ['-write', 'PNG32:/out.png', '+delete', '/out.png'] : []),
            '-depth', '8', 'rgba:/out.rgba'],
          fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
          stdout: { async write() { assert.fail('Unexpected stdout'); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, '');
        assert.equal(Buffer.from(await readFuseFile(fs, '/out.rgba')).toString('hex'), expected);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.exr')), input);
      } finally { await fs.destroy(); }
    });
  }
}
