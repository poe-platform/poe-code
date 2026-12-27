import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/exr-single-axis.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// OpenEXR 3.5.5 fixtures, independently decoded with OpenImageIO 3.2.3.0.
// Inclusive 1x1, 1x5 and 5x1 windows and 2x2/5x3 controls cover HALF/FLOAT,
// scanlines/2x2 tiles and NO/RLE/ZIP/PIZ compression, with exact HDR RGBA.
for (const fixture of fixtures) {
  test(`EXR decodes ${fixture.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from(fixture.input, 'base64');
    try {
      await writeFuseFile(fs, '/in.exr', input);
      await writeFuseFile(fs, '/out.rgba', Buffer.from('sentinel'));
      let stderr = '';
      const result = await createMagickCommand().execute({
        command: 'magick', args: ['/in.exr', '-set', 'colorspace', 'RGB',
          '-define', 'quantum:format=floating-point', '-depth', '32', '-endian', 'LSB', 'rgba:/out.rgba'],
        fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
        stdout: { async write() { assert.fail('Unexpected stdout'); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      assert.equal(Buffer.from(await readFuseFile(fs, '/out.rgba')).toString('hex'), fixture.expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.exr')), input);
    } finally { await fs.destroy(); }
  });
}

for (const storage of ['scanline', 'tiled']) for (const axis of ['x', 'y']) {
  test(`EXR rejects inverted ${axis} window in ${storage} storage`, async () => {
    const fixture = fixtures.find(fixture => fixture.name === `half-ZIP-${storage}-1x1`)!;
    const input = Buffer.from(fixture.input, 'base64');
    const attribute = Buffer.from('dataWindow\0box2i\0');
    const offset = input.indexOf(attribute);
    assert.notEqual(offset, -1);
    // Set the inclusive maximum below the minimum on one axis.
    input.writeInt32LE(-1, offset + attribute.length + 4 + (axis === 'x' ? 8 : 12));
    const fs = createMemoryFuseFileSystem();
    const sentinel = Buffer.from('sentinel');
    try {
      await writeFuseFile(fs, '/in.exr', input);
      await writeFuseFile(fs, '/out.rgba', sentinel);
      let stderr = '';
      const result = await createMagickCommand().execute({
        command: 'magick', args: ['/in.exr', 'rgba:/out.rgba'],
        fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
        stdout: { async write() { assert.fail('Unexpected stdout'); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.notEqual(result.exitCode, 0);
      assert.match(stderr, /corrupt.?image|invalid|data.?window/i);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.rgba')), sentinel);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.exr')), input);
    } finally { await fs.destroy(); }
  });
}
